const { describe, it, before, after, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const mongoose = require('mongoose');

const { Specialty, AiUsage, ChatSession } = require('../src/models');
const { invalidateSpecialtiesCache } = require('../src/services/geminiTriage.service');
const { circuitBreakers, setTestToolRunner, setEvalRetryPolicy, setUsageNamespace } = require('../src/services/gemini.client');
const { processChatMessage } = require('../src/services/chatbot.service');
const logger = require('../src/utils/logger');
const {
  UNSAFE_SCHEMA_VALUE_PLACEHOLDER,
  sanitizeInvalidSchemaIntent,
  sanitizeSchemaScopeValue,
  formatSchemaViolationIssues,
  FINAL_ANSWER_SCHEMA,
} = require('../src/services/aiReceptionist/finalAnswer.service');
const { evaluateScopeDataset } = require('../scripts/eval-scope');

const realFetch = global.fetch;

function buildMockFinalAnswerFetch(args) {
  return async () => ({
    ok: true,
    status: 200,
    json: async () => ({
      candidates: [
        {
          finishReason: 'STOP',
          content: {
            parts: [{ functionCall: { name: 'final_answer', args } }],
          },
        },
      ],
      usageMetadata: { promptTokenCount: 10, candidatesTokenCount: 10, totalTokenCount: 20 },
    }),
  });
}

describe('Schema violation invalid intent & scope logging/reporting (offline mock)', () => {
  const prevAi = process.env.AI_PROCESSING_ENABLED;
  const prevLlmFirst = process.env.CHAT_LLM_FIRST;
  const prevApiKey = process.env.GEMINI_API_KEY;
  const prevApiKeyEval = process.env.GEMINI_API_KEY_EVAL;
  const prevModels = process.env.GEMINI_MODELS;
  const prevPace = process.env.EVAL_LIVE_PACE_MS;

  before(async () => {
    await mongoose.connect(process.env.MONGO_URI);
    await Promise.all([Specialty.deleteMany({}), AiUsage.deleteMany({}), ChatSession.deleteMany({})]);
    await Specialty.insertMany([
      { id: 1, name: 'Nội tổng quát', description: 'Khám tổng quát', triageHints: ['sốt', 'ho'], isEnable: true },
    ]);
    invalidateSpecialtiesCache();
  });

  beforeEach(async () => {
    global.fetch = realFetch;
    setTestToolRunner(null);
    setEvalRetryPolicy(null);
    setUsageNamespace(null);
    process.env.AI_PROCESSING_ENABLED = 'true';
    process.env.CHAT_LLM_FIRST = 'true';
    process.env.GEMINI_API_KEY = 'schema-violation-dummy-key';
    process.env.GEMINI_API_KEY_EVAL = 'schema-violation-eval-dummy-key';
    process.env.GEMINI_MODELS = 'gemini-3.5-flash-lite';
    process.env.EVAL_LIVE_PACE_MS = '0';
    for (const k of Object.keys(circuitBreakers)) {
      circuitBreakers[k].failures = 0;
      circuitBreakers[k].isOpen = false;
    }
    await Promise.all([AiUsage.deleteMany({}), ChatSession.deleteMany({})]);
  });

  after(async () => {
    global.fetch = realFetch;
    setTestToolRunner(null);
    setEvalRetryPolicy(null);
    setUsageNamespace(null);
    if (prevAi === undefined) delete process.env.AI_PROCESSING_ENABLED;
    else process.env.AI_PROCESSING_ENABLED = prevAi;
    if (prevLlmFirst === undefined) delete process.env.CHAT_LLM_FIRST;
    else process.env.CHAT_LLM_FIRST = prevLlmFirst;
    if (prevApiKey === undefined) delete process.env.GEMINI_API_KEY;
    else process.env.GEMINI_API_KEY = prevApiKey;
    if (prevApiKeyEval === undefined) delete process.env.GEMINI_API_KEY_EVAL;
    else process.env.GEMINI_API_KEY_EVAL = prevApiKeyEval;
    if (prevModels === undefined) delete process.env.GEMINI_MODELS;
    else process.env.GEMINI_MODELS = prevModels;
    if (prevPace === undefined) delete process.env.EVAL_LIVE_PACE_MS;
    else process.env.EVAL_LIVE_PACE_MS = prevPace;

    await Promise.all([Specialty.deleteMany({}), AiUsage.deleteMany({}), ChatSession.deleteMany({})]);
    await mongoose.disconnect();
  });

  it('1. sanitizeInvalidSchemaIntent enforces <=40 chars and ^[a-z_]{1,40}$, returning "<không an toàn>" otherwise', () => {
    assert.equal(sanitizeInvalidSchemaIntent('small_talk'), 'small_talk');
    assert.equal(sanitizeInvalidSchemaIntent('other'), 'other');
    assert.equal(sanitizeInvalidSchemaIntent('greeting_short'), 'greeting_short');

    // >40 chars snake_case -> truncated to 40 chars and accepted
    const longValid = 'very_long_snake_case_intent_name_exceeding_forty_characters';
    const sanitizedLong = sanitizeInvalidSchemaIntent(longValid);
    assert.equal(sanitizedLong.length, 40);
    assert.equal(sanitizedLong, longValid.slice(0, 40));

    // Unsafe patterns -> "<không an toàn>"
    const unsafeInputs = [
      '',
      'SmallTalk',
      'small talk',
      'intent_123',
      'other; DROP TABLE users',
      '0912345678',
      'chào_bạn',
      'intent-with-dash',
      'line1\nline2',
      null,
      undefined,
      42,
      { nested: true },
    ];
    for (const bad of unsafeInputs) {
      assert.equal(
        sanitizeInvalidSchemaIntent(bad),
        UNSAFE_SCHEMA_VALUE_PLACEHOLDER,
        `Expected "<không an toàn>" for ${JSON.stringify(bad)}`,
      );
    }

    assert.equal(sanitizeSchemaScopeValue('unclear'), 'unclear');
    assert.equal(sanitizeSchemaScopeValue(undefined), null);
    assert.equal(sanitizeSchemaScopeValue('BAD SCOPE!'), UNSAFE_SCHEMA_VALUE_PLACEHOLDER);

    // Confirm FINAL_ANSWER_SCHEMA still strictly rejects invalid intent (no auto-normalization yet)
    const parsed = FINAL_ANSWER_SCHEMA.safeParse({
      scope: 'unclear',
      intent: 'small_talk',
      offTopicPartPresent: false,
    });
    assert.equal(parsed.success, false);
    const formatted = formatSchemaViolationIssues(parsed.error, {
      scope: 'unclear',
      intent: 'small_talk',
      offTopicPartPresent: false,
    });
    assert.equal(formatted.invalidIntent, 'small_talk');
    assert.equal(formatted.schemaScope, 'unclear');
    assert.equal(formatted.fields[0].path, 'intent');
    assert.equal(formatted.fields[0].received, 'small_talk');
    assert.equal(formatted.fields[0].scope, 'unclear');
  });

  it('2. Orchestrator logs and attaches sanitized invalidIntent + schemaScope (safe vs "<không an toàn>") without leaking raw unsafe strings', async () => {
    const warnEvents = [];
    const origWarn = logger.warn;
    logger.warn = (obj, msg) => {
      warnEvents.push({ obj, msg });
    };

    try {
      // 2a. Valid snake_case invalid intent with scope="unclear"
      global.fetch = buildMockFinalAnswerFetch({
        scope: 'unclear',
        intent: 'small_talk',
        offTopicPartPresent: false,
      });
      const resSafe = await processChatMessage({
        message: 'ừm rồi sao nữa bạn ơi',
        sessionId: 'sv-safe-intent',
      });
      assert.equal(resSafe._scopeMeta?.schemaViolation, true);
      assert.equal(resSafe._scopeMeta?.schemaViolationInvalidIntent, 'small_talk');
      assert.equal(resSafe._scopeMeta?.schemaViolationScope, 'unclear');
      assert.equal(resSafe.metadata?.schemaViolationInvalidIntent, 'small_talk');
      assert.equal(resSafe.metadata?.schemaViolationScope, 'unclear');
      assert.equal(resSafe._scopeMeta?.schemaViolationFields[0]?.received, 'small_talk');
      assert.equal(resSafe._scopeMeta?.schemaViolationFields[0]?.scope, 'unclear');

      const safeWarn = warnEvents.find((e) => String(e.msg || '').includes('final_answer schema missing/invalid'));
      assert.ok(safeWarn, 'Expected logger.warn on schema violation');
      assert.equal(safeWarn.obj.invalidIntent, 'small_talk');
      assert.equal(safeWarn.obj.schemaScope, 'unclear');

      // 2b. Unsafe intent containing PII / spaces / punctuation -> logged as "<không an toàn>"
      warnEvents.length = 0;
      const unsafeRaw = 'SensitiveUser 0912345678 DROP TABLE';
      global.fetch = buildMockFinalAnswerFetch({
        scope: 'unclear',
        intent: unsafeRaw,
        offTopicPartPresent: false,
      });
      const resUnsafe = await processChatMessage({
        message: 'ơ vậy à bạn',
        sessionId: 'sv-unsafe-intent',
      });
      assert.equal(resUnsafe._scopeMeta?.schemaViolation, true);
      assert.equal(resUnsafe._scopeMeta?.schemaViolationInvalidIntent, '<không an toàn>');
      assert.equal(resUnsafe._scopeMeta?.schemaViolationScope, 'unclear');
      assert.ok(!JSON.stringify(resUnsafe._scopeMeta).includes('0912345678'));
      assert.ok(!JSON.stringify(resUnsafe.metadata).includes('SensitiveUser'));

      const unsafeWarn = warnEvents.find((e) => String(e.msg || '').includes('final_answer schema missing/invalid'));
      assert.ok(unsafeWarn);
      assert.equal(unsafeWarn.obj.invalidIntent, '<không an toàn>');
      assert.equal(unsafeWarn.obj.schemaScope, 'unclear');
      assert.ok(!JSON.stringify(unsafeWarn).includes('0912345678'));
    } finally {
      logger.warn = origWarn;
    }
  });

  it('3. eval-scope runner records schemaViolationInvalidIntent & schemaViolationScope in JSON report and console/log output', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'eval-sv-intent-'));
    const logPath = path.join(tmpDir, 'eval.log');
    try {
      let callCount = 0;
      global.fetch = async () => {
        callCount += 1;
        if (callCount === 1) {
          return buildMockFinalAnswerFetch({
            scope: 'unclear',
            intent: 'other_chitchat',
            offTopicPartPresent: false,
          })();
        }
        return buildMockFinalAnswerFetch({
          scope: 'unclear',
          intent: 'Unsafe Intent! 999',
          offTopicPartPresent: false,
        })();
      };

      const summary = await evaluateScopeDataset({
        mode: 'live',
        datasetName: 'sv-intent-test',
        silent: true,
        allowDirty: true,
        checkpointDir: tmpDir,
        logFile: logPath,
        cases: [
          { id: 'sv-1', category: 'unclear', expectedScope: 'UNCLEAR', query: 'ừm sao vậy nhỉ' },
          { id: 'sv-2', category: 'unclear', expectedScope: 'UNCLEAR', query: 'à vậy luôn ha' },
        ],
      });

      assert.equal(summary.schemaViolationCount, 2);
      assert.equal(summary.schemaViolationDetails.length, 2);
      assert.equal(summary.schemaViolationDetails[0].invalidIntent, 'other_chitchat');
      assert.equal(summary.schemaViolationDetails[0].scope, 'unclear');
      assert.equal(summary.schemaViolationDetails[1].invalidIntent, '<không an toàn>');
      assert.equal(summary.schemaViolationDetails[1].scope, 'unclear');

      const reportJson = JSON.parse(fs.readFileSync(summary.reportPath, 'utf8'));
      assert.equal(reportJson.cases[0].schemaViolationInvalidIntent, 'other_chitchat');
      assert.equal(reportJson.cases[0].schemaViolationScope, 'unclear');
      assert.equal(reportJson.cases[1].schemaViolationInvalidIntent, '<không an toàn>');
      assert.equal(reportJson.cases[1].schemaViolationScope, 'unclear');
      assert.equal(reportJson.metrics.schemaViolationDetails.length, 2);
      assert.ok(!JSON.stringify(reportJson).includes('Unsafe Intent!'));

      const logText = fs.readFileSync(logPath, 'utf8');
      assert.ok(logText.includes('invalidIntent="other_chitchat" scope="unclear"'), logText);
      assert.ok(logText.includes('invalidIntent="<không an toàn>" scope="unclear"'), logText);
      assert.ok(!logText.includes('Unsafe Intent!'));
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});
