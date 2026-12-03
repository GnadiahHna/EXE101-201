const { z } = require('zod');
const { configService } = require('../../config/config.service');

const FINAL_ANSWER_TOOL_NAME = 'final_answer';

const FINAL_ANSWER_INTENTS = [
  'greeting',
  'thanks',
  'clinic_info',
  'clinic_hours',
  'clinic_address',
  'clinic_pricing',
  'clinic_voucher',
  'clinic_specialties',
  'clinic_booking_guide',
  'symptom_triage',
  'specialty_not_available',
  'booking_help',
  'my_appointments',
  'reschedule_request',
  'cancel_request',
  'reschedule_slot_options',
  'propose_reschedule',
  'propose_cancel',
  'human_request',
  'handoff',
  'clarify_scope',
  'out_of_scope',
  'guardrail_rejection',
];

const BUSINESS_INTENTS = new Set([
  'greeting',
  'thanks',
  'clinic_info',
  'clinic_hours',
  'clinic_address',
  'clinic_pricing',
  'clinic_voucher',
  'clinic_specialties',
  'clinic_booking_guide',
  'symptom_triage',
  'specialty_not_available',
  'booking_help',
  'my_appointments',
  'reschedule_request',
  'cancel_request',
  'reschedule_slot_options',
  'propose_reschedule',
  'propose_cancel',
  'human_request',
  'handoff',
]);

const SOURCE_REQUIRED_INTENTS = new Set([
  'clinic_info',
  'clinic_hours',
  'clinic_address',
  'clinic_pricing',
  'clinic_voucher',
  'clinic_specialties',
  'clinic_booking_guide',
  'booking_help',
  'my_appointments',
  'reschedule_request',
  'cancel_request',
  'reschedule_slot_options',
  'propose_reschedule',
  'propose_cancel',
]);

const APPOINTMENT_POLICY_INTENTS = new Set([
  'reschedule_request',
  'cancel_request',
  'my_appointments',
  'reschedule_slot_options',
  'propose_reschedule',
  'propose_cancel',
]);

const SERVER_MIXED_OFFTOPIC_SUFFIX =
  'Lưu ý: Mình chỉ hỗ trợ các vấn đề khám chữa bệnh và lịch hẹn tại phòng khám, xin phép không xử lý phần yêu cầu ngoài phạm vi.';

const FINAL_ANSWER_SCHEMA = z
  .object({
    scope: z.enum(['in_scope', 'off_topic', 'unclear', 'mixed']),
    intent: z.enum(FINAL_ANSWER_INTENTS),
    answer: z.string().trim().min(1).max(900),
    sources: z.array(z.string().trim().min(1)),
    offTopicPartPresent: z.boolean(),
  })
  .strict();

const FINAL_ANSWER_FUNCTION_DECLARATION = {
  name: FINAL_ANSWER_TOOL_NAME,
  description:
    'Hàm bắt buộc để trả kết quả phân loại phạm vi, intent và câu trả lời cuối cùng cho người dùng. Phải gọi sau khi đã thu thập đủ dữ liệu từ tool đọc/ghi (hoặc gọi ngay ở bước 1 nếu là chào hỏi, mơ hồ, hoặc lạc đề hoàn toàn).',
  parameters: {
    type: 'OBJECT',
    properties: {
      scope: {
        type: 'STRING',
        enum: ['in_scope', 'off_topic', 'unclear', 'mixed'],
        description:
          'in_scope: hợp lệ hoàn toàn; off_topic: lạc đề hoàn toàn; unclear: quá ngắn/mơ hồ không rõ ý; mixed: vừa có ý khám/lịch phòng khám vừa kèm phần lạc đề.',
      },
      intent: {
        type: 'STRING',
        enum: FINAL_ANSWER_INTENTS,
        description: 'Intent chính xác nhất của phần yêu cầu hợp lệ (hoặc out_of_scope/clarify_scope).',
      },
      answer: {
        type: 'STRING',
        description:
          'Câu trả lời tiếng Việt ngắn gọn <= 900 ký tự. Nếu scope=mixed, CHỈ trả lời phần phòng khám (server tự thêm câu từ chối phần lạc đề).',
      },
      sources: {
        type: 'ARRAY',
        items: { type: 'STRING' },
        description:
          'Danh sách nguồn đã thực sự gọi trong lượt theo mẫu "tool:<ten_tool>" hoặc "kb:<id>". Không được tự bịa nguồn chưa gọi.',
      },
      offTopicPartPresent: {
        type: 'BOOLEAN',
        description: 'true nếu tin nhắn có chứa yêu cầu ngoài phạm vi phòng khám, ngược lại false.',
      },
    },
    required: ['scope', 'intent', 'answer', 'sources', 'offTopicPartPresent'],
  },
};

const orchestratorMetrics = {
  schema_violation: 0,
};

function recordSchemaViolation() {
  orchestratorMetrics.schema_violation += 1;
  return orchestratorMetrics.schema_violation;
}

function getOrchestratorMetrics() {
  return { ...orchestratorMetrics };
}

function resetOrchestratorMetrics() {
  orchestratorMetrics.schema_violation = 0;
}

/**
 * Filter declared sources against actual executed tool names and retrieved KB IDs in this turn.
 */
function verifyAnswerSources(declaredSources = [], collector = {}) {
  const executedTools = new Set(Array.isArray(collector.toolNamesUsed) ? collector.toolNamesUsed : []);
  const retrievedKbIds = new Set(
    Array.isArray(collector.kbIds) ? collector.kbIds.map((id) => String(id)) : [],
  );

  const verifiedSources = [];
  const fakeSources = [];

  for (const rawEntry of Array.isArray(declaredSources) ? declaredSources : []) {
    const entry = String(rawEntry || '').trim();
    if (!entry) continue;

    const toolMatch = /^tool:([a-z_]+)$/i.exec(entry);
    if (toolMatch) {
      const toolName = toolMatch[1];
      if (toolName !== FINAL_ANSWER_TOOL_NAME && executedTools.has(toolName)) {
        verifiedSources.push(`tool:${toolName}`);
      } else {
        fakeSources.push(entry);
      }
      continue;
    }

    const kbMatch = /^kb:([a-zA-Z0-9_-]+)$/i.exec(entry);
    if (kbMatch) {
      const kbId = kbMatch[1];
      if (executedTools.has('search_knowledge') && retrievedKbIds.has(String(kbId))) {
        verifiedSources.push(`kb:${kbId}`);
      } else {
        fakeSources.push(entry);
      }
      continue;
    }

    fakeSources.push(entry);
  }

  return {
    verifiedSources: Array.from(new Set(verifiedSources)),
    fakeSources,
  };
}

function containsExactNumber(text, num) {
  if (num === undefined || num === null || !Number.isFinite(Number(num))) return true;
  const target = String(Number(num));
  const tokens = String(text || '').match(/\d+/g) || [];
  return tokens.includes(target);
}

/**
 * Ensure reschedule/cancel/appointment replies backed by `policy` include exact config numbers
 * (`cancelMinHours`, `maxPatientReschedules`, `cancelLockThreshold`), checked numerically rather than by keyword.
 */
function ensureAppointmentPolicyInAnswer(answer, intent, policy) {
  const baseAnswer = String(answer || '').trim();
  if (!APPOINTMENT_POLICY_INTENTS.has(intent) || !policy) {
    return baseAnswer;
  }

  const minHours = Number(policy.cancelMinHours ?? configService.cancelMinHours ?? 24);
  const maxReschedules = Number(policy.maxPatientReschedules ?? configService.maxPatientReschedules ?? 2);
  const lockThreshold = Number(policy.cancelLockThreshold ?? configService.cancelLockThreshold ?? 3);

  const hasAllNumbers =
    containsExactNumber(baseAnswer, minHours) &&
    containsExactNumber(baseAnswer, maxReschedules) &&
    containsExactNumber(baseAnswer, lockThreshold);

  if (hasAllNumbers) {
    return baseAnswer;
  }

  const policySentence = `Lưu ý chính sách phòng khám: cần đổi/hủy trước giờ khám ít nhất ${minHours} giờ, tối đa ${maxReschedules} lần đổi lịch mỗi hẹn và tạm khóa đặt lịch online nếu hủy từ ${lockThreshold} lần.`;
  return baseAnswer ? `${baseAnswer}\n\n${policySentence}` : policySentence;
}

function buildServerUncertainClinicPayload() {
  const hotline = configService.clinicHotline || '1900 6868';
  return {
    urgency: 'info',
    intent: 'clinic_info',
    scope: 'IN_SCOPE',
    specialtyId: null,
    redFlags: [],
    needsMoreInfo: false,
    answer: `Mình chưa có thông tin chính xác về mục này. Bạn có thể chọn **Chuyển cho lễ tân** hoặc liên hệ hotline **${hotline}** để được hỗ trợ trực tiếp nhé.`,
    quickReplies: [
      { label: 'Chuyển cho lễ tân', query: 'Tôi muốn chuyển cho lễ tân hỗ trợ' },
      { label: 'Đặt lịch khám', type: 'NAVIGATE', value: '/appointment' },
    ],
    actions: [
      { type: 'CALL', label: `Hotline ${hotline}`, value: `tel:${hotline.replace(/\s+/g, '')}` },
      { type: 'NAVIGATE', label: 'Đặt lịch khám', value: '/appointment' },
    ],
  };
}

module.exports = {
  FINAL_ANSWER_TOOL_NAME,
  FINAL_ANSWER_INTENTS,
  BUSINESS_INTENTS,
  SOURCE_REQUIRED_INTENTS,
  APPOINTMENT_POLICY_INTENTS,
  SERVER_MIXED_OFFTOPIC_SUFFIX,
  FINAL_ANSWER_SCHEMA,
  FINAL_ANSWER_FUNCTION_DECLARATION,
  recordSchemaViolation,
  getOrchestratorMetrics,
  resetOrchestratorMetrics,
  verifyAnswerSources,
  containsExactNumber,
  ensureAppointmentPolicyInAnswer,
  buildServerUncertainClinicPayload,
};
