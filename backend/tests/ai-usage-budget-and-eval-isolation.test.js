const { describe, it, before, after, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');
const mongoose = require('mongoose');
const bcrypt = require('bcryptjs');

process.env.NODE_ENV = 'test';
process.env.AI_PROCESSING_ENABLED = 'true';
process.env.GEMINI_API_KEY = 'ai-usage-budget-dummy-key';
process.env.GEMINI_MODELS = 'gemini-2.5-flash';
process.env.FEATURE_AI_RECEPTIONIST = 'false';
process.env.CHAT_LLM_FIRST = 'true';
process.env.CHAT_SEMANTIC_ROUTER = 'false';

if (!process.env.MONGO_URI) {
  process.env.MONGO_URI = 'mongodb://127.0.0.1:27017/clinic_ai_usage_budget_isolation_test';
}

const realFetch = global.fetch;

const app = require('../src/app');
const { handleReceptionistChat } = require('../src/services/aiReceptionist/orchestrator.service');
const {
  circuitBreakers,
  resetModelsCache,
  consumeDailyBudget,
  setUsageNamespace,
  getUsageNamespace,
} = require('../src/services/gemini.client');
const { getAiUsageSummary } = require('../src/services/adminAnalytics.service');
const { setClock, createFakeClock, RealClock } = require('../src/services/clock.service');
const { invalidateSpecialtiesCache } = require('../src/services/geminiTriage.service');
const { evaluateScopeDataset } = require('../scripts/eval-scope');
const { resetTodayAiUsage } = require('../scripts/resetAiUsageToday');
const scopeRegressionCases = require('./scope-regression.json');
const { logger } = require('../src/middlewares/logger.middleware');
const { Specialty, User, DoctorShift, AiUsage, ChatSession } = require('../src/models');
const { ROLES } = require('../src/constants/enums');
const { signAccessToken } = require('../src/utils/jwt');

let server;
let baseUrl;
let adminToken;

async function apiRequest(method, reqPath, { token, body } = {}) {
  const headers = {};
  if (token) headers.Authorization = `Bearer ${token}`;
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  const res = await realFetch(`${baseUrl}${reqPath}`, {
    method,
    headers,
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const json = await res.json().catch(() => ({}));
  return { status: res.status, body: json };
}

describe('Fallback Specific Schedule/Time, Budget vs Google Quota Telemetry, Eval Namespace Isolation & Reset CLI', () => {
  let prevRecBudget;
  let prevChatBudget;
  let prevUsageNs;

  before(async () => {
    if (mongoose.connection.readyState === 0) {
      await mongoose.connect(process.env.MONGO_URI);
    }
    await mongoose.connection.dropDatabase();
    await AiUsage.init();

    await new Promise((resolve) => {
      server = app.listen(0, '127.0.0.1', () => {
        const addr = server.address();
        baseUrl = `http://127.0.0.1:${addr.port}/api`;
        resolve();
      });
    });
  });

  after(async () => {
    setUsageNamespace(null);
    delete process.env.AI_USAGE_NAMESPACE;
    setClock(new RealClock());
    global.fetch = realFetch;
    if (server) {
      await new Promise((resolve) => server.close(resolve));
    }
    if (mongoose.connection.readyState !== 0) {
      await mongoose.connection.dropDatabase();
      await mongoose.disconnect();
    }
  });

  beforeEach(async () => {
    prevRecBudget = process.env.AI_RECEPTIONIST_DAILY_BUDGET;
    prevChatBudget = process.env.CHAT_DAILY_BUDGET;
    prevUsageNs = process.env.AI_USAGE_NAMESPACE;

    setUsageNamespace(null);
    delete process.env.AI_USAGE_NAMESPACE;
    process.env.AI_RECEPTIONIST_DAILY_BUDGET = '100';
    process.env.CHAT_DAILY_BUDGET = '200';
    process.env.CHAT_LLM_FIRST = 'true';
    process.env.AI_PROCESSING_ENABLED = 'true';
    process.env.GEMINI_API_KEY = 'ai-usage-budget-dummy-key';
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
      { id: 1, name: 'Nội tổng quát', description: 'Khám tổng quát', triageHints: ['đau đầu', 'sốt'], isEnable: true },
      { id: 2, name: 'Cơ Xương Khớp', description: 'Khám cơ xương khớp', triageHints: ['đau lưng', 'đau khớp'], isEnable: true },
      { id: 3, name: 'Răng Hàm Mặt', description: 'Khám răng hàm mặt', triageHints: ['đau răng'], isEnable: true },
      { id: 4, name: 'Mắt', description: 'Khám mắt', triageHints: ['mờ mắt'], isEnable: true },
      { id: 5, name: 'Tim mạch', description: 'Khám tim mạch', triageHints: ['đau ngực'], isEnable: true },
    ]);

    const pwHash = await bcrypt.hash('Pass@1234', 4);
    const adminUser = await User.create({
      id: 901,
      email: 'usage_admin@ex.com',
      fullName: 'Admin Usage',
      role: ROLES.ADMIN,
      userType: ROLES.ADMIN,
      password: pwHash,
      isEnable: true,
    });
    adminToken = signAccessToken(adminUser);

    await User.insertMany([
      {
        id: 202,
        email: 'doc_cxk@ex.com',
        fullName: 'BS CXK B',
        role: ROLES.DOCTOR,
        userType: ROLES.DOCTOR,
        specialtyId: 2,
        consultationFee: 220000,
        password: pwHash,
        isEnable: true,
      },
      {
        id: 205,
        email: 'doc_tm@ex.com',
        fullName: 'BS Tim Mach E',
        role: ROLES.DOCTOR,
        userType: ROLES.DOCTOR,
        specialtyId: 5,
        consultationFee: 280000,
        password: pwHash,
        isEnable: true,
      },
    ]);

    await DoctorShift.insertMany([
      {
        id: 8001,
        doctorId: 202,
        date: '2026-12-04',
        shift: 'MORNING',
        startTime: '08:00',
        endTime: '11:30',
        status: 'ACTIVE',
        slots: [
          { id: 1, slotNumber: 1, startTime: '08:30', endTime: '09:00', status: 'AVAILABLE' },
          { id: 2, slotNumber: 2, startTime: '09:30', endTime: '10:00', status: 'AVAILABLE' },
        ],
      },
      {
        id: 8002,
        doctorId: 205,
        date: '2026-12-03',
        shift: 'AFTERNOON',
        startTime: '13:30',
        endTime: '17:00',
        status: 'ACTIVE',
        slots: [
          { id: 1, slotNumber: 1, startTime: '14:40', endTime: '15:00', status: 'AVAILABLE' },
          { id: 2, slotNumber: 2, startTime: '15:30', endTime: '16:00', status: 'AVAILABLE' },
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

  it('1. Req 1: Specific specialty & time fallback ("chuyên khoa xương khớp ngày mai có ca không" + time-only) across budget/429/error/disabled with restricted-mode notice', async () => {
    const exactUiQuery = 'chuyên khoa xương khớp ngày mai có ca không';

    // (a) fallback_budget
    await AiUsage.findOneAndUpdate(
      { key: 'receptionist:2026-12-03' },
      { $set: { namespace: 'app', purpose: 'receptionist', date: '2026-12-03', count: 100 } },
      { upsert: true },
    );
    const fbBudget = await handleReceptionistChat({ message: exactUiQuery, sessionId: 'req1-budget' });
    assert.equal(fbBudget.metadata?.layer, 'FALLBACK_RULE');
    assert.equal(fbBudget.metadata?.source, 'fallback_budget');
    assert.equal(fbBudget.metadata?.restrictedMode, true);
    assert.equal(fbBudget.intent, 'booking_help');
    assert.equal(fbBudget.specialtyId, 2);
    assert.ok((fbBudget._scopeMeta?.toolTrace || []).some((t) => t.name === 'find_available_slots'));
    assert.ok(fbBudget.answer.includes('Cơ Xương Khớp'));
    assert.ok(fbBudget.answer.includes('ngày mai (4/12)'));
    assert.ok(fbBudget.answer.includes('08:30'));
    assert.ok(!fbBudget.answer.includes('Răng Hàm Mặt'), 'Must never dump clinic_specialties catalog');
    assert.ok(fbBudget.answer.includes('chế độ hạn chế'), 'Must state assistant is running in restricted mode');
    assert.equal(fbBudget.slotOptions.length, 2);

    // (b) fallback_quota_daily (429 PerDay)
    await AiUsage.deleteMany({});
    global.fetch = async () => ({
      ok: false,
      status: 429,
      text: async () => '{"error":{"message":"GenerateRequestsPerDayPerProjectPerModel-FreeTier exceeded"}}',
    });
    const fbQuota = await handleReceptionistChat({ message: exactUiQuery, sessionId: 'req1-quota' });
    assert.equal(fbQuota.metadata?.layer, 'FALLBACK_RULE');
    assert.equal(fbQuota.metadata?.source, 'fallback_quota_daily');
    assert.equal(fbQuota.intent, 'booking_help');
    assert.equal(fbQuota.specialtyId, 2);
    assert.ok(fbQuota.answer.includes('08:30') && fbQuota.answer.includes('chế độ hạn chế'));
    assert.ok(!fbQuota.answer.includes('Răng Hàm Mặt'));

    // (c) fallback_unavailable (500 upstream failure)
    for (const key of Object.keys(circuitBreakers)) {
      circuitBreakers[key].failures = 0;
      circuitBreakers[key].isOpen = false;
    }
    global.fetch = async () => ({ ok: false, status: 500, text: async () => 'upstream error' });
    const fbError = await handleReceptionistChat({ message: exactUiQuery, sessionId: 'req1-err' });
    assert.equal(fbError.metadata?.layer, 'FALLBACK_RULE');
    assert.equal(fbError.metadata?.source, 'fallback_unavailable');
    assert.equal(fbError.metadata?.failureDetail?.httpStatus, 500);
    assert.equal(fbError.metadata?.failureDetail?.kind, 'http');
    assert.equal(fbError.intent, 'booking_help');
    assert.equal(fbError.specialtyId, 2);
    assert.ok(fbError.answer.includes('08:30') && fbError.answer.includes('chế độ hạn chế'));

    // (d) fallback_disabled (AI_PROCESSING_ENABLED=false)
    process.env.AI_PROCESSING_ENABLED = 'false';
    const fbDisabled = await handleReceptionistChat({ message: exactUiQuery, sessionId: 'req1-disabled' });
    assert.equal(fbDisabled.metadata?.layer, 'FALLBACK_RULE');
    assert.equal(fbDisabled.metadata?.source, 'fallback_disabled');
    assert.equal(fbDisabled.intent, 'booking_help');
    assert.equal(fbDisabled.specialtyId, 2);
    assert.ok(fbDisabled.answer.includes('08:30') && fbDisabled.answer.includes('chế độ hạn chế'));

    // (e) Time-only query in fallback ("buổi chiều có ca khám nào không") -> calls find_available_slots, NEVER dumps catalog
    const fbTimeOnly = await handleReceptionistChat({
      message: 'buổi chiều có ca khám nào không',
      sessionId: 'req1-time-only',
    });
    assert.equal(fbTimeOnly.metadata?.layer, 'FALLBACK_RULE');
    assert.equal(fbTimeOnly.intent, 'booking_help');
    assert.ok((fbTimeOnly._scopeMeta?.toolTrace || []).some((t) => t.name === 'find_available_slots'));
    assert.ok(fbTimeOnly.answer.includes('15:30'), 'Must respect lead-time and surface afternoon slot 15:30');
    assert.ok(!fbTimeOnly.answer.includes('Răng Hàm Mặt'));
    assert.ok(fbTimeOnly.answer.includes('chế độ hạn chế'));
  });

  it('2. Req 2: Distinguish fallback_budget vs fallback_quota_daily in HTTP metadata, logs, AiUsage counters & GET /api/admin/ai-usage', async () => {
    const infoLogs = [];
    const warnLogs = [];
    const origInfo = logger.info.bind(logger);
    const origWarn = logger.warn.bind(logger);

    logger.info = (obj, msg) => {
      infoLogs.push({ obj, msg });
      return origInfo(obj, msg);
    };
    logger.warn = (obj, msg) => {
      warnLogs.push({ obj, msg });
      return origWarn(obj, msg);
    };

    try {
      // (a) Trigger 2 app budget exhaustion hits
      await AiUsage.findOneAndUpdate(
        { key: 'receptionist:2026-12-03' },
        { $set: { namespace: 'app', purpose: 'receptionist', date: '2026-12-03', count: 100 } },
        { upsert: true },
      );

      for (let i = 0; i < 2; i += 1) {
        const res = await apiRequest('POST', '/chat/ask', {
          body: { message: 'chuyên khoa xương khớp ngày mai có ca không', sessionId: `meta-budget-${i}` },
        });
        assert.equal(res.status, 200);
        const meta = res.body.data.metadata;
        assert.equal(meta.source, 'fallback_budget');
        assert.equal(meta.layer, 'FALLBACK_RULE');
        assert.equal(meta.fallbackCategory, 'app_budget_exhausted');
        assert.equal(meta.isAppBudgetExhausted, true);
        assert.equal(meta.isGoogleDailyQuotaExhausted, false);
        assert.equal(meta.restrictedMode, true);
      }

      // (b) Now simulate app budget available (count=1 < 100) + Google API 429 daily quota hit
      await AiUsage.updateOne({ key: 'receptionist:2026-12-03' }, { $set: { count: 1 } });
      global.fetch = async () => ({
        ok: false,
        status: 429,
        text: async () => '{"error":{"message":"GenerateRequestsPerDayPerProjectPerModel-FreeTier exceeded. Please retry in 14h20m."}}',
      });

      const quotaHttp = await apiRequest('POST', '/chat/ask', {
        body: { message: 'chuyên khoa xương khớp ngày mai có ca không', sessionId: 'meta-quota-daily' },
      });
      assert.equal(quotaHttp.status, 200);
      const qMeta = quotaHttp.body.data.metadata;
      assert.equal(qMeta.source, 'fallback_quota_daily');
      assert.equal(qMeta.fallbackCategory, 'google_daily_quota_exhausted');
      assert.equal(qMeta.isAppBudgetExhausted, false);
      assert.equal(qMeta.isGoogleDailyQuotaExhausted, true);
      assert.equal(qMeta.quotaRetryAfterText, '14h20m');

      // Check distinct log events emitted
      assert.ok(warnLogs.some((l) => l.obj?.event === 'AI_APP_BUDGET_EXHAUSTED'));
      assert.ok(warnLogs.some((l) => l.obj?.event === 'AI_GOOGLE_DAILY_QUOTA_EXHAUSTED'));
      const triageBudgetLog = infoLogs.find(
        (l) => l.obj?.event === 'CHAT_TRIAGE_COMPLETED' && l.obj?.source === 'fallback_budget',
      );
      const triageQuotaLog = infoLogs.find(
        (l) => l.obj?.event === 'CHAT_TRIAGE_COMPLETED' && l.obj?.source === 'fallback_quota_daily',
      );
      assert.ok(triageBudgetLog && triageBudgetLog.obj.fallbackCategory === 'app_budget_exhausted');
      assert.ok(triageQuotaLog && triageQuotaLog.obj.fallbackCategory === 'google_daily_quota_exhausted');

      // Check separate counters persisted in AiUsage
      const doc = await AiUsage.findOne({ key: 'receptionist:2026-12-03' }).lean();
      assert.equal(doc.budgetRejectedCount, 2);
      assert.equal(doc.googleQuotaDailyCount, 1);
      assert.equal(doc.lastRetryAfterText, '14h20m');

      // (c) Also insert an eval-namespaced AiUsage doc to confirm /admin/ai-usage excludes eval counters
      await AiUsage.create({
        key: 'eval:receptionist:2026-12-03',
        namespace: 'eval',
        purpose: 'eval:receptionist',
        date: '2026-12-03',
        count: 99,
        totalTokens: 50000,
      });

      // Set app receptionist count to 100 (= daily budget 100) so both alerts surface on /admin/ai-usage
      await AiUsage.updateOne({ key: 'receptionist:2026-12-03' }, { $set: { count: 100 } });

      const adminRes = await apiRequest('GET', '/admin/ai-usage', { token: adminToken });
      assert.equal(adminRes.status, 200);
      const usageData = adminRes.body.data;
      assert.equal(usageData.appBudgetExhausted, true);
      assert.equal(usageData.googleDailyQuotaExhausted, true);
      assert.equal(usageData.totals.count, 100, 'Eval counter (99) must NEVER leak into /admin/ai-usage totals');

      const recItem = usageData.purposes.find((p) => p.purpose === 'receptionist');
      assert.ok(recItem);
      assert.equal(recItem.count, 100);
      assert.equal(recItem.budget, 100);
      assert.equal(recItem.exhausted, true);
      assert.equal(recItem.budgetRejectedCount, 2);
      assert.equal(recItem.googleQuotaDailyCount, 1);
      assert.equal(recItem.googleDailyQuotaExhausted, true);

      assert.ok(usageData.adminAlerts.some((a) => a.type === 'app_budget'));
      assert.ok(usageData.adminAlerts.some((a) => a.type === 'google_quota_daily'));
      assert.ok(usageData.friendlyNotice.includes('AI_RECEPTIONIST_DAILY_BUDGET'));
      assert.ok(usageData.friendlyNotice.includes('hôm sau') || usageData.friendlyNotice.includes('00:00'));
    } finally {
      logger.info = origInfo;
      logger.warn = origWarn;
    }
  });

  it('3. Req 3: Eval runs use `eval` namespace and leave app AiUsage counters untouched', async () => {
    // Seed app counters BEFORE running eval mock + eval namespace calls
    await AiUsage.create([
      {
        key: 'receptionist:2026-12-03',
        namespace: 'app',
        purpose: 'receptionist',
        date: '2026-12-03',
        count: 7,
        totalTokens: 1400,
        budgetRejectedCount: 1,
      },
      {
        key: 'embedding:2026-12-03',
        namespace: 'app',
        purpose: 'embedding',
        date: '2026-12-03',
        count: 3,
        totalTokens: 120,
      },
    ]);

    // Check namespace switch increments only `eval:*` doc
    setUsageNamespace('eval');
    assert.equal(getUsageNamespace(), 'eval');
    const okEval = await consumeDailyBudget('receptionist', 100);
    assert.equal(okEval, true);
    const evalDoc = await AiUsage.findOne({ key: 'eval:receptionist:2026-12-03' }).lean();
    assert.ok(evalDoc);
    assert.equal(evalDoc.namespace, 'eval');
    assert.equal(evalDoc.purpose, 'eval:receptionist');
    assert.equal(evalDoc.count, 1);
    setUsageNamespace(null);

    // Set a low app demo budget while app count=7, then run `evaluateScopeDataset` in mock mode
    process.env.AI_RECEPTIONIST_DAILY_BUDGET = '5';
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'eval-ns-iso-'));
    try {
      const subset = scopeRegressionCases.slice(0, 6);
      const summary = await evaluateScopeDataset({
        cases: subset,
        datasetName: 'eval-ns-smoke',
        mode: 'mock',
        silent: true,
        checkpointDir: tmpDir,
      });
      assert.equal(summary.total, 6);
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
      process.env.AI_RECEPTIONIST_DAILY_BUDGET = '100';
    }

    // Verify app AiUsage docs were NEVER modified or wiped
    const appRecAfter = await AiUsage.findOne({ key: 'receptionist:2026-12-03' }).lean();
    const appEmbAfter = await AiUsage.findOne({ key: 'embedding:2026-12-03' }).lean();
    assert.equal(appRecAfter?.count, 7);
    assert.equal(appRecAfter?.totalTokens, 1400);
    assert.equal(appRecAfter?.budgetRejectedCount, 1);
    assert.equal(appEmbAfter?.count, 3);
    assert.equal(appEmbAfter?.totalTokens, 120);

    // Confirm admin summary still shows exact app usage count=7
    const summaryAfter = await getAiUsageSummary();
    const recSummary = summaryAfter.purposes.find((p) => p.purpose === 'receptionist');
    assert.equal(recSummary.count, 7);
  });

  it('4. Req 4: `npm run ai-usage:reset-today` refuses production, prints records before delete, requires confirmation, and resets only today app counters', async () => {
    await AiUsage.create([
      {
        key: 'receptionist:2026-12-03',
        namespace: 'app',
        purpose: 'receptionist',
        date: '2026-12-03',
        count: 100,
        budgetRejectedCount: 4,
        totalTokens: 2500,
      },
      {
        key: 'triage:2026-12-03',
        namespace: 'app',
        purpose: 'triage',
        date: '2026-12-03',
        count: 15,
        totalTokens: 300,
      },
      {
        key: 'eval:receptionist:2026-12-03',
        namespace: 'eval',
        purpose: 'eval:receptionist',
        date: '2026-12-03',
        count: 42,
      },
      {
        key: 'receptionist:2026-12-02',
        namespace: 'app',
        purpose: 'receptionist',
        date: '2026-12-02',
        count: 88,
      },
    ]);

    // (a) Production guard (both direct API & real subprocess invocation)
    const prodMessages = [];
    await assert.rejects(
      () =>
        resetTodayAiUsage({
          AiUsageModel: AiUsage,
          isProduction: true,
          yes: true,
          out: { log: () => {}, error: (m) => prodMessages.push(m) },
        }),
      (err) => err?.code === 'AI_USAGE_RESET_FORBIDDEN_IN_PRODUCTION',
    );
    assert.ok(prodMessages.some((m) => m.includes('production')));

    const prodSub = spawnSync(process.execPath, [path.join(__dirname, '../scripts/resetAiUsageToday.js'), '--yes'], {
      cwd: path.resolve(__dirname, '..'),
      env: { ...process.env, NODE_ENV: 'production' },
      encoding: 'utf-8',
    });
    assert.notEqual(prodSub.status, 0);
    assert.ok(`${prodSub.stderr}${prodSub.stdout}`.includes('production'));

    // (b) Non-TTY without `--yes`: prints matching docs & refuses to delete
    const previewLogs = [];
    const dryRes = await resetTodayAiUsage({
      AiUsageModel: AiUsage,
      yes: false,
      isTTY: false,
      isProduction: false,
      out: { log: (m) => previewLogs.push(String(m)), error: (m) => previewLogs.push(String(m)) },
    });
    assert.equal(dryRes.ok, false);
    assert.equal(dryRes.requiresConfirmation, true);
    assert.equal(dryRes.deletedCount, 0);
    assert.equal(dryRes.matchedCount, 2);
    assert.ok(previewLogs.some((line) => line.includes('receptionist:2026-12-03')));
    assert.ok(previewLogs.some((line) => line.includes('triage:2026-12-03')));
    assert.equal(await AiUsage.countDocuments({}), 4, 'Nothing deleted before confirmation');

    // (c) Interactive confirmation rejected -> aborts cleanly
    const declinedRes = await resetTodayAiUsage({
      AiUsageModel: AiUsage,
      yes: false,
      confirmFn: async () => false,
      isProduction: false,
      out: { log: () => {}, error: () => {} },
    });
    assert.equal(declinedRes.cancelled, true);
    assert.equal(declinedRes.deletedCount, 0);
    assert.equal(await AiUsage.countDocuments({}), 4);

    // (d) Confirmed reset (`yes: true`) -> deletes ONLY today's app docs, keeps eval & yesterday docs
    const resetLogs = [];
    const okRes = await resetTodayAiUsage({
      AiUsageModel: AiUsage,
      yes: true,
      isProduction: false,
      out: { log: (m) => resetLogs.push(String(m)), error: (m) => resetLogs.push(String(m)) },
    });
    assert.equal(okRes.ok, true);
    assert.equal(okRes.deletedCount, 2);
    assert.ok(resetLogs.some((line) => line.includes('receptionist:2026-12-03')));
    assert.ok(!await AiUsage.findOne({ key: 'receptionist:2026-12-03' }));
    assert.ok(!await AiUsage.findOne({ key: 'triage:2026-12-03' }));
    assert.ok(await AiUsage.findOne({ key: 'eval:receptionist:2026-12-03' }), 'Eval row must be preserved by default');
    assert.ok(await AiUsage.findOne({ key: 'receptionist:2026-12-02' }), 'Yesterday row must be preserved');

    // (e) Confirmed reset with `--include-eval` deletes today's eval doc too, while preserving yesterday
    const evalResetRes = await resetTodayAiUsage({
      AiUsageModel: AiUsage,
      yes: true,
      includeEval: true,
      isProduction: false,
      out: { log: () => {}, error: () => {} },
    });
    assert.equal(evalResetRes.ok, true);
    assert.equal(evalResetRes.deletedCount, 1);
    assert.ok(!await AiUsage.findOne({ key: 'eval:receptionist:2026-12-03' }));
    assert.ok(await AiUsage.findOne({ key: 'receptionist:2026-12-02' }));
  });
});
