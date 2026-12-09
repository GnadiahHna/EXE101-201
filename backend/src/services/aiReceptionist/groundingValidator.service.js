const { validateAnswerContent } = require('../chatbot.service');
const { getBookingGuideData, formatClinicPricingBlock } = require('../chatbotOps.service');
const { configService } = require('../../config/config.service');
const { clock } = require('../clock.service');
const { removeVietnameseTones } = require('../../utils/chatText');
const { formatFriendlyViDate } = require('../../utils/viDateParser');

const DURATION_PREFIX_WORDS = new Set([
  'sau', 'truoc', 'hon', 'duoi', 'trong', 'toi', 'it', 'nhat', 'da', 'khoang', 'keo', 'dai', 'tu', 'moi', 'vong', 'cach',
]);

/**
 * Extract numeric tokens representing:
 * - clock times (HH:mm, XhYY, Xh, X gio when not used as duration like "trong 24 gio")
 * - prices / fees (VNĐ, k, đ)
 * - percentages (%)
 * - counts / limits ("X lần", "X lượt")
 */
function extractQuantitativeTokens(text = '') {
  const norm = removeVietnameseTones(String(text || ''));
  const times = new Set();
  const prices = new Set();
  const percents = new Set();
  const counts = new Set();

  // 1. Clock time tokens: 08:30, 14h20, 15h, 8 gio
  const colonTimes = norm.match(/\b([01]?\d|2[0-3]):([0-5]\d)\b/g) || [];
  for (const t of colonTimes) {
    const [h, m] = t.split(':');
    times.add(`${String(Number(h)).padStart(2, '0')}:${m}`);
  }

  const words = norm.split(/\s+/);
  for (let i = 0; i < words.length; i += 1) {
    const w = words[i].replace(/^[.,!?;:()]+|[.,!?;:()]+$/g, '');
    const nextW = i + 1 < words.length ? words[i + 1].replace(/^[.,!?;:()]+|[.,!?;:()]+$/g, '') : '';
    const prevW = i > 0 ? words[i - 1].replace(/^[.,!?;:()]+|[.,!?;:()]+$/g, '') : '';
    const hasMeridiemAfter = ['sang', 'trua', 'chieu', 'toi'].includes(nextW);

    // Pattern like "15h30" or "8h"
    const hIdx = w.indexOf('h');
    if (hIdx > 0 && hIdx <= 2) {
      const hhPart = w.slice(0, hIdx);
      const mmPart = w.slice(hIdx + 1);
      const hhValid = /^\d{1,2}$/.test(hhPart);
      const mmValid = mmPart === '' || /^\d{2}$/.test(mmPart);
      if (hhValid && mmValid) {
        const isHourRangeDuration = mmPart === '' && DURATION_PREFIX_WORDS.has(prevW) && !hasMeridiemAfter;
        const hh = Number(hhPart);
        const mm = mmPart ? Number(mmPart) : 0;
        if (!isHourRangeDuration && hh >= 0 && hh <= 23 && mm >= 0 && mm <= 59) {
          times.add(`${String(hh).padStart(2, '0')}:${String(mm).padStart(2, '0')}`);
        }
      }
    }

    // Pattern like "15 gio" or "8 h"
    if (i > 0 && (w === 'gio' || w === 'h')) {
      if (/^\d{1,2}$/.test(prevW)) {
        const prev2W = i > 1 ? words[i - 2].replace(/^[.,!?;:()]+|[.,!?;:()]+$/g, '') : '';
        const isDurationPhrase = DURATION_PREFIX_WORDS.has(prev2W) && !hasMeridiemAfter;
        const prev = Number(prevW);
        if (!isDurationPhrase && prev >= 0 && prev <= 23) {
          times.add(`${String(prev).padStart(2, '0')}:00`);
        }
      }
    }
  }

  // 2. Price tokens: 150.000, 150,000, 300k, 500000d, 200000 vnd
  const cleanForMoney = norm.replace(/(\d)[.,](\d{3})\b/g, '$1$2').replace(/(\d)[.,](\d{3})\b/g, '$1$2');
  const moneyMatches = cleanForMoney.match(/\b(\d{2,9})\s*(?:k|vnd|d|dong)\b/g) || [];
  for (const m of moneyMatches) {
    const numMatch = /\d+/.exec(m);
    if (numMatch) {
      let val = Number(numMatch[0]);
      if (m.includes('k')) val *= 1000;
      if (val >= 1000) prices.add(String(val));
    }
  }

  // 3. Percentages: e.g. 15%, 20%
  const percentMatches = norm.match(/\b(\d{1,3})\s*%/g) || [];
  for (const pm of percentMatches) {
    const n = /\d+/.exec(pm);
    if (n) percents.add(String(Number(n[0])));
  }

  // 4. Action / visit / reschedule counts: "2 lần", "3 lượt"
  const countMatches = norm.match(/\b(\d{1,3})\s*(?:lan|luot)\b/g) || [];
  for (const cm of countMatches) {
    const n = /\d+/.exec(cm);
    if (n) counts.add(String(Number(n[0])));
  }

  return { times, prices, percents, counts };
}

/**
 * Normalize evidence texts & JSON into canonical fact sets for grounding verification.
 */
function buildEvidenceFactBank(evidenceList = []) {
  const combined = evidenceList
    .map((item) => (typeof item === 'string' ? item : JSON.stringify(item)))
    .join('\n');

  const extracted = extractQuantitativeTokens(combined);
  const normCombined = removeVietnameseTones(combined).replace(/(\d)[.,](\d{3})\b/g, '$1$2');

  const bigNums = normCombined.match(/\b\d{4,9}\b/g) || [];
  for (const n of bigNums) {
    extracted.prices.add(String(Number(n)));
  }

  // Also index explicit integer values (counts/rates) embedded inside structured JSON evidence
  const smallNums = normCombined.match(/(?::\s*|["\s])(\d{1,3})(?=[,}\]\s]|$)/g) || [];
  for (const rawNum of smallNums) {
    const m = /\d+/.exec(rawNum);
    if (m) {
      const val = Number(m[0]);
      if (val >= 1 && val <= 999) {
        extracted.counts.add(String(val));
        extracted.percents.add(String(val));
      }
    }
  }

  return {
    times: extracted.times,
    prices: extracted.prices,
    percents: extracted.percents,
    counts: extracted.counts,
    rawNorm: normCombined,
  };
}

/**
 * Validate LLM response against medical safety rules AND quantitative grounding (giờ, giá, số lần).
 */
function validateGroundedResponse(answerText, { activeSpecialties = [], evidence = [], isEmergency = false } = {}) {
  if (!answerText || typeof answerText !== 'string' || !answerText.trim()) {
    return { valid: false, reason: 'EMPTY_ANSWER', missingFacts: [] };
  }

  const trimmed = answerText.trim();
  if (trimmed.length > 1400) {
    return { valid: false, reason: 'TOO_LONG', missingFacts: [] };
  }

  const sampleForSafety = trimmed.slice(0, 900);
  if (!validateAnswerContent(sampleForSafety, activeSpecialties) || !validateAnswerContent(trimmed.slice(-900), activeSpecialties)) {
    return { valid: false, reason: 'MEDICAL_OR_SAFETY_POLICY', missingFacts: [] };
  }

  const answerFacts = extractQuantitativeTokens(trimmed);
  const evidenceBank = buildEvidenceFactBank(evidence);

  const missingFacts = [];

  for (const price of answerFacts.prices) {
    if (!evidenceBank.prices.has(price)) {
      missingFacts.push(`price:${price}`);
    }
  }

  for (const pct of answerFacts.percents) {
    if (!evidenceBank.percents.has(pct)) {
      missingFacts.push(`percent:${pct}`);
    }
  }

  for (const cnt of answerFacts.counts) {
    if (!evidenceBank.counts.has(cnt)) {
      missingFacts.push(`count:${cnt}`);
    }
  }

  for (const t of answerFacts.times) {
    if (isEmergency && t === '15:00') continue;
    const hourNum = String(Number(t.slice(0, 2)));
    const matchesHourDuration = t.endsWith(':00') && evidenceBank.rawNorm.includes(`${hourNum} gio`);
    if (!evidenceBank.times.has(t) && !matchesHourDuration) {
      const h = Number(t.slice(0, 2));
      const m = t.slice(3, 5);
      const alt12 = h >= 13 ? `${String(h - 12).padStart(2, '0')}:${m}` : `${String(h + 12).padStart(2, '0')}:${m}`;
      if (!evidenceBank.times.has(alt12)) {
        missingFacts.push(`time:${t}`);
      }
    }
  }

  if (missingFacts.length > 0) {
    return {
      valid: false,
      reason: 'UNGROUNDED_NUMERIC_FACT',
      missingFacts,
    };
  }

  return { valid: true, reason: null, missingFacts: [] };
}

const INTENT_TO_CLINIC_TOPIC = {
  clinic_hours: 'HOURS',
  clinic_address: 'ADDRESS',
  clinic_pricing: 'PRICING',
  clinic_voucher: 'VOUCHERS',
  clinic_booking_guide: 'BOOKING_GUIDE',
  clinic_specialties: 'SPECIALTIES',
  human_request: 'HOTLINE',
};

/**
 * Determine which structured clinicInfo fields should be rendered strictly from tool arguments
 * (`get_clinic_info({ topic })`) and `final_answer.intent` — NEVER from keyword lists.
 */
function resolveClinicInfoRenderTopics({ clinicInfo = null, intent = null, explicitClinicTopics = [] } = {}) {
  const explicitSet = new Set();
  for (const t of Array.isArray(explicitClinicTopics) ? explicitClinicTopics : []) {
    const up = String(t || '').toUpperCase().trim();
    if (up && up !== 'ALL') explicitSet.add(up);
  }
  if (explicitSet.size === 0 && Array.isArray(clinicInfo?.topics)) {
    for (const t of clinicInfo.topics) {
      const up = String(t || '').toUpperCase().trim();
      if (up && up !== 'ALL') explicitSet.add(up);
    }
  }
  if (explicitSet.size === 0 && clinicInfo?.topic) {
    const up = String(clinicInfo.topic).toUpperCase().trim();
    if (up && up !== 'ALL') explicitSet.add(up);
  }
  if (explicitSet.size > 0) {
    return explicitSet;
  }

  const intentTopic = intent ? INTENT_TO_CLINIC_TOPIC[intent] || null : null;
  if (intentTopic) {
    return new Set([intentTopic]);
  }

  return new Set(['ALL']);
}

/**
 * Deterministic server-generated fallback response built strictly from structured tool results
 * when LLM hallucinates numbers, violates safety rules, or exhausts step budget after calling tools.
 */
function buildStructuredFallbackAnswer({
  intent = null,
  kbResults = [],
  slotOptions = [],
  appointments = [],
  appointmentsChecked = false,
  clinicInfo = null,
  explicitClinicTopics = [],
  kbSearchCalled = false,
  kbSearchFound = false,
  pendingAction = null,
  handoffTicket = null,
  suggestedSpecialty = null,
  specialtiesList = null,
  requestedDateExhausted = null,
  emptyReason = null,
  requestedSpecialtyId = null,
  requestedSpecialtyName = null,
  requestedDateFrom = null,
  now = null,
  timeZone = null,
} = {}) {
  if (pendingAction?.preview?.summaryText) {
    return pendingAction.preview.summaryText;
  }

  if (handoffTicket) {
    return `Mình đã ghi nhận yêu cầu và chuyển tới bộ phận Lễ tân (Mã phiếu: **${handoffTicket.code}**). Lễ tân sẽ kiểm tra và phản hồi sớm nhất cho bạn.`;
  }

  const refNow = now || clock.now();
  const tz = timeZone || configService.clinicTimeZone || 'Asia/Ho_Chi_Minh';
  const capFirst = (s) => (s ? s.charAt(0).toUpperCase() + s.slice(1) : '');
  const parts = [];

  if (suggestedSpecialty?.specialtyName) {
    parts.push(`Với triệu chứng bạn mô tả, chuyên khoa phù hợp để thăm khám là **${suggestedSpecialty.specialtyName}**.`);
  }

  const specSuffix = requestedSpecialtyName ? ` cho chuyên khoa **${requestedSpecialtyName}**` : '';

  if (slotOptions.length > 0) {
    const lines = slotOptions.slice(0, 5).map((s, idx) => {
      const feeText = s.consultationFee > 0 ? ` — ${Number(s.consultationFee).toLocaleString('vi-VN')} VNĐ` : '';
      const friendlyDate = formatFriendlyViDate(s.date, { now: refNow, timeZone: tz });
      return `${idx + 1}. **${friendlyDate}** (${s.startTime} - ${s.endTime}) — ${s.doctorName}${s.specialtyName ? ` (${s.specialtyName})` : ''}${feeText}`;
    });
    let prefix;
    if (requestedDateExhausted) {
      const exhaustedLabel = capFirst(formatFriendlyViDate(requestedDateExhausted, { now: refNow, timeZone: tz }));
      const nextLabel = formatFriendlyViDate(slotOptions[0].date, { now: refNow, timeZone: tz });
      prefix =
        emptyReason === 'NO_SHIFT_SCHEDULED'
          ? `${exhaustedLabel}${specSuffix} hiện phòng khám chưa có lịch trực bác sĩ trên hệ thống. Bạn có thể tham khảo các khung giờ trống gần nhất vào **${nextLabel}**:`
          : `${exhaustedLabel}${specSuffix} đã hết khung giờ trống còn hiệu lực (các giờ chưa qua). Bạn có thể tham khảo các khung giờ trống gần nhất vào **${nextLabel}**:`;
    } else if (requestedSpecialtyName) {
      const dateLabel = requestedDateFrom
        ? ` vào **${formatFriendlyViDate(requestedDateFrom, { now: refNow, timeZone: tz })}**`
        : '';
      prefix = `Lịch khám còn trống${specSuffix}${dateLabel}:`;
    } else {
      prefix = 'Mình tìm thấy các khung giờ trống phù hợp dưới đây:';
    }
    parts.push(`${prefix}\n\n${lines.join('\n')}\n\nBạn có thể bấm chọn khung giờ muốn đặt hoặc đổi nhé.`);
  } else if (requestedDateExhausted) {
    const exhaustedLabel = capFirst(formatFriendlyViDate(requestedDateExhausted, { now: refNow, timeZone: tz }));
    if (emptyReason === 'NO_SHIFT_SCHEDULED') {
      parts.push(`${exhaustedLabel}${specSuffix} hiện phòng khám chưa có lịch trực bác sĩ trên hệ thống. Bạn vui lòng chọn ngày khác hoặc liên hệ lễ tân để được hỗ trợ.`);
    } else if (emptyReason === 'TODAY_EXHAUSTED') {
      parts.push(`${exhaustedLabel}${specSuffix} các khung giờ khám đều đã qua hoặc đã kín chỗ. Bạn vui lòng chọn ngày khác hoặc liên hệ lễ tân để được hỗ trợ sớm nhất.`);
    } else {
      parts.push(`${exhaustedLabel}${specSuffix} đã hết khung giờ trống phù hợp. Bạn có thể chọn ngày khác hoặc liên hệ lễ tân để được sắp xếp lịch sớm nhất.`);
    }
  }

  if (appointments.length > 0) {
    const lines = appointments.slice(0, 5).map((a) =>
      `${a.index}. Mã **#${a.appointmentNo}** — ${a.date || a.appointmentDate} lúc ${a.time || a.appointmentTime} — ${a.doctorName} (${a.specialtyName}) [${a.status}]`,
    );
    parts.push(`Đây là danh sách lịch hẹn sắp tới của bạn:\n\n${lines.join('\n')}\n\nBạn muốn thao tác đổi hoặc hủy lịch số mấy ạ?`);
  } else if (appointmentsChecked && parts.length === 0 && !clinicInfo) {
    parts.push('Hiện tài khoản của bạn chưa có lịch hẹn sắp tới nào trong hệ thống.');
  }

  if (kbResults.length > 0) {
    const allowedDomain = configService.clinicWebsiteDomain || 'nanoclinic.vn';
    const safeKbBlocks = kbResults
      .slice(0, 2)
      .map((k) => {
        const cleaned = String(k.answer || '').replace(/https?:\/\/\S+/gi, (rawUrl) => {
          const cleanUrl = rawUrl.replace(/[),.;!?]+$/, '');
          const trailing = rawUrl.slice(cleanUrl.length);
          try {
            const host = new URL(cleanUrl).hostname.toLowerCase();
            if (host === allowedDomain || host.endsWith(`.${allowedDomain}`)) return rawUrl;
          } catch {
            // Invalid URL treated as untrusted
          }
          return `[liên kết đã ẩn]${trailing}`;
        });
        if (!validateAnswerContent(cleaned, [])) return null;
        return `**${k.title}**\n${cleaned}`;
      })
      .filter(Boolean);
    if (safeKbBlocks.length > 0) {
      parts.push(safeKbBlocks.join('\n\n'));
    }
  }

  const renderTopics = clinicInfo
    ? resolveClinicInfoRenderTopics({ clinicInfo, intent, explicitClinicTopics })
    : new Set();
  const isAllTopic = renderTopics.has('ALL');
  const isUncoveredKbMiss = Boolean(kbSearchCalled && !kbSearchFound && isAllTopic);

  if (intent === 'clinic_booking_guide' || renderTopics.has('BOOKING_GUIDE')) {
    const fallbackGuide = getBookingGuideData();
    const steps =
      Array.isArray(clinicInfo?.bookingSteps) && clinicInfo.bookingSteps.length > 0
        ? clinicInfo.bookingSteps
        : fallbackGuide.steps;
    const paymentMethods =
      Array.isArray(clinicInfo?.paymentMethods) && clinicInfo.paymentMethods.length > 0
        ? clinicInfo.paymentMethods
        : fallbackGuide.paymentMethods;
    const stepLines = steps.map((stepText, idx) => `${idx + 1}. ${stepText}`);
    parts.push(
      `📋 **Quy trình đặt lịch khám:**\n${stepLines.join('\n')}\n\n💳 **Hình thức thanh toán:** ${paymentMethods.join('; ')}.`,
    );
  }

  const effectiveSpecialties =
    Array.isArray(specialtiesList) && specialtiesList.length > 0
      ? specialtiesList
      : renderTopics.has('SPECIALTIES') && Array.isArray(clinicInfo?.specialties) && clinicInfo.specialties.length > 0
        ? clinicInfo.specialties
        : null;

  if (effectiveSpecialties) {
    const specLines = effectiveSpecialties.map((s) => `- **${s.name}**: ${s.description || 'Khám chuyên khoa'}`);
    parts.push(`Các chuyên khoa đang phục vụ tại phòng khám:\n\n${specLines.join('\n')}`);
  }

  const shouldRenderClinicInfoBlock =
    Boolean(clinicInfo) &&
    !isUncoveredKbMiss &&
    ((!isAllTopic && renderTopics.size > 0) ||
      (isAllTopic && (parts.length === 0 || (requestedDateExhausted && slotOptions.length === 0))));

  if (shouldRenderClinicInfoBlock) {
    const infoLines = [];
    if ((renderTopics.has('PRICING') || isAllTopic) && clinicInfo.feeRange) {
      const pricingLines = formatClinicPricingBlock(clinicInfo, {
        requestedSpecialtyId,
        requestedSpecialtyName,
      });
      infoLines.push(...pricingLines);
    }
    if ((renderTopics.has('HOURS') || isAllTopic) && clinicInfo.clinicOpenHours) {
      infoLines.push(`- Giờ làm việc: ${clinicInfo.clinicOpenHours}`);
    }
    if (renderTopics.has('ADDRESS') || isAllTopic) {
      if (clinicInfo.clinicAddress) {
        infoLines.push(`- Địa chỉ: ${clinicInfo.clinicAddress}`);
      }
      if (clinicInfo.clinicHotline) {
        infoLines.push(`- Hotline: ${clinicInfo.clinicHotline}`);
      }
      if (clinicInfo.parkingInfo) {
        infoLines.push(`- Khu vực đỗ xe: ${clinicInfo.parkingInfo}`);
      }
    } else if (renderTopics.has('HOTLINE') && clinicInfo.clinicHotline) {
      infoLines.push(`- Hotline: ${clinicInfo.clinicHotline}`);
    }
    if ((renderTopics.has('VOUCHERS') || isAllTopic) && Array.isArray(clinicInfo.activeVouchers)) {
      if (clinicInfo.activeVouchers.length > 0) {
        const vLines = clinicInfo.activeVouchers
          .slice(0, 3)
          .map((v) => `${v.code} (${v.name || 'Ưu đãi'})`)
          .join(', ');
        infoLines.push(`- Voucher hiện có: ${vLines}`);
      } else {
        infoLines.push('- Hiện tại phòng khám chưa có mã ưu đãi/voucher công khai nào đang áp dụng.');
      }
    }
    if (renderTopics.has('DOCTORS') && Array.isArray(clinicInfo.doctors) && clinicInfo.doctors.length > 0) {
      const docLines = clinicInfo.doctors
        .slice(0, 6)
        .map((d) => `- ${d.name}${d.specialtyName ? ` (${d.specialtyName})` : ''}`);
      infoLines.push(...docLines);
    }
    if (infoLines.length > 0) {
      parts.unshift(`**${clinicInfo.clinicName}**\n${infoLines.join('\n')}`);
    }
  }

  if (parts.length > 0) {
    return parts.join('\n\n');
  }

  const hotline = configService.clinicHotline || '1900 6868';
  return `Mình chưa có thông tin chính xác về mục này. Bạn có thể chọn **Chuyển cho lễ tân** hoặc liên hệ hotline **${hotline}** để được hỗ trợ trực tiếp nhé.`;
}

module.exports = {
  INTENT_TO_CLINIC_TOPIC,
  resolveClinicInfoRenderTopics,
  extractQuantitativeTokens,
  buildEvidenceFactBank,
  validateGroundedResponse,
  buildStructuredFallbackAnswer,
};
