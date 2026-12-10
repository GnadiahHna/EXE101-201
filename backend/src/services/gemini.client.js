const mongoose = require('mongoose');
const { configService } = require('../config/config.service');
const AiUsage = require('../models/aiUsage.model');
const logger = require('../utils/logger');
const { clock } = require('./clock.service');
const { toClinicDateString } = require('../utils/timezone');

// Circuit breakers separated per purpose
const circuitBreakers = {
  triage: { failures: 0, lastFailure: 0, isOpen: false },
  intake_summary: { failures: 0, lastFailure: 0, isOpen: false },
  receptionist: { failures: 0, lastFailure: 0, isOpen: false },
  embedding: { failures: 0, lastFailure: 0, isOpen: false },
};

// Optional mock hook for automated tests
let testToolRunnerHook = null;
// Dedicated eval-key switch (never logs API keys)
let evalKeyMode = false;
// Optional runtime namespace override ('app' | 'eval' | custom)
let usageNamespaceOverride = null;
// Optional transient retry policy used by eval runner in live mode (429 RPM & 5xx up to 3 retries / ~60s)
let evalRetryPolicy = null;
// Last failure reason & structured telemetry per purpose
const lastFailureSourceByPurpose = {
  triage: null,
  intake_summary: null,
  receptionist: null,
  embedding: null,
};
const lastFailureDetailsByPurpose = {
  triage: null,
  intake_summary: null,
  receptionist: null,
  embedding: null,
};
const lastStepsByPurpose = {
  triage: 0,
  intake_summary: 0,
  receptionist: 0,
  embedding: 0,
};

let modelsListCache = {
  data: null,
  expiresAt: 0,
};

function resetModelsCache() {
  modelsListCache = { data: null, expiresAt: 0 };
}

function setTestToolRunner(fn) {
  testToolRunnerHook = typeof fn === 'function' ? fn : null;
}

function setEvalKeyMode(enabled) {
  evalKeyMode = Boolean(enabled);
}

function setUsageNamespace(ns) {
  if (ns === null || ns === undefined || String(ns).trim() === '') {
    usageNamespaceOverride = null;
    return;
  }
  const clean = String(ns)
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9_-]/g, '');
  usageNamespaceOverride = clean || null;
}

function getUsageNamespace() {
  return usageNamespaceOverride || configService.aiUsageNamespace || 'app';
}

const DEFAULT_APP_BUDGET_CHECK_TIMEOUT_MS = 2500;
const DEFAULT_EVAL_BUDGET_CHECK_TIMEOUT_MS = 5000;

function setEvalRetryPolicy(policy = null) {
  if (!policy || !policy.enabled) {
    evalRetryPolicy = null;
    return null;
  }
  const envBase = process.env.EVAL_TRANSIENT_RETRY_BASE_MS;
  const defaultBaseMs =
    envBase !== undefined && String(envBase).trim() !== ''
      ? Math.max(0, Number(envBase) || 0)
      : process.env.NODE_ENV === 'test'
        ? 10
        : 2000;
  const defaultBudgetCheckBaseMs = process.env.NODE_ENV === 'test' ? 5 : 250;
  const defaultEvalTimeoutMs = Math.max(50, Number(configService.evalRequestTimeoutMs || 30000));
  const resolvedRequestTimeoutMs =
    policy.requestTimeoutMs !== undefined && policy.requestTimeoutMs !== null
      ? Math.max(50, Number(policy.requestTimeoutMs) || defaultEvalTimeoutMs)
      : defaultEvalTimeoutMs;
  const defaultSleepFn =
    typeof policy.sleepFn === 'function'
      ? policy.sleepFn
      : (ms) => new Promise((resolve) => setTimeout(resolve, ms));
  evalRetryPolicy = {
    enabled: true,
    maxRetries: Math.min(3, Math.max(0, Number(policy.maxRetries ?? 3))),
    maxTimeoutRetries: Math.min(2, Math.max(0, Number(policy.maxTimeoutRetries ?? 2))),
    maxTotalWaitMs: Math.min(60000, Math.max(0, Number(policy.maxTotalWaitMs ?? 60000))),
    requestTimeoutMs: resolvedRequestTimeoutMs,
    baseBackoffMs: Math.max(0, Number(policy.baseBackoffMs ?? defaultBaseMs)),
    sleepFn: defaultSleepFn,
    budgetCheckMaxRetries: Math.min(3, Math.max(0, Number(policy.budgetCheckMaxRetries ?? 3))),
    budgetCheckBaseBackoffMs: Math.max(0, Number(policy.budgetCheckBaseBackoffMs ?? defaultBudgetCheckBaseMs)),
    budgetCheckTimeoutMs: Math.max(50, Number(policy.budgetCheckTimeoutMs ?? DEFAULT_EVAL_BUDGET_CHECK_TIMEOUT_MS)),
    budgetCheckSleepFn:
      typeof policy.budgetCheckSleepFn === 'function' ? policy.budgetCheckSleepFn : defaultSleepFn,
  };
  return evalRetryPolicy;
}

function getEvalRetryPolicy() {
  return evalRetryPolicy;
}

function resolveScopedUsageKey(purpose, todayStr) {
  const namespace = getUsageNamespace();
  const scopedPurpose = namespace === 'app' ? purpose : `${namespace}:${purpose}`;
  return {
    namespace,
    rawPurpose: purpose,
    scopedPurpose,
    key: `${scopedPurpose}:${todayStr}`,
  };
}

function normalizeFailureDetail(detail = null, { source = null } = {}) {
  if (!detail && !source) return null;
  const base = detail || {};
  const kind =
    base.kind ||
    (source === 'fallback_budget_check_error'
      ? 'budget_check_error'
      : source === 'fallback_budget'
        ? 'budget'
        : source === 'fallback_circuit'
          ? 'circuit'
          : source === 'fallback_app_error'
            ? 'app_exception'
            : source === 'fallback_network'
              ? 'network'
              : source === 'fallback_disabled' || source === 'fallback_no_key'
                ? 'budget'
                : 'http');
  return {
    kind,
    source: base.source || source || null,
    httpStatus: base.httpStatus !== undefined && base.httpStatus !== null ? Number(base.httpStatus) : null,
    googleErrorStatus: base.googleErrorStatus || null,
    quotaId: base.quotaId || null,
    retryAfterSeconds:
      base.retryAfterSeconds !== undefined && base.retryAfterSeconds !== null && Number.isFinite(Number(base.retryAfterSeconds))
        ? Number(base.retryAfterSeconds)
        : null,
    retryAfterText: base.retryAfterText || null,
    model: base.model || null,
    attempts: Number.isFinite(Number(base.attempts)) ? Number(base.attempts) : 0,
    attemptLatenciesMs: Array.isArray(base.attemptLatenciesMs)
      ? base.attemptLatenciesMs.map((n) => Math.max(0, Math.round(Number(n) || 0)))
      : [],
    ...(kind === 'app_exception' || kind === 'budget_check_error'
      ? {
          errorName: sanitizeSafeToken(base.errorName, /^[A-Za-z0-9_]{1,64}$/) || 'Error',
          errorLine: base.errorLine || 'unknown',
          ...(Number.isFinite(Number(base.budgetCheckAttempts))
            ? { budgetCheckAttempts: Number(base.budgetCheckAttempts) }
            : {}),
        }
      : {}),
  };
}

function setLastFailure(purpose, source, retryAfterText = null, detail = null) {
  lastFailureSourceByPurpose[purpose] = source;
  if (!source) {
    lastFailureDetailsByPurpose[purpose] = null;
    return;
  }
  const normalized = normalizeFailureDetail(
    {
      ...(detail || {}),
      retryAfterText: detail?.retryAfterText || retryAfterText || null,
    },
    { source },
  );
  lastFailureDetailsByPurpose[purpose] = {
    ...normalized,
    namespace: getUsageNamespace(),
  };
}

function getEffectiveApiKey() {
  if (evalKeyMode && configService.geminiApiKeyEval) {
    return configService.geminiApiKeyEval;
  }
  return configService.geminiApiKey;
}

function getLastGeminiFailureSource(purpose = 'receptionist') {
  return lastFailureSourceByPurpose[purpose] || null;
}

function getLastGeminiFailureDetails(purpose = 'receptionist') {
  return lastFailureDetailsByPurpose[purpose] || null;
}

function getLastGeminiSteps(purpose = 'receptionist') {
  return Number(lastStepsByPurpose[purpose] || 0);
}

function parseDurationTextToSeconds(raw = '') {
  const txt = String(raw || '').trim();
  if (!txt) return null;
  if (/^\d+(?:\.\d+)?$/.test(txt)) {
    return Math.max(0, Math.round(Number(txt)));
  }
  let totalSec = 0;
  let matched = false;
  const hMatch = /(\d+(?:\.\d+)?)h/i.exec(txt);
  const mMatch = /(\d+(?:\.\d+)?)m(?!s)/i.exec(txt);
  const sMatch = /(\d+(?:\.\d+)?)s/i.exec(txt);
  const msMatch = /(\d+(?:\.\d+)?)ms/i.exec(txt);
  if (hMatch) {
    totalSec += Number(hMatch[1]) * 3600;
    matched = true;
  }
  if (mMatch) {
    totalSec += Number(mMatch[1]) * 60;
    matched = true;
  }
  if (sMatch) {
    totalSec += Number(sMatch[1]);
    matched = true;
  }
  if (msMatch) {
    totalSec += Number(msMatch[1]) / 1000;
    matched = true;
  }
  if (!matched) return null;
  return Math.max(0, Math.ceil(totalSec));
}

function extractRetryAfterHeaderSeconds(headers) {
  if (!headers) return null;
  let raw = null;
  if (typeof headers.get === 'function') {
    raw = headers.get('retry-after');
  } else if (typeof headers === 'object') {
    raw = headers['retry-after'] ?? headers['Retry-After'] ?? null;
  }
  if (raw === null || raw === undefined) return null;
  const str = String(raw).trim();
  if (!str) return null;
  if (/^\d+(?:\.\d+)?$/.test(str)) {
    return Math.max(0, Math.ceil(Number(str)));
  }
  const dateMs = Date.parse(str);
  if (Number.isFinite(dateMs)) {
    return Math.max(0, Math.ceil((dateMs - Date.now()) / 1000));
  }
  return null;
}

function sanitizeSafeToken(val = '', pattern = /^[A-Za-z0-9_.-]{1,120}$/) {
  const clean = String(val || '').trim();
  if (!clean || !pattern.test(clean)) return null;
  return clean;
}

function parseGoogleErrorInfo(bodyText = '', headers = null) {
  const txt = String(bodyText || '');
  let parsed = null;
  try {
    parsed = JSON.parse(txt);
  } catch {
    parsed = null;
  }

  const errObj = parsed?.error || parsed || {};
  const googleErrorStatus = sanitizeSafeToken(errObj?.status, /^[A-Z0-9_]{2,64}$/);
  let quotaId = null;
  let retryDelaySeconds = null;
  let retryDelayRaw = null;

  const details = Array.isArray(errObj?.details) ? errObj.details : [];
  for (const d of details) {
    if (!quotaId && Array.isArray(d?.violations)) {
      for (const v of d.violations) {
        const candidateQuota = sanitizeSafeToken(v?.quotaId, /^[A-Za-z0-9_.-]{2,120}$/);
        if (candidateQuota) {
          quotaId = candidateQuota;
          break;
        }
      }
    }
    if (d?.retryDelay && retryDelaySeconds === null) {
      retryDelayRaw = String(d.retryDelay).trim();
      retryDelaySeconds = parseDurationTextToSeconds(retryDelayRaw);
    }
  }

  if (!quotaId) {
    const quotaMatch = /\b(GenerateRequestsPer[A-Za-z0-9_-]{2,80}|[A-Za-z0-9_-]*Per(?:Day|Minute)[A-Za-z0-9_-]{0,80})\b/.exec(txt);
    if (quotaMatch) {
      quotaId = sanitizeSafeToken(quotaMatch[1], /^[A-Za-z0-9_.-]{2,120}$/);
    }
  }

  const retryPhraseMatch = /Please retry in ([^\s."\\]+)/i.exec(txt);
  const retryAfterText = retryPhraseMatch
    ? retryPhraseMatch[1]
    : retryDelayRaw && /^\d+(?:\.\d+)?(?:ms|s|m|h)+$/i.test(retryDelayRaw)
      ? retryDelayRaw
      : null;

  const headerSeconds = extractRetryAfterHeaderSeconds(headers);
  const phraseSeconds = retryPhraseMatch ? parseDurationTextToSeconds(retryPhraseMatch[1]) : null;
  const retryAfterSeconds = headerSeconds ?? retryDelaySeconds ?? phraseSeconds ?? null;

  return {
    googleErrorStatus,
    quotaId,
    retryAfterSeconds,
    retryAfterText,
  };
}

function classify429Quota(errorText = '', headers = null) {
  const txt = String(errorText || '');
  const info = parseGoogleErrorInfo(txt, headers);
  const isDaily =
    /PerDay|requests per day|GenerateRequestsPerDay|Please retry in \d+h/i.test(txt) ||
    (Boolean(info.quotaId) && /PerDay/i.test(info.quotaId)) ||
    (info.retryAfterSeconds !== null && info.retryAfterSeconds >= 3600) ||
    /"retryDelay"\s*:\s*"\d{4,}s"/i.test(txt);
  return {
    isDaily,
    source: isDaily ? 'fallback_quota_daily' : 'fallback_quota_rpm',
    retryAfterText: info.retryAfterText,
    retryAfterSeconds: info.retryAfterSeconds,
    quotaId: info.quotaId,
    googleErrorStatus: info.googleErrorStatus || 'RESOURCE_EXHAUSTED',
  };
}

function classifyHttpFailure(status, errorText = '', headers = null) {
  const code = Number(status || 0);
  const info = parseGoogleErrorInfo(errorText, headers);
  if (code === 429) {
    const q = classify429Quota(errorText, headers);
    return {
      kind: 'http',
      source: q.source,
      retryable: !q.isDaily,
      httpStatus: 429,
      googleErrorStatus: q.googleErrorStatus || 'RESOURCE_EXHAUSTED',
      quotaId: q.quotaId,
      retryAfterSeconds: q.retryAfterSeconds,
      retryAfterText: q.retryAfterText,
    };
  }
  if (code >= 500) {
    return {
      kind: 'http',
      source: 'fallback_unavailable',
      retryable: true,
      httpStatus: code,
      googleErrorStatus: info.googleErrorStatus || (code === 503 ? 'UNAVAILABLE' : 'INTERNAL'),
      quotaId: info.quotaId,
      retryAfterSeconds: info.retryAfterSeconds,
      retryAfterText: info.retryAfterText,
    };
  }
  if (code >= 400) {
    return {
      kind: 'http',
      source: 'fallback_client_error',
      retryable: false,
      httpStatus: code,
      googleErrorStatus:
        info.googleErrorStatus ||
        (code === 400
          ? 'INVALID_ARGUMENT'
          : code === 403
            ? 'PERMISSION_DENIED'
            : code === 404
              ? 'NOT_FOUND'
              : 'CLIENT_ERROR'),
      quotaId: info.quotaId,
      retryAfterSeconds: info.retryAfterSeconds,
      retryAfterText: info.retryAfterText,
    };
  }
  return {
    kind: 'http',
    source: 'fallback_unavailable',
    retryable: false,
    httpStatus: code || null,
    googleErrorStatus: info.googleErrorStatus,
    quotaId: info.quotaId,
    retryAfterSeconds: info.retryAfterSeconds,
    retryAfterText: info.retryAfterText,
  };
}

function extractSafeErrorLine(err) {
  const stackLines = String(err?.stack || '')
    .split(/\r?\n/)
    .slice(1)
    .map((l) => l.trim())
    .filter(Boolean);
  const preferred =
    stackLines.find((l) => /[\\/](?:src|scripts|tests)[\\/].+:\d+/.test(l)) ||
    stackLines.find((l) => /:\d+(?::\d+)?/.test(l)) ||
    '';
  if (!preferred) return 'unknown';
  const match = /\(?([^()]+?):(\d+)(?::\d+)?\)?$/.exec(preferred);
  if (!match) return 'unknown';
  const rawFile = match[1].replace(/\\/g, '/');
  const markerMatch = /(?:^|\/)((?:src|scripts|tests)\/[^/]+(?:\/[^/]+)*)$/.exec(rawFile);
  const relFile = markerMatch ? markerMatch[1] : rawFile.split('/').slice(-2).join('/');
  return `${relFile}:${match[2]}`;
}

function classifyCaughtError(err, { didTimeout = false } = {}) {
  const code = String(err?.code || err?.cause?.code || '').toUpperCase();
  const name = String(err?.name || 'Error');
  const msgLower = String(err?.message || '').toLowerCase();

  if (
    didTimeout ||
    name === 'TimeoutError' ||
    ['ETIMEDOUT', 'ESOCKETTIMEDOUT', 'UND_ERR_HEADERS_TIMEOUT', 'UND_ERR_CONNECT_TIMEOUT'].includes(code)
  ) {
    return {
      kind: 'timeout',
      source: 'fallback_network',
      retryable: false,
      httpStatus: null,
      googleErrorStatus: null,
      quotaId: null,
      retryAfterSeconds: null,
    };
  }

  if (name === 'AbortError') {
    return {
      kind: 'abort',
      source: 'fallback_network',
      retryable: false,
      httpStatus: null,
      googleErrorStatus: null,
      quotaId: null,
      retryAfterSeconds: null,
    };
  }

  const isNetworkTransport =
    ['ECONNRESET', 'ECONNREFUSED', 'ECONNABORTED', 'ENOTFOUND', 'EAI_AGAIN', 'EPIPE', 'EHOSTUNREACH', 'ENETUNREACH', 'ERR_HERMETIC_NETWORK_BLOCKED'].includes(code) ||
    code.startsWith('UND_ERR_') ||
    msgLower.includes('fetch failed') ||
    msgLower.includes('network') ||
    msgLower.includes('socket hang up') ||
    msgLower.includes('err_hermetic_network_blocked');

  if (isNetworkTransport) {
    return {
      kind: 'network',
      source: 'fallback_network',
      retryable: false,
      httpStatus: null,
      googleErrorStatus: null,
      quotaId: null,
      retryAfterSeconds: null,
    };
  }

  return {
    kind: 'app_exception',
    source: 'fallback_app_error',
    retryable: false,
    httpStatus: null,
    googleErrorStatus: null,
    quotaId: null,
    retryAfterSeconds: null,
    errorName: sanitizeSafeToken(name, /^[A-Za-z0-9_]{1,64}$/) || 'Error',
    errorLine: extractSafeErrorLine(err),
  };
}

function computeTransientRetryDelayMs(policy, failure, retryIdx) {
  if (!policy || !policy.enabled || retryIdx >= policy.maxRetries) return null;
  if (failure?.retryAfterSeconds !== null && failure?.retryAfterSeconds !== undefined) {
    const requestedMs = Math.round(Number(failure.retryAfterSeconds) * 1000);
    if (!Number.isFinite(requestedMs) || requestedMs < 0) return null;
    if (requestedMs > policy.maxTotalWaitMs) return null;
    return Math.max(0, requestedMs);
  }
  const expMs = Math.round(policy.baseBackoffMs * 2 ** retryIdx);
  return Math.max(0, expMs);
}

function getClinicTodayKey() {
  return toClinicDateString(clock.now(), configService.clinicTimeZone || 'Asia/Ho_Chi_Minh');
}

/**
 * Resolve effective daily budget limit for the active usage namespace & purpose.
 * When running in `eval` namespace, ALWAYS uses `AI_EVAL_DAILY_BUDGET` (never falls back
 * to app-side `AI_RECEPTIONIST_DAILY_BUDGET` / `CHAT_DAILY_BUDGET` / `EMBEDDING_DAILY_BUDGET`).
 */
function resolveDailyBudgetForPurpose(purpose = 'receptionist') {
  if (getUsageNamespace() === 'eval') {
    return configService.aiEvalDailyBudget;
  }
  if (purpose === 'receptionist') return configService.aiReceptionistDailyBudget;
  if (purpose === 'intake_summary') return configService.intakeSummaryDailyBudget;
  if (purpose === 'embedding') return configService.embeddingDailyBudget;
  return configService.chatDailyBudget;
}

const CIRCUIT_FAILURE_THRESHOLD = 5;
const CIRCUIT_RESET_MS = 60 * 1000; // 1 minute

function isCircuitOpen(purpose) {
  const cb = circuitBreakers[purpose] || circuitBreakers.triage;
  if (!cb.isOpen) return false;
  if (Date.now() - cb.lastFailure > CIRCUIT_RESET_MS) {
    // Half-open: allow a trial request
    cb.isOpen = false;
    cb.failures = 0;
    return false;
  }
  return true;
}

function recordSuccess(purpose) {
  const cb = circuitBreakers[purpose] || circuitBreakers.triage;
  cb.failures = 0;
  cb.isOpen = false;
}

function recordFailure(purpose) {
  const cb = circuitBreakers[purpose] || circuitBreakers.triage;
  cb.failures += 1;
  cb.lastFailure = Date.now();
  if (cb.failures >= CIRCUIT_FAILURE_THRESHOLD) {
    cb.isOpen = true;
    logger.warn({ purpose, failures: cb.failures }, '[gemini.client] Circuit breaker OPENED');
  }
}

function runBudgetOpWithTimeout(opFn, timeoutMs) {
  const effectiveMs = Math.max(1, Math.floor(Number(timeoutMs) || DEFAULT_APP_BUDGET_CHECK_TIMEOUT_MS));
  let timer = null;
  const opPromise = Promise.resolve().then(opFn);
  // Prevent unhandled rejection if timeout settles first and the slow DB promise rejects later
  opPromise.catch(() => {});
  const timeoutPromise = new Promise((_, reject) => {
    timer = setTimeout(() => {
      const err = new Error(`Daily budget check exceeded ${effectiveMs}ms timeout`);
      err.name = 'BudgetCheckTimeoutError';
      reject(err);
    }, effectiveMs);
  });
  return Promise.race([opPromise, timeoutPromise]).finally(() => {
    if (timer) clearTimeout(timer);
  });
}

async function runSingleDailyBudgetCheck({ key, namespace, scopedPurpose, todayStr, limit }) {
  // 1. Atomic conditional increment if existing doc is strictly under budget
  const incExisting = await AiUsage.findOneAndUpdate(
    { key, count: { $lt: limit } },
    { $inc: { count: 1 } },
    { returnDocument: 'after' },
  );
  if (incExisting) return { allowed: true, reason: 'ok' };

  // 2. Check if document already exists at/above limit without relying on E11000 upsert failure
  const existing = await AiUsage.findOne({ key }).select('count').lean();
  if (existing) {
    if (existing.count < limit) {
      const retryInc = await AiUsage.findOneAndUpdate(
        { key, count: { $lt: limit } },
        { $inc: { count: 1 } },
        { returnDocument: 'after' },
      );
      return { allowed: Boolean(retryInc), reason: retryInc ? 'ok' : 'exhausted' };
    }
    logger.warn(
      { namespace, purpose: scopedPurpose, todayStr, maxDailyBudget: limit },
      '[gemini.client] Daily AI budget exhausted',
    );
    return { allowed: false, reason: 'exhausted' };
  }

  // 3. First call of the day: create atomically (handles concurrent first-insert race cleanly)
  try {
    await AiUsage.create({ key, namespace, purpose: scopedPurpose, date: todayStr, count: 1 });
    return { allowed: true, reason: 'ok' };
  } catch (insertErr) {
    if (insertErr?.code === 11000) {
      const raced = await AiUsage.findOneAndUpdate(
        { key, count: { $lt: limit } },
        { $inc: { count: 1 } },
        { returnDocument: 'after' },
      );
      return { allowed: Boolean(raced), reason: raced ? 'ok' : 'exhausted' };
    }
    throw insertErr;
  }
}

/**
 * Atomic Mongo Daily Budget Consumption returning structured status:
 *  - { allowed: true, reason: 'ok', budgetCheckAttempts }
 *  - { allowed: false, reason: 'exhausted', budgetCheckAttempts }
 *  - { allowed: false, reason: 'budget_check_error', errorName, errorLine, budgetCheckAttempts }
 *
 * Infrastructure policy:
 *  - Eval live mode (`evalRetryPolicy.enabled`): retries transient DB errors up to 3 times with short backoff.
 *  - App mode: strictly fail-closed (0 retries) with bounded per-check timeout so a stalled DB never hangs chat.
 */
async function consumeDailyBudgetWithStatus(purpose, maxDailyBudget, { deadlineMs = null, timeoutMs = null } = {}) {
  const todayStr = getClinicTodayKey(); // "YYYY-MM-DD" in clinic timezone
  const { namespace, scopedPurpose, key } = resolveScopedUsageKey(purpose, todayStr);
  const limit = Number(maxDailyBudget || 0);
  if (limit <= 0) {
    return { allowed: false, reason: 'exhausted', budgetCheckAttempts: 0 };
  }

  const retryPolicy = evalRetryPolicy?.enabled ? evalRetryPolicy : null;
  const maxRetries = retryPolicy ? retryPolicy.budgetCheckMaxRetries : 0;
  const maxAttempts = 1 + maxRetries;
  const baseBackoffMs = retryPolicy ? retryPolicy.budgetCheckBaseBackoffMs : 0;
  const sleepFn = retryPolicy ? retryPolicy.budgetCheckSleepFn : null;

  let lastErrorName = 'Error';
  let lastErrorLine = 'unknown';

  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    let attemptTimeoutMs;
    if (retryPolicy) {
      attemptTimeoutMs = Math.max(50, Number(timeoutMs ?? retryPolicy.budgetCheckTimeoutMs ?? DEFAULT_EVAL_BUDGET_CHECK_TIMEOUT_MS));
    } else {
      const baseAppTimeout = Math.max(50, Number(timeoutMs ?? DEFAULT_APP_BUDGET_CHECK_TIMEOUT_MS));
      if (Number.isFinite(deadlineMs)) {
        const remaining = deadlineMs - Date.now();
        if (remaining <= 0) {
          return {
            allowed: false,
            reason: 'budget_check_error',
            errorName: 'BudgetCheckTimeoutError',
            errorLine: 'src/services/gemini.client.js',
            budgetCheckAttempts: attempt - 1,
          };
        }
        attemptTimeoutMs = Math.max(1, Math.min(baseAppTimeout, remaining));
      } else {
        attemptTimeoutMs = baseAppTimeout;
      }
    }

    try {
      const outcome = await runBudgetOpWithTimeout(
        () => runSingleDailyBudgetCheck({ key, namespace, scopedPurpose, todayStr, limit }),
        attemptTimeoutMs,
      );
      return {
        ...outcome,
        budgetCheckAttempts: attempt,
      };
    } catch (err) {
      lastErrorName = sanitizeSafeToken(err?.name, /^[A-Za-z0-9_]{1,64}$/) || 'Error';
      lastErrorLine = extractSafeErrorLine(err);
      logger.warn(
        {
          namespace,
          purpose: scopedPurpose,
          key,
          errorName: lastErrorName,
          errorLine: lastErrorLine,
          attempt,
          maxAttempts,
        },
        '[gemini.client] Daily budget check exception',
      );
      if (attempt <= maxRetries && sleepFn) {
        const waitMs = Math.round(baseBackoffMs * 2 ** (attempt - 1));
        if (waitMs > 0) {
          await sleepFn(waitMs);
        }
        continue;
      }
      return {
        allowed: false,
        reason: 'budget_check_error',
        errorName: lastErrorName,
        errorLine: lastErrorLine,
        budgetCheckAttempts: attempt,
      };
    }
  }

  return {
    allowed: false,
    reason: 'budget_check_error',
    errorName: lastErrorName,
    errorLine: lastErrorLine,
    budgetCheckAttempts: maxAttempts,
  };
}

/**
 * Atomic Mongo Daily Budget Consumption (boolean wrapper kept for backwards compatibility)
 * @param {string} purpose - 'triage' | 'intake_summary' | 'receptionist' | 'embedding'
 * @param {number} maxDailyBudget
 * @returns {Promise<boolean>} - true if under budget and incremented; false if budget exceeded or DB error
 */
async function consumeDailyBudget(purpose, maxDailyBudget) {
  const res = await consumeDailyBudgetWithStatus(purpose, maxDailyBudget);
  return Boolean(res.allowed);
}

/**
 * Record distinct fallback event counters (app budget vs budget check infra error vs Google daily 429 vs Google RPM 429) and structured logs.
 */
async function recordFallbackEvent({
  purpose,
  source,
  retryAfterText = null,
  model = null,
  errorName = null,
  errorLine = null,
  budgetCheckAttempts = null,
} = {}) {
  const todayStr = getClinicTodayKey();
  const { namespace, scopedPurpose, key } = resolveScopedUsageKey(purpose, todayStr);

  if (source === 'fallback_budget') {
    logger.warn(
      {
        event: 'AI_APP_BUDGET_EXHAUSTED',
        namespace,
        purpose: scopedPurpose,
        key,
        todayStr,
        model,
      },
      '[gemini.client] App daily AI budget exhausted (fallback_budget)',
    );
  } else if (source === 'fallback_budget_check_error') {
    logger.warn(
      {
        event: 'AI_BUDGET_CHECK_ERROR',
        namespace,
        purpose: scopedPurpose,
        key,
        todayStr,
        model,
        errorName: sanitizeSafeToken(errorName, /^[A-Za-z0-9_]{1,64}$/) || 'Error',
        errorLine: errorLine || 'unknown',
        ...(Number.isFinite(Number(budgetCheckAttempts)) ? { budgetCheckAttempts: Number(budgetCheckAttempts) } : {}),
      },
      '[gemini.client] Daily AI budget check failed due to DB/infrastructure error (fallback_budget_check_error)',
    );
    // Do NOT increment budgetRejectedCount or write back to MongoDB after a DB failure
    return;
  } else if (source === 'fallback_quota_daily') {
    logger.warn(
      {
        event: 'AI_GOOGLE_DAILY_QUOTA_EXHAUSTED',
        namespace,
        purpose: scopedPurpose,
        key,
        todayStr,
        retryAfterText,
        model,
      },
      '[gemini.client] Google Gemini API daily quota exhausted 429 PerDay (fallback_quota_daily)',
    );
  } else if (source === 'fallback_quota_rpm') {
    logger.warn(
      {
        event: 'AI_GOOGLE_RPM_RATE_LIMITED',
        namespace,
        purpose: scopedPurpose,
        key,
        todayStr,
        retryAfterText,
        model,
      },
      '[gemini.client] Google Gemini API RPM rate-limited 429 (fallback_quota_rpm)',
    );
  } else {
    return;
  }

  const incDoc =
    source === 'fallback_budget'
      ? { budgetRejectedCount: 1 }
      : source === 'fallback_quota_daily'
      ? { googleQuotaDailyCount: 1 }
      : { googleQuotaRpmCount: 1 };

  if (mongoose.connection.readyState !== 1) return;

  try {
    const updateDoc = {
      $inc: incDoc,
      $set: {
        lastFailureSource: source,
        lastFailureAt: clock.now(),
        ...(retryAfterText ? { lastRetryAfterText: retryAfterText } : {}),
      },
      $setOnInsert: {
        namespace,
        purpose: scopedPurpose,
        date: todayStr,
        count: 0,
        totalTokens: 0,
      },
    };
    await AiUsage.findOneAndUpdate({ key }, updateDoc, { upsert: true, returnDocument: 'after' });
  } catch (err) {
    if (err?.code === 11000) {
      await AiUsage.updateOne(
        { key },
        {
          $inc: incDoc,
          $set: {
            lastFailureSource: source,
            lastFailureAt: clock.now(),
            ...(retryAfterText ? { lastRetryAfterText: retryAfterText } : {}),
          },
        },
      ).catch(() => {});
    }
  }
}

/**
 * Record token usage to the daily usage doc
 */
async function recordTokenUsage(purpose, totalTokens = 0) {
  if (!totalTokens) return;
  const todayStr = getClinicTodayKey();
  const { key } = resolveScopedUsageKey(purpose, todayStr);
  try {
    await AiUsage.updateOne({ key }, { $inc: { totalTokens } });
  } catch {
    // Non-blocking
  }
}

async function executeModelCandidates({
  purpose,
  models,
  apiKey,
  maxBudget,
  timeoutMs,
  deadlineMs = null,
  buildRequestBody,
  validatePayload,
  handle400Fallback = null,
}) {
  const retryPolicy = evalRetryPolicy?.enabled ? evalRetryPolicy : null;
  const effectiveAttemptTimeoutMs = retryPolicy?.requestTimeoutMs || timeoutMs;
  const appDeadlineMs = !retryPolicy && Number.isFinite(deadlineMs) ? deadlineMs : null;
  const getRemainingAppBudgetMs = () => (appDeadlineMs === null ? Infinity : appDeadlineMs - Date.now());
  const buildAppTimeoutFailure = (modelName) => ({
    kind: 'timeout',
    source: 'fallback_network',
    httpStatus: null,
    googleErrorStatus: null,
    quotaId: null,
    retryAfterSeconds: null,
    model: modelName || null,
  });
  let httpCalls = 0;
  const attemptLatenciesMs = [];
  let lastFailure = null;
  let transientRetriesUsed = 0;
  let timeoutRetriesUsed = 0;
  let totalWaitMs = 0;
  const maxLoopIterations = models.length + (retryPolicy ? retryPolicy.maxRetries : 1) + 1;

  let modelIdx = 0;
  let iteration = 0;
  while (modelIdx < models.length && iteration < maxLoopIterations) {
    if (appDeadlineMs !== null && getRemainingAppBudgetMs() <= 0) {
      lastFailure = buildAppTimeoutFailure(models[modelIdx] || lastFailure?.model || null);
      break;
    }
    iteration += 1;
    const model = models[modelIdx];
    const requestBody = buildRequestBody(model);
    const endpoint = `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`;

    const budgetRes = await consumeDailyBudgetWithStatus(purpose, maxBudget, { deadlineMs: appDeadlineMs });
    if (!budgetRes.allowed) {
      const isCheckErr = budgetRes.reason === 'budget_check_error';
      const budgetSource = isCheckErr ? 'fallback_budget_check_error' : 'fallback_budget';
      const budgetKind = isCheckErr ? 'budget_check_error' : 'budget';
      await recordFallbackEvent({
        purpose,
        source: budgetSource,
        model,
        ...(isCheckErr
          ? {
              errorName: budgetRes.errorName,
              errorLine: budgetRes.errorLine,
              budgetCheckAttempts: budgetRes.budgetCheckAttempts,
            }
          : {}),
      });
      return {
        ok: false,
        source: budgetSource,
        failureDetail: normalizeFailureDetail(
          {
            kind: budgetKind,
            source: budgetSource,
            model,
            attempts: httpCalls,
            attemptLatenciesMs,
            ...(isCheckErr
              ? {
                  errorName: budgetRes.errorName,
                  errorLine: budgetRes.errorLine,
                  budgetCheckAttempts: budgetRes.budgetCheckAttempts,
                }
              : {}),
          },
          { source: budgetSource },
        ),
        llmCalls: httpCalls,
        attemptLatenciesMs,
      };
    }

    if (appDeadlineMs !== null && getRemainingAppBudgetMs() <= 0) {
      lastFailure = buildAppTimeoutFailure(model);
      break;
    }

    const attemptTimeoutMs =
      appDeadlineMs !== null
        ? Math.max(1, Math.min(effectiveAttemptTimeoutMs, getRemainingAppBudgetMs()))
        : effectiveAttemptTimeoutMs;

    const controller = new AbortController();
    let didTimeout = false;
    const timeoutHandle = setTimeout(() => {
      didTimeout = true;
      controller.abort();
    }, attemptTimeoutMs);

    const attemptStart = Date.now();
    try {
      httpCalls += 1;
      let res = await fetch(endpoint, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-goog-api-key': apiKey,
        },
        body: JSON.stringify(requestBody),
        signal: controller.signal,
      });
      clearTimeout(timeoutHandle);
      attemptLatenciesMs.push(Math.max(0, Date.now() - attemptStart));

      let errTxt = '';
      if (!res.ok) {
        errTxt = await res.text().catch(() => '');
      }

      if (res.status === 400 && typeof handle400Fallback === 'function') {
        const fbReq = handle400Fallback(requestBody, errTxt);
        if (fbReq) {
          const fbBudgetRes = await consumeDailyBudgetWithStatus(purpose, maxBudget, { deadlineMs: appDeadlineMs });
          if (!fbBudgetRes.allowed) {
            const isCheckErr = fbBudgetRes.reason === 'budget_check_error';
            const budgetSource = isCheckErr ? 'fallback_budget_check_error' : 'fallback_budget';
            const budgetKind = isCheckErr ? 'budget_check_error' : 'budget';
            await recordFallbackEvent({
              purpose,
              source: budgetSource,
              model,
              ...(isCheckErr
                ? {
                    errorName: fbBudgetRes.errorName,
                    errorLine: fbBudgetRes.errorLine,
                    budgetCheckAttempts: fbBudgetRes.budgetCheckAttempts,
                  }
                : {}),
            });
            return {
              ok: false,
              source: budgetSource,
              failureDetail: normalizeFailureDetail(
                {
                  kind: budgetKind,
                  source: budgetSource,
                  model,
                  attempts: httpCalls,
                  attemptLatenciesMs,
                  ...(isCheckErr
                    ? {
                        errorName: fbBudgetRes.errorName,
                        errorLine: fbBudgetRes.errorLine,
                        budgetCheckAttempts: fbBudgetRes.budgetCheckAttempts,
                      }
                    : {}),
                },
                { source: budgetSource },
              ),
              llmCalls: httpCalls,
              attemptLatenciesMs,
            };
          }
          if (appDeadlineMs !== null && getRemainingAppBudgetMs() <= 0) {
            lastFailure = buildAppTimeoutFailure(model);
            break;
          }
          const fbTimeoutMs =
            appDeadlineMs !== null
              ? Math.max(1, Math.min(effectiveAttemptTimeoutMs, getRemainingAppBudgetMs()))
              : effectiveAttemptTimeoutMs;
          const fbCtrl = new AbortController();
          let fbTimeout = false;
          const fbTimer = setTimeout(() => {
            fbTimeout = true;
            fbCtrl.abort();
          }, fbTimeoutMs);
          const fbStart = Date.now();
          try {
            httpCalls += 1;
            res = await fetch(endpoint, {
              method: 'POST',
              headers: {
                'Content-Type': 'application/json',
                'x-goog-api-key': apiKey,
              },
              body: JSON.stringify(fbReq),
              signal: fbCtrl.signal,
            });
            clearTimeout(fbTimer);
            attemptLatenciesMs.push(Math.max(0, Date.now() - fbStart));
            errTxt = res.ok ? '' : await res.text().catch(() => '');
          } catch (fbErr) {
            clearTimeout(fbTimer);
            attemptLatenciesMs.push(Math.max(0, Date.now() - fbStart));
            lastFailure = { ...classifyCaughtError(fbErr, { didTimeout: fbTimeout }), model };
            break;
          }
        }
      }

      if (!res.ok) {
        const httpFailure = classifyHttpFailure(res.status, errTxt, res.headers);
        lastFailure = { ...httpFailure, model };
        logger.warn(
          {
            model,
            status: res.status,
            source: httpFailure.source,
            googleErrorStatus: httpFailure.googleErrorStatus,
            quotaId: httpFailure.quotaId,
            retryAfterSeconds: httpFailure.retryAfterSeconds,
          },
          '[gemini.client] Gemini API returned non-OK status',
        );

        // Daily quota and client errors (400/403): NO retry, NO failover
        if (httpFailure.source === 'fallback_quota_daily' || res.status === 400 || res.status === 403) {
          break;
        }
        // 404 model unknown: NO retry on same model; try next distinct candidate if available
        if (res.status === 404) {
          modelIdx += 1;
          continue;
        }

        // Transient: 429 RPM or 5xx (500/503)
        if (retryPolicy && httpFailure.retryable && transientRetriesUsed < retryPolicy.maxRetries) {
          const desiredWait = computeTransientRetryDelayMs(retryPolicy, httpFailure, transientRetriesUsed);
          const remainingBudgetMs = retryPolicy.maxTotalWaitMs - totalWaitMs;
          if (desiredWait !== null && remainingBudgetMs > 0) {
            const waitMs = Math.min(desiredWait, remainingBudgetMs);
            if (waitMs > 0) {
              await retryPolicy.sleepFn(waitMs);
              totalWaitMs += waitMs;
            }
            transientRetriesUsed += 1;
            modelIdx = modelIdx + 1 < models.length ? modelIdx + 1 : 0;
            continue;
          }
        } else if (!retryPolicy && res.status === 503 && process.env.NODE_ENV !== 'test' && iteration === 1) {
          const remBeforeSleep = getRemainingAppBudgetMs();
          if (appDeadlineMs !== null && remBeforeSleep <= 100) {
            lastFailure = buildAppTimeoutFailure(model);
            break;
          }
          const sleepMs =
            appDeadlineMs !== null ? Math.min(900, Math.max(0, Math.floor(remBeforeSleep / 2))) : 900;
          if (sleepMs > 0) {
            await new Promise((r) => setTimeout(r, sleepMs));
          }
          if (appDeadlineMs !== null && getRemainingAppBudgetMs() <= 0) {
            lastFailure = buildAppTimeoutFailure(model);
            break;
          }
          continue;
        }

        if (!retryPolicy && modelIdx + 1 < models.length) {
          if (appDeadlineMs !== null && getRemainingAppBudgetMs() <= 0) {
            lastFailure = buildAppTimeoutFailure(model);
            break;
          }
          modelIdx += 1;
          continue;
        }
        break;
      }

      let payload;
      try {
        payload = await res.json();
      } catch {
        lastFailure = {
          kind: 'schema',
          source: 'fallback_unavailable',
          httpStatus: res.status,
          googleErrorStatus: null,
          quotaId: null,
          retryAfterSeconds: null,
          model,
        };
        break;
      }

      const validated = validatePayload(payload, model);
      if (!validated.ok) {
        lastFailure = {
          kind: validated.kind || 'schema',
          source: validated.source || 'fallback_unavailable',
          httpStatus: res.status,
          googleErrorStatus: validated.googleErrorStatus || null,
          quotaId: null,
          retryAfterSeconds: null,
          model,
        };
        if (validated.fatal) break;
        modelIdx += 1;
        continue;
      }

      return {
        ok: true,
        model,
        payload,
        result: validated.value,
        llmCalls: httpCalls,
        attemptLatenciesMs,
      };
    } catch (err) {
      clearTimeout(timeoutHandle);
      attemptLatenciesMs.push(Math.max(0, Date.now() - attemptStart));
      const caught = classifyCaughtError(err, { didTimeout });
      lastFailure = { ...caught, model };
      logger.warn(
        {
          model,
          kind: caught.kind,
          source: caught.source,
          errorName: caught.errorName,
          errorLine: caught.errorLine,
        },
        '[gemini.client] Request failed with transport/runtime error',
      );
      const isEvalRetryableTimeoutOrAbort =
        Boolean(retryPolicy) && (caught.kind === 'timeout' || caught.kind === 'abort');
      if (
        isEvalRetryableTimeoutOrAbort &&
        timeoutRetriesUsed < retryPolicy.maxTimeoutRetries &&
        transientRetriesUsed < retryPolicy.maxRetries
      ) {
        const desiredWait = computeTransientRetryDelayMs(retryPolicy, caught, transientRetriesUsed);
        const remainingBudgetMs = retryPolicy.maxTotalWaitMs - totalWaitMs;
        if (desiredWait !== null && (desiredWait === 0 ? remainingBudgetMs >= 0 : remainingBudgetMs > 0)) {
          const waitMs = Math.min(desiredWait, remainingBudgetMs);
          if (waitMs > 0) {
            await retryPolicy.sleepFn(waitMs);
            totalWaitMs += waitMs;
          }
          timeoutRetriesUsed += 1;
          transientRetriesUsed += 1;
          modelIdx = modelIdx + 1 < models.length ? modelIdx + 1 : 0;
          continue;
        }
      }
      if (!retryPolicy && caught.kind === 'timeout' && modelIdx + 1 < models.length) {
        if (appDeadlineMs !== null && getRemainingAppBudgetMs() <= 0) {
          lastFailure = buildAppTimeoutFailure(model);
          break;
        }
        modelIdx += 1;
        continue;
      }
      break;
    }
  }

  const finalSource = lastFailure?.source || 'fallback_unavailable';
  return {
    ok: false,
    source: finalSource,
    failureDetail: normalizeFailureDetail(
      {
        ...(lastFailure || {}),
        attempts: httpCalls,
        attemptLatenciesMs,
      },
      { source: finalSource },
    ),
    llmCalls: httpCalls,
    attemptLatenciesMs,
  };
}

/**
 * Unified Structured Gemini caller with multi-model fallback, timeouts, budget & circuit breaker.
 */
async function generateStructuredWithOutcome({
  purpose = 'triage',
  systemInstruction,
  contents,
  responseSchema,
  zodSchema,
  maxOutputTokens = 600,
  temperature = 0.1,
  timeoutMs,
  deadlineMs = null,
}) {
  setLastFailure(purpose, null);
  lastStepsByPurpose[purpose] = 0;

  if (!configService.aiProcessingEnabled) {
    logger.info({ purpose }, '[gemini.client] AI processing disabled by config');
    setLastFailure(purpose, 'fallback_disabled', null, { kind: 'budget', attempts: 0 });
    return {
      ok: false,
      data: null,
      source: 'fallback_disabled',
      model: null,
      llmCalls: 0,
      failureDetail: getLastGeminiFailureDetails(purpose),
    };
  }

  const apiKey = getEffectiveApiKey();
  if (!apiKey) {
    logger.info({ purpose }, '[gemini.client] No GEMINI_API_KEY configured');
    setLastFailure(purpose, 'fallback_no_key', null, { kind: 'budget', attempts: 0 });
    return {
      ok: false,
      data: null,
      source: 'fallback_no_key',
      model: null,
      llmCalls: 0,
      failureDetail: getLastGeminiFailureDetails(purpose),
    };
  }

  if (isCircuitOpen(purpose)) {
    logger.warn({ purpose }, '[gemini.client] Circuit breaker active, skipping Gemini call');
    setLastFailure(purpose, 'fallback_circuit', null, { kind: 'circuit', attempts: 0 });
    return {
      ok: false,
      data: null,
      source: 'fallback_circuit',
      model: null,
      llmCalls: 0,
      failureDetail: getLastGeminiFailureDetails(purpose),
    };
  }

  const maxBudget = resolveDailyBudgetForPurpose(purpose);
  const effectiveTimeout = timeoutMs || (purpose === 'intake_summary' ? 20000 : 10000);
  const maxCallsPerMsg = Math.max(1, configService.chatMaxLlmCallsPerMessage || 2);
  const configuredModels = configService.geminiModels || ['gemini-3.5-flash-lite', 'gemini-3.5-flash'];
  const models = configuredModels.slice(0, maxCallsPerMsg);

  const outcome = await executeModelCandidates({
    purpose,
    models,
    apiKey,
    maxBudget,
    timeoutMs: effectiveTimeout,
    deadlineMs,
    buildRequestBody: () => {
      const requestBody = {
        contents,
        generationConfig: {
          temperature,
          maxOutputTokens,
          responseMimeType: 'application/json',
        },
      };
      if (responseSchema) requestBody.generationConfig.responseSchema = responseSchema;
      if (systemInstruction) requestBody.systemInstruction = { parts: [{ text: systemInstruction }] };
      return requestBody;
    },
    validatePayload: (payload, model) => {
      if (payload?.promptFeedback?.blockReason) {
        logger.warn({ blockReason: payload.promptFeedback.blockReason }, '[gemini.client] Prompt blocked by safety');
        return { ok: false, kind: 'schema', source: 'fallback_client_error', fatal: true };
      }
      const candidate = payload?.candidates?.[0];
      const finishReason = candidate?.finishReason;
      if (finishReason && finishReason !== 'STOP') {
        logger.warn({ finishReason }, '[gemini.client] Candidate finished with non-STOP status');
        return { ok: false, kind: 'schema', source: 'fallback_unavailable', fatal: true };
      }
      const rawText = candidate?.content?.parts?.[0]?.text;
      if (!rawText) {
        logger.warn({ model }, '[gemini.client] Empty candidate text from Gemini');
        return { ok: false, kind: 'schema', source: 'fallback_unavailable', fatal: false };
      }
      let parsedJson;
      try {
        parsedJson = JSON.parse(rawText.trim());
      } catch (parseErr) {
        logger.warn({ parseErr: parseErr.message }, '[gemini.client] JSON parse failed');
        return { ok: false, kind: 'schema', source: 'fallback_unavailable', fatal: true };
      }
      if (zodSchema) {
        const validation = zodSchema.safeParse(parsedJson);
        if (!validation.success) {
          logger.warn({ issueCount: validation.error.issues.length }, '[gemini.client] Zod schema validation failed');
          return { ok: false, kind: 'schema', source: 'fallback_unavailable', fatal: true };
        }
        parsedJson = validation.data;
      }
      return { ok: true, value: parsedJson };
    },
  });

  if (outcome.ok) {
    lastStepsByPurpose[purpose] = outcome.llmCalls > 0 ? 1 : 0;
    recordSuccess(purpose);
    const totalTokens = outcome.payload?.usageMetadata?.totalTokenCount || 0;
    await recordTokenUsage(purpose, totalTokens);
    logger.info(
      {
        purpose,
        model: outcome.model,
        promptTokens: outcome.payload?.usageMetadata?.promptTokenCount,
        candidatesTokens: outcome.payload?.usageMetadata?.candidatesTokenCount,
        totalTokens,
      },
      '[gemini.client] Call completed successfully',
    );
    return {
      ok: true,
      source: 'live',
      data: outcome.result,
      model: outcome.model,
      llmCalls: outcome.llmCalls,
      usageMetadata: outcome.payload?.usageMetadata,
    };
  }

  lastStepsByPurpose[purpose] = outcome.llmCalls > 0 ? 1 : 0;
  if (!['fallback_budget', 'fallback_budget_check_error'].includes(outcome.source)) {
    recordFailure(purpose);
  }
  setLastFailure(purpose, outcome.source, outcome.failureDetail?.retryAfterText || null, outcome.failureDetail);
  if (['fallback_quota_daily', 'fallback_quota_rpm'].includes(outcome.source)) {
    await recordFallbackEvent({
      purpose,
      source: outcome.source,
      retryAfterText: outcome.failureDetail?.retryAfterText || null,
      model: outcome.failureDetail?.model || models[models.length - 1] || null,
    });
  }
  return {
    ok: false,
    data: null,
    source: outcome.source,
    retryAfterText: outcome.failureDetail?.retryAfterText || null,
    model: null,
    llmCalls: outcome.llmCalls || 0,
    failureDetail: getLastGeminiFailureDetails(purpose),
  };
}

async function generateStructured(params) {
  const outcome = await generateStructuredWithOutcome(params);
  if (!outcome.ok) return null;
  return {
    data: outcome.data,
    model: outcome.model,
    usageMetadata: outcome.usageMetadata,
  };
}

/**
 * Multi-step Function Calling (Tool Calling) loop for Gemini AI Receptionist.
 * Supports up to maxSteps (default 4), daily budget tracking, circuit breaker, and test mocking.
 *
 * @param {object} params
 * @param {string} [params.purpose='receptionist']
 * @param {string} params.systemInstruction
 * @param {Array} params.contents
 * @param {Array} params.tools - Array of Gemini functionDeclarations
 * @param {(name: string, args: object) => Promise<object>} params.onToolCall
 * @param {number} [params.maxSteps=4]
 * @param {number} [params.maxOutputTokens=700]
 * @param {number} [params.temperature=0.2]
 * @param {number} [params.timeoutMs=12000]
 */
async function generateWithTools({
  purpose = 'receptionist',
  systemInstruction,
  contents,
  tools = [],
  onToolCall,
  finalToolName = null,
  finalAnswerMode = configService.chatFinalAnswerMode,
  maxSteps,
  maxOutputTokens = 700,
  temperature = 0.2,
  timeoutMs = 12000,
  deadlineMs = null,
}) {
  setLastFailure(purpose, null);
  lastStepsByPurpose[purpose] = 0;

  if (testToolRunnerHook) {
    return testToolRunnerHook({
      purpose,
      systemInstruction,
      contents,
      tools,
      onToolCall,
      maxSteps: maxSteps ?? configService.chatMaxLlmCallsPerMessage ?? 2,
    });
  }

  if (!configService.aiProcessingEnabled) {
    logger.info({ purpose }, '[gemini.client] AI processing disabled by config');
    setLastFailure(purpose, 'fallback_disabled', null, { kind: 'budget', attempts: 0 });
    return null;
  }

  const apiKey = getEffectiveApiKey();
  if (!apiKey) {
    logger.info({ purpose }, '[gemini.client] No GEMINI_API_KEY configured');
    setLastFailure(purpose, 'fallback_no_key', null, { kind: 'budget', attempts: 0 });
    return null;
  }

  if (isCircuitOpen(purpose)) {
    logger.warn({ purpose }, '[gemini.client] Circuit breaker active, skipping tool-calling loop');
    setLastFailure(purpose, 'fallback_circuit', null, { kind: 'circuit', attempts: 0 });
    return null;
  }

  const maxBudget = resolveDailyBudgetForPurpose(purpose);
  const configuredMaxSteps = maxSteps ?? configService.chatMaxLlmCallsPerMessage ?? 2;
  const models = configService.geminiModels || ['gemini-3.5-flash-lite', 'gemini-3.5-flash'];
  const workingContents = Array.isArray(contents) ? [...contents] : [];
  const toolTrace = [];
  let totalTokensUsed = 0;
  let httpCalls = 0;
  const allAttemptLatenciesMs = [];
  const effectiveMaxSteps = Math.min(Math.max(1, Number(configuredMaxSteps) || 2), 4);
  const resolvedFinalMode = finalAnswerMode === 'two_step' ? 'two_step' : 'any';

  for (let step = 0; step < effectiveMaxSteps; step += 1) {
    if (!evalRetryPolicy?.enabled && Number.isFinite(deadlineMs) && deadlineMs - Date.now() <= 0) {
      lastStepsByPurpose[purpose] = step;
      recordFailure(purpose);
      const timeoutDetail = normalizeFailureDetail(
        {
          kind: 'timeout',
          source: 'fallback_network',
          model: models[0] || null,
          attempts: httpCalls,
          attemptLatenciesMs: allAttemptLatenciesMs,
        },
        { source: 'fallback_network' },
      );
      setLastFailure(purpose, 'fallback_network', null, timeoutDetail);
      return null;
    }

    const shouldForceFinal = Boolean(finalToolName) && (effectiveMaxSteps === 1 || step === effectiveMaxSteps - 1);
    const finalDecl = finalToolName ? tools.find((t) => t.name === finalToolName) : null;
    const isTwoStepFinal = shouldForceFinal && resolvedFinalMode === 'two_step' && Boolean(finalDecl);

    const stepOutcome = await executeModelCandidates({
      purpose,
      models,
      apiKey,
      maxBudget,
      timeoutMs,
      deadlineMs,
      buildRequestBody: () => {
        const requestBody = {
          contents: workingContents,
          generationConfig: {
            temperature,
            maxOutputTokens,
          },
        };
        if (systemInstruction) {
          const stepInstruction = isTwoStepFinal
            ? `${systemInstruction}\n\n[BƯỚC CUỐI]: Chỉ được gọi hàm \`${finalToolName}\` theo đúng schema JSON để trả kết quả cuối cùng.`
            : systemInstruction;
          requestBody.systemInstruction = { parts: [{ text: stepInstruction }] };
        }
        if (Array.isArray(tools) && tools.length > 0) {
          if (isTwoStepFinal) {
            requestBody.tools = [{ functionDeclarations: [finalDecl] }];
            requestBody.toolConfig = { functionCallingConfig: { mode: 'AUTO' } };
          } else {
            requestBody.tools = [{ functionDeclarations: tools }];
            if (finalToolName) {
              requestBody.toolConfig = {
                functionCallingConfig: shouldForceFinal
                  ? { mode: 'ANY', allowedFunctionNames: [finalToolName] }
                  : { mode: 'AUTO' },
              };
            } else {
              const isFinalStepAfterTools = effectiveMaxSteps > 1 && step === effectiveMaxSteps - 1 && toolTrace.length > 0;
              requestBody.toolConfig = {
                functionCallingConfig: { mode: isFinalStepAfterTools ? 'NONE' : 'AUTO' },
              };
            }
          }
        }
        return requestBody;
      },
      handle400Fallback: (reqBody, errTxt = '') => {
        if (
          !finalToolName ||
          !finalDecl ||
          !reqBody?.toolConfig?.functionCallingConfig?.allowedFunctionNames ||
          !/allowedFunctionNames|functionCallingConfig/i.test(errTxt)
        ) {
          return null;
        }
        return {
          ...reqBody,
          tools: [{ functionDeclarations: [finalDecl] }],
          toolConfig: { functionCallingConfig: { mode: 'ANY' } },
        };
      },
      validatePayload: (payload) => {
        if (payload?.promptFeedback?.blockReason) {
          return {
            ok: false,
            kind: 'schema',
            source: 'fallback_client_error',
            googleErrorStatus: String(payload.promptFeedback.blockReason),
            fatal: true,
          };
        }
        const cand = payload?.candidates?.[0];
        if (!cand || !cand.content || !Array.isArray(cand.content.parts)) {
          return { ok: false, kind: 'schema', source: 'fallback_unavailable', fatal: false };
        }
        return { ok: true, value: cand };
      },
    });

    httpCalls += Number(stepOutcome.llmCalls || 0);
    if (Array.isArray(stepOutcome.attemptLatenciesMs)) {
      allAttemptLatenciesMs.push(...stepOutcome.attemptLatenciesMs);
    }

    if (!stepOutcome.ok) {
      if (stepOutcome.source === 'fallback_budget' && step > 0) {
        lastStepsByPurpose[purpose] = step;
        setLastFailure(purpose, 'fallback_budget', null, {
          ...stepOutcome.failureDetail,
          attempts: httpCalls,
          attemptLatenciesMs: allAttemptLatenciesMs,
        });
        recordSuccess(purpose);
        await recordTokenUsage(purpose, totalTokensUsed);
        return {
          text: '',
          model: 'budget-exhausted',
          budgetExhausted: true,
          steps: step,
          llmCalls: httpCalls,
          toolTrace,
          totalTokens: totalTokensUsed,
        };
      }

      lastStepsByPurpose[purpose] = step + (Number(stepOutcome.llmCalls || 0) > 0 ? 1 : 0);
      if (!['fallback_budget', 'fallback_budget_check_error'].includes(stepOutcome.source)) {
        recordFailure(purpose);
      }
      const fullDetail = normalizeFailureDetail(
        {
          ...(stepOutcome.failureDetail || {}),
          attempts: httpCalls,
          attemptLatenciesMs: allAttemptLatenciesMs,
        },
        { source: stepOutcome.source },
      );
      setLastFailure(purpose, stepOutcome.source, fullDetail.retryAfterText, fullDetail);
      if (['fallback_quota_daily', 'fallback_quota_rpm'].includes(stepOutcome.source)) {
        await recordFallbackEvent({
          purpose,
          source: stepOutcome.source,
          retryAfterText: fullDetail.retryAfterText,
          model: fullDetail.model || models[models.length - 1] || null,
        });
      }
      return null;
    }

    totalTokensUsed += stepOutcome.payload?.usageMetadata?.totalTokenCount || 0;
    const stepCandidate = stepOutcome.result;
    const stepModel = stepOutcome.model;

    const parts = stepCandidate.content.parts || [];
    const functionCalls = parts.filter((p) => p.functionCall && p.functionCall.name);

    if (functionCalls.length === 0) {
      if (finalToolName && step < effectiveMaxSteps - 1) {
        workingContents.push({ role: 'model', parts });
        workingContents.push({
          role: 'user',
          parts: [
            {
              text: `Bạn bắt buộc phải gọi hàm ${finalToolName} theo đúng schema JSON để trả kết quả cuối cùng.`,
            },
          ],
        });
        continue;
      }

      const text = parts
        .filter((p) => typeof p.text === 'string' && p.text.trim())
        .map((p) => p.text.trim())
        .join('\n')
        .trim();

      recordSuccess(purpose);
      await recordTokenUsage(purpose, totalTokensUsed);

      return {
        text,
        finalAnswerCall: null,
        model: stepModel,
        steps: step + 1,
        llmCalls: httpCalls,
        toolTrace,
        totalTokens: totalTokensUsed,
      };
    }

    const finalCalls = finalToolName
      ? functionCalls.filter((fc) => fc.functionCall.name === finalToolName)
      : [];
    const actionCalls = finalToolName
      ? functionCalls.filter((fc) => fc.functionCall.name !== finalToolName)
      : functionCalls;

    if (finalCalls.length > 0 && actionCalls.length === 0) {
      recordSuccess(purpose);
      await recordTokenUsage(purpose, totalTokensUsed);
      return {
        text: '',
        finalAnswerCall: {
          name: finalCalls[0].functionCall.name,
          args: finalCalls[0].functionCall.args,
        },
        model: stepModel,
        steps: step + 1,
        llmCalls: httpCalls,
        toolTrace,
        totalTokens: totalTokensUsed,
      };
    }

    // Append model's functionCall turn
    workingContents.push({
      role: 'model',
      parts,
    });

    const responseParts = [];
    for (const fcPart of actionCalls) {
      const fnName = fcPart.functionCall.name;
      const fnArgs = fcPart.functionCall.args || {};
      let toolResult;
      try {
        toolResult = await onToolCall(fnName, fnArgs);
      } catch (err) {
        toolResult = { error: err?.message || 'Tool execution failed', code: err?.code || 'TOOL_ERROR' };
      }
      toolTrace.push({ name: fnName, args: fnArgs, result: toolResult });
      responseParts.push({
        functionResponse: {
          name: fnName,
          response: { result: toolResult },
        },
      });
    }

    for (const ignoredFinal of finalCalls) {
      responseParts.push({
        functionResponse: {
          name: ignoredFinal.functionCall.name,
          response: {
            result: {
              accepted: false,
              code: 'DEFERRED_UNTIL_TOOL_RESULTS',
              message: 'Các tool dữ liệu vừa chạy xong. Hãy đọc dữ liệu vừa nhận và gọi lại final_answer.',
            },
          },
        },
      });
    }

    workingContents.push({
      role: 'user',
      parts: responseParts,
    });
  }

  recordSuccess(purpose);
  await recordTokenUsage(purpose, totalTokensUsed);
  return {
    text: '',
    model: 'tool-loop-limit',
    steps: effectiveMaxSteps,
    llmCalls: httpCalls,
    toolTrace,
    totalTokens: totalTokensUsed,
  };
}

/**
 * List available Gemini API models via ListModels endpoint (`v1beta/models`) with 30m cache.
 * Never guesses model names for embeddings or dynamic discovery.
 */
async function listAvailableModels({ forceRefresh = false, timeoutMs = 8000 } = {}) {
  if (!configService.aiProcessingEnabled) {
    return { ok: false, source: 'fallback_disabled', models: [] };
  }
  const apiKey = getEffectiveApiKey();
  if (!apiKey) {
    return { ok: false, source: 'fallback_no_key', models: [] };
  }

  const now = Date.now();
  if (!forceRefresh && Array.isArray(modelsListCache.data) && modelsListCache.expiresAt > now) {
    return { ok: true, source: 'cache', models: modelsListCache.data };
  }

  const controller = new AbortController();
  let didTimeout = false;
  const timeoutHandle = setTimeout(() => {
    didTimeout = true;
    controller.abort();
  }, timeoutMs);
  try {
    const res = await fetch('https://generativelanguage.googleapis.com/v1beta/models', {
      method: 'GET',
      headers: { 'x-goog-api-key': apiKey },
      signal: controller.signal,
    });
    clearTimeout(timeoutHandle);

    if (!res.ok) {
      const errTxt = await res.text().catch(() => '');
      const httpFailure = classifyHttpFailure(res.status, errTxt, res.headers);
      return {
        ok: false,
        source: httpFailure.source,
        failureDetail: normalizeFailureDetail(httpFailure, { source: httpFailure.source }),
        models: [],
      };
    }
    const payload = await res.json();
    const list = Array.isArray(payload?.models) ? payload.models : [];
    modelsListCache = {
      data: list,
      expiresAt: now + 30 * 60 * 1000,
    };
    return { ok: true, source: 'live', models: list };
  } catch (err) {
    clearTimeout(timeoutHandle);
    const caught = classifyCaughtError(err, { didTimeout });
    return {
      ok: false,
      source: caught.source,
      failureDetail: normalizeFailureDetail(caught, { source: caught.source }),
      models: [],
    };
  }
}

/**
 * Discover an available embedding model dynamically via ListModels (`embedContent` capability).
 */
async function discoverEmbeddingModel({ forceRefresh = false } = {}) {
  const configured = configService.chatEmbeddingModel;
  if (configured) {
    return { ok: true, model: configured.replace(/^models\//, ''), source: 'config' };
  }

  const listed = await listAvailableModels({ forceRefresh });
  if (!listed.ok) {
    return { ok: false, model: null, source: listed.source, failureDetail: listed.failureDetail || null };
  }

  const embedCandidates = listed.models
    .filter((m) => Array.isArray(m.supportedGenerationMethods) && m.supportedGenerationMethods.includes('embedContent'))
    .map((m) => String(m.name || '').replace(/^models\//, ''))
    .filter(Boolean);

  if (embedCandidates.length === 0) {
    return { ok: false, model: null, source: 'fallback_no_embedding_model' };
  }

  const preferred =
    embedCandidates.find((n) => n === 'gemini-embedding-001') ||
    embedCandidates.find((n) => n.includes('gemini-embedding')) ||
    embedCandidates[0];

  return { ok: true, model: preferred, source: listed.source, available: embedCandidates };
}

/**
 * Compute text embedding using separate `embedding` daily budget and circuit breaker.
 */
async function embedTextContent({ text, taskType = 'SEMANTIC_SIMILARITY', timeoutMs = 8000 } = {}) {
  const purpose = 'embedding';
  setLastFailure(purpose, null);
  lastStepsByPurpose[purpose] = 0;

  if (!configService.aiProcessingEnabled) {
    setLastFailure(purpose, 'fallback_disabled', null, { kind: 'budget', attempts: 0 });
    return { ok: false, vector: null, model: null, source: 'fallback_disabled' };
  }
  const apiKey = getEffectiveApiKey();
  if (!apiKey) {
    setLastFailure(purpose, 'fallback_no_key', null, { kind: 'budget', attempts: 0 });
    return { ok: false, vector: null, model: null, source: 'fallback_no_key' };
  }
  if (isCircuitOpen(purpose)) {
    setLastFailure(purpose, 'fallback_circuit', null, { kind: 'circuit', attempts: 0 });
    return { ok: false, vector: null, model: null, source: 'fallback_circuit' };
  }

  const modelInfo = await discoverEmbeddingModel();
  if (!modelInfo.ok || !modelInfo.model) {
    const modelSrc = modelInfo.source || 'fallback_unavailable';
    setLastFailure(purpose, modelSrc, modelInfo.failureDetail?.retryAfterText || null, modelInfo.failureDetail || null);
    return { ok: false, vector: null, model: null, source: modelSrc };
  }

  const budgetRes = await consumeDailyBudgetWithStatus(purpose, resolveDailyBudgetForPurpose(purpose));
  if (!budgetRes.allowed) {
    const isCheckErr = budgetRes.reason === 'budget_check_error';
    const budgetSource = isCheckErr ? 'fallback_budget_check_error' : 'fallback_budget';
    const budgetKind = isCheckErr ? 'budget_check_error' : 'budget';
    setLastFailure(purpose, budgetSource, null, {
      kind: budgetKind,
      model: modelInfo.model,
      attempts: 0,
      ...(isCheckErr
        ? {
            errorName: budgetRes.errorName,
            errorLine: budgetRes.errorLine,
            budgetCheckAttempts: budgetRes.budgetCheckAttempts,
          }
        : {}),
    });
    await recordFallbackEvent({
      purpose,
      source: budgetSource,
      model: modelInfo.model,
      ...(isCheckErr
        ? {
            errorName: budgetRes.errorName,
            errorLine: budgetRes.errorLine,
            budgetCheckAttempts: budgetRes.budgetCheckAttempts,
          }
        : {}),
    });
    return { ok: false, vector: null, model: modelInfo.model, source: budgetSource };
  }

  const cleanText = String(text || '').trim().slice(0, 1000);
  if (!cleanText) {
    return { ok: false, vector: null, model: modelInfo.model, source: 'empty_input' };
  }

  const controller = new AbortController();
  let didTimeout = false;
  const timeoutHandle = setTimeout(() => {
    didTimeout = true;
    controller.abort();
  }, timeoutMs);
  const startMs = Date.now();
  try {
    const endpoint = `https://generativelanguage.googleapis.com/v1beta/models/${modelInfo.model}:embedContent`;
    const body = {
      model: `models/${modelInfo.model}`,
      content: { parts: [{ text: cleanText }] },
    };
    if (taskType) body.taskType = taskType;

    const res = await fetch(endpoint, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-goog-api-key': apiKey,
      },
      body: JSON.stringify(body),
      signal: controller.signal,
    });
    clearTimeout(timeoutHandle);
    const latency = Math.max(0, Date.now() - startMs);

    if (!res.ok) {
      const errTxt = await res.text().catch(() => '');
      const httpFailure = classifyHttpFailure(res.status, errTxt, res.headers);
      const detail = { ...httpFailure, model: modelInfo.model, attempts: 1, attemptLatenciesMs: [latency] };
      recordFailure(purpose);
      setLastFailure(purpose, httpFailure.source, httpFailure.retryAfterText, detail);
      if (['fallback_quota_daily', 'fallback_quota_rpm'].includes(httpFailure.source)) {
        await recordFallbackEvent({
          purpose,
          source: httpFailure.source,
          retryAfterText: httpFailure.retryAfterText,
          model: modelInfo.model,
        });
      }
      return { ok: false, vector: null, model: modelInfo.model, source: httpFailure.source };
    }

    const payload = await res.json();
    const values = payload?.embedding?.values;
    if (!Array.isArray(values) || values.length === 0) {
      recordFailure(purpose);
      setLastFailure(purpose, 'fallback_unavailable', null, {
        kind: 'schema',
        model: modelInfo.model,
        attempts: 1,
        attemptLatenciesMs: [latency],
      });
      return { ok: false, vector: null, model: modelInfo.model, source: 'fallback_unavailable' };
    }

    recordSuccess(purpose);
    return { ok: true, vector: values, model: modelInfo.model, source: 'live' };
  } catch (err) {
    clearTimeout(timeoutHandle);
    const latency = Math.max(0, Date.now() - startMs);
    const caught = classifyCaughtError(err, { didTimeout });
    recordFailure(purpose);
    setLastFailure(purpose, caught.source, null, {
      ...caught,
      model: modelInfo.model,
      attempts: 1,
      attemptLatenciesMs: [latency],
    });
    return { ok: false, vector: null, model: modelInfo.model, source: caught.source };
  }
}

module.exports = {
  generateStructured,
  generateStructuredWithOutcome,
  generateWithTools,
  listAvailableModels,
  discoverEmbeddingModel,
  embedTextContent,
  resetModelsCache,
  consumeDailyBudget,
  consumeDailyBudgetWithStatus,
  resolveDailyBudgetForPurpose,
  getClinicTodayKey,
  recordFallbackEvent,
  circuitBreakers,
  setTestToolRunner,
  setEvalKeyMode,
  setUsageNamespace,
  getUsageNamespace,
  setEvalRetryPolicy,
  getEvalRetryPolicy,
  getLastGeminiFailureSource,
  getLastGeminiFailureDetails,
  getLastGeminiSteps,
  classify429Quota,
  classifyHttpFailure,
  classifyCaughtError,
  parseGoogleErrorInfo,
  extractSafeErrorLine,
  normalizeFailureDetail,
};

