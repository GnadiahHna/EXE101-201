const fs = require('fs');
const path = require('path');
const { configService } = require('../../config/config.service');
const { matchesWordBoundary } = require('../../utils/chatText');

const DEFAULT_RED_FLAG_RULES_PATH = path.resolve(__dirname, '../../data/redFlagRules.json');

let cachedRulesState = {
  filePath: null,
  mtimeMs: -1,
  rawSignature: '',
  parsed: { version: 'unknown', status: 'DRAFT_PENDING_MEDICAL_REVIEW', groups: [] },
};

/**
 * Load versioned redFlagRules JSON from disk, refreshing automatically when the file changes.
 * Zero hardcoded clinical red-flag lists inside JS logic.
 */
function loadRedFlagRules(rulesPath = DEFAULT_RED_FLAG_RULES_PATH) {
  const targetPath = rulesPath ? path.resolve(String(rulesPath)) : DEFAULT_RED_FLAG_RULES_PATH;
  // eslint-disable-next-line security/detect-non-literal-fs-filename
  if (!fs.existsSync(targetPath)) {
    return { version: 'missing', status: 'DRAFT_PENDING_MEDICAL_REVIEW', groups: [] };
  }

  // eslint-disable-next-line security/detect-non-literal-fs-filename
  const stat = fs.statSync(targetPath);
  // eslint-disable-next-line security/detect-non-literal-fs-filename
  const raw = fs.readFileSync(targetPath, 'utf-8');
  if (
    cachedRulesState.filePath === targetPath &&
    cachedRulesState.mtimeMs === stat.mtimeMs &&
    cachedRulesState.rawSignature === raw
  ) {
    return cachedRulesState.parsed;
  }

  const parsed = JSON.parse(raw);
  const normalized = {
    version: String(parsed?.version || '0.0.0'),
    status: String(parsed?.status || 'DRAFT_PENDING_MEDICAL_REVIEW'),
    groups: Array.isArray(parsed?.groups) ? parsed.groups : [],
  };
  cachedRulesState = {
    filePath: targetPath,
    mtimeMs: stat.mtimeMs,
    rawSignature: raw,
    parsed: normalized,
  };
  return normalized;
}

/**
 * Evaluate whether `rawInput` matches BOTH `symptomTerms` and `severityTerms`
 * of the SAME group in `redFlagRules.json` (checked by word boundaries on unaccented text).
 */
function evaluateRedFlagRules(rawInput = '', { rulesPath } = {}) {
  const text = String(rawInput || '').trim();
  if (!text) return null;

  const rules = loadRedFlagRules(rulesPath);
  for (const group of rules.groups) {
    const symptoms = Array.isArray(group?.symptomTerms) ? group.symptomTerms.filter(Boolean) : [];
    const severities = Array.isArray(group?.severityTerms) ? group.severityTerms.filter(Boolean) : [];
    const warningText = String(group?.warningText || '').trim();
    if (!symptoms.length || !severities.length || !warningText) continue;

    if (matchesWordBoundary(text, symptoms) && matchesWordBoundary(text, severities)) {
      return {
        groupId: group.id || 'unknown',
        label: group.label || '',
        warningText,
        reviewedBy: group.reviewedBy || '',
        reviewedAt: group.reviewedAt || '',
        rulesVersion: rules.version,
        rulesStatus: rules.status,
      };
    }
  }

  return null;
}

const SLOT_SECTION_MARKER_REGEX =
  /\n+(?:Mình tìm thấy|Lịch khám còn trống|Hôm nay \([^)]+\)|Ngày mai \([^)]+\)|Thứ \S+ \([^)]+\)|Chủ nhật \([^)]+\)|Ngày [^\n]+ hiện|Bạn có thể tham khảo|1\.\s*\*\*)/;

function insertNoticeBeforeSlots(bodyText, noticeText) {
  const cleanBody = String(bodyText || '').trim();
  const cleanNotice = String(noticeText || '').trim();
  if (!cleanNotice) return cleanBody;
  if (!cleanBody) return cleanNotice;
  if (cleanBody.includes(cleanNotice)) return cleanBody;

  const markerMatch = SLOT_SECTION_MARKER_REGEX.exec(cleanBody);
  if (markerMatch && markerMatch.index > 0) {
    const beforeSlots = cleanBody.slice(0, markerMatch.index).trimEnd();
    const fromSlots = cleanBody.slice(markerMatch.index).trimStart();
    return `${beforeSlots}\n\n${cleanNotice}\n\n${fromSlots}`;
  }

  return `${cleanNotice}\n\n${cleanBody}`;
}

/**
 * Server-enforced medical safety warnings for symptom triage responses ONLY:
 * - C1: Always insert configured `EMERGENCY_GENERAL_NOTICE` before slot listings.
 * - C2: When same rule group in `redFlagRules.json` matches symptomTerms + severityTerms,
 *       place group's `warningText` at the VERY TOP (before everything, before slots).
 * - C5(f): Never modifies non-triage or off-topic responses.
 */
function applySymptomSafetyWarnings(
  answerText,
  { rawInput = '', isSymptomTriage = false, rulesPath } = {},
) {
  const cleanBody = String(answerText || '').trim();
  if (!isSymptomTriage || !cleanBody) {
    return {
      answer: cleanBody,
      hasGeneralNotice: false,
      hasSpecificRedFlag: false,
      matchedGroupId: null,
    };
  }

  const generalNotice = String(configService.emergencyGeneralNotice || '').trim();
  const redFlagMatch = evaluateRedFlagRules(rawInput, { rulesPath });

  let result = insertNoticeBeforeSlots(cleanBody, generalNotice);

  if (redFlagMatch?.warningText && !result.includes(redFlagMatch.warningText)) {
    result = `${redFlagMatch.warningText}\n\n${result}`;
  }

  return {
    answer: result,
    hasGeneralNotice: Boolean(generalNotice),
    hasSpecificRedFlag: Boolean(redFlagMatch),
    matchedGroupId: redFlagMatch?.groupId || null,
  };
}

module.exports = {
  DEFAULT_RED_FLAG_RULES_PATH,
  loadRedFlagRules,
  evaluateRedFlagRules,
  applySymptomSafetyWarnings,
};
