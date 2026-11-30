const { validateAnswerContent } = require('../chatbot.service');
const { removeVietnameseTones } = require('../../utils/chatText');

/**
 * Extract numeric tokens representing times (HH:mm, Xh, X giờ) and prices/fees/counts
 * from text for deterministic grounding verification against tool & KB outputs.
 */
function extractQuantitativeTokens(text = '') {
  const norm = removeVietnameseTones(String(text || ''));
  const times = new Set();
  const prices = new Set();

  // 1. Time tokens: 08:30, 14h20, 15h, 8 gio
  const colonTimes = norm.match(/\b([01]?\d|2[0-3]):([0-5]\d)\b/g) || [];
  for (const t of colonTimes) {
    const [h, m] = t.split(':');
    times.add(`${String(Number(h)).padStart(2, '0')}:${m}`);
  }

  const words = norm.split(/\s+/);
  for (let i = 0; i < words.length; i += 1) {
    const w = words[i].replace(/^[.,!?;:()]+|[.,!?;:()]+$/g, '');
    // Pattern like "15h30" or "8h"
    const hIdx = w.indexOf('h');
    if (hIdx > 0 && hIdx <= 2) {
      const hhPart = w.slice(0, hIdx);
      const mmPart = w.slice(hIdx + 1);
      const hhValid = /^\d{1,2}$/.test(hhPart);
      const mmValid = mmPart === '' || /^\d{2}$/.test(mmPart);
      if (hhValid && mmValid) {
        const hh = Number(hhPart);
        const mm = mmPart ? Number(mmPart) : 0;
        if (hh >= 0 && hh <= 23 && mm >= 0 && mm <= 59) {
          times.add(`${String(hh).padStart(2, '0')}:${String(mm).padStart(2, '0')}`);
        }
      }
    }
    // Pattern like "15 gio" (when not "24 gio" duration — duration hours are handled separately or in evidence)
    if (i > 0 && (w === 'gio' || w === 'h')) {
      const prev = Number(words[i - 1].replace(/[^\d]/g, ''));
      if (Number.isInteger(prev) && prev >= 0 && prev <= 23) {
        // Check if preceding word was "truoc"/"trong vong" -> skip duration if needed, still validate below
        times.add(`${String(prev).padStart(2, '0')}:00`);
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

  return { times, prices };
}

/**
 * Normalize evidence texts into a searchable canonical set of times and prices.
 */
function buildEvidenceFactBank(evidenceList = []) {
  const combined = evidenceList
    .map((item) => (typeof item === 'string' ? item : JSON.stringify(item)))
    .join('\n');

  const extracted = extractQuantitativeTokens(combined);
  // Also index plain numbers >= 1000 inside structured JSON (e.g. "consultationFee": 200000, "finalAmount": 250000)
  const normCombined = removeVietnameseTones(combined).replace(/(\d)[.,](\d{3})\b/g, '$1$2');
  const bigNums = normCombined.match(/\b\d{4,9}\b/g) || [];
  for (const n of bigNums) {
    extracted.prices.add(String(Number(n)));
  }
  return {
    times: extracted.times,
    prices: extracted.prices,
    rawNorm: normCombined,
  };
}

/**
 * Validate LLM response against medical safety rules AND quantitative grounding.
 *
 * @param {string} answerText
 * @param {object} options
 * @param {Array} [options.activeSpecialties=[]]
 * @param {Array<string|object>} [options.evidence=[]]
 * @param {boolean} [options.isEmergency=false]
 * @returns {{ valid: boolean, reason: string|null, missingFacts: string[] }}
 */
function validateGroundedResponse(answerText, { activeSpecialties = [], evidence = [], isEmergency = false } = {}) {
  if (!answerText || typeof answerText !== 'string' || !answerText.trim()) {
    return { valid: false, reason: 'EMPTY_ANSWER', missingFacts: [] };
  }

  // Allow up to 1400 chars for multi-slot receptionist answers while still checking medical rules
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

  // Check every price mentioned in answer exists in evidence bank
  for (const price of answerFacts.prices) {
    if (!evidenceBank.prices.has(price)) {
      missingFacts.push(`price:${price}`);
    }
  }

  // Check every HH:mm / Xh time mentioned in answer exists in evidence bank (skip emergency 115, 24h policy if in config)
  for (const t of answerFacts.times) {
    if (isEmergency && t === '15:00') continue;
    // Allow "24:00" if answer is mentioning "24 gio" and "24" is in evidence
    const hourNum = String(Number(t.slice(0, 2)));
    const matchesHourDuration = t.endsWith(':00') && evidenceBank.rawNorm.includes(`${hourNum} gio`);
    if (!evidenceBank.times.has(t) && !matchesHourDuration) {
      // Also allow 12h equivalent (e.g., 14:00 -> 2h chieu or 02:00 if 14:00 in evidence, and vice versa)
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

/**
 * Deterministic server-generated fallback response built strictly from structured tool results
 * when LLM hallucinates numbers or violates safety rules.
 */
function buildStructuredFallbackAnswer({
  kbResults = [],
  slotOptions = [],
  appointments = [],
  clinicInfo = null,
  pendingAction = null,
  handoffTicket = null,
}) {
  if (pendingAction?.preview?.summaryText) {
    return pendingAction.preview.summaryText;
  }

  if (handoffTicket) {
    return `Mình đã ghi nhận yêu cầu và chuyển tới bộ phận Lễ tân (Mã phiếu: **${handoffTicket.code}**). Lễ tân sẽ kiểm tra và phản hồi sớm nhất cho bạn.`;
  }

  if (slotOptions.length > 0) {
    const lines = slotOptions.slice(0, 5).map((s, idx) => {
      const feeText = s.consultationFee > 0 ? ` — ${Number(s.consultationFee).toLocaleString('vi-VN')} VNĐ` : '';
      return `${idx + 1}. **${s.date}** (${s.startTime} - ${s.endTime}) — ${s.doctorName}${s.specialtyName ? ` (${s.specialtyName})` : ''}${feeText}`;
    });
    return `Mình tìm thấy các khung giờ trống phù hợp dưới đây:\n\n${lines.join('\n')}\n\nBạn có thể bấm chọn khung giờ muốn đặt hoặc đổi nhé.`;
  }

  if (appointments.length > 0) {
    const lines = appointments.slice(0, 5).map((a) =>
      `${a.index}. Mã **#${a.appointmentNo}** — ${a.appointmentDate} lúc ${a.appointmentTime} — ${a.doctorName} (${a.specialtyName}) [${a.status}]`,
    );
    return `Đây là danh sách lịch hẹn sắp tới của bạn:\n\n${lines.join('\n')}\n\nBạn muốn thao tác đổi hoặc hủy lịch số mấy ạ?`;
  }

  if (kbResults.length > 0) {
    return kbResults
      .slice(0, 2)
      .map((k) => `**${k.title}**\n${k.answer}`)
      .join('\n\n');
  }

  if (clinicInfo) {
    return `**${clinicInfo.clinicName}**\n- Địa chỉ: ${clinicInfo.clinicAddress}\n- Giờ làm việc: ${clinicInfo.clinicOpenHours}\n- Hotline: ${clinicInfo.clinicHotline}`;
  }

  return 'Mình chưa có thông tin chính xác cho câu hỏi này từ dữ liệu hiện tại của phòng khám. Bạn có muốn mình chuyển yêu cầu này tới lễ tân để hỗ trợ chính xác hơn không?';
}

module.exports = {
  extractQuantitativeTokens,
  buildEvidenceFactBank,
  validateGroundedResponse,
  buildStructuredFallbackAnswer,
};
