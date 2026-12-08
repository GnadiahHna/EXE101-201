/**
 * Text normalization and PII redaction utilities for Chatbot triage.
 */

/**
 * Remove Vietnamese accents and convert to lowercase for accent-insensitive matching.
 * @param {string} str
 * @returns {string}
 */
function removeVietnameseTones(str) {
  if (!str || typeof str !== 'string') return '';
  let res = str.toLowerCase();
  res = res.replace(/à|á|ạ|ả|ã|â|ầ|ấ|ậ|ẩ|ẫ|ă|ằ|ắ|ặ|ẳ|ẵ/g, 'a');
  res = res.replace(/è|é|ẹ|ẻ|ẽ|ê|ề|ế|ệ|ể|ễ/g, 'e');
  res = res.replace(/ì|í|ị|ỉ|ĩ/g, 'i');
  res = res.replace(/ò|ó|ọ|ỏ|õ|ô|ồ|ố|ộ|ổ|ỗ|ơ|ờ|ớ|ợ|ở|ỡ/g, 'o');
  res = res.replace(/ù|ú|ụ|ủ|ũ|ư|ừ|ứ|ự|ử|ữ/g, 'u');
  res = res.replace(/ỳ|ý|ỵ|ỷ|ỹ/g, 'y');
  res = res.replace(/đ/g, 'd');
  // Combine diacritics
  res = res.normalize('NFD').replace(/[\u0300-\u036f]/g, '');
  return res;
}

/**
 * Word-boundary matching using regex on normalized text.
 * Ensures "sot" doesn't match inside "so tay" and matches whole words/phrases.
 * @param {string} text - Raw or normalized text
 * @param {string|string[]} patterns - Word(s) or phrase(s) to match
 * @returns {boolean}
 */
function matchesWordBoundary(text, patterns) {
  if (!text) return false;
  const normalized = removeVietnameseTones(text);
  const list = Array.isArray(patterns) ? patterns : [patterns];

  return list.some((pattern) => {
    const normPattern = removeVietnameseTones(pattern).trim();
    if (!normPattern) return false;
    // Word boundary in regex (\b works on ASCII word characters, which normPattern is after removeVietnameseTones)
    const escaped = normPattern.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const regex = new RegExp(`(?:^|\\s|[.,!?;:()\\/\\-])${escaped}(?:$|\\s|[.,!?;:()\\/\\-])`, 'i');
    return regex.test(normalized);
  });
}

/**
 * Redact sensitive PII before forwarding user messages to external LLMs.
 * Covers: Vietnamese phone numbers, emails, Citizen IDs (CCCD 12 digits, CMND 9 digits), and specific home addresses.
 *
 * @param {string} text
 * @returns {string}
 */
function redactPII(text) {
  if (!text || typeof text !== 'string') return '';
  let sanitized = text;

  // 1. Email addresses
  sanitized = sanitized.replace(/\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/g, '[EMAIL]');

  // 2. Phone numbers (VN standard: 09x, 03x, 07x, 08x, 05x or +84...)
  sanitized = sanitized.replace(/(?:\+84|0)(?:3[2-9]|5[2689]|7[06-9]|8[1-9]|9\d)\d{7}\b/g, '[PHONE]');
  // General fallback for 10-11 continuous digits
  sanitized = sanitized.replace(/\b\d{10,11}\b/g, '[PHONE]');

  // 3. CCCD (12 digits) & CMND (9 digits)
  sanitized = sanitized.replace(/\b\d{12}\b/g, '[CCCD]');
  sanitized = sanitized.replace(/\b\d{9}\b/g, '[CMND]');

  // 4. Street address patterns (e.g. số 123 đường..., ngõ 45...)
  sanitized = sanitized.replace(/(?:số|so|nhà số|dia chi|địa chỉ)\s*\d+[\w\s,/.-]{5,30}(?:đường|phố|ngõ|hẻm|phường|quận|tp|thành phố|tỉnh)/gi, '[ADDRESS]');

  return sanitized;
}

const PRICING_QUERY_PHRASES = [
  'bang gia',
  'gia kham',
  'chi phi kham',
  'phi kham',
  'chi phi',
  'le phi',
  'vien phi',
  'tien kham',
  'muc phi',
  'gia tien',
  'kham ton bao nhieu',
  'kham bao nhieu',
  'bao nhieu tien',
  'gia bao nhieu',
  'ton bao nhieu',
  'het bao nhieu',
];

const VN_DIACRITIC_REGEX = /[àáạảãâầấậẩẫăằắặẳẵèéẹẻẽêềếệểễìíịỉĩòóọỏõôồốộổỗơờớợởỡùúụủũưừứựửữỳýỵỷỹđ]/i;
const UNACCENTED_PRICE_HOMOGRAPHS = /\b(?:gia dinh|tham gia|chuyen gia|quoc gia|tac gia|danh gia|gia su|gia nhap|gia tang|gia han|gia vang|mien phi|phi cong|phi loi nhuan)\b/g;

const CLINICAL_SYMPTOM_TOKENS = [
  'dau',
  'nhuc',
  'sot',
  'ho',
  'met',
  'moi',
  'chong mat',
  'hoa mat',
  'buon non',
  'non',
  'o chua',
  'o hoi',
  'kho tho',
  'tuc nguc',
  'hoi hop',
  'tim dap',
  'te bi',
  'yeu liet',
  'noi kho',
  'sung',
  'ngua',
  'do mat',
  'mo mat',
  'kho mat',
  'chay mau',
  'e buot',
  'sau rang',
  'viem',
  'di ung',
  'me day',
  'trieu chung',
  'benh gi',
];

/**
 * Determine whether a message asks about examination fees or clinic pricing
 * structurally (handles interleaved specialty/service phrases like "giá khám tổng quát bao nhiêu").
 */
function hasPricingQuery(rawInput = '') {
  const rawStr = String(rawInput || '').trim();
  const norm = removeVietnameseTones(rawStr).replace(/\s+/g, ' ').trim();
  if (!norm) return false;
  if (matchesWordBoundary(norm, PRICING_QUERY_PHRASES)) {
    return true;
  }
  if (matchesWordBoundary(norm, ['chi phi', 'muc phi', 'tien kham', 'vien phi', 'le phi'])) {
    return true;
  }

  const rawLower = rawStr.toLowerCase();
  const hasDiacritics = VN_DIACRITIC_REGEX.test(rawLower);
  const safeNorm = norm.replace(UNACCENTED_PRICE_HOMOGRAPHS, ' ');

  const hasExplicitPriceToken = hasDiacritics
    ? ((/(?:^|[^\p{L}])giá(?:$|[^\p{L}])/iu.test(rawLower) && !matchesWordBoundary(norm, ['danh gia', 'gia vang'])) ||
        (/(?:^|[^\p{L}])phí(?:$|[^\p{L}])/iu.test(rawLower) && !matchesWordBoundary(norm, ['mien phi'])))
    : matchesWordBoundary(safeNorm, ['gia', 'phi']);

  const hasScopeAnchor = matchesWordBoundary(norm, ['kham', 'bao nhieu', 'chuyen khoa', 'bac si', 'dich vu', 'tong quat']);
  return Boolean(hasExplicitPriceToken && hasScopeAnchor);
}

/**
 * Check whether a specialty triageHint actually names an administrative exam/service
 * or specialty department (e.g. "khám tổng quát", "hàm mặt") rather than a bodily symptom.
 */
function isServiceOrSpecialtyHint(hint = '', activeSpecialties = []) {
  const normHint = removeVietnameseTones(String(hint || '')).replace(/\s+/g, ' ').trim();
  if (!normHint) return false;
  const tokens = normHint.split(' ').filter(Boolean);
  if (tokens.length === 0) return false;

  if (
    ['kham', 'dich', 'goi', 'kiem', 'chup', 'xet', 'sieu'].includes(tokens[0]) &&
    !matchesWordBoundary(normHint, CLINICAL_SYMPTOM_TOKENS)
  ) {
    return true;
  }

  for (const spec of Array.isArray(activeSpecialties) ? activeSpecialties : []) {
    const normSpec = removeVietnameseTones(spec?.name || '').replace(/\s+/g, ' ').trim();
    if (!normSpec) continue;
    const specTokens = normSpec.split(' ').filter(Boolean);
    const tail = specTokens.length >= 2 ? specTokens.slice(1).join(' ') : '';
    if ((normHint === normSpec || (tail && normHint === tail)) && !matchesWordBoundary(normHint, CLINICAL_SYMPTOM_TOKENS)) {
      return true;
    }
  }

  return false;
}

const MAX_SHORT_DOCTOR_DEGREE_LEN = 35;

/**
 * Format doctor display name for slot cards, pricing lists, and chatbot replies.
 * Uses `fullName` as primary display name; prepends `degree` ONLY when it is a
 * concise title (<= 35 chars). Strips a single trailing period on short degrees
 * (e.g. "Bác sĩ chuyên khoa II." -> "Bác sĩ chuyên khoa II"), while rejecting
 * long descriptions, multi-clause text (`;`, `,`, newlines), multiple dots, or
 * multi-word strings with a period in the middle.
 */
function formatDoctorDisplayName(doctor, fallback = 'Bác sĩ chuyên khoa') {
  const fullName = String(doctor?.fullName || '')
    .replace(/\s+/g, ' ')
    .trim();
  if (!fullName) return fallback;

  const rawDegree = String(doctor?.degree || '')
    .replace(/\s+/g, ' ')
    .trim();
  if (!rawDegree) return fullName;

  if (/\.{2,}$/.test(rawDegree) || /[!?;:,]$/.test(rawDegree)) {
    return fullName;
  }

  const normalizedDegree = rawDegree.endsWith('.') ? rawDegree.slice(0, -1).trim() : rawDegree;
  if (!normalizedDegree) return fullName;

  const hasMiddleSentencePeriod =
    normalizedDegree.includes('.') &&
    (/\.\s|\s\.|\.{2,}/.test(normalizedDegree) || normalizedDegree.includes(' '));

  const isShortConciseTitle =
    normalizedDegree.length <= MAX_SHORT_DOCTOR_DEGREE_LEN &&
    !/[.!?;:,]$/.test(normalizedDegree) &&
    !/[;,\n\r]/.test(normalizedDegree) &&
    !hasMiddleSentencePeriod;

  if (!isShortConciseTitle) {
    return fullName;
  }

  if (fullName.toLowerCase().startsWith(normalizedDegree.toLowerCase())) {
    return fullName;
  }
  return `${normalizedDegree} ${fullName}`;
}

module.exports = {
  removeVietnameseTones,
  matchesWordBoundary,
  redactPII,
  hasPricingQuery,
  isServiceOrSpecialtyHint,
  formatDoctorDisplayName,
  MAX_SHORT_DOCTOR_DEGREE_LEN,
  CLINICAL_SYMPTOM_TOKENS,
};
