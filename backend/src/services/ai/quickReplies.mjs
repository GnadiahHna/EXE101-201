import { randomUUID } from 'node:crypto';
import { createRequire } from 'node:module';
import { AIMessage } from '@langchain/core/messages';
import { getSpecialtiesTool, getDoctorsTool, getEventsVouchersTool } from './tools/public.tools.mjs';
import { getAvailableSlotsTool, getPatientProfilesTool, getMyAppointmentsTool } from './tools/patient.tools.mjs';
import { exportMedicalPdfTool } from './tools/report.tools.mjs';

const require = createRequire(import.meta.url);
const { findAvailableSlotOptions } = require('../chatbotSlot.service');

// Only exact suggestions and UI card templates can take this path. Never accept
// client-supplied tool names or treat a free-form booking request as approval.
const shortcuts = new Map([
  ['xin chào', 'hello'],
  ['chào bạn', 'hello'],
  ['xem bác sĩ', 'doctors'],
  ['cho tôi xem danh sách các bác sĩ đang khám tại phòng khám', 'doctors'],
  ['cho tôi xem danh sách các bác sĩ đang khám', 'doctors'],
  ['phòng khám hiện có những chuyên khoa nào', 'specialties'],
  ['xem chuyên khoa', 'specialties'],
  ['cho tôi xem danh sách bác sĩ và chuyên khoa', 'directory'],
  ['tôi muốn đặt lịch khám nhanh', 'booking'],
  ['tôi muốn đặt lịch khám nhanh, hãy gợi ý chuyên khoa và các khung giờ trống gần nhất', 'booking'],
  ['kiểm tra danh sách lịch hẹn sắp tới và hồ sơ bệnh nhân của tôi', 'visits'],
  ['hiện có sự kiện sức khỏe, mã giảm giá hay vé dịch vụ nào đang mở không', 'offers'],
  ['xuất báo cáo pdf tổng hợp lịch sử khám bệnh và đơn thuốc cho tôi', 'report'],
]);

// Keep just enough information for references like "bác sĩ thứ hai" on a later turn.
function references(cards) {
  const refs = {};
  for (const card of cards) {
    if (card.type === 'SPECIALTY_LIST') refs.specialties = card.items.map((s) => [s.id, s.name]);
    if (card.type === 'DOCTOR_LIST') refs.doctors = card.items.map((d) => [d.id, d.fullName, d.specialtyId]);
    if (card.type === 'SLOT_LIST') refs.slots = card.slots.map(({ specialtyId, doctorId, shiftId, slotId, date, startTime }) =>
      ({ specialtyId, doctorId, shiftId, slotId, date, startTime }));
    if (card.type === 'MY_APPOINTMENTS') refs.appointments = card.appointments.map((a) => [a.id, a.appointmentNo, a.appointmentDate]);
    if (card.type === 'PATIENT_PROFILES') refs.profiles = card.profiles.map((p) => [p.id]);
    if (card.type === 'EVENTS_VOUCHERS') {
      refs.events = card.events.slice(0, 12).map((e) => [e.id, e.title]);
      refs.vouchers = [...card.publicVouchers, ...card.myVouchers].slice(0, 24).map((v) => v.code);
    }
  }
  return refs;
}

// Only exact selections made on a card are routed here. These tool calls still
// pass through LangGraph's confirm node and the normal patient service checks.
function cardSelection(input) {
  const selection = / \(voucherCodes=(\[.*\])\)$/.exec(input);
  let voucherCodes;
  if (selection) {
    try {
      voucherCodes = JSON.parse(selection[1]);
    } catch {
      return null;
    }
    if (!Array.isArray(voucherCodes) || !voucherCodes.length || voucherCodes.length > 2 ||
      voucherCodes.some((v) => typeof v !== 'string' || !v.trim() || v.length > 50)) return null;
  }
  const prefix = selection ? input.slice(0, selection.index) : input;
  const apply = /^Áp ưu đãi cho lịch hẹn \(appointmentId=(\d+)\)$/.exec(prefix);
  const book = /^Đặt lịch khám cho hồ sơ(?: ".+")? \(profileIds=\[([\d, ]+)\]\) với .+ \(shiftId=(\d+), slotId=(\d+), specialtyId=(\d+)\)(?:, triệu chứng\/lý do khám: ([\s\S]+))?$/.exec(prefix);
  if ((!apply || !selection) && !book) return null;
  const args = apply ? { appointmentId: Number(apply[1]), voucherCodes } : {
    profileIds: book[1].split(',').map(Number),
    shiftId: Number(book[2]), slotId: Number(book[3]), specialtyId: Number(book[4]),
    ...(book[5] ? { symptoms: book[5] } : {}),
    ...(voucherCodes ? { voucherCodes } : {}),
  };
  const name = apply ? 'apply_voucher_to_appointment' : 'create_appointment';
  return new AIMessage({ content: '', tool_calls: [{ id: `offer_${randomUUID()}`, name, args }] });
}

export async function quickReply(input, config) {
  const selection = cardSelection(input);
  if (selection) return selection;
  const text = input.trim().toLowerCase().replace(/[?!.]+$/, '').trim();
  const action = shortcuts.get(text);
  const doctor = /^xem các khung giờ còn trống của .+ \(doctorid=(\d+)\)$/.exec(text);
  const specialty = /^cho tôi xem bác sĩ và các khung giờ trống của chuyên khoa .+ \(specialtyid=(\d+)\)$/.exec(text);
  if (!action && !doctor && !specialty) return null;
  if (action === 'hello') return new AIMessage('Chào bạn! Bạn muốn tìm bác sĩ, xem giờ khám hay đặt lịch tại phòng khám?');

  const { user, uiCollector } = config.configurable;
  const cards = [];
  async function read(tool, args = {}) {
    const local = [];
    const result = await tool.invoke(args, { ...config, configurable: { ...config.configurable, uiCollector: local } });
    return { cards: local, data: JSON.parse(result) };
  }
  let reply;
  if (action === 'doctors' || action === 'specialties' || action === 'directory') {
    const tasks = [];
    if (action !== 'doctors') tasks.push(read(getSpecialtiesTool));
    if (action !== 'specialties') tasks.push(read(getDoctorsTool));
    const results = await Promise.all(tasks);
    cards.push(...results.flatMap((r) => r.cards));
    const label = action === 'doctors' ? 'bác sĩ' : action === 'directory' ? 'chuyên khoa hoặc bác sĩ' : 'chuyên khoa';
    reply = results.some((r) => r.data.count)
      ? 'Bạn chọn ' + label + ' bên dưới để xem các khung giờ còn trống nhé.'
      : 'Hiện chưa có ' + label + ' nào để hiển thị.';
  } else if (action === 'visits') {
    const tasks = [read(getMyAppointmentsTool, { filter: 'upcoming' })];
    if (user) tasks.push(read(getPatientProfilesTool));
    cards.push(...(await Promise.all(tasks)).flatMap((r) => r.cards));
    reply = 'Bạn có thể xem lịch hẹn sắp tới và hồ sơ người khám bên dưới.';
  } else if (action === 'offers') {
    const result = await read(getEventsVouchersTool);
    cards.push(...result.cards);
    reply = 'Bạn có thể xem các sự kiện, mã giảm giá và vé dịch vụ hiện có bên dưới.';
  } else if (action === 'report') {
    const result = await read(exportMedicalPdfTool);
    cards.push(...result.cards);
    reply = result.data.status === 'ERROR' ? result.data.message
      : 'Báo cáo có ' + result.data.visitCount + ' lần khám. Bạn có thể tải PDF một lần trong 5 phút.';
  } else {
    const specialtyId = specialty ? Number(specialty[1]) : undefined;
    const tasks = [];
    if (specialty) tasks.push(read(getDoctorsTool, { specialtyId }));
    if (action === 'booking') tasks.push(read(getSpecialtiesTool));
    if (user) tasks.push(read(getPatientProfilesTool));
    if (action === 'booking') {
      tasks.push(findAvailableSlotOptions({ limit: 5 }).then((slots) => ({ cards: [{ type: 'SLOT_LIST', slots }] })));
    } else {
      tasks.push(read(getAvailableSlotsTool, doctor ? { doctorId: Number(doctor[1]) } : { specialtyId }));
    }
    cards.push(...(await Promise.all(tasks)).flatMap((r) => r.cards));
    reply = cards.some((c) => c.type === 'SLOT_LIST' && c.slots.length)
      ? 'Bạn chọn khung giờ phù hợp bên dưới để tiếp tục đặt lịch nhé.'
      : 'Hiện chưa tìm thấy khung giờ trống phù hợp. Bạn có thể chọn bác sĩ hoặc chuyên khoa khác.';
  }
  const login = cards.find((c) => c.type === 'REQUIRE_LOGIN');
  uiCollector.push(...cards);
  return new AIMessage({ content: login?.message || reply, additional_kwargs: { clinicRefs: references(cards) } });
}
