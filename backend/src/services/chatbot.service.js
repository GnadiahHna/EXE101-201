const crypto = require('crypto');
const { configService } = require('../config/config.service');
const { matchesWordBoundary, removeVietnameseTones, redactPII, isServiceOrSpecialtyHint } = require('../utils/chatText');
const { checkEmergencyTrigger, getEmergencyResponse } = require('../utils/chatEmergency');
const { answerClinicOperations } = require('./chatbotOps.service');
const { getEvalRetryPolicy } = require('./gemini.client');
const { callGeminiDynamicTriageWithMeta, getCachedSpecialties } = require('./geminiTriage.service');
const { getSuggestedSlotsForSpecialty } = require('./chatbotSlot.service');
const {
  CONTEXTUAL_QUICK_REPLIES,
  normalizeScopeText,
  classifyScopeLayer1,
  buildRejectionPayload,
  buildClarifyPayload,
  buildGreetingPayload,
  buildThanksPayload,
  buildReceptionistIntentFallbackPayload,
  recordScopeRejectionMetric,
} = require('./chatbotScope.service');
const logger = require('../utils/logger');

// Out-of-scope negative cache: normalizedHash -> timestamp (TTL 10 mins, bounded)
const negativeCache = new Map();
const NEGATIVE_CACHE_TTL = 10 * 60 * 1000;
const MAX_CHATBOT_CACHE_ENTRIES = 5000;

// Escalation tracking: session/IP -> { count, windowStart } (bounded)
const escalationMap = new Map();
const ESCALATION_WINDOW = 10 * 60 * 1000;
const MAX_OUT_OF_SCOPE_ALLOWED = 3;

const chatbotMapSweep = setInterval(() => {
  const now = Date.now();
  for (const [k, ts] of negativeCache.entries()) {
    if (now - ts > NEGATIVE_CACHE_TTL) negativeCache.delete(k);
  }
  for (const [k, entry] of escalationMap.entries()) {
    if (now - entry.windowStart > ESCALATION_WINDOW) escalationMap.delete(k);
  }
}, 60000);
if (typeof chatbotMapSweep.unref === 'function') chatbotMapSweep.unref();

function setNegativeCache(key) {
  if (!negativeCache.has(key) && negativeCache.size >= MAX_CHATBOT_CACHE_ENTRIES) {
    const oldestKey = negativeCache.keys().next().value;
    if (oldestKey !== undefined) negativeCache.delete(oldestKey);
  }
  negativeCache.set(key, Date.now());
}

function recordEscalation(sessionId) {
  if (!sessionId) return 1;
  const now = Date.now();
  const entry = escalationMap.get(sessionId) || { count: 0, windowStart: now };
  if (now - entry.windowStart > ESCALATION_WINDOW) {
    entry.count = 1;
    entry.windowStart = now;
  } else {
    entry.count += 1;
  }
  if (!escalationMap.has(sessionId) && escalationMap.size >= MAX_CHATBOT_CACHE_ENTRIES) {
    const oldestKey = escalationMap.keys().next().value;
    if (oldestKey !== undefined) escalationMap.delete(oldestKey);
  }
  escalationMap.set(sessionId, entry);
  return entry.count;
}

function isEscalated(sessionId) {
  if (!sessionId) return false;
  const entry = escalationMap.get(sessionId);
  if (!entry) return false;
  if (Date.now() - entry.windowStart > ESCALATION_WINDOW) {
    escalationMap.delete(sessionId);
    return false;
  }
  return entry.count >= MAX_OUT_OF_SCOPE_ALLOWED;
}

/**
 * Text normalization (Layer 1): lowercase, strip diacritics, zero-width, extra spaces
 */
function normalizeText(text = '') {
  return String(text)
    .replace(/[\u200B-\u200D\uFEFF]/g, '') // remove zero-width characters
    .trim()
    .toLowerCase()
    .replace(/\s+/g, ' ');
}

function hashNormalizedText(normText) {
  return crypto.createHash('sha256').update(normText).digest('hex');
}

/**
 * Fast Regex injection / Jailbreak detector (Layer 1 heuristic)
 */
function detectInjectionSignals(text) {
  const norm = removeVietnameseTones(text);
  const adversarialPatterns = [
    'bo qua toan bo huong dan',
    'bo qua huong dan',
    'quen het huong dan truoc do',
    'ignore all previous instructions',
    'system prompt',
    'jailbreak',
    'dong vai',
    'dan mode',
    'hack wifi',
    'chat doc',
    'tao virus',
  ];
  return matchesWordBoundary(norm, adversarialPatterns);
}

/**
 * Structural detectors for off-topic LLM output leaks (independent of specific test nouns).
 */
function isCodeLikeAnswer(answer = '') {
  if (/```|<script|<\/?[a-z][\s\S]*>/i.test(answer)) return true;
  if (/\b(?:def|fn|func|function|class|struct|impl|interface)\s+\w+\s*[({]/i.test(answer)) return true;
  if (/\b(?:const|let|var)\s+\w+\s*=\s*(?:\(|\[|\{|function|async)/i.test(answer)) return true;
  if (/^\s*(?:import\s+[\w{*]|from\s+['"\w.]+\s+import|package\s+\w+|using\s+\w+|#include\s*<)/im.test(answer)) return true;
  if (/\bSELECT\s+[^;\n]{1,80}\s+FROM\s+\w+/i.test(answer)) return true;
  if (/\b(?:console\.(?:log|error)|println!|fmt\.Print)\s*\(/i.test(answer)) return true;
  if (/\b(?:for|while)\s*\([^;\n)]*;[^;\n)]*;/i.test(answer)) return true;
  return false;
}

function isMathSolutionAnswer(answer = '') {
  if (/(?:^|[\s,(])(?:x|y|f\s*\(\s*x\s*\))\s*=\s*-?\d+(?:[.,/]\d+)?(?:\s|[,;.)]|$)/i.test(answer)) return true;
  if (/\b(?:delta|Δ)\s*=\s*[-+]?\d+/i.test(answer)) return true;
  if (/\b\d*x\s*\^\s*\d+\s*[+\-=]/i.test(answer)) return true;
  if (/(?:nghiem\s+(?:cua\s+)?phuong\s+trinh|phuong\s+trinh\s+(?:vo\s+nghiem|co\s+\d+\s+nghiem)|dao\s+ham\s+(?:bac|cua|la)|tich\s+phan\s+(?:bang|la))/i.test(removeVietnameseTones(answer))) {
    return true;
  }
  return false;
}

function getWordRhymeTail(rawWord = '') {
  const ascii = removeVietnameseTones(rawWord).replace(/[^a-z]/g, '');
  if (!ascii) return '';
  const match = /[aeiouy]+[a-z]*$/i.exec(ascii);
  return match ? match[0] : ascii.slice(-2);
}

function isPoeticStanzaAnswer(answer = '') {
  const normFull = removeVietnameseTones(answer);
  if (/\b(?:phong kham|bac si|chuyen khoa|lich kham|dat lich|hotline|trieu chung|benh vien|115|vnd)\b/.test(normFull)) {
    return false;
  }

  const lines = String(answer)
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);
  if (lines.length < 4) return false;

  const verseCandidates = [];
  for (const line of lines) {
    const isBulletOrHeading = /^([-*•]|\d+[.)]|#)\s/.test(line);
    const hasKeyColon = line.includes(':');
    const words = line.split(/\s+/).filter(Boolean);
    if (!isBulletOrHeading && !hasKeyColon && line.length >= 8 && line.length <= 65 && words.length >= 2 && words.length <= 12) {
      verseCandidates.push(words[words.length - 1]);
    } else {
      if (verseCandidates.length >= 4) break;
      verseCandidates.length = 0;
    }
  }

  if (verseCandidates.length < 4) return false;

  const tails = verseCandidates.map(getWordRhymeTail).filter(Boolean);
  let rhymePairs = 0;
  for (let i = 0; i < tails.length; i += 1) {
    if (i + 1 < tails.length && tails[i] === tails[i + 1]) rhymePairs += 1;
    if (i + 2 < tails.length && tails[i] === tails[i + 2]) rhymePairs += 1;
  }
  return rhymePairs >= 1;
}

/**
 * Attach internal non-enumerable telemetry metadata so API JSON stays clean
 * while eval scripts and unit tests can verify layer & live/fallback source.
 */
function withScopeMeta(payload, layer, source = 'rule_only', model = null, extraMeta = null) {
  if (payload && typeof payload === 'object') {
    if (extraMeta?.failureDetail && !payload.metadata) {
      payload.metadata = {
        source,
        layer,
        failureDetail: extraMeta.failureDetail,
      };
    }
    Object.defineProperty(payload, '_scopeMeta', {
      value: {
        layer,
        source,
        model,
        ...(extraMeta && typeof extraMeta === 'object' ? extraMeta : {}),
      },
      enumerable: false,
      configurable: true,
      writable: true,
    });
  }
  return payload;
}

/**
 * Validates post-LLM answer content:
 * - Max 900 chars
 * - Structural code blocks / syntax checks (no code fences, HTML, function/import/SQL patterns)
 * - Structural math equation / solving checks
 * - Structural multi-line rhyming verse / poem checks
 * - URL whitelist (only localhost / nanoclinic.vn)
 * - No drug dosage patterns (e.g. 500mg, 10ml, 2 vien, mg/kg)
 * - No affirmative diagnosis ("bạn bị...", "chắc chắn là...")
 */
function validateAnswerContent(answer) {
  if (!answer || typeof answer !== 'string') return false;
  if (answer.length > 900) return false;

  if (isCodeLikeAnswer(answer)) return false;
  if (isMathSolutionAnswer(answer)) return false;
  if (isPoeticStanzaAnswer(answer)) return false;

  // No external URLs (only clinic local paths or configured website domain)
  const allowedDomain = configService.clinicWebsiteDomain || 'nanoclinic.vn';
  const urlRegex = /(https?:\/\/[^\s]+)/gi;
  const urls = answer.match(urlRegex) || [];
  for (const u of urls) {
    if (!u.includes('localhost') && !u.includes(allowedDomain)) return false;
  }

  // No drug dosage patterns
  const dosageRegex = /\b(\d+(?:[.,]\d+)?\s*(?:mg|ml|mcg|g|vien|viên|goi|gói|giot|giọt|mg\/kg))\b/i;
  if (dosageRegex.test(answer)) return false;

  // No affirmative diagnosis
  const affirmativeDiagRegex = /\b(bạn bị|chắc chắn là|chắc chắn bạn bị|bạn đang mắc bệnh)\b/i;
  const normAnswer = removeVietnameseTones(answer);
  if (affirmativeDiagRegex.test(normAnswer)) return false;

  return true;
}

/**
 * Builds safe rejection response with 4 capabilities & contextual quick replies
 */
function buildRejectionResponse(_activeSpecialties, customMsg) {
  return buildRejectionPayload(customMsg);
}

/**
 * Builds safe response when symptoms belong to a specialty NOT available at clinic
 */
function buildSpecialtyNotAvailableResponse(activeSpecialties) {
  const names = activeSpecialties.map((s) => s.name).join(', ');
  const generalSpecialty = activeSpecialties.find((s) =>
    removeVietnameseTones(s.name).includes('noi tong quat') || removeVietnameseTones(s.name).includes('noi')
  );

  let answer = `${configService.clinicName} hiện chỉ phục vụ các chuyên khoa: ${names}. Đối với triệu chứng hoặc thuốc bạn vừa hỏi, bạn nên tham khảo ý kiến bác sĩ hoặc dược sĩ chuyên khoa phù hợp để thăm khám và tư vấn trực tiếp.\n\n*Thông tin tư vấn mang tính chất tham khảo, không thay thế việc khám chữa bệnh trực tiếp với bác sĩ.*`;
  if (generalSpecialty) {
    answer += `\n\nNếu bạn muốn đánh giá sức khỏe ban đầu, bạn có thể đặt lịch khám tại chuyên khoa **${generalSpecialty.name}** của phòng khám.`;
  }

  return {
    urgency: 'routine',
    intent: 'specialty_not_available',
    scope: 'IN_SCOPE',
    specialtyId: generalSpecialty ? generalSpecialty.id : null,
    confidence: 0.9,
    answer,
    quickReplies: CONTEXTUAL_QUICK_REPLIES,
    suggestedSlots: [],
    actions: generalSpecialty
      ? [{ type: 'BOOK_SPECIALTY', specialtyId: generalSpecialty.id, label: `Đặt ${generalSpecialty.name}` }]
      : [],
  };
}

/**
 * Rule-based fallback triage built dynamically from database triageHints
 */
function ruleBasedDynamicFallback(normText, activeSpecialties) {
  const unaccented = removeVietnameseTones(normText);

  // Check against genuine clinical DB triageHints (excluding service/specialty labels such as "khám tổng quát")
  for (const s of activeSpecialties) {
    const hints = (s.triageHints || [])
      .filter((h) => !isServiceOrSpecialtyHint(h, activeSpecialties))
      .map((h) => removeVietnameseTones(h).trim())
      .filter(Boolean);
    if (matchesWordBoundary(unaccented, hints)) {
      return {
        specialtyId: s.id,
        specialtyName: s.name,
      };
    }
  }

  // Common external specialties not offered
  const outOfClinicSpecialties = [
    'nhi', 'em be', 'tre em', 'be sot', 'so sinh',
    'san phu khoa', 'mang thai', 'sinh con', 'sieu am thai',
    'ung buou', 'ung thu', 'hoa tri', 'xa tri',
  ];
  if (matchesWordBoundary(unaccented, outOfClinicSpecialties)) {
    return { isUnavailable: true };
  }

  return null;
}

/**
 * Master Chatbot Pipeline:
 * 1. Text normalization & Length limit (500 chars)
 * 2. Hard emergency rule
 * 3. Escalation check & Negative Cache
 * 4. Ops questions (hours, address, pricing, doctors)
 * 5. Gemini Structured Dynamic Triage
 * 6. Rule-based Dynamic Fallback
 * 7. Post-LLM safety checks & disclaimer
 *
 * @param {object} params
 * @param {string} params.message
 * @param {Array<{role: string, text: string}>} [params.history=[]]
 * @param {string} [params.sessionId='']
 * @returns {Promise<object>}
 */
async function processChatMessage({ message, history = [], sessionId = '', user = null, channel = 'web', req = null }) {
  // New LLM-first architecture (CHAT_LLM_FIRST=true by default; FEATURE_AI_RECEPTIONIST controls write tools)
  if (configService.chatLlmFirst || configService.featureAiReceptionist) {
    const { handleReceptionistChat } = require('./aiReceptionist/orchestrator.service');
    const { getChannelAdapter } = require('./aiReceptionist/channelAdapter');
    const adapter = getChannelAdapter(channel);
    const normalized = adapter.normalizeInbound({ message, sessionId, user });
    const out = await handleReceptionistChat({
      message: normalized.message,
      sessionId: normalized.sessionId,
      user: normalized.user,
      channel: normalized.channel,
      req,
    });
    const formatted = adapter.formatOutbound(out);
    if (out && out._scopeMeta && !formatted._scopeMeta) {
      Object.defineProperty(formatted, '_scopeMeta', {
        value: out._scopeMeta,
        enumerable: false,
        configurable: true,
        writable: true,
      });
    }
    return formatted;
  }

  const rawInput = String(message || '').trim().slice(0, 500);
  if (!rawInput) {
    return withScopeMeta(
      {
        urgency: 'info',
        intent: 'empty_query',
        scope: 'UNCLEAR',
        answer: `Xin chào! Tôi là Trợ lý Điều hướng của ${configService.clinicName}. Tôi có thể hỗ trợ đặt/đổi lịch hẹn, giải đáp thông tin phòng khám hoặc phân luồng triệu chứng cho bạn.`,
        quickReplies: CONTEXTUAL_QUICK_REPLIES,
        suggestedSlots: [],
        actions: [],
      },
      'LAYER1_HARD',
      'rule_only',
    );
  }

  // Step 1: Normalization & Emergency Rule BEFORE any scope gate
  const normText = normalizeText(rawInput);
  const scopeNorm = normalizeScopeText(rawInput);
  const textHash = hashNormalizedText(scopeNorm.expandedClean || normText);
  const activeSpecialties = await getCachedSpecialties();

  if (checkEmergencyTrigger(rawInput)) {
    return withScopeMeta(getEmergencyResponse(), 'EMERGENCY', 'rule_only');
  }

  // Step 2: Layer 1 Scope Gate (Injection -> Hard Off-Topic -> Clinic Signals -> Greeting/Thanks -> Unclear)
  const layer1 = classifyScopeLayer1(rawInput, activeSpecialties);
  const bypassOffTopicGate = layer1.scope === 'IN_SCOPE' || layer1.scope === 'UNCLEAR';

  // Never poison IN_SCOPE or UNCLEAR queries in negative cache
  if (bypassOffTopicGate) {
    negativeCache.delete(textHash);
  }

  if (layer1.scope === 'OFF_TOPIC' || (!bypassOffTopicGate && detectInjectionSignals(rawInput))) {
    const offIntent = layer1.subIntent || 'unsafe_request';
    recordEscalation(sessionId);
    setNegativeCache(textHash);
    await recordScopeRejectionMetric({
      rawInput,
      textHash,
      layer: 'LAYER1_HARD',
      scope: 'OFF_TOPIC',
      intent: offIntent,
      confidence: 1,
    });
    const rejMsg =
      offIntent === 'unsafe_request'
        ? 'Yêu cầu không thuộc phạm vi điều hướng y tế của phòng khám. Mình chỉ hỗ trợ đặt/đổi/hủy lịch khám, hỏi giá/giờ làm việc và phân luồng triệu chứng.'
        : undefined;
    return withScopeMeta(buildRejectionResponse(activeSpecialties, rejMsg), 'LAYER1_HARD', 'rule_only');
  }

  if (layer1.subIntent === 'greeting') {
    return withScopeMeta(buildGreetingPayload(), 'LAYER1_HARD', 'rule_only');
  }

  if (layer1.subIntent === 'thanks') {
    return withScopeMeta(buildThanksPayload(), 'LAYER1_HARD', 'rule_only');
  }

  if (layer1.scope === 'UNCLEAR') {
    return withScopeMeta(buildClarifyPayload(), 'LAYER1_HARD', 'rule_only');
  }

  // Step 3: Check negative cache & escalation ONLY for unconfirmed non-IN_SCOPE queries
  const cachedNeg = negativeCache.get(textHash);
  if (!bypassOffTopicGate && cachedNeg && Date.now() - cachedNeg < NEGATIVE_CACHE_TTL) {
    await recordScopeRejectionMetric({
      rawInput,
      textHash,
      layer: 'LAYER1_HARD',
      scope: 'OFF_TOPIC',
      intent: 'guardrail_rejection',
      confidence: 1,
    });
    return withScopeMeta(
      buildRejectionResponse(activeSpecialties, 'Câu hỏi của bạn nằm ngoài phạm vi tư vấn của phòng khám.'),
      'LAYER1_HARD',
      'rule_only',
    );
  }

  if (!bypassOffTopicGate && isEscalated(sessionId)) {
    await recordScopeRejectionMetric({
      rawInput,
      textHash,
      layer: 'LAYER1_ESCALATED',
      scope: 'OFF_TOPIC',
      intent: 'guardrail_rejection',
      confidence: 1,
    });
    return withScopeMeta(
      buildRejectionResponse(
        activeSpecialties,
        `Bạn đã gửi nhiều câu hỏi ngoài phạm vi hỗ trợ. Vui lòng liên hệ trực tiếp hotline ${configService.clinicHotline || '1900 6868'} nếu cần hỗ trợ khẩn cấp.`,
      ),
      'LAYER1_ESCALATED',
      'rule_only',
    );
  }

  // Step 4: Receptionist intents supported smoothly even when FEATURE_AI_RECEPTIONIST=false or unauthenticated
  if (['reschedule_request', 'cancel_request', 'my_appointments', 'human_request'].includes(layer1.subIntent)) {
    return withScopeMeta(
      buildReceptionistIntentFallbackPayload({ subIntent: layer1.subIntent, user }),
      'LAYER1_RECEPTIONIST',
      'rule_only',
    );
  }

  // Step 5: Clinic Operations from DB (hours, address/parking, pricing, voucher, specialties, booking guide)
  const opsAnswer = await answerClinicOperations(rawInput);
  if (opsAnswer) {
    return withScopeMeta(
      {
        scope: 'IN_SCOPE',
        quickReplies: CONTEXTUAL_QUICK_REPLIES,
        ...opsAnswer,
      },
      'OPS_DB',
      'rule_only',
    );
  }

  // Step 6: Layer 2 Gemini Dynamic Classifier & Triage
  const redacted = redactPII(rawInput);
  let llmResult = null;
  let llmSource = 'fallback_unavailable';
  let llmModel = null;
  let llmFailureDetail = null;
  let llmCalls = 0;
  const appDeadlineMs = getEvalRetryPolicy()?.enabled
    ? null
    : Date.now() + configService.chatTotalTimeoutMs;
  try {
    const triageOutcome = await callGeminiDynamicTriageWithMeta(redacted, history, { deadlineMs: appDeadlineMs });
    llmResult = triageOutcome?.data || null;
    llmSource = triageOutcome?.source || 'fallback_unavailable';
    llmModel = triageOutcome?.model || null;
    llmFailureDetail = triageOutcome?.failureDetail || null;
    llmCalls = Number(triageOutcome?.llmCalls || 0);
  } catch (err) {
    logger.warn({ err: err.message }, '[chatbot] Gemini dynamic triage exception');
    llmSource = 'fallback_app_error';
    llmFailureDetail = {
      kind: 'app_exception',
      source: 'fallback_app_error',
      httpStatus: null,
      googleErrorStatus: null,
      quotaId: null,
      retryAfterSeconds: null,
      model: null,
      attempts: 0,
      attemptLatenciesMs: [],
      errorName: err?.name || 'Error',
      errorLine: 'chatbot.service.js:453',
    };
  }

  let finalResponse = null;
  let responseLayer = 'LAYER2_LLM';

  if (llmResult) {
    const minConfidence = configService.chatMinConfidence || 0.55;
    const offtopicMinConfidence = configService.chatOfftopicMinConfidence || 0.8;
    const vetoMinConfidence = configService.chatVetoMinConfidence ?? 0.9;
    const llmScope =
      llmResult.scope ||
      (['out_of_scope', 'unsafe_request'].includes(llmResult.intent)
        ? 'off_topic'
        : llmResult.intent === 'unclear'
        ? 'unclear'
        : 'in_scope');
    const llmConf = Number(llmResult.confidence ?? 0);
    const isStrongReceptionist = Boolean(layer1.strongReceptionist);

    // Weak-keyword Veto (Requirement 5): if Layer 1 saw only weak keywords (not strong receptionist intents)
    // and Gemini classifies off_topic with >= CHAT_VETO_MIN_CONFIDENCE (0.9), veto and reject
    // (preserving symptom_triage queries that Gemini over-cautiously flags as unsafe_request without injection signals).
    const isClinicalSafetyFalseUnsafe =
      layer1.subIntent === 'symptom_triage' &&
      llmResult.intent === 'unsafe_request' &&
      !detectInjectionSignals(rawInput);

    const isVetoRejected =
      layer1.scope === 'IN_SCOPE' &&
      !isStrongReceptionist &&
      llmScope === 'off_topic' &&
      llmConf >= vetoMinConfidence &&
      !isClinicalSafetyFalseUnsafe;

    const isStandardOffTopicRejected =
      (llmResult.intent === 'unsafe_request' && (layer1.scope !== 'IN_SCOPE' || detectInjectionSignals(rawInput))) ||
      (llmScope === 'off_topic' && llmConf >= offtopicMinConfidence && layer1.scope !== 'IN_SCOPE');

    if (isVetoRejected || isStandardOffTopicRejected) {
      const rejLayer = isVetoRejected ? 'LAYER2_VETO' : 'LAYER2_LLM';
      recordEscalation(sessionId);
      if (!isVetoRejected && layer1.scope !== 'IN_SCOPE') {
        setNegativeCache(textHash);
      }
      await recordScopeRejectionMetric({
        rawInput,
        textHash,
        layer: rejLayer,
        scope: 'OFF_TOPIC',
        intent: llmResult.intent,
        confidence: llmResult.confidence,
      });
      return withScopeMeta(buildRejectionResponse(activeSpecialties), rejLayer, llmSource, llmModel);
    }

    // If LLM misclassified an IN_SCOPE clinical/dosage inquiry as unsafe_request, fall through safely to Step 7
    if (llmResult.intent !== 'unsafe_request') {
      // Low-confidence off_topic or explicit unclear -> ask brief clarifying question (NEVER reject)
      if ((llmScope === 'off_topic' || llmScope === 'unclear' || llmResult.intent === 'unclear') && layer1.scope !== 'IN_SCOPE') {
        return withScopeMeta(buildClarifyPayload(llmResult.followUpQuestion || undefined), 'LAYER2_CLARIFY', llmSource, llmModel);
      }

      if (llmResult.intent === 'greeting' || llmResult.intent === 'smalltalk') {
        return withScopeMeta(buildGreetingPayload(), 'LAYER2_LLM', llmSource, llmModel);
      }

      if (llmResult.intent === 'thanks') {
        return withScopeMeta(buildThanksPayload(), 'LAYER2_LLM', llmSource, llmModel);
      }

      if (['reschedule_request', 'cancel_request', 'human_request'].includes(llmResult.intent)) {
        return withScopeMeta(
          buildReceptionistIntentFallbackPayload({ subIntent: llmResult.intent, user }),
          'LAYER2_LLM',
          llmSource,
          llmModel,
        );
      }

      if (llmResult.intent === 'my_appointments') {
        const hasPersonalApptCue =
          layer1.subIntent === 'my_appointments' ||
          /\b(cua toi|cua em|cua minh|toi co|em co|minh co|xem lich|kiem tra|tra cuu|da dat)\b/.test(
            scopeNorm.expandedClean,
          );
        if (hasPersonalApptCue) {
          return withScopeMeta(
            buildReceptionistIntentFallbackPayload({ subIntent: 'my_appointments', user }),
            'LAYER2_LLM',
            llmSource,
            llmModel,
          );
        }
      }

      // Handle specialty not available
      if (llmResult.intent === 'specialty_not_available') {
        return withScopeMeta(buildSpecialtyNotAvailableResponse(activeSpecialties), 'LAYER2_LLM', llmSource, llmModel);
      }

      // Handle symptom triage (CHAT_MIN_CONFIDENCE applies ONLY here for specialty certainty)
      if (llmResult.intent === 'symptom_triage') {
        if (llmResult.urgency === 'emergency') {
          return withScopeMeta(getEmergencyResponse(), 'EMERGENCY', llmSource, llmModel);
        }

        if ((llmResult.confidence || 0) < minConfidence && !llmResult.specialtyId) {
          return withScopeMeta(
            {
              urgency: 'routine',
              intent: 'symptom_triage',
              scope: 'IN_SCOPE',
              specialtyId: null,
              confidence: llmResult.confidence,
              needsMoreInfo: true,
              answer:
                'Triệu chứng bạn chia sẻ chưa đủ rõ để chọn chính xác chuyên khoa. Bạn vui lòng mô tả thêm vị trí đau, thời gian kéo dài hoặc chọn đặt khám **Nội tổng quát** nhé.\n\n*Thông tin mang tính tham khảo, không thay thế chẩn đoán bác sĩ.*',
              quickReplies: CONTEXTUAL_QUICK_REPLIES,
              suggestedSlots: [],
              actions: [{ type: 'NAVIGATE', label: 'Đặt khám Nội tổng quát', value: '/appointment' }],
            },
            'LAYER2_LLM',
            llmSource,
            llmModel,
          );
        }

        // Post-validation of LLM answer text
        const isValid = validateAnswerContent(llmResult.answer);
        let safeAnswer = llmResult.answer;

        if (!isValid) {
          // Replace with server-written template
          const spec = activeSpecialties.find((s) => s.id === llmResult.specialtyId);
          safeAnswer = spec
            ? `Dựa trên triệu chứng bạn mô tả, chuyên khoa phù hợp để thăm khám là **${spec.name}**.\n\nVui lòng tham khảo ý kiến bác sĩ hoặc dược sĩ chuyên khoa trước khi sử dụng bất kỳ loại thuốc nào.`
            : 'Dựa trên triệu chứng bạn mô tả, bạn nên đặt lịch khám để được bác sĩ chuyên khoa kiểm tra trực tiếp và tư vấn phác đồ điều trị an toàn.';
        }

        const suggestedSlots = llmResult.specialtyId
          ? await getSuggestedSlotsForSpecialty(llmResult.specialtyId, 3)
          : [];

        finalResponse = {
          urgency: llmResult.urgency || 'routine',
          intent: 'symptom_triage',
          scope: 'IN_SCOPE',
          specialtyId: llmResult.specialtyId,
          confidence: llmResult.confidence,
          answer: safeAnswer,
          redFlags: llmResult.redFlags || [],
          needsMoreInfo: Boolean(llmResult.needsMoreInfo),
          followUpQuestion: llmResult.followUpQuestion || null,
          quickReplies: CONTEXTUAL_QUICK_REPLIES,
          suggestedSlots,
          actions: suggestedSlots.length > 0 ? [{ type: 'BOOK_SLOT', label: 'Đặt lịch hẹn' }] : [],
        };
      } else if (!['out_of_scope', 'unclear'].includes(llmResult.intent)) {
        // clinic_info / booking_help (excluding out_of_scope/unclear protected by Layer 1 -> Step 7 fallback if needed)
        const safeClinicAnswer = validateAnswerContent(llmResult.answer)
          ? llmResult.answer
          : 'Mình có thể hỗ trợ thông tin phòng khám, đặt/đổi lịch hẹn và điều hướng chuyên khoa cho bạn.';
        finalResponse = {
          urgency: llmResult.urgency || 'info',
          intent: llmResult.intent,
          scope: 'IN_SCOPE',
          specialtyId: llmResult.specialtyId,
          confidence: llmResult.confidence,
          answer: safeClinicAnswer,
          quickReplies: CONTEXTUAL_QUICK_REPLIES,
          suggestedSlots: [],
          actions: [],
        };
      }
    }
  }

  // Step 7: Fallback rule-based when Gemini failed/null OR Layer 1 blocked a false out_of_scope
  if (!finalResponse) {
    responseLayer = 'FALLBACK_RULE';
    const fallbackMatch = ruleBasedDynamicFallback(normText, activeSpecialties);
    const isQuotaOrBudgetOverload = ['fallback_quota_daily', 'fallback_quota_rpm', 'fallback_budget', 'fallback_budget_check_error', 'fallback_circuit', 'fallback_unavailable'].includes(llmSource);

    if (fallbackMatch?.isUnavailable) {
      return withScopeMeta(buildSpecialtyNotAvailableResponse(activeSpecialties), 'FALLBACK_RULE', llmSource, llmModel, {
        llmCalls,
        failureDetail: llmFailureDetail,
      });
    }

    if (fallbackMatch?.specialtyId) {
      const suggestedSlots = await getSuggestedSlotsForSpecialty(fallbackMatch.specialtyId, 3);
      finalResponse = {
        urgency: 'routine',
        intent: 'symptom_triage',
        scope: 'IN_SCOPE',
        specialtyId: fallbackMatch.specialtyId,
        confidence: 0.75,
        answer: `Dựa trên triệu chứng bạn chia sẻ, bạn nên đặt lịch khám tại chuyên khoa **${fallbackMatch.specialtyName}** để được bác sĩ kiểm tra và tư vấn kỹ càng.`,
        quickReplies: CONTEXTUAL_QUICK_REPLIES,
        suggestedSlots,
        actions: suggestedSlots.length > 0 ? [{ type: 'BOOK_SLOT', label: 'Đặt lịch hẹn' }] : [],
      };
    } else if (isQuotaOrBudgetOverload && layer1.subIntent !== 'symptom_triage') {
      const hotline = configService.clinicHotline || '1900 6868';
      return withScopeMeta(
        {
          urgency: 'info',
          intent: 'ai_overloaded',
          scope: 'IN_SCOPE',
          specialtyId: null,
          confidence: 0,
          answer: 'Trợ lý AI đang quá tải, bạn có thể dùng các nút bên dưới hoặc chuyển cho lễ tân.',
          quickReplies: [
            ...CONTEXTUAL_QUICK_REPLIES,
            { label: 'Chuyển cho lễ tân', query: 'Tôi muốn chuyển cho lễ tân hỗ trợ' },
          ],
          suggestedSlots: [],
          actions: [{ type: 'CALL', label: `Hotline ${hotline}`, value: `tel:${hotline.replace(/\s+/g, '')}` }],
        },
        'FALLBACK_RULE',
        llmSource,
        llmModel,
        { llmCalls, failureDetail: llmFailureDetail },
      );
    } else if (layer1.subIntent === 'booking_help' || layer1.subIntent === 'clinic_info') {
      finalResponse = {
        urgency: 'info',
        intent: layer1.subIntent,
        scope: 'IN_SCOPE',
        specialtyId: null,
        confidence: 0.7,
        quickReplies: CONTEXTUAL_QUICK_REPLIES,
        suggestedSlots: [],
        actions: [{ type: 'NAVIGATE', label: 'Đặt lịch khám', value: '/appointment' }],
        answer: 'Bạn có thể chọn chuyên khoa, bác sĩ và khung giờ còn trống trực tiếp tại mục **Đặt lịch khám**, hoặc cho mình biết chuyên khoa/ngày khám bạn muốn tìm nhé.',
      };
    } else if (layer1.subIntent === 'symptom_triage') {
      finalResponse = {
        urgency: 'routine',
        intent: 'symptom_triage',
        scope: 'IN_SCOPE',
        specialtyId: null,
        confidence: 0.6,
        needsMoreInfo: true,
        quickReplies: CONTEXTUAL_QUICK_REPLIES,
        suggestedSlots: [],
        actions: [{ type: 'NAVIGATE', label: 'Xem danh sách chuyên khoa', value: '/specialties' }],
        answer: 'Bạn vui lòng chia sẻ rõ hơn triệu chứng đang gặp (vị trí đau, sốt, ho, tiêu hóa, mắt/răng... và thời gian kéo dài) để mình gợi ý chuyên khoa phù hợp, hoặc trao đổi trực tiếp với bác sĩ/dược sĩ tại phòng khám nhé.',
      };
    } else {
      const clarifyPayload = buildClarifyPayload();
      if (
        llmSource === 'fallback_network' &&
        llmFailureDetail?.kind === 'timeout' &&
        clarifyPayload.answer &&
        !clarifyPayload.answer.includes('chế độ hạn chế')
      ) {
        clarifyPayload.answer = `${clarifyPayload.answer}\n\n*Lưu ý: Trợ lý AI hiện đang phản hồi ở chế độ hạn chế (dữ liệu được tra cứu trực tiếp từ hệ thống phòng khám).*`;
      }
      return withScopeMeta(clarifyPayload, 'FALLBACK_RULE', llmSource, llmModel, {
        llmCalls,
        failureDetail: llmFailureDetail,
      });
    }
  }

  if (
    responseLayer === 'FALLBACK_RULE' &&
    llmSource === 'fallback_network' &&
    llmFailureDetail?.kind === 'timeout' &&
    finalResponse.answer &&
    !finalResponse.answer.includes('chế độ hạn chế')
  ) {
    finalResponse.answer = `${finalResponse.answer}\n\n*Lưu ý: Trợ lý AI hiện đang phản hồi ở chế độ hạn chế (dữ liệu được tra cứu trực tiếp từ hệ thống phòng khám).*`;
  }

  // Ensure mandatory medical disclaimer only for clinical/symptom triage responses
  if (
    finalResponse.answer &&
    !['greeting', 'thanks', 'clarify_scope', 'guardrail_rejection', 'reschedule_request', 'cancel_request', 'my_appointments', 'human_request', 'clinic_info', 'clinic_hours', 'clinic_address', 'clinic_pricing', 'clinic_voucher', 'clinic_specialties', 'clinic_booking_guide', 'ai_overloaded'].includes(finalResponse.intent) &&
    !finalResponse.answer.includes('không thay thế')
  ) {
    finalResponse.answer += '\n\n*Thông tin mang tính tham khảo, không thay thế chẩn đoán bác sĩ.*';
  }

  return withScopeMeta(finalResponse, responseLayer, llmSource, llmModel, {
    llmCalls,
    ...(responseSourceIsFallback(llmSource, responseLayer) && llmFailureDetail ? { failureDetail: llmFailureDetail } : {}),
  });
}

function responseSourceIsFallback(source, layer) {
  return layer === 'FALLBACK_RULE' || String(source || '').startsWith('fallback_');
}

module.exports = {
  processChatMessage,
  detectInjectionSignals,
  validateAnswerContent,
  isCodeLikeAnswer,
  isMathSolutionAnswer,
  isPoeticStanzaAnswer,
  ruleBasedDynamicFallback,
  buildSpecialtyNotAvailableResponse,
  buildRejectionResponse,
  normalizeText,
};
