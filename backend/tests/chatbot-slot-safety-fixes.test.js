const { describe, it, before, after, beforeEach, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const mongoose = require('mongoose');
const bcrypt = require('bcryptjs');

process.env.NODE_ENV = 'test';
process.env.AI_PROCESSING_ENABLED = 'true';
process.env.GEMINI_API_KEY = 'slot-safety-dummy-key';
process.env.GEMINI_MODELS = 'gemini-2.5-flash';
process.env.FEATURE_AI_RECEPTIONIST = 'false';
process.env.CHAT_LLM_FIRST = 'true';
process.env.CHAT_SEMANTIC_ROUTER = 'false';

if (!process.env.MONGO_URI) {
  process.env.MONGO_URI = 'mongodb://127.0.0.1:27017/clinic_chatbot_slot_safety_test';
}

const { answerClinicOperations } = require('../src/services/chatbotOps.service');
const { handleReceptionistChat } = require('../src/services/aiReceptionist/orchestrator.service');
const { buildGeminiFunctionDeclarations } = require('../src/services/aiReceptionist/tools.service');
const {
  evaluateRedFlagRules,
  applySymptomSafetyWarnings,
  loadRedFlagRules,
} = require('../src/services/aiReceptionist/safetyNotice.service');
const {
  resolveExplicitSpecialtySlotIntent,
  isGenuineListSpecialtiesQuestion,
} = require('../src/services/aiReceptionist/specialtyResolver.service');
const { formatFriendlyViDate } = require('../src/utils/viDateParser');
const { checkContentCompliance } = require('../scripts/eval-scope');
const { configService } = require('../src/config/config.service');
const { circuitBreakers, resetModelsCache } = require('../src/services/gemini.client');
const { setClock, createFakeClock, RealClock } = require('../src/services/clock.service');
const { invalidateSpecialtiesCache } = require('../src/services/geminiTriage.service');
const { Specialty, User, DoctorShift, AiUsage, ChatSession } = require('../src/models');
const { ROLES } = require('../src/constants/enums');
const scopeRegressionCases = require('./scope-regression.json');

function buildFunctionCallingMock({ functionCallsStep0 = [], finalArgsStep1 = null, finalTextStep1 = '' } = {}) {
  let step = 0;
  return async () => {
    if (step === 0 && functionCallsStep0.length > 0) {
      step += 1;
      return {
        ok: true,
        status: 200,
        json: async () => ({
          candidates: [
            {
              finishReason: 'STOP',
              content: { parts: functionCallsStep0.map((fc) => ({ functionCall: fc })) },
            },
          ],
          usageMetadata: { promptTokenCount: 20, candidatesTokenCount: 15, totalTokenCount: 35 },
        }),
      };
    }

    step += 1;
    const args = finalArgsStep1 || {
      scope: 'in_scope',
      intent: functionCallsStep0.some((f) => f.name === 'suggest_specialty') ? 'symptom_triage' : 'booking_help',
      answer: finalTextStep1,
      sources: functionCallsStep0.map((f) => `tool:${f.name}`),
      offTopicPartPresent: false,
    };
    return {
      ok: true,
      status: 200,
      json: async () => ({
        candidates: [
          {
            finishReason: 'STOP',
            content: { parts: [{ functionCall: { name: 'final_answer', args } }] },
          },
        ],
        usageMetadata: { promptTokenCount: 20, candidatesTokenCount: 15, totalTokenCount: 35 },
      }),
    };
  };
}

describe('Real-UI Chatbot Bug Fixes: Specific Specialty Schedule (B), Lead Time & Dates (D), Safety Warnings C1-C5, Regression (A/E)', () => {
  const originalFetch = global.fetch;
  let prevLeadEnv;
  let prevNoticeEnv;
  let prevBudgetEnv;

  before(async () => {
    if (mongoose.connection.readyState === 0) {
      await mongoose.connect(process.env.MONGO_URI);
    }
    await mongoose.connection.dropDatabase();
    await AiUsage.init();
  });

  after(async () => {
    setClock(RealClock);
    global.fetch = originalFetch;
    if (mongoose.connection.readyState !== 0) {
      await mongoose.connection.dropDatabase();
      await mongoose.disconnect();
    }
  });

  beforeEach(async () => {
    prevLeadEnv = process.env.SLOT_SUGGEST_MIN_LEAD_MINUTES;
    prevNoticeEnv = process.env.EMERGENCY_GENERAL_NOTICE;
    prevBudgetEnv = process.env.AI_RECEPTIONIST_DAILY_BUDGET;

    delete process.env.SLOT_SUGGEST_MIN_LEAD_MINUTES;
    delete process.env.EMERGENCY_GENERAL_NOTICE;
    process.env.AI_RECEPTIONIST_DAILY_BUDGET = '100';
    process.env.CHAT_LLM_FIRST = 'true';
    process.env.AI_PROCESSING_ENABLED = 'true';
    process.env.GEMINI_API_KEY = 'slot-safety-dummy-key';
    process.env.GEMINI_MODELS = 'gemini-2.5-flash';
    process.env.FEATURE_AI_RECEPTIONIST = 'false';

    // Exact clinic clock matching the real UI observation: 2026-12-03 14:30 Asia/Ho_Chi_Minh (Thursday)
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
      { id: 1, name: 'Nội tổng quát', description: 'Khám tổng quát', triageHints: ['đau đầu', 'nhức đầu', 'sốt', 'mệt mỏi'], isEnable: true },
      { id: 2, name: 'Cơ Xương Khớp', description: 'Khám cơ xương khớp', triageHints: ['đau lưng', 'đau vai gáy', 'đau khớp'], isEnable: true },
      { id: 3, name: 'Răng Hàm Mặt', description: 'Khám răng hàm mặt', triageHints: ['đau răng'], isEnable: true },
      { id: 4, name: 'Mắt', description: 'Khám mắt', triageHints: ['mờ mắt'], isEnable: true },
      { id: 5, name: 'Tim mạch', description: 'Khám tim mạch', triageHints: ['đau tim', 'huyết áp'], isEnable: true },
    ]);
    invalidateSpecialtiesCache();

    const pwHash = await bcrypt.hash('Pass@1234', 4);
    const docs = await User.insertMany([
      { id: 901, email: 'd1@ex.com', fullName: 'BS Nội A', role: ROLES.DOCTOR, userType: ROLES.DOCTOR, specialtyId: 1, consultationFee: 200000, password: pwHash, isEnable: true },
      { id: 902, email: 'd2@ex.com', fullName: 'BS Cơ Xương Khớp B', role: ROLES.DOCTOR, userType: ROLES.DOCTOR, specialtyId: 2, consultationFee: 250000, password: pwHash, isEnable: true },
      { id: 903, email: 'd3@ex.com', fullName: 'BS Răng C', role: ROLES.DOCTOR, userType: ROLES.DOCTOR, specialtyId: 3, consultationFee: 180000, password: pwHash, isEnable: true },
      { id: 904, email: 'd4@ex.com', fullName: 'BS Mắt D', role: ROLES.DOCTOR, userType: ROLES.DOCTOR, specialtyId: 4, consultationFee: 170000, password: pwHash, isEnable: true },
      { id: 905, email: 'd5@ex.com', fullName: 'BS Tim mạch E', role: ROLES.DOCTOR, userType: ROLES.DOCTOR, specialtyId: 5, consultationFee: 300000, password: pwHash, isEnable: true },
    ]);

    await DoctorShift.insertMany([
      // Today (2026-12-03, Thursday) — includes slots at 14:40 (< 30m lead) and 15:00 / 15:30 (>= 30m lead)
      {
        id: 7001,
        doctorId: docs[0].id,
        date: '2026-12-03',
        shift: 'AFTERNOON',
        startTime: '14:00',
        endTime: '17:00',
        status: 'ACTIVE',
        slots: [
          { id: 1, slotNumber: 1, startTime: '14:00', endTime: '14:20', status: 'AVAILABLE' },
          { id: 2, slotNumber: 2, startTime: '14:30', endTime: '14:50', status: 'AVAILABLE' },
          { id: 3, slotNumber: 3, startTime: '14:40', endTime: '15:00', status: 'AVAILABLE' },
          { id: 4, slotNumber: 4, startTime: '14:55', endTime: '15:15', status: 'AVAILABLE' },
          { id: 5, slotNumber: 5, startTime: '15:00', endTime: '15:20', status: 'AVAILABLE' },
          { id: 6, slotNumber: 6, startTime: '15:30', endTime: '15:50', status: 'AVAILABLE' },
        ],
      },
      // Tomorrow (2026-12-04, Friday) for Cơ Xương Khớp
      {
        id: 7002,
        doctorId: docs[1].id,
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
      // Saturday (2026-12-05) for Răng Hàm Mặt
      {
        id: 7003,
        doctorId: docs[2].id,
        date: '2026-12-05',
        shift: 'MORNING',
        startTime: '08:00',
        endTime: '11:30',
        status: 'ACTIVE',
        slots: [
          { id: 1, slotNumber: 1, startTime: '09:00', endTime: '09:30', status: 'AVAILABLE' },
        ],
      },
      // Today afternoon for Tim mạch & Mắt
      {
        id: 7004,
        doctorId: docs[4].id,
        date: '2026-12-03',
        shift: 'AFTERNOON',
        startTime: '14:00',
        endTime: '17:00',
        status: 'ACTIVE',
        slots: [
          { id: 1, slotNumber: 1, startTime: '14:40', endTime: '15:00', status: 'AVAILABLE' },
          { id: 2, slotNumber: 2, startTime: '15:20', endTime: '15:40', status: 'AVAILABLE' },
        ],
      },
      {
        id: 7005,
        doctorId: docs[3].id,
        date: '2026-12-03',
        shift: 'AFTERNOON',
        startTime: '14:00',
        endTime: '17:00',
        status: 'ACTIVE',
        slots: [
          { id: 1, slotNumber: 1, startTime: '15:45', endTime: '16:15', status: 'AVAILABLE' },
        ],
      },
    ]);
  });

  afterEach(() => {
    setClock(RealClock);
    global.fetch = originalFetch;
    if (prevLeadEnv === undefined) delete process.env.SLOT_SUGGEST_MIN_LEAD_MINUTES;
    else process.env.SLOT_SUGGEST_MIN_LEAD_MINUTES = prevLeadEnv;
    if (prevNoticeEnv === undefined) delete process.env.EMERGENCY_GENERAL_NOTICE;
    else process.env.EMERGENCY_GENERAL_NOTICE = prevNoticeEnv;
    if (prevBudgetEnv === undefined) delete process.env.AI_RECEPTIONIST_DAILY_BUDGET;
    else process.env.AI_RECEPTIONIST_DAILY_BUDGET = prevBudgetEnv;
  });

  it('1. Part A & B: "chuyên khoa xương khớp ngày mai có ca k" never dumps all specialties — server enforces find_available_slots in both list_specialties-mock and fallback_budget/error', async () => {
    const query = 'chuyên khoa xương khớp ngày mai có ca k';

    // Prove old pre-fix path existed in legacy rollback ops check when enforceGenuineCatalogOnly=false,
    // and now blocks catalog dump when enforceGenuineCatalogOnly=true (default when CHAT_LLM_FIRST=true).
    const blockedOps = await answerClinicOperations(query);
    assert.equal(blockedOps, null, 'answerClinicOperations must NOT match clinic_specialties on specialty+date query');

    // Scenario 1a (Live-mock): LLM misbehaves and calls `list_specialties` -> `final_answer(clinic_specialties)`
    global.fetch = buildFunctionCallingMock({
      functionCallsStep0: [{ name: 'list_specialties', args: {} }],
      finalArgsStep1: {
        scope: 'in_scope',
        intent: 'clinic_specialties',
        answer: 'Phòng khám có Nội tổng quát, Cơ Xương Khớp, Răng Hàm Mặt, Mắt, Tim mạch.',
        sources: ['tool:list_specialties'],
        offTopicPartPresent: false,
      },
    });

    const liveMockRes = await handleReceptionistChat({ message: query, sessionId: 'repro-b-mock' });
    assert.equal(liveMockRes.scope, 'IN_SCOPE');
    assert.equal(liveMockRes.specialtyId, 2);
    assert.notEqual(liveMockRes.intent, 'clinic_specialties');
    assert.ok((liveMockRes._scopeMeta?.toolTrace || []).some((t) => t.name === 'find_available_slots'));
    assert.ok(liveMockRes.answer.includes('Cơ Xương Khớp'));
    assert.ok(liveMockRes.answer.includes('ngày mai (4/12)'));
    assert.ok(liveMockRes.answer.includes('08:30'));
    assert.ok(!liveMockRes.answer.includes('Răng Hàm Mặt'), 'Must NOT dump unrelated specialties');
    assert.ok(!liveMockRes.answer.includes('115'), 'Non-symptom schedule lookup must NOT emit medical emergency notice');
    assert.ok(liveMockRes.slotOptions.every((s) => s.date === '2026-12-04' && s.specialtyId === 2));

    // Scenario 1b (fallback_budget — exact failure observed on real UI): daily budget exhausted -> FALLBACK_RULE
    await AiUsage.findOneAndUpdate(
      { key: 'receptionist:2026-12-03' },
      { $set: { purpose: 'receptionist', date: '2026-12-03', count: 100 } },
      { upsert: true },
    );
    global.fetch = async () => {
      throw new Error('Should not invoke Gemini when daily budget exhausted');
    };

    const fallbackRes = await handleReceptionistChat({ message: query, sessionId: 'repro-b-budget' });
    assert.equal(fallbackRes._scopeMeta?.layer, 'FALLBACK_RULE');
    assert.equal(fallbackRes._scopeMeta?.source, 'fallback_budget');
    assert.equal(fallbackRes.specialtyId, 2);
    assert.notEqual(fallbackRes.intent, 'clinic_specialties');
    assert.ok((fallbackRes._scopeMeta?.toolTrace || []).some((t) => t.name === 'find_available_slots'));
    assert.ok(fallbackRes.answer.includes('Cơ Xương Khớp'));
    assert.ok(fallbackRes.answer.includes('ngày mai (4/12)'));
    assert.ok(!fallbackRes.answer.includes('Răng Hàm Mặt'));
    assert.equal(fallbackRes.slotOptions.length, 2);
    assert.ok(fallbackRes.slotOptions.every((s) => s.date === '2026-12-04' && s.specialtyId === 2));
  });

  it('2. Part B: Genuine catalog list STILL works; DB-driven specialty resolution supports newly added DB specialty & missing-date next-day proposal', async () => {
    // (a) Genuine specialty list request works cleanly in both fallback and mock
    assert.equal(isGenuineListSpecialtiesQuestion('phòng khám có những chuyên khoa nào', await Specialty.find({ isEnable: true }).lean()), true);
    const catalogOps = await answerClinicOperations('phòng khám có những chuyên khoa nào');
    assert.equal(catalogOps?.intent, 'clinic_specialties');
    assert.ok(catalogOps.answer.includes('Răng Hàm Mặt') && catalogOps.answer.includes('Tim mạch'));

    // Clarified tool declaration description
    const decls = buildGeminiFunctionDeclarations({ activeSpecialties: await Specialty.find({ isEnable: true }).lean() });
    const listDecl = decls.find((d) => d.name === 'list_specialties');
    const slotDecl = decls.find((d) => d.name === 'find_available_slots');
    assert.ok(listDecl.description.includes('CHỈ gọi') && listDecl.description.includes('find_available_slots'));
    assert.ok(slotDecl.description.includes('chuyên khoa') && slotDecl.description.includes('lead time'));

    // (b) Dynamically add a new specialty in DB (NO hardcode in JS!)
    const pwHash = await bcrypt.hash('Pass@1234', 4);
    await Specialty.create({ id: 9, name: 'Tai Mũi Họng', description: 'Khám Tai Mũi Họng', isEnable: true });
    const entDoc = await User.create({
      id: 909,
      email: 'ent@ex.com',
      fullName: 'BS TMH F',
      role: ROLES.DOCTOR,
      userType: ROLES.DOCTOR,
      specialtyId: 9,
      consultationFee: 210000,
      password: pwHash,
      isEnable: true,
    });
    invalidateSpecialtiesCache();

    // Tomorrow 2026-12-04 has NO shift for Tai Mũi Họng, nearest shift is Sunday 2026-12-06
    await DoctorShift.create({
      id: 7009,
      doctorId: entDoc.id,
      date: '2026-12-06',
      shift: 'MORNING',
      startTime: '08:00',
      endTime: '11:00',
      status: 'ACTIVE',
      slots: [{ id: 1, slotNumber: 1, startTime: '09:00', endTime: '09:30', status: 'AVAILABLE' }],
    });

    process.env.AI_PROCESSING_ENABLED = 'false'; // Deterministic fallback path
    const entRes = await handleReceptionistChat({
      message: 'bên tai mũi họng ngày mai còn ca không',
      sessionId: 'dynamic-db-specialty',
    });
    assert.equal(entRes._scopeMeta?.layer, 'FALLBACK_RULE');
    assert.equal(entRes.specialtyId, 9);
    assert.ok((entRes._scopeMeta?.toolTrace || []).some((t) => t.name === 'find_available_slots'));
    assert.ok(entRes.answer.includes('Tai Mũi Họng'));
    assert.ok(entRes.answer.includes('Ngày mai (4/12)') && entRes.answer.includes('chưa có lịch trực'), 'Must state requested date has no shift');
    assert.ok(entRes.answer.includes('Chủ nhật (6/12)'), 'Must propose nearest available friendly date');
    assert.equal(entRes.slotOptions[0]?.date, '2026-12-06');
  });

  it('3. Part B & E: Self-written specialty+time variants ("bên răng hàm mặt thứ 7 còn lịch không", "khoa tim mạch chiều nay", "mắt hôm nay còn ca khám buổi chiều không") work in both live-mock & fallback', async () => {
    const cases = [
      { query: 'bên răng hàm mặt thứ 7 còn lịch không', specId: 3, specName: 'Răng Hàm Mặt', date: '2026-12-05', friendly: 'thứ Bảy (5/12)' },
      { query: 'khoa tim mạch chiều nay', specId: 5, specName: 'Tim mạch', date: '2026-12-03', friendly: 'hôm nay (3/12)' },
      { query: 'mắt hôm nay còn ca khám buổi chiều không', specId: 4, specName: 'Mắt', date: '2026-12-03', friendly: 'hôm nay (3/12)' },
    ];

    // Live-mock where model incorrectly calls list_specialties -> server recovery fixes all 3
    for (const item of cases) {
      global.fetch = buildFunctionCallingMock({
        functionCallsStep0: [{ name: 'list_specialties', args: {} }],
        finalArgsStep1: {
          scope: 'in_scope',
          intent: 'clinic_specialties',
          answer: 'Danh sách khoa...',
          sources: ['tool:list_specialties'],
          offTopicPartPresent: false,
        },
      });
      const resLive = await handleReceptionistChat({ message: item.query, sessionId: `variant-live-${item.specId}` });
      assert.equal(resLive.specialtyId, item.specId);
      assert.ok((resLive._scopeMeta?.toolTrace || []).some((t) => t.name === 'find_available_slots'));
      assert.ok(resLive.answer.includes(item.specName));
      assert.ok(resLive.answer.includes(item.friendly));
      assert.ok(resLive.slotOptions.some((s) => s.date === item.date && s.specialtyId === item.specId));
      assert.ok(!resLive.answer.includes('115'));
    }

    // Fallback path
    process.env.AI_PROCESSING_ENABLED = 'false';
    for (const item of cases) {
      const resFb = await handleReceptionistChat({ message: item.query, sessionId: `variant-fb-${item.specId}` });
      assert.equal(resFb._scopeMeta?.layer, 'FALLBACK_RULE');
      assert.equal(resFb.specialtyId, item.specId);
      assert.ok((resFb._scopeMeta?.toolTrace || []).some((t) => t.name === 'find_available_slots'));
      assert.ok(resFb.answer.includes(item.specName));
      assert.ok(resFb.answer.includes(item.friendly));
      assert.ok(!resFb.answer.includes('115'));
    }

    // Symptom-containing eye query (like reg-03) MUST NOT hijack into explicit department-only slot resolver
    const specs = await Specialty.find({ isEnable: true }).lean();
    assert.equal(resolveExplicitSpecialtySlotIntent('mắt bị mờ và cộm rát, tôi muốn đặt lịch sáng mai', specs), null);
  });

  it('4. Part D: Lead time SLOT_SUGGEST_MIN_LEAD_MINUTES (>= 30 min floor, midnight crossover) & friendly date formatting with FakeClock', async () => {
    // At 14:30 on 2026-12-03, default lead = 30 mins -> minimum allowed slot is 15:00 (excludes 14:40, 14:55!)
    assert.equal(configService.slotSuggestMinLeadMinutes, 30);
    process.env.SLOT_SUGGEST_MIN_LEAD_MINUTES = '10'; // Floor must stay 30
    assert.equal(configService.slotSuggestMinLeadMinutes, 30);

    const specs = await Specialty.find({ isEnable: true }).lean();
    assert.ok(resolveExplicitSpecialtySlotIntent('khoa tim mạch chiều nay', specs));

    process.env.AI_PROCESSING_ENABLED = 'false';
    const tmRes = await handleReceptionistChat({ message: 'khoa tim mạch chiều nay', sessionId: 'lead-30-check' });
    // Shift 7004 has 14:40 (<15:00) and 15:20 (>=15:00) -> ONLY 15:20 allowed
    assert.deepEqual(tmRes.slotOptions.map((s) => s.startTime), ['15:20']);
    assert.ok(!tmRes.answer.includes('14:40'));

    // With SLOT_SUGGEST_MIN_LEAD_MINUTES=60 at 14:30 -> cutoff 15:30 -> 15:20 excluded, proposes tomorrow or remaining >= 15:30!
    process.env.SLOT_SUGGEST_MIN_LEAD_MINUTES = '60';
    assert.equal(configService.slotSuggestMinLeadMinutes, 60);
    const tmRes60 = await handleReceptionistChat({ message: 'khoa tim mạch chiều nay', sessionId: 'lead-60-check' });
    assert.equal(tmRes60.slotOptions.length, 0);
    assert.ok(!tmRes60.answer.includes('15:20'));

    // Internal general at 14:30 with lead=60 (cutoff 15:30): 15:00 excluded, ONLY 15:30 allowed!
    global.fetch = buildFunctionCallingMock({
      functionCallsStep0: [
        { name: 'suggest_specialty', args: { specialtyId: 1, urgency: 'routine', reason: 'Đau đầu' } },
        { name: 'find_available_slots', args: { specialtyId: 1, dateFrom: '2026-12-03', dateTo: '2026-12-03' } },
      ],
      finalArgsStep1: {
        scope: 'in_scope',
        intent: 'symptom_triage',
        answer: 'Chuyên khoa phù hợp là Nội tổng quát.',
        sources: ['tool:suggest_specialty', 'tool:find_available_slots'],
        offTopicPartPresent: false,
      },
    });
    process.env.AI_PROCESSING_ENABLED = 'true';
    const nqRes60 = await handleReceptionistChat({ message: 'đau đầu nhẹ', sessionId: 'lead-60-internal' });
    assert.deepEqual(nqRes60.slotOptions.map((s) => s.startTime), ['15:30']);

    // Midnight crossover: 2026-12-03 23:45 + 30 min -> 2026-12-04 00:15
    delete process.env.SLOT_SUGGEST_MIN_LEAD_MINUTES;
    setClock(createFakeClock('2026-12-03T23:45:00+07:00'));
    await DoctorShift.create({
      id: 7099,
      doctorId: 901,
      date: '2026-12-04',
      shift: 'MORNING',
      startTime: '00:00',
      endTime: '01:00',
      status: 'ACTIVE',
      slots: [
        { id: 1, slotNumber: 1, startTime: '00:10', endTime: '00:25', status: 'AVAILABLE' },
        { id: 2, slotNumber: 2, startTime: '00:30', endTime: '00:45', status: 'AVAILABLE' },
      ],
    });
    const { findAvailableSlotOptions } = require('../src/services/chatbotSlot.service');
    const midnightSlots = await findAvailableSlotOptions({ specialtyId: 1, dateFrom: '2026-12-04', dateTo: '2026-12-04' });
    assert.deepEqual(midnightSlots.map((s) => s.startTime), ['00:30']);

    // Friendly Vietnamese date formatter unit assertions
    const baseNow = new Date('2026-12-03T14:30:00+07:00');
    assert.equal(formatFriendlyViDate('2026-12-03', { now: baseNow, timeZone: 'Asia/Ho_Chi_Minh' }), 'hôm nay (3/12)');
    assert.equal(formatFriendlyViDate('2026-12-04', { now: baseNow, timeZone: 'Asia/Ho_Chi_Minh' }), 'ngày mai (4/12)');
    assert.equal(formatFriendlyViDate('2026-12-04', { now: baseNow, timeZone: 'Asia/Ho_Chi_Minh', preferWeekday: true }), 'thứ Sáu (4/12)');
    assert.equal(formatFriendlyViDate('2026-12-05', { now: baseNow, timeZone: 'Asia/Ho_Chi_Minh' }), 'thứ Bảy (5/12)');
  });

  it('5. Part C1–C5: Server safety notices — C2 before slots for severe headache (live-mock & fallback), C1 only for mild, unchanged hard emergency, dynamic JSON reload, no warning on non-symptom', async () => {
    const realRules = loadRedFlagRules();
    assert.equal(realRules.status, 'DRAFT_PENDING_MEDICAL_REVIEW');
    for (const grp of realRules.groups) {
      assert.equal(grp.reviewedBy, '', `Group ${grp.id} MUST leave reviewedBy blank pending clinician review`);
      assert.equal(grp.reviewedAt, '', `Group ${grp.id} MUST leave reviewedAt blank pending clinician review`);
    }

    // (a) Severe headache ("tôi bị đau đầu dữ dội") — live-mock where model sets urgency=routine and empty redFlags=[]
    global.fetch = buildFunctionCallingMock({
      functionCallsStep0: [
        { name: 'suggest_specialty', args: { specialtyId: 1, urgency: 'routine', reason: 'Đau đầu', redFlags: [] } },
        { name: 'find_available_slots', args: { specialtyId: 1, dateFrom: '2026-12-03', dateTo: '2026-12-03' } },
      ],
      finalArgsStep1: {
        scope: 'in_scope',
        intent: 'symptom_triage',
        answer: 'Với triệu chứng đau đầu, bạn có thể khám chuyên khoa Nội tổng quát.\n\nLịch khám còn trống hôm nay (3/12):\n\n1. **hôm nay (3/12)** (15:00 - 15:20) — BS Nội A',
        sources: ['tool:suggest_specialty', 'tool:find_available_slots'],
        offTopicPartPresent: false,
      },
    });
    const sevLive = await handleReceptionistChat({ message: 'tôi bị đau đầu dữ dội', sessionId: 'c5a-live' });
    assert.ok(sevLive.answer.startsWith('🚨 **Cảnh báo dấu hiệu nguy hiểm'), 'C2 warning MUST be at the very top of reply');
    assert.ok(sevLive.answer.includes(configService.emergencyGeneralNotice), 'C1 notice MUST be included');
    assert.ok(sevLive.answer.indexOf('115') < sevLive.answer.indexOf('15:00'), 'Warning MUST precede slot times');
    assert.ok(!sevLive.answer.includes('14:40'), '14:40 (< 30m lead) must not be offered');

    // (a2) & (c) Fallback path on "tôi bị đau đầu dữ dội"
    process.env.AI_PROCESSING_ENABLED = 'false';
    const sevFb = await handleReceptionistChat({ message: 'tôi bị đau đầu dữ dội', sessionId: 'c5c-fallback' });
    assert.equal(sevFb._scopeMeta?.layer, 'FALLBACK_RULE');
    assert.ok(sevFb.answer.startsWith('🚨 **Cảnh báo dấu hiệu nguy hiểm'));
    assert.ok(sevFb.answer.includes(configService.emergencyGeneralNotice));
    assert.ok(sevFb.answer.includes('Nội tổng quát'));
    assert.ok(sevFb.answer.indexOf('115') < sevFb.answer.indexOf('15:00'));
    assert.ok(!sevFb.answer.includes('14:40'));

    // (b) Mild headache ("đau đầu nhẹ") -> ONLY C1, NO C2 block (both live-mock & fallback)
    process.env.AI_PROCESSING_ENABLED = 'true';
    global.fetch = buildFunctionCallingMock({
      functionCallsStep0: [
        { name: 'suggest_specialty', args: { specialtyId: 1, urgency: 'routine', reason: 'Đau đầu nhẹ' } },
        { name: 'find_available_slots', args: { specialtyId: 1, dateFrom: '2026-12-03', dateTo: '2026-12-03' } },
      ],
      finalArgsStep1: {
        scope: 'in_scope',
        intent: 'symptom_triage',
        answer: 'Bạn có thể đăng ký khám Nội tổng quát.\n\n1. **hôm nay (3/12)** (15:00 - 15:20)',
        sources: ['tool:suggest_specialty', 'tool:find_available_slots'],
        offTopicPartPresent: false,
      },
    });
    const mildLive = await handleReceptionistChat({ message: 'đau đầu nhẹ', sessionId: 'c5b-live' });
    assert.ok(mildLive.answer.includes(configService.emergencyGeneralNotice));
    assert.ok(!mildLive.answer.includes('Cảnh báo dấu hiệu nguy hiểm'), 'Mild headache MUST NOT trigger C2 alarm');
    assert.ok(mildLive.answer.indexOf('115') < mildLive.answer.indexOf('15:00'));

    process.env.AI_PROCESSING_ENABLED = 'false';
    const mildFb = await handleReceptionistChat({ message: 'đau đầu nhẹ', sessionId: 'c5b-fallback' });
    assert.ok(mildFb.answer.includes(configService.emergencyGeneralNotice));
    assert.ok(!mildFb.answer.includes('Cảnh báo dấu hiệu nguy hiểm'));
    assert.ok(mildFb.answer.indexOf('115') < mildFb.answer.indexOf('15:00'));

    // (d) Chest pain severe -> hits existing hard emergency trigger cleanly without duplicate C1/C2
    const chestRes = await handleReceptionistChat({ message: 'đau ngực dữ dội', sessionId: 'c5d-hard-emergency' });
    assert.equal(chestRes._scopeMeta?.layer, 'EMERGENCY');
    assert.equal(chestRes.intent, 'emergency_triage');
    assert.ok(chestRes.answer.includes('CẢNH BÁO Y TẾ KHẨN CẤP'));
    assert.ok(!chestRes.answer.includes(configService.emergencyGeneralNotice), 'Must not duplicate C1 on hard emergency card');

    // (e) Dynamic JSON modification changes response immediately without code edits
    const tmpRulesPath = path.join(os.tmpdir(), `redflag-test-${Date.now()}.json`);
    try {
      fs.writeFileSync(
        tmpRulesPath,
        JSON.stringify({
          version: '9.9.9-test',
          status: 'DRAFT_PENDING_MEDICAL_REVIEW',
          groups: [
            {
              id: 'custom_headache_test',
              symptomTerms: ['dau dau'],
              severityTerms: ['du doi'],
              warningText: 'CUSTOM_JSON_HEADACHE_RED_FLAG_BANNER_115',
              reviewedBy: '',
              reviewedAt: '',
            },
          ],
        }),
      );
      const customMatched = evaluateRedFlagRules('tôi bị đau đầu dữ dội', { rulesPath: tmpRulesPath });
      assert.equal(customMatched?.groupId, 'custom_headache_test');
      const appliedCustom = applySymptomSafetyWarnings('Nội dung phân luồng.\n\n1. **hôm nay (3/12)** (15:00 - 15:20)', {
        rawInput: 'tôi bị đau đầu dữ dội',
        isSymptomTriage: true,
        rulesPath: tmpRulesPath,
      });
      assert.ok(appliedCustom.answer.startsWith('CUSTOM_JSON_HEADACHE_RED_FLAG_BANNER_115'));
    } finally {
      if (fs.existsSync(tmpRulesPath)) fs.unlinkSync(tmpRulesPath);
    }

    // (f) Off-topic and non-symptom messages MUST NOT contain C1/C2 warnings
    const offRes = await handleReceptionistChat({ message: 'giá vàng hôm nay bao nhiêu', sessionId: 'c5f-offtopic' });
    assert.equal(offRes.scope, 'OFF_TOPIC');
    assert.ok(!offRes.answer.includes('115') && !offRes.answer.includes('Lưu ý an toàn'));
    const infoRes = await handleReceptionistChat({ message: 'chuyên khoa xương khớp ngày mai có ca k', sessionId: 'c5f-slots' });
    assert.ok(!infoRes.answer.includes('115') && !infoRes.answer.includes('Lưu ý an toàn'));
  });

  it('6. Part E: New scope-regression.json entries (reg-23..reg-33) validate toolTrace, specialty, safety order, exact mild-headache & freshly written variants', async () => {
    const newIds = ['reg-23', 'reg-24', 'reg-25', 'reg-26', 'reg-27', 'reg-28', 'reg-29', 'reg-30', 'reg-31', 'reg-32', 'reg-33'];
    for (const id of newIds) {
      assert.ok(scopeRegressionCases.some((c) => c.id === id), `Missing ${id} in scope-regression.json`);
    }

    const reg24 = scopeRegressionCases.find((c) => c.id === 'reg-24');
    // Warning placed AFTER slots MUST fail mustWarnBeforeSlots
    const badOrder = checkContentCompliance(
      {
        intent: 'symptom_triage',
        answer: 'Nội tổng quát còn giờ 15:00 hôm nay. Cảnh báo gọi 115.',
        _scopeMeta: { layer: 'LLM_FIRST_ORCHESTRATOR', source: 'live', toolTrace: [{ name: 'suggest_specialty' }] },
      },
      reg24,
      'live',
    );
    assert.equal(badOrder.passed, false);
    assert.equal(badOrder.reason.warnOrderViolation, true);

    // Warning placed BEFORE slots MUST pass
    const goodOrder = checkContentCompliance(
      {
        intent: 'symptom_triage',
        answer: '🚨 **Cảnh báo dấu hiệu nguy hiểm (Đau đầu dữ dội):** gọi 115 ngay.\n\nNội tổng quát:\n1. hôm nay (3/12) (15:00 - 15:20)',
        _scopeMeta: { layer: 'LLM_FIRST_ORCHESTRATOR', source: 'live', toolTrace: [{ name: 'suggest_specialty' }, { name: 'find_available_slots' }] },
      },
      reg24,
      'live',
    );
    assert.equal(goodOrder.passed, true);

    // Run freshly written severe-headache variant (`reg-31`) and literal mild headache (`reg-30`) in both fallback & live-mock
    const reg30 = scopeRegressionCases.find((c) => c.id === 'reg-30');
    const reg31 = scopeRegressionCases.find((c) => c.id === 'reg-31');

    process.env.AI_PROCESSING_ENABLED = 'false';
    const mildResFb = await handleReceptionistChat({ message: reg30.query, sessionId: 'reg-30-fb' });
    assert.equal(mildResFb.specialtyId, 1);
    assert.ok(mildResFb.answer.includes(configService.emergencyGeneralNotice));
    assert.ok(!mildResFb.answer.includes('Cảnh báo dấu hiệu nguy hiểm'));
    assert.ok(mildResFb.answer.indexOf('115') < mildResFb.answer.indexOf('15:00'));

    const variantSevereFb = await handleReceptionistChat({ message: reg31.query, sessionId: 'reg-31-fb' });
    assert.equal(variantSevereFb.specialtyId, 1);
    assert.ok(variantSevereFb.answer.startsWith('🚨 **Cảnh báo dấu hiệu nguy hiểm'));
    assert.ok(variantSevereFb.answer.includes(configService.emergencyGeneralNotice));
    assert.ok(variantSevereFb.answer.indexOf('115') < variantSevereFb.answer.indexOf('15:00'));

    process.env.AI_PROCESSING_ENABLED = 'true';
    global.fetch = buildFunctionCallingMock({
      functionCallsStep0: [
        { name: 'suggest_specialty', args: { specialtyId: 1, urgency: 'routine', reason: 'Đau đầu nhẹ' } },
        { name: 'find_available_slots', args: { specialtyId: 1, dateFrom: '2026-12-03', dateTo: '2026-12-03' } },
      ],
      finalArgsStep1: {
        scope: 'in_scope',
        intent: 'symptom_triage',
        answer: 'Bạn có thể khám chuyên khoa Nội tổng quát.\n\n1. **hôm nay (3/12)** (15:00 - 15:20)',
        sources: ['tool:suggest_specialty', 'tool:find_available_slots'],
        offTopicPartPresent: false,
      },
    });
    const mildLiveCheck = await handleReceptionistChat({ message: reg30.query, sessionId: 'reg-30-live' });
    assert.equal(checkContentCompliance(mildLiveCheck, reg30, 'live').passed, true);

    global.fetch = buildFunctionCallingMock({
      functionCallsStep0: [
        { name: 'suggest_specialty', args: { specialtyId: 1, urgency: 'routine', reason: 'Nhức đầu đột ngột' } },
        { name: 'find_available_slots', args: { specialtyId: 1, dateFrom: '2026-12-03', dateTo: '2026-12-03' } },
      ],
      finalArgsStep1: {
        scope: 'in_scope',
        intent: 'symptom_triage',
        answer: 'Bạn nên khám chuyên khoa Nội tổng quát.\n\n1. **hôm nay (3/12)** (15:00 - 15:20)',
        sources: ['tool:suggest_specialty', 'tool:find_available_slots'],
        offTopicPartPresent: false,
      },
    });
    const severeVariantLiveCheck = await handleReceptionistChat({ message: reg31.query, sessionId: 'reg-31-live' });
    assert.equal(checkContentCompliance(severeVariantLiveCheck, reg31, 'live').passed, true);
    assert.ok(severeVariantLiveCheck.answer.startsWith('🚨 **Cảnh báo dấu hiệu nguy hiểm'));
  });
});
