const crypto = require('crypto');
const mongoose = require('mongoose');
const { configService } = require('../../config/config.service');
const { SemanticEmbedding, KnowledgeEntry } = require('../../models');
const baseScopeExamples = require('../../data/scopeExamples.json');
const { redactPII } = require('../../utils/chatText');
const logger = require('../../utils/logger');
const {
  discoverEmbeddingModel,
  embedTextContent,
} = require('../gemini.client');
const {
  normalizeScopeText,
  hashScopeText,
  selectPromptExamples,
  loadActiveCustomScopeExamples,
} = require('../chatbotScope.service');

// In-memory LRU-bounded query vector cache: `${modelVersion}:${textHash}` -> number[]
const queryVectorCache = new Map();
const MAX_MEMORY_CACHE_SIZE = 500;

function resetSemanticRouterMemoryCache() {
  queryVectorCache.clear();
}

function setMemoryCachedVector(cacheKey, vector) {
  if (!cacheKey || !Array.isArray(vector) || vector.length === 0) return;
  if (queryVectorCache.size >= MAX_MEMORY_CACHE_SIZE) {
    const oldestKey = queryVectorCache.keys().next().value;
    if (oldestKey) queryVectorCache.delete(oldestKey);
  }
  queryVectorCache.set(cacheKey, vector);
}

function cosineSimilarity(vecA = [], vecB = []) {
  if (!Array.isArray(vecA) || !Array.isArray(vecB) || vecA.length === 0 || vecA.length !== vecB.length) {
    return 0;
  }
  let dot = 0;
  let normA = 0;
  let normB = 0;
  for (let i = 0; i < vecA.length; i += 1) {
    const a = Number(vecA[i]) || 0;
    const b = Number(vecB[i]) || 0;
    dot += a * b;
    normA += a * a;
    normB += b * b;
  }
  if (normA === 0 || normB === 0) return 0;
  return dot / (Math.sqrt(normA) * Math.sqrt(normB));
}

function buildContentHash(text = '') {
  return crypto.createHash('sha256').update(String(text || '').trim()).digest('hex');
}

/**
 * Compute/retrieve embedding for any arbitrary user or corpus string.
 * Checks memory cache -> Mongo `query_cache` (by normalized textHash + modelVersion) -> live Gemini `embedContent`.
 */
async function computeQueryEmbedding(rawText = '', { allowLiveEmbed = true } = {}) {
  const redacted = redactPII(String(rawText || '')).trim().slice(0, 500);
  if (!redacted) {
    return { ok: false, vector: null, model: null, source: 'empty_input' };
  }

  const norm = normalizeScopeText(redacted);
  const normKey = norm.expandedClean || norm.rawNormalized || redacted.toLowerCase();
  const textHash = hashScopeText(normKey);

  const modelInfo = await discoverEmbeddingModel();
  if (!modelInfo.ok || !modelInfo.model) {
    return { ok: false, vector: null, model: null, source: modelInfo.source || 'fallback_no_model' };
  }
  const modelVersion = modelInfo.model;
  const memKey = `${modelVersion}:${textHash}`;

  const memVec = queryVectorCache.get(memKey);
  if (memVec) {
    return { ok: true, vector: memVec, model: modelVersion, textHash, source: 'cache_memory' };
  }

  if (mongoose.connection.readyState === 1) {
    const dbDoc = await SemanticEmbedding.findOne({
      sourceType: 'query_cache',
      textHash,
      modelVersion,
    })
      .select('vector')
      .lean();
    if (dbDoc && Array.isArray(dbDoc.vector) && dbDoc.vector.length > 0) {
      setMemoryCachedVector(memKey, dbDoc.vector);
      return { ok: true, vector: dbDoc.vector, model: modelVersion, textHash, source: 'cache_db' };
    }
  }

  if (!allowLiveEmbed) {
    return { ok: false, vector: null, model: modelVersion, source: 'cache_miss' };
  }

  const embedRes = await embedTextContent({ text: redacted, taskType: 'SEMANTIC_SIMILARITY' });
  if (!embedRes.ok || !Array.isArray(embedRes.vector)) {
    return { ok: false, vector: null, model: modelVersion, source: embedRes.source || 'fallback_error' };
  }

  setMemoryCachedVector(memKey, embedRes.vector);

  if (mongoose.connection.readyState === 1) {
    const cacheKey = `query_cache:${textHash}:${modelVersion}`;
    await SemanticEmbedding.findOneAndUpdate(
      { cacheKey },
      {
        $set: {
          sourceType: 'query_cache',
          sourceId: textHash,
          textHash,
          contentHash: buildContentHash(redacted),
          text: redacted,
          modelVersion,
          vector: embedRes.vector,
          dimensions: embedRes.vector.length,
        },
      },
      { upsert: true },
    ).catch(() => {});
  }

  return { ok: true, vector: embedRes.vector, model: modelVersion, textHash, source: 'live' };
}

/**
 * Index missing or updated corpus items (scopeExamples, scope_examples_custom, KnowledgeEntry titles)
 * for the active embedding modelVersion, within a strict per-sync cap so budget is respected.
 */
async function syncCorpusEmbeddings({ maxNewEmbeds = 25, customExamples = null } = {}) {
  if (mongoose.connection.readyState !== 1) {
    return { synced: 0, model: null, ok: false, source: 'db_disconnected' };
  }

  const modelInfo = await discoverEmbeddingModel();
  if (!modelInfo.ok || !modelInfo.model) {
    return { synced: 0, model: null, ok: false, source: modelInfo.source || 'fallback_no_model' };
  }
  const modelVersion = modelInfo.model;

  const customList = Array.isArray(customExamples) ? customExamples : await loadActiveCustomScopeExamples();
  const kbList = await KnowledgeEntry.find({ isActive: true, requiresApproval: { $ne: true } })
    .select('id title specialtyId')
    .lean()
    .catch(() => []);

  const corpusItems = [
    ...baseScopeExamples.map((ex) => ({
      sourceType: 'scope_base',
      sourceId: String(ex.id),
      text: redactPII(String(ex.text || '')).slice(0, 200),
      scope: ex.scope,
      intent: ex.intent || null,
      specialtyId: null,
    })),
    ...customList.map((ex, i) => ({
      sourceType: 'scope_custom',
      sourceId: String(ex.id || `custom-${i + 1}`),
      text: redactPII(String(ex.text || '')).slice(0, 200),
      scope: ex.scope,
      intent: ex.intent || null,
      specialtyId: null,
    })),
    ...kbList.map((kb) => ({
      sourceType: 'kb_title',
      sourceId: String(kb.id),
      text: redactPII(String(kb.title || '')).slice(0, 250),
      scope: 'IN_SCOPE',
      intent: 'clinic_info',
      specialtyId: kb.specialtyId || null,
    })),
  ].filter((item) => item.text);

  const existingDocs = await SemanticEmbedding.find({
    sourceType: { $in: ['scope_base', 'scope_custom', 'kb_title'] },
    modelVersion,
  })
    .select('cacheKey contentHash vector text scope intent specialtyId sourceType sourceId')
    .lean();

  const existingMap = new Map(existingDocs.map((d) => [d.cacheKey, d]));

  let synced = 0;
  let lastSource = 'cached';

  for (const item of corpusItems) {
    if (synced >= maxNewEmbeds) break;
    const cacheKey = `${item.sourceType}:${item.sourceId}:${modelVersion}`;
    const cHash = buildContentHash(`${item.text}|${item.scope || ''}|${item.intent || ''}`);
    const prev = existingMap.get(cacheKey);
    if (prev && prev.contentHash === cHash && Array.isArray(prev.vector) && prev.vector.length > 0) {
      continue;
    }

    const embedRes = await embedTextContent({ text: item.text, taskType: 'RETRIEVAL_DOCUMENT' });
    if (!embedRes.ok || !Array.isArray(embedRes.vector)) {
      lastSource = embedRes.source || 'fallback_error';
      break;
    }

    const norm = normalizeScopeText(item.text);
    const textHash = hashScopeText(norm.expandedClean || norm.rawNormalized || item.text.toLowerCase());

    await SemanticEmbedding.findOneAndUpdate(
      { cacheKey },
      {
        $set: {
          cacheKey,
          sourceType: item.sourceType,
          sourceId: item.sourceId,
          textHash,
          contentHash: cHash,
          text: item.text,
          scope: item.scope,
          intent: item.intent,
          specialtyId: item.specialtyId,
          modelVersion,
          vector: embedRes.vector,
          dimensions: embedRes.vector.length,
        },
      },
      { upsert: true },
    );
    synced += 1;
    lastSource = 'live';
  }

  return { synced, model: modelVersion, ok: true, source: lastSource };
}

/**
 * Semantic Router main entry:
 * - When CHAT_SEMANTIC_ROUTER=false, or embedding fails / hits budget -> cleanly falls back to keyword `selectPromptExamples`.
 * - When active -> retrieves k nearest examples from Mongo embeddings + returns a SOFT pre-routing hint (never final override!).
 */
async function selectSemanticExamplesAndHints(queryText = '', { topK = null, customExamples = null } = {}) {
  const effectiveCustom = Array.isArray(customExamples) ? customExamples : await loadActiveCustomScopeExamples();
  const k = Math.max(3, Number(topK || configService.chatSemanticTopK || 8));

  if (!configService.chatSemanticRouter) {
    return {
      usedSemanticRouter: false,
      fallbackReason: 'FLAG_DISABLED',
      embeddingModel: null,
      examples: selectPromptExamples(queryText, 24, effectiveCustom),
      kbHints: [],
      softScopeHint: null,
    };
  }

  try {
    // Sync a small batch if needed (bounded to prevent exhausting budget in single request)
    await syncCorpusEmbeddings({ maxNewEmbeds: 15, customExamples: effectiveCustom }).catch(() => {});

    const queryEmbed = await computeQueryEmbedding(queryText, { allowLiveEmbed: true });
    if (!queryEmbed.ok || !Array.isArray(queryEmbed.vector) || !queryEmbed.model) {
      return {
        usedSemanticRouter: false,
        fallbackReason: queryEmbed.source || 'EMBEDDING_UNAVAILABLE',
        embeddingModel: queryEmbed.model || null,
        examples: selectPromptExamples(queryText, 24, effectiveCustom),
        kbHints: [],
        softScopeHint: null,
      };
    }

    const corpusVectors = mongoose.connection.readyState === 1
      ? await SemanticEmbedding.find({
          sourceType: { $in: ['scope_base', 'scope_custom', 'kb_title'] },
          modelVersion: queryEmbed.model,
        }).lean()
      : [];

    if (!corpusVectors.length) {
      return {
        usedSemanticRouter: false,
        fallbackReason: 'CORPUS_EMBEDDINGS_EMPTY',
        embeddingModel: queryEmbed.model,
        examples: selectPromptExamples(queryText, 24, effectiveCustom),
        kbHints: [],
        softScopeHint: null,
      };
    }

    const scoredExamples = [];
    const scoredKb = [];

    for (const doc of corpusVectors) {
      const sim = cosineSimilarity(queryEmbed.vector, doc.vector);
      if (doc.sourceType === 'kb_title') {
        scoredKb.push({
          id: Number(doc.sourceId),
          title: doc.text,
          specialtyId: doc.specialtyId || null,
          similarity: Math.round(sim * 1000) / 1000,
        });
      } else {
        scoredExamples.push({
          id: doc.sourceId,
          text: doc.text,
          scope: doc.scope,
          intent: doc.intent || null,
          _isCustom: doc.sourceType === 'scope_custom',
          similarity: Math.round(sim * 1000) / 1000,
        });
      }
    }

    scoredExamples.sort((a, b) => b.similarity - a.similarity);
    scoredKb.sort((a, b) => b.similarity - a.similarity);

    const nearestScopeExamples = scoredExamples.slice(0, k);
    const kbHints = scoredKb.filter((h) => h.similarity >= 0.45).slice(0, 3);

    // Derive soft advisory label hint from nearest scope examples (advisory ONLY)
    let softScopeHint = null;
    if (nearestScopeExamples.length > 0 && nearestScopeExamples[0].similarity >= 0.55) {
      const weightByScope = { IN_SCOPE: 0, OFF_TOPIC: 0, UNCLEAR: 0 };
      for (const ex of nearestScopeExamples.slice(0, 5)) {
        if (weightByScope[ex.scope] !== undefined) {
          weightByScope[ex.scope] += Math.max(0, ex.similarity);
        }
      }
      const bestScope = Object.entries(weightByScope).sort((a, b) => b[1] - a[1])[0]?.[0] || null;
      if (bestScope) {
        softScopeHint = {
          suggestedScope: bestScope,
          suggestedIntent: nearestScopeExamples[0].intent || null,
          topSimilarity: nearestScopeExamples[0].similarity,
          advisoryOnly: true,
        };
      }
    }

    // Pad with balanced keyword examples up to ~18 total if semantic corpus is small, preserving top semantic picks first
    const seenTexts = new Set(nearestScopeExamples.map((e) => e.text));
    const keywordBackfill = selectPromptExamples(queryText, 18, effectiveCustom).filter(
      (ex) => !seenTexts.has(ex.text),
    );
    const combinedExamples = [...nearestScopeExamples, ...keywordBackfill].slice(0, 24);

    return {
      usedSemanticRouter: true,
      fallbackReason: null,
      embeddingModel: queryEmbed.model,
      queryCacheSource: queryEmbed.source,
      examples: combinedExamples,
      kbHints,
      softScopeHint,
    };
  } catch (err) {
    logger.warn({ err: err.message }, '[semanticRouter] Failed semantic selection; falling back to keyword examples');
    return {
      usedSemanticRouter: false,
      fallbackReason: 'SEMANTIC_ROUTER_EXCEPTION',
      embeddingModel: null,
      examples: selectPromptExamples(queryText, 24, effectiveCustom),
      kbHints: [],
      softScopeHint: null,
    };
  }
}

module.exports = {
  cosineSimilarity,
  buildContentHash,
  computeQueryEmbedding,
  syncCorpusEmbeddings,
  selectSemanticExamplesAndHints,
  resetSemanticRouterMemoryCache,
};
