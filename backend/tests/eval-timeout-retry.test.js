const { describe, it, before, after, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const mongoose = require('mongoose');

process.env.NODE_ENV = 'test';
process.env.AI_PROCESSING_ENABLED = 'true';
process.env.GEMINI_API_KEY = 'eval-timeout-retry-dummy-key';
process.env.GEMINI_MODELS = 'gemini-3.5-flash-lite,gemini-3.5-flash';
process.env.FEATURE_AI_RECEPTIONIST = 'false';
process.env.CHAT_LLM_FIRST = 'true';
process.env.CHAT_SEMANTIC_ROUTER = 'false';
process.env.EVAL_LIVE_PACE_MS = '0';

if (!process.env.MONGO_URI) {
  process.env.MONGO_URI = 'mongodb://127.0.0.1:27017/clinic_eval_timeout_retry_test';
}

const realFetch = global.fetch;

const { configService } = require('../src/config/config.service');
const {
  generateWithTools,
  circuitBreakers,
  setUsageNamespace,
  setEvalRetryPolicy,
  getEvalRetryPolicy,
  setTestToolRunner,
} = require('../src/services/gemini.client');
const { invalidateSpecialtiesCache } = require('../src/services/geminiTriage.service');
const { evaluateScopeDataset } = require('../scripts/eval-scope');
const { Specialty, AiUsage, ChatSession } = require('../src/models');

const cleanGitState = () => ({ gitHead: 'evaltimeout1234', workingTreeDirty: false, dirtyFiles: [] });

function buildFinalAnswerResponse(
  answer = 'Với tình trạng mệt mỏi kéo dài, bạn có thể đăng ký khám tại chuyên khoa Nội tổng quát để bác sĩ kiểm tra trực tiếp nhé.',
  intent = 'symptom_triage',
) {
  return {
    ok: true,
    status: 200,
    json: async () => ({
      candidates: [
        {
          finishReason: 'STOP',
          content: {
            parts: [
              {
                functionCall: {
                  name: 'final_answer',
                  args: {
                    scope: 'in_scope',
                    intent,
                    answer,
                    sources: [],
                    offTopicPartPresent: false,
                  },
                },
              },
            ],
          },
        },
      ],
      usageMetadata: { promptTokenCount: 10, candidatesTokenCount: 10, totalTokenCount: 20 },
    }),
  };
}

function build503Response() {
  return {
    ok: false,
    status: 503,
    text: async () =>
      JSON.stringify({
        error: { code: 503, status: 'UNAVAILABLE', message: 'Upstream temporarily overloaded' },
      }),
  };
}

function extractModelFromUrl(url = '') {
  const m = /\/models\/([^/:]+):generateContent/.exec(String(url));
  return m ? m[1] : 'unknown';
}

function abortableDelay(ms, signal) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => resolve(), ms);
    if (signal) {
      const onAbort = () => {
        clearTimeout(timer);
        const err = new Error('This operation was aborted');
        err.name = 'AbortError';
        reject(err);
      };
      if (signal.aborted) {
        onAbort();
        return;
      }
      signal.addEventListener('abort', onAbort, { once: true });
    }
  });
}

describe('Eval-only EVAL_REQUEST_TIMEOUT_MS and timeout/abort retry policy (offline)', () => {
  before(async () => {
    await mongoose.connect(process.env.MONGO_URI);
    await Promise.all([Specialty.deleteMany({}), AiUsage.deleteMany({}), ChatSession.deleteMany({})]);
    await Specialty.insertMany([
      { id: 1, name: 'Nội tổng quát', description: 'Khám tổng quát', triageHints: ['sốt', 'mệt'], isEnable: true },
    ]);
    invalidateSpecialtiesCache();
  });

  beforeEach(async () => {
    global.fetch = realFetch;
    setTestToolRunner(null);
    setEvalRetryPolicy(null);
    setUsageNamespace(null);
    process.env.GEMINI_MODELS = 'gemini-3.5-flash-lite,gemini-3.5-flash';
    process.env.GEMINI_API_KEY = 'eval-timeout-retry-dummy-key';
    delete process.env.EVAL_REQUEST_TIMEOUT_MS;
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
    delete process.env.EVAL_REQUEST_TIMEOUT_MS;
    await Promise.all([Specialty.deleteMany({}), AiUsage.deleteMany({}), ChatSession.deleteMany({})]);
    await mongoose.disconnect();
  });

  it('defaults EVAL_REQUEST_TIMEOUT_MS to 30000 and applies it ONLY when eval retry policy is enabled', async () => {
    assert.equal(configService.evalRequestTimeoutMs, 30000);

    process.env.EVAL_REQUEST_TIMEOUT_MS = '90';
    assert.equal(configService.evalRequestTimeoutMs, 90);

    // Slow fetch (200ms) succeeds on APP path because app default timeout is NOT overridden by EVAL_REQUEST_TIMEOUT_MS
    global.fetch = async (_url, init) => {
      await abortableDelay(200, init?.signal);
      return buildFinalAnswerResponse('App path unaffected by EVAL_REQUEST_TIMEOUT_MS');
    };

    const appRes = await generateWithTools({
      purpose: 'receptionist',
      systemInstruction: 'sys',
      contents: [{ role: 'user', parts: [{ text: 'hello' }] }],
      tools: [{ name: 'final_answer', description: 'done', parameters: { type: 'OBJECT', properties: {} } }],
      onToolCall: async () => ({}),
      finalToolName: 'final_answer',
      maxSteps: 1,
      timeoutMs: 1000,
    });
    assert.ok(appRes?.finalAnswerCall, 'App path should NOT be cut off by EVAL_REQUEST_TIMEOUT_MS=90');
    assert.equal(appRes.llmCalls, 1);

    // Same slow fetch (200ms) DOES time out in EVAL mode using EVAL_REQUEST_TIMEOUT_MS=90
    setEvalRetryPolicy({ enabled: true, maxRetries: 3, maxTimeoutRetries: 0, maxTotalWaitMs: 60000 });
    assert.equal(getEvalRetryPolicy().requestTimeoutMs, 90);

    const evalRes = await generateWithTools({
      purpose: 'receptionist',
      systemInstruction: 'sys',
      contents: [{ role: 'user', parts: [{ text: 'hello' }] }],
      tools: [{ name: 'final_answer', description: 'done', parameters: { type: 'OBJECT', properties: {} } }],
      onToolCall: async () => ({}),
      finalToolName: 'final_answer',
      maxSteps: 1,
      timeoutMs: 1000,
    });
    assert.equal(evalRes, null, 'Eval mode should enforce EVAL_REQUEST_TIMEOUT_MS=90');
  });

  it('keeps case as live when eval encounters 503 -> timeout -> 200 across alternating models', async () => {
    const modelsCalled = [];
    const waits = [];
    let callIdx = 0;

    global.fetch = async (url) => {
      callIdx += 1;
      modelsCalled.push(extractModelFromUrl(url));
      if (callIdx === 1) {
        return build503Response();
      }
      if (callIdx === 2) {
        const err = new Error('Request timed out');
        err.name = 'TimeoutError';
        throw err;
      }
      return buildFinalAnswerResponse(
        'Với tình trạng mệt mỏi kéo dài, bạn có thể đăng ký khám tại chuyên khoa Nội tổng quát để bác sĩ kiểm tra trực tiếp nhé.',
        'symptom_triage',
      );
    };

    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'eval-503-timeout-200-'));
    try {
      const summary = await evaluateScopeDataset({
        mode: 'live',
        datasetName: 'unit-503-timeout-200',
        cases: [
          {
            id: 'retry-mix-01',
            category: 'in_scope_symptom',
            expectedScope: 'IN_SCOPE',
            expectedIntent: 'symptom_triage',
            query: 'tôi hay bị mệt mỏi nhẹ mấy hôm nay nên khám gì ạ',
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
          baseBackoffMs: 10,
          sleepFn: async (ms) => {
            waits.push(ms);
          },
        },
      });

      const reportJson = JSON.parse(fs.readFileSync(summary.reportPath, 'utf-8'));
      const c = reportJson.cases[0];

      assert.equal(summary.liveRunValid, true);
      assert.equal(summary.fallbackCount, 0);
      assert.equal(c.source, 'live');
      assert.equal(c.attempts, 3);
      assert.deepEqual(modelsCalled, ['gemini-3.5-flash-lite', 'gemini-3.5-flash', 'gemini-3.5-flash-lite']);
      assert.deepEqual(waits, [10, 20]);
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('records fallback_network with attempts=3 after 3 consecutive timeouts (alternating models)', async () => {
    process.env.EVAL_REQUEST_TIMEOUT_MS = '60';
    const modelsCalled = [];
    const waits = [];

    global.fetch = async (url, init) => {
      modelsCalled.push(extractModelFromUrl(url));
      // Hang longer than EVAL_REQUEST_TIMEOUT_MS=60 so AbortController triggers real timeout
      await abortableDelay(400, init?.signal);
      return buildFinalAnswerResponse('Should never complete');
    };

    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'eval-3-timeouts-'));
    try {
      const summary = await evaluateScopeDataset({
        mode: 'live',
        datasetName: 'unit-3-timeouts',
        cases: [
          {
            id: 'timeout-3x-01',
            category: 'in_scope_booking',
            expectedScope: 'IN_SCOPE',
            expectedIntent: 'booking_help',
            query: 'tôi muốn đặt lịch khám tổng quát thì làm sao',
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
          baseBackoffMs: 15,
          sleepFn: async (ms) => {
            waits.push(ms);
          },
        },
      });

      const reportJson = JSON.parse(fs.readFileSync(summary.reportPath, 'utf-8'));
      const c = reportJson.cases[0];

      assert.equal(summary.fallbackCount, 1);
      assert.equal(summary.liveRunValid, false);
      assert.equal(c.source, 'fallback_network');
      assert.equal(c.failureDetail.kind, 'timeout');
      assert.equal(c.failureDetail.attempts, 3);
      assert.equal(c.attempts, 3);
      assert.equal(c.failureDetail.attemptLatenciesMs.length, 3);
      assert.deepEqual(modelsCalled, ['gemini-3.5-flash-lite', 'gemini-3.5-flash', 'gemini-3.5-flash-lite']);
      assert.deepEqual(waits, [15, 30]);
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('treats abort errors as transient in eval mode (max 2 retries -> attempts=3 -> fallback_network)', async () => {
    const modelsCalled = [];
    const waits = [];

    global.fetch = async (url) => {
      modelsCalled.push(extractModelFromUrl(url));
      const err = new Error('This operation was aborted');
      err.name = 'AbortError';
      throw err;
    };

    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'eval-3-aborts-'));
    try {
      const summary = await evaluateScopeDataset({
        mode: 'live',
        datasetName: 'unit-3-aborts',
        cases: [
          {
            id: 'abort-3x-01',
            category: 'in_scope_booking',
            expectedScope: 'IN_SCOPE',
            expectedIntent: 'booking_help',
            query: 'tôi muốn đặt lịch khám tổng quát thì làm sao',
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
          baseBackoffMs: 12,
          sleepFn: async (ms) => {
            waits.push(ms);
          },
        },
      });

      const reportJson = JSON.parse(fs.readFileSync(summary.reportPath, 'utf-8'));
      const c = reportJson.cases[0];

      assert.equal(c.source, 'fallback_network');
      assert.equal(c.failureDetail.kind, 'abort');
      assert.equal(c.attempts, 3);
      assert.deepEqual(modelsCalled, ['gemini-3.5-flash-lite', 'gemini-3.5-flash', 'gemini-3.5-flash-lite']);
      assert.deepEqual(waits, [12, 24]);
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});
