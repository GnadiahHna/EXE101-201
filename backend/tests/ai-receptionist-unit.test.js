const { describe, it, before, after, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const mongoose = require('mongoose');
const bcrypt = require('bcryptjs');

process.env.NODE_ENV = 'test';
process.env.AI_PROCESSING_ENABLED = 'true';
process.env.GEMINI_API_KEY = 'unit-test-dummy-gemini-key';
process.env.GEMINI_MODELS = 'gemini-2.5-flash';

function buildIsolatedMongoUri(defaultDb) {
  const base = process.env.MONGO_URI || `mongodb://127.0.0.1:27017/${defaultDb}`;
  const [pathPart, queryPart] = base.split('?');
  const updatedPath = pathPart.replace(/\/[^/]+$/, `/${defaultDb}`);
  return queryPart ? `${updatedPath}?${queryPart}` : updatedPath;
}

const TEST_DB_URI = process.env.MONGO_TEST_URI_AI_UNIT || buildIsolatedMongoUri('clinic_ai_receptionist_unit_test');

const { parseViDateExpression } = require('../src/utils/viDateParser');
const {
  validateGroundedResponse,
  buildStructuredFallbackAnswer,
} = require('../src/services/aiReceptionist/groundingValidator.service');
const knowledgeService = require('../src/services/aiReceptionist/knowledge.service');
const { findAvailableSlotOptions } = require('../src/services/chatbotSlot.service');
const { consumeDailyBudget, generateWithTools } = require('../src/services/gemini.client');
const { createToolExecutor } = require('../src/services/aiReceptionist/tools.service');
const sessionService = require('../src/services/aiReceptionist/session.service');
const { setClock, createFakeClock, RealClock } = require('../src/services/clock.service');
const { KnowledgeEntry, UnansweredQuestion, User, Specialty, DoctorShift, AiUsage, ChatSession } = require('../src/models');
const { ROLES } = require('../src/constants/enums');
const { seedDemoKnowledge } = require('../src/seed/seedKnowledge');

describe('AI Receptionist Unit Tests: viDateParser, Clock TZ, Per-Call Budget, Grounding, PII & KB', () => {
  before(async () => {
    if (mongoose.connection.readyState === 0) {
      await mongoose.connect(TEST_DB_URI);
    }
    await mongoose.connection.dropDatabase();
    await AiUsage.init();
    await seedDemoKnowledge();
  });

  after(async () => {
    setClock(new RealClock());
    if (mongoose.connection.readyState !== 0) {
      await mongoose.connection.dropDatabase();
      await mongoose.disconnect();
    }
  });

  beforeEach(() => {
    setClock(new RealClock());
  });

  describe('1. viDateParser (Deterministic Asia/Ho_Chi_Minh)', () => {
    // Fixed Wednesday 2026-12-02 10:00 +07:00 => 2026-12-02T03:00:00Z
    const fixedNow = new Date('2026-12-02T03:00:00Z');

    it('parses hom nay, mai, ngay kia', () => {
      const todayRes = parseViDateExpression('Hôm nay còn slot nào không?', { now: fixedNow });
      assert.equal(todayRes.dateFrom, '2026-12-02');
      assert.equal(todayRes.dateTo, '2026-12-02');

      const tomorrowRes = parseViDateExpression('Ngày mai em bận', { now: fixedNow });
      assert.equal(tomorrowRes.dateFrom, '2026-12-03');
      assert.equal(tomorrowRes.dateTo, '2026-12-03');

      const dayAfterRes = parseViDateExpression('Dời qua ngày kia giúp tôi', { now: fixedNow });
      assert.equal(dayAfterRes.dateFrom, '2026-12-04');
      assert.equal(dayAfterRes.dateTo, '2026-12-04');
    });

    it('parses "thứ Sáu chiều" (next occurrence) and "thứ Sáu tuần sau"', () => {
      const friAfternoon = parseViDateExpression('Mai em bận, dời qua thứ Sáu chiều được không?', {
        now: fixedNow,
      });
      assert.equal(friAfternoon.dateFrom, '2026-12-04');
      assert.equal(friAfternoon.partOfDay, 'AFTERNOON');
      assert.equal(friAfternoon.minTime, '12:00');
      assert.equal(friAfternoon.maxTime, '17:30');

      const nextFri = parseViDateExpression('Cho mình khám thứ Sáu tuần sau buổi sáng', {
        now: fixedNow,
      });
      assert.equal(nextFri.dateFrom, '2026-12-11');
      assert.equal(nextFri.partOfDay, 'MORNING');
    });

    it('handles past weekday in current week by rolling to next occurrence', () => {
      const monRes = parseViDateExpression('Đặt lịch thứ Hai tới', { now: fixedNow });
      assert.equal(monRes.dateFrom, '2026-12-07');
    });

    it('parses cuối tuần, sáng/trưa/chiều/tối, sau 3h chiều, trước 10h', () => {
      const weekendRes = parseViDateExpression('Khám cuối tuần này', { now: fixedNow });
      assert.equal(weekendRes.dateFrom, '2026-12-05');
      assert.equal(weekendRes.dateTo, '2026-12-06');

      const after3pm = parseViDateExpression('Ngày mai sau 3h chiều', { now: fixedNow });
      assert.equal(after3pm.dateFrom, '2026-12-03');
      assert.equal(after3pm.minTime, '15:00');
      assert.equal(after3pm.partOfDay, 'AFTERNOON');

      const before10am = parseViDateExpression('Thứ năm trước 10h', { now: fixedNow });
      assert.equal(before10am.dateFrom, '2026-12-03');
      assert.equal(before10am.maxTime, '10:00');
      assert.equal(before10am.partOfDay, 'MORNING');

      const noonRes = parseViDateExpression('Khám trưa mai', { now: fixedNow });
      assert.equal(noonRes.dateFrom, '2026-12-03');
      assert.equal(noonRes.minTime, '11:00');
      assert.equal(noonRes.maxTime, '14:00');
    });

    it('respects Asia/Ho_Chi_Minh timezone boundary (UTC previous day vs VN next day)', () => {
      const boundaryNow = new Date('2026-11-30T18:30:00Z');
      const res = parseViDateExpression('hôm nay', { now: boundaryNow, timeZone: 'Asia/Ho_Chi_Minh' });
      assert.equal(res.today, '2026-12-01');
      assert.equal(res.dateFrom, '2026-12-01');
    });

    it('flags ambiguous and out-of-window expressions', () => {
      const ambig1 = parseViDateExpression('Tôi muốn đổi qua hôm nào rảnh', { now: fixedNow });
      assert.equal(ambig1.ambiguous, true);
      assert.ok(ambig1.clarificationQuestion);

      const ambig2 = parseViDateExpression('Ngày mai sau 8h có khám không', { now: fixedNow });
      assert.equal(ambig2.ambiguous, true);

      const farFuture = parseViDateExpression('Đặt lịch ngày 25/02/2027', { now: fixedNow, maxDaysAhead: 30 });
      assert.equal(farFuture.outOfWindow, true);
    });
  });

  describe('2. Grounding Validator', () => {
    it('accepts response whose times and prices exist in tool/KB evidence', () => {
      const evidence = [
        { date: '2026-12-04', startTime: '14:00', endTime: '14:20', doctorName: 'BS A', consultationFee: 200000 },
      ];
      const check = validateGroundedResponse(
        'Mình tìm thấy lịch trống lúc 14:00 ngày 2026-12-04 với BS A, phí khám 200.000 VNĐ. Bạn vui lòng đến trước giờ hẹn nhé, bây giờ mình giữ giúp bạn không?',
        { evidence },
      );
      assert.equal(check.valid, true);
    });

    it('rejects hallucinated times or prices not present in evidence', () => {
      const evidence = [
        { date: '2026-12-04', startTime: '14:00', endTime: '14:20', consultationFee: 200000 },
      ];
      const badTime = validateGroundedResponse('Bạn có thể đến lúc 16:45 với giá 200.000 VNĐ.', { evidence });
      assert.equal(badTime.valid, false);
      assert.equal(badTime.reason, 'UNGROUNDED_NUMERIC_FACT');

      const badPrice = validateGroundedResponse('Slot 14:00 có giá khám 950.000 VNĐ.', { evidence });
      assert.equal(badPrice.valid, false);
      assert.equal(badPrice.reason, 'UNGROUNDED_NUMERIC_FACT');

      const fallback = buildStructuredFallbackAnswer({ slotOptions: evidence });
      assert.ok(fallback.includes('14:00'));
      assert.ok(!fallback.includes('950.000'));
    });

    it('blocks unsafe drug dosage output', () => {
      const unsafe = validateGroundedResponse('Bạn uống 500mg Paracetamol ngày 2 lần nhé.', { evidence: [] });
      assert.equal(unsafe.valid, false);
      assert.equal(unsafe.reason, 'MEDICAL_OR_SAFETY_POLICY');
    });
  });

  describe('3. Knowledge Base Retrieval, Templates & Unanswered Tracking', () => {
    it('retrieves accented, unaccented, and synonym queries with interpolated template variables', async () => {
      const r1 = await knowledgeService.searchKnowledge({ query: 'Có chỗ đậu xe không?' });
      assert.ok(r1.length > 0);
      assert.ok(r1[0].answer.includes('xe'));

      const r2 = await knowledgeService.searchKnowledge({ query: 'gui xe may o dau vay' });
      assert.ok(r2.length > 0);

      const r3 = await knowledgeService.searchKnowledge({ query: 'Khám tiêu hóa có cần nhịn ăn không?' });
      assert.ok(r3.length > 0);
      assert.ok(r3[0].answer.toLowerCase().includes('nhịn ăn'));

      const r4 = await knowledgeService.searchKnowledge({ query: 'Chính sách hủy lịch thế nào?' });
      assert.ok(r4.length > 0);
      assert.ok(!r4[0].answer.includes('{{CANCEL_MIN_HOURS}}'), 'Template placeholders must be interpolated');
    });

    it('keeps the retired video FAQ available to staff only', async () => {
      const old = await KnowledgeEntry.create({
        title: 'Hướng dẫn video trước đây',
        answer: 'Với lịch khám Online đã được xác nhận, nút tham gia sẽ mở trước giờ hẹn.',
        tags: ['video call'],
        isActive: true,
      });
      try {
        const matches = await knowledgeService.searchKnowledge({ query: old.title });
        assert.ok(matches.every((entry) => entry.id !== old.id));
        assert.equal(await KnowledgeEntry.countDocuments({ id: old.id }), 1);
      } finally {
        await KnowledgeEntry.deleteOne({ id: old.id });
      }
    });

    it('skips disabled entries and logs PII-redacted UnansweredQuestion without userId', async () => {
      const entry = await KnowledgeEntry.findOne({ id: 3 });
      assert.ok(entry);
      await KnowledgeEntry.updateOne({ id: 3 }, { $set: { isActive: false } });

      const miss = await knowledgeService.searchKnowledge({ query: 'bảo lãnh viện phí quốc tế AIA có áp dụng không?' });
      assert.equal(miss.length, 0);

      const uq1 = await knowledgeService.recordUnansweredQuestion(
        'Tôi SĐT 0912345678 email test@example.com hỏi về bảo lãnh AIA?',
      );
      const uq2 = await knowledgeService.recordUnansweredQuestion(
        'Tôi SĐT 0987654321 email other@example.com hỏi về bảo lãnh AIA?',
      );
      assert.ok(uq1 && uq2);
      assert.ok(!uq1.sampleQuestion.includes('0912345678'), 'Must redact phone');
      assert.ok(!uq1.sampleQuestion.includes('test@example.com'), 'Must redact email');
      assert.equal(uq1.id, uq2.id, 'Same normalized redacted question must deduplicate by hash');
      assert.equal(uq2.count, 2);
      const rawDoc = await UnansweredQuestion.findOne({ id: uq2.id }).lean();
      assert.equal(rawDoc.userId, undefined, 'Must not store userId');

      await KnowledgeEntry.updateOne({ id: 3 }, { $set: { isActive: true } });
    });
  });

  describe('4. Clinic Timezone Window 00:00-06:59 (chatbotSlot & gemini.client), Per-Call Budget & Tool PII Strip', () => {
    it('chatbotSlot and gemini.client use ClockService + Asia/Ho_Chi_Minh during 00:00-06:59 VN (UTC previous day)', async () => {
      // 2026-12-01T18:30:00Z == 2026-12-02 01:30:00 +07:00
      setClock(createFakeClock('2026-12-01T18:30:00Z'));

      await Specialty.deleteMany({});
      await User.deleteMany({});
      await DoctorShift.deleteMany({});
      await AiUsage.deleteMany({});

      await Specialty.create({ id: 1, name: 'Nội tổng quát', description: 'Nội khoa', isEnable: true });
      const hash = await bcrypt.hash('Test@123456', 10);
      await User.create({
        id: 210,
        email: 'doctor.tz@example.com',
        password: hash,
        fullName: 'BS Timezone',
        userType: ROLES.DOCTOR,
        specialtyId: 1,
        consultationFee: 150000,
        isEnable: true,
      });

      // Shift on UTC date 2026-12-01 (already yesterday in VN!)
      await DoctorShift.create({
        id: 801,
        doctorId: 210,
        date: '2026-12-01',
        shift: 'MORNING',
        startTime: '08:00',
        endTime: '11:00',
        status: 'ACTIVE',
        slots: [{ id: 1, slotNumber: 1, startTime: '08:00', endTime: '08:20', status: 'AVAILABLE' }],
      });
      // Shift on VN today 2026-12-02 08:00
      await DoctorShift.create({
        id: 802,
        doctorId: 210,
        date: '2026-12-02',
        shift: 'MORNING',
        startTime: '08:00',
        endTime: '11:00',
        status: 'ACTIVE',
        slots: [{ id: 1, slotNumber: 1, startTime: '08:00', endTime: '08:20', status: 'AVAILABLE' }],
      });

      const slots = await findAvailableSlotOptions({ specialtyId: 1 });
      assert.equal(slots.length, 1);
      assert.equal(slots[0].date, '2026-12-02', 'Must exclude 2026-12-01 because VN time is already 2026-12-02 01:30');

      const ok = await consumeDailyBudget('receptionist', 10);
      assert.equal(ok, true);
      const usageDoc = await AiUsage.findOne({ key: 'receptionist:2026-12-02' }).lean();
      assert.ok(usageDoc, 'AiUsage key must use clinic date 2026-12-02 in 00:00-06:59 VN window');
      assert.equal(usageDoc.count, 1);
    });

    it('generateWithTools counts EVERY actual Gemini HTTP call against AI_RECEPTIONIST_DAILY_BUDGET', async () => {
      setClock(createFakeClock('2026-12-02T03:00:00Z'));
      await AiUsage.deleteMany({});

      const origBudget = process.env.AI_RECEPTIONIST_DAILY_BUDGET;
      const origFetch = global.fetch;
      let fetchCalls = 0;

      process.env.AI_RECEPTIONIST_DAILY_BUDGET = '2';
      global.fetch = async () => {
        fetchCalls += 1;
        if (fetchCalls === 1) {
          return {
            ok: true,
            status: 200,
            json: async () => ({
              candidates: [
                {
                  content: {
                    parts: [{ functionCall: { name: 'get_clinic_info', args: {} } }],
                  },
                },
              ],
              usageMetadata: { totalTokenCount: 100 },
            }),
          };
        }
        return {
          ok: true,
          status: 200,
          json: async () => ({
            candidates: [{ content: { parts: [{ text: 'Phòng khám mở cửa từ 07:30.' }] } }],
            usageMetadata: { totalTokenCount: 50 },
          }),
        };
      };

      try {
        const res1 = await generateWithTools({
          purpose: 'receptionist',
          systemInstruction: 'sys',
          contents: [{ role: 'user', parts: [{ text: 'giờ mở cửa' }] }],
          tools: [],
          onToolCall: async () => ({ ok: true }),
          maxSteps: 4,
        });

        assert.equal(fetchCalls, 2);
        assert.equal(res1.steps, 2);
        const usageAfter2Calls = await AiUsage.findOne({ key: 'receptionist:2026-12-02' }).lean();
        assert.equal(usageAfter2Calls.count, 2, '2 actual Gemini HTTP calls must increment budget count to 2');

        // 3rd call must be blocked immediately without calling fetch
        const beforeFetch = fetchCalls;
        const res2 = await generateWithTools({
          purpose: 'receptionist',
          systemInstruction: 'sys',
          contents: [{ role: 'user', parts: [{ text: 'hỏi tiếp' }] }],
          tools: [],
          onToolCall: async () => ({ ok: true }),
          maxSteps: 4,
        });
        assert.equal(res2, null);
        assert.equal(fetchCalls, beforeFetch, 'Exhausted budget must block additional Gemini HTTP calls');
      } finally {
        global.fetch = origFetch;
        if (origBudget === undefined) delete process.env.AI_RECEPTIONIST_DAILY_BUDGET;
        else process.env.AI_RECEPTIONIST_DAILY_BUDGET = origBudget;
      }
    });

    it('Tool return payloads strip patient name, phone, email, address and expose only safe minimal fields', async () => {
      const session = await sessionService.getOrCreateSession({ sessionId: 'sess_pii_unit', user: null });
      const rawSessionDoc = await ChatSession.findOne({ sessionId: session.sessionId });

      const collector = {
        appointments: [],
        slotOptions: [],
        kbResults: [],
        clinicInfo: null,
        pendingAction: null,
        handoffTicket: null,
        requiresLogin: false,
        evidence: [],
      };
      const fakeUser = {
        id: 999,
        userType: ROLES.PATIENT,
        fullName: 'Bệnh Nhân Bí Mật',
        phoneNumber: '0987111222',
        email: 'patient.secret@example.com',
        address: '99 Đường Bí Mật, Q1',
      };
      const exec = createToolExecutor({ user: fakeUser, session: rawSessionDoc, collector });

      // Seed session listedAppointments using saveListedAppointments with rich patient PII inside input
      const safeAppts = sessionService.saveListedAppointments(rawSessionDoc, [
        {
          id: 7777,
          appointmentNo: 'OFF7777',
          appointmentDate: '2026-12-04',
          appointmentTime: '14:00',
          doctorId: 210,
          doctorName: 'BS Timezone',
          specialtyId: 1,
          specialtyName: 'Nội tổng quát',
          status: 'CONFIRMED',
          type: 'OFFLINE',
          finalAmount: 150000,
          patients: [
            {
              fullName: 'Bệnh Nhân Bí Mật',
              phoneNumber: '0987111222',
              email: 'patient.secret@example.com',
              address: '99 Đường Bí Mật, Q1',
            },
          ],
          reason: 'SĐT 0987111222 địa chỉ 99 Đường Bí Mật',
        },
      ]);

      const slotsRes = await exec('find_available_slots', { specialtyId: 1 });
      const kbRes = await exec('search_knowledge', { query: 'đậu xe' });
      const infoRes = await exec('get_clinic_info', {});

      const serializedAll = JSON.stringify({ safeAppts, slotsRes, kbRes, infoRes });
      assert.ok(!serializedAll.includes('Bệnh Nhân Bí Mật'));
      assert.ok(!serializedAll.includes('0987111222'));
      assert.ok(!serializedAll.includes('patient.secret@example.com'));
      assert.ok(!serializedAll.includes('Đường Bí Mật'));
      assert.ok(!serializedAll.includes('7777') || JSON.stringify(safeAppts[0].appointmentId) === undefined);
    });
  });
});
