const { ScopeMiss, ScopeExampleCustom, getNextSequence } = require('../../models');
const { configService } = require('../../config/config.service');
const { AUDIT_ACTIONS } = require('../../constants/enums');
const ApiError = require('../../utils/ApiError');
const { redactPII } = require('../../utils/chatText');
const auditService = require('../audit.service');
const baseScopeExamples = require('../../data/scopeExamples.json');
const { normalizeScopeText } = require('../chatbotScope.service');

const VALID_SCOPES = new Set(['IN_SCOPE', 'UNCLEAR', 'OFF_TOPIC']);
const VALID_REVIEW_STATUSES = new Set(['NEW', 'LABELED', 'IGNORED']);
const MAX_EXAMPLE_LENGTH = 200;

function sanitizeExampleText(raw = '') {
  const redacted = redactPII(String(raw || '').trim());
  // Prevent control characters / tag delimiters inside prompt examples
  return redacted.replace(/[\r\n\t]+/g, ' ').replace(/[<>]/g, '').replace(/\s+/g, ' ').trim();
}

async function listScopeMisses(query = {}) {
  const filter = {};
  if (query.reviewedStatus && VALID_REVIEW_STATUSES.has(String(query.reviewedStatus).toUpperCase())) {
    filter.reviewedStatus = String(query.reviewedStatus).toUpperCase();
  }
  if (query.scope && ['OFF_TOPIC', 'UNCLEAR'].includes(String(query.scope).toUpperCase())) {
    filter.scope = String(query.scope).toUpperCase();
  }
  if (query.layer) {
    filter.layer = String(query.layer).trim();
  }
  if (query.search && String(query.search).trim()) {
    const escaped = String(query.search).trim().replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    filter.redactedText = { $regex: escaped, $options: 'i' };
  }

  const [misses, customExamples] = await Promise.all([
    ScopeMiss.find(filter)
      .sort({ count: -1, lastSeenAt: -1 })
      .limit(100)
      .lean(),
    ScopeExampleCustom.find({ isActive: true }).sort({ createdAt: -1 }).lean(),
  ]);

  return {
    misses,
    customExamples,
    customCount: customExamples.length,
    maxCustomExamples: configService.maxCustomScopeExamples || 100,
    maxExampleLength: MAX_EXAMPLE_LENGTH,
  };
}

async function updateScopeMissReview(actor, id, { reviewedStatus, suggestedLabel } = {}, req = null) {
  const doc = await ScopeMiss.findById(id);
  if (!doc) {
    throw new ApiError(404, 'Không tìm thấy bản ghi scope_misses');
  }

  const nextStatus = reviewedStatus ? String(reviewedStatus).toUpperCase() : doc.reviewedStatus;
  if (!VALID_REVIEW_STATUSES.has(nextStatus)) {
    throw new ApiError(400, 'reviewedStatus không hợp lệ (chấp nhận NEW, LABELED, IGNORED)');
  }

  const nextLabel = suggestedLabel && suggestedLabel.scope
    ? {
        scope: VALID_SCOPES.has(String(suggestedLabel.scope).toUpperCase())
          ? String(suggestedLabel.scope).toUpperCase()
          : null,
        intent: suggestedLabel.intent ? String(suggestedLabel.intent).trim().slice(0, 60) : null,
      }
    : doc.suggestedLabel;

  doc.reviewedStatus = nextStatus;
  if (nextLabel && nextLabel.scope) {
    doc.suggestedLabel = nextLabel;
  }
  await doc.save();

  await auditService.recordAudit({
    actor,
    action: AUDIT_ACTIONS.SCOPE_MISS_LABEL,
    targetType: 'scope_miss',
    targetId: String(doc._id),
    changes: { reviewedStatus: doc.reviewedStatus, suggestedLabel: doc.suggestedLabel },
    req,
  });

  return doc.toObject();
}

async function promoteScopeMissToExample(actor, missId = null, payload = {}, req = null) {
  const scope = String(payload.scope || '').trim().toUpperCase();
  if (!VALID_SCOPES.has(scope)) {
    throw new ApiError(400, 'Nhãn scope phải là IN_SCOPE, UNCLEAR hoặc OFF_TOPIC');
  }

  let missDoc = null;
  if (missId) {
    missDoc = await ScopeMiss.findById(missId);
    if (!missDoc) {
      throw new ApiError(404, 'Không tìm thấy bản ghi scope_misses');
    }
  }

  const rawText = payload.text !== undefined ? String(payload.text) : (missDoc ? missDoc.redactedText : '');
  const cleanText = sanitizeExampleText(rawText);
  if (!cleanText) {
    throw new ApiError(400, 'Nội dung ví dụ không được để trống');
  }
  if (cleanText.length > MAX_EXAMPLE_LENGTH) {
    throw new ApiError(400, `Mỗi ví dụ tùy chỉnh tối đa ${MAX_EXAMPLE_LENGTH} ký tự (hiện tại: ${cleanText.length})`);
  }

  const maxAllowed = configService.maxCustomScopeExamples || 100;
  const activeCount = await ScopeExampleCustom.countDocuments({ isActive: true });
  if (activeCount >= maxAllowed) {
    throw new ApiError(409, `Đã đạt giới hạn tối đa ${maxAllowed} ví dụ tùy chỉnh trong scope_examples_custom`);
  }

  const normalized = normalizeScopeText(cleanText).expandedClean || cleanText.toLowerCase();
  const duplicate = await ScopeExampleCustom.findOne({ normalizedText: normalized, isActive: true }).lean();
  if (duplicate) {
    throw new ApiError(409, 'Ví dụ tương đương đã tồn tại trong scope_examples_custom');
  }

  const nextId = await getNextSequence('scope_example_custom');
  const intent = payload.intent ? String(payload.intent).trim().slice(0, 60) : null;

  const created = await ScopeExampleCustom.create({
    id: nextId,
    text: cleanText,
    normalizedText: normalized,
    scope,
    intent,
    sourceMissId: missDoc ? missDoc._id : null,
    createdBy: Number(actor?.userId || actor?.id),
    isActive: true,
  });

  if (missDoc) {
    missDoc.reviewedStatus = 'LABELED';
    missDoc.suggestedLabel = { scope, intent };
    await missDoc.save();
  }

  await auditService.recordAudit({
    actor,
    action: AUDIT_ACTIONS.SCOPE_EXAMPLE_CREATE,
    targetType: 'scope_example_custom',
    targetId: created.id,
    changes: {
      scope: created.scope,
      intent: created.intent,
      length: created.text.length,
      sourceMissId: missDoc ? String(missDoc._id) : null,
    },
    req,
  });

  return created.toObject();
}

async function deleteCustomScopeExample(actor, id, req = null) {
  const numId = Number(id);
  const doc = await ScopeExampleCustom.findOne({ id: numId });
  if (!doc) {
    throw new ApiError(404, 'Không tìm thấy ví dụ tùy chỉnh');
  }

  await ScopeExampleCustom.deleteOne({ id: numId });

  await auditService.recordAudit({
    actor,
    action: AUDIT_ACTIONS.SCOPE_EXAMPLE_DELETE,
    targetType: 'scope_example_custom',
    targetId: numId,
    changes: { scope: doc.scope, text: doc.text },
    req,
  });

  return { deletedId: numId };
}

async function exportScopeExamplesJson() {
  const custom = await ScopeExampleCustom.find({ isActive: true })
    .sort({ createdAt: -1 })
    .select('id text scope intent createdAt')
    .lean();

  const merged = [
    ...custom.map((c) => ({
      id: `custom-${c.id}`,
      text: redactPII(c.text).slice(0, MAX_EXAMPLE_LENGTH),
      scope: c.scope,
      intent: c.intent || null,
      source: 'custom',
    })),
    ...baseScopeExamples.map((b) => ({
      id: b.id,
      text: b.text,
      scope: b.scope,
      intent: b.intent || null,
      source: 'base',
    })),
  ];

  return {
    exportedAt: new Date().toISOString(),
    customCount: custom.length,
    baseCount: baseScopeExamples.length,
    totalCount: merged.length,
    examples: merged,
  };
}

module.exports = {
  MAX_EXAMPLE_LENGTH,
  sanitizeExampleText,
  listScopeMisses,
  updateScopeMissReview,
  promoteScopeMissToExample,
  deleteCustomScopeExample,
  exportScopeExamplesJson,
};
