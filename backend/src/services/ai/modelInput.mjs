import { AIMessage, HumanMessage } from '@langchain/core/messages';

// Trim the model input only, never the checkpoint or the visible conversation.
// Keep complete human turns so tool calls, results and Gemini signatures stay together.
export function recentMessages(messages, maxTurns = 6, maxChars = 18000) {
  let start = messages.length;
  let turns = 0;
  let size = 0;
  for (let i = messages.length - 1; i >= 0; i--) {
    const msg = messages[i];
    size += typeof msg.content === 'string' ? msg.content.length : JSON.stringify(msg.content || []).length;
    if (msg._getType() !== 'human') continue;
    if (turns >= 2 && size > maxChars) break;
    start = i;
    if (++turns >= maxTurns) break;
  }
  // Card selections are local graph actions, not provider-generated function calls.
  // Only the final message with its appointment references belongs in the LLM context.
  return messages.slice(start === messages.length ? 0 : start).filter((msg) =>
    !msg.tool_call_id?.startsWith('offer_') && !msg.tool_calls?.some((tc) => tc.id?.startsWith('offer_'))
  ).map((msg) => {
    if (msg._getType() === 'human' && typeof msg.content === 'string' && /\(profileIds?=/.test(msg.content)) {
      // Keep technical IDs from earlier cards. Names and intake belong to the UI.
      return new HumanMessage(msg.content
        .replace(/"[^"]*" (?=\(profileIds?=)/gu, '')
        .replace(/, triệu chứng\/lý do khám: [\s\S]*$/u, ''));
    }
    const refs = msg.additional_kwargs?.clinicRefs;
    if (msg._getType() !== 'ai' || !refs || !Object.keys(refs).length) return msg;
    const safeRefs = refs.profiles ? { ...refs, profiles: refs.profiles.map(([id]) => [id]) } : refs;
    return new AIMessage(msg.content + '\nTham chiếu thẻ đã hiển thị (dữ liệu cũ): ' + JSON.stringify(safeRefs));
  });
}

const booking = [
  'get_specialties', 'get_doctors', 'get_available_slots', 'get_patient_profiles',
  'get_events_vouchers', 'get_my_appointments', 'create_patient_profile', 'create_appointment',
];

// Only narrow on positive intent signals. Ambiguous follow-ups and complex cases
// retain the full tool set. Permissions and the write guard remain in the graph.
export function toolsForTurn(tools, messages, complex = false) {
  const lastHuman = messages.findLast((m) => m._getType() === 'human');
  if (complex || typeof lastHuman?.content !== 'string') return tools;
  const q = lastHuman.content.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replaceAll('đ', 'd');
  // Short follow-ups can refer to an older booking, voucher, event or report.
  if (messages.indexOf(lastHuman) > 0 && !/\b(?:slotid|shiftid|profileids?|appointmentid|eventid)=/.test(q)) {
    return tools;
  }
  const names = new Set();
  const add = (...keys) => keys.forEach((k) => names.add(k));
  if (/dia chi|mo cua|dong cua|gio lam|lien he|hotline|so dien thoai|gui xe|dau xe|bang gia|gia kham|phi kham|chi phi/.test(q))
    add('get_clinic_info');
  if (/bac si|chuyen khoa|chuyen nganh|specialtyid|doctorid/.test(q))
    add('get_specialties', 'get_doctors', 'get_available_slots');
  if (/dang ky kham|dat lich|dat hen|dat kham|kham voi|hen kham|muon kham|kham nhanh|gio trong|lich trong|khung gio|slot|shiftid|trieu chung|toi bi |dau (?!xe)|sot /.test(q))
    add(...booking);
  if (/lich hen|lich kham|appointmentid|ma lich|lich su kham/.test(q))
    add('get_my_appointments', 'get_patient_profiles');
  if (/\bhuy\b|doi bac si|doi lich|doi gio|doi ngay|doi ca|doi hen|chuyen lich|doi sang|doi qua|doi thoi gian|doi khung gio|thay doi|reschedule/.test(q))
    add('get_my_appointments', 'reschedule_appointment', 'cancel_appointment', 'get_available_slots', 'get_doctors');
  if (/ho so|profileid|nguoi than/.test(q))
    add('get_patient_profiles', 'create_patient_profile', 'get_my_appointments');
  if (/su kien|eventid|hoi thao|dang ky/.test(q)) add('get_events_vouchers', 'register_event');
  if (/voucher|giam gia|uu dai|ve dich vu|ap ma|dung ma/.test(q))
    add('get_events_vouchers', 'get_my_appointments', 'apply_voucher_to_appointment', 'register_event');
  if (/pdf|bao cao|don thuoc|xuat lich su/.test(q)) add('export_medical_pdf', 'get_patient_profiles', 'get_my_appointments');
  if (!names.size) return tools;
  return tools.filter((tool) => names.has(tool.name));
}
