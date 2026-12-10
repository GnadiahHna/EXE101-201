const { describe, it, before, after, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const mongoose = require('mongoose');

const { Specialty, AiUsage, ChatSession } = require('../src/models');
const { invalidateSpecialtiesCache } = require('../src/services/geminiTriage.service');
const { circuitBreakers, setTestToolRunner, setEvalRetryPolicy, setUsageNamespace } = require('../src/services/gemini.client');
const { summarizeCaseResults, evaluateScopeDataset, computeLatencyStats } = require('../scripts/eval-scope');

const realFetch = global.fetch;

function buildFnResponse(name, args) {
  return {
    ok: true,
    status: 200,
    json: async () => ({
      candidates: [
        {
          finishReason: 'STOP',
          content: {
            parts: [{ functionCall: { name, args } }],
          },
        },
      ],
      usageMetadata: { promptTokenCount: 10, candidatesTokenCount: 10, totalTokenCount: 20 },
    }),
  };
}

describe('Eval report latency percentiles split by LLM step count (1-step vs 2-step)', () => {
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
      { id: 1, name: 'Nội tổng quát', description: 'Khám tổng quát', triageHints: ['sốt'], isEnable: true },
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
    process.env.GEMINI_API_KEY = 'step-latency-dummy-key';
    process.env.GEMINI_API_KEY_EVAL = 'step-latency-eval-dummy-key';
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

  it('1. summarizeCaseResults computes exact p50/p95/max separately for 1-step and 2-step LLM cases', () => {
    const records = [
      // 0-step hard rule
      { id: 'c0', expectedScope: 'IN_SCOPE', actualScope: 'IN_SCOPE', layer: 'LAYER1_HARD', source: 'rule_only', llmSteps: 0, httpAttempts: 0, latencyMs: 25 },
      // 1-step LLM cases: [1200, 1500, 2100, 3400] -> p50=1500, p95=3400, max=3400
      { id: 'c1', expectedScope: 'UNCLEAR', actualScope: 'UNCLEAR', layer: 'LLM_FIRST_ORCHESTRATOR', source: 'live', llmSteps: 1, httpAttempts: 1, latencyMs: 2100 },
      { id: 'c2', expectedScope: 'OFF_TOPIC', actualScope: 'OFF_TOPIC', layer: 'LLM_FIRST_ORCHESTRATOR', source: 'live', llmSteps: 1, httpAttempts: 1, latencyMs: 1200 },
      { id: 'c3', expectedScope: 'UNCLEAR', actualScope: 'UNCLEAR', layer: 'LLM_FIRST_ORCHESTRATOR', source: 'live', llmSteps: 1, httpAttempts: 1, latencyMs: 3400 },
      { id: 'c4', expectedScope: 'OFF_TOPIC', actualScope: 'OFF_TOPIC', layer: 'LLM_FIRST_ORCHESTRATOR', source: 'live', llmSteps: 1, httpAttempts: 1, latencyMs: 1500 },
      // 2-step LLM cases: [6000, 8200, 10900, 14500] -> p50=8200, p95=14500, max=14500
      { id: 'c5', expectedScope: 'IN_SCOPE', actualScope: 'IN_SCOPE', layer: 'LLM_FIRST_ORCHESTRATOR', source: 'live', llmSteps: 2, httpAttempts: 2, latencyMs: 10900 },
      { id: 'c6', expectedScope: 'IN_SCOPE', actualScope: 'IN_SCOPE', layer: 'LLM_FIRST_ORCHESTRATOR', source: 'live', llmSteps: 2, httpAttempts: 2, latencyMs: 6000 },
      { id: 'c7', expectedScope: 'IN_SCOPE', actualScope: 'IN_SCOPE', layer: 'LLM_FIRST_ORCHESTRATOR', source: 'live', llmSteps: 2, httpAttempts: 2, latencyMs: 14500 },
      { id: 'c8', expectedScope: 'IN_SCOPE', actualScope: 'IN_SCOPE', layer: 'LLM_FIRST_ORCHESTRATOR', source: 'live', llmSteps: 2, httpAttempts: 2, latencyMs: 8200 },
    ];

    const summary = summarizeCaseResults(records, records.length, 'step-lat-unit', 'live');
    assert.deepEqual(summary.latencyByLlmSteps.steps0, { count: 1, p50Ms: 25, p95Ms: 25, maxMs: 25 });
    assert.deepEqual(summary.latencyByLlmSteps.steps1, { count: 4, p50Ms: 1500, p95Ms: 3400, maxMs: 3400 });
    assert.deepEqual(summary.latencyByLlmSteps.steps2, { count: 4, p50Ms: 8200, p95Ms: 14500, maxMs: 14500 });
    assert.deepEqual(computeLatencyStats([]), { count: 0, p50Ms: null, p95Ms: null, maxMs: null });
  });

  it('2. evaluateScopeDataset persists latencyByLlmSteps in JSON report and prints 1-step & 2-step line in console/log output', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'eval-step-lat-'));
    const logPath = path.join(tmpDir, 'eval.log');
    try {
      let fetchCalls = 0;
      global.fetch = async () => {
        fetchCalls += 1;
        // Case 1 (1-step): direct final_answer
        if (fetchCalls === 1) {
          await new Promise((r) => setTimeout(r, 20));
          return buildFnResponse('final_answer', {
            scope: 'unclear',
            intent: 'clarify_scope',
            offTopicPartPresent: false,
          });
        }
        // Case 2 (2-step): step 1 get_clinic_info, step 2 final_answer
        if (fetchCalls === 2) {
          await new Promise((r) => setTimeout(r, 35));
          return buildFnResponse('get_clinic_info', { topic: 'HOURS' });
        }
        await new Promise((r) => setTimeout(r, 35));
        return buildFnResponse('final_answer', {
          scope: 'in_scope',
          intent: 'clinic_hours',
          answer: 'Phòng khám làm việc từ 07:30 đến 20:00.',
          sources: ['tool:get_clinic_info'],
          offTopicPartPresent: false,
        });
      };

      const summary = await evaluateScopeDataset({
        mode: 'live',
        datasetName: 'step-latency-e2e',
        silent: true,
        allowDirty: true,
        checkpointDir: tmpDir,
        logFile: logPath,
        cases: [
          { id: 'sl-1', category: 'unclear', expectedScope: 'UNCLEAR', query: 'ừm rồi sao vậy' },
          { id: 'sl-2', category: 'hours', expectedScope: 'IN_SCOPE', expectedIntent: 'clinic_hours', query: 'Phòng khám mở cửa mấy giờ?' },
        ],
      });

      assert.equal(summary.latencyByLlmSteps.steps1.count, 1);
      assert.equal(summary.latencyByLlmSteps.steps2.count, 1);
      assert.ok(summary.latencyByLlmSteps.steps1.p50Ms >= 15);
      assert.ok(summary.latencyByLlmSteps.steps2.p50Ms >= 50);

      const reportJson = JSON.parse(fs.readFileSync(summary.reportPath, 'utf8'));
      assert.equal(reportJson.metrics.latencyByLlmSteps.steps1.count, 1);
      assert.equal(reportJson.metrics.latencyByLlmSteps.steps2.count, 1);
      assert.equal(typeof reportJson.metrics.latencyByLlmSteps.steps1.p95Ms, 'number');
      assert.equal(typeof reportJson.metrics.latencyByLlmSteps.steps2.p95Ms, 'number');

      const logText = fs.readFileSync(logPath, 'utf8');
      assert.ok(logText.includes('- Latency by LLM Steps: 1-step (n=1):'), logText);
      assert.ok(logText.includes('|| 2-step (n=1):'), logText);
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});
