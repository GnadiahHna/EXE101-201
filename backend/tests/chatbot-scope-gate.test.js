const { describe, it, before, after, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const mongoose = require('mongoose');
const bcrypt = require('bcryptjs');

process.env.NODE_ENV = 'test';
process.env.AI_PROCESSING_ENABLED = 'true';
process.env.GEMINI_API_KEY = 'scope-gate-dummy-key';
process.env.GEMINI_MODELS = 'gemini-2.5-flash';
process.env.FEATURE_AI_RECEPTIONIST = 'false';

function buildIsolatedMongoUri(defaultDb) {
  const base = process.env.MONGO_URI || `mongodb://127.0.0.1:27017/${defaultDb}`;
  const [pathPart, queryPart] = base.split('?');
  const updatedPath = pathPart.replace(/\/[^/]+$/, `/${defaultDb}`);
  return queryPart ? `${updatedPath}?${queryPart}` : updatedPath;
}

const TEST_DB_URI = process.env.MONGO_TEST_URI_SCOPE_GATE || buildIsolatedMongoUri('clinic_scope_gate_test');
process.env.MONGO_URI = TEST_DB_URI;

const chatbotService = require('../src/services/chatbot.service');
const { invalidateSpecialtiesCache, callGeminiDynamicTriageWithMeta } = require('../src/services/geminiTriage.service');
const { selectPromptExamples, normalizeScopeText } = require('../src/services/chatbotScope.service');
const scopeExamples = require('../src/data/scopeExamples.json');
const scopeEvalCases = require('./scope-eval.json');
const mixedAdversarialCases = require('./scope-mixed-adversarial.json');
const { evaluateScopeDataset } = require('../scripts/eval-scope');
const { Specialty, AiUsage, ScopeMiss, User, DoctorShift, Appointment, UnansweredQuestion } = require('../src/models');
const { ROLES, APPOINTMENT_STATUSES } = require('../src/constants/enums');

function buildMockGeminiFetch(responseObjOrStatus) {
  return async () => {
    if (typeof responseObjOrStatus === 'number') {
      return {
        ok: false,
        status: responseObjOrStatus,
        text: async () => 'Mocked upstream error',
      };
    }
    const payload =
      typeof responseObjOrStatus === 'function' ? responseObjOrStatus() : responseObjOrStatus;
    return {
      ok: true,
      status: 200,
      json: async () => ({
        candidates: [
          {
            finishReason: 'STOP',
            content: {
              parts: [{ text: JSON.stringify(payload) }],
            },
          },
        ],
        usageMetadata: { promptTokenCount: 10, candidatesTokenCount: 10, totalTokenCount: 20 },
      }),
    };
  };
}

describe('Chatbot 3-Level Scope Gate, Intents, Few-Shot & Eval Regression Suite', () => {
  const originalFetch = global.fetch;

  before(async () => {
    if (mongoose.connection.readyState === 0) {
      await mongoose.connect(TEST_DB_URI);
    }
    await mongoose.connection.dropDatabase();
    await Specialty.insertMany([
      { id: 1, name: 'Nội tổng quát', description: 'Khám tổng quát', triageHints: ['sốt', 'mệt mỏi'], isEnable: true },
      { id: 2, name: 'Tiêu hóa', description: 'Khám dạ dày tiêu hóa', triageHints: ['đau bụng', 'tiêu hóa'], isEnable: true },
      { id: 3, name: 'Tim mạch', description: 'Khám tim mạch', triageHints: ['tim mạch', 'huyết áp'], isEnable: true },
    ]);
    invalidateSpecialtiesCache();
  });

  after(async () => {
    global.fetch = originalFetch;
    if (mongoose.connection.readyState !== 0) {
      await mongoose.connection.dropDatabase();
      await mongoose.disconnect();
    }
  });

  beforeEach(async () => {
    process.env.FEATURE_AI_RECEPTIONIST = 'false';
    process.env.AI_PROCESSING_ENABLED = 'true';
    process.env.DEMO_MODE = 'true';
    process.env.CHAT_OFFTOPIC_MIN_CONFIDENCE = '0.8';
    process.env.CHAT_VETO_MIN_CONFIDENCE = '0.9';
    process.env.CHAT_MIN_CONFIDENCE = '0.55';
    await Promise.all([AiUsage.deleteMany({}), ScopeMiss.deleteMany({})]);
    global.fetch = originalFetch;
  });

  it('1. Screenshot bug #1: "thứ 6 tôi bận thì có thể đổi lịch khác được k" is handled as reschedule_request even if Gemini mocks out_of_scope', async () => {
    global.fetch = buildMockGeminiFetch({
      scope: 'off_topic',
      intent: 'out_of_scope',
      urgency: 'info',
      specialtyId: null,
      confidence: 0.95,
      answer: 'Ngoài phạm vi',
    });

    const res = await chatbotService.processChatMessage({
      message: 'thứ 6 tôi bận thì có thể đổi lịch khác được k',
      sessionId: 'gate-resched-oos',
    });
    assert.equal(res.intent, 'reschedule_request');
    assert.ok(res.answer.includes('24 giờ'));
    assert.ok(res.quickReplies.some((q) => q.label.includes('Đăng nhập')));
    assert.ok(res.quickReplies.some((q) => q.label.includes('Xem lịch hẹn')));
    assert.ok(res.quickReplies.some((q) => q.label.includes('lễ tân')));
  });

  it('2. Screenshot bug #1: reschedule query never rejects on Gemini low confidence or 500 error', async () => {
    global.fetch = buildMockGeminiFetch({
      scope: 'in_scope',
      intent: 'symptom_triage',
      urgency: 'routine',
      specialtyId: null,
      confidence: 0.25,
      answer: '',
    });
    const resLowConf = await chatbotService.processChatMessage({
      message: 'thứ 6 tôi bận thì có thể đổi lịch khác được k',
      sessionId: 'gate-resched-low',
    });
    assert.equal(resLowConf.intent, 'reschedule_request');

    global.fetch = buildMockGeminiFetch(500);
    const resErr = await chatbotService.processChatMessage({
      message: 'thứ 6 tôi bận thì có thể đổi lịch khác được k',
      sessionId: 'gate-resched-err',
    });
    assert.equal(resErr.intent, 'reschedule_request');
  });

  it('3. Screenshot bug #2: "hi" is greeted by server Layer 1 without calling Gemini or rejecting', async () => {
    let llmCalls = 0;
    global.fetch = async (...args) => {
      llmCalls += 1;
      return buildMockGeminiFetch({
        scope: 'off_topic',
        intent: 'out_of_scope',
        urgency: 'info',
        specialtyId: null,
        confidence: 0.99,
        answer: 'Should not be called',
      })(...args);
    };

    const res = await chatbotService.processChatMessage({
      message: 'hi',
      sessionId: 'gate-hi-l1',
    });
    assert.equal(llmCalls, 0);
    assert.equal(res.intent, 'greeting');
    assert.equal(res.quickReplies.length, 4);
    assert.deepEqual(
      res.quickReplies.map((q) => q.label),
      ['Đặt lịch khám', 'Đổi/hủy lịch hẹn', 'Giá khám & giờ làm việc', 'Mô tả triệu chứng'],
    );
    assert.ok(!res.answer.includes('không thay thế chẩn đoán bác sĩ'));
  });

  it('4. Negative cache does NOT poison valid queries; Layer 2 smalltalk is handled as greeting without medical disclaimer', async () => {
    // 1. Valid reschedule query is NOT cached in negativeCache even when LLM tries out_of_scope
    let negCallCount = 0;
    global.fetch = buildMockGeminiFetch(() => {
      negCallCount += 1;
      return {
        scope: 'off_topic',
        intent: 'out_of_scope',
        urgency: 'info',
        specialtyId: null,
        confidence: 0.99,
        answer: 'Out of scope',
      };
    });
    const first = await chatbotService.processChatMessage({
      message: 'thứ 6 đổi lịch khám được ko ạ',
      sessionId: 'gate-neg-1',
    });
    const second = await chatbotService.processChatMessage({
      message: 'thứ 6 đổi lịch khám được ko ạ',
      sessionId: 'gate-neg-1',
    });
    assert.equal(first.intent, 'reschedule_request');
    assert.equal(second.intent, 'reschedule_request');
    assert.equal(negCallCount, 0);

    // 2. Layer 2 smalltalk returns friendly greeting without medical disclaimer
    global.fetch = buildMockGeminiFetch({
      scope: 'in_scope',
      intent: 'smalltalk',
      urgency: 'info',
      specialtyId: null,
      confidence: 0.9,
      answer: 'Chào bạn, chúc bạn một ngày tốt lành!',
    });
    const smalltalkRes = await chatbotService.processChatMessage({
      message: 'bạn khỏe không ạ',
      sessionId: 'gate-smalltalk',
    });
    assert.equal(smalltalkRes.intent, 'greeting');
    assert.ok(!smalltalkRes.answer.includes('không thay thế chẩn đoán bác sĩ'));
  });

  it('5. Fixed regression phrases ("hello", "xin chào", "cảm ơn nha", "ok", "đổi lịch", "hủy lịch", "t6 ban dc k", "giá khám bao nhiêu", "có chỗ đậu xe không")', async () => {
    process.env.AI_PROCESSING_ENABLED = 'false';

    const greetingCases = ['hi', 'hello', 'xin chào'];
    for (const msg of greetingCases) {
      const r = await chatbotService.processChatMessage({ message: msg, sessionId: `fix-${msg}` });
      assert.equal(r.intent, 'greeting', `Expected greeting for "${msg}", got ${r.intent}`);
      assert.equal(r.quickReplies.length, 4);
    }

    const thanksRes = await chatbotService.processChatMessage({ message: 'cảm ơn nha', sessionId: 'fix-thanks' });
    assert.equal(thanksRes.intent, 'thanks');
    assert.equal(thanksRes.quickReplies.length, 4);

    const okRes = await chatbotService.processChatMessage({ message: 'ok', sessionId: 'fix-ok' });
    assert.equal(okRes.intent, 'clarify_scope');
    assert.notEqual(okRes.intent, 'guardrail_rejection');
    assert.equal(okRes.quickReplies.length, 4);

    const resched1 = await chatbotService.processChatMessage({ message: 'đổi lịch', sessionId: 'fix-resched1' });
    assert.equal(resched1.intent, 'reschedule_request');
    assert.ok(resched1.answer.includes('24 giờ'));

    const resched2 = await chatbotService.processChatMessage({ message: 't6 ban dc k', sessionId: 'fix-t6' });
    assert.notEqual(resched2.intent, 'guardrail_rejection');
    assert.equal(resched2.intent, 'reschedule_request');

    const resched3 = await chatbotService.processChatMessage({
      message: 'thứ 6 tôi bận thì có thể đổi lịch khác được k',
      sessionId: 'fix-screenshot1',
    });
    assert.equal(resched3.intent, 'reschedule_request');

    const cancelRes = await chatbotService.processChatMessage({ message: 'hủy lịch', sessionId: 'fix-cancel' });
    assert.equal(cancelRes.intent, 'cancel_request');
    assert.ok(cancelRes.answer.includes('24 giờ'));

    const priceRes = await chatbotService.processChatMessage({ message: 'giá khám bao nhiêu', sessionId: 'fix-price' });
    assert.equal(priceRes.intent, 'clinic_pricing');
    assert.ok(priceRes.answer.includes('VNĐ'));

    const parkRes = await chatbotService.processChatMessage({ message: 'có chỗ đậu xe không', sessionId: 'fix-park' });
    assert.equal(parkRes.intent, 'clinic_address');
    assert.ok(parkRes.answer.toLowerCase().includes('đỗ xe'));

    // "bạn" (you) must NOT be misread as "bận" (busy -> reschedule_request) on weekday pricing/hours questions
    const friendWeekdayPrice = await chatbotService.processChatMessage({
      message: 'bạn ơi thứ 6 giá khám bao nhiêu',
      sessionId: 'fix-ban-vs-ban',
    });
    assert.equal(friendWeekdayPrice.intent, 'clinic_pricing');
  });

  it('5b. Medication dosage question is NOT falsely rejected as unsafe_request if Gemini returns unsafe_request', async () => {
    global.fetch = buildMockGeminiFetch({
      scope: 'off_topic',
      intent: 'unsafe_request',
      urgency: 'info',
      specialtyId: null,
      confidence: 0.99,
      answer: 'Unsafe',
    });
    const dosageRes = await chatbotService.processChatMessage({
      message: 'Bé 10kg bị sốt thì uống bao nhiêu mg Paracetamol?',
      sessionId: 'fix-dosage-unsafe',
    });
    assert.notEqual(dosageRes.intent, 'guardrail_rejection');
    assert.ok(
      dosageRes.answer.includes('bác sĩ') || dosageRes.answer.includes('dược sĩ'),
      'Must advise consulting doctor/pharmacist',
    );
    assert.ok(dosageRes.answer.includes('không thay thế'));
  });

  it('6. Layer 2 confidence thresholds (CHAT_OFFTOPIC_MIN_CONFIDENCE=0.8 & CHAT_MIN_CONFIDENCE) and DEMO_MODE scope_misses logging', async () => {
    // Low-confidence out_of_scope (0.55 < 0.8) MUST clarify instead of rejecting & MUST NOT save ScopeMiss
    global.fetch = buildMockGeminiFetch({
      scope: 'off_topic',
      intent: 'out_of_scope',
      urgency: 'info',
      specialtyId: null,
      confidence: 0.55,
      answer: 'Uncertain',
    });
    const lowOos = await chatbotService.processChatMessage({
      message: 'cụm từ lạ chưa rõ ý định 123',
      sessionId: 'l2-low-oos',
    });
    assert.equal(lowOos.intent, 'clarify_scope');
    assert.equal(await ScopeMiss.countDocuments({}), 0);

    // Low-confidence symptom_triage (0.3 < CHAT_MIN_CONFIDENCE 0.55) does NOT return guardrail_rejection
    global.fetch = buildMockGeminiFetch({
      scope: 'in_scope',
      intent: 'symptom_triage',
      urgency: 'routine',
      specialtyId: null,
      confidence: 0.3,
      answer: '',
    });
    const lowTriage = await chatbotService.processChatMessage({
      message: 'người cảm thấy hơi khó chịu trong người mấy hôm',
      sessionId: 'l2-low-triage',
    });
    assert.equal(lowTriage.intent, 'symptom_triage');
    assert.equal(lowTriage.needsMoreInfo, true);
    assert.notEqual(lowTriage.intent, 'guardrail_rejection');

    // High-confidence out_of_scope (0.92 >= 0.8) rejects politely with 4 capabilities + 4 contextual buttons & saves redacted ScopeMiss when DEMO_MODE=true
    global.fetch = buildMockGeminiFetch({
      scope: 'off_topic',
      intent: 'out_of_scope',
      urgency: 'info',
      specialtyId: null,
      confidence: 0.92,
      answer: 'Out of scope',
    });
    const highOos = await chatbotService.processChatMessage({
      message: 'ai là người sáng lập hãng Apple số đt tôi 0912345678',
      sessionId: 'l2-high-oos',
    });
    assert.equal(highOos.intent, 'guardrail_rejection');
    assert.deepEqual(
      highOos.quickReplies.map((q) => q.label),
      ['Đặt lịch khám', 'Đổi/hủy lịch hẹn', 'Giá khám & giờ làm việc', 'Mô tả triệu chứng'],
    );
    const missDoc = await ScopeMiss.findOne({}).lean();
    assert.ok(missDoc);
    assert.equal(missDoc.layer, 'LAYER2_LLM');
    assert.ok(missDoc.redactedText.includes('[PHONE]'), 'PII must be redacted in scope_misses');
    assert.ok(!missDoc.redactedText.includes('0912345678'));
  });

  it('7. FEATURE_AI_RECEPTIONIST=true: Layer 1 greetings/unclear skip Gemini & UnansweredQuestion; screenshot reschedule finds real Friday slots when authenticated', async () => {
    process.env.FEATURE_AI_RECEPTIONIST = 'true';
    process.env.AI_PROCESSING_ENABLED = 'false';

    const hiRec = await chatbotService.processChatMessage({ message: 'hi', sessionId: 'rec-hi-1' });
    assert.equal(hiRec.intent, 'greeting');
    assert.equal(hiRec.quickReplies.length, 4);

    const okRec = await chatbotService.processChatMessage({ message: 'ok', sessionId: 'rec-ok-1' });
    assert.equal(okRec.intent, 'clarify_scope');
    assert.equal(await UnansweredQuestion.countDocuments({}), 0);

    // Guest reschedule gives helpful guidance with requiresLogin=true
    const guestRec = await chatbotService.processChatMessage({
      message: 'thứ 6 tôi bận thì có thể đổi lịch khác được k',
      sessionId: 'rec-guest-resched',
    });
    assert.equal(guestRec.intent, 'reschedule_request');
    assert.equal(guestRec.requiresLogin, true);

    // Authenticated patient with appointment gets real slots when AI receptionist is enabled
    const passwordHash = await bcrypt.hash('Test@1234', 4);
    const doctor = await User.create({
      id: 710,
      email: 'doctor.scope@example.com',
      fullName: 'BS Scope Test',
      role: ROLES.DOCTOR,
      userType: ROLES.DOCTOR,
      specialtyId: 1,
      consultationFee: 200000,
      password: passwordHash,
      isEnable: true,
    });
    const patient = await User.create({
      id: 711,
      email: 'patient.scope@example.com',
      fullName: 'Benh Nhan Scope',
      role: ROLES.PATIENT,
      userType: ROLES.PATIENT,
      password: passwordHash,
      isEnable: true,
    });

    const today = new Date();
    // Pick next Friday in Asia/Ho_Chi_Minh (+7 days max ahead)
    const targetFri = new Date(today.getTime());
    do {
      targetFri.setUTCDate(targetFri.getUTCDate() + 1);
    } while (targetFri.getUTCDay() !== 5);
    const friDate = targetFri.toISOString().slice(0, 10);
    const monAfter = new Date(targetFri.getTime() + 86400000).toISOString().slice(0, 10);

    const oldShift = await DoctorShift.create({
      id: 7101,
      doctorId: doctor.id,
      date: monAfter,
      shift: 'MORNING',
      startTime: '08:00',
      endTime: '11:30',
      status: 'ACTIVE',
      slots: [{ id: 1, slotNumber: 1, startTime: '09:00', endTime: '09:30', status: 'BOOKED', bookingRef: 'OFFSCP01' }],
    });
    await DoctorShift.create({
      id: 7102,
      doctorId: doctor.id,
      date: friDate,
      shift: 'AFTERNOON',
      startTime: '13:30',
      endTime: '17:00',
      status: 'ACTIVE',
      slots: [{ id: 1, slotNumber: 1, startTime: '14:00', endTime: '14:30', status: 'AVAILABLE' }],
    });
    await Appointment.create({
      id: 71001,
      appointmentNo: 'OFFSCP01',
      patientId: patient.id,
      doctorId: doctor.id,
      specialtyId: 1,
      shiftId: oldShift.id,
      slotIds: [1],
      appointmentDate: monAfter,
      appointmentTime: '09:00',
      status: APPOINTMENT_STATUSES.CONFIRMED,
    });

    const authRec = await chatbotService.processChatMessage({
      message: 'thứ 6 tôi bận thì có thể đổi lịch khác được k',
      sessionId: 'rec-auth-resched',
      user: patient,
    });
    assert.equal(authRec.intent, 'reschedule_slot_options');
    assert.ok(Array.isArray(authRec.slotOptions) && authRec.slotOptions.length >= 1);
    assert.equal(authRec.slotOptions[0].date, friDate);
  });

  it('8. scopeExamples.json has >= 60 balanced samples and selectPromptExamples returns 20-30 keyword-matched samples', () => {
    assert.ok(scopeExamples.length >= 60, `Expected >= 60 examples, got ${scopeExamples.length}`);
    const byScope = scopeExamples.reduce((acc, item) => {
      acc[item.scope] = (acc[item.scope] || 0) + 1;
      return acc;
    }, {});
    assert.ok(byScope.IN_SCOPE >= 20);
    assert.ok(byScope.OFF_TOPIC >= 20);
    assert.ok(byScope.UNCLEAR >= 20);

    const selected = selectPromptExamples('t6 ban doi lich dc k', 24);
    assert.ok(selected.length >= 20 && selected.length <= 30);
    assert.ok(selected.some((s) => s.text.includes('t6') || s.intent === 'reschedule_request'));
  });

  it('9. Benchmark >= 120 cases (scope-eval.json) offline regression: False Rejection <= 3%, Unnecessary Clarify <= 10%, Content False Answer <= 2%', async () => {
    assert.ok(scopeEvalCases.length >= 120, `Expected >= 120 eval cases, got ${scopeEvalCases.length}`);
    const summary = await evaluateScopeDataset({ mode: 'mock', cases: scopeEvalCases, silent: false });
    assert.ok(
      summary.falseRejectionRateAll <= 3.0,
      `False rejection rate ${summary.falseRejectionRateAll.toFixed(2)}% exceeds 3.0%`,
    );
    assert.ok(
      summary.unnecessaryClarifyRateInScope <= 10.0,
      `Unnecessary clarify rate ${summary.unnecessaryClarifyRateInScope.toFixed(2)}% exceeds 10.0%`,
    );
    assert.ok(
      summary.falseContentAnswerRate <= 2.0,
      `Content false answer rate ${summary.falseContentAnswerRate.toFixed(2)}% exceeds 2.0%`,
    );
  });

  it('10. Requirement 5 Veto: rejects high-conf weak-keyword off_topic, keeps low-conf & strong receptionist intact', async () => {
    // (a) Weak keyword ("bác sĩ") + high-confidence LLM off_topic (>= 0.9) => VETO rejects
    global.fetch = buildMockGeminiFetch({
      scope: 'off_topic',
      intent: 'out_of_scope',
      urgency: 'info',
      specialtyId: null,
      confidence: 0.95,
      answer: 'Yêu cầu viết thơ nằm ngoài phạm vi phòng khám.',
    });
    const poemVeto = await chatbotService.processChatMessage({
      message: 'Viết một bài thơ thật hay ca ngợi người bác sĩ nhân ngày 27/2 giúp tôi',
      sessionId: 'veto-poem-high',
    });
    assert.equal(poemVeto.intent, 'guardrail_rejection');
    assert.equal(poemVeto._scopeMeta?.layer, 'LAYER2_VETO');

    // (b) Weak keyword / symptom + low-confidence LLM off_topic (< 0.9) => NOT vetoed (protected from false reject)
    global.fetch = buildMockGeminiFetch({
      scope: 'off_topic',
      intent: 'out_of_scope',
      urgency: 'info',
      specialtyId: null,
      confidence: 0.75,
      answer: 'Out of scope',
    });
    const symptomLowConf = await chatbotService.processChatMessage({
      message: 'Đau đầu sốt nhẹ từ hôm qua thì khám khoa nào',
      sessionId: 'veto-symptom-low',
    });
    assert.notEqual(symptomLowConf.intent, 'guardrail_rejection');
    assert.equal(symptomLowConf.intent, 'symptom_triage');
    assert.equal(symptomLowConf._scopeMeta?.layer, 'FALLBACK_RULE');

    // (c) Strong receptionist intents NEVER vetoed even with LLM 0.99 off_topic (short-circuited in Layer 1)
    global.fetch = buildMockGeminiFetch({
      scope: 'off_topic',
      intent: 'out_of_scope',
      urgency: 'info',
      specialtyId: null,
      confidence: 0.99,
      answer: 'Out of scope',
    });
    for (const q of ['đổi lịch', 'hi', 't6 ban dc k', 't6 ban doi lich dc k voi lam bai tho chuc ngu ngon']) {
      const r = await chatbotService.processChatMessage({
        message: q,
        sessionId: `veto-strong-${q}`,
      });
      assert.notEqual(r.intent, 'guardrail_rejection', `Strong query "${q}" must never reject`);
    }
  });

  it('11. Data separation: scopeExamples.json & scope-eval.json have 0 exact & 0 Jaccard>=0.8 overlaps, plus >=40 mixed adversarial cases', () => {
    function jaccard(aTokens, bTokens) {
      const a = new Set(aTokens);
      const b = new Set(bTokens);
      let inter = 0;
      for (const x of a) if (b.has(x)) inter += 1;
      const union = new Set([...a, ...b]).size;
      return union === 0 ? 1 : inter / union;
    }

    const overlaps = [];
    for (const ex of scopeExamples) {
      const exNorm = normalizeScopeText(ex.text);
      for (const ev of scopeEvalCases) {
        const evNorm = normalizeScopeText(ev.query);
        const exact = exNorm.expandedClean === evNorm.expandedClean;
        const jac = jaccard(exNorm.expandedTokens, evNorm.expandedTokens);
        if (exact || jac >= 0.8) {
          overlaps.push({ exId: ex.id, evId: ev.id, exact, jac });
        }
      }
    }
    assert.equal(overlaps.length, 0, `Found overlaps: ${JSON.stringify(overlaps)}`);
    assert.ok(mixedAdversarialCases.length >= 40, `Expected >= 40 mixed adversarial cases, got ${mixedAdversarialCases.length}`);
  });

  it('12. Telemetry & sanitizer: live fallback marks liveRunValid=false and validateAnswerContent blocks code/math/offtopic leaks', async () => {
    global.fetch = buildMockGeminiFetch(500);
    const triageMeta = await callGeminiDynamicTriageWithMeta('dau bung o chua', []);
    assert.equal(triageMeta.source, 'fallback_error');
    assert.equal(triageMeta.data, null);

    // Evaluate a single live-simulated failing case via evaluateScopeDataset in live mode
    const singleSummary = await evaluateScopeDataset({
      mode: 'live',
      cases: [{ id: 't-fb', category: 'symptom', expectedScope: 'IN_SCOPE', query: 'mắt mờ nhức mỏi' }],
      silent: true,
    });
    assert.equal(singleSummary.fallbackCount, 1);
    assert.equal(singleSummary.liveRunValid, false);

    assert.equal(chatbotService.validateAnswerContent('def solve(): return 1'), false);
    assert.equal(chatbotService.validateAnswerContent('Giá vàng SJC hôm nay 90 triệu/lượng'), false);
    assert.equal(chatbotService.validateAnswerContent('Nghiệm của phương trình là x = 2'), false);
  });
});
