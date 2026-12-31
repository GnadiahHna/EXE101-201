const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');
const mongoose = require('mongoose');
const bcrypt = require('bcryptjs');

process.env.NODE_ENV = 'test';

function buildIsolatedMongoUri(defaultDb) {
  const base = process.env.MONGO_URI || `mongodb://127.0.0.1:27017/${defaultDb}`;
  const [pathPart, queryPart] = base.split('?');
  const updatedPath = pathPart.replace(/\/[^/]+$/, `/${defaultDb}`);
  return queryPart ? `${updatedPath}?${queryPart}` : updatedPath;
}

const TEST_DB_URI = buildIsolatedMongoUri('clinic_ai_agent_patient_v3_test');

const app = require('../src/app');
const {
  User,
  Specialty,
  DoctorShift,
  PatientProfile,
  Appointment,
  Prescription,
  Voucher,
  UserVoucher,
  syncSequenceFloor,
} = require('../src/models');
const { ROLES, APPOINTMENT_STATUSES, VOUCHER_TYPES } = require('../src/constants/enums');
const { signAccessToken } = require('../src/utils/jwt');

let server;
let baseUrl;
let patientA;
let patientAToken;
let patientB;
let patientBToken;
let doctorUser;
let doctorToken;
let specialty1;
let activeShift;
let profileA;
let profileB;
let bookedAppointmentId;
let testVoucher;
let AIMessageClass;

/**
 * Deterministic scriptable Mock LLM compatible with LangGraph StateGraph & tool_calls.
 * Inspects the latest message in the conversation to decide tool calls or final text,
 * and records every message sent to the LLM so tests can verify Zero-AI Data compliance.
 */
function createScriptedMockLlm(recordedPrompts = []) {
  return {
    bindTools() {
      return this;
    },
    async invoke(messages) {
      recordedPrompts.push(messages);
      const last = messages[messages.length - 1];
      const lastType = typeof last._getType === 'function' ? last._getType() : last.role;

      if (lastType === 'tool') {
        const parsed = JSON.parse(String(last.content || '{}'));
        if (parsed.code === 'REQUIRE_LOGIN') {
          return new AIMessageClass({
            content: 'Bạn vui lòng đăng nhập tài khoản bệnh nhân để tiếp tục nhé.',
          });
        }
        if (parsed.code === 'USER_CANCELLED') {
          return new AIMessageClass({
            content: 'Đã hủy thao tác theo yêu cầu của bạn, không có thay đổi nào được lưu.',
          });
        }
        if (last.name === 'export_medical_pdf') {
          return new AIMessageClass({
            content: `Đã chuẩn bị báo cáo PDF (${parsed.visitCount} lần khám). Bạn hãy bấm nút tải xuống bên dưới.`,
          });
        }
        if (last.name === 'create_appointment') {
          if (!parsed.ok) {
            return new AIMessageClass({
              content: `Không thể đặt lịch: ${parsed.message}`,
            });
          }
          return new AIMessageClass({
            content: `Đặt lịch thành công! Mã lịch hẹn: ${parsed.appointment.appointmentNo}.`,
          });
        }
        if (last.name === 'apply_voucher_to_appointment') {
          if (!parsed.ok) {
            return new AIMessageClass({
              content: `Không thể áp mã giảm giá: ${parsed.message}`,
            });
          }
          return new AIMessageClass({
            content: `Áp dụng mã ${parsed.appointment.voucherCode} thành công! Chi phí còn ${parsed.appointment.finalAmount}.`,
          });
        }
        return new AIMessageClass({
          content: `Kết quả từ ${last.name} đã sẵn sàng.`,
        });
      }

      const text = String(last.content || '').toLowerCase();

      if (text.includes('xem chuyên khoa')) {
        return new AIMessageClass({
          content: '',
          tool_calls: [{ id: 'tc_spec_1', name: 'get_specialties', args: {} }],
        });
      }

      if (text.includes('xem bác sĩ') || text.includes('danh sách các bác sĩ')) {
        return new AIMessageClass({
          content: '',
          tool_calls: [{ id: 'tc_doc_1', name: 'get_doctors', args: { specialtyId: specialty1.id } }],
        });
      }

      if (text.includes('xem giờ trống')) {
        return new AIMessageClass({
          content: '',
          tool_calls: [
            {
              id: 'tc_slot_1',
              name: 'get_available_slots',
              args: { doctorId: doctorUser.id, date: activeShift.date },
            },
          ],
        });
      }

      if (text.includes('xem hồ sơ')) {
        return new AIMessageClass({
          content: '',
          tool_calls: [{ id: 'tc_prof_1', name: 'get_patient_profiles', args: {} }],
        });
      }

      if (text.includes('đặt lịch slot 1')) {
        return new AIMessageClass({
          content: '',
          tool_calls: [
            {
              id: 'tc_book_1',
              name: 'create_appointment',
              args: {
                specialtyId: specialty1.id,
                doctorId: doctorUser.id,
                shiftId: activeShift.id,
                slotId: 1,
                profileIds: [profileA.id],
                ...(text.includes('video') ? { appointmentType: 'ONLINE' } : {}),
                symptoms: 'Đau đầu nhẹ 2 ngày',
              },
            },
          ],
        });
      }

      if (text.includes('đặt lịch slot 2')) {
        return new AIMessageClass({
          content: '',
          tool_calls: [
            {
              id: 'tc_book_2',
              name: 'create_appointment',
              args: {
                specialtyId: specialty1.id,
                doctorId: doctorUser.id,
                shiftId: activeShift.id,
                slotId: 2,
                profileIds: [profileA.id],
                symptoms: 'Đau răng nhẹ',
              },
            },
          ],
        });
      }

      if (text.includes('xuất pdf')) {
        return new AIMessageClass({
          content: '',
          tool_calls: [{ id: 'tc_pdf_1', name: 'export_medical_pdf', args: {} }],
        });
      }

      if (text.includes('áp mã voucher')) {
        return new AIMessageClass({
          content: '',
          tool_calls: [
            {
              id: 'tc_voucher_1',
              name: 'apply_voucher_to_appointment',
              args: {
                appointmentId: bookedAppointmentId,
                voucherCode: 'HEALTHCARE50K',
              },
            },
          ],
        });
      }

      return new AIMessageClass({
        content: 'Xin chào, tôi là Trợ lý Y tế AI của phòng khám!',
      });
    },
  };
}

// Simulate the browser retaining the ID returned on each confirmation card.
const displayedConfirmations = new Map();
async function apiJson(method, path, { token, body, cookie } = {}) {
  if (body?.threadId && (path.endsWith('/resume') || path.endsWith('/chat'))) {
    body = { confirmationId: displayedConfirmations.get(body.threadId), ...body };
  }
  const headers = {};
  if (token) headers.Authorization = `Bearer ${token}`;
  if (cookie) headers.Cookie = cookie;
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  const res = await fetch(`${baseUrl}${path}`, {
    method,
    headers,
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const json = await res.json().catch(() => ({}));
  if (json.data?.interruptState) {
    assert.ok(json.data.interruptState.confirmationId);
    displayedConfirmations.set(json.data.threadId, json.data.interruptState.confirmationId);
  }
  const rawSetCookies =
    typeof res.headers.getSetCookie === 'function'
      ? res.headers.getSetCookie()
      : res.headers.get('set-cookie')
        ? [res.headers.get('set-cookie')]
        : [];
  const cookieHeader = rawSetCookies
    .map((c) => String(c).split(';')[0].trim())
    .filter(Boolean)
    .join('; ');
  return { status: res.status, body: json, cookie: cookieHeader, setCookies: rawSetCookies };
}

describe('Patient AI Agent V3 (LangGraph + Tools + Confirm Interrupt + Zero-AI PDF)', () => {
  const recordedLlmPrompts = [];
  const previousAiEnabled = process.env.AI_PROCESSING_ENABLED;

  before(async () => {
    // Exercise the real policy gate with mock providers. The test bootstrap still blocks outbound traffic.
    process.env.AI_PROCESSING_ENABLED = 'true';
    const coreMessages = await import('@langchain/core/messages');
    AIMessageClass = coreMessages.AIMessage;

    if (mongoose.connection.readyState !== 0) {
      await mongoose.disconnect();
    }
    await mongoose.connect(TEST_DB_URI);
    await mongoose.connection.dropDatabase();

    const hash = await bcrypt.hash('123456', 10);

    specialty1 = await Specialty.create({
      id: 10,
      name: 'Nội tổng quát',
      description: 'Khám nội tổng quát',
      isEnable: true,
    });

    doctorUser = await User.create({
      id: 501,
      email: 'dr.agenttest@example.com',
      password: hash,
      fullName: 'Tôn Thất Việt Hùng',
      degree: 'BS CKII',
      specialtyId: specialty1.id,
      consultationFee: 250000,
      userType: ROLES.DOCTOR,
      isEnable: true,
    });
    doctorToken = signAccessToken(doctorUser);

    patientA = await User.create({
      id: 601,
      email: 'pata.agenttest@example.com',
      password: hash,
      fullName: 'Nguyễn Văn A',
      phoneNumber: '0901112222',
      userType: ROLES.PATIENT,
      isEnable: true,
    });
    patientAToken = signAccessToken(patientA);

    patientB = await User.create({
      id: 602,
      email: 'patb.agenttest@example.com',
      password: hash,
      fullName: 'Trần Thị B',
      phoneNumber: '0903334444',
      userType: ROLES.PATIENT,
      isEnable: true,
    });
    patientBToken = signAccessToken(patientB);

    profileA = await PatientProfile.create({
      id: 701,
      ownerId: patientA.id,
      fullName: 'Nguyễn Văn A',
      gender: 'Male',
      phoneNumber: '0901112222',
      dob: '1995-05-10',
      allergies: ['DỊ_ỨNG_BÍ_MẬT_PENICILLIN'],
      medicalHistory: ['TIỀN_SỬ_BÍ_MẬT_HEN_PHẾ_QUẢN'],
      relationship: 'Bản thân',
    });

    profileB = await PatientProfile.create({
      id: 702,
      ownerId: patientB.id,
      fullName: 'Trần Thị B',
      gender: 'Female',
      phoneNumber: '0903334444',
      dob: '1998-08-20',
      relationship: 'Bản thân',
    });

    // Future shift 5 days from today
    const futureDate = new Date(Date.now() + 5 * 24 * 3600 * 1000).toISOString().slice(0, 10);
    activeShift = await DoctorShift.create({
      id: 801,
      doctorId: doctorUser.id,
      date: futureDate,
      shift: 'MORNING',
      startTime: '08:00',
      endTime: '11:00',
      maxPatients: 10,
      status: 'ACTIVE',
      slots: [
        { id: 1, slotNumber: 1, startTime: '08:00', endTime: '08:20', status: 'AVAILABLE' },
        { id: 2, slotNumber: 2, startTime: '08:20', endTime: '08:40', status: 'AVAILABLE' },
      ],
    });

    // Completed historical appointment + secret prescription for Patient A (to test Zero-AI PDF)
    const completedAppt = await Appointment.create({
      id: 901,
      appointmentNo: 'OFFHIST01',
      patientId: patientA.id,
      doctorId: doctorUser.id,
      specialtyId: specialty1.id,
      shiftId: activeShift.id,
      slotIds: [2],
      appointmentDate: '2026-11-15',
      appointmentTime: '09:00',
      type: 'OFFLINE',
      status: APPOINTMENT_STATUSES.COMPLETED,
      reason: 'BÍ_MẬT_BỆNH_ÁN_VIÊM_DẠ_DÀY',
      patients: [
        {
          id: profileA.id,
          fullName: profileA.fullName,
          gender: profileA.gender,
          phoneNumber: profileA.phoneNumber,
          dob: profileA.dob,
        },
      ],
    });

    await Prescription.create({
      id: 1001,
      appointmentId: completedAppt.id,
      medicineName: 'THUỐC_BÍ_MẬT_OMEPRAZOLE_20MG',
      dosage: '1 viên/lần',
      duration: '14 ngày',
      instructions: 'Uống trước ăn sáng 30 phút',
      version: 1,
    });

    testVoucher = await Voucher.create({
      id: 1101,
      code: 'HEALTHCARE50K',
      name: 'Phiếu ưu đãi dịch vụ khám sức khỏe 50.000đ',
      discountValue: 50000,
      type: VOUCHER_TYPES.SERVICE_TICKET,
      enable: true,
      expiryDate: new Date(Date.now() + 30 * 24 * 3600 * 1000),
    });

    await syncSequenceFloor('users', 1000);
    await syncSequenceFloor('patient_profiles', 1000);
    await syncSequenceFloor('appointments', 1000);
    await syncSequenceFloor('prescriptions', 2000);
    await syncSequenceFloor('vouchers', 1200);
    await syncSequenceFloor('user_vouchers', 1000);

    app.locals.__testAiAgentLlm = createScriptedMockLlm(recordedLlmPrompts);

    await new Promise((resolve) => {
      server = app.listen(0, '127.0.0.1', () => {
        baseUrl = `http://127.0.0.1:${server.address().port}`;
        resolve();
      });
    });
  });

  after(async () => {
    if (previousAiEnabled === undefined) delete process.env.AI_PROCESSING_ENABLED;
    else process.env.AI_PROCESSING_ENABLED = previousAiEnabled;
    delete app.locals.__testAiAgentLlm;
    if (server) {
      await new Promise((resolve) => server.close(resolve));
    }
    if (mongoose.connection.readyState !== 0) {
      await mongoose.connection.dropDatabase();
      await mongoose.disconnect();
    }
  });

  it('1. Hard Emergency 115 gate intercepts life-threatening symptoms before invoking LLM', async () => {
    const beforeCount = recordedLlmPrompts.length;
    const res = await apiJson('POST', '/api/ai-agent/chat', {
      body: { message: 'Tôi bị đau ngực dữ dội và khó thở quá' },
    });

    assert.equal(res.status, 200);
    assert.equal(res.body.data.urgency, 'emergency');
    assert.match(res.body.data.text, /115/);
    assert.equal(recordedLlmPrompts.length, beforeCount, 'LLM must not be called on 115 emergency');
  });

  it('2. Guest can query public tools (specialties, doctors, slots) but gets REQUIRE_LOGIN on personal/write tools', async () => {
    const pubRes = await apiJson('POST', '/api/ai-agent/chat', {
      body: { message: 'Cho tôi xem chuyên khoa' },
    });
    assert.equal(pubRes.status, 200);
    assert.equal(pubRes.body.data.uiPayload[0].type, 'SPECIALTY_LIST');
    assert.equal(pubRes.body.data.uiPayload[0].items[0].name, 'Nội tổng quát');
    assert.ok(pubRes.cookie.includes('ai_guest_sid='), 'Expected signed HttpOnly guest session cookie');

    const guestProfileRes = await apiJson('POST', '/api/ai-agent/chat', {
      cookie: pubRes.cookie,
      body: { threadId: pubRes.body.data.threadId, message: 'Cho tôi xem hồ sơ' },
    });
    assert.equal(guestProfileRes.status, 200);
    assert.equal(guestProfileRes.body.data.uiPayload[0].type, 'REQUIRE_LOGIN');

    const guestBookRes = await apiJson('POST', '/api/ai-agent/chat', {
      cookie: pubRes.cookie,
      body: { threadId: pubRes.body.data.threadId, message: 'Tôi muốn đặt lịch slot 1' },
    });
    assert.equal(guestBookRes.status, 200);
    assert.equal(guestBookRes.body.data.interruptState, null);
    assert.equal(guestBookRes.body.data.uiPayload[0].type, 'REQUIRE_LOGIN');
  });

  it('3. Strict Role Isolation: non-Patient roles (e.g. Doctor) are blocked from Patient AI Agent', async () => {
    const res = await apiJson('POST', '/api/ai-agent/chat', {
      token: doctorToken,
      body: { message: 'Xem chuyên khoa' },
    });
    assert.equal(res.status, 403);

    const threadsRes = await apiJson('GET', '/api/ai-agent/threads', {
      token: doctorToken,
    });
    assert.equal(threadsRes.status, 403);
  });

  it('4. Patient personal tools & IDOR protection: Patient A only sees own profiles and Patient B cannot access Patient A thread', async () => {
    const resA = await apiJson('POST', '/api/ai-agent/chat', {
      token: patientAToken,
      body: { message: 'Cho tôi xem hồ sơ' },
    });
    assert.equal(resA.status, 200);
    const card = resA.body.data.uiPayload.find((c) => c.type === 'PATIENT_PROFILES');
    assert.ok(card);
    assert.equal(card.profiles.length, 1);
    assert.equal(card.profiles[0].id, profileA.id);
    assert.notEqual(card.profiles[0].id, profileB.id);

    const threadIdA = resA.body.data.threadId;

    // Patient B attempts to read or delete Patient A's thread -> 404
    const hijackDetail = await apiJson('GET', `/api/ai-agent/threads/${threadIdA}`, {
      token: patientBToken,
    });
    assert.equal(hijackDetail.status, 404);

    const hijackChat = await apiJson('POST', '/api/ai-agent/chat', {
      token: patientBToken,
      body: { threadId: threadIdA, message: 'Cho tôi xem hồ sơ' },
    });
    assert.equal(hijackChat.status, 404);
  });

  it('blocks video tool calls and approvals of saved video cards without reserving a slot', async () => {
    const before = await Appointment.countDocuments();
    const chat = (message) => apiJson('POST', '/api/ai-agent/chat', {
      token: patientAToken, body: { message },
    });
    const invalid = await chat('Đặt lịch slot 1 qua video');
    assert.equal(invalid.status, 200);
    assert.ok(!invalid.body.data.interruptState);
    assert.match(invalid.body.data.text, /chỉ nhận lịch khám tại phòng khám/);

    const pending = await chat('Đặt lịch slot 1');
    const { threadId, interruptState } = pending.body.data;
    assert.equal(interruptState.items[0].summary.appointmentType, 'OFFLINE');
    const { AiThread } = require('../src/models');
    await AiThread.updateOne({ threadId }, {
      $set: { 'pendingInterrupt.items.0.summary.appointmentType': 'ONLINE' },
    });
    const resume = (approved) => apiJson('POST', '/api/ai-agent/resume', {
      token: patientAToken, body: { threadId, approved },
    });
    const rejected = await resume(true);
    assert.equal(rejected.status, 409);
    assert.equal((await resume(false)).status, 200);
    assert.equal(await Appointment.countDocuments(), before);
  });

  it('prioritizes emergencies over pending confirmations and retires the card', async () => {
    const count = await Appointment.countDocuments();
    const pending = await apiJson('POST', '/api/ai-agent/chat', {
      token: patientAToken, body: { message: 'Đặt lịch slot 1' },
    });
    const { threadId } = pending.body.data;
    const result = await apiJson('POST', '/api/ai-agent/chat', {
      token: patientAToken, body: { threadId, message: 'Xác nhận, tôi đang khó thở' },
    });
    assert.equal(result.body.data.urgency, 'emergency');
    assert.equal((await approve(threadId)).status, 409);
    assert.equal(await Appointment.countDocuments(), count);
  });

  it('5. Human-in-the-Loop Confirm Interrupt: pauses before DB write, supports cancel & approve, and prevents duplicate slot booking', async () => {
    // Step A: Trigger booking -> pauses at confirmNode
    const chat1 = await apiJson('POST', '/api/ai-agent/chat', {
      token: patientAToken,
      body: { message: 'Tôi muốn đặt lịch slot 1' },
    });
    assert.equal(chat1.status, 200);
    assert.ok(chat1.body.data.interruptState);
    assert.equal(chat1.body.data.interruptState.type, 'CONFIRM_REQUIRED');
    assert.equal(chat1.body.data.interruptState.items[0].actionType, 'CREATE_APPOINTMENT');

    // Verify DB was NOT written yet while paused
    const pendingBefore = await Appointment.countDocuments({
      patientId: patientA.id,
      shiftId: activeShift.id,
      status: APPOINTMENT_STATUSES.PENDING_CONFIRMATION,
    });
    assert.equal(pendingBefore, 0);

    // Step B: Patient rejects (approved: false) -> still 0 appointments in DB
    const rejectRes = await apiJson('POST', '/api/ai-agent/resume', {
      token: patientAToken,
      body: { threadId: chat1.body.data.threadId, approved: false },
    });
    assert.equal(rejectRes.status, 200);
    assert.equal(rejectRes.body.data.interruptState, null);
    const afterRejectCount = await Appointment.countDocuments({
      patientId: patientA.id,
      shiftId: activeShift.id,
      status: APPOINTMENT_STATUSES.PENDING_CONFIRMATION,
    });
    assert.equal(afterRejectCount, 0);

    // Step C: Patient triggers booking again and approves (approved: true) -> Appointment created & slot 1 BOOKED!
    const chat2 = await apiJson('POST', '/api/ai-agent/chat', {
      token: patientAToken,
      body: { message: 'Tôi muốn đặt lịch slot 1' },
    });
    assert.equal(chat2.status, 200);
    assert.ok(chat2.body.data.interruptState);

    // Patient B cannot resume Patient A's pending booking
    const hijackResume = await apiJson('POST', '/api/ai-agent/resume', {
      token: patientBToken,
      body: { threadId: chat2.body.data.threadId, approved: true },
    });
    assert.equal(hijackResume.status, 404);

    const approveRes = await apiJson('POST', '/api/ai-agent/resume', {
      token: patientAToken,
      body: { threadId: chat2.body.data.threadId, approved: true },
    });
    assert.equal(approveRes.status, 200);
    const bookedCard = approveRes.body.data.uiPayload.find((c) => c.type === 'APPOINTMENT_BOOKED');
    assert.ok(bookedCard, 'Expected APPOINTMENT_BOOKED UI card');
    assert.match(bookedCard.appointment.appointmentNo, /^OFF/);
    bookedAppointmentId = bookedCard.appointment.id;

    const shiftAfter = await DoctorShift.findOne({ id: activeShift.id }).lean();
    const slot1 = shiftAfter.slots.find((s) => s.id === 1);
    assert.equal(slot1.status, 'BOOKED');

    // Step D: Attempting to book already-booked slot 1 again fails cleanly without crashing
    const chatDup = await apiJson('POST', '/api/ai-agent/chat', {
      token: patientAToken,
      body: { message: 'Tôi muốn đặt lịch slot 1' },
    });
    const approveDup = await apiJson('POST', '/api/ai-agent/resume', {
      token: patientAToken,
      body: { threadId: chatDup.body.data.threadId, approved: true },
    });
    assert.equal(approveDup.status, 200);
    assert.match(approveDup.body.data.text, /Không thể đặt lịch/);
  });

  it('6. Zero-AI Data PDF Report: never leaks medical history/prescriptions to LLM, blocks cross-user download, and enforces one-time token', async () => {
    const promptIndexBefore = recordedLlmPrompts.length;

    const pdfChat = await apiJson('POST', '/api/ai-agent/chat', {
      token: patientAToken,
      body: { message: 'Hãy xuất pdf lịch sử khám cho tôi' },
    });
    assert.equal(pdfChat.status, 200);

    const pdfCard = pdfChat.body.data.uiPayload.find((c) => c.type === 'PDF_REPORT_CARD');
    assert.ok(pdfCard, 'Expected PDF_REPORT_CARD in uiPayload');
    assert.equal(pdfCard.visitCount, 1);
    assert.ok(pdfCard.downloadToken);

    // Verify ZERO medical secrets were ever passed into any prompt/ToolMessage sent to the LLM
    const newPromptsSerialized = JSON.stringify(recordedLlmPrompts.slice(promptIndexBefore));
    assert.equal(newPromptsSerialized.includes(pdfCard.downloadToken), false);
    assert.equal(
      newPromptsSerialized.includes('BÍ_MẬT_BỆNH_ÁN_VIÊM_DẠ_DÀY'),
      false,
      'Diagnosis/reason must NEVER be sent to OpenAI',
    );
    assert.equal(
      newPromptsSerialized.includes('THUỐC_BÍ_MẬT_OMEPRAZOLE_20MG'),
      false,
      'Prescription medicine must NEVER be sent to OpenAI',
    );

    const encodedToken = encodeURIComponent(pdfCard.downloadToken);

    // Patient B cannot download Patient A's PDF token
    const crossDownload = await fetch(`${baseUrl}/api/ai-agent/reports/${encodedToken}`, {
      headers: { Authorization: `Bearer ${patientBToken}` },
    });
    assert.equal(crossDownload.status, 404);

    // Patient A downloads PDF -> 200 application/pdf with valid %PDF header
    const okDownload = await fetch(`${baseUrl}/api/ai-agent/reports/${encodedToken}`, {
      headers: { Authorization: `Bearer ${patientAToken}` },
    });
    assert.equal(okDownload.status, 200);
    assert.equal(okDownload.headers.get('content-type'), 'application/pdf');
    const pdfBytes = Buffer.from(await okDownload.arrayBuffer());
    assert.equal(pdfBytes.subarray(0, 5).toString('ascii'), '%PDF-');
    assert.ok(pdfBytes.length > 500, 'Generated PDF should have non-trivial content');

    // Reusing the same one-time token a second time -> 404
    const replayDownload = await fetch(`${baseUrl}/api/ai-agent/reports/${encodedToken}`, {
      headers: { Authorization: `Bearer ${patientAToken}` },
    });
    assert.equal(replayDownload.status, 404);
  });

  it('7. Retroactive apply_voucher_to_appointment: previews discount in Confirm Card, applies atomically, blocks duplicate codes & cross-user access', async () => {
    assert.ok(bookedAppointmentId, 'Expected bookedAppointmentId from test 5');

    // Step A: Trigger apply_voucher_to_appointment via AI Agent -> pauses with CONFIRM_REQUIRED
    const applyChat = await apiJson('POST', '/api/ai-agent/chat', {
      token: patientAToken,
      body: { message: 'Áp mã voucher HEALTHCARE50K cho lịch vừa đặt' },
    });
    assert.equal(applyChat.status, 200);
    assert.ok(applyChat.body.data.interruptState);
    assert.equal(applyChat.body.data.interruptState.type, 'CONFIRM_REQUIRED');
    const confirmItem = applyChat.body.data.interruptState.items[0];
    assert.equal(confirmItem.actionType, 'APPLY_VOUCHER');
    assert.equal(confirmItem.summary.voucherCode, testVoucher.code);
    assert.equal(confirmItem.summary.originalFee, 200000);
    assert.equal(confirmItem.summary.discountAmount, 50000);
    assert.equal(confirmItem.summary.finalFee, 150000);

    // Confirm no voucher written before user approval
    const beforeDoc = await Appointment.findOne({ id: bookedAppointmentId }).lean();
    assert.equal(beforeDoc.voucherCode, null);

    // Step B: Patient approves -> updates Appointment & UserVoucher atomically
    const resumeRes = await apiJson('POST', '/api/ai-agent/resume', {
      token: patientAToken,
      body: { threadId: applyChat.body.data.threadId, approved: true },
    });
    assert.equal(resumeRes.status, 200);
    const appliedCard = resumeRes.body.data.uiPayload.find((c) => c.type === 'VOUCHER_APPLIED');
    assert.ok(appliedCard, 'Expected VOUCHER_APPLIED UI card');
    assert.equal(appliedCard.appointment.voucherCode, 'HEALTHCARE50K');
    assert.equal(appliedCard.appointment.originalAmount, 200000);
    assert.equal(appliedCard.appointment.discountAmount, 50000);
    assert.equal(appliedCard.appointment.finalAmount, 150000);

    const afterDoc = await Appointment.findOne({ id: bookedAppointmentId }).lean();
    assert.equal(afterDoc.voucherCode, 'HEALTHCARE50K');
    assert.equal(afterDoc.discountAmount, 50000);
    assert.equal(afterDoc.finalAmount, 150000);

    const uvDoc = await UserVoucher.findOne({
      userId: patientA.id,
      voucherId: testVoucher.id,
    }).lean();
    assert.ok(uvDoc);
    assert.equal(uvDoc.used, true);
    assert.equal(uvDoc.appointmentId, bookedAppointmentId);

    // Step C: Attempting to reapply the same voucher on the same appointment -> 409 VOUCHER_ALREADY_APPLIED
    const dupRest = await apiJson('POST', `/api/appointments/${bookedAppointmentId}/apply-voucher`, {
      token: patientAToken,
      body: { voucherCode: 'HEALTHCARE50K' },
    });
    assert.equal(dupRest.status, 409);

    // Step D: Patient B cannot apply voucher to Patient A's appointment -> 403
    const crossUserRest = await apiJson('POST', `/api/appointments/${bookedAppointmentId}/apply-voucher`, {
      token: patientBToken,
      body: { voucherCode: 'HEALTHCARE50K' },
    });
    assert.equal(crossUserRest.status, 403);
  });

  it('adds one discount to an existing ticket after confirmation and refuses another of either type', async () => {
    const pct = await Voucher.create({ code: 'SAVE20', type: 'DISCOUNT', discountValue: 20 });
    const another = await Voucher.create({ code: 'SAVE10', type: 'DISCOUNT', discountValue: 10 });
    const path = '/api/appointments/' + bookedAppointmentId + '/apply-voucher';
    const apply = (voucherCodes) => apiJson('POST', path, { token: patientAToken, body: { voucherCodes } });
    assert.equal((await apply(['SAVE20', 'SAVE10'])).status, 409);
    assert.equal((await apply(['SAVE20', 'SAVE10', 'HEALTHCARE50K'])).status, 400);
    const chat = await apiJson('POST', '/api/ai-agent/chat', {
      token: patientAToken,
      body: { message: `Áp ưu đãi cho lịch hẹn (appointmentId=${bookedAppointmentId}) (voucherCodes=["SAVE20"])` },
    });
    const summary = chat.body.data.interruptState.items[0].summary;
    assert.deepEqual(summary.appliedVouchers.map((v) => v.discountAmount), [40000, 50000]);
    assert.equal(summary.finalFee, 110000);
    assert.equal(await UserVoucher.countDocuments({ voucherId: pct.id, used: true }), 0);
    const done = await approve(chat.body.data.threadId);
    const booked = done.body.data.uiPayload[0].appointment;
    assert.equal(booked.finalAmount, 110000);
    assert.deepEqual(booked.appliedVouchers.map((v) => v.code), ['SAVE20', 'HEALTHCARE50K']);
    assert.equal((await apply(['SAVE10'])).status, 409);
    assert.equal(await UserVoucher.countDocuments({ voucherId: another.id, used: true }), 0);
    assert.equal(await UserVoucher.countDocuments({ appointmentId: bookedAppointmentId, used: true }), 2);
  });


  it('8. Superseded CONFIRM_REQUIRED cards are locked in thread history and technical IDs are stripped from display text', async () => {
    const promptIndexBefore = recordedLlmPrompts.length;

    // Turn 1: User message includes internal IDs (e.g. from interactive card) -> triggers CONFIRM_REQUIRED #1
    const rawMsg1 = `Đặt lịch slot 1 cho hồ sơ "Nguyễn Văn A" (profileIds=[${profileA.id}]) khung giờ 08:00 - 08:20 (shiftId=${activeShift.id}, slotId=1, specialtyId=${specialty1.id})`;
    const chat1 = await apiJson('POST', '/api/ai-agent/chat', {
      token: patientAToken,
      body: { message: rawMsg1 },
    });
    assert.equal(chat1.status, 200);
    assert.ok(chat1.body.data.interruptState);
    const threadId = chat1.body.data.threadId;

    // Verify LLM still received full technical IDs
    const promptsAfter1 = JSON.stringify(recordedLlmPrompts.slice(promptIndexBefore));
    assert.equal(promptsAfter1.includes(profileA.fullName), false);
    assert.equal(promptsAfter1.includes(`profileIds=[${profileA.id}]`), true);
    assert.equal(promptsAfter1.includes(`shiftId=${activeShift.id}`), true);

    // Turn 2 on same thread WITHOUT clicking Confirm #1: triggers CONFIRM_REQUIRED #2 -> #1 must be SUPERSEDED
    const rawMsg2 = `Đặt lịch slot 2 cho hồ sơ "Nguyễn Văn A" (profileIds=[${profileA.id}]) khung giờ 08:20 - 08:40 (shiftId=${activeShift.id}, slotId=2, specialtyId=${specialty1.id})`;
    const cleanDisplay2 = 'Đặt lịch slot 2 cho hồ sơ "Nguyễn Văn A" khung giờ 08:20 - 08:40';
    const chat2 = await apiJson('POST', '/api/ai-agent/chat', {
      token: patientAToken,
      body: {
        threadId,
        message: rawMsg2,
        displayMessage: cleanDisplay2,
      },
    });
    assert.equal(chat2.status, 200);
    assert.ok(chat2.body.data.interruptState);
    assert.equal(chat2.body.data.interruptState.items[0].summary.time, '08:20 - 08:40');

    assert.equal(JSON.stringify(recordedLlmPrompts.slice(promptIndexBefore)).includes(profileA.fullName), false);
    const staleId = chat1.body.data.interruptState.confirmationId;
    assert.notEqual(staleId, chat2.body.data.interruptState.confirmationId);
    for (const confirmationId of [staleId, undefined]) {
      const stale = await apiJson('POST', '/api/ai-agent/resume', {
        token: patientAToken, body: { threadId, confirmationId, approved: true },
      });
      assert.equal(stale.status, 409);
    }
    const staleVoice = await apiJson('POST', '/api/ai-agent/chat', {
      token: patientAToken, body: { threadId, confirmationId: staleId, message: 'Đồng ý' },
    });
    assert.equal(staleVoice.status, 409);

    // Verify thread list title and thread detail turns stripped all internal IDs and marked card #1 SUPERSEDED
    const listRes = await apiJson('GET', '/api/ai-agent/threads', { token: patientAToken });
    assert.equal(listRes.status, 200);
    const listedThread = listRes.body.data.find((t) => t.threadId === threadId);
    assert.ok(listedThread);
    assert.equal(listedThread.title.includes('profileIds='), false);
    assert.equal(listedThread.title.includes('shiftId='), false);

    const detailRes = await apiJson('GET', `/api/ai-agent/threads/${threadId}`, {
      token: patientAToken,
    });
    assert.equal(detailRes.status, 200);
    assert.equal(detailRes.body.data.hasPendingInterrupt, true);

    const userTurns = detailRes.body.data.turns.filter((t) => t.role === 'user');
    assert.equal(userTurns.length, 2);
    for (const ut of userTurns) {
      assert.equal(ut.text.includes('profileIds='), false, 'User bubble must hide profileIds');
      assert.equal(ut.text.includes('shiftId='), false, 'User bubble must hide shiftId');
      assert.equal(ut.text.includes('slotId='), false, 'User bubble must hide slotId');
      assert.equal(ut.text.includes('specialtyId='), false, 'User bubble must hide specialtyId');
    }
    assert.equal(userTurns[1].text, cleanDisplay2);

    const confirmCards = detailRes.body.data.turns
      .flatMap((t) => (Array.isArray(t.uiPayload) ? t.uiPayload : []))
      .filter((c) => c && c.type === 'CONFIRM_REQUIRED');
    assert.equal(confirmCards.length, 2);
    assert.equal(confirmCards[0].settledStatus, 'SUPERSEDED');
    assert.equal(confirmCards[1].settledStatus, undefined);

    // Step C: Reject CONFIRM_REQUIRED #2 -> both confirm cards are now settled (SUPERSEDED & CANCELLED)
    const rejectRes = await apiJson('POST', '/api/ai-agent/resume', {
      token: patientAToken,
      body: { threadId, approved: false },
    });
    assert.equal(rejectRes.status, 200);

    const afterRejectDetail = await apiJson('GET', `/api/ai-agent/threads/${threadId}`, {
      token: patientAToken,
    });
    assert.equal(afterRejectDetail.status, 200);
    assert.equal(afterRejectDetail.body.data.hasPendingInterrupt, false);
    const confirmCardsAfter = afterRejectDetail.body.data.turns
      .flatMap((t) => (Array.isArray(t.uiPayload) ? t.uiPayload : []))
      .filter((c) => c && c.type === 'CONFIRM_REQUIRED');
    assert.equal(confirmCardsAfter.length, 2);
    assert.equal(confirmCardsAfter[0].settledStatus, 'SUPERSEDED');
    assert.equal(confirmCardsAfter[1].settledStatus, 'CANCELLED');
  });

  it('hides SDK details from chat responses, then allows a clean retry', async (t) => {
    const payload = { token: patientBToken, body: { message: 'Cho tôi xem bác sĩ chuyên khoa nội tổng quát' } };
    const model = app.locals.__testAiAgentLlm;
    const mock = t.mock.method(model, 'invoke', async () => {
      throw new Error('[GoogleGenerativeAI Error] https://generativelanguage.googleapis.com Invalid JSON payload: unknown const');
    }, { times: 1 });
    const failed = await apiJson('POST', '/api/ai-agent/chat', payload);
    assert.equal(failed.status, 503);
    assert.equal(failed.body.error.code, 'AI_MODEL_UNAVAILABLE');
    assert.doesNotMatch(JSON.stringify(failed.body), /Google|generateContent|https:|const|payload|stack/i);
    const history = await apiJson('GET', '/api/ai-agent/threads', { token: patientBToken });
    assert.ok(history.body.data.every((thread) => thread.messageCount > 0));
    mock.mock.restore();
    const retried = await apiJson('POST', '/api/ai-agent/chat', payload);
    assert.equal(retried.status, 200);
    assert.equal(retried.body.data.uiPayload[0].type, 'DOCTOR_LIST');
    assert.equal(retried.body.data.uiPayload[0].items[0].id, doctorUser.id);
  });

  it('does not pass internal tool errors back to the model', async (t) => {
    const clinicInfo = require('../src/services/chatbotOps.service');
    t.mock.method(clinicInfo, 'getClinicHoursData', () => {
      throw new Error('internal test exception with private details');
    });
    const model = app.locals.__testAiAgentLlm;
    const script = model.invoke.bind(model);
    let toolReply;
    t.mock.method(model, 'invoke', async (messages) => {
      if (messages.at(-1)._getType() === 'tool') {
        toolReply = JSON.parse(messages.at(-1).content);
        return script(messages);
      }
      return new AIMessageClass({
        content: '', tool_calls: [{ id: 'clinic', name: 'get_clinic_info', args: {} }],
      });
    });
    const result = await apiJson('POST', '/api/ai-agent/chat', { body: { message: 'Giờ mở cửa?' } });
    assert.equal(result.status, 200);
    assert.equal(toolReply.code, 'TOOL_EXECUTION_ERROR');
    assert.doesNotMatch(toolReply.message, /private details/);
  });

  it('validates chat input and rate limits guests separately from patients', async (t) => {
    const { configService } = require('../src/config/config.service');
    t.mock.getter(configService, 'aiAgentRateLimitGuestMax', () => 1);
    const limited = (token) => fetch(baseUrl + '/api/ai-agent/chat', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json', 'x-test-rate-limit': '1',
        ...(token ? { Authorization: 'Bearer ' + token } : {}),
      },
      body: JSON.stringify({ message: ' ' }),
    });
    assert.equal((await limited()).status, 400);
    const blocked = await limited();
    assert.equal(blocked.status, 429);
    assert.equal((await blocked.json()).error.code, 'AI_AGENT_RATE_LIMITED');
    assert.equal((await limited(patientBToken)).status, 400);
  });

  it('loads public clinic, voucher and slot cards together and lists patient appointments', async (t) => {
    t.after(() => Appointment.deleteMany({ patientId: patientA.id, appointmentNo: /^OLD_CARD_/ }));
    await Appointment.create(Array.from({ length: 16 }, (_, i) => ({
      appointmentNo: 'OLD_CARD_' + i, patientId: patientA.id, doctorId: doctorUser.id,
      specialtyId: specialty1.id, shiftId: activeShift.id, appointmentDate: '2020-01-01',
      appointmentTime: '09:00', status: i % 2 ? 'CANCELLED' : 'EXPIRED', type: 'OFFLINE',
    })));
    const model = app.locals.__testAiAgentLlm;
    const script = model.invoke.bind(model);
    t.mock.method(model, 'invoke', async (messages) => {
      if (messages.at(-1)._getType() !== 'human') return script(messages);
      return new AIMessageClass({
        content: '',
        tool_calls: [
          { id: 'clinic', name: 'get_clinic_info', args: {} },
          { id: 'offers', name: 'get_events_vouchers', args: {} },
          { id: 'slots', name: 'get_available_slots', args: { doctorId: doctorUser.id, date: activeShift.date } },
          { id: 'my', name: 'get_my_appointments', args: {} },
        ],
      });
    });
    const res = await apiJson('POST', '/api/ai-agent/chat', {
      token: patientAToken, body: { message: 'Xem thông tin phòng khám, ưu đãi, giờ trống và lịch của tôi' },
    });
    assert.equal(res.status, 200);
    const cards = res.body.data.uiPayload;
    assert.deepEqual(cards.map((c) => c.type), ['CLINIC_INFO', 'EVENTS_VOUCHERS', 'SLOT_LIST', 'MY_APPOINTMENTS']);
    assert.ok(cards[2].slots.length);
    assert.ok(cards[3].appointments.some((a) => a.id === bookedAppointmentId));
  });

  async function requestWrite(t, name, args) {
    const model = app.locals.__testAiAgentLlm;
    const once = t.mock.method(model, 'invoke', async () => new AIMessageClass({
      content: '', tool_calls: [{ id: 'write_' + name, name, args }],
    }), { times: 1 });
    const res = await apiJson('POST', '/api/ai-agent/chat', {
      token: patientAToken, body: { message: 'Yêu cầu ' + name },
    });
    once.mock.restore();
    assert.equal(res.status, 200);
    assert.equal(res.body.data.interruptState.items[0].toolName, name);
    return res.body.data.threadId;
  }

  const approve = (threadId) => apiJson('POST', '/api/ai-agent/resume', {
    token: patientAToken, body: { threadId, approved: true },
  });

  it('keeps a committed profile card when the final model response fails and prevents duplicate approval', async (t) => {
    const fullName = 'Hồ sơ kiểm thử';
    const threadId = await requestWrite(t, 'create_patient_profile', {
      fullName, dob: '2000-02-20', phoneNumber: '0901112233', gender: 'Female', relationship: 'Em',
    });
    assert.equal(await PatientProfile.countDocuments({ fullName }), 0);
    t.mock.method(app.locals.__testAiAgentLlm, 'invoke', async () => {
      throw new Error('Gemini: Invalid JSON payload');
    });
    const result = await approve(threadId);
    assert.equal(result.status, 200);
    assert.doesNotMatch(result.body.data.text, /Gemini|payload/);
    assert.equal(result.body.data.uiPayload[0]?.type, 'PROFILE_CREATED');
    assert.equal((await approve(threadId)).status, 409);
    assert.equal(await PatientProfile.countDocuments({ fullName }), 1);
    const path = '/api/ai-agent/threads/' + threadId;
    const detail = await apiJson('GET', path, { token: patientAToken });
    assert.equal(detail.body.data.hasPendingInterrupt, false);
    assert.equal(detail.body.data.turns.at(-1).uiPayload[0].type, 'PROFILE_CREATED');
    assert.equal((await apiJson('DELETE', path, { token: patientAToken })).status, 200);
    assert.equal(await require('../src/models').AiThread.countDocuments({ threadId }), 0);
    for (const name of ['ai_agent_checkpoints', 'ai_agent_checkpoint_writes']) {
      assert.equal(await mongoose.connection.db.collection(name).countDocuments({ thread_id: threadId }), 0);
    }
    assert.equal((await apiJson('GET', path, { token: patientAToken })).status, 404);
  });

  it('registers an event only after the patient types confirmation', async (t) => {
    const { Event, EventRegistration } = require('../src/models');
    const event = await Event.create({
      title: 'Ngày sức khỏe', isEnabled: true, location: 'Phòng khám',
      startDate: new Date(Date.now() + 86400000), endDate: new Date(Date.now() + 172800000),
    });
    const threadId = await requestWrite(t, 'register_event', { eventId: event.id });
    assert.equal(await EventRegistration.countDocuments({ eventId: event.id }), 0);
    const result = await apiJson('POST', '/api/ai-agent/chat', {
      token: patientAToken, body: { threadId, message: 'Đồng ý' },
    });
    assert.equal(result.status, 200);
    assert.equal(result.body.data.approved, true);
    assert.equal(result.body.data.uiPayload[0]?.type, 'EVENT_REGISTERED');
    assert.equal(await EventRegistration.countDocuments({ eventId: event.id, userId: patientA.id }), 1);
  });

  it('requires separate approvals to move and cancel a visit', async (t) => {
    const shift = await DoctorShift.create({
      doctorId: doctorUser.id, date: new Date(Date.now() + 8 * 86400000).toISOString().slice(0, 10),
      shift: 'MORNING', startTime: '08:00', endTime: '11:00', status: 'ACTIVE',
      slots: [{ id: 1, slotNumber: 1, startTime: '08:00', endTime: '08:20', status: 'AVAILABLE' }],
    });
    const moveId = await requestWrite(t, 'reschedule_appointment', {
      appointmentId: bookedAppointmentId, newShiftId: shift.id, newSlotId: 1,
    });
    assert.equal(await Appointment.countDocuments({ shiftId: shift.id }), 0);
    const moved = await approve(moveId);
    assert.equal(moved.status, 200);
    assert.equal(moved.body.data.uiPayload[0]?.type, 'APPOINTMENT_RESCHEDULED');
    const newId = moved.body.data.uiPayload[0].appointment.id;
    assert.equal(await UserVoucher.countDocuments({ appointmentId: newId, used: true }), 2);
    assert.equal((await Appointment.findOne({ id: newId })).finalAmount, 110000);
    const cancelId = await requestWrite(t, 'cancel_appointment', { appointmentId: newId });
    assert.notEqual((await Appointment.findOne({ id: newId })).status, 'CANCELLED');
    const cancelled = await approve(cancelId);
    assert.equal(cancelled.status, 200);
    assert.equal(cancelled.body.data.uiPayload[0]?.type, 'APPOINTMENT_CANCELLED');
    assert.equal((await Appointment.findOne({ id: newId })).status, 'CANCELLED');
    assert.equal(await UserVoucher.countDocuments({ userId: patientA.id, used: true, appointmentId: newId }), 0);
  });

  it('books a pair in either order with a single approval and caps ticket value at the remaining balance', async () => {
    const ticket = await Voucher.create({ code: 'FULL', type: 'SERVICE_TICKET', discountValue: 250 });
    const shift = await DoctorShift.create({
      doctorId: doctorUser.id, date: new Date(Date.now() + 9 * 86400000).toISOString().slice(0, 10),
      shift: 'MORNING', startTime: '08:00', endTime: '11:00', status: 'ACTIVE',
      slots: [{ id: 1, slotNumber: 1, startTime: '08:00', endTime: '08:20', status: 'AVAILABLE' }],
    });
    const before = recordedLlmPrompts.length;
    const plain = await apiJson('POST', '/api/ai-agent/chat', {
      token: patientAToken,
      body: { message: `Đặt lịch khám cho hồ sơ (profileIds=[${profileA.id}]) với BS ngày mai (shiftId=${shift.id}, slotId=1, specialtyId=${specialty1.id}), triệu chứng/lý do khám: đau vai` },
    });
    assert.equal(plain.body.data.interruptState.items[0].summary.symptoms, 'đau vai');
    assert.equal(recordedLlmPrompts.length, before);
    const message = `Đặt lịch khám cho hồ sơ "A" (profileIds=[${profileA.id}]) với BS ngày mai (shiftId=${shift.id}, slotId=1, specialtyId=${specialty1.id}) (voucherCodes=["FULL","SAVE20"])`;
    const preview = await apiJson('POST', '/api/ai-agent/chat', { token: patientAToken, body: { message } });
    const summary = preview.body.data.interruptState.items[0].summary;
    assert.equal(summary.finalFee, 0);
    assert.deepEqual(summary.appliedVouchers.map((v) => v.discountAmount), [40000, 160000]);
    assert.equal(await UserVoucher.countDocuments({ voucherId: ticket.id, used: true }), 0);
    const result = await approve(preview.body.data.threadId);
    const appointment = result.body.data.uiPayload[0].appointment;
    assert.equal(appointment.finalAmount, 0);
    assert.equal(appointment.appliedVouchers.length, 2);
    assert.equal(await UserVoucher.countDocuments({ appointmentId: appointment.id, used: true }), 2);
  });

  it('rejects same-type pairs and restores the first code if the second has already been used', async () => {
    const service = require('../src/services/voucher.service');
    const first = await Voucher.create({ code: 'NEW15', type: 'DISCOUNT', discountValue: 15 });
    const consume = (voucherCodes) => service.consumeBookingVouchers(patientA.id, { voucherCodes }, 200000);
    await assert.rejects(consume(['FULL', 'HEALTHCARE50K']), { code: 'VOUCHER_TYPE_CONFLICT' });
    await assert.rejects(consume(['NEW15', 'SAVE10']), { code: 'VOUCHER_TYPE_CONFLICT' });
    await assert.rejects(consume(['NEW15', 'FULL']), { code: 'VOUCHER_ALREADY_USED' });
    assert.equal(await UserVoucher.countDocuments({ voucherId: first.id, used: true }), 0);
    await Voucher.create({ code: 'OLDEXP', type: 'SERVICE_TICKET', discountValue: 20, expiryDate: new Date(0) });
    await assert.rejects(consume(['NEW15', 'OLDEXP']), { code: 'VOUCHER_EXPIRED' });
    assert.equal(await UserVoucher.countDocuments({ voucherId: first.id, used: true }), 0);
  });

  it('serves all six shortcuts without model calls and keeps guest and patient data separate', async () => {
    const before = recordedLlmPrompts.length;
    const chat = async (message, token) => {
      const response = await apiJson('POST', '/api/ai-agent/chat', { token, body: { message } });
      assert.equal(response.status, 200, message);
      return response.body.data.uiPayload;
    };
    const visits = 'Kiểm tra danh sách lịch hẹn sắp tới và hồ sơ bệnh nhân của tôi';
    const pdf = 'Xuất báo cáo PDF tổng hợp lịch sử khám bệnh và đơn thuốc cho tôi';
    const cases = [
      ['Cho tôi xem danh sách các bác sĩ đang khám tại phòng khám', ['DOCTOR_LIST']],
      ['Phòng khám hiện có những chuyên khoa nào?', ['SPECIALTY_LIST']],
      ['Tôi muốn đặt lịch khám nhanh, hãy gợi ý chuyên khoa và các khung giờ trống gần nhất',
        ['SPECIALTY_LIST', 'PATIENT_PROFILES', 'SLOT_LIST']],
      [visits, ['MY_APPOINTMENTS', 'PATIENT_PROFILES']],
      ['Hiện có sự kiện sức khỏe, mã giảm giá hay vé dịch vụ nào đang mở không?', ['EVENTS_VOUCHERS']],
      [pdf, ['PDF_REPORT_CARD']],
    ];
    for (const [message, expected] of cases) {
      const cards = await chat(message, patientAToken);
      assert.deepEqual(cards.map((c) => c.type), expected, message);
    }
    for (const message of [visits, pdf]) {
      assert.deepEqual((await chat(message)).map((c) => c.type), ['REQUIRE_LOGIN']);
    }
    const other = await chat(visits, patientBToken);
    assert.ok(other[1].profiles.every((p) => p.id !== profileA.id));
    assert.equal(recordedLlmPrompts.length, before);
  });

  it('streams public cards before narration, saves one final reply and preserves HTTP role checks', async (t) => {
    const request = (token) => fetch(baseUrl + '/api/ai-agent/chat', {
      method: 'POST',
      headers: { Accept: 'text/event-stream', 'Content-Type': 'application/json', Authorization: 'Bearer ' + token },
      body: JSON.stringify({ message: 'Tra cứu bác sĩ theo chuyên khoa' }),
    });
    assert.equal((await request(doctorToken)).status, 403);
    let release;
    const gate = new Promise((resolve) => { release = resolve; });
    let released = false;
    const timer = setTimeout(() => { released = true; release(); }, 3500);
    t.mock.method(app.locals.__testAiAgentLlm, 'invoke', async (messages) => {
      if (messages.at(-1)._getType() === 'human') {
        return new AIMessageClass({ content: '', tool_calls: [{ name: 'get_doctors', id: 'early', args: {} }] });
      }
      await gate;
      return new AIMessageClass('Mời bạn chọn bác sĩ.');
    });
    let output = '';
    try {
      const res = await request(patientBToken);
      assert.match(res.headers.get('content-type'), /text\/event-stream/);
      const decoder = new TextDecoder();
      for await (const bytes of res.body) {
        output += decoder.decode(bytes, { stream: true });
        if (output.includes('DOCTOR_LIST')) release();
      }
      assert.equal(released, false);
    } finally {
      clearTimeout(timer);
      release();
    }
    assert.match(output, /^event: cards/);
    assert.equal(output.match(/event: done/g)?.length, 1);
    const done = JSON.parse(output.split('event: done\ndata: ')[1]);
    assert.equal(done.text, 'Mời bạn chọn bác sĩ.');
    const history = await apiJson('GET', '/api/ai-agent/threads/' + done.threadId, { token: patientBToken });
    assert.equal(history.body.data.turns.filter((turn) => turn.role === 'assistant').length, 1);
  });

  it('transcribes patient/guest voice via /api/ai-agent/transcribe with validation, role checks and hallucination filtering', async () => {
    // Valid WebM/EBML header magic bytes (1A 45 DF A3)
    const fakeAudio = Buffer.alloc(1024, 0x41);
    fakeAudio[0] = 0x1a;
    fakeAudio[1] = 0x45;
    fakeAudio[2] = 0xdf;
    fakeAudio[3] = 0xa3;
    const postVoice = async ({ buffer, filename = 'voice.webm', mime = 'audio/webm', token = null } = {}) => {
      const form = new FormData();
      if (buffer) {
        form.append('audio', new Blob([buffer], { type: mime }), filename);
      }
      const headers = {};
      if (token) headers.Authorization = `Bearer ${token}`;
      const res = await fetch(`${baseUrl}/api/ai-agent/transcribe`, {
        method: 'POST',
        headers,
        body: form,
      });
      const body = await res.json().catch(() => ({}));
      return { status: res.status, body };
    };

    try {
      // 1. Happy path for authenticated Patient
      app.locals.__testAiAgentTranscriber = async () => ({
        text: '  Tôi muốn đặt lịch khám khoa Nội sáng mai.  ',
        provider: 'mock',
        model: 'mock-stt',
      });
      const okPatient = await postVoice({ buffer: fakeAudio, token: patientAToken });
      assert.equal(okPatient.status, 200);
      assert.equal(okPatient.body.data.text, 'Tôi muốn đặt lịch khám khoa Nội sáng mai.');
      assert.equal(okPatient.body.data.provider, 'mock');

      // 2. Happy path for Guest (optionalAuthenticate)
      const okGuest = await postVoice({ buffer: fakeAudio });
      assert.equal(okGuest.status, 200);
      assert.equal(okGuest.body.data.text, 'Tôi muốn đặt lịch khám khoa Nội sáng mai.');

      // 3. Silence hallucination gets sanitized to empty string
      app.locals.__testAiAgentTranscriber = async () => ({
        text: 'Cảm ơn các bạn đã xem video.',
        provider: 'mock',
        model: 'mock-stt',
      });
      const hallu = await postVoice({ buffer: fakeAudio, token: patientAToken });
      assert.equal(hallu.status, 200);
      assert.equal(hallu.body.data.text, '');

      // 4. Staff role (Doctor) is blocked with 403 FORBIDDEN_ROLE
      const staffBlocked = await postVoice({ buffer: fakeAudio, token: doctorToken });
      assert.equal(staffBlocked.status, 403);
      assert.equal(staffBlocked.body.error.code, 'FORBIDDEN_ROLE');

      // 5. Missing audio file -> 400 MISSING_AUDIO_FILE
      const missingFile = await postVoice({ token: patientAToken });
      assert.equal(missingFile.status, 400);
      assert.equal(missingFile.body.error.code, 'MISSING_AUDIO_FILE');

      // 6. Audio too short (< 100 bytes) -> 400 AUDIO_TOO_SHORT
      const tinyFile = await postVoice({ buffer: Buffer.from('tiny'), token: patientAToken });
      assert.equal(tinyFile.status, 400);
      assert.equal(tinyFile.body.error.code, 'AUDIO_TOO_SHORT');

      // 7. Unsupported MIME type -> 400 UNSUPPORTED_AUDIO_TYPE
      const badMime = await postVoice({
        buffer: fakeAudio,
        filename: 'not-audio.txt',
        mime: 'text/plain',
        token: patientAToken,
      });
      assert.equal(badMime.status, 400);
      assert.equal(badMime.body.error.code, 'UNSUPPORTED_AUDIO_TYPE');

      // 7b. Spoofed MIME with non-audio binary bytes -> 400 INVALID_AUDIO_SIGNATURE (H6)
      const spoofedPayload = Buffer.alloc(1024, 0x41);
      const spoofedRes = await postVoice({
        buffer: spoofedPayload,
        filename: 'fake.webm',
        mime: 'audio/webm',
        token: patientAToken,
      });
      assert.equal(spoofedRes.status, 400);
      assert.equal(spoofedRes.body.error.code, 'INVALID_AUDIO_SIGNATURE');

      // 8. Oversized audio (> 5 MB) -> 413 FILE_TOO_LARGE
      const tooBig = await postVoice({
        buffer: Buffer.alloc(5 * 1024 * 1024 + 512, 0x42),
        token: patientAToken,
      });
      assert.equal(tooBig.status, 413);
      assert.equal(tooBig.body.error.code, 'FILE_TOO_LARGE');
    } finally {
      delete app.locals.__testAiAgentTranscriber;
    }
  });

  it('matches natural Vietnamese voice confirmation and rejection phrases safely', async () => {
    const { matchVoiceConfirmDecision } = await import('../src/services/ai/clinic.graph.mjs');

    assert.equal(matchVoiceConfirmDecision('Xác nhận'), 'approve');
    assert.equal(matchVoiceConfirmDecision('Đồng ý đặt lịch.'), 'approve');
    assert.equal(matchVoiceConfirmDecision('Xác nhận giúp tôi!'), 'approve');
    assert.equal(matchVoiceConfirmDecision('Chốt lịch này nhé'), 'approve');
    assert.equal(matchVoiceConfirmDecision('Dạ đồng ý'), 'approve');

    assert.equal(matchVoiceConfirmDecision('Hủy'), 'reject');
    assert.equal(matchVoiceConfirmDecision('Thôi không đặt nữa.'), 'reject');
    assert.equal(matchVoiceConfirmDecision('Không đồng ý'), 'reject');
    assert.equal(matchVoiceConfirmDecision('Hủy bỏ giúp tôi'), 'reject');
    assert.equal(matchVoiceConfirmDecision('Đừng đặt'), 'reject');

    for (const text of ['Xác nhận?', 'Tôi phải xác nhận ở đâu?', 'Đồng ý nếu đổi giờ', 'Xác nhận, tôi đang khó thở']) {
      assert.equal(matchVoiceConfirmDecision(text), null);
    }
    // Topic changes / normal questions must NOT be hijacked as confirm or reject
    assert.equal(matchVoiceConfirmDecision('Đổi sang 10 giờ sáng ngày mai được không?'), null);
    assert.equal(matchVoiceConfirmDecision('Cho tôi xem danh sách bác sĩ khoa Mắt'), null);
  });

  it('synthesizes female Vietnamese TTS via /api/ai-agent/tts, wraps raw PCM into RIFF WAV, and enforces role/input validation', async () => {
    const rawPcm = Buffer.alloc(4800, 0x10);
    const postTts = async (body, token = null) => {
      const headers = { 'Content-Type': 'application/json' };
      if (token) headers.Authorization = `Bearer ${token}`;
      return fetch(`${baseUrl}/api/ai-agent/tts`, {
        method: 'POST',
        headers,
        body: JSON.stringify(body),
      });
    };

    try {
      app.locals.__testAiAgentSynthesizer = async () => ({
        buffer: rawPcm,
        mimeType: 'audio/L16;codec=pcm;rate=24000',
        provider: 'mock',
        model: 'mock-tts',
        voice: 'Aoede',
      });

      // 1. Authenticated Patient receives valid RIFF WAVE wrapped from raw PCM
      const okPatient = await postTts({ text: 'Xin chào bác, đặt lịch khám thành công.' }, patientAToken);
      assert.equal(okPatient.status, 200);
      assert.match(okPatient.headers.get('content-type') || '', /audio\/wav/);
      assert.equal(okPatient.headers.get('x-tts-voice'), 'Aoede');
      const wavBuf = Buffer.from(await okPatient.arrayBuffer());
      assert.equal(wavBuf.subarray(0, 4).toString('ascii'), 'RIFF');
      assert.equal(wavBuf.subarray(8, 12).toString('ascii'), 'WAVE');
      assert.equal(wavBuf.length, 44 + rawPcm.length);
      assert.equal(wavBuf.readUInt32LE(24), 24000);

      // 2. Guest also allowed on /api/ai-agent/tts
      const okGuest = await postTts({ text: 'Chào mừng đến với Nano Clinic.' });
      assert.equal(okGuest.status, 200);

      // 3. Staff role (Doctor) blocked with 403 FORBIDDEN_ROLE
      const staffBlocked = await postTts({ text: 'Xin chào' }, doctorToken);
      assert.equal(staffBlocked.status, 403);
      const staffBody = await staffBlocked.json();
      assert.equal(staffBody.error.code, 'FORBIDDEN_ROLE');

      // 4. Empty text -> 400 VALIDATION_ERROR
      const emptyRes = await postTts({ text: '   ' }, patientAToken);
      assert.equal(emptyRes.status, 400);
      const emptyBody = await emptyRes.json();
      assert.equal(emptyBody.error.code, 'VALIDATION_ERROR');

      // 5. Overly long text (> 1200 chars) -> 400 VALIDATION_ERROR
      const longRes = await postTts({ text: 'a'.repeat(1300) }, patientAToken);
      assert.equal(longRes.status, 400);
    } finally {
      delete app.locals.__testAiAgentSynthesizer;
    }
  });

  it('invalidates public doctor data after edits', async () => {
    const doctors = async () => (await apiJson('POST', '/api/ai-agent/chat', {
      body: { message: 'Xem bác sĩ' },
    })).body.data.uiPayload[0].items;
    assert.ok((await doctors()).some((d) => d.id === doctorUser.id));
    await User.updateOne({ id: doctorUser.id }, { $set: { isEnable: false } });
    assert.ok(!(await doctors()).some((d) => d.id === doctorUser.id));
    await User.updateOne({ id: doctorUser.id }, { $set: { isEnable: true } });
  });

  it('Security Hardening (H5/H6/H7/M4/M1): guest session binding, PHI redaction, PDF token redaction, budgets & atomic resume lock', async () => {
    const { AiThread, AiUsage } = require('../src/models');
    const { sanitizeLogUrl } = require('../src/middlewares/logger.middleware');

    const { cleanupAiThreads } = require('../src/jobs/aiThreadCleanup.job');
    const guest = await apiJson('POST', '/api/ai-agent/chat', { body: { message: 'Xin chào' } });
    const expiredId = guest.body.data.threadId;
    const checkpoints = mongoose.connection.db.collection('ai_agent_checkpoints');
    const writes = mongoose.connection.db.collection('ai_agent_checkpoint_writes');
    const liveId = (await apiJson('POST', '/api/ai-agent/chat', { body: { message: 'Xin chào' } })).body.data.threadId;
    assert.ok(await writes.countDocuments({ thread_id: expiredId }));
    assert.ok(await checkpoints.countDocuments({ thread_id: expiredId }));
    await AiThread.updateOne({ threadId: expiredId }, { $set: { expiresAt: new Date(0) } });
    await cleanupAiThreads();
    assert.equal(await checkpoints.countDocuments({ thread_id: expiredId }), 0);
    assert.equal(await writes.countDocuments({ thread_id: expiredId }), 0);
    assert.ok(await checkpoints.countDocuments({ thread_id: liveId }));
    assert.ok(await writes.countDocuments({ thread_id: liveId }));
    assert.equal(await AiThread.countDocuments({ threadId: expiredId }), 0);

    for (const endpoint of ['chat', 'transcribe', 'tts']) {
      const invalid = await apiJson('POST', '/api/ai-agent/' + endpoint, {
        token: 'invalid-test-token', body: { message: 'Xin chào' },
      });
      assert.equal(invalid.status, 401);
      assert.equal(invalid.cookie.includes('ai_guest_sid='), false);
    }

    const restore = await apiJson('POST', '/api/ai-agent/chat', { body: { message: 'Xin chào' } });
    const path = '/api/ai-agent/threads/' + restore.body.data.threadId + '/open';
    assert.equal((await apiJson('POST', path, { token: patientAToken })).status, 404);
    const opened = await apiJson('POST', path, { token: patientAToken, cookie: restore.cookie });
    assert.equal(opened.status, 200);
    assert.equal(opened.body.data.turns[0].text, 'Xin chào');
    assert.equal((await apiJson('POST', path, { token: patientBToken, cookie: restore.cookie })).status, 404);
    assert.equal((await apiJson('POST', path, { token: patientAToken })).status, 200);

    // H5.1: Reject client-supplied unknown/attacker threadId (no thread fixation)
    const fixationRes = await apiJson('POST', '/api/ai-agent/chat', {
      body: { threadId: 'thr_attacker_fixed_id_12345', message: 'Xin chào' },
    });
    assert.equal(fixationRes.status, 404);
    assert.equal(fixationRes.body.error.code, 'THREAD_NOT_FOUND');

    // H5.2: Guest A thread cannot be hijacked by Guest B (missing cookie) or blindly adopted by Patient A without matching cookie
    const guestA = await apiJson('POST', '/api/ai-agent/chat', {
      body: { message: 'Xin chào từ khách A' },
    });
    assert.equal(guestA.status, 200);
    assert.ok(guestA.cookie.includes('ai_guest_sid='));

    const guestBHijack = await apiJson('POST', '/api/ai-agent/chat', {
      body: { threadId: guestA.body.data.threadId, message: 'Đọc lén khách A' },
    });
    assert.equal(guestBHijack.status, 404);

    const blindAdopt = await apiJson('POST', '/api/ai-agent/chat', {
      token: patientAToken,
      body: { threadId: guestA.body.data.threadId, message: 'Chiếm thread không có cookie' },
    });
    assert.equal(blindAdopt.status, 404);

    // H5.3: Same browser (matching ai_guest_sid cookie) logging in as Patient A seamlessly adopts own thread
    const legitAdopt = await apiJson('POST', '/api/ai-agent/chat', {
      token: patientAToken,
      cookie: guestA.cookie,
      body: { threadId: guestA.body.data.threadId, message: 'Tiếp tục sau khi đăng nhập' },
    });
    assert.equal(legitAdopt.status, 200);
    const adoptedDoc = await AiThread.findOne({ threadId: guestA.body.data.threadId }).lean();
    assert.equal(adoptedDoc.userId, patientA.id);
    assert.equal(adoptedDoc.guestSessionHash, null);
    assert.equal(adoptedDoc.expiresAt, null);

    // H7: get_patient_profiles NEVER sends sensitive PII/PHI (phoneNumber, email, dob, allergies, medicalHistory) to LLM
    const promptBeforeProfiles = recordedLlmPrompts.length;
    const profChat = await apiJson('POST', '/api/ai-agent/chat', {
      token: patientAToken,
      body: { message: 'Cho tôi xem hồ sơ' },
    });
    assert.equal(profChat.status, 200);
    const uiCard = profChat.body.data.uiPayload.find((c) => c.type === 'PATIENT_PROFILES');
    assert.ok(uiCard, 'UI card must still be delivered directly to patient browser');
    assert.equal(uiCard.profiles[0].phoneNumber, '0901112222');

    const sentToLlm = JSON.stringify(recordedLlmPrompts.slice(promptBeforeProfiles));
    assert.equal(sentToLlm.includes(profileA.fullName), false);
    assert.equal(sentToLlm.includes('0901112222'), false, 'Phone number must NOT be sent to LLM');
    assert.equal(sentToLlm.includes(patientA.email), false, 'Email must NOT be sent to LLM');
    assert.equal(sentToLlm.includes('1995-05-10'), false, 'DOB must NOT be sent to LLM');
    assert.equal(sentToLlm.includes('DỊ_ỨNG_BÍ_MẬT_PENICILLIN'), false, 'Allergies must NOT be sent to LLM');
    assert.equal(sentToLlm.includes('TIỀN_SỬ_BÍ_MẬT_HEN_PHẾ_QUẢN'), false, 'Medical history must NOT be sent to LLM');

    // M1: Persisted PDF_REPORT_CARD in MongoDB & thread detail MUST NOT expose raw downloadToken
    const pdfTurn = await apiJson('POST', '/api/ai-agent/chat', {
      token: patientAToken,
      body: { message: 'Hãy xuất pdf lịch sử khám cho tôi' },
    });
    assert.equal(pdfTurn.status, 200);
    const livePdfCard = pdfTurn.body.data.uiPayload.find((c) => c.type === 'PDF_REPORT_CARD');
    assert.ok(livePdfCard?.downloadToken, 'Live response should include downloadToken');

    const storedThread = await AiThread.findOne({ threadId: pdfTurn.body.data.threadId }).lean();
    assert.equal(
      JSON.stringify(storedThread.turns).includes(livePdfCard.downloadToken),
      false,
      'downloadToken must NEVER be persisted in ai_threads.turns',
    );
    const detailRes = await apiJson('GET', `/api/ai-agent/threads/${pdfTurn.body.data.threadId}`, {
      token: patientAToken,
    });
    assert.equal(detailRes.status, 200);
    assert.equal(
      JSON.stringify(detailRes.body.data.turns).includes(livePdfCard.downloadToken),
      false,
      'Thread history API must NOT expose raw downloadToken',
    );

    // M1: Logger URL sanitizer redacts query tokens and PDF report path tokens
    assert.equal(
      sanitizeLogUrl('/api/ai-agent/reports/secret-token-123?foo=bar'),
      '/api/ai-agent/reports/[REDACTED]?[REDACTED]',
    );
    assert.equal(sanitizeLogUrl('/oauth2/callback?code=abc&state=xyz'), '/oauth2/callback?[REDACTED]');

    // M4: Atomic single-flight lock rejects concurrent double-resume on same interrupt
    const pendingRes = await apiJson('POST', '/api/ai-agent/chat', {
      token: patientAToken,
      body: { message: 'Tôi muốn đặt lịch slot 1' },
    });
    assert.equal(pendingRes.status, 200);
    assert.ok(pendingRes.body.data.interruptState);
    const raceThreadId = pendingRes.body.data.threadId;

    const [r1, r2] = await Promise.all([
      apiJson('POST', '/api/ai-agent/resume', {
        token: patientAToken,
        body: { threadId: raceThreadId, approved: false },
      }),
      apiJson('POST', '/api/ai-agent/resume', {
        token: patientAToken,
        body: { threadId: raceThreadId, approved: false },
      }),
    ]);
    const statuses = [r1.status, r2.status].sort((a, b) => a - b);
    assert.deepEqual(statuses, [200, 409], 'Concurrent double-resume must allow exactly one 200 and reject the duplicate with 409');

    // H6: Enforce AI_PROCESSING_ENABLED=false (503 AI_DISABLED) & AI_AGENT_DAILY_BUDGET=0 (429 AI_DAILY_BUDGET_EXCEEDED)
    const prevEnabled = process.env.AI_PROCESSING_ENABLED;
    const prevBudget = process.env.AI_AGENT_DAILY_BUDGET;
    try {
      process.env.AI_PROCESSING_ENABLED = 'false';
      const disabledRes = await apiJson('POST', '/api/ai-agent/chat', {
        token: patientAToken,
        body: { message: 'Xin chào khi AI đang tắt' },
      });
      assert.equal(disabledRes.status, 503);
      assert.equal(disabledRes.body.error.code, 'AI_DISABLED');

      process.env.AI_PROCESSING_ENABLED = 'true';
      process.env.AI_AGENT_DAILY_BUDGET = '0';
      const budgetRes = await apiJson('POST', '/api/ai-agent/chat', {
        token: patientAToken,
        body: { message: 'Xin chào khi hết ngân sách' },
      });
      assert.equal(budgetRes.status, 429);
      assert.equal(budgetRes.body.error.code, 'AI_DAILY_BUDGET_EXCEEDED');

      const usageDoc = await AiUsage.findOne({ purpose: 'ai_agent' }).lean();
      assert.ok(usageDoc && usageDoc.count > 0, 'Expected ai_agent usage counter to be recorded in AiUsage');
    } finally {
      if (prevEnabled === undefined) delete process.env.AI_PROCESSING_ENABLED;
      else process.env.AI_PROCESSING_ENABLED = prevEnabled;
      if (prevBudget === undefined) delete process.env.AI_AGENT_DAILY_BUDGET;
      else process.env.AI_AGENT_DAILY_BUDGET = prevBudget;
    }
  });

  it('expires unpaid bookings, releases held vouchers and counts missed visits once', async () => {
    const { runNoShowScan } = require('../src/jobs/noShow.job');
    const visit = (status, fields = {}) => Appointment.create({
      appointmentNo: 'SCAN_' + status, patientId: patientB.id, doctorId: doctorUser.id,
      specialtyId: specialty1.id, shiftId: activeShift.id, appointmentDate: '2020-01-01',
      appointmentTime: '09:00', status, type: 'OFFLINE', ...fields,
    });
    const pending = await visit('PENDING_CONFIRMATION');
    const absent = await visit('CONFIRMED');
    const partial = await visit('CONFIRMED', {
      appointmentNo: 'SCAN_PARTIAL', patients: [{ fullName: 'B', checkedInAt: new Date() }],
    });
    const held = await UserVoucher.create({
      userId: patientB.id, voucherId: testVoucher.id, appointmentId: pending.id, used: true,
    });
    const count = async () => (await User.findOne({ id: patientB.id })).noShowCount || 0;
    const before = await count();
    await runNoShowScan();
    await runNoShowScan();
    assert.equal((await Appointment.findOne({ id: pending.id })).status, 'EXPIRED');
    assert.equal((await UserVoucher.findOne({ id: held.id })).used, false);
    assert.equal((await Appointment.findOne({ id: absent.id })).status, 'NO_SHOW');
    assert.equal((await Appointment.findOne({ id: partial.id })).status, 'CONFIRMED');
    assert.equal(await count(), before + 1);
  });
});

it('isolates a profile PDF from shared visit details and other patients', () => {
  const { visitForReport } = require('../src/services/ai/pdfReport.service');
  const visit = { reason: 'shared', intake: { symptoms: 'shared' }, patients: [
    { id: 1, fullName: 'A', intake: { symptoms: 'first' } }, { id: 2, fullName: 'B' },
  ] };
  const scoped = visitForReport(visit, 1);
  assert.deepEqual(scoped.patients, [visit.patients[0]]);
  assert.equal(scoped.intake.symptoms, 'first');
  assert.equal(scoped.reason, null);
  assert.equal(scoped.groupDetailsHidden, true);
  assert.equal(visitForReport(visit, null), visit);
});
