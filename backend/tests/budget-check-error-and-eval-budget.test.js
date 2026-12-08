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
  circuitBreakers,
  setUsageNamespace,
  setEvalRetryPolicy,
  setTestToolRunner,
} = require('../src/services/gemini.client');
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
});
