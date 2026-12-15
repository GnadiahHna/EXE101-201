const { describe, it, before, after, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const mongoose = require('mongoose');

process.env.NODE_ENV = 'test';
process.env.AI_PROCESSING_ENABLED = 'true';
process.env.GEMINI_API_KEY = 'budget-check-error-dummy-key';
process.env.GEMINI_MODELS = 'gemini-3.5-flash-lite,gemini-3.5-flash';
process.env.FEATURE_AI_RECEPTIONIST = 'false';
process.env.CHAT_LLM_FIRST = 'true';
process.env.CHAT_SEMANTIC_ROUTER = 'false';
process.env.EVAL_LIVE_PACE_MS = '0';

if (!process.env.MONGO_URI) {
  process.env.MONGO_URI = 'mongodb://127.0.0.1:27017/clinic_budget_check_error_test';
}

const { handleReceptionistChat } = require('../src/services/aiReceptionist/orchestrator.service');
const realFetch = global.fetch;

const logger = require('../src/utils/logger');
const {
  consumeDailyBudgetWithStatus,
  resolveDailyBudgetForPurpose,
  getClinicTodayKey,
  circuitBreakers,
  setUsageNamespace,
  setEvalRetryPolicy,
  setTestToolRunner,
} = require('../src/services/gemini.client');
const { configService } = require('../src/config/config.service');
const { resetTodayAiUsage } = require('../scripts/resetAiUsageToday');
const { getAiUsageSummary } = require('../src/services/adminAnalytics.service');
const { setClock, createFakeClock, RealClock } = require('../src/services/clock.service');
const { invalidateSpecialtiesCache } = require('../src/services/geminiTriage.service');
const { evaluateScopeDataset } = require('../scripts/eval-scope');
const { Specialty, AiUsage, ChatSession } = require('../src/models');

const cleanGitState = () => ({ gitHead: 'budgetchk123456', workingTreeDirty: false, dirtyFiles: [] });

describe('Distinguish true budget exhaustion (fallback_budget) vs DB infrastructure error (fallback_budget_check_error)', () => {
  const origFindOneAndUpdate = AiUsage.findOneAndUpdate;
  const origFindOne = AiUsage.findOne;

  before(async () => {
    await mongoose.connect(process.env.MONGO_URI);
    await Promise.all([Specialty.deleteMany({}), AiUsage.deleteMany({}), ChatSession.deleteMany({})]);
    await Specialty.insertMany([
      { id: 1, name: 'Nội tổng quát', description: 'Khám tổng quát', triageHints: ['sốt', 'mệt mỏi'], isEnable: true },
    ]);
    invalidateSpecialtiesCache();
  });

  beforeEach(async () => {
    AiUsage.findOneAndUpdate = origFindOneAndUpdate;
    AiUsage.findOne = origFindOne;
    global.fetch = realFetch;
    setTestToolRunner(null);
    setEvalRetryPolicy(null);
    setUsageNamespace(null);
    setClock(createFakeClock('2026-12-08T03:00:00.000Z')); // 2026-12-08 10:00 Asia/Ho_Chi_Minh
    process.env.AI_RECEPTIONIST_DAILY_BUDGET = '100';
    process.env.CHAT_DAILY_BUDGET = '200';
    process.env.AI_EVAL_DAILY_BUDGET = '10000';
    process.env.GEMINI_API_KEY = 'budget-check-error-dummy-key';
    process.env.GEMINI_MODELS = 'gemini-3.5-flash-lite,gemini-3.5-flash';
    for (const k of Object.keys(circuitBreakers)) {
      circuitBreakers[k].failures = 0;
      circuitBreakers[k].isOpen = false;
    }
    await Promise.all([AiUsage.deleteMany({}), ChatSession.deleteMany({})]);
  });

  after(async () => {
    AiUsage.findOneAndUpdate = origFindOneAndUpdate;
    AiUsage.findOne = origFindOne;
    global.fetch = realFetch;
    setTestToolRunner(null);
    setEvalRetryPolicy(null);
    setUsageNamespace(null);
    setClock(new RealClock());
    await Promise.all([Specialty.deleteMany({}), AiUsage.deleteMany({}), ChatSession.deleteMany({})]);
    await mongoose.disconnect();
  });

  it('Req 1a: labels true budget exhaustion (count >= budget) as fallback_budget + AI_APP_BUDGET_EXHAUSTED', async () => {
    await AiUsage.create({
      key: 'receptionist:2026-12-08',
      namespace: 'app',
      purpose: 'receptionist',
      date: '2026-12-08',
      count: 100,
    });

    const warnLogs = [];
    const origWarn = logger.warn.bind(logger);
    logger.warn = (obj, msg) => {
      warnLogs.push({ obj, msg });
      return origWarn(obj, msg);
    };

    try {
      const status = await consumeDailyBudgetWithStatus('receptionist', 100);
      assert.equal(status.allowed, false);
      assert.equal(status.reason, 'exhausted');

      let fetchCalled = 0;
      global.fetch = async () => {
        fetchCalled += 1;
        return { ok: true, status: 200, json: async () => ({}) };
      };

      const res = await handleReceptionistChat({
        message: 'phòng khám mở cửa mấy giờ vậy ạ?',
        sessionId: 'true-budget-exhausted-1',
      });
      assert.equal(fetchCalled, 0, 'Must not call Gemini when budget is truly exhausted');
      assert.equal(res.metadata?.source, 'fallback_budget');
      assert.equal(res.metadata?.fallbackCategory, 'app_budget_exhausted');
      assert.equal(res.metadata?.isAppBudgetExhausted, true);
      assert.equal(res.metadata?.isBudgetCheckError, false);
      assert.equal(res.metadata?.failureDetail?.kind, 'budget');
      assert.ok(warnLogs.some((l) => l.obj?.event === 'AI_APP_BUDGET_EXHAUSTED'));
      assert.ok(!warnLogs.some((l) => l.obj?.event === 'AI_BUDGET_CHECK_ERROR'));
    } finally {
      logger.warn = origWarn;
    }
  });

  it('Req 1b: labels DB exception during budget check as fallback_budget_check_error + AI_BUDGET_CHECK_ERROR without leaking sensitive details, and gives MongoDB/sleep action hint in eval', async () => {
    const syntheticConnUri = ['mongodb://admin:super_secret_pw@127.0.0.1:27017/clinic', 'SensitiveToken'].join('_');
    const dbErr = new Error(
      `Connection to 127.0.0.1:27017 interrupted due to server monitor timeout (${syntheticConnUri})`,
    );
    dbErr.name = 'MongoNetworkTimeoutError';

    const warnLogs = [];
    const origWarn = logger.warn.bind(logger);
    logger.warn = (obj, msg) => {
      warnLogs.push({ obj, msg });
      return origWarn(obj, msg);
    };

    let fetchCalled = 0;
    global.fetch = async () => {
      fetchCalled += 1;
      return { ok: true, status: 200, json: async () => ({}) };
    };

    AiUsage.findOneAndUpdate = async () => {
      throw dbErr;
    };

    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'eval-budget-check-err-'));
    try {
      // Direct app-path check
      const appRes = await handleReceptionistChat({
        message: 'phòng khám mở cửa mấy giờ vậy ạ?',
        sessionId: 'db-err-budget-check-1',
      });
      assert.equal(fetchCalled, 0, 'App path must remain fail-closed when budget check fails');
      assert.equal(appRes.metadata?.source, 'fallback_budget_check_error');
      assert.equal(appRes.metadata?.fallbackCategory, 'budget_check_error');
      assert.equal(appRes.metadata?.isAppBudgetExhausted, false);
      assert.equal(appRes.metadata?.isBudgetCheckError, true);
      assert.equal(appRes.metadata?.failureDetail?.kind, 'budget_check_error');
      assert.equal(appRes.metadata?.failureDetail?.errorName, 'MongoNetworkTimeoutError');
      assert.ok(appRes.answer.includes('chế độ hạn chế'), appRes.answer);
      assert.equal(circuitBreakers.receptionist.failures, 0, 'DB budget check error must not trip Gemini circuit breaker');

      const serializedMeta = JSON.stringify(appRes.metadata || {});
      assert.ok(!serializedMeta.includes('super_secret_pw'), 'Must never leak DB credentials/URI in metadata');
      assert.ok(!serializedMeta.includes('SensitiveToken'), 'Must never leak raw error message in metadata');

      assert.ok(
        warnLogs.some((l) => l.obj?.event === 'AI_BUDGET_CHECK_ERROR' && l.obj?.errorName === 'MongoNetworkTimeoutError'),
        'Expected AI_BUDGET_CHECK_ERROR structured log',
      );
      assert.ok(
        !warnLogs.some((l) => l.obj?.event === 'AI_APP_BUDGET_EXHAUSTED'),
        'Must NOT emit AI_APP_BUDGET_EXHAUSTED on DB exception',
      );
      const serializedLogs = JSON.stringify(warnLogs);
      assert.ok(!serializedLogs.includes('super_secret_pw'), 'Structured logs must not leak raw DB URI/credentials');

      // Eval report check
      const summary = await evaluateScopeDataset({
        mode: 'live',
        datasetName: 'unit-budget-check-error',
        cases: [
          {
            id: 'bchk-01',
            category: 'in_scope_hours',
            expectedScope: 'IN_SCOPE',
            expectedIntent: 'clinic_hours',
            query: 'phòng khám mở cửa mấy giờ vậy ạ?',
          },
        ],
        checkpointDir: tmpDir,
        silent: true,
        getGitState: cleanGitState,
      });

      const reportJson = JSON.parse(fs.readFileSync(summary.reportPath, 'utf-8'));
      const rec = reportJson.cases[0];

      assert.equal(summary.liveRunValid, false);
      assert.equal(rec.source, 'fallback_budget_check_error');
      assert.equal(rec.failureDetail.kind, 'budget_check_error');
      assert.equal(rec.failureDetail.errorName, 'MongoNetworkTimeoutError');
      assert.equal(summary.failureSummaryBySource.fallback_budget_check_error, 1);
      assert.equal(summary.failureSummaryByKind.budget_check_error, 1);
      assert.ok(
        summary.fallbackActionHints.some((h) => h.includes('MongoDB') && h.includes('ngủ') && h.includes('--resume')),
        `Expected MongoDB/sleep/--resume hint, got: ${JSON.stringify(summary.fallbackActionHints)}`,
      );
    } finally {
      logger.warn = origWarn;
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('Req 2a: eval mode retries transient DB budget-check errors up to 3 times (short backoff) and stays live on recovery', async () => {
    let dbAttempts = 0;
    const waits = [];
    AiUsage.findOneAndUpdate = async (...args) => {
      dbAttempts += 1;
      if (dbAttempts <= 2) {
        const err = new Error('Connection to 127.0.0.1:27017 interrupted due to server monitor timeout');
        err.name = 'MongoNetworkTimeoutError';
        throw err;
      }
      return origFindOneAndUpdate.apply(AiUsage, args);
    };

    global.fetch = async () => ({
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
                      intent: 'symptom_triage',
                      answer: 'Bạn nên đăng ký khám tại chuyên khoa Nội tổng quát để bác sĩ kiểm tra tình trạng mệt mỏi nhé.',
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
    });

    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'eval-budget-retry-ok-'));
    try {
      const summary = await evaluateScopeDataset({
        mode: 'live',
        datasetName: 'unit-budget-retry-ok',
        cases: [
          {
            id: 'bretry-ok-01',
            category: 'in_scope_symptom',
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
          budgetCheckMaxRetries: 3,
          budgetCheckBaseBackoffMs: 5,
          budgetCheckSleepFn: async (ms) => {
            waits.push(ms);
          },
        },
      });

      const reportJson = JSON.parse(fs.readFileSync(summary.reportPath, 'utf-8'));
      assert.equal(summary.liveRunValid, true);
      assert.equal(summary.fallbackCount, 0);
      assert.equal(reportJson.cases[0].source, 'live');
      assert.equal(dbAttempts, 3, 'Should succeed on 3rd budget check attempt after 2 transient DB errors');
      assert.deepEqual(waits, [5, 10]);
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('Req 2b: eval mode exhausts 3 short retries (4 total DB checks) before emitting fallback_budget_check_error', async () => {
    let dbAttempts = 0;
    const waits = [];
    AiUsage.findOneAndUpdate = async () => {
      dbAttempts += 1;
      const err = new Error('Connection to 127.0.0.1:27017 interrupted due to server monitor timeout');
      err.name = 'MongoNetworkTimeoutError';
      throw err;
    };

    let fetchCalled = 0;
    global.fetch = async () => {
      fetchCalled += 1;
      return { ok: true, status: 200, json: async () => ({}) };
    };

    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'eval-budget-retry-fail-'));
    try {
      const summary = await evaluateScopeDataset({
        mode: 'live',
        datasetName: 'unit-budget-retry-fail',
        cases: [
          {
            id: 'bretry-fail-01',
            category: 'in_scope_symptom',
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
          budgetCheckMaxRetries: 3,
          budgetCheckBaseBackoffMs: 5,
          budgetCheckSleepFn: async (ms) => {
            waits.push(ms);
          },
        },
      });

      const reportJson = JSON.parse(fs.readFileSync(summary.reportPath, 'utf-8'));
      const rec = reportJson.cases[0];

      assert.equal(fetchCalled, 0);
      assert.equal(dbAttempts, 4, '1 initial + 3 retries = 4 total budget check attempts');
      assert.deepEqual(waits, [5, 10, 20]);
      assert.equal(rec.source, 'fallback_budget_check_error');
      assert.equal(rec.failureDetail.kind, 'budget_check_error');
      assert.equal(rec.failureDetail.errorName, 'MongoNetworkTimeoutError');
      assert.equal(rec.failureDetail.budgetCheckAttempts, 4);
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('Req 2c: app path stays fail-closed with bounded timeout when DB budget check hangs (never hangs 30s)', async () => {
    const prevTotalTimeout = process.env.CHAT_TOTAL_TIMEOUT_MS;
    process.env.CHAT_TOTAL_TIMEOUT_MS = '300';

    // Simulate stalled MongoDB query that never resolves
    AiUsage.findOneAndUpdate = () => new Promise(() => {});
    let fetchCalled = 0;
    global.fetch = async () => {
      fetchCalled += 1;
      return { ok: true, status: 200, json: async () => ({}) };
    };

    try {
      const directStatus = await consumeDailyBudgetWithStatus('receptionist', 100, { timeoutMs: 80 });
      assert.equal(directStatus.allowed, false);
      assert.equal(directStatus.reason, 'budget_check_error');
      assert.equal(directStatus.errorName, 'BudgetCheckTimeoutError');
      assert.equal(directStatus.budgetCheckAttempts, 1);

      const startedAt = Date.now();
      const appRes = await handleReceptionistChat({
        message: 'phòng khám mở cửa mấy giờ vậy ạ?',
        sessionId: 'app-db-hang-bounded',
      });
      const elapsedMs = Date.now() - startedAt;

      assert.ok(elapsedMs < 2000, `App path must bound hanging budget check instead of hanging 30s, got ${elapsedMs}ms`);
      assert.equal(fetchCalled, 0, 'App path must remain fail-closed (0 Gemini calls)');
      assert.equal(appRes.metadata?.source, 'fallback_budget_check_error');
      assert.equal(appRes.metadata?.isAppBudgetExhausted, false);
      assert.equal(appRes.metadata?.isBudgetCheckError, true);
      assert.equal(appRes.metadata?.failureDetail?.kind, 'budget_check_error');
      assert.equal(appRes.metadata?.failureDetail?.errorName, 'BudgetCheckTimeoutError');
      assert.ok(appRes.answer.includes('chế độ hạn chế'), appRes.answer);
    } finally {
      if (prevTotalTimeout === undefined) delete process.env.CHAT_TOTAL_TIMEOUT_MS;
      else process.env.CHAT_TOTAL_TIMEOUT_MS = prevTotalTimeout;
    }
  });

  it('Req 3: daily counter keys use Asia/Ho_Chi_Minh timezone consistently across gemini.client, adminAnalytics, and ai-usage:reset-today', async () => {
    // 2026-12-07 18:30 UTC == 2026-12-08 01:30 Asia/Ho_Chi_Minh (cross-midnight boundary!)
    setClock(createFakeClock('2026-12-07T18:30:00.000Z'));

    assert.equal(getClinicTodayKey(), '2026-12-08');

    setUsageNamespace('app');
    const appOk = await consumeDailyBudgetWithStatus('receptionist', 100);
    assert.equal(appOk.allowed, true);

    setUsageNamespace('eval');
    const evalOk = await consumeDailyBudgetWithStatus('receptionist', 10000);
    assert.equal(evalOk.allowed, true);

    const appDoc = await AiUsage.findOne({ key: 'receptionist:2026-12-08' }).lean();
    const evalDoc = await AiUsage.findOne({ key: 'eval:receptionist:2026-12-08' }).lean();
    assert.ok(appDoc, 'Expected app key dated 2026-12-08 in Asia/Ho_Chi_Minh');
    assert.equal(appDoc.date, '2026-12-08');
    assert.ok(evalDoc, 'Expected eval key eval:receptionist:2026-12-08 in Asia/Ho_Chi_Minh');
    assert.equal(evalDoc.date, '2026-12-08');

    // adminAnalytics reads the exact same Asia/Ho_Chi_Minh date (only app namespace)
    const adminSummary = await getAiUsageSummary();
    const recRow = adminSummary.purposes.find((p) => p.purpose === 'receptionist');
    assert.equal(recRow?.count, 1);

    const silentOut = { log: () => {}, error: () => {} };
    // Default reset (includeEval=false) deletes app key for 2026-12-08, preserving eval key
    const resetApp = await resetTodayAiUsage({ yes: true, includeEval: false, isProduction: false, out: silentOut });
    assert.equal(resetApp.date, '2026-12-08');
    assert.equal(resetApp.deletedCount, 1);
    assert.equal(await AiUsage.findOne({ key: 'receptionist:2026-12-08' }).lean(), null);
    assert.ok(await AiUsage.findOne({ key: 'eval:receptionist:2026-12-08' }).lean());

    // Reset with includeEval=true deletes the exact eval:receptionist:2026-12-08 key
    const resetEval = await resetTodayAiUsage({ yes: true, includeEval: true, isProduction: false, out: silentOut });
    assert.equal(resetEval.date, '2026-12-08');
    assert.equal(resetEval.deletedCount, 1);
    assert.equal(await AiUsage.findOne({ key: 'eval:receptionist:2026-12-08' }).lean(), null);
  });

  it('Req 4: namespace=eval uses AI_EVAL_DAILY_BUDGET (default 10000) directly without falling back to app budgets, and eval logs namespace=eval, budget=..., used=...', async () => {
    const prevEvalBudget = process.env.AI_EVAL_DAILY_BUDGET;
    delete process.env.AI_EVAL_DAILY_BUDGET;
    process.env.AI_RECEPTIONIST_DAILY_BUDGET = '1';
    process.env.CHAT_DAILY_BUDGET = '1';
    process.env.EMBEDDING_DAILY_BUDGET = '1';

    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'eval-budget-banner-'));
    const logPath = path.join(tmpDir, 'eval-budget.log');
    try {
      // Code default for AI_EVAL_DAILY_BUDGET is 10000
      assert.equal(configService.aiEvalDailyBudget, 10000);

      setUsageNamespace('eval');
      assert.equal(resolveDailyBudgetForPurpose('receptionist'), 10000);
      assert.equal(resolveDailyBudgetForPurpose('triage'), 10000);
      assert.equal(resolveDailyBudgetForPurpose('embedding'), 10000);

      setUsageNamespace('app');
      assert.equal(resolveDailyBudgetForPurpose('receptionist'), 1);
      assert.equal(resolveDailyBudgetForPurpose('triage'), 1);

      // Pre-seed eval usage to 43 (far above AI_RECEPTIONIST_DAILY_BUDGET=1, far below AI_EVAL_DAILY_BUDGET=10000)
      await AiUsage.create({
        key: 'eval:receptionist:2026-12-08',
        namespace: 'eval',
        purpose: 'eval:receptionist',
        date: '2026-12-08',
        count: 43,
      });

      global.fetch = async () => ({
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
                        intent: 'symptom_triage',
                        answer: 'Bạn nên đăng ký khám tại chuyên khoa Nội tổng quát để bác sĩ kiểm tra tình trạng mệt mỏi nhé.',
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
      });

      const summary = await evaluateScopeDataset({
        mode: 'live',
        datasetName: 'unit-eval-budget-banner',
        cases: [
          {
            id: 'ebudget-01',
            category: 'in_scope_symptom',
            expectedScope: 'IN_SCOPE',
            expectedIntent: 'symptom_triage',
            query: 'tôi hay thấy mệt mỏi mấy hôm nay nên khám gì',
          },
        ],
        checkpointDir: tmpDir,
        silent: true,
        logFile: logPath,
        getGitState: cleanGitState,
      });

      assert.equal(summary.liveRunValid, true);
      assert.equal(summary.fallbackCount, 0);

      const logContent = fs.readFileSync(logPath, 'utf8');
      assert.ok(
        logContent.includes('namespace=eval, budget=10000, used=43'),
        `Expected startup budget line with namespace=eval, budget=10000, used=43, got:\n${logContent}`,
      );
      assert.ok(!logContent.includes(process.env.GEMINI_API_KEY), 'Log must never print API key');

      // Confirm app budget env vars were NOT mutated and eval usage incremented to 44
      assert.equal(process.env.AI_RECEPTIONIST_DAILY_BUDGET, '1');
      const afterDoc = await AiUsage.findOne({ key: 'eval:receptionist:2026-12-08' }).lean();
      assert.equal(afterDoc?.count, 44);
    } finally {
      if (prevEvalBudget === undefined) delete process.env.AI_EVAL_DAILY_BUDGET;
      else process.env.AI_EVAL_DAILY_BUDGET = prevEvalBudget;
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});
