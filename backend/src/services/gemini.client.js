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
// Last failure reason per purpose so orchestrator can show friendly quota/overload fallback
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

function setLastFailure(purpose, source, retryAfterText = null) {
  lastFailureSourceByPurpose[purpose] = source;
  lastFailureDetailsByPurpose[purpose] = source
    ? {
        source,
        retryAfterText: retryAfterText || null,
        namespace: getUsageNamespace(),
      }
    : null;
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

function classify429Quota(errorText = '') {
  const txt = String(errorText || '');
  const isDaily =
    /PerDay|requests per day|GenerateRequestsPerDay|Please retry in \d+h/i.test(txt) ||
    /"retryDelay"\s*:\s*"\d{4,}s"/i.test(txt);
  const retryMatch = /Please retry in ([^\s."\\]+)/i.exec(txt);
  return {
    isDaily,
    source: isDaily ? 'fallback_quota_daily' : 'fallback_quota_rpm',
    retryAfterText: retryMatch ? retryMatch[1] : null,
  };
}

function getClinicTodayKey() {
  return toClinicDateString(clock.now(), configService.clinicTimeZone || 'Asia/Ho_Chi_Minh');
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

/**
 * Atomic Mongo Daily Budget Consumption
 * @param {string} purpose - 'triage' | 'intake_summary'
 * @param {number} maxDailyBudget
 * @returns {Promise<boolean>} - true if under budget and incremented; false if budget exceeded
 */
async function consumeDailyBudget(purpose, maxDailyBudget) {
  const todayStr = getClinicTodayKey(); // "YYYY-MM-DD" in clinic timezone
  const { namespace, scopedPurpose, key } = resolveScopedUsageKey(purpose, todayStr);
  const limit = Number(maxDailyBudget || 0);
  if (limit <= 0) return false;

  try {
    // 1. Atomic conditional increment if existing doc is strictly under budget
    const incExisting = await AiUsage.findOneAndUpdate(
      { key, count: { $lt: limit } },
      { $inc: { count: 1 } },
      { returnDocument: 'after' },
    );
    if (incExisting) return true;

    // 2. Check if document already exists at/above limit without relying on E11000 upsert failure
    const existing = await AiUsage.findOne({ key }).select('count').lean();
    if (existing) {
      if (existing.count < limit) {
        const retryInc = await AiUsage.findOneAndUpdate(
          { key, count: { $lt: limit } },
          { $inc: { count: 1 } },
          { returnDocument: 'after' },
        );
        return Boolean(retryInc);
      }
      logger.warn(
        { namespace, purpose: scopedPurpose, todayStr, maxDailyBudget: limit },
        '[gemini.client] Daily AI budget exhausted',
      );
      return false;
    }

    // 3. First call of the day: create atomically (handles concurrent first-insert race cleanly)
    try {
      await AiUsage.create({ key, namespace, purpose: scopedPurpose, date: todayStr, count: 1 });
      return true;
    } catch (insertErr) {
      if (insertErr?.code === 11000) {
        const raced = await AiUsage.findOneAndUpdate(
          { key, count: { $lt: limit } },
          { $inc: { count: 1 } },
          { returnDocument: 'after' },
        );
        return Boolean(raced);
      }
      throw insertErr;
    }
  } catch (err) {
    logger.warn({ err: err.message, purpose: scopedPurpose }, '[gemini.client] Daily budget check exception');
    return false;
  }
}

/**
 * Record distinct fallback event counters (app budget vs Google daily 429 vs Google RPM 429) and structured logs.
 */
async function recordFallbackEvent({ purpose, source, retryAfterText = null, model = null } = {}) {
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

/**
 * Unified Structured Gemini caller with multi-model fallback, timeouts, budget & circuit breaker.
 *
 * @param {object} params
 * @param {'triage'|'intake_summary'} params.purpose
 * @param {string} [params.systemInstruction]
 * @param {Array<{role: string, parts: Array<{text: string}>}>} params.contents
 * @param {object} [params.responseSchema] - Optional Gemini responseSchema for structured JSON
 * @param {import('zod').ZodSchema} [params.zodSchema] - Required validator for LLM output
 * @param {number} [params.maxOutputTokens=600]
 * @param {number} [params.temperature=0.1]
 * @param {number} [params.timeoutMs=10000]
 * @returns {Promise<{ data: any, model: string, usageMetadata?: object } | null>}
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
}) {
  setLastFailure(purpose, null);

  // Check AI processing feature flag
  if (!configService.aiProcessingEnabled) {
    logger.info({ purpose }, '[gemini.client] AI processing disabled by config');
    setLastFailure(purpose, 'fallback_disabled');
    return { ok: false, data: null, source: 'fallback_disabled', model: null };
  }

  const apiKey = getEffectiveApiKey();
  if (!apiKey) {
    logger.info({ purpose }, '[gemini.client] No GEMINI_API_KEY configured');
    setLastFailure(purpose, 'fallback_no_key');
    return { ok: false, data: null, source: 'fallback_no_key', model: null };
  }

  if (isCircuitOpen(purpose)) {
    logger.warn({ purpose }, '[gemini.client] Circuit breaker active, skipping Gemini call');
    setLastFailure(purpose, 'fallback_circuit');
    return { ok: false, data: null, source: 'fallback_circuit', model: null };
  }

  // Budget cap per actual Gemini HTTP call
  const maxBudget = purpose === 'intake_summary'
    ? configService.intakeSummaryDailyBudget
    : configService.chatDailyBudget;

  const effectiveTimeout = timeoutMs || (purpose === 'intake_summary' ? 20000 : 10000);
  const maxCallsPerMsg = Math.max(1, configService.chatMaxLlmCallsPerMessage || 2);
  const configuredModels = configService.geminiModels || ['gemini-3.5-flash-lite', 'gemini-3.5-flash'];
  const models = configuredModels.slice(0, maxCallsPerMsg);
  let hadBudgetFailure = false;
  let lastQuotaSource = null;
  let lastRetryAfter = null;

  // Try models in order (at most maxCallsPerMsg calls per user message)
  for (const model of models) {
    const budgetOk = await consumeDailyBudget(purpose, maxBudget);
    if (!budgetOk) {
      hadBudgetFailure = true;
      setLastFailure(purpose, 'fallback_budget');
      await recordFallbackEvent({ purpose, source: 'fallback_budget', model });
      return { ok: false, data: null, source: 'fallback_budget', model: null };
    }

    const controller = new AbortController();
    const timeoutHandle = setTimeout(() => controller.abort(), effectiveTimeout);

    try {
      const endpoint = `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`;

      const requestBody = {
        contents,
        generationConfig: {
          temperature,
          maxOutputTokens,
          responseMimeType: 'application/json',
        },
      };

      if (responseSchema) {
        requestBody.generationConfig.responseSchema = responseSchema;
      }

      if (systemInstruction) {
        requestBody.systemInstruction = {
          parts: [{ text: systemInstruction }],
        };
      }

      const res = await fetch(endpoint, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-goog-api-key': apiKey,
        },
        body: JSON.stringify(requestBody),
        signal: controller.signal,
      });

      clearTimeout(timeoutHandle);

      // Handle failover status codes: 404 (model removed/unknown), 429 (rate-limit/quota), 5xx (server error)
      if (res.status === 404 || res.status === 429 || res.status >= 500) {
        const errorText = await res.text().catch(() => '');
        if (res.status === 429) {
          const q = classify429Quota(errorText);
          lastQuotaSource = q.source;
          if (q.retryAfterText) lastRetryAfter = q.retryAfterText;
        }
        logger.warn(
          { model, status: res.status, quotaSource: res.status === 429 ? lastQuotaSource : null, errorText: errorText.slice(0, 200) },
          '[gemini.client] Model returned failover status, trying next candidate',
        );
        continue;
      }

      if (!res.ok) {
        const errorText = await res.text().catch(() => '');
        logger.error({ model, status: res.status, errorText }, '[gemini.client] Gemini request failed');
        recordFailure(purpose);
        return { ok: false, data: null, source: 'fallback_error', model };
      }

      const payload = await res.json();

      // Check prompt feedback blockReason
      if (payload?.promptFeedback?.blockReason) {
        logger.warn({ blockReason: payload.promptFeedback.blockReason }, '[gemini.client] Prompt blocked by safety');
        return { ok: false, data: null, source: 'fallback_error', model };
      }

      const candidate = payload?.candidates?.[0];
      const finishReason = candidate?.finishReason;

      // SAFETY, RECITATION, MAX_TOKENS without complete object are considered errors
      if (finishReason && finishReason !== 'STOP') {
        logger.warn({ finishReason }, '[gemini.client] Candidate finished with non-STOP status');
        return { ok: false, data: null, source: 'fallback_error', model };
      }

      const rawText = candidate?.content?.parts?.[0]?.text;
      if (!rawText) {
        logger.warn({ model }, '[gemini.client] Empty candidate text from Gemini');
        continue;
      }

      // Parse JSON
      let parsedJson;
      try {
        parsedJson = JSON.parse(rawText.trim());
      } catch (parseErr) {
        logger.warn({ parseErr: parseErr.message, rawText: rawText.slice(0, 150) }, '[gemini.client] JSON parse failed');
        return { ok: false, data: null, source: 'fallback_error', model };
      }

      // Schema validation via Zod
      if (zodSchema) {
        const validation = zodSchema.safeParse(parsedJson);
        if (!validation.success) {
          logger.warn(
            { errors: validation.error.issues, parsedJson },
            '[gemini.client] Zod schema validation failed for LLM response',
          );
          return { ok: false, data: null, source: 'fallback_error', model };
        }
        parsedJson = validation.data;
      }

      // Record successful usage
      recordSuccess(purpose);
      const totalTokens = payload?.usageMetadata?.totalTokenCount || 0;
      await recordTokenUsage(purpose, totalTokens);

      logger.info(
        {
          purpose,
          model,
          promptTokens: payload?.usageMetadata?.promptTokenCount,
          candidatesTokens: payload?.usageMetadata?.candidatesTokenCount,
          totalTokens,
        },
        '[gemini.client] Call completed successfully',
      );

      return {
        ok: true,
        source: 'live',
        data: parsedJson,
        model,
        usageMetadata: payload?.usageMetadata,
      };
    } catch (err) {
      clearTimeout(timeoutHandle);
      if (err.name === 'AbortError') {
        logger.warn({ model, timeoutMs: effectiveTimeout }, '[gemini.client] Request aborted due to timeout');
      } else {
        logger.warn({ model, err: err.message }, '[gemini.client] Error calling model');
      }
      // Continue to next model if available
    }
  }

  // All models exhausted
  recordFailure(purpose);
  const finalSource = hadBudgetFailure ? 'fallback_budget' : (lastQuotaSource || 'fallback_error');
  setLastFailure(purpose, finalSource, lastRetryAfter);
  if (['fallback_quota_daily', 'fallback_quota_rpm'].includes(finalSource)) {
    await recordFallbackEvent({
      purpose,
      source: finalSource,
      retryAfterText: lastRetryAfter,
      model: models[models.length - 1] || null,
    });
  }
  return {
    ok: false,
    data: null,
    source: finalSource,
    retryAfterText: lastRetryAfter,
    model: null,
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
}) {
  setLastFailure(purpose, null);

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
    setLastFailure(purpose, 'fallback_disabled');
    return null;
  }

  const apiKey = getEffectiveApiKey();
  if (!apiKey) {
    logger.info({ purpose }, '[gemini.client] No GEMINI_API_KEY configured');
    setLastFailure(purpose, 'fallback_no_key');
    return null;
  }

  if (isCircuitOpen(purpose)) {
    logger.warn({ purpose }, '[gemini.client] Circuit breaker active, skipping tool-calling loop');
    setLastFailure(purpose, 'fallback_circuit');
    return null;
  }

  const maxBudget = purpose === 'receptionist'
    ? configService.aiReceptionistDailyBudget
    : configService.chatDailyBudget;

  const configuredMaxSteps = maxSteps ?? configService.chatMaxLlmCallsPerMessage ?? 2;
  const models = configService.geminiModels || ['gemini-3.5-flash-lite', 'gemini-3.5-flash'];
  const workingContents = Array.isArray(contents) ? [...contents] : [];
  const toolTrace = [];
  let totalTokensUsed = 0;
  let httpCalls = 0;
  const effectiveMaxSteps = Math.min(Math.max(1, Number(configuredMaxSteps) || 2), 4);
  const resolvedFinalMode = finalAnswerMode === 'two_step' ? 'two_step' : 'any';
  let lastQuotaSource = null;
  let lastRetryAfterText = null;

  for (let step = 0; step < effectiveMaxSteps; step += 1) {
    let stepCandidate = null;
    let stepModel = null;

    for (const model of models) {
      // Count every actual HTTP call to Gemini against daily budget
      const budgetOk = await consumeDailyBudget(purpose, maxBudget);
      if (!budgetOk) {
        setLastFailure(purpose, 'fallback_budget');
        await recordFallbackEvent({ purpose, source: 'fallback_budget', model });
        if (step === 0) return null;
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

      const controller = new AbortController();
      const timeoutHandle = setTimeout(() => controller.abort(), timeoutMs);
      try {
        httpCalls += 1;
        const endpoint = `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`;
        const requestBody = {
          contents: workingContents,
          generationConfig: {
            temperature,
            maxOutputTokens,
          },
        };
        const shouldForceFinal = Boolean(finalToolName) && (effectiveMaxSteps === 1 || step === effectiveMaxSteps - 1);
        const finalDecl = finalToolName ? tools.find((t) => t.name === finalToolName) : null;
        const isTwoStepFinal = shouldForceFinal && resolvedFinalMode === 'two_step' && Boolean(finalDecl);

        if (systemInstruction) {
          const stepInstruction = isTwoStepFinal
            ? `${systemInstruction}\n\n[BƯỚC CUỐI]: Chỉ được gọi hàm \`${finalToolName}\` theo đúng schema JSON để trả kết quả cuối cùng.`
            : systemInstruction;
          requestBody.systemInstruction = { parts: [{ text: stepInstruction }] };
        }
        if (Array.isArray(tools) && tools.length > 0) {
          if (isTwoStepFinal) {
            // two_step mode avoids mode=ANY + allowedFunctionNames while narrowing declaration to final_answer
            requestBody.tools = [{ functionDeclarations: [finalDecl] }];
            requestBody.toolConfig = {
              functionCallingConfig: { mode: 'AUTO' },
            };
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

        // Defensive fallback if an upstream endpoint rejects `mode: ANY` + `allowedFunctionNames`
        if (
          res.status === 400 &&
          finalToolName &&
          requestBody.toolConfig?.functionCallingConfig?.allowedFunctionNames &&
          (await consumeDailyBudget(purpose, maxBudget))
        ) {
          const finalDecl = tools.find((t) => t.name === finalToolName);
          if (finalDecl) {
            const fallbackBody = {
              ...requestBody,
              tools: [{ functionDeclarations: [finalDecl] }],
              toolConfig: { functionCallingConfig: { mode: 'ANY' } },
            };
            const fbCtrl = new AbortController();
            const fbTimer = setTimeout(() => fbCtrl.abort(), timeoutMs);
            try {
              httpCalls += 1;
              res = await fetch(endpoint, {
                method: 'POST',
                headers: {
                  'Content-Type': 'application/json',
                  'x-goog-api-key': apiKey,
                },
                body: JSON.stringify(fallbackBody),
                signal: fbCtrl.signal,
              });
            } finally {
              clearTimeout(fbTimer);
            }
          }
        }

        // Retry once cleanly on transient 503 UNAVAILABLE spikes in live mode
        if (res.status === 503 && process.env.NODE_ENV !== 'test') {
          await new Promise((r) => setTimeout(r, 900));
          const retryCtrl = new AbortController();
          const retryTimer = setTimeout(() => retryCtrl.abort(), timeoutMs);
          try {
            httpCalls += 1;
            res = await fetch(endpoint, {
              method: 'POST',
              headers: {
                'Content-Type': 'application/json',
                'x-goog-api-key': apiKey,
              },
              body: JSON.stringify(requestBody),
              signal: retryCtrl.signal,
            });
          } finally {
            clearTimeout(retryTimer);
          }
        }

        if (res.status === 404 || res.status === 429 || res.status >= 500) {
          if (res.status === 429) {
            const errTxt = await res.text().catch(() => '');
            const q = classify429Quota(errTxt);
            lastQuotaSource = q.source;
            if (q.retryAfterText) lastRetryAfterText = q.retryAfterText;
          }
          continue;
        }
        if (!res.ok) {
          recordFailure(purpose);
          setLastFailure(purpose, 'fallback_error');
          return null;
        }

        const payload = await res.json();
        if (payload?.promptFeedback?.blockReason) {
          setLastFailure(purpose, 'fallback_error');
          return null;
        }
        const cand = payload?.candidates?.[0];
        if (!cand || !cand.content || !Array.isArray(cand.content.parts)) {
          continue;
        }
        totalTokensUsed += payload?.usageMetadata?.totalTokenCount || 0;
        stepCandidate = cand;
        stepModel = model;
        break;
      } catch {
        clearTimeout(timeoutHandle);
      }
    }

    if (!stepCandidate) {
      recordFailure(purpose);
      const failureSource = lastQuotaSource || 'fallback_error';
      setLastFailure(purpose, failureSource, lastRetryAfterText);
      if (['fallback_quota_daily', 'fallback_quota_rpm'].includes(failureSource)) {
        await recordFallbackEvent({
          purpose,
          source: failureSource,
          retryAfterText: lastRetryAfterText,
          model: models[models.length - 1] || null,
        });
      }
      return null;
    }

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
  const timeoutHandle = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch('https://generativelanguage.googleapis.com/v1beta/models', {
      method: 'GET',
      headers: { 'x-goog-api-key': apiKey },
      signal: controller.signal,
    });
    clearTimeout(timeoutHandle);

    if (!res.ok) {
      return {
        ok: false,
        source: res.status === 429 ? classify429Quota(await res.text().catch(() => '')).source : 'fallback_error',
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
  } catch {
    clearTimeout(timeoutHandle);
    return { ok: false, source: 'fallback_error', models: [] };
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
    return { ok: false, model: null, source: listed.source };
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

  if (!configService.aiProcessingEnabled) {
    setLastFailure(purpose, 'fallback_disabled');
    return { ok: false, vector: null, model: null, source: 'fallback_disabled' };
  }
  const apiKey = getEffectiveApiKey();
  if (!apiKey) {
    setLastFailure(purpose, 'fallback_no_key');
    return { ok: false, vector: null, model: null, source: 'fallback_no_key' };
  }
  if (isCircuitOpen(purpose)) {
    setLastFailure(purpose, 'fallback_circuit');
    return { ok: false, vector: null, model: null, source: 'fallback_circuit' };
  }

  const modelInfo = await discoverEmbeddingModel();
  if (!modelInfo.ok || !modelInfo.model) {
    const modelSrc = modelInfo.source || 'fallback_error';
    setLastFailure(purpose, modelSrc);
    return { ok: false, vector: null, model: null, source: modelSrc };
  }

  const budgetOk = await consumeDailyBudget(purpose, configService.embeddingDailyBudget);
  if (!budgetOk) {
    setLastFailure(purpose, 'fallback_budget');
    await recordFallbackEvent({ purpose, source: 'fallback_budget', model: modelInfo.model });
    return { ok: false, vector: null, model: modelInfo.model, source: 'fallback_budget' };
  }

  const cleanText = String(text || '').trim().slice(0, 1000);
  if (!cleanText) {
    return { ok: false, vector: null, model: modelInfo.model, source: 'empty_input' };
  }

  const controller = new AbortController();
  const timeoutHandle = setTimeout(() => controller.abort(), timeoutMs);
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

    if (!res.ok) {
      const errTxt = await res.text().catch(() => '');
      const quota = res.status === 429 ? classify429Quota(errTxt) : null;
      const src = quota ? quota.source : 'fallback_error';
      recordFailure(purpose);
      setLastFailure(purpose, src, quota?.retryAfterText || null);
      if (['fallback_quota_daily', 'fallback_quota_rpm'].includes(src)) {
        await recordFallbackEvent({
          purpose,
          source: src,
          retryAfterText: quota?.retryAfterText || null,
          model: modelInfo.model,
        });
      }
      return { ok: false, vector: null, model: modelInfo.model, source: src };
    }

    const payload = await res.json();
    const values = payload?.embedding?.values;
    if (!Array.isArray(values) || values.length === 0) {
      recordFailure(purpose);
      setLastFailure(purpose, 'fallback_error');
      return { ok: false, vector: null, model: modelInfo.model, source: 'fallback_error' };
    }

    recordSuccess(purpose);
    return { ok: true, vector: values, model: modelInfo.model, source: 'live' };
  } catch {
    clearTimeout(timeoutHandle);
    recordFailure(purpose);
    setLastFailure(purpose, 'fallback_error');
    return { ok: false, vector: null, model: modelInfo.model, source: 'fallback_error' };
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
  recordFallbackEvent,
  circuitBreakers,
  setTestToolRunner,
  setEvalKeyMode,
  setUsageNamespace,
  getUsageNamespace,
  getLastGeminiFailureSource,
  getLastGeminiFailureDetails,
  classify429Quota,
};

