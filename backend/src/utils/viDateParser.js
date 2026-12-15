const { removeVietnameseTones } = require('./chatText');
const { toClinicDateString, toClinicTimeString } = require('./timezone');

const WEEKDAY_TOKENS = [
  { day: 1, patterns: ['thu hai', 'thu 2', 't2'] },
  { day: 2, patterns: ['thu ba', 'thu 3', 't3'] },
  { day: 3, patterns: ['thu tu', 'thu bon', 'thu 4', 't4'] },
  { day: 4, patterns: ['thu nam', 'thu 5', 't5'] },
  { day: 5, patterns: ['thu sau', 'thu 6', 't6'] },
  { day: 6, patterns: ['thu bay', 'thu 7', 't7'] },
  { day: 7, patterns: ['chu nhat', 'cn'] },
];

const PART_OF_DAY_WINDOWS = {
  MORNING: { minTime: '07:00', maxTime: '12:00', label: 'buổi sáng' },
  AFTERNOON: { minTime: '12:00', maxTime: '17:30', label: 'buổi chiều' },
  EVENING: { minTime: '17:30', maxTime: '21:30', label: 'buổi tối' },
  NOON: { minTime: '11:00', maxTime: '14:00', label: 'buổi trưa' },
};

function addDaysToDateStr(dateStr, offsetDays) {
  const [y, m, d] = dateStr.split('-').map(Number);
  const utc = new Date(Date.UTC(y, m - 1, d + offsetDays));
  return utc.toISOString().slice(0, 10);
}

/**
 * ISO weekday: 1 (Mon) .. 7 (Sun)
 */
function getIsoWeekday(dateStr) {
  const [y, m, d] = dateStr.split('-').map(Number);
  const utcDay = new Date(Date.UTC(y, m - 1, d)).getUTCDay();
  return utcDay === 0 ? 7 : utcDay;
}

function formatHourMinute(hour, minute = 0) {
  const hh = String(Math.max(0, Math.min(23, hour))).padStart(2, '0');
  const mm = String(Math.max(0, Math.min(59, minute))).padStart(2, '0');
  return `${hh}:${mm}`;
}

function resolveHourWithMeridiem(rawHour, meridiem) {
  let h = Number(rawHour);
  if (!Number.isFinite(h) || h < 0 || h > 23) return null;
  if (meridiem === 'chieu' || meridiem === 'toi') {
    if (h >= 1 && h <= 11) h += 12;
  } else if (meridiem === 'trua') {
    if (h >= 1 && h <= 4) h += 12;
  } else if (meridiem === 'sang') {
    if (h === 12) h = 0;
  }
  return h;
}

function containsToken(normText, token) {
  const escaped = token.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  // Avoid dynamic RegExp warning by scanning boundary tokens manually
  let idx = normText.indexOf(token);
  while (idx !== -1) {
    const before = idx === 0 ? ' ' : normText[idx - 1];
    const afterIdx = idx + escaped.length;
    const after = afterIdx >= normText.length ? ' ' : normText[afterIdx];
    const isBoundaryBefore = ' .,!?;:()/-'.includes(before);
    const isBoundaryAfter = ' .,!?;:()/-'.includes(after);
    if (isBoundaryBefore && isBoundaryAfter) return true;
    idx = normText.indexOf(token, idx + 1);
  }
  return false;
}

function containsTokenUnicode(lowerText, token) {
  let idx = lowerText.indexOf(token);
  while (idx !== -1) {
    const before = idx === 0 ? ' ' : lowerText[idx - 1];
    const afterIdx = idx + token.length;
    const after = afterIdx >= lowerText.length ? ' ' : lowerText[afterIdx];
    const isBoundaryBefore = ' .,!?;:()/-'.includes(before);
    const isBoundaryAfter = ' .,!?;:()/-'.includes(after);
    if (isBoundaryBefore && isBoundaryAfter) return true;
    idx = lowerText.indexOf(token, idx + 1);
  }
  return false;
}

function hasVietnameseDiacritics(rawText) {
  return /[àáạảãâầấậẩẫăằắặẳẵèéẹẻẽêềếệểễìíịỉĩòóọỏõôồốộổỗơờớợởỡùúụủũưừứựửữỳýỵỷỹđ]/i.test(rawText);
}

function extractPartOfDay(rawText, norm) {
  const lower = String(rawText || '')
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/nhịn ăn sáng|ăn sáng/g, ' ');
  const cleanedNorm = String(norm || '').replace(/nhin an sang|an sang/g, ' ').replace(/\s+/g, ' ').trim();

  // Prefer accented exact tokens first ("tối" != "tôi", "sáng" != "dời sang")
  if (containsTokenUnicode(lower, 'chiều') || containsTokenUnicode(lower, 'buổi chiều')) return 'AFTERNOON';
  if (containsTokenUnicode(lower, 'sáng') || containsTokenUnicode(lower, 'buổi sáng')) return 'MORNING';
  if (containsTokenUnicode(lower, 'tối') || containsTokenUnicode(lower, 'buổi tối')) return 'EVENING';
  if (containsTokenUnicode(lower, 'trưa') || containsTokenUnicode(lower, 'buổi trưa')) return 'NOON';

  // If the text already uses Vietnamese diacritics, avoid matching "tôi" -> "tối" or "sang" -> "sáng"
  if (hasVietnameseDiacritics(lower)) {
    return null;
  }

  // Fallback for unaccented Vietnamese input (disambiguate "doi sang" vs "buoi sang", "toi" vs "buoi toi")
  if (containsToken(cleanedNorm, 'chieu')) return 'AFTERNOON';
  if (containsToken(cleanedNorm, 'trua')) return 'NOON';
  if (
    containsToken(cleanedNorm, 'buoi sang') ||
    containsToken(cleanedNorm, 'sang nay') ||
    containsToken(cleanedNorm, 'sang mai') ||
    containsToken(cleanedNorm, 'sang thu') ||
    (containsToken(cleanedNorm, 'sang') && !containsToken(cleanedNorm, 'doi sang') && !containsToken(cleanedNorm, 'chuyen sang'))
  ) {
    return 'MORNING';
  }
  if (
    containsToken(cleanedNorm, 'buoi toi') ||
    containsToken(cleanedNorm, 'toi nay') ||
    containsToken(cleanedNorm, 'toi mai') ||
    containsToken(cleanedNorm, 'toi thu')
  ) {
    return 'EVENING';
  }
  return null;
}

function parseTimePartToken(token) {
  if (!token) return null;
  const colonIdx = token.indexOf(':');
  if (colonIdx > 0) {
    const h = Number(token.slice(0, colonIdx));
    const m = Number(token.slice(colonIdx + 1));
    if (Number.isInteger(h) && Number.isInteger(m) && h >= 0 && h <= 23 && m >= 0 && m <= 59) {
      return { hour: h, minute: m };
    }
    return null;
  }
  const hIdx = token.indexOf('h');
  if (hIdx > 0) {
    const h = Number(token.slice(0, hIdx));
    const rest = token.slice(hIdx + 1);
    const m = rest === '' ? 0 : Number(rest);
    if (Number.isInteger(h) && Number.isInteger(m) && h >= 0 && h <= 23 && m >= 0 && m <= 59) {
      return { hour: h, minute: m };
    }
    return null;
  }
  const num = Number(token);
  if (Number.isInteger(num) && num >= 0 && num <= 23) {
    return { hour: num, minute: 0 };
  }
  return null;
}

function findKeywordTimeConstraint(norm, keyword) {
  const words = norm.split(' ');
  for (let i = 0; i < words.length - 1; i += 1) {
    if (words[i] !== keyword) continue;
    const parsed = parseTimePartToken(words[i + 1]);
    if (!parsed) continue;
    let nextIdx = i + 2;
    if (words[nextIdx] === 'gio' || words[nextIdx] === 'h') {
      nextIdx += 1;
      const maybeMin = Number(words[nextIdx]);
      if (Number.isInteger(maybeMin) && maybeMin >= 0 && maybeMin <= 59) {
        parsed.minute = maybeMin;
        nextIdx += 1;
      }
    }
    const maybeMeridiem = words[nextIdx];
    const meridiem = ['sang', 'trua', 'chieu', 'toi'].includes(maybeMeridiem) ? maybeMeridiem : null;
    return { rawHour: parsed.hour, rawMinute: parsed.minute, meridiem };
  }
  return null;
}

function parseExplicitDate(norm, todayStr) {
  const words = norm.split(' ');
  for (const w of words) {
    const clean = w.replace(/^[.,!?;:()]+|[.,!?;:()]+$/g, '');
    if (/^\d{4}-\d{2}-\d{2}$/.test(clean) && !Number.isNaN(Date.parse(`${clean}T00:00:00Z`))) {
      return clean;
    }
    if (/^\d{1,2}\/\d{1,2}$/.test(clean) || /^\d{1,2}\/\d{1,2}\/\d{4}$/.test(clean)) {
      const parts = clean.split('/').map(Number);
      const day = parts[0];
      const month = parts[1];
      const year = parts[2] || Number(todayStr.slice(0, 4));
      if (month >= 1 && month <= 12 && day >= 1 && day <= 31) {
        const mm = String(month).padStart(2, '0');
        const dd = String(day).padStart(2, '0');
        const candidate = `${year}-${mm}-${dd}`;
        const dObj = new Date(`${candidate}T00:00:00Z`);
        if (!Number.isNaN(dObj.getTime()) && dObj.toISOString().slice(0, 10) === candidate) {
          return candidate;
        }
      }
    }
  }
  return null;
}

/**
 * Deterministic Vietnamese natural-language date & time parser.
 *
 * @param {string} text
 * @param {object} [options]
 * @param {Date} [options.now]
 * @param {string} [options.timeZone='Asia/Ho_Chi_Minh']
 * @param {number} [options.maxDaysAhead=30]
 * @returns {{
 *   dateFrom: string|null,
 *   dateTo: string|null,
 *   partOfDay: 'MORNING'|'AFTERNOON'|'EVENING'|null,
 *   minTime: string|null,
 *   maxTime: string|null,
 *   ambiguous: boolean,
 *   outOfWindow: boolean,
 *   clarificationQuestion: string|null,
 *   today: string,
 *   todayWeekday: number,
 *   normalizedText: string
 * }}
 */
function parseViDateExpression(text = '', options = {}) {
  const now = options.now instanceof Date ? options.now : new Date(options.now || Date.now());
  const timeZone = options.timeZone || 'Asia/Ho_Chi_Minh';
  const maxDaysAhead = Number.isFinite(Number(options.maxDaysAhead)) ? Number(options.maxDaysAhead) : 30;

  const today = toClinicDateString(now, timeZone);
  const currentTime = toClinicTimeString(now, timeZone);
  const todayWeekday = getIsoWeekday(today);
  const maxAllowedDate = addDaysToDateStr(today, maxDaysAhead);

  const norm = removeVietnameseTones(String(text || ''))
    .replace(/\s+/g, ' ')
    .trim();

  let dateFrom = null;
  let dateTo = null;
  let partOfDay = extractPartOfDay(text, norm);
  let minTime = null;
  let maxTime = null;
  let ambiguous = false;
  let clarificationQuestion = null;

  // 1. Time expressions: "sau 3h chieu", "truoc 10h"
  const afterConstraint = findKeywordTimeConstraint(norm, 'sau');
  const beforeConstraint = findKeywordTimeConstraint(norm, 'truoc');

  if (afterConstraint) {
    const { rawHour, rawMinute, meridiem } = afterConstraint;
    const mer = meridiem || (partOfDay === 'AFTERNOON' ? 'chieu' : partOfDay === 'EVENING' ? 'toi' : null);

    if (!mer && rawHour >= 7 && rawHour <= 9) {
      ambiguous = true;
      clarificationQuestion = `Bạn muốn tìm lịch sau ${rawHour} giờ sáng hay ${rawHour} giờ tối?`;
    } else if (!mer && rawHour >= 1 && rawHour <= 6) {
      const h = resolveHourWithMeridiem(rawHour, 'chieu');
      minTime = formatHourMinute(h, rawMinute);
      if (!partOfDay) partOfDay = 'AFTERNOON';
    } else {
      const h = resolveHourWithMeridiem(rawHour, mer);
      if (h !== null) {
        minTime = formatHourMinute(h, rawMinute);
        if (!partOfDay) {
          partOfDay = h < 12 ? 'MORNING' : h < 18 ? 'AFTERNOON' : 'EVENING';
        }
      }
    }
  }

  if (beforeConstraint) {
    const { rawHour, rawMinute, meridiem } = beforeConstraint;
    const mer = meridiem || (partOfDay === 'AFTERNOON' ? 'chieu' : partOfDay === 'EVENING' ? 'toi' : null);
    if (!mer && rawHour >= 7 && rawHour <= 8) {
      ambiguous = true;
      clarificationQuestion = `Bạn muốn tìm lịch trước ${rawHour} giờ sáng hay ${rawHour} giờ tối?`;
    } else {
      const h = resolveHourWithMeridiem(rawHour, mer || (rawHour <= 6 ? 'chieu' : 'sang'));
      if (h !== null) {
        maxTime = formatHourMinute(h, rawMinute);
        if (!partOfDay) {
          partOfDay = h <= 12 ? 'MORNING' : h <= 18 ? 'AFTERNOON' : 'EVENING';
        }
      }
    }
  }

  // Normalize NOON partOfDay -> filter by min/max time window and leave shiftType null (or AFTERNOON/MORNING overlap)
  if (partOfDay === 'NOON') {
    minTime = minTime || PART_OF_DAY_WINDOWS.NOON.minTime;
    maxTime = maxTime || PART_OF_DAY_WINDOWS.NOON.maxTime;
    partOfDay = null;
  } else if (partOfDay && PART_OF_DAY_WINDOWS[partOfDay]) {
    minTime = minTime || PART_OF_DAY_WINDOWS[partOfDay].minTime;
    maxTime = maxTime || PART_OF_DAY_WINDOWS[partOfDay].maxTime;
  }

  // 2. Date expressions (Priority: explicit date -> weekday/weekend -> relative mai/hom nay/ngay kia)
  const isNextWeek = containsToken(norm, 'tuan sau') || containsToken(norm, 'tuan toi');
  const isThisWeek = containsToken(norm, 'tuan nay');

  let targetWeekday = null;
  for (const item of WEEKDAY_TOKENS) {
    if (item.patterns.some((p) => containsToken(norm, p))) {
      targetWeekday = item.day;
      break;
    }
  }

  const explicitDate = parseExplicitDate(norm, today);
  if (explicitDate) {
    dateFrom = explicitDate;
    dateTo = explicitDate;
  } else if (containsToken(norm, 'cuoi tuan')) {
    if (isNextWeek) {
      const daysToNextMon = 8 - todayWeekday;
      dateFrom = addDaysToDateStr(today, daysToNextMon + 5); // Next Saturday
      dateTo = addDaysToDateStr(today, daysToNextMon + 6);   // Next Sunday
    } else if (todayWeekday === 7) {
      dateFrom = today;
      dateTo = today;
    } else {
      dateFrom = addDaysToDateStr(today, 6 - todayWeekday);
      dateTo = addDaysToDateStr(today, 7 - todayWeekday);
    }
  } else if (targetWeekday !== null) {
    if (isNextWeek) {
      const daysToNextMonday = 8 - todayWeekday;
      const targetDate = addDaysToDateStr(today, daysToNextMonday + (targetWeekday - 1));
      dateFrom = targetDate;
      dateTo = targetDate;
    } else if (isThisWeek) {
      const offset = targetWeekday - todayWeekday;
      const targetDate = addDaysToDateStr(today, offset < 0 ? offset + 7 : offset);
      dateFrom = targetDate;
      dateTo = targetDate;
    } else {
      let delta = (targetWeekday - todayWeekday + 7) % 7;
      if (delta === 0 && maxTime && currentTime >= maxTime) {
        delta = 7;
      }
      const targetDate = addDaysToDateStr(today, delta);
      dateFrom = targetDate;
      dateTo = targetDate;
    }
  } else if (containsToken(norm, 'hom nay')) {
    dateFrom = today;
    dateTo = today;
  } else if (containsToken(norm, 'ngay mai') || containsToken(norm, 'mai')) {
    const tomorrow = addDaysToDateStr(today, 1);
    dateFrom = tomorrow;
    dateTo = tomorrow;
  } else if (containsToken(norm, 'ngay kia') || containsToken(norm, 'ngay mot')) {
    const dayAfter = addDaysToDateStr(today, 2);
    dateFrom = dayAfter;
    dateTo = dayAfter;
  } else if (isNextWeek) {
    const daysToNextMonday = 8 - todayWeekday;
    dateFrom = addDaysToDateStr(today, daysToNextMonday);
    dateTo = addDaysToDateStr(today, daysToNextMonday + 6);
  } else {
    const vaguePhrases = ['hom nao', 'ngay nao', 'ngay khac', 'luc nao', 'ranh', 'khi khac'];
    if (vaguePhrases.some((p) => containsToken(norm, p)) && !partOfDay && !minTime && !maxTime) {
      ambiguous = true;
      clarificationQuestion = 'Bạn muốn đổi hoặc tìm lịch vào ngày nào (ví dụ: mai, thứ Sáu chiều, hay cuối tuần này)?';
    }
  }

  // Check if user requested "thứ X tuần này" when it already passed -> handled above, now check booking window
  let outOfWindow = false;
  if (dateFrom && dateFrom < today) {
    outOfWindow = true;
    clarificationQuestion = clarificationQuestion || `Ngày ${dateFrom} đã qua. Bạn vui lòng chọn ngày từ hôm nay (${today}) trở đi nhé.`;
  } else if (dateFrom && dateFrom > maxAllowedDate) {
    outOfWindow = true;
    clarificationQuestion =
      clarificationQuestion ||
      `Phòng khám hiện hỗ trợ đặt/đổi lịch trong vòng ${maxDaysAhead} ngày tới (tối đa đến ${maxAllowedDate}). Bạn muốn chọn ngày nào trong khoảng này?`;
  }

  if (dateTo && dateTo > maxAllowedDate && dateFrom && dateFrom <= maxAllowedDate) {
    dateTo = maxAllowedDate;
  }

  return {
    dateFrom,
    dateTo,
    partOfDay,
    minTime,
    maxTime,
    ambiguous,
    outOfWindow,
    clarificationQuestion,
    today,
    todayWeekday,
    normalizedText: norm,
  };
}

const VI_WEEKDAY_FRIENDLY = [
  '',
  'thứ Hai',
  'thứ Ba',
  'thứ Tư',
  'thứ Năm',
  'thứ Sáu',
  'thứ Bảy',
  'Chủ nhật',
];

/**
 * Format YYYY-MM-DD as friendly weekday + short date: e.g. "thứ Sáu (4/12)".
 */
function formatWeekdayViDate(dateStr) {
  if (!dateStr || !/^\d{4}-\d{2}-\d{2}$/.test(String(dateStr).trim())) {
    return String(dateStr || '');
  }
  const clean = String(dateStr).trim();
  const [, monthStr, dayStr] = clean.split('-');
  const shortDm = `${Number(dayStr)}/${Number(monthStr)}`;
  const isoWd = getIsoWeekday(clean);
  const label = VI_WEEKDAY_FRIENDLY[isoWd] || clean;
  return `${label} (${shortDm})`;
}

/**
 * Format YYYY-MM-DD as friendly Vietnamese relative/weekday date:
 * e.g. "hôm nay (3/12)", "ngày mai (4/12)", "thứ Sáu (4/12)".
 */
function formatFriendlyViDate(dateStr, { now = new Date(), timeZone = 'Asia/Ho_Chi_Minh', preferWeekday = false } = {}) {
  if (!dateStr || !/^\d{4}-\d{2}-\d{2}$/.test(String(dateStr).trim())) {
    return String(dateStr || '');
  }
  const clean = String(dateStr).trim();
  const refNow = now instanceof Date ? now : new Date(now || Date.now());
  const today = toClinicDateString(refNow, timeZone);
  const tomorrow = addDaysToDateStr(today, 1);
  const [, monthStr, dayStr] = clean.split('-');
  const shortDm = `${Number(dayStr)}/${Number(monthStr)}`;

  if (clean === today) return `hôm nay (${shortDm})`;
  if (clean === tomorrow && !preferWeekday) return `ngày mai (${shortDm})`;
  return formatWeekdayViDate(clean);
}

module.exports = {
  parseViDateExpression,
  addDaysToDateStr,
  getIsoWeekday,
  formatWeekdayViDate,
  formatFriendlyViDate,
  PART_OF_DAY_WINDOWS,
};
