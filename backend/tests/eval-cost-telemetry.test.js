const { describe, it, before, after, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const mongoose = require('mongoose');

process.env.NODE_ENV = 'test';
process.env.AI_PROCESSING_ENABLED = 'true';
process.env.GEMINI_API_KEY = 'eval-cost-telemetry-dummy-key';
process.env.GEMINI_MODELS = 'gemini-3.5-flash-lite,gemini-3.5-flash';
process.env.FEATURE_AI_RECEPTIONIST = 'false';
process.env.CHAT_LLM_FIRST = 'true';
process.env.CHAT_SEMANTIC_ROUTER = 'false';
process.env.EVAL_LIVE_PACE_MS = '0';

if (!process.env.MONGO_URI) {
  process.env.MONGO_URI = 'mongodb://127.0.0.1:27017/clinic_eval_cost_telemetry_test';
}

require('../src/services/aiReceptionist/orchestrator.service');
const realFetch = global.fetch;

const {
  circuitBreakers,
  setUsageNamespace,
  setEvalRetryPolicy,
  setTestToolRunner,
} = require('../src/services/gemini.client');
const { invalidateSpecialtiesCache } = require('../src/services/geminiTriage.service');
const { evaluateScopeDataset } = require('../scripts/eval-scope');
const { Specialty, AiUsage, ChatSession } = require('../src/models');

const cleanGitState = () => ({ gitHead: 'costtelemetry12', workingTreeDirty: false, dirtyFiles: [] });

function buildFunctionCallResponse(name, args) {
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
      usageMetadata: { promptTokenCount: 12, candidatesTokenCount: 12, totalTokenCount: 24 },
    }),
  };
}

function build503Response() {
  return {
    ok: false,
    status: 503,
    text: async () =>
      JSON.stringify({
        error: { code: 503, status: 'UNAVAILABLE', message: 'Upstream 503 overloaded' },
      }),
  };
}

describe('Separate llmSteps vs httpAttempts cost telemetry in eval reports (offline)', () => {
  before(async () => {
    await mongoose.connect(process.env.MONGO_URI);
    await Promise.all([Specialty.deleteMany({}), AiUsage.deleteMany({}), ChatSession.deleteMany({})]);
    await Specialty.insertMany([
      { id: 1, name: 'Nội tổng quát', description: 'Khám tổng quát', triageHints: ['sốt', 'mệt mỏi'], isEnable: true },
    ]);
    invalidateSpecialtiesCache();
  });

  beforeEach(async () => {
    global.fetch = realFetch;
    setTestToolRunner(null);
    setEvalRetryPolicy(null);
    setUsageNamespace(null);
    process.env.GEMINI_MODELS = 'gemini-3.5-flash-lite,gemini-3.5-flash';
    process.env.GEMINI_API_KEY = 'eval-cost-telemetry-dummy-key';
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
    await Promise.all([Specialty.deleteMany({}), AiUsage.deleteMany({}), ChatSession.deleteMany({})]);
    await mongoose.disconnect();
  });

  it('tracks llmSteps separately from httpAttempts on 503 retries without altering daily budget accounting', async () => {
    let fetchSeq = 0;
    global.fetch = async () => {
      fetchSeq += 1;
      // Case 2 (step 1): two 503 retries, then 200 calling get_clinic_info
      if (fetchSeq === 1 || fetchSeq === 2) {
        return build503Response();
      }
      if (fetchSeq === 3) {
        return buildFunctionCallResponse('get_clinic_info', { topic: 'HOURS' });
      }
      // Case 2 (step 2): 200 returning final_answer citing tool:get_clinic_info
      if (fetchSeq === 4) {
        return buildFunctionCallResponse('final_answer', {
          scope: 'in_scope',
          intent: 'clinic_hours',
          answer: 'Phòng khám làm việc từ Thứ 2 đến Thứ 7 (07:30 - 20:00) và Chủ Nhật (08:00 - 12:00).',
          sources: ['tool:get_clinic_info'],
          offTopicPartPresent: false,
        });
      }
      // Case 3 (single logical step, single HTTP attempt)
      return buildFunctionCallResponse('final_answer', {
        scope: 'in_scope',
        intent: 'symptom_triage',
        answer: 'Bạn nên khám tại chuyên khoa Nội tổng quát để bác sĩ kiểm tra tình trạng mệt mỏi nhé.',
        sources: [],
        offTopicPartPresent: false,
      });
    };

    const printedLines = [];
    const origLog = console.log;
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'eval-cost-sep-'));
    let summary = null;
    try {
      console.log = (...args) => {
        printedLines.push(args.map((a) => String(a)).join(' '));
      };
      summary = await evaluateScopeDataset({
        mode: 'live',
        datasetName: 'unit-cost-telemetry',
        cases: [
          {
            id: 'cost-01-rule',
            category: 'greeting',
            expectedScope: 'IN_SCOPE',
            expectedIntent: 'greeting',
            query: 'xin chào',
          },
          {
            id: 'cost-02-retry',
            category: 'clinic_hours',
            expectedScope: 'IN_SCOPE',
            expectedIntent: 'clinic_hours',
            query: 'phòng khám mở cửa mấy giờ vậy bạn',
          },
          {
            id: 'cost-03-direct',
            category: 'symptom',
            expectedScope: 'IN_SCOPE',
            expectedIntent: 'symptom_triage',
            query: 'tôi hay thấy mệt mỏi mấy hôm nay nên khám gì',
          },
        ],
        checkpointDir: tmpDir,
        silent: false,
        getGitState: cleanGitState,
        retryPolicy: {
          enabled: true,
          maxRetries: 3,
          maxTimeoutRetries: 2,
          maxTotalWaitMs: 60000,
          baseBackoffMs: 1,
          sleepFn: async () => {},
        },
      });
    } finally {
      console.log = origLog;
    }

    try {
      const reportJson = JSON.parse(fs.readFileSync(summary.reportPath, 'utf-8'));
      const [cRule, cRetry, cDirect] = reportJson.cases;

      assert.equal(summary.liveRunValid, true);
      assert.equal(cRule.llmSteps, 0);
      assert.equal(cRule.httpAttempts, 0);

      // 2 logical LLM steps (tool call + final_answer), 4 HTTP attempts (2x 503 + 2x 200)
      assert.equal(cRetry.source, 'live');
      assert.equal(cRetry.llmSteps, 2);
      assert.equal(cRetry.httpAttempts, 4);

      assert.equal(cDirect.source, 'live');
      assert.equal(cDirect.llmSteps, 1);
      assert.equal(cDirect.httpAttempts, 1);

      // Summary + JSON metrics: avg / max / total for BOTH llmSteps and httpAttempts
      assert.equal(summary.totalLlmSteps, 3);
      assert.equal(summary.maxLlmSteps, 2);
      assert.equal(summary.avgLlmStepsAll, 1);
      assert.equal(summary.avgLlmStepsLlmOnly, 1.5);

      assert.equal(summary.totalHttpAttempts, 5);
      assert.equal(summary.maxHttpAttempts, 4);
      assert.ok(Math.abs(summary.avgHttpAttemptsAll - 5 / 3) < 1e-9);
      assert.equal(summary.avgHttpAttemptsLlmOnly, 2.5);

      assert.equal(reportJson.metrics.totalLlmSteps, 3);
      assert.equal(reportJson.metrics.maxLlmSteps, 2);
      assert.equal(reportJson.metrics.avgLlmStepsAll, 1);
      assert.equal(reportJson.metrics.avgLlmStepsLlmOnly, 1.5);
      assert.equal(reportJson.metrics.totalHttpAttempts, 5);
      assert.equal(reportJson.metrics.maxHttpAttempts, 4);
      assert.equal(reportJson.metrics.avgHttpAttemptsLlmOnly, 2.5);

      // Budget accounting unchanged: each HTTP attempt consumes 1 unit in eval AiUsage
      const evalUsage = await AiUsage.findOne({ namespace: 'eval', purpose: 'eval:receptionist' }).lean();
      assert.equal(evalUsage?.count, 5, 'Daily budget counter must still count every HTTP attempt (unchanged)');

      // Console output explicitly reports both llmSteps and httpAttempts
      const telemetryLine = printedLines.find((l) => l.includes('LLM Cost Telemetry:'));
      assert.ok(telemetryLine, 'Expected LLM Cost Telemetry console line');
      assert.ok(telemetryLine.includes('llmSteps avg=1.00 (LLM-only avg=1.50), max=2, total=3'), telemetryLine);
      assert.ok(telemetryLine.includes('httpAttempts avg=1.67 (LLM-only avg=2.50), max=4, total=5'), telemetryLine);
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('records llmSteps=1 and httpAttempts=4 when step 1 exhausts 503 retries and falls back', async () => {
    global.fetch = async () => build503Response();

    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'eval-cost-fail-'));
    try {
      const summary = await evaluateScopeDataset({
        mode: 'live',
        datasetName: 'unit-cost-503-fail',
        cases: [
          {
            id: 'cost-fail-01',
            category: 'symptom',
            expectedScope: 'IN_SCOPE',
            expectedIntent: 'symptom_triage',
            query: 'tôi hay thấy mệt mỏi mấy hôm nay nên khám gì',
          },
        ],
        checkpointDir: tmpDir,
        silent: true,
        getGitState: cleanGitState,
        retryPolicy: {
          enabled: true,
          maxRetries: 3,
          maxTimeoutRetries: 2,
          maxTotalWaitMs: 60000,
          baseBackoffMs: 1,
          sleepFn: async () => {},
        },
      });

      const reportJson = JSON.parse(fs.readFileSync(summary.reportPath, 'utf-8'));
      const c = reportJson.cases[0];

      assert.equal(c.source, 'fallback_unavailable');
      assert.equal(c.llmSteps, 1);
      assert.equal(c.httpAttempts, 4);
      assert.equal(summary.maxLlmSteps, 1);
      assert.equal(summary.maxHttpAttempts, 4);
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});
