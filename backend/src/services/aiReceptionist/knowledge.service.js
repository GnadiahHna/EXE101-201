const crypto = require('crypto');
const { KnowledgeEntry, UnansweredQuestion, Specialty } = require('../../models');
const { configService } = require('../../config/config.service');
const { AUDIT_ACTIONS } = require('../../constants/enums');
const { removeVietnameseTones, redactPII } = require('../../utils/chatText');
const { recordAudit } = require('../audit.service');
const { clock } = require('../clock.service');
const ApiError = require('../../utils/ApiError');

// Lightweight domain synonym expansion (accent-stripped)
const SYNONYM_GROUPS = [
  ['do xe', 'dau xe', 'gui xe', 'bai xe', 'xe may', 'o to'],
  ['nhin an', 'an sang', 'nhin doi', 'bung doi', 'xet nghiem mau', 'noi soi'],
  ['giay to', 'cccd', 'cmnd', 'bhyt', 'bao hiem y te', 'ho so'],
  ['huy lich', 'bo lich', 'khong di kham', 'huy hen'],
  ['doi lich', 'doi gio', 'doi ngay', 'chuyen lich'],
  ['thanh toan', 'vnpay', 'chuyen khoan', 'tien mat', 'quet ma', 'qr'],
  ['thoi gian cho', 'cho lau', 'doi lau', 'bao lau', 'xep hang'],
  ['gia kham', 'chi phi', 'phi kham', 'bao nhieu tien'],
  ['tieu hoa', 'da day', 'dau bung', 'trao nguoc', 'noi soi da day'],
  ['rang', 'nha khoa', 'nho rang', 'cao voi', 'tay trang', 'implant'],
  ['mat', 'thi luc', 'can thi', 'mo mat', 'do kinh'],
  ['xuong khop', 'dau lung', 'cot song', 'khop goi', 'vat ly tri lieu'],
  ['tim mach', 'huyet ap', 'dien tim', 'nhip tim', 'sieu am tim'],
  ['online', 'truc tuyen', 'tu xa', 'video call'],
  ['dat lich', 'hen kham', 'dang ky kham'],
];

const STOP_WORDS = new Set([
  'toi', 'minh', 'em', 'anh', 'chi', 'ban', 'cho', 'hoi', 'co', 'khong', 'duoc', 'la', 'gi',
  'nao', 'o', 'dau', 'khi', 'neu', 'thi', 'va', 'hay', 'hoac', 'nhu', 'the', 'can', 'phai',
  'bao', 'nhieu', 'luc', 'may', 'gio', 'tai', 'cua', 'phong', 'kham', 'benh', 'vien', 'bac', 'si',
  'voi', 've', 'mot', 'nhung', 'cac', 'nay', 'kia', 'do', 'day', 'nhe', 'a', 'ah', 'oi',
  'quoc', 'te', 'ap', 'dung', 'hien', 'tai', 'nhan', 'xin', 'giup', 'vay', 'nha', 'theo', 'truoc',
]);

function normalizeQuestionForHash(text = '') {
  return removeVietnameseTones(String(text || ''))
    .replace(/[^\w\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function getTemplateVariables() {
  return {
    CLINIC_NAME: configService.clinicName,
    ADDRESS: configService.clinicAddress,
    CLINIC_ADDRESS: configService.clinicAddress,
    HOTLINE: configService.clinicHotline,
    CLINIC_HOTLINE: configService.clinicHotline,
    OPEN_HOURS: configService.clinicOpenHours,
    CLINIC_OPEN_HOURS: configService.clinicOpenHours,
    CANCEL_MIN_HOURS: String(configService.cancelMinHours || 24),
    CANCEL_LOCK_THRESHOLD: String(configService.cancelLockThreshold || 3),
    BOOKING_LOCK_DURATION_HOURS: String(configService.bookingLockDurationHours || 24),
    MAX_PATIENT_RESCHEDULES: String(configService.maxPatientReschedules || 2),
    MAX_PATIENTS_PER_APPOINTMENT: String(configService.maxPatientsPerAppointment || 4),
    CHECKIN_EARLY_MINUTES: String(configService.checkinEarlyMinutes || 60),
    PAYMENT_PENDING_TTL_MINUTES: String(configService.paymentPendingTtlMinutes || 15),
  };
}

/**
 * Safely interpolate allowed {{VAR}} placeholders from server config/DB.
 */
function renderTemplate(text = '', extraVars = {}) {
  const vars = {
    ...getTemplateVariables(),
    ...extraVars,
  };
  return String(text || '').replace(/\{\{([A-Z0-9_]+)\}\}/g, (full, key) => {
    if (Object.prototype.hasOwnProperty.call(vars, key) && vars[key] !== undefined && vars[key] !== null) {
      return String(vars[key]);
    }
    return full;
  });
}

function expandTokensWithSynonyms(normQuery) {
  const rawTokens = normQuery
    .split(' ')
    .map((t) => t.trim())
    .filter((t) => t.length >= 2 && !STOP_WORDS.has(t));

  const expandedPhrases = new Set();
  for (const group of SYNONYM_GROUPS) {
    if (group.some((phrase) => normQuery.includes(phrase))) {
      for (const phrase of group) {
        expandedPhrases.add(phrase);
      }
    }
  }

  return {
    tokens: [...new Set(rawTokens)],
    phrases: [...expandedPhrases],
  };
}

function paddedNorm(text = '') {
  const n = normalizeQuestionForHash(text);
  return n ? ` ${n} ` : ' ';
}

function scoreEntry(entry, normQuery, tokens, phrases, preferredSpecialtyId = null) {
  const titleNorm = normalizeQuestionForHash(entry.title || '');
  const titlePad = paddedNorm(entry.title || '');
  const tagsNorm = (entry.tags || []).map((t) => normalizeQuestionForHash(t)).filter(Boolean);
  const tagsPad = tagsNorm.map((t) => ` ${t} `);
  const searchRaw = entry.searchText || `${entry.title} ${entry.answer}`;
  const searchPad = paddedNorm(searchRaw);

  let score = 0;
  let meaningfulMatches = 0;

  // Direct phrase containment in query or title
  if (normQuery.length >= 4 && (titleNorm.includes(normQuery) || searchPad.includes(` ${normQuery} `))) {
    score += 4.0;
    meaningfulMatches += 2;
  }

  for (const tag of tagsNorm) {
    if (tag && normQuery.includes(tag)) {
      score += 3.0;
      meaningfulMatches += 1;
    }
  }

  for (const phrase of phrases) {
    const phraseNeedle = ` ${phrase} `;
    if (titlePad.includes(phraseNeedle) || tagsPad.some((tp) => tp.includes(phraseNeedle))) {
      score += 2.2;
      meaningfulMatches += 1;
    } else if (searchPad.includes(phraseNeedle)) {
      score += 1.2;
      meaningfulMatches += 1;
    }
  }

  for (const tok of tokens) {
    const tokNeedle = ` ${tok} `;
    if (titlePad.includes(tokNeedle)) {
      score += 1.0;
      meaningfulMatches += 1;
    } else if (tagsPad.some((tp) => tp.includes(tokNeedle))) {
      score += 0.9;
      meaningfulMatches += 1;
    } else if (searchPad.includes(tokNeedle)) {
      score += 0.4;
      meaningfulMatches += 1;
    }
  }

  if (preferredSpecialtyId && entry.specialtyId && Number(entry.specialtyId) === Number(preferredSpecialtyId)) {
    score += 0.8;
  }

  // Require stronger evidence when query has >= 4 meaningful tokens and no synonym phrase hit
  const minMatchesRequired = tokens.length >= 4 && phrases.length === 0 ? 2 : 1;
  const minThreshold =
    tokens.length >= 4 && phrases.length === 0
      ? 2.8
      : tokens.length <= 1 && phrases.length === 0
      ? 1.2
      : 1.5;
  if (meaningfulMatches < minMatchesRequired || score < minThreshold) {
    return 0;
  }

  return Math.round(score * 100) / 100;
}

/**
 * Retrieve top-K active Knowledge Base entries matching user query (accent-insensitive).
 */
async function searchKnowledge({ query, specialtyId = null, limit = 3 } = {}) {
  const normQuery = normalizeQuestionForHash(query);
  if (!normQuery || normQuery.length < 2) {
    return [];
  }

  const { tokens, phrases } = expandTokensWithSynonyms(normQuery);
  if (tokens.length === 0 && phrases.length === 0) {
    return [];
  }

  const entries = await KnowledgeEntry.find({ isActive: true, requiresApproval: { $ne: true } }).lean();
  if (!entries.length) {
    return [];
  }

  const scored = [];
  for (const entry of entries) {
    const score = scoreEntry(entry, normQuery, tokens, phrases, specialtyId);
    if (score > 0) {
      scored.push({
        id: entry.id,
        title: entry.title,
        answer: renderTemplate(entry.answer),
        tags: entry.tags || [],
        specialtyId: entry.specialtyId || null,
        score,
      });
    }
  }

  scored.sort((a, b) => b.score - a.score || a.id - b.id);
  return scored.slice(0, Math.min(Number(limit) || 3, 5));
}

/**
 * Record anonymized unanswered question without userId for Admin KB improvement.
 */
async function recordUnansweredQuestion(rawQuestion) {
  const redacted = redactPII(String(rawQuestion || '')).trim().slice(0, 300);
  if (!redacted) return null;

  const normalizedQuestion = normalizeQuestionForHash(redacted);
  if (!normalizedQuestion) return null;

  const questionHash = crypto.createHash('sha256').update(normalizedQuestion).digest('hex');
  const now = clock.now();

  try {
    return await UnansweredQuestion.findOneAndUpdate(
      { questionHash },
      {
        $inc: { count: 1 },
        $set: { lastAskedAt: now },
        $setOnInsert: {
          normalizedQuestion,
          sampleQuestion: redacted,
          status: 'OPEN',
        },
      },
      { upsert: true, returnDocument: 'after' },
    );
  } catch (err) {
    // Retry update if upsert raced on unique questionHash
    if (err?.code === 11000) {
      return UnansweredQuestion.findOneAndUpdate(
        { questionHash },
        { $inc: { count: 1 }, $set: { lastAskedAt: now } },
        { returnDocument: 'after' },
      );
    }
    return null;
  }
}

const VALID_UNANSWERED_STATUSES = new Set(['OPEN', 'RESOLVED', 'IGNORED']);

async function listKnowledgeEntries({ search = '', specialtyId = null, isActive = null } = {}) {
  const filter = {};
  if (specialtyId !== null && specialtyId !== undefined && specialtyId !== '') {
    const parsedSpecialtyId = Number(specialtyId);
    if (Number.isFinite(parsedSpecialtyId)) {
      filter.specialtyId = parsedSpecialtyId;
    }
  }
  if (isActive !== null && isActive !== undefined && isActive !== '') {
    filter.isActive = isActive === true || isActive === 'true';
  }

  let items = await KnowledgeEntry.find(filter).sort({ updatedAt: -1, id: -1 }).lean();

  if (typeof search === 'string' && search.trim()) {
    const normSearch = normalizeQuestionForHash(search);
    items = items.filter((item) => {
      const hay = item.searchText || normalizeQuestionForHash(`${item.title} ${item.answer}`);
      return hay.includes(normSearch);
    });
  }

  const specialties = await Specialty.find({}).select('id name').lean();
  const specMap = new Map(specialties.map((s) => [s.id, s.name]));

  return items.map((item) => ({
    ...item,
    renderedAnswer: renderTemplate(item.answer),
    specialtyName: item.specialtyId ? specMap.get(item.specialtyId) || 'Chuyên khoa' : 'Chung (Tất cả)',
  }));
}

async function createKnowledgeEntry(actor, payload = {}, req = null) {
  const title = String(payload.title || '').trim();
  const answer = String(payload.answer || '').trim();
  if (!title || !answer) {
    throw new ApiError(400, 'Tiêu đề và nội dung câu trả lời không được để trống');
  }

  const tags = Array.isArray(payload.tags)
    ? payload.tags.map((t) => String(t).trim()).filter(Boolean)
    : String(payload.tags || '')
        .split(',')
        .map((t) => t.trim())
        .filter(Boolean);

  const specialtyId = payload.specialtyId ? Number(payload.specialtyId) : null;
  const entry = await KnowledgeEntry.create({
    title,
    answer,
    tags,
    specialtyId,
    isActive: payload.isActive !== undefined ? Boolean(payload.isActive) : true,
    requiresApproval: Boolean(payload.requiresApproval),
    version: 1,
    updatedBy: Number(actor?.id || actor?.userId) || null,
  });

  if (payload.unansweredId) {
    await UnansweredQuestion.updateOne(
      { id: Number(payload.unansweredId) },
      { $set: { status: 'RESOLVED', linkedKnowledgeId: entry.id } },
    ).catch(() => {});
  }

  await recordAudit({
    actor,
    action: AUDIT_ACTIONS.KB_CREATE,
    targetType: 'KnowledgeEntry',
    targetId: entry.id,
    summary: `Created KB #${entry.id}: ${title.slice(0, 80)}`,
    req,
  }).catch(() => {});

  return entry;
}

async function updateKnowledgeEntry(actor, idParam, payload = {}, req = null) {
  const id = Number(idParam);
  const existing = await KnowledgeEntry.findOne({ id });
  if (!existing) {
    throw new ApiError(404, 'Không tìm thấy mục kiến thức');
  }

  if (payload.title !== undefined) {
    const t = String(payload.title).trim();
    if (!t) throw new ApiError(400, 'Tiêu đề không được để trống');
    existing.title = t;
  }
  if (payload.answer !== undefined) {
    const a = String(payload.answer).trim();
    if (!a) throw new ApiError(400, 'Nội dung câu trả lời không được để trống');
    existing.answer = a;
  }
  if (payload.tags !== undefined) {
    existing.tags = Array.isArray(payload.tags)
      ? payload.tags.map((t) => String(t).trim()).filter(Boolean)
      : String(payload.tags || '')
          .split(',')
          .map((t) => t.trim())
          .filter(Boolean);
  }
  if (payload.specialtyId !== undefined) {
    existing.specialtyId = payload.specialtyId ? Number(payload.specialtyId) : null;
  }
  if (payload.isActive !== undefined) {
    existing.isActive = Boolean(payload.isActive);
  }
  if (payload.requiresApproval !== undefined) {
    existing.requiresApproval = Boolean(payload.requiresApproval);
  }

  existing.version = (existing.version || 1) + 1;
  existing.updatedBy = Number(actor?.id || actor?.userId) || null;
  await existing.save();

  await recordAudit({
    actor,
    action: AUDIT_ACTIONS.KB_UPDATE,
    targetType: 'KnowledgeEntry',
    targetId: existing.id,
    summary: `Updated KB #${existing.id} (v${existing.version})`,
    req,
  }).catch(() => {});

  return existing;
}

async function deleteKnowledgeEntry(actor, idParam, req = null) {
  const id = Number(idParam);
  const deleted = await KnowledgeEntry.findOneAndDelete({ id });
  if (!deleted) {
    throw new ApiError(404, 'Không tìm thấy mục kiến thức');
  }

  await recordAudit({
    actor,
    action: AUDIT_ACTIONS.KB_DELETE,
    targetType: 'KnowledgeEntry',
    targetId: id,
    summary: `Deleted KB #${id}`,
    req,
  }).catch(() => {});

  return { deleted: true, id };
}

async function listUnansweredQuestions({ status = 'OPEN', limit = 50 } = {}) {
  const filter = {};
  const statusStr = typeof status === 'string' ? status.trim().toUpperCase() : 'OPEN';
  if (statusStr !== 'ALL') {
    filter.status = VALID_UNANSWERED_STATUSES.has(statusStr) ? statusStr : 'OPEN';
  }
  return UnansweredQuestion.find(filter)
    .sort({ count: -1, lastAskedAt: -1 })
    .limit(Math.min(Number(limit) || 50, 100))
    .lean();
}

async function updateUnansweredStatus(idParam, status) {
  const allowed = ['OPEN', 'RESOLVED', 'IGNORED'];
  if (!allowed.includes(status)) {
    throw new ApiError(400, 'Trạng thái câu hỏi không hợp lệ');
  }
  const updated = await UnansweredQuestion.findOneAndUpdate(
    { id: Number(idParam) },
    { $set: { status } },
    { returnDocument: 'after' },
  );
  if (!updated) {
    throw new ApiError(404, 'Không tìm thấy câu hỏi');
  }
  return updated;
}

module.exports = {
  renderTemplate,
  searchKnowledge,
  recordUnansweredQuestion,
  listKnowledgeEntries,
  createKnowledgeEntry,
  updateKnowledgeEntry,
  deleteKnowledgeEntry,
  listUnansweredQuestions,
  updateUnansweredStatus,
  normalizeQuestionForHash,
};
