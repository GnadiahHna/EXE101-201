const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');
const mongoose = require('mongoose');

process.env.NODE_ENV = 'test';
const TEST_DB_URI = process.env.MONGO_URI || 'mongodb://127.0.0.1:27017/clinic_ai_receptionist_unit_test';

const { parseViDateExpression } = require('../src/utils/viDateParser');
const {
  validateGroundedResponse,
  buildStructuredFallbackAnswer,
} = require('../src/services/aiReceptionist/groundingValidator.service');
const knowledgeService = require('../src/services/aiReceptionist/knowledge.service');
const { KnowledgeEntry, UnansweredQuestion } = require('../src/models');
const { seedDemoKnowledge } = require('../src/seed/seedKnowledge');

describe('AI Receptionist Unit Tests: viDateParser, Grounding Validator & KB Retrieval', () => {
  before(async () => {
    if (mongoose.connection.readyState === 0) {
      await mongoose.connect(TEST_DB_URI);
    }
    await mongoose.connection.dropDatabase();
    await seedDemoKnowledge();
  });

  after(async () => {
    if (mongoose.connection.readyState !== 0) {
      await mongoose.connection.dropDatabase();
      await mongoose.disconnect();
    }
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
      // Wednesday 2026-12-02 asking for Thứ Hai -> next Monday 2026-12-07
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
      // 2026-11-30T18:30:00Z is 2026-12-01 01:30 +07:00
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
        'Mình tìm thấy lịch trống lúc 14:00 ngày 2026-12-04 với BS A, phí khám 200.000 VNĐ.',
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
});
