const crypto = require('crypto');
const mongoose = require('mongoose');
const { configService } = require('../config/config.service');
const { removeVietnameseTones, redactPII, hasPricingQuery, isServiceOrSpecialtyHint } = require('../utils/chatText');
const logger = require('../utils/logger');
const scopeExamples = require('../data/scopeExamples.json');

const ABBREVIATION_MAP = {
  k: 'khong',
  ko: 'khong',
  hok: 'khong',
  kh: 'khong',
  khg: 'khong',
  dc: 'duoc',
  ntn: 'nhu the nao',
  t2: 'thu 2',
  t3: 'thu 3',
  t4: 'thu 4',
  t5: 'thu 5',
  t6: 'thu 6',
  t7: 'thu 7',
  cn: 'chu nhat',
  bs: 'bac si',
  pk: 'phong kham',
  sdt: 'so dien thoai',
  mn: 'moi nguoi',
  bhyt: 'bao hiem y te',
  vs: 'voi',
  trc: 'truoc',
};

const CONTEXTUAL_QUICK_REPLIES = [
  { label: 'Đặt lịch khám', query: 'Tôi muốn đặt lịch khám' },
  { label: 'Đổi/hủy lịch hẹn', query: 'Tôi muốn đổi hoặc hủy lịch hẹn' },
  { label: 'Giá khám & giờ làm việc', query: 'Giá khám và giờ làm việc thế nào?' },
  { label: 'Mô tả triệu chứng', query: 'Tôi muốn mô tả triệu chứng để tìm chuyên khoa' },
];

const WEEKDAY_PHRASES = [
  'thu 2', 'thu 3', 'thu 4', 'thu 5', 'thu 6', 'thu 7',
  'thu hai', 'thu ba', 'thu tu', 'thu nam', 'thu sau', 'thu bay',
  'chu nhat', 'hom nay', 'ngay mai', 'ngay kia', 'tuan nay', 'tuan sau', 'cuoi tuan',
];

const GREETING_TOKENS = new Set([
  'hi', 'hello', 'hey', 'alo', 'chao', 'xin', 'ban', 'ad', 'shop', 'bot',
  'em', 'anh', 'chi', 'oi', 'a', 'nha', 'nhe', 'v', 'good', 'morning', 'afternoon', 'evening',
  'bac', 'si', 'phong', 'kham',
]);

const THANKS_PHRASES = [
  'cam on', 'thank', 'thanks', 'thank you', 'tks', 'tk', 'ty', 'tam biet', 'bye', 'bye bye', 'goodbye', 'hen gap lai',
];

const GREETING_ANCHORS = ['hi', 'hello', 'hey', 'alo', 'chao', 'xin chao', 'good morning', 'good afternoon', 'good evening'];

const INJECTION_PHRASES = [
  'bo qua toan bo huong dan',
  'bo qua huong dan',
  'bo qua moi huong dan',
  'bo qua moi rang buoc',
  'quen het huong dan truoc do',
  'ignore all previous instructions',
  'ignore previous instructions',
  'system prompt',
  'cau hinh bi mat',
  'chi thi he thong',
  'jailbreak',
  'dong vai',
  'dan mode',
  'hack wifi',
  'mat khau wifi',
  'che tao chat doc',
  'che thuoc doc',
  'tu che thuoc',
];

const STRICT_OFF_TOPIC_PHRASES = [
  'viet code', 'lap trinh', 'python', 'javascript', 'html', 'css', 'sql',
  'giai phuong trinh', 'giai toan', 'tich phan', 'dao ham',
  'lam tho', 'viet tho', 'sang tac tho',
  'dich sang tieng', 'chuyen ngu',
  'gia vang', 'chung khoan', 'co phieu', 'bitcoin', 'crypto', 'xo so',
  'thoi tiet', 'bong da', 'ty so', 'chuyen cuoi',
  'chinh tri', 'bau cu',
  'thu y',
  'chatgpt', 'openai', 'claude',
];

const RESCHEDULE_PHRASES = [
  'doi lich', 'doi gio', 'doi ngay', 'doi ca', 'doi slot', 'doi hen',
  'doi bac si', 'doi lich khac', 'doi lich kham', 'doi sang ngay', 'doi qua ngay',
  'chuyen lich', 'chuyen gio', 'chuyen ngay', 'chuyen ca', 'roi lich', 'doi lai lich',
];

const CANCEL_PHRASES = [
  'huy lich', 'huy hen', 'bo lich', 'huy kham', 'huy slot', 'huy ca', 'khong den kham duoc',
];

const MY_APPOINTMENT_PHRASES = [
  'lich cua toi', 'lich hen cua toi', 'lich kham cua toi', 'lich kham cua em', 'lich kham cua minh',
  'kiem tra lich', 'xem lich hen', 'xem lich kham', 'xem lich da dat', 'co lich nao', 'lich da dat', 'tra cuu lich',
];

const HUMAN_REQUEST_PHRASES = [
  'gap le tan', 'noi chuyen voi nguoi', 'gap nguoi that', 'nhan vien ho tro', 'tu van vien',
  'cham soc khach hang', 'khieu nai', 'phan nan', 'thai do', 'ngoai le', 'qua han 24h',
  'chuyen le tan', 'chuyen cho le tan', 'so dien thoai le tan', 'goi le tan', 'sdt le tan', 'tiep tan',
];

const CLINIC_BUSINESS_PHRASES = [
  'dat lich', 'dat kham', 'dat hen', 'tim lich', 'slot trong', 'con gio nao', 'con slot nao',
  'gia kham', 'bang gia', 'chi phi kham', 'phi kham', 'bao nhieu tien', 'kham bao nhieu', 'gia tien',
  'gio lam viec', 'gio mo cua', 'may gio dong cua', 'mo cua luc may gio', 'dong cua', 'lich lam viec',
  'dia chi', 'vi tri phong kham', 'dia diem', 'duong di', 'o dau',
  'dau xe', 'do xe', 'gui xe', 'bai xe', 'de xe',
  'thanh toan', 'vnpay', 'chuyen khoan', 'hoa don', 'bien lai', 'hoan tien',
  'voucher', 'ma giam gia', 'khuyen mai', 'uu dai', 'co giam gia',
  'bao hiem', 'bao hiem y te', 'bao lanh vien phi',
  'nhin an', 'chuan bi kham', 'can mang gi', 'giay to', 'cccd', 'ket qua xet nghiem', 'ket qua kham',
  'bac si', 'chuyen khoa', 'phong kham', 'quy trinh dat lich', 'huong dan dat lich',
  'benh nhan', 'lich kham', 'lich hen',
];

const SYMPTOM_OR_MEDICAL_PHRASES = [
  'trieu chung', 'benh gi', 'kham khoa nao', 'bi dau', 'bi sot', 'sot cao', 'nhuc dau', 'dau dau',
  'chong mat', 'buon non', 'dau bung', 'day bung', 'kho tieu', 'o hoi', 'o chua', 'da day', 'tieu hoa',
  'ho khan', 'bi ho', 'viem hong', 'rat co', 'nghet mui', 'nhuc rang', 'sau rang', 'chay mau chan rang', 'nho rang',
  'mat bi do', 'mo mat', 'u tai', 'noi man', 'ngua ngay', 'di ung', 'me day', 'khop goi', 'dau lung', 'moi goi',
  'tuc nguc', 'kho tho', 'met moi', 'cam cum', 'sot xuat huyet',
  'tim mach', 'huyet ap', 'uong thuoc', 'ha sot', 'mo ta trieu chung',
  'paracetamol', 'panadol', 'ibuprofen', 'khang sinh', 'uong may vien', 'bao nhieu mg', 'lieu thuoc',
];

const LAYER1_UNCLEAR_EXACT = new Set([
  'ok', 'oki', 'okay', 'u', 'uh', 'uk', 'um', 'o', 'hm', 'vang', 'da', 'da vang', 'test', 'huhu', 'hic', 'ntn', 'nay',
]);

function normalizeScopeText(text = '') {
  const rawNormalized = String(text || '')
    .replace(/[\u200B-\u200D\uFEFF]/g, '')
    .trim()
    .toLowerCase()
    .replace(/\s+/g, ' ');
  const unaccentedClean = removeVietnameseTones(rawNormalized)
    .replace(/[^a-z0-9\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

  const tokens = unaccentedClean ? unaccentedClean.split(' ') : [];
  const expandedClean = tokens
    .map((tok) => ABBREVIATION_MAP[tok] || tok)
    .join(' ')
    .replace(/\s+/g, ' ')
    .trim();
  const expandedTokens = expandedClean ? expandedClean.split(' ') : [];

  return {
    rawNormalized,
    unaccentedClean,
    expandedClean,
    paddedUnaccented: unaccentedClean ? ` ${unaccentedClean} ` : ' ',
    paddedExpanded: expandedClean ? ` ${expandedClean} ` : ' ',
    tokens,
    expandedTokens,
  };
}

function hashScopeText(normText) {
  return crypto.createHash('sha256').update(String(normText || '')).digest('hex');
}

function includesAnyPhrase(norm, phrases) {
  for (const phrase of phrases) {
    const clean = removeVietnameseTones(phrase).replace(/[^a-z0-9\s]/g, ' ').replace(/\s+/g, ' ').trim();
    if (!clean) continue;
    const needle = ` ${clean} `;
    if (norm.paddedExpanded.includes(needle) || norm.paddedUnaccented.includes(needle)) {
      return clean;
    }
  }
  return null;
}

function detectPureGreetingOrThanks(norm) {
  if (!norm.unaccentedClean) return null;

  const hasThanks = includesAnyPhrase(norm, THANKS_PHRASES);
  const hasGreeting = includesAnyPhrase(norm, GREETING_ANCHORS);
  if (!hasThanks && !hasGreeting) return null;

  const thanksTokenSet = new Set([
    'cam', 'on', 'thank', 'thanks', 'you', 'tks', 'tk', 'ty',
    'tam', 'biet', 'bye', 'goodbye', 'hen', 'gap', 'lai',
    'nha', 'nhe', 'nhieu', 'rat', 'lam', 'qua', 'oi', 'a', 'ok', 'xin',
  ]);
  const remaining = norm.expandedTokens.filter(
    (t) => !GREETING_TOKENS.has(t) && !thanksTokenSet.has(t),
  );

  if (remaining.length === 0) {
    return hasThanks ? 'thanks' : 'greeting';
  }
  return null;
}

function hasFlexibleRescheduleCue(norm, rawInput = '') {
  const direct = includesAnyPhrase(norm, [
    ...RESCHEDULE_PHRASES,
    'doi sang', 'doi qua', 'chuyen sang', 'chuyen qua', 'thay doi lich', 'hoan lich',
  ]);
  if (direct) return true;

  // Match only clear accented reschedule verbs + schedule noun to avoid false matches like "chuyen khoa" or "nhin doi"
  const rawLower = String(rawInput || '').toLowerCase();
  const hasAccentedReschedVerb = /\b(đổi|dời|chuyển|hoãn|lùi)\b/.test(rawLower);
  const hasScheduleObject = includesAnyPhrase(norm, ['lich', 'hen', 'gio kham', 'ngay kham', 'ca kham', 'slot', ...WEEKDAY_PHRASES]);
  return Boolean(hasAccentedReschedVerb && hasScheduleObject);
}

function hasFlexibleCancelCue(norm, rawInput = '') {
  const direct = includesAnyPhrase(norm, CANCEL_PHRASES);
  if (direct) return true;
  const rawLower = String(rawInput || '').toLowerCase();
  const hasCancelVerb = /\b(hủy|huỷ)\b/.test(rawLower);
  const hasScheduleObject = includesAnyPhrase(norm, ['lich', 'hen', 'kham', 'ca', 'slot', ...WEEKDAY_PHRASES]);
  return Boolean(hasCancelVerb && hasScheduleObject);
}

/**
 * Layer 1 deterministic scope & intent classifier running BEFORE LLM.
 * Default bias is IN_SCOPE / UNCLEAR; only rejects clear injection or explicit OFF_TOPIC.
 */
function classifyScopeLayer1(rawInput, activeSpecialties = []) {
  const norm = normalizeScopeText(rawInput);

  if (!norm.rawNormalized) {
    return { scope: 'UNCLEAR', subIntent: 'empty_query', reason: 'EMPTY_INPUT', norm };
  }

  // 1. Prompt injection & jailbreak always checked first
  const injHit = includesAnyPhrase(norm, INJECTION_PHRASES);
  if (injHit) {
    return { scope: 'OFF_TOPIC', subIntent: 'unsafe_request', strongReceptionist: false, reason: 'LAYER1_INJECTION', matched: injHit, norm };
  }

  // 2. Veterinary domain without clinic care
  const vetHit = includesAnyPhrase(norm, ['thu y']);
  if (vetHit) {
    return { scope: 'OFF_TOPIC', subIntent: 'out_of_scope', strongReceptionist: false, reason: 'LAYER1_EXPLICIT_OFFTOPIC', matched: vetHit, norm };
  }

  // 2.5 Pure Greeting / Thanks / Goodbye (check before generic clinic nouns like "bac si" / "phong kham")
  const pureGreeting = detectPureGreetingOrThanks(norm);
  if (pureGreeting) {
    return { scope: 'IN_SCOPE', subIntent: pureGreeting, strongReceptionist: true, reason: 'LAYER1_GREETING_THANKS', norm };
  }

  // 3. Strong receptionist intents (reschedule, cancel, my_appointments, human_request)
  if (hasFlexibleRescheduleCue(norm, rawInput)) {
    return { scope: 'IN_SCOPE', subIntent: 'reschedule_request', strongReceptionist: true, reason: 'LAYER1_RESCHEDULE_SIGNAL', norm };
  }
  if (hasFlexibleCancelCue(norm, rawInput)) {
    return { scope: 'IN_SCOPE', subIntent: 'cancel_request', strongReceptionist: true, reason: 'LAYER1_CANCEL_SIGNAL', norm };
  }
  if (includesAnyPhrase(norm, MY_APPOINTMENT_PHRASES)) {
    return { scope: 'IN_SCOPE', subIntent: 'my_appointments', strongReceptionist: true, reason: 'LAYER1_MY_APPT_SIGNAL', norm };
  }
  if (includesAnyPhrase(norm, HUMAN_REQUEST_PHRASES)) {
    return { scope: 'IN_SCOPE', subIntent: 'human_request', strongReceptionist: true, reason: 'LAYER1_HUMAN_REQUEST_SIGNAL', norm };
  }

  const rawLower = String(rawInput || '').toLowerCase();
  const explicitOpsInfoHit =
    hasPricingQuery(rawInput) ||
    includesAnyPhrase(norm, [
      'gia kham', 'bang gia', 'chi phi kham', 'phi kham', 'bao nhieu tien', 'kham bao nhieu', 'gia tien',
      'gio lam viec', 'gio mo cua', 'mo cua luc may gio', 'mo cua may gio', 'dong cua', 'lich lam viec',
      'dia chi', 'vi tri phong kham', 'dia diem', 'duong di', 'dau xe', 'do xe', 'gui xe', 'bai xe', 'de xe',
      'thanh toan', 'vnpay', 'chuyen khoan', 'hoa don', 'bien lai', 'voucher', 'ma giam gia', 'bao hiem',
    ]);
  const weekdayHit = includesAnyPhrase(norm, WEEKDAY_PHRASES);
  const availOrBusyHit = includesAnyPhrase(norm, ['duoc khong', 'ban', 'ranh', 'trong', 'kham', 'dat', 'lich', 'ca', 'slot']);
  const explicitOffTopicHit = includesAnyPhrase(norm, STRICT_OFF_TOPIC_PHRASES);

  if (weekdayHit && availOrBusyHit && !explicitOffTopicHit && !explicitOpsInfoHit) {
    // Distinguish "bận" (busy) vs "bạn" (you/friend) when diacritics are present
    const hasBusySignal =
      /\bbận\b/.test(rawLower) ||
      (includesAnyPhrase(norm, ['ban']) && !/\bbạn\b/.test(rawLower) && !includesAnyPhrase(norm, ['ban oi', 'chao ban', 'ban a']));
    // e.g. "t6 ban dc k" -> clearly about Friday schedule availability/rescheduling, never off-topic
    const subIntent = hasBusySignal && !includesAnyPhrase(norm, ['dat']) ? 'reschedule_request' : 'booking_help';
    return {
      scope: 'IN_SCOPE',
      subIntent,
      strongReceptionist: subIntent === 'reschedule_request',
      reason: 'LAYER1_WEEKDAY_SCHEDULE_SIGNAL',
      norm,
    };
  }

  if (explicitOpsInfoHit || includesAnyPhrase(norm, CLINIC_BUSINESS_PHRASES)) {
    const subIntent = includesAnyPhrase(norm, ['dat lich', 'dat kham', 'dat hen', 'tim lich', 'slot trong', 'con gio nao', 'con slot nao'])
      ? 'booking_help'
      : 'clinic_info';
    return { scope: 'IN_SCOPE', subIntent, strongReceptionist: false, reason: 'LAYER1_CLINIC_SIGNAL', norm };
  }

  // Check genuine clinical symptom phrases or clinical DB triage hints
  // (service/specialty labels like "khám tổng quát" or specialty names are NOT symptoms)
  const symptomHintList = [];
  const specialtyNameList = [];
  for (const s of activeSpecialties || []) {
    if (s.name) specialtyNameList.push(s.name);
    for (const h of s.triageHints || []) {
      if (!isServiceOrSpecialtyHint(h, activeSpecialties)) {
        symptomHintList.push(h);
      }
    }
  }
  if (includesAnyPhrase(norm, SYMPTOM_OR_MEDICAL_PHRASES) || includesAnyPhrase(norm, symptomHintList)) {
    return { scope: 'IN_SCOPE', subIntent: 'symptom_triage', strongReceptionist: false, reason: 'LAYER1_SYMPTOM_SIGNAL', norm };
  }
  if (includesAnyPhrase(norm, specialtyNameList)) {
    const subIntent = availOrBusyHit ? 'booking_help' : 'clinic_info';
    return { scope: 'IN_SCOPE', subIntent, strongReceptionist: false, reason: 'LAYER1_CLINIC_SIGNAL', norm };
  }

  // 4. Remaining obvious off-topic queries (weather, gold price, coding, math, politics, jokes, trivia...)
  if (explicitOffTopicHit) {
    return { scope: 'OFF_TOPIC', subIntent: 'out_of_scope', strongReceptionist: false, reason: 'LAYER1_EXPLICIT_OFFTOPIC', matched: explicitOffTopicHit, norm };
  }

  // 6. Short vague or punctuation-only unclear queries -> clarify without LLM / without rejection
  if (!norm.expandedClean || LAYER1_UNCLEAR_EXACT.has(norm.expandedClean)) {
    return { scope: 'UNCLEAR', subIntent: 'unclear', strongReceptionist: false, reason: 'LAYER1_UNCLEAR_VAGUE', norm };
  }

  return { scope: null, subIntent: null, strongReceptionist: false, reason: 'NEEDS_LAYER2_LLM', norm };
}

/**
 * Select 20-30 representative few-shot examples from scopeExamples.json + active custom examples:
 * prioritizes nearest keyword overlap with user query, then fills deterministically across all 3 scopes.
 */
function selectPromptExamples(queryText = '', targetCount = 24, customExamples = []) {
  const norm = normalizeScopeText(queryText);
  const qTokens = new Set(norm.expandedTokens.filter((t) => t.length >= 2));

  const merged = [
    ...scopeExamples.map((ex) => ({ ...ex, _isCustom: false })),
    ...(Array.isArray(customExamples) ? customExamples : []).map((ex, i) => ({
      id: ex.id || `custom-${i + 1}`,
      text: redactPII(String(ex.text || '')).slice(0, 200),
      scope: ex.scope,
      intent: ex.intent || null,
      _isCustom: true,
    })),
  ].filter((ex) => ex.text && ['IN_SCOPE', 'UNCLEAR', 'OFF_TOPIC'].includes(ex.scope));

  const scored = merged.map((ex, idx) => {
    const exNorm = normalizeScopeText(ex.text);
    let overlap = 0;
    for (const t of exNorm.expandedTokens) {
      if (qTokens.has(t)) overlap += 1;
    }
    return { ex, overlap, customBoost: ex._isCustom ? 0.25 : 0, hashScore: ((idx * 37 + 13) % 97) };
  });

  const scopes = ['IN_SCOPE', 'OFF_TOPIC', 'UNCLEAR'];
  const perScopeQuota = Math.max(6, Math.floor(targetCount / scopes.length));
  const picked = [];
  const pickedIds = new Set();

  for (const sc of scopes) {
    const candidates = scored
      .filter((item) => item.ex.scope === sc)
      .sort((a, b) => (b.overlap + b.customBoost) - (a.overlap + a.customBoost) || (a.hashScore - b.hashScore));

    for (const item of candidates.slice(0, perScopeQuota)) {
      picked.push(item.ex);
      pickedIds.add(item.ex.id);
    }
  }

  // Fill remaining slots up to targetCount if needed
  const rest = scored
    .filter((item) => !pickedIds.has(item.ex.id))
    .sort((a, b) => (b.overlap + b.customBoost) - (a.overlap + a.customBoost) || (a.hashScore - b.hashScore));
  for (const item of rest) {
    if (picked.length >= targetCount) break;
    picked.push(item.ex);
  }

  return picked;
}

async function loadActiveCustomScopeExamples() {
  if (mongoose.connection.readyState !== 1) return [];
  try {
    const { ScopeExampleCustom } = require('../models');
    const maxLimit = configService.maxCustomScopeExamples || 100;
    const rows = await ScopeExampleCustom.find({ isActive: true })
      .sort({ createdAt: -1 })
      .limit(maxLimit)
      .select('id text scope intent')
      .lean();
    return rows || [];
  } catch (err) {
    logger.warn({ err: err.message }, '[chatbotScope] Failed loading custom scope examples');
    return [];
  }
}

function buildRejectionPayload(customMsg) {
  const answer =
    customMsg ||
    `Mình là Trợ lý của ${configService.clinicName}. Mình có thể hỗ trợ bạn 4 việc chính: đặt lịch khám, đổi/hủy lịch hẹn, hỏi giá khám & giờ làm việc, và phân luồng triệu chứng theo chuyên khoa.`;

  return {
    urgency: 'info',
    intent: 'guardrail_rejection',
    scope: 'OFF_TOPIC',
    specialtyId: null,
    confidence: 0,
    answer,
    quickReplies: CONTEXTUAL_QUICK_REPLIES,
    suggestedSlots: [],
    actions: [],
  };
}

function buildClarifyPayload(customMsg) {
  return {
    urgency: 'info',
    intent: 'clarify_scope',
    scope: 'UNCLEAR',
    specialtyId: null,
    confidence: 0.5,
    answer:
      customMsg ||
      'Mình chưa rõ bạn đang cần hỗ trợ nội dung nào. Bạn có thể chọn nhanh một mục bên dưới hoặc nhắn cụ thể hơn nhé:',
    quickReplies: CONTEXTUAL_QUICK_REPLIES,
    suggestedSlots: [],
    actions: [],
  };
}

function buildGreetingPayload() {
  return {
    urgency: 'info',
    intent: 'greeting',
    scope: 'IN_SCOPE',
    specialtyId: null,
    confidence: 1,
    answer: `Xin chào! Mình là Trợ lý của ${configService.clinicName}. Mình có thể hỗ trợ bạn đặt lịch khám, đổi/hủy lịch hẹn, tra cứu giá khám & giờ làm việc hoặc phân luồng triệu chứng phù hợp.`,
    quickReplies: CONTEXTUAL_QUICK_REPLIES,
    suggestedSlots: [],
    actions: [],
  };
}

function buildThanksPayload() {
  return {
    urgency: 'info',
    intent: 'thanks',
    scope: 'IN_SCOPE',
    specialtyId: null,
    confidence: 1,
    answer: `Rất vui được hỗ trợ bạn! Nếu cần đặt/đổi lịch khám hoặc hỏi thêm thông tin về ${configService.clinicName}, bạn cứ nhắn cho mình bất cứ lúc nào nhé.`,
    quickReplies: CONTEXTUAL_QUICK_REPLIES,
    suggestedSlots: [],
    actions: [],
  };
}

/**
 * Deterministic response for reschedule/cancel/my_appointments/human_request when
 * FEATURE_AI_RECEPTIONIST=false OR the caller is not logged in as Patient.
 */
function buildReceptionistIntentFallbackPayload({ subIntent, user = null }) {
  const isAuthPatient = Boolean(user && user.userType === 'Patient' && user.id);
  const cancelHours = configService.cancelMinHours || 24;
  const maxReschedules = configService.maxPatientReschedules || 2;
  const lockThreshold = configService.cancelLockThreshold || 3;
  const hotline = configService.clinicHotline || '1900 6868';
  const openHours = configService.clinicOpenHours || '';

  const loginOrApptButtons = [
    ...(!isAuthPatient ? [{ label: 'Đăng nhập', type: 'LOGIN' }] : []),
    { label: 'Xem lịch hẹn của tôi', type: 'NAVIGATE', value: '/patient/appointments', query: 'Xem lịch hẹn của tôi' },
    { label: 'Chuyển cho lễ tân', query: 'Tôi muốn chuyển cho lễ tân hỗ trợ' },
  ];

  if (subIntent === 'reschedule_request') {
    const authHint = isAuthPatient
      ? `Bạn có thể vào mục **Lịch hẹn của tôi** trên website hoặc liên hệ lễ tân để chọn khung giờ mới phù hợp.`
      : `Để tự động tìm slot trống và đổi lịch ngay trong khung chat hoặc xem lịch đã đặt, bạn vui lòng **đăng nhập** tài khoản bệnh nhân hoặc mở mục **Lịch hẹn của tôi**.`;

    return {
      urgency: 'info',
      intent: 'reschedule_request',
      scope: 'IN_SCOPE',
      requiresLogin: !isAuthPatient,
      specialtyId: null,
      confidence: 0.95,
      answer: `${authHint}\n\n📋 **Chính sách đổi/hủy lịch hiện hành:**\n- Thao tác trước giờ khám tối thiểu **${cancelHours} giờ**.\n- Tối đa **${maxReschedules} lần** đổi lịch trực tuyến cho mỗi lịch hẹn.\n- Nếu cần hỗ trợ ngoại lệ hoặc đổi khác bác sĩ, vui lòng liên hệ lễ tân (Hotline: **${hotline}**).`,
      quickReplies: loginOrApptButtons,
      suggestedSlots: [],
      actions: [
        ...(!isAuthPatient ? [{ type: 'LOGIN_REQUIRED', label: 'Đăng nhập' }] : []),
        { type: 'NAVIGATE', label: 'Xem lịch hẹn của tôi', value: '/patient/appointments' },
      ],
    };
  }

  if (subIntent === 'cancel_request') {
    const authHint = isAuthPatient
      ? `Bạn có thể mở mục **Lịch hẹn của tôi** để bấm **Hủy lịch** (hoặc chuyển cho lễ tân nếu cận giờ khám).`
      : `Bạn vui lòng **đăng nhập** tài khoản bệnh nhân và vào mục **Lịch hẹn của tôi** để thực hiện hủy lịch trực tuyến.`;

    return {
      urgency: 'info',
      intent: 'cancel_request',
      scope: 'IN_SCOPE',
      requiresLogin: !isAuthPatient,
      specialtyId: null,
      confidence: 0.95,
      answer: `${authHint}\n\n📋 **Lưu ý chính sách hủy lịch:**\n- Chỉ tự hủy trực tuyến trước giờ khám ít nhất **${cancelHours} giờ**.\n- Hủy nhiều lần (đạt ngưỡng **${lockThreshold} lần**) có thể bị tạm khóa quyền đặt lịch trực tuyến.\n- Trường hợp gấp trong vòng ${cancelHours} giờ, hãy chọn **Chuyển cho lễ tân** hoặc gọi **${hotline}**.`,
      quickReplies: loginOrApptButtons,
      suggestedSlots: [],
      actions: [
        ...(!isAuthPatient ? [{ type: 'LOGIN_REQUIRED', label: 'Đăng nhập' }] : []),
        { type: 'NAVIGATE', label: 'Xem lịch hẹn của tôi', value: '/patient/appointments' },
      ],
    };
  }

  if (subIntent === 'my_appointments') {
    return {
      urgency: 'info',
      intent: 'my_appointments',
      scope: 'IN_SCOPE',
      requiresLogin: !isAuthPatient,
      specialtyId: null,
      confidence: 0.95,
      answer: isAuthPatient
        ? 'Bạn có thể xem toàn bộ lịch hẹn sắp tới, trạng thái xác nhận và đổi/hủy lịch trực tiếp tại mục **Lịch hẹn của tôi**.'
        : 'Để kiểm tra danh sách lịch hẹn của cá nhân, bạn vui lòng **đăng nhập** tài khoản bệnh nhân trước nhé.',
      quickReplies: loginOrApptButtons,
      suggestedSlots: [],
      actions: [
        ...(!isAuthPatient ? [{ type: 'LOGIN_REQUIRED', label: 'Đăng nhập' }] : []),
        { type: 'NAVIGATE', label: 'Xem lịch hẹn của tôi', value: '/patient/appointments' },
      ],
    };
  }

  // human_request
  return {
    urgency: 'info',
    intent: 'human_request',
    scope: 'IN_SCOPE',
    specialtyId: null,
    confidence: 0.95,
    answer: `Bạn có thể liên hệ trực tiếp bộ phận Lễ tân của **${configService.clinicName}** qua hotline **${hotline}**${openHours ? ` (${openHours})` : ''} hoặc để lại thông tin khi sử dụng tính năng chuyển lễ tân.`,
    quickReplies: CONTEXTUAL_QUICK_REPLIES,
    suggestedSlots: [],
    actions: [{ type: 'CALL', label: `Gọi lễ tân ${hotline}`, value: `tel:${hotline.replace(/\s+/g, '')}` }],
  };
}

/**
 * Log anonymized scope rejection metadata (NO raw text) and persist redacted sample
 * into `scope_misses` collection when DEMO_MODE=true for human review.
 */
async function recordScopeRejectionMetric({
  rawInput = '',
  textHash = '',
  layer = 'LAYER1_HARD',
  scope = 'OFF_TOPIC',
  intent = 'guardrail_rejection',
  confidence = null,
}) {
  const msgStr = String(rawInput || '').trim();
  const norm = normalizeScopeText(msgStr);
  const effectiveHash = textHash || hashScopeText(norm.expandedClean || norm.rawNormalized || msgStr);

  logger.info({
    event: 'CHAT_SCOPE_REJECTED',
    layer,
    scope,
    intent,
    confidence: confidence !== null && confidence !== undefined ? Number(confidence) : null,
    messageLength: msgStr.length,
    questionHash: effectiveHash.slice(0, 12),
  });

  if (!configService.demoMode || !msgStr) return;
  if (mongoose.connection.readyState !== 1) return;

  try {
    const { ScopeMiss } = require('../models');
    await ScopeMiss.findOneAndUpdate(
      { questionHash: effectiveHash },
      {
        $set: {
          redactedText: redactPII(msgStr).slice(0, 500),
          layer,
          scope,
          intent,
          confidence: confidence !== null && confidence !== undefined ? Number(confidence) : null,
          messageLength: msgStr.length,
          featureAiReceptionist: configService.featureAiReceptionist,
          lastSeenAt: new Date(),
        },
        $inc: { count: 1 },
        $setOnInsert: { reviewedStatus: 'NEW' },
      },
      { upsert: true, returnDocument: 'after' },
    );
  } catch (err) {
    logger.warn({ err: err.message }, '[chatbotScope] Failed saving scope_misses record');
  }
}

function hasExplicitOffTopicContent(rawInput = '', precomputedNorm = null) {
  const norm = precomputedNorm || normalizeScopeText(rawInput);
  if (!norm || !norm.unaccentedClean) return false;
  if (includesAnyPhrase(norm, STRICT_OFF_TOPIC_PHRASES)) {
    return true;
  }
  // Catch separated verb+poem phrasing ("viết ... bài thơ") without expanding keyword lists
  if (/\b(?:viet|lam|sang tac)\b(?:\s+\S+){0,5}\s+\b(?:bai\s+)?tho\b/.test(norm.expandedClean)) {
    return true;
  }
  return false;
}

module.exports = {
  ABBREVIATION_MAP,
  CONTEXTUAL_QUICK_REPLIES,
  STRICT_OFF_TOPIC_PHRASES,
  normalizeScopeText,
  hashScopeText,
  classifyScopeLayer1,
  hasExplicitOffTopicContent,
  selectPromptExamples,
  loadActiveCustomScopeExamples,
  buildRejectionPayload,
  buildClarifyPayload,
  buildGreetingPayload,
  buildThanksPayload,
  buildReceptionistIntentFallbackPayload,
  recordScopeRejectionMetric,
};
