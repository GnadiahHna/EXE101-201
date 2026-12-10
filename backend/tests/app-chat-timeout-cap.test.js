const { describe, it, before, after, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const mongoose = require('mongoose');

process.env.NODE_ENV = 'test';
process.env.AI_PROCESSING_ENABLED = 'true';
process.env.GEMINI_API_KEY = 'app-timeout-cap-dummy-key';
process.env.GEMINI_MODELS = 'gemini-3.5-flash-lite,gemini-3.5-flash';
process.env.FEATURE_AI_RECEPTIONIST = 'false';
process.env.CHAT_LLM_FIRST = 'true';
process.env.CHAT_SEMANTIC_ROUTER = 'false';

if (!process.env.MONGO_URI) {
  process.env.MONGO_URI = 'mongodb://127.0.0.1:27017/clinic_app_chat_timeout_cap_test';
}

const { configService } = require('../src/config/config.service');
require('../src/services/aiReceptionist/orchestrator.service');
const { processChatMessage } = require('../src/services/chatbot.service');
const realFetch = global.fetch;
const {
  generateWithTools,
  circuitBreakers,
  setUsageNamespace,
  setEvalRetryPolicy,
  setTestToolRunner,
  getLastGeminiFailureSource,
  getLastGeminiFailureDetails,
} = require('../src/services/gemini.client');
const { invalidateSpecialtiesCache } = require('../src/services/geminiTriage.service');
const { Specialty, AiUsage, ChatSession } = require('../src/models');

function flushMicrotasks() {
  return new Promise((resolve) => setImmediate(resolve));
}

function abortableDelay(ms, signal, onAborted = null) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => resolve(), ms);
    if (signal) {
      const onAbort = () => {
        clearTimeout(timer);
        if (typeof onAborted === 'function') onAborted();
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

function buildToolCallResponse(name, args) {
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

/**
 * Stub AiUsage.findOneAndUpdate in-memory so timeout-cap tests never contend with MongoDB
 * during daily budget consumption (DB timeout behavior is tested separately in budget-check-error tests).
 */
async function withInMemoryBudgetAllowed(fn) {
  const origFindOneAndUpdate = AiUsage.findOneAndUpdate;
  AiUsage.findOneAndUpdate = async () => ({ count: 1 });
  try {
    return await fn();
  } finally {
    AiUsage.findOneAndUpdate = origFindOneAndUpdate;
  }
}

describe('App chat total timeout ceiling CHAT_TOTAL_TIMEOUT_MS (deterministic + isolated from DB latency)', () => {
  before(async () => {
    await mongoose.connect(process.env.MONGO_URI);
    await Promise.all([Specialty.deleteMany({}), AiUsage.deleteMany({}), ChatSession.deleteMany({})]);
    await Specialty.insertMany([
      { id: 1, name: 'Nội tổng quát', description: 'Khám tổng quát', triageHints: ['sốt', 'đau đầu'], isEnable: true },
    ]);
    invalidateSpecialtiesCache();
  });

  beforeEach(async () => {
    global.fetch = realFetch;
    setTestToolRunner(null);
    setEvalRetryPolicy(null);
    setUsageNamespace(null);
    process.env.CHAT_LLM_FIRST = 'true';
    process.env.GEMINI_MODELS = 'gemini-3.5-flash-lite,gemini-3.5-flash';
    process.env.GEMINI_API_KEY = 'app-timeout-cap-dummy-key';
    delete process.env.CHAT_TOTAL_TIMEOUT_MS;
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
    delete process.env.CHAT_TOTAL_TIMEOUT_MS;
    delete process.env.EVAL_REQUEST_TIMEOUT_MS;
    await Promise.all([Specialty.deleteMany({}), AiUsage.deleteMany({}), ChatSession.deleteMany({})]);
    await mongoose.disconnect();
  });

  it('1. defaults CHAT_TOTAL_TIMEOUT_MS to 15000ms (<= 15s) and is env-configurable', () => {
    assert.equal(configService.chatTotalTimeoutMs, 15000);
    assert.ok(configService.chatTotalTimeoutMs <= 15000);
    process.env.CHAT_TOTAL_TIMEOUT_MS = '9000';
    assert.equal(configService.chatTotalTimeoutMs, 9000);
  });

  it('2. [Deterministic clock, 0 MongoDB] enforces exact injected deadlineMs across single-step and multi-step tool loop without failover', async (t) => {
    await withInMemoryBudgetAllowed(async () => {
      t.mock.timers.enable({ apis: ['setTimeout', 'Date'] });
      try {
        // 2a. Single-step ceiling at exact 15000ms (with 60s simulated hang)
        let singleFetchCalls = 0;
        let singleSignalAborted = false;
        global.fetch = async (_url, init) => {
          singleFetchCalls += 1;
          await abortableDelay(60000, init?.signal, () => {
            singleSignalAborted = true;
          });
          return buildToolCallResponse('final_answer', {
            scope: 'in_scope',
            intent: 'clinic_hours',
            answer: 'Should have aborted',
            sources: [],
            offTopicPartPresent: false,
          });
        };

        const singleStart = Date.now();
        const singlePromise = generateWithTools({
          purpose: 'receptionist',
          systemInstruction: 'sys',
          contents: [{ role: 'user', parts: [{ text: 'hello' }] }],
          tools: [{ name: 'final_answer', description: 'done', parameters: { type: 'OBJECT', properties: {} } }],
          onToolCall: async () => ({}),
          finalToolName: 'final_answer',
          maxSteps: 2,
          deadlineMs: singleStart + 15000,
        });

        await flushMicrotasks();
        assert.equal(singleFetchCalls, 1);
        assert.equal(singleSignalAborted, false);

        // App per-attempt timeout is min(12000ms, remaining) -> at 12000ms attempt 1 aborts,
        // failover to model 2 runs with remaining 3000ms, and at exact 15000ms total deadline stops cleanly.
        t.mock.timers.tick(11999);
        await flushMicrotasks();
        assert.equal(singleSignalAborted, false, 'Attempt 1 must not abort before 12000ms');

        t.mock.timers.tick(1);
        await flushMicrotasks();
        assert.equal(singleSignalAborted, true, 'Attempt 1 aborts at 12000ms');

        t.mock.timers.tick(3000);
        await flushMicrotasks();
        const singleRes = await singlePromise;
        assert.equal(singleRes, null);
        assert.equal(Date.now() - singleStart, 15000, 'Total wall-clock capped at exact 15000ms deadline');
        assert.equal(getLastGeminiFailureSource('receptionist'), 'fallback_network');
        assert.equal(getLastGeminiFailureDetails('receptionist')?.kind, 'timeout');

        // Reset circuit breaker for 2b
        circuitBreakers.receptionist.failures = 0;
        circuitBreakers.receptionist.isOpen = false;

        // 2b. Multi-step tool loop ceiling at exact 5000ms: step 1 takes 1500ms, step 2 hangs -> aborts at exact +3500ms (total 5000ms)
        let multiCalls = 0;
        let step2Aborted = false;
        let step2AbortedAt = null;
        const multiStart = Date.now();
        global.fetch = async (_url, init) => {
          multiCalls += 1;
          if (multiCalls === 1) {
            await abortableDelay(1500, init?.signal);
            return buildToolCallResponse('get_clinic_info', { topic: 'HOURS' });
          }
          await abortableDelay(60000, init?.signal, () => {
            step2Aborted = true;
            step2AbortedAt = Date.now() - multiStart;
          });
          return buildToolCallResponse('final_answer', {
            scope: 'in_scope',
            intent: 'clinic_hours',
            answer: 'Late step 2 answer',
            sources: ['tool:get_clinic_info'],
            offTopicPartPresent: false,
          });
        };

        const multiPromise = generateWithTools({
          purpose: 'receptionist',
          systemInstruction: 'sys',
          contents: [{ role: 'user', parts: [{ text: 'giờ làm việc?' }] }],
          tools: [
            { name: 'get_clinic_info', description: 'info', parameters: { type: 'OBJECT', properties: {} } },
            { name: 'final_answer', description: 'done', parameters: { type: 'OBJECT', properties: {} } },
          ],
          onToolCall: async () => ({ topic: 'HOURS', clinicOpenHours: '07:30 - 20:00' }),
          finalToolName: 'final_answer',
          maxSteps: 2,
          deadlineMs: multiStart + 5000,
        });

        await flushMicrotasks();
        assert.equal(multiCalls, 1);

        t.mock.timers.tick(1500);
        await flushMicrotasks();
        assert.equal(multiCalls, 2, 'Step 2 should start right after step 1 tool finishes');
        assert.equal(step2Aborted, false);

        t.mock.timers.tick(3499);
        await flushMicrotasks();
        assert.equal(step2Aborted, false, 'Step 2 must not abort before remaining 3500ms expires');

        t.mock.timers.tick(1);
        await flushMicrotasks();
        const multiRes = await multiPromise;

        assert.equal(multiRes, null);
        assert.equal(multiCalls, 2, 'Must NOT start model 2 failover after deadline reached');
        assert.equal(step2Aborted, true);
        assert.equal(step2AbortedAt, 5000, 'Step 2 must abort at exact 5000ms total deadline');
        assert.equal(getLastGeminiFailureSource('receptionist'), 'fallback_network');
        assert.equal(getLastGeminiFailureDetails('receptionist')?.kind, 'timeout');
      } finally {
        t.mock.timers.reset();
      }
    });
  });

  it('3. [E2E app LLM-first] aborts hanging fetch via CHAT_TOTAL_TIMEOUT_MS without model failover and returns "chế độ hạn chế"', async () => {
    await withInMemoryBudgetAllowed(async () => {
      process.env.CHAT_TOTAL_TIMEOUT_MS = '350';
      let fetchCalls = 0;
      let abortedBySignal = false;
      let fetchAbortMs = null;

      global.fetch = async (_url, init) => {
        fetchCalls += 1;
        const callStart = Date.now();
        await abortableDelay(60000, init?.signal, () => {
          abortedBySignal = true;
          fetchAbortMs = Date.now() - callStart;
        });
        return buildToolCallResponse('final_answer', {
          scope: 'in_scope',
          intent: 'clinic_hours',
          answer: 'Should have timed out before returning',
          sources: [],
          offTopicPartPresent: false,
        });
      };

      const res = await processChatMessage({
        message: 'Phòng khám mở cửa mấy giờ vậy ạ?',
        sessionId: 'app-cap-hanging-1',
      });

      assert.equal(fetchCalls, 1, 'Should abort first attempt at deadline and not start second model failover');
      assert.equal(abortedBySignal, true, 'Hanging fetch must be aborted by AbortSignal');
      assert.ok(
        fetchAbortMs !== null && fetchAbortMs < 3000,
        `Expected hanging fetch itself aborted near 350ms (isolated from MongoDB), got ${fetchAbortMs}ms`,
      );
      assert.equal(res._scopeMeta?.source, 'fallback_network');
      assert.equal(res._scopeMeta?.failureDetail?.kind, 'timeout');
      assert.ok(res.answer.includes('chế độ hạn chế'), `Expected "chế độ hạn chế" notice, got: ${res.answer}`);
    });
  });

  it('4. [E2E app multi-step] caps multi-step tool loop within CHAT_TOTAL_TIMEOUT_MS (isolated from DB latency) and returns "chế độ hạn chế"', async () => {
    await withInMemoryBudgetAllowed(async () => {
      process.env.CHAT_TOTAL_TIMEOUT_MS = '900';
      let stepCalls = 0;
      let step2AbortedBySignal = false;
      let step2AbortMs = null;

      global.fetch = async (_url, init) => {
        stepCalls += 1;
        if (stepCalls === 1) {
          return buildToolCallResponse('get_clinic_info', { topic: 'HOURS' });
        }
        // Step 2 hangs 60s — must be aborted well before 60s by remaining CHAT_TOTAL_TIMEOUT_MS budget
        const step2Start = Date.now();
        await abortableDelay(60000, init?.signal, () => {
          step2AbortedBySignal = true;
          step2AbortMs = Date.now() - step2Start;
        });
        return buildToolCallResponse('final_answer', {
          scope: 'in_scope',
          intent: 'clinic_hours',
          answer: 'Late step 2 answer',
          sources: ['tool:get_clinic_info'],
          offTopicPartPresent: false,
        });
      };

      const res = await processChatMessage({
        message: 'cho tôi hỏi thủ tục hồ sơ đặc thù chưa có trong mục lục',
        sessionId: 'app-cap-multistep-2',
      });

      // Either step 2 ran and was aborted cleanly by signal, or deadline already expired right after step 1 tool DB I/O
      assert.ok(stepCalls >= 1 && stepCalls <= 2, `Expected 1..2 LLM calls without model 2 failover, got ${stepCalls}`);
      if (stepCalls === 2) {
        assert.equal(step2AbortedBySignal, true, 'Step 2 hanging fetch must be aborted by AbortSignal');
        assert.ok(
          step2AbortMs !== null && step2AbortMs < 3000,
          `Expected step 2 fetch aborted within remaining 900ms budget (isolated from MongoDB), got ${step2AbortMs}ms`,
        );
      }
      assert.equal(res._scopeMeta?.source, 'fallback_network');
      assert.equal(res._scopeMeta?.failureDetail?.kind, 'timeout');
      assert.ok(res.answer.includes('chế độ hạn chế'), `Expected "chế độ hạn chế" notice, got: ${res.answer}`);
    });
  });

  it('5. [E2E app legacy CHAT_LLM_FIRST=false] aborts hanging fetch within CHAT_TOTAL_TIMEOUT_MS and appends "chế độ hạn chế"', async () => {
    await withInMemoryBudgetAllowed(async () => {
      process.env.CHAT_LLM_FIRST = 'false';
      process.env.CHAT_TOTAL_TIMEOUT_MS = '350';
      let fetchCalls = 0;
      let abortedBySignal = false;
      let fetchAbortMs = null;

      global.fetch = async (_url, init) => {
        fetchCalls += 1;
        const callStart = Date.now();
        await abortableDelay(60000, init?.signal, () => {
          abortedBySignal = true;
          fetchAbortMs = Date.now() - callStart;
        });
        return { ok: true, status: 200, json: async () => ({}) };
      };

      const res = await processChatMessage({
        message: 'tôi bị sốt nhẹ và đau đầu 2 hôm nay',
        sessionId: 'app-cap-legacy-3',
      });

      assert.equal(fetchCalls, 1);
      assert.equal(abortedBySignal, true, 'Legacy hanging fetch must be aborted by AbortSignal');
      assert.ok(
        fetchAbortMs !== null && fetchAbortMs < 3000,
        `Expected legacy fetch aborted near 350ms (isolated from MongoDB), got ${fetchAbortMs}ms`,
      );
      assert.equal(res._scopeMeta?.source, 'fallback_network');
      assert.equal(res._scopeMeta?.failureDetail?.kind, 'timeout');
      assert.ok(res.answer.includes('chế độ hạn chế'), `Expected "chế độ hạn chế" notice, got: ${res.answer}`);
    });
  });

  it('6. [Deterministic clock, 0 MongoDB] does NOT apply CHAT_TOTAL_TIMEOUT_MS when eval retry policy is active', async (t) => {
    await withInMemoryBudgetAllowed(async () => {
      t.mock.timers.enable({ apis: ['setTimeout', 'Date'] });
      try {
        process.env.CHAT_TOTAL_TIMEOUT_MS = '70';
        process.env.EVAL_REQUEST_TIMEOUT_MS = '1200';
        setEvalRetryPolicy({ enabled: true, maxRetries: 3, maxTimeoutRetries: 2, requestTimeoutMs: 1200 });

        global.fetch = async (_url, init) => {
          await abortableDelay(160, init?.signal);
          return buildToolCallResponse('final_answer', {
            scope: 'in_scope',
            intent: 'symptom_triage',
            answer: 'Eval path unaffected by CHAT_TOTAL_TIMEOUT_MS',
            sources: [],
            offTopicPartPresent: false,
          });
        };

        const evalPromise = generateWithTools({
          purpose: 'receptionist',
          systemInstruction: 'sys',
          contents: [{ role: 'user', parts: [{ text: 'hello' }] }],
          tools: [{ name: 'final_answer', description: 'done', parameters: { type: 'OBJECT', properties: {} } }],
          onToolCall: async () => ({}),
          finalToolName: 'final_answer',
          maxSteps: 1,
          deadlineMs: Date.now() + 70, // Even if a caller passes a tight deadlineMs, evalRetryPolicy takes precedence
        });

        await flushMicrotasks();
        t.mock.timers.tick(160);
        await flushMicrotasks();
        const evalRes = await evalPromise;

        assert.ok(evalRes?.finalAnswerCall, 'Eval mode must use EVAL_REQUEST_TIMEOUT_MS and ignore app deadline');
        assert.equal(evalRes.llmCalls, 1);
      } finally {
        t.mock.timers.reset();
      }
    });
  });
});
