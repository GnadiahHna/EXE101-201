const { removeVietnameseTones, matchesWordBoundary } = require('../../utils/chatText');
const { parseViDateExpression } = require('../../utils/viDateParser');
const { configService } = require('../../config/config.service');
const { clock } = require('../clock.service');
const { classifyScopeLayer1 } = require('../chatbotScope.service');

const DEPT_PREFIXES = ['chuyen khoa', 'khoa', 'ben', 'phong kham'];

const GENERIC_NON_DEPT_MODIFIERS = ['sieu am', 'xet nghiem', 'suc khoe', 'goi kham', 'gia kham'];

const SINGLE_TOKEN_SYMPTOM_PREFIXES = ['hoa', 'chong', 'nham', 'com', 'mo', 'dau', 'do', 'kho', 'nhuc', 'cay', 'ngua', 'sung'];
const SINGLE_TOKEN_SYMPTOM_SUFFIXES = ['bi', 'dau', 'mo', 'com', 'nhuc', 'cay', 'ngua', 'do'];

const SLOT_SCHEDULE_CUES = [
  'co ca',
  'con ca',
  'co ca khong',
  'con ca khong',
  'ca nao',
  'ca kham',
  'con lich',
  'co lich',
  'lich kham',
  'lich nao',
  'lich trong',
  'con gio',
  'co gio',
  'gio kham',
  'gio trong',
  'khung gio',
  'con slot',
  'slot trong',
  'con cho',
  'dat lich',
  'dat kham',
  'tim lich',
  'kham duoc khong',
  'kham dc k',
  'con khong',
  'con k',
  'con ko',
  'con hok',
  'co k',
  'co ko',
];

const SPECIALTY_CATALOG_PHRASES = [
  'nhung chuyen khoa nao',
  'cac chuyen khoa nao',
  'nhung chuyen khoa gi',
  'cac chuyen khoa gi',
  'co nhung chuyen khoa',
  'co nhung chuyen khoa gi',
  'co cac chuyen khoa',
  'co cac chuyen khoa gi',
  'co nhung khoa nao',
  'co nhung khoa gi',
  'cac khoa nao',
  'kham nhung khoa nao',
  'kham chuyen khoa nao',
  'gom nhung khoa nao',
  'gom cac khoa nao',
  'danh sach chuyen khoa',
  'danh sach cac khoa',
  'phong kham co khoa nao',
  'phong kham co chuyen khoa nao',
  'co khoa gi',
  'phuc vu nhung khoa nao',
  'phuc vu chuyen khoa nao',
];

const NON_SLOT_OPS_EXCLUSIONS = [
  'gia kham',
  'chi phi kham',
  'bang gia',
  'phi kham',
  'bao nhieu tien',
  'gia bao nhieu',
  'nhin an',
  'giay to',
  'bhyt',
  'bao hiem',
  'vnpay',
  'dia chi',
  'gui xe',
  'dau xe',
  'do xe',
  'gio mo cua',
  'gio lam viec',
];

function containsTokenExact(haystack, token) {
  if (!haystack || !token) return false;
  let idx = haystack.indexOf(token);
  while (idx !== -1) {
    const before = idx === 0 ? ' ' : haystack[idx - 1];
    const afterIdx = idx + token.length;
    const after = afterIdx >= haystack.length ? ' ' : haystack[afterIdx];
    if (' .,!?;:()/-'.includes(before) && ' .,!?;:()/-'.includes(after)) {
      return idx;
    }
    idx = haystack.indexOf(token, idx + 1);
  }
  return -1;
}

function getPrecedingWord(text, startIdx) {
  const prefix = text.slice(0, startIdx).trimEnd();
  if (!prefix) return '';
  const parts = prefix.split(/\s+/);
  return parts[parts.length - 1] || '';
}

function getFollowingWord(text, endIdx) {
  const suffix = text.slice(endIdx).trimStart();
  if (!suffix) return '';
  const parts = suffix.split(/\s+/);
  return parts[0] || '';
}

function hasSlotOrScheduleCue(normText) {
  const clean = removeVietnameseTones(String(normText || ''));
  return matchesWordBoundary(clean, SLOT_SCHEDULE_CUES);
}

/**
 * Dynamically match an active specialty strictly from DB `activeSpecialties` (no hardcode list).
 * Handles multi-word department names, shortened multi-word cores (e.g. "xương khớp" -> "Cơ Xương Khớp"),
 * department prefixes ("khoa tim mạch", "chuyên khoa mắt"), and protects against symptom/checkup false positives.
 */
function matchActiveSpecialtyFromQuery(rawInput = '', activeSpecialties = [], { allowOpsModifiers = false } = {}) {
  if (!rawInput || !Array.isArray(activeSpecialties) || activeSpecialties.length === 0) {
    return null;
  }

  const normInput = removeVietnameseTones(rawInput).replace(/\s+/g, ' ').trim();
  const lowerRaw = String(rawInput || '').toLowerCase().replace(/\s+/g, ' ').trim();
  const candidates = [];

  for (const spec of activeSpecialties) {
    if (!spec || !spec.id || !spec.name) continue;
    const rawNameLower = String(spec.name).toLowerCase().trim();
    const normName = removeVietnameseTones(spec.name).replace(/\s+/g, ' ').trim();
    if (!normName) continue;
    const tokens = normName.split(' ').filter(Boolean);

    if (tokens.length >= 2) {
      // 1. Exact full normalized specialty name (highest score)
      if (matchesWordBoundary(normInput, [normName])) {
        candidates.push({ spec, score: normName.length + 20 });
        continue;
      }

      // 2. Department prefix + any contiguous subphrase >= 2 tokens or tail tokens
      const subPhrases = [];
      for (let i = 0; i < tokens.length; i += 1) {
        if (i + 1 < tokens.length) {
          subPhrases.push(tokens.slice(i).join(' '));
        }
      }
      let matched = false;
      for (const prefix of DEPT_PREFIXES) {
        for (const sub of subPhrases) {
          if (matchesWordBoundary(normInput, [`${prefix} ${sub}`])) {
            candidates.push({ spec, score: sub.length + 12 });
            matched = true;
            break;
          }
        }
        if (matched) break;
      }
      if (matched) continue;

      // 3. Unprefixed tail >= 2 words (e.g. "xương khớp" from "Cơ Xương Khớp"),
      // skipping generic exam modifiers unless `allowOpsModifiers` is set (e.g. pricing lookup "giá khám tổng quát")
      if (tokens.length >= 3) {
        const tail = tokens.slice(1).join(' ');
        const idx = containsTokenExact(normInput, tail);
        if (idx !== -1) {
          const prevSlice = normInput.slice(Math.max(0, idx - 25), idx).trimEnd();
          const hasGenericExamModifier =
            !allowOpsModifiers && GENERIC_NON_DEPT_MODIFIERS.some((mod) => prevSlice.endsWith(mod));
          if (!hasGenericExamModifier) {
            candidates.push({ spec, score: tail.length });
          }
        }
      }
    } else {
      // Single-token specialty (e.g. "Mắt")
      const singleTok = tokens[0];
      const hasDeptPrefixMatch = DEPT_PREFIXES.some((prefix) => matchesWordBoundary(normInput, [`${prefix} ${singleTok}`]));
      if (hasDeptPrefixMatch) {
        candidates.push({ spec, score: singleTok.length + 10 });
        continue;
      }

      // Accented single token only when NOT inside a symptom description ("mắt bị mờ", "hoa mắt")
      const accentedIdx = containsTokenExact(lowerRaw, rawNameLower);
      if (accentedIdx !== -1) {
        const prevWord = removeVietnameseTones(getPrecedingWord(lowerRaw, accentedIdx));
        const nextWord = removeVietnameseTones(getFollowingWord(lowerRaw, accentedIdx + rawNameLower.length));
        const looksLikeSymptom =
          SINGLE_TOKEN_SYMPTOM_PREFIXES.includes(prevWord) || SINGLE_TOKEN_SYMPTOM_SUFFIXES.includes(nextWord);
        if (!looksLikeSymptom) {
          candidates.push({ spec, score: singleTok.length + 4 });
        }
      }
    }
  }

  if (candidates.length === 0) return null;
  candidates.sort((a, b) => b.score - a.score);
  return candidates[0].spec;
}

/**
 * Only treat as a catalog "list all specialties" query when user asks for all specialties
 * AND has NO specific specialty named AND NO date/time/slot inquiry.
 */
function isGenuineListSpecialtiesQuestion(rawInput = '', activeSpecialties = []) {
  const norm = removeVietnameseTones(String(rawInput || '')).replace(/\s+/g, ' ').trim();
  if (!norm) return false;
  if (!matchesWordBoundary(norm, SPECIALTY_CATALOG_PHRASES)) {
    return false;
  }

  const matchedSpec = matchActiveSpecialtyFromQuery(rawInput, activeSpecialties);
  if (matchedSpec) return false;

  const tz = configService.clinicTimeZone || 'Asia/Ho_Chi_Minh';
  const viDate = parseViDateExpression(rawInput, { now: clock.now(), timeZone: tz, maxDaysAhead: 30 });
  if (viDate.dateFrom || viDate.partOfDay || viDate.minTime || viDate.maxTime || hasSlotOrScheduleCue(norm)) {
    return false;
  }

  return true;
}

/**
 * Resolve queries asking about schedule/slots for a specific active DB specialty + time window.
 * E.g. "chuyên khoa xương khớp ngày mai có ca k", "bên răng hàm mặt thứ 7 còn lịch không", "khoa tim mạch chiều nay".
 */
function resolveExplicitSpecialtySlotIntent(
  rawInput = '',
  activeSpecialties = [],
  { now = clock.now(), timeZone = configService.clinicTimeZone || 'Asia/Ho_Chi_Minh' } = {},
) {
  const text = String(rawInput || '').trim();
  if (!text) return null;

  const norm = removeVietnameseTones(text).replace(/\s+/g, ' ').trim();
  if (matchesWordBoundary(norm, NON_SLOT_OPS_EXCLUSIONS)) {
    return null;
  }

  const l1 = classifyScopeLayer1(text, activeSpecialties);
  if (['reschedule_request', 'cancel_request', 'my_appointments', 'human_request'].includes(l1.subIntent)) {
    return null;
  }

  const specialty = matchActiveSpecialtyFromQuery(text, activeSpecialties);
  if (!specialty) return null;

  const viDate = parseViDateExpression(text, { now, timeZone, maxDaysAhead: 30 });
  const hasTimeConstraint = Boolean(
    viDate.dateFrom || viDate.partOfDay || viDate.minTime || viDate.maxTime || viDate.ambiguous || viDate.outOfWindow,
  );
  const slotCue = hasSlotOrScheduleCue(norm);

  if (!hasTimeConstraint && !slotCue) {
    return null;
  }

  return {
    specialty,
    viDate,
    hasTimeConstraint,
    hasSlotCue: slotCue,
  };
}

module.exports = {
  matchActiveSpecialtyFromQuery,
  hasSlotOrScheduleCue,
  isGenuineListSpecialtiesQuestion,
  resolveExplicitSpecialtySlotIntent,
};
