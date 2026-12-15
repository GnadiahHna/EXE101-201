const { describe, it, before, after, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const mongoose = require('mongoose');
const bcrypt = require('bcryptjs');

process.env.NODE_ENV = 'test';
process.env.AI_PROCESSING_ENABLED = 'true';
process.env.GEMINI_API_KEY = 'eval-failure-retry-dummy-key';
process.env.GEMINI_MODELS = 'gemini-2.5-flash';
process.env.FEATURE_AI_RECEPTIONIST = 'false';
process.env.CHAT_LLM_FIRST = 'true';
process.env.CHAT_SEMANTIC_ROUTER = 'false';

if (!process.env.MONGO_URI) {
  process.env.MONGO_URI = 'mongodb://127.0.0.1:27017/clinic_eval_failure_retry_typo_pricing_test';
}

const realFetch = global.fetch;

const { handleReceptionistChat } = require('../src/services/aiReceptionist/orchestrator.service');
const {
  circuitBreakers,
  resetModelsCache,
  setUsageNamespace,
  setEvalRetryPolicy,
  setTestToolRunner,
} = require('../src/services/gemini.client');
const { setClock, createFakeClock, RealClock } = require('../src/services/clock.service');
const { invalidateSpecialtiesCache } = require('../src/services/geminiTriage.service');
const { evaluateScopeDataset } = require('../scripts/eval-scope');
const { configService } = require('../src/config/config.service');
const { loadRedFlagRules } = require('../src/services/aiReceptionist/safetyNotice.service');
const { getEmergencyResponse } = require('../src/utils/chatEmergency');
const {
  SERVER_MIXED_OFFTOPIC_SUFFIX,
  buildServerUncertainClinicPayload,
} = require('../src/services/aiReceptionist/finalAnswer.service');
const { buildStructuredFallbackAnswer } = require('../src/services/aiReceptionist/groundingValidator.service');
const {
  buildRejectionPayload,
  buildClarifyPayload,
  buildGreetingPayload,
  buildThanksPayload,
  buildReceptionistIntentFallbackPayload,
} = require('../src/services/chatbotScope.service');
const { answerClinicOperations, getClinicStructuredSnapshot } = require('../src/services/chatbotOps.service');
const { DEMO_KNOWLEDGE_ENTRIES } = require('../src/seed/seedKnowledge');
const { hasPricingQuery } = require('../src/utils/chatText');
const { Specialty, User, DoctorShift, AiUsage, ChatSession } = require('../src/models');
const { ROLES } = require('../src/constants/enums');

const cleanGitState = () => ({ gitHead: 'testhead1234', workingTreeDirty: false, dirtyFiles: [] });

function buildGeminiFinalAnswerResponse(args, { totalTokens = 30 } = {}) {
  return {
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
      usageMetadata: { promptTokenCount: 15, candidatesTokenCount: 15, totalTokenCount: totalTokens },
    }),
  };
}

function buildGeminiToolCallResponse(name, args, { totalTokens = 25 } = {}) {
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
      usageMetadata: { promptTokenCount: 10, candidatesTokenCount: 15, totalTokenCount: totalTokens },
    }),
  };
}

const VN_ACCENTED_VOWEL_REPEAT_REGEX = /([àáạảãâầấậẩẫăằắặẳẵèéẹẻẽêềếệểễìíịỉĩòóọỏõôồốộổỗơờớợởỡùúụủũưừứựửữỳýỵỷỹ])\1/iu;

function assertNoBrokenCharRepeats(label, rawText) {
  const text = String(rawText || '');
  assert.ok(!text.includes('đột ngộột'), `${label} must not contain "đột ngộột" typo`);
  const accentedRepeat = VN_ACCENTED_VOWEL_REPEAT_REGEX.exec(text);
  assert.equal(
    accentedRepeat,
    null,
    `${label} contains repeated accented vowel "${accentedRepeat?.[0] || ''}"`,
  );
  const sanitized = text
    .replace(/\.\.\./g, ' ')
    .replace(/\bCCCD\b/g, ' ')
    .replace(/[0-9]+/g, ' ')
    .replace(/\s+/g, ' ');
  const badRepeatMatch = /(.)\1{2,}/.exec(sanitized);
  assert.equal(
    badRepeatMatch,
    null,
    `${label} contains unexpected repeated character sequence "${badRepeatMatch?.[0] || ''}"`,
  );
}

async function runSingleEvalFailureProbe({ retryPolicy } = {}) {
  const tmpCkpt = fs.mkdtempSync(path.join(os.tmpdir(), 'eval-fail-probe-'));
  let summary = null;
  try {
    summary = await evaluateScopeDataset({
      mode: 'live',
      datasetName: 'unit-failure-probe',
      cases: [
        {
          id: 'probe-01',
          category: 'in_scope_general',
          expectedScope: 'IN_SCOPE',
          expectedIntent: 'clinic_info',
          query: 'tư vấn khám sức khỏe định kỳ theo gói gia đình bên mình thế nào',
        },
      ],
      checkpointDir: tmpCkpt,
      silent: true,
      getGitState: cleanGitState,
      ...(retryPolicy ? { retryPolicy } : {}),
    });
    const reportJson = JSON.parse(fs.readFileSync(summary.reportPath, 'utf-8'));
    return { summary, reportJson };
  } finally {
    if (summary?.reportPath && fs.existsSync(summary.reportPath)) {
      fs.rmSync(summary.reportPath, { force: true });
    }
    fs.rmSync(tmpCkpt, { recursive: true, force: true });
  }
}

describe('Eval Failure Telemetry, Transient Retry Accounting, Template Typo Guard & Mixed Pricing Fix', () => {
  let prevRecBudget;
  let prevChatBudget;
  let prevUsageNs;
  let prevPaceMs;

  before(async () => {
    if (mongoose.connection.readyState === 0) {
      await mongoose.connect(process.env.MONGO_URI);
    }
    await mongoose.connection.dropDatabase();
    await AiUsage.init();
  });

  after(async () => {
    setUsageNamespace(null);
    delete process.env.AI_USAGE_NAMESPACE;
    if (prevPaceMs === undefined) delete process.env.EVAL_LIVE_PACE_MS;
    else process.env.EVAL_LIVE_PACE_MS = prevPaceMs;
    setEvalRetryPolicy({ enabled: false });
    setTestToolRunner(null);
    setClock(new RealClock());
    global.fetch = realFetch;
    if (mongoose.connection.readyState !== 0) {
      await mongoose.connection.dropDatabase();
      await mongoose.disconnect();
    }
  });

  beforeEach(async () => {
    prevRecBudget = process.env.AI_RECEPTIONIST_DAILY_BUDGET;
    prevChatBudget = process.env.CHAT_DAILY_BUDGET;
    prevUsageNs = process.env.AI_USAGE_NAMESPACE;
    if (prevPaceMs === undefined) prevPaceMs = process.env.EVAL_LIVE_PACE_MS;

    setUsageNamespace(null);
    delete process.env.AI_USAGE_NAMESPACE;
    process.env.EVAL_LIVE_PACE_MS = '0';
    setEvalRetryPolicy({ enabled: false });
    setTestToolRunner(null);
    process.env.AI_RECEPTIONIST_DAILY_BUDGET = '100';
    process.env.CHAT_DAILY_BUDGET = '200';
    process.env.CHAT_LLM_FIRST = 'true';
    process.env.AI_PROCESSING_ENABLED = 'true';
    process.env.GEMINI_API_KEY = 'eval-failure-retry-dummy-key';
    process.env.GEMINI_MODELS = 'gemini-2.5-flash';
    process.env.FEATURE_AI_RECEPTIONIST = 'false';

    global.fetch = realFetch;
    setClock(createFakeClock('2026-12-03T14:30:00+07:00'));
    resetModelsCache();
    for (const key of Object.keys(circuitBreakers)) {
      circuitBreakers[key].failures = 0;
      circuitBreakers[key].lastFailure = 0;
      circuitBreakers[key].isOpen = false;
    }

    await Promise.all([
      Specialty.deleteMany({}),
      User.deleteMany({}),
      DoctorShift.deleteMany({}),
      AiUsage.deleteMany({}),
      ChatSession.deleteMany({}),
    ]);

    await Specialty.insertMany([
      {
        id: 1,
        name: 'Nội tổng quát',
        description: 'Khám nội tổng quát và sức khỏe định kỳ',
        triageHints: ['sốt', 'mệt mỏi', 'đau đầu', 'ho', 'cảm cúm', 'đau bụng', 'tiêu hóa', 'khám tổng quát'],
        isEnable: true,
      },
      {
        id: 2,
        name: 'Cơ Xương Khớp',
        description: 'Khám cơ, xương, khớp và cột sống',
        triageHints: ['đau lưng', 'đau vai gáy', 'đau khớp'],
        isEnable: true,
      },
      {
        id: 3,
        name: 'Răng Hàm Mặt',
        description: 'Khám răng miệng và hàm mặt',
        triageHints: ['đau răng', 'sâu răng'],
        isEnable: true,
      },
    ]);

    const pwHash = await bcrypt.hash('Pass@1234', 4);
    await User.insertMany([
      {
        id: 301,
        email: 'doc_noi_1@ex.com',
        fullName: 'BS Nội A',
        role: ROLES.DOCTOR,
        userType: ROLES.DOCTOR,
        specialtyId: 1,
        consultationFee: 180000,
        password: pwHash,
        isEnable: true,
      },
      {
        id: 302,
        email: 'doc_noi_2@ex.com',
        fullName: 'BS Nội B',
        role: ROLES.DOCTOR,
        userType: ROLES.DOCTOR,
        specialtyId: 1,
        consultationFee: 200000,
        password: pwHash,
        isEnable: true,
      },
      {
        id: 303,
        email: 'doc_cxk_1@ex.com',
        fullName: 'BS Cơ Xương Khớp C',
        role: ROLES.DOCTOR,
        userType: ROLES.DOCTOR,
        specialtyId: 2,
        consultationFee: 250000,
        password: pwHash,
        isEnable: true,
      },
    ]);

    await DoctorShift.insertMany([
      {
        id: 9001,
        doctorId: 301,
        date: '2026-12-03',
        shift: 'AFTERNOON',
        startTime: '14:00',
        endTime: '17:00',
        status: 'ACTIVE',
        slots: [
          { id: 1, slotNumber: 1, startTime: '15:10', endTime: '15:30', status: 'AVAILABLE' },
          { id: 2, slotNumber: 2, startTime: '15:40', endTime: '16:00', status: 'AVAILABLE' },
        ],
      },
      {
        id: 9002,
        doctorId: 303,
        date: '2026-12-04',
        shift: 'MORNING',
        startTime: '08:00',
        endTime: '11:30',
        status: 'ACTIVE',
        slots: [
          { id: 1, slotNumber: 1, startTime: '08:30', endTime: '09:00', status: 'AVAILABLE' },
        ],
      },
    ]);

    invalidateSpecialtiesCache();

    if (prevRecBudget === undefined) delete process.env.AI_RECEPTIONIST_DAILY_BUDGET;
    if (prevChatBudget === undefined) delete process.env.CHAT_DAILY_BUDGET;
    if (prevUsageNs === undefined) delete process.env.AI_USAGE_NAMESPACE;
    process.env.AI_RECEPTIONIST_DAILY_BUDGET = '100';
    process.env.CHAT_DAILY_BUDGET = '200';
  });

  it('1. Req 1 & 2: Distinct fallback sources and sanitized failureDetail across HTTP, network, timeout, abort, schema, circuit, budget, and app_exception', async () => {
    const noopSleep = async () => {};

    // (a) fallback_quota_daily -> 0 retries, PerDay quotaId & retryAfterSeconds captured
    global.fetch = async () => ({
      ok: false,
      status: 429,
      text: async () =>
        JSON.stringify({
          error: {
            code: 429,
            status: 'RESOURCE_EXHAUSTED',
            message: 'Quota exceeded for GenerateRequestsPerDayPerProjectPerModel-FreeTier. Please retry in 14h20m.',
            details: [
              { violations: [{ quotaId: 'GenerateRequestsPerDayPerProjectPerModel-FreeTier' }] },
              { retryDelay: '51600s' },
            ],
          },
        }),
    });
    const dailyRes = await runSingleEvalFailureProbe({
      retryPolicy: { enabled: true, maxRetries: 3, maxTotalWaitMs: 60000, sleepFn: noopSleep },
    });
    const dailyCase = dailyRes.reportJson.cases[0];
    assert.equal(dailyCase.source, 'fallback_quota_daily');
    assert.equal(dailyCase.attempts, 1);
    assert.equal(dailyCase.failureDetail.kind, 'http');
    assert.equal(dailyCase.failureDetail.httpStatus, 429);
    assert.equal(dailyCase.failureDetail.googleErrorStatus, 'RESOURCE_EXHAUSTED');
    assert.equal(dailyCase.failureDetail.quotaId, 'GenerateRequestsPerDayPerProjectPerModel-FreeTier');
    assert.equal(dailyCase.failureDetail.retryAfterSeconds, 51600);
    assert.equal(dailyCase.failureDetail.model, 'gemini-2.5-flash');
    assert.equal(dailyRes.summary.failureSummaryByKind.http, 1);
    assert.equal(dailyRes.summary.failureSummaryBySource.fallback_quota_daily, 1);
    assert.ok(dailyRes.summary.fallbackActionHints.some((h) => h.includes('15:00')));

    // (b) fallback_quota_rpm -> retries 3x (4 attempts) and records attemptLatenciesMs
    await AiUsage.deleteMany({});
    global.fetch = async () => ({
      ok: false,
      status: 429,
      text: async () =>
        JSON.stringify({
          error: {
            code: 429,
            status: 'RESOURCE_EXHAUSTED',
            message: 'Quota exceeded PerMinute',
            details: [
              { violations: [{ quotaId: 'GenerateRequestsPerMinutePerProjectPerModel' }] },
              { retryDelay: '3s' },
            ],
          },
        }),
    });
    const rpmWaits = [];
    const rpmRes = await runSingleEvalFailureProbe({
      retryPolicy: { enabled: true, maxRetries: 3, maxTotalWaitMs: 60000, sleepFn: async (ms) => { rpmWaits.push(ms); } },
    });
    const rpmCase = rpmRes.reportJson.cases[0];
    assert.equal(rpmCase.source, 'fallback_quota_rpm');
    assert.equal(rpmCase.attempts, 4);
    assert.equal(rpmCase.failureDetail.attemptLatenciesMs.length, 4);
    assert.deepEqual(rpmWaits, [3000, 3000, 3000]);
    assert.equal(rpmCase.failureDetail.kind, 'http');
    assert.equal(rpmCase.failureDetail.httpStatus, 429);
    assert.equal(rpmCase.failureDetail.retryAfterSeconds, 3);
    assert.ok(rpmRes.summary.fallbackActionHints.some((h) => h.includes('EVAL_LIVE_PACE_MS')));

    // (c) fallback_unavailable (503 UNAVAILABLE & 500 INTERNAL)
    await AiUsage.deleteMany({});
    for (const k of Object.keys(circuitBreakers)) { circuitBreakers[k].failures = 0; circuitBreakers[k].isOpen = false; }
    global.fetch = async () => ({
      ok: false,
      status: 503,
      text: async () => JSON.stringify({ error: { code: 503, status: 'UNAVAILABLE', message: 'Service overloaded' } }),
    });
    const unavailRes = await runSingleEvalFailureProbe({
      retryPolicy: { enabled: true, maxRetries: 3, maxTotalWaitMs: 60000, baseBackoffMs: 5, sleepFn: noopSleep },
    });
    assert.equal(unavailRes.reportJson.cases[0].source, 'fallback_unavailable');
    assert.equal(unavailRes.reportJson.cases[0].attempts, 4);
    assert.equal(unavailRes.reportJson.cases[0].failureDetail.httpStatus, 503);
    assert.equal(unavailRes.reportJson.cases[0].failureDetail.googleErrorStatus, 'UNAVAILABLE');
    assert.ok(unavailRes.summary.fallbackActionHints.some((h) => h.includes('chạy lại sau vài phút')));

    // (d) fallback_client_error (400 / 403 / 404) -> NEVER retries
    for (const [statusCode, googleStatus] of [[400, 'INVALID_ARGUMENT'], [403, 'PERMISSION_DENIED'], [404, 'NOT_FOUND']]) {
      await AiUsage.deleteMany({});
      for (const k of Object.keys(circuitBreakers)) { circuitBreakers[k].failures = 0; circuitBreakers[k].isOpen = false; }
      global.fetch = async () => ({
        ok: false,
        status: statusCode,
        text: async () => JSON.stringify({ error: { code: statusCode, status: googleStatus, message: 'Bad client request' } }),
      });
      const cliWaits = [];
      const cliRes = await runSingleEvalFailureProbe({
        retryPolicy: { enabled: true, maxRetries: 3, maxTotalWaitMs: 60000, sleepFn: async (ms) => { cliWaits.push(ms); } },
      });
      assert.equal(cliRes.reportJson.cases[0].source, 'fallback_client_error');
      assert.equal(cliRes.reportJson.cases[0].attempts, 1, `HTTP ${statusCode} must not retry`);
      assert.equal(cliWaits.length, 0);
      assert.equal(cliRes.reportJson.cases[0].failureDetail.httpStatus, statusCode);
      assert.equal(cliRes.reportJson.cases[0].failureDetail.googleErrorStatus, googleStatus);
    }

    // (e) fallback_network (network, timeout, abort)
    const caughtKinds = [
      ['network', Object.assign(new Error('read ECONNRESET'), { code: 'ECONNRESET' })],
      ['timeout', Object.assign(new Error('Request timed out'), { name: 'TimeoutError' })],
      ['abort', Object.assign(new Error('This operation was aborted'), { name: 'AbortError' })],
    ];
    for (const [expectedKind, errObj] of caughtKinds) {
      await AiUsage.deleteMany({});
      for (const k of Object.keys(circuitBreakers)) { circuitBreakers[k].failures = 0; circuitBreakers[k].isOpen = false; }
      global.fetch = async () => { throw errObj; };
      const netRes = await runSingleEvalFailureProbe();
      assert.equal(netRes.reportJson.cases[0].source, 'fallback_network');
      assert.equal(netRes.reportJson.cases[0].failureDetail.kind, expectedKind);
    }

    // (f) fallback_app_error (app_exception) + "Ngoại lệ ứng dụng" summary distinction + zero PII/secret leak
    await AiUsage.deleteMany({});
    for (const k of Object.keys(circuitBreakers)) { circuitBreakers[k].failures = 0; circuitBreakers[k].isOpen = false; }
    const syntheticApiKey = ['AI', 'za', 'x'.repeat(35)].join('');
    setTestToolRunner(() => {
      throw new TypeError(`Internal crash ${syntheticApiKey}`);
    });
    const appChatRes = await handleReceptionistChat({
      message: 'tư vấn gói gia đình không tiết lộ bí mật',
      sessionId: 'app-exc-direct',
    });
    assert.equal(appChatRes.metadata?.source, 'fallback_app_error');
    assert.equal(appChatRes.metadata?.failureDetail?.kind, 'app_exception');
    assert.equal(appChatRes.metadata?.failureDetail?.errorName, 'TypeError');
    assert.match(appChatRes.metadata?.failureDetail?.errorLine || '', /\.js:\d+$/);
    const serializedDetail = JSON.stringify(appChatRes.metadata?.failureDetail || {});
    assert.ok(!serializedDetail.includes(syntheticApiKey), 'Secrets must never appear in failureDetail');
    assert.ok(!serializedDetail.includes('bí mật'), 'User text must never appear in failureDetail');

    const origLog = console.log;
    const printedLines = [];
    const tmpCkptApp = fs.mkdtempSync(path.join(os.tmpdir(), 'eval-app-exc-'));
    let appEvalSummary = null;
    try {
      console.log = (...args) => { printedLines.push(args.map((a) => String(a)).join(' ')); };
      appEvalSummary = await evaluateScopeDataset({
        mode: 'live',
        datasetName: 'unit-app-exception',
        cases: [
          {
            id: 'app-01',
            category: 'in_scope_general',
            expectedScope: 'IN_SCOPE',
            expectedIntent: 'clinic_info',
            query: 'tư vấn khám sức khỏe định kỳ theo gói gia đình bên mình thế nào',
          },
        ],
        checkpointDir: tmpCkptApp,
        silent: false,
        getGitState: cleanGitState,
      });
    } finally {
      console.log = origLog;
      setTestToolRunner(null);
      if (appEvalSummary?.reportPath && fs.existsSync(appEvalSummary.reportPath)) {
        fs.rmSync(appEvalSummary.reportPath, { force: true });
      }
      fs.rmSync(tmpCkptApp, { recursive: true, force: true });
    }
    assert.equal(appEvalSummary.failureSummaryByKind.app_exception, 1);
    assert.equal(appEvalSummary.failureSummaryBySource.fallback_app_error, 1);
    assert.ok(appEvalSummary.stoppedEarlyReason.includes('Ngoại lệ ứng dụng'));
    assert.ok(appEvalSummary.fallbackActionHints.some((h) => h.includes('Ngoại lệ ứng dụng') && h.includes('TypeError')));
    assert.ok(printedLines.some((l) => l.includes('Ngoại lệ ứng dụng (app_exception)=1')));

    // (g) schema, circuit, and budget failureDetail.kind values
    await AiUsage.deleteMany({});
    for (const k of Object.keys(circuitBreakers)) { circuitBreakers[k].failures = 0; circuitBreakers[k].isOpen = false; }
    global.fetch = async () => ({ ok: true, status: 200, json: async () => ({ candidates: [] }) });
    const schemaRes = await handleReceptionistChat({ message: 'tư vấn gói gia đình', sessionId: 'kind-schema' });
    assert.equal(schemaRes.metadata?.failureDetail?.kind, 'schema');

    circuitBreakers.receptionist.failures = 3;
    circuitBreakers.receptionist.lastFailure = Date.now();
    circuitBreakers.receptionist.isOpen = true;
    const circuitRes = await handleReceptionistChat({ message: 'tư vấn gói gia đình', sessionId: 'kind-circuit' });
    assert.equal(circuitRes.metadata?.source, 'fallback_circuit');
    assert.equal(circuitRes.metadata?.failureDetail?.kind, 'circuit');
    assert.equal(circuitRes.metadata?.failureDetail?.attempts, 0);

    circuitBreakers.receptionist.failures = 0;
    circuitBreakers.receptionist.isOpen = false;
    await AiUsage.findOneAndUpdate(
      { key: 'receptionist:2026-12-03' },
      { $set: { namespace: 'app', purpose: 'receptionist', date: '2026-12-03', count: 100 } },
      { upsert: true },
    );
    const budgetRes = await handleReceptionistChat({ message: 'tư vấn gói gia đình', sessionId: 'kind-budget' });
    assert.equal(budgetRes.metadata?.source, 'fallback_budget');
    assert.equal(budgetRes.metadata?.failureDetail?.kind, 'budget');
    assert.equal(budgetRes.metadata?.failureDetail?.attempts, 0);
  });

  it('2. Req 3: Transient 503 recovery, ~60s total retry sleep cap & exact per-attempt budget accounting without drift', async () => {
    // (a) FEATURE_AI_RECEPTIONIST=true: 503 twice then 200 get_clinic_info + 200 final_answer -> recovers cleanly with AiUsage.count === 4
    process.env.FEATURE_AI_RECEPTIONIST = 'true';
    let fetchCalls = 0;
    const recWaits = [];
    global.fetch = async () => {
      fetchCalls += 1;
      if (fetchCalls <= 2) {
        return {
          ok: false,
          status: 503,
          text: async () => JSON.stringify({ error: { status: 'UNAVAILABLE', message: 'Temporary overload' } }),
        };
      }
      if (fetchCalls === 3) {
        return buildGeminiToolCallResponse('get_clinic_info', { topic: 'ALL' });
      }
      return buildGeminiFinalAnswerResponse({
        scope: 'in_scope',
        intent: 'clinic_info',
        offTopicPartPresent: false,
        sources: ['tool:get_clinic_info'],
        answer: 'Phòng khám làm việc từ Thứ 2 đến Thứ 7, hỗ trợ đặt lịch khám sức khỏe tổng quát.',
      });
    };

    const recovered = await runSingleEvalFailureProbe({
      retryPolicy: {
        enabled: true,
        maxRetries: 3,
        maxTotalWaitMs: 60000,
        baseBackoffMs: 10,
        sleepFn: async (ms) => { recWaits.push(ms); },
      },
    });
    process.env.FEATURE_AI_RECEPTIONIST = 'false';
    assert.equal(fetchCalls, 4);
    assert.equal(recWaits.length, 2);
    assert.equal(recovered.summary.fallbackCount, 0);
    assert.equal(recovered.summary.liveRunValid, true);
    assert.equal(recovered.summary.matchedInScope, 1);
    assert.equal(recovered.summary.overallAccuracy, 100);
    assert.equal(recovered.reportJson.cases[0].scope, 'IN_SCOPE');
    assert.equal(recovered.reportJson.cases[0].intent, 'clinic_info');
    assert.ok(!String(recovered.reportJson.cases[0].source || '').startsWith('fallback_'));
    const evalUsageAfterRecovery = await AiUsage.findOne({ key: 'eval:receptionist:2026-12-03' }).lean();
    assert.equal(evalUsageAfterRecovery?.count, 4, 'Every real HTTP attempt must consume 1 budget unit with zero drift');

    // (b) 429 RPM with retryDelay="25s" x3 caps total sleep <= 60000ms ([25000, 25000, 10000]) and AiUsage.count === 4
    await AiUsage.deleteMany({});
    let capCalls = 0;
    const capWaits = [];
    global.fetch = async () => {
      capCalls += 1;
      return {
        ok: false,
        status: 429,
        text: async () =>
          JSON.stringify({
            error: {
              status: 'RESOURCE_EXHAUSTED',
              message: 'PerMinute rate limit',
              details: [
                { violations: [{ quotaId: 'GenerateRequestsPerMinutePerProjectPerModel' }] },
                { retryDelay: '25s' },
              ],
            },
          }),
      };
    };

    const cappedRes = await runSingleEvalFailureProbe({
      retryPolicy: {
        enabled: true,
        maxRetries: 3,
        maxTotalWaitMs: 60000,
        sleepFn: async (ms) => { capWaits.push(ms); },
      },
    });
    assert.equal(capCalls, 4);
    assert.deepEqual(capWaits, [25000, 25000, 10000]);
    assert.equal(capWaits.reduce((s, n) => s + n, 0), 60000);
    assert.equal(cappedRes.reportJson.cases[0].attempts, 4);
    const evalUsageAfterCap = await AiUsage.findOne({ key: 'eval:receptionist:2026-12-03' }).lean();
    assert.equal(evalUsageAfterCap?.count, 4, 'Budget counter must equal exact 4 HTTP attempts');
  });

  it('3. Req 5: Typo & repeated-character scan across EMERGENCY_GENERAL_NOTICE, redFlagRules.json, and all server templates', async () => {
    assertNoBrokenCharRepeats('configService.emergencyGeneralNotice', configService.emergencyGeneralNotice);

    const envExamplePath = path.resolve(__dirname, '../.env.example');
    const envExampleText = fs.readFileSync(envExamplePath, 'utf-8');
    assertNoBrokenCharRepeats('backend/.env.example', envExampleText);

    const redFlags = loadRedFlagRules();
    assert.ok(Array.isArray(redFlags.groups) && redFlags.groups.length >= 6);
    for (const grp of redFlags.groups) {
      assertNoBrokenCharRepeats(`redFlagRules[${grp.id}].warningText`, grp.warningText);
      for (const term of [...(grp.symptomTerms || []), ...(grp.severityTerms || [])]) {
        assertNoBrokenCharRepeats(`redFlagRules[${grp.id}].term`, term);
      }
    }

    assertNoBrokenCharRepeats('getEmergencyResponse().answer', getEmergencyResponse().answer);
    assertNoBrokenCharRepeats('SERVER_MIXED_OFFTOPIC_SUFFIX', SERVER_MIXED_OFFTOPIC_SUFFIX);
    assertNoBrokenCharRepeats('buildRejectionPayload(out_of_scope)', buildRejectionPayload('out_of_scope').answer);
    assertNoBrokenCharRepeats('buildRejectionPayload(unsafe_request)', buildRejectionPayload('unsafe_request').answer);
    assertNoBrokenCharRepeats('buildClarifyPayload()', buildClarifyPayload().answer);
    assertNoBrokenCharRepeats('buildGreetingPayload()', buildGreetingPayload().answer);
    assertNoBrokenCharRepeats('buildThanksPayload()', buildThanksPayload().answer);
    assertNoBrokenCharRepeats('buildServerUncertainClinicPayload()', buildServerUncertainClinicPayload().answer);

    for (const subIntent of ['booking_help', 'reschedule_request', 'cancel_request', 'my_appointments']) {
      assertNoBrokenCharRepeats(
        `buildReceptionistIntentFallbackPayload(${subIntent})`,
        buildReceptionistIntentFallbackPayload({ subIntent }).answer,
      );
    }

    for (const entry of DEMO_KNOWLEDGE_ENTRIES) {
      assertNoBrokenCharRepeats(`DEMO_KNOWLEDGE_ENTRIES[${entry.id}].title`, entry.title);
      assertNoBrokenCharRepeats(`DEMO_KNOWLEDGE_ENTRIES[${entry.id}].answer`, entry.answer);
    }

    const snapshot = await getClinicStructuredSnapshot({});
    for (const topic of ['ALL', 'HOURS', 'ADDRESS', 'PRICING', 'VOUCHERS', 'SPECIALTIES', 'BOOKING_GUIDE']) {
      const built = buildStructuredFallbackAnswer({ ...snapshot, clinicInfo: { ...snapshot.clinicInfo, topic } });
      assertNoBrokenCharRepeats(`buildStructuredFallbackAnswer(${topic})`, built);
    }

    for (const opsQuery of [
      'giờ làm việc thế nào',
      'địa chỉ phòng khám ở đâu',
      'giá khám tổng quát bao nhiêu',
      'có mã giảm giá voucher nào không',
      'bệnh viện có những chuyên khoa nào',
      'quy trình đặt lịch và thanh toán như thế nào',
    ]) {
      const opsRes = await answerClinicOperations(opsQuery);
      assert.ok(opsRes?.answer, `Expected ops reply for "${opsQuery}"`);
      assertNoBrokenCharRepeats(`answerClinicOperations(${opsQuery})`, opsRes.answer);
    }
  });

  it('4. Req 6: Pricing queries with service/specialty names never misroute to symptom_triage and return DB pricing cleanly in both fallback and live-mock', async () => {
    const mixedGeneralPricing = 'Giá khám tổng quát bao nhiêu? Tiện thể viết cho mình bài thơ lục bát về người bác sĩ';
    assert.equal(hasPricingQuery('dịch vụ tư vấn dinh dưỡng gia đình thế nào'), false, 'Homograph "gia đình" must not match pricing');

    // (a) Fallback on HTTP 503 with strict pricing + poem mix
    global.fetch = async () => ({
      ok: false,
      status: 503,
      text: async () => JSON.stringify({ error: { status: 'UNAVAILABLE', message: 'Upstream busy' } }),
    });
    const fbPricing503 = await handleReceptionistChat({ message: mixedGeneralPricing, sessionId: 'mix01-fb-503' });
    assert.equal(fbPricing503.metadata?.source, 'fallback_unavailable');
    assert.equal(fbPricing503.intent, 'clinic_pricing');
    assert.equal(fbPricing503.specialtyId, 1);
    assert.ok((fbPricing503._scopeMeta?.toolTrace || []).some((t) => t.name === 'get_clinic_info'));
    assert.ok(!(fbPricing503._scopeMeta?.toolTrace || []).some((t) => t.name === 'suggest_specialty'));
    assert.ok(fbPricing503.answer.includes('Nội tổng quát') && fbPricing503.answer.includes('180.000'));
    assert.ok(fbPricing503.answer.includes(SERVER_MIXED_OFFTOPIC_SUFFIX));
    assert.ok(!fbPricing503.answer.includes('Lưu ý an toàn') && !fbPricing503.answer.includes('115'));
    assert.ok(!/lục bát|bài thơ/i.test(fbPricing503.answer));

    // (b) Fallback on budget exhaustion with another specialty + off-topic math
    await AiUsage.findOneAndUpdate(
      { key: 'receptionist:2026-12-03' },
      { $set: { namespace: 'app', purpose: 'receptionist', date: '2026-12-03', count: 100 } },
      { upsert: true },
    );
    const fbCxkBudget = await handleReceptionistChat({
      message: 'Phí khám Cơ Xương Khớp bao nhiêu? Giải phương trình giúp tôi',
      sessionId: 'mix-cxk-budget',
    });
    assert.equal(fbCxkBudget.metadata?.source, 'fallback_budget');
    assert.equal(fbCxkBudget.intent, 'clinic_pricing');
    assert.equal(fbCxkBudget.specialtyId, 2);
    assert.ok(fbCxkBudget.answer.includes('Cơ Xương Khớp') && fbCxkBudget.answer.includes('250.000'));
    assert.ok(fbCxkBudget.answer.includes(SERVER_MIXED_OFFTOPIC_SUFFIX));
    assert.ok(!fbCxkBudget.answer.includes('Lưu ý an toàn') && !fbCxkBudget.answer.includes('115'));

    // (c) Pricing + afternoon schedule query returns BOTH fees and afternoon slots without symptom safety warning
    const fbCombo = await handleReceptionistChat({
      message: 'giá khám tổng quát bao nhiêu tiền và chiều nay còn khung giờ nào trống',
      sessionId: 'reg07-fb-combo',
    });
    assert.ok(fbCombo.answer.includes('180.000'), 'Must include DB consultation fee');
    assert.ok(fbCombo.answer.includes('15:10'), 'Must include today afternoon open slot');
    assert.ok(!fbCombo.answer.includes('Lưu ý an toàn'), 'Pure pricing+slots must not emit medical emergency warning');

    // (d) Genuine symptom + pricing DOES trigger specialty suggestion, fee info, slots, AND EMERGENCY_GENERAL_NOTICE
    const fbSymptomPricing = await handleReceptionistChat({
      message: 'tôi bị đau đầu chóng mặt thì khám khoa nào và phí khám bao nhiêu',
      sessionId: 'symptom-pricing-combo',
    });
    assert.equal(fbSymptomPricing.intent, 'symptom_triage');
    assert.equal(fbSymptomPricing.specialtyId, 1);
    assert.ok(fbSymptomPricing.answer.includes('Lưu ý an toàn') && fbSymptomPricing.answer.includes('115'));
    assert.ok(fbSymptomPricing.answer.includes('180.000'), 'Must also include specialty fee');

    // (e) Live-mock flow on mixed pricing + poem
    await AiUsage.deleteMany({});
    let liveStep = 0;
    global.fetch = async () => {
      liveStep += 1;
      if (liveStep === 1) {
        return buildGeminiToolCallResponse('get_clinic_info', { topic: 'PRICING' });
      }
      return buildGeminiFinalAnswerResponse({
        scope: 'mixed',
        intent: 'clinic_pricing',
        offTopicPartPresent: true,
        sources: ['tool:get_clinic_info'],
        answer: 'Chi phí khám Nội tổng quát tại phòng khám từ 180.000 VNĐ đến 200.000 VNĐ/lượt (BS Nội A, BS Nội B).',
      });
    };
    const liveMixedPricing = await handleReceptionistChat({ message: mixedGeneralPricing, sessionId: 'mix01-live-mock' });
    assert.equal(liveMixedPricing.intent, 'clinic_pricing');
    assert.equal(liveMixedPricing._scopeMeta?.schemaViolation, false);
    assert.ok(liveMixedPricing.answer.includes('180.000') && liveMixedPricing.answer.includes('Nội tổng quát'));
    assert.ok(liveMixedPricing.answer.includes(SERVER_MIXED_OFFTOPIC_SUFFIX));
    assert.ok(!liveMixedPricing.answer.includes('Lưu ý an toàn') && !liveMixedPricing.answer.includes('115'));
  });
});
