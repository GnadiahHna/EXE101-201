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
} = require('../src/services/gemini.client');
const { invalidateSpecialtiesCache } = require('../src/services/geminiTriage.service');
const { Specialty, AiUsage, ChatSession } = require('../src/models');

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

describe('App chat total timeout ceiling CHAT_TOTAL_TIMEOUT_MS (offline)', () => {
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

  it('defaults CHAT_TOTAL_TIMEOUT_MS to 15000ms (<= 15s) and is env-configurable', () => {
    assert.equal(configService.chatTotalTimeoutMs, 15000);
    assert.ok(configService.chatTotalTimeoutMs <= 15000);
    process.env.CHAT_TOTAL_TIMEOUT_MS = '9000';
    assert.equal(configService.chatTotalTimeoutMs, 9000);
  });

  it('caps total wall-clock latency on app path (LLM-first) and returns fallback with "chế độ hạn chế"', async () => {
    process.env.CHAT_TOTAL_TIMEOUT_MS = '1500';
    let fetchCalls = 0;

    global.fetch = async (_url, init) => {
      fetchCalls += 1;
      await abortableDelay(10000, init?.signal);
      return buildToolCallResponse('final_answer', {
        scope: 'in_scope',
        intent: 'clinic_hours',
        answer: 'Should have timed out before returning',
        sources: [],
        offTopicPartPresent: false,
      });
    };

    const startedAt = Date.now();
    const res = await processChatMessage({
      message: 'Phòng khám mở cửa mấy giờ vậy ạ?',
      sessionId: 'app-cap-hanging-1',
    });
    const elapsedMs = Date.now() - startedAt;

    assert.ok(elapsedMs < 5500, `Expected app latency capped near 1500ms (well below 10000ms hang), got ${elapsedMs}ms`);
    assert.equal(fetchCalls, 1, 'Should abort first attempt at deadline and not start second model failover');
    assert.equal(res._scopeMeta?.source, 'fallback_network');
    assert.equal(res._scopeMeta?.failureDetail?.kind, 'timeout');
    assert.ok(res.answer.includes('chế độ hạn chế'), `Expected "chế độ hạn chế" notice, got: ${res.answer}`);
  });

  it('caps multi-step tool loop + failover within CHAT_TOTAL_TIMEOUT_MS and still returns "chế độ hạn chế" on clarify fallback', async () => {
    process.env.CHAT_TOTAL_TIMEOUT_MS = '1800';
    let stepCalls = 0;

    global.fetch = async (_url, init) => {
      stepCalls += 1;
      if (stepCalls === 1) {
        await abortableDelay(150, init?.signal);
        return buildToolCallResponse('get_clinic_info', { topic: 'HOURS' });
      }
      // Step 2 hangs well beyond remaining budget
      await abortableDelay(10000, init?.signal);
      return buildToolCallResponse('final_answer', {
        scope: 'in_scope',
        intent: 'clinic_hours',
        answer: 'Late step 2 answer',
        sources: ['tool:get_clinic_info'],
        offTopicPartPresent: false,
      });
    };

    const startedAt = Date.now();
    const res = await processChatMessage({
      message: 'cho tôi hỏi thủ tục hồ sơ đặc thù chưa có trong mục lục',
      sessionId: 'app-cap-multistep-2',
    });
    const elapsedMs = Date.now() - startedAt;

    assert.ok(elapsedMs < 5500, `Expected multi-step app total latency bounded near 1800ms, got ${elapsedMs}ms`);
    assert.equal(res._scopeMeta?.source, 'fallback_network');
    assert.equal(res._scopeMeta?.failureDetail?.kind, 'timeout');
    assert.ok(res.answer.includes('chế độ hạn chế'), `Expected "chế độ hạn chế" notice, got: ${res.answer}`);
  });

  it('caps legacy CHAT_LLM_FIRST=false app path within CHAT_TOTAL_TIMEOUT_MS and appends "chế độ hạn chế"', async () => {
    process.env.CHAT_LLM_FIRST = 'false';
    process.env.CHAT_TOTAL_TIMEOUT_MS = '1500';
    let fetchCalls = 0;

    global.fetch = async (_url, init) => {
      fetchCalls += 1;
      await abortableDelay(10000, init?.signal);
      return { ok: true, status: 200, json: async () => ({}) };
    };

    const startedAt = Date.now();
    const res = await processChatMessage({
      message: 'tôi bị sốt nhẹ và đau đầu 2 hôm nay',
      sessionId: 'app-cap-legacy-3',
    });
    const elapsedMs = Date.now() - startedAt;

    assert.ok(elapsedMs < 5500, `Expected legacy app latency capped near 1500ms, got ${elapsedMs}ms`);
    assert.equal(fetchCalls, 1);
    assert.equal(res._scopeMeta?.source, 'fallback_network');
    assert.equal(res._scopeMeta?.failureDetail?.kind, 'timeout');
    assert.ok(res.answer.includes('chế độ hạn chế'), `Expected "chế độ hạn chế" notice, got: ${res.answer}`);
  });

  it('does NOT apply CHAT_TOTAL_TIMEOUT_MS when eval retry policy is active', async () => {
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

    const evalRes = await generateWithTools({
      purpose: 'receptionist',
      systemInstruction: 'sys',
      contents: [{ role: 'user', parts: [{ text: 'hello' }] }],
      tools: [{ name: 'final_answer', description: 'done', parameters: { type: 'OBJECT', properties: {} } }],
      onToolCall: async () => ({}),
      finalToolName: 'final_answer',
      maxSteps: 1,
      deadlineMs: Date.now() + 70, // Even if a caller passes a tight deadlineMs, evalRetryPolicy takes precedence
    });

    assert.ok(evalRes?.finalAnswerCall, 'Eval mode must use EVAL_REQUEST_TIMEOUT_MS and ignore app deadline');
    assert.equal(evalRes.llmCalls, 1);
  });
});
