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
  'unclear',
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
    answer: z.string().trim().max(900).optional(),
    sources: z.array(z.string().trim()).optional(),
    offTopicPartPresent: z.boolean(),
  })
  .strict()
  .superRefine((val, ctx) => {
    const isMinimalScope = val.scope === 'unclear' || val.scope === 'off_topic';
    const cleanAnswer = String(val.answer || '').trim();

    if (!isMinimalScope && !cleanAnswer) {
      ctx.addIssue({
        code: 'custom',
        path: ['answer'],
        message: 'answer required for in_scope or mixed',
        params: { reasonCode: 'ANSWER_REQUIRED_FOR_SCOPE' },
      });
    }

    if (!isMinimalScope && SOURCE_REQUIRED_INTENTS.has(val.intent) && !Array.isArray(val.sources)) {
      ctx.addIssue({
        code: 'custom',
        path: ['sources'],
        message: 'sources required for info/booking intents',
        params: { reasonCode: 'SOURCES_FIELD_REQUIRED' },
      });
    }

    if (!isMinimalScope && Array.isArray(val.sources)) {
      val.sources.forEach((item, idx) => {
        if (!String(item || '').trim()) {
          ctx.addIssue({
            code: 'custom',
            path: ['sources', idx],
            message: 'empty source entry',
            params: { reasonCode: 'EMPTY_SOURCE_ENTRY' },
          });
        }
      });
    }

    if (val.scope === 'unclear' && !['unclear', 'clarify_scope'].includes(val.intent)) {
      ctx.addIssue({
        code: 'custom',
        path: ['intent'],
        message: 'unclear scope must pair with unclear/clarify_scope',
        params: { reasonCode: 'SCOPE_INTENT_MISMATCH' },
      });
    }

    if (val.scope === 'in_scope' && ['out_of_scope', 'guardrail_rejection', 'unclear'].includes(val.intent)) {
      ctx.addIssue({
        code: 'custom',
        path: ['intent'],
        message: 'in_scope conflicts with off-topic or unclear intent',
        params: { reasonCode: 'SCOPE_INTENT_MISMATCH' },
      });
    }

    if (val.scope === 'off_topic' && ['unclear', 'clarify_scope'].includes(val.intent)) {
      ctx.addIssue({
        code: 'custom',
        path: ['intent'],
        message: 'off_topic conflicts with unclear intent',
        params: { reasonCode: 'SCOPE_INTENT_MISMATCH' },
      });
    }
  });

const SAFE_SCHEMA_TOKEN_REGEX = /^[a-z_]{1,40}$/;
const UNSAFE_SCHEMA_VALUE_PLACEHOLDER = '<không an toàn>';
const FINAL_ANSWER_INTENT_SET = new Set(FINAL_ANSWER_INTENTS);
const FINAL_ANSWER_REQUIRED_FIELDS = ['scope', 'intent', 'offTopicPartPresent'];
const INVALID_INTENT_MAX_DIAGNOSTIC_LENGTH = 80;
const VIETNAMESE_DIACRITIC_REGEX = /[àáạảãâầấậẩẫăằắặẳẵèéẹẻẽêềếệểễìíịỉĩòóọỏõôồốộổỗơờớợởỡùúụủũưừứựửữỳýỵỷỹđ]/i;

/**
 * Sanitize an invalid schema `intent` value for safe logging & eval reporting:
 * truncate to <= 40 chars and allow ONLY `^[a-z_]{1,40}$`; otherwise return `<không an toàn>`.
 */
function sanitizeInvalidSchemaIntent(rawValue) {
  if (typeof rawValue !== 'string') {
    return UNSAFE_SCHEMA_VALUE_PLACEHOLDER;
  }
  const truncated = rawValue.slice(0, 40);
  return SAFE_SCHEMA_TOKEN_REGEX.test(truncated) ? truncated : UNSAFE_SCHEMA_VALUE_PLACEHOLDER;
}

function sanitizeSchemaScopeValue(rawScope) {
  if (rawScope === undefined || rawScope === null) {
    return null;
  }
  return sanitizeInvalidSchemaIntent(rawScope);
}

/**
 * Diagnostic-only normalization of a candidate intent string: lowercase, strip diacritics
 * (including `đ` -> `d`), collapse whitespace and hyphens to `_`, and check against
 * `FINAL_ANSWER_INTENTS`. Never returns raw input and never alters validation/routing.
 */
function normalizeIntentCandidateForDiagnostic(rawValue) {
  if (typeof rawValue !== 'string') {
    return null;
  }
  const normalized = rawValue
    .slice(0, INVALID_INTENT_MAX_DIAGNOSTIC_LENGTH)
    .trim()
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/đ/g, 'd')
    .replace(/[\s-]+/g, '_')
    .replace(/_+/g, '_');
  return FINAL_ANSWER_INTENT_SET.has(normalized) ? normalized : null;
}

/**
 * Extract safe non-PII structural features for an invalid `intent` value.
 * `length` is capped at 80 chars, and `hasNonLetter` detects digits, hyphens,
 * punctuation, or symbols outside Unicode letters, `_`, and whitespace.
 */
function describeInvalidSchemaIntent(rawValue) {
  if (rawValue === undefined) {
    return {
      type: 'undefined',
      length: null,
      hasUppercase: false,
      hasWhitespace: false,
      hasVietnameseDiacritics: false,
      hasNonLetter: false,
      normalizedMatch: null,
      matchesAllowedAfterNormalize: false,
    };
  }
  if (rawValue === null) {
    return {
      type: 'null',
      length: null,
      hasUppercase: false,
      hasWhitespace: false,
      hasVietnameseDiacritics: false,
      hasNonLetter: false,
      normalizedMatch: null,
      matchesAllowedAfterNormalize: false,
    };
  }
  if (typeof rawValue !== 'string') {
    return {
      type: Array.isArray(rawValue) ? 'array' : typeof rawValue,
      length: null,
      hasUppercase: false,
      hasWhitespace: false,
      hasVietnameseDiacritics: false,
      hasNonLetter: false,
      normalizedMatch: null,
      matchesAllowedAfterNormalize: false,
    };
  }

  const capped = rawValue.slice(0, INVALID_INTENT_MAX_DIAGNOSTIC_LENGTH);
  const nfc = capped.normalize('NFC');
  const normalizedMatch = normalizeIntentCandidateForDiagnostic(capped);
  return {
    type: 'string',
    length: capped.length,
    hasUppercase: /\p{Lu}/u.test(nfc),
    hasWhitespace: /\s/.test(nfc),
    hasVietnameseDiacritics: VIETNAMESE_DIACRITIC_REGEX.test(nfc),
    hasNonLetter: /[^\p{L}_\s]/u.test(nfc),
    normalizedMatch,
    matchesAllowedAfterNormalize: normalizedMatch !== null,
  };
}

/**
 * Collect missing required/conditional field names in deterministic order without raw values.
 */
function extractMissingSchemaFields(rawArgs, formattedFields = []) {
  const missing = [];
  const addField = (field) => {
    if (!missing.includes(field)) {
      missing.push(field);
    }
  };

  if (!rawArgs || typeof rawArgs !== 'object' || Array.isArray(rawArgs)) {
    for (const field of FINAL_ANSWER_REQUIRED_FIELDS) {
      addField(field);
    }
  } else {
    for (const field of FINAL_ANSWER_REQUIRED_FIELDS) {
      if (!Object.prototype.hasOwnProperty.call(rawArgs, field) || rawArgs[field] === undefined || rawArgs[field] === null) {
        addField(field);
      }
    }
  }

  for (const entry of Array.isArray(formattedFields) ? formattedFields : []) {
    if (entry?.code === 'ANSWER_REQUIRED_FOR_SCOPE') {
      addField('answer');
    }
    if (entry?.code === 'SOURCES_FIELD_REQUIRED') {
      addField('sources');
    }
  }

  return missing;
}

/**
 * Extract structured field paths and reason codes from Zod errors without logging user text.
 * When `intent` fails validation and `rawArgs` is provided, captures sanitized `invalidIntent`
 * (`^[a-z_]{1,40}$` after truncating to 40 chars, else `<không an toàn>`), non-PII `invalidIntentFeatures`,
 * accompanying `schemaScope`, and deterministic `missingFields`.
 */
function formatSchemaViolationIssues(zodError, rawArgs = undefined) {
  const rawIssues = Array.isArray(zodError?.issues) ? zodError.issues : [];
  let invalidIntent = null;
  let invalidIntentFeatures = null;
  let schemaScope = null;
  const hasRawArgsObj = Boolean(rawArgs && typeof rawArgs === 'object' && !Array.isArray(rawArgs));

  const fields = rawIssues.map((issue) => {
    const pathStr = Array.isArray(issue.path) && issue.path.length > 0 ? issue.path.join('.') : '(root)';
    let reasonCode = issue.params?.reasonCode || issue.code || 'INVALID_VALUE';
    if (issue.code === 'unrecognized_keys') {
      reasonCode = 'UNRECOGNIZED_KEYS';
    }
    const entry = { path: pathStr, code: String(reasonCode) };
    if (pathStr === 'intent' && hasRawArgsObj) {
      invalidIntent = sanitizeInvalidSchemaIntent(rawArgs.intent);
      schemaScope = sanitizeSchemaScopeValue(rawArgs.scope);
      invalidIntentFeatures = describeInvalidSchemaIntent(rawArgs.intent);
      entry.received = invalidIntent;
      entry.scope = schemaScope;
      entry.intentFeatures = invalidIntentFeatures;
    }
    return entry;
  });

  const missingFields = extractMissingSchemaFields(rawArgs, fields);
  return {
    reasonCode: fields[0]?.code || 'INVALID_FINAL_ANSWER_ARGS',
    fields,
    invalidIntent,
    invalidIntentFeatures,
    schemaScope,
    missingFields,
  };
}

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
        description: 'Intent chính xác nhất (dùng clarify_scope hoặc unclear nếu scope=unclear; out_of_scope nếu scope=off_topic).',
      },
      answer: {
        type: 'STRING',
        description:
          'Câu trả lời tiếng Việt ngắn gọn <= 900 ký tự. BẮT BUỘC với in_scope/mixed; có thể bỏ qua khi scope=unclear hoặc off_topic (server tự dựng).',
      },
      sources: {
        type: 'ARRAY',
        items: { type: 'STRING' },
        description:
          'Danh sách nguồn đã thực sự gọi theo mẫu "tool:<ten_tool>" hoặc "kb:<id>". BẮT BUỘC cho intent tra cứu thông tin/lịch hẹn/chuyên khoa; truyền [] hoặc bỏ qua khi unclear/off_topic/greeting/thanks.',
      },
      offTopicPartPresent: {
        type: 'BOOLEAN',
        description: 'true nếu tin nhắn có chứa yêu cầu ngoài phạm vi phòng khám, ngược lại false.',
      },
    },
    required: ['scope', 'intent', 'offTopicPartPresent'],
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
  SAFE_SCHEMA_TOKEN_REGEX,
  UNSAFE_SCHEMA_VALUE_PLACEHOLDER,
  INVALID_INTENT_MAX_DIAGNOSTIC_LENGTH,
  sanitizeInvalidSchemaIntent,
  sanitizeSchemaScopeValue,
  normalizeIntentCandidateForDiagnostic,
  describeInvalidSchemaIntent,
  extractMissingSchemaFields,
  formatSchemaViolationIssues,
  recordSchemaViolation,
  getOrchestratorMetrics,
  resetOrchestratorMetrics,
  verifyAnswerSources,
  containsExactNumber,
  ensureAppointmentPolicyInAnswer,
  buildServerUncertainClinicPayload,
};
