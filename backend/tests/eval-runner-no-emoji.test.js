const { describe, it, before, after, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const mongoose = require('mongoose');

const { Specialty, AiUsage, ChatSession } = require('../src/models');
const { invalidateSpecialtiesCache } = require('../src/services/geminiTriage.service');
const { circuitBreakers, setTestToolRunner, setEvalRetryPolicy, setUsageNamespace } = require('../src/services/gemini.client');
const { applySymptomSafetyWarnings } = require('../src/services/aiReceptionist/safetyNotice.service');
const { buildStructuredFallbackAnswer } = require('../src/services/aiReceptionist/groundingValidator.service');
const { evaluateScopeDataset, getHeldoutUsageText } = require('../scripts/eval-scope');

const realFetch = global.fetch;

// Blocks emojis, pictographics, dingbats, variation selectors, and arrow symbols like ↻ that corrupt Windows Terminal copy-paste
const RUNNER_FORBIDDEN_SYMBOL_REGEX = /(?:[\p{Extended_Pictographic}\u2600-\u27BF\u2190-\u21FF]|\uFE0F)/u;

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

describe('Eval runner ASCII-only console output (no emojis in runner; chatbot UI untouched)', () => {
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
    process.env.GEMINI_API_KEY = 'eval-ascii-dummy-key';
    process.env.GEMINI_API_KEY_EVAL = 'eval-ascii-eval-dummy-key';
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

  it('1. eval-scope.js source contains ZERO emojis or special pictographic/arrow symbols', () => {
    const runnerPath = path.join(__dirname, '../scripts/eval-scope.js');
    const sourceLines = fs.readFileSync(runnerPath, 'utf8').split(/\r?\n/);
    const hits = [];
    sourceLines.forEach((line, idx) => {
      if (RUNNER_FORBIDDEN_SYMBOL_REGEX.test(line)) {
        hits.push(`line ${idx + 1}: ${line.trim()}`);
      }
    });
    assert.deepEqual(hits, [], `Found forbidden emoji/symbol in eval-scope.js:\n${hits.join('\n')}`);

    const usageText = getHeldoutUsageText('Thiếu tham số test.');
    assert.ok(usageText.startsWith('[INFO] '), usageText);
    assert.equal(RUNNER_FORBIDDEN_SYMBOL_REGEX.test(usageText), false, `Emoji found in heldout usage text: ${usageText}`);
  });

  it('2. Runtime runner console/log output uses ASCII tags ([WARN], [CHECKPOINT], [HINT], [RESUME]) with ZERO emojis', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'eval-no-emoji-'));
    const run1Log = path.join(tmpDir, 'run1.log');
    const run2Log = path.join(tmpDir, 'run2.log');
    const fixedCases = [
      { id: 'asc-1', category: 'unclear', expectedScope: 'UNCLEAR', query: 'ừm rồi sao' },
      { id: 'asc-2', category: 'unclear', expectedScope: 'UNCLEAR', query: 'vậy hả bạn' },
    ];

    try {
      // Run 1: Case 1 passes, Case 2 hits 503 -> triggers EARLY STOP, CHECKPOINT, and HINT lines
      let callIdx = 0;
      global.fetch = async () => {
        callIdx += 1;
        if (callIdx === 1) {
          return buildMockFinalAnswerFetch({
            scope: 'unclear',
            intent: 'clarify_scope',
            offTopicPartPresent: false,
          })();
        }
        return {
          ok: false,
          status: 503,
          headers: new Headers(),
          text: async () => JSON.stringify({ error: { status: 'UNAVAILABLE', message: 'Overloaded' } }),
        };
      };

      await evaluateScopeDataset({
        mode: 'live',
        datasetName: 'ascii-runner-check',
        silent: true,
        allowDirty: true,
        checkpointDir: tmpDir,
        logFile: run1Log,
        retryPolicy: { maxRetries: 0, maxTimeoutRetries: 0, sleepFn: async () => {} },
        cases: fixedCases,
      });

      const run1Text = fs.readFileSync(run1Log, 'utf8');
      assert.ok(run1Text.includes('[WARN] EARLY STOP:'), run1Text);
      assert.ok(run1Text.includes('[CHECKPOINT] Checkpoint saved for --resume:'), run1Text);
      assert.ok(run1Text.includes('[HINT] Gợi ý xử lý:'), run1Text);
      assert.equal(
        RUNNER_FORBIDDEN_SYMBOL_REGEX.test(run1Text),
        false,
        `Runner console output must not contain emojis:\n${run1Text}`,
      );

      // Run 2: Resume cleanly -> verifies [RESUME] ASCII tag and 0 emojis
      global.fetch = buildMockFinalAnswerFetch({
        scope: 'unclear',
        intent: 'clarify_scope',
        offTopicPartPresent: false,
      });
      await evaluateScopeDataset({
        mode: 'live',
        datasetName: 'ascii-runner-check',
        silent: true,
        resume: true,
        allowDirty: true,
        checkpointDir: tmpDir,
        logFile: run2Log,
        retryPolicy: { maxRetries: 0, maxTimeoutRetries: 0, sleepFn: async () => {} },
        cases: fixedCases,
      });

      const run2Text = fs.readFileSync(run2Log, 'utf8');
      assert.ok(run2Text.includes('[RESUME] Resuming [ascii-runner-check]'), run2Text);
      assert.equal(
        RUNNER_FORBIDDEN_SYMBOL_REGEX.test(run2Text),
        false,
        `Resumed runner output must not contain emojis:\n${run2Text}`,
      );
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('3. User-facing chatbot browser text (safety warnings & booking guide) remains untouched', () => {
    const safety = applySymptomSafetyWarnings('Gợi ý khám Nội tổng quát.', {
      rawInput: 'tôi bị sốt nhẹ hôm nay',
      isSymptomTriage: true,
    });
    assert.ok(safety.answer.includes('⚠️'), 'User-facing symptom safety notice must remain unchanged');

    const guide = buildStructuredFallbackAnswer({ intent: 'clinic_booking_guide' });
    assert.ok(guide.includes('📋'), 'User-facing booking guide emoji must remain unchanged');
  });
});
