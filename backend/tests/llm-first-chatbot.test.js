const { describe, it, before, after, beforeEach, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const mongoose = require('mongoose');
const bcrypt = require('bcryptjs');

process.env.NODE_ENV = 'test';
process.env.AI_PROCESSING_ENABLED = 'true';
process.env.GEMINI_API_KEY = 'llm-first-test-dummy-key';
process.env.GEMINI_MODELS = 'gemini-2.5-flash';
process.env.FEATURE_AI_RECEPTIONIST = 'false';
process.env.CHAT_LLM_FIRST = 'true';
process.env.CHAT_SEMANTIC_ROUTER = 'false';

if (!process.env.MONGO_URI) {
  process.env.MONGO_URI = 'mongodb://127.0.0.1:27017/clinic_llm_first_chatbot_test';
}

const chatbotService = require('../src/services/chatbot.service');
const {
  handleReceptionistChat,
  buildReceptionistSystemInstruction,
} = require('../src/services/aiReceptionist/orchestrator.service');
const {
  READ_TOOLS,
  WRITE_TOOLS,
  buildGeminiFunctionDeclarations,
  createToolExecutor,
} = require('../src/services/aiReceptionist/tools.service');
const {
  validateGroundedResponse,
  buildStructuredFallbackAnswer,
} = require('../src/services/aiReceptionist/groundingValidator.service');
const {
  selectSemanticExamplesAndHints,
  syncCorpusEmbeddings,
  resetSemanticRouterMemoryCache,
} = require('../src/services/aiReceptionist/semanticRouter.service');
const {
  collectLearningSignals,
  clusterLearningSignals,
  generateImprovementDrafts,
  approveImprovementDraft,
  rejectImprovementDraft,
} = require('../src/services/aiReceptionist/scopeLearning.service');
const { circuitBreakers, resetModelsCache, discoverEmbeddingModel } = require('../src/services/gemini.client');
const { setClock, createFakeClock, RealClock } = require('../src/services/clock.service');
const { invalidateSpecialtiesCache } = require('../src/services/geminiTriage.service');
const {
  Specialty,
  User,
  DoctorShift,
  AiUsage,
  KnowledgeEntry,
  UnansweredQuestion,
  ScopeMiss,
  ScopeExampleCustom,
  ChatSession,
  SemanticEmbedding,
  ImprovementDraft,
  AuditLog,
} = require('../src/models');
const { ROLES, AUDIT_ACTIONS } = require('../src/constants/enums');
const scopeRegressionCases = require('./scope-regression.json');

function buildTwoStepFunctionCallingMock({ functionCallsStep0 = [], finalTextStep1 = '', onRequest = null }) {
  let step = 0;
  return async (url = '', init = {}) => {
    const body = init?.body ? JSON.parse(String(init.body)) : {};
    if (onRequest) onRequest({ url: String(url), body, step });

    if (step === 0 && functionCallsStep0.length > 0) {
      step += 1;
      return {
        ok: true,
        status: 200,
        json: async () => ({
          candidates: [
            {
              finishReason: 'STOP',
              content: {
                parts: functionCallsStep0.map((fc) => ({ functionCall: fc })),
              },
            },
          ],
          usageMetadata: { promptTokenCount: 25, candidatesTokenCount: 15, totalTokenCount: 40 },
        }),
      };
    }

    step += 1;
    return {
      ok: true,
      status: 200,
      json: async () => ({
        candidates: [
          {
            finishReason: 'STOP',
            content: {
              parts: [{ text: finalTextStep1 }],
            },
          },
        ],
        usageMetadata: { promptTokenCount: 30, candidatesTokenCount: 25, totalTokenCount: 55 },
      }),
    };
  };
}

function buildMultiToolBehaviorSimulator(seenToolCalls) {
  return async (url = '', init = {}) => {
    const body = init?.body ? JSON.parse(String(init.body)) : {};
    const contents = Array.isArray(body.contents) ? body.contents : [];
    const lastMsg = contents[contents.length - 1];
    const isToolResultTurn = Boolean(lastMsg?.parts?.some((p) => p.functionResponse));

    if (!isToolResultTurn) {
      const userText = String(contents.find((c) => c.role === 'user')?.parts?.[0]?.text || '').toLowerCase();
      let calls = [];

      if (userText.includes('những chuyên khoa nào')) {
        calls = [{ name: 'list_specialties', args: {} }];
      } else if (userText.includes('chuyên khoa nhi')) {
        calls = [{ name: 'list_specialties', args: {} }];
      } else if (userText.includes('đau bụng')) {
        calls = [
          { name: 'suggest_specialty', args: { specialtyId: 2, urgency: 'routine', reason: 'Đau bụng vùng tiêu hóa', redFlags: ['đau dữ dội', 'nôn ra máu', 'sốt cao'] } },
          { name: 'find_available_slots', args: { specialtyId: 2, dateText: userText.includes('hôm nay') ? 'hôm nay' : 'ngày mai' } },
        ];
        if (userText.includes('nhịn ăn')) {
          calls.push({ name: 'search_knowledge', args: { query: 'tiêu hóa nhịn ăn' } });
        }
      } else if (userText.includes('đau răng')) {
        calls = [
          { name: 'suggest_specialty', args: { specialtyId: 3, urgency: 'routine', reason: 'Đau răng' } },
          { name: 'find_available_slots', args: { specialtyId: 3, dateText: userText.includes('hôm nay') ? 'hôm nay' : 'ngày mai' } },
        ];
      } else if (userText.includes('mắt')) {
        calls = [
          { name: 'suggest_specialty', args: { specialtyId: 4, urgency: 'routine', reason: 'Mỏi mắt nhìn mờ' } },
          { name: 'find_available_slots', args: { specialtyId: 4, dateText: 'ngày mai' } },
        ];
      } else if (userText.includes('tim đập nhanh')) {
        calls = [
          { name: 'suggest_specialty', args: { specialtyId: 5, urgency: 'urgent', reason: 'Hồi hộp đánh trống ngực' } },
          { name: 'find_available_slots', args: { specialtyId: 5 } },
        ];
      } else if (userText.includes('khớp gối')) {
        calls = [
          { name: 'suggest_specialty', args: { specialtyId: 1, urgency: 'routine', reason: 'Đau khớp gối' } },
          { name: 'find_available_slots', args: { specialtyId: 1, dateText: 'ngày mai' } },
        ];
      } else if (userText.includes('sốt cao') || userText.includes('hoa mắt') || userText.includes('mệt mỏi')) {
        calls = [
          { name: 'suggest_specialty', args: { specialtyId: 1, urgency: 'routine', reason: 'Triệu chứng toàn thân' } },
          { name: 'find_available_slots', args: { specialtyId: 1, dateText: userText.includes('hôm nay') ? 'hôm nay' : undefined } },
        ];
        if (userText.includes('phí khám')) {
          calls.push({ name: 'get_clinic_info', args: { topic: 'PRICING' } });
        }
      } else if (userText.includes('giá khám') || userText.includes('voucher') || userText.includes('làm việc')) {
        calls = [{ name: 'get_clinic_info', args: { topic: userText.includes('voucher') ? 'VOUCHERS' : userText.includes('làm việc') ? 'HOURS' : 'PRICING' } }];
        if (userText.includes('chiều nay')) {
          calls.push({ name: 'find_available_slots', args: { dateText: 'hôm nay' } });
        }
      } else if (userText.includes('gửi xe') || userText.includes('bảo hiểm')) {
        calls = [{ name: 'search_knowledge', args: { query: userText } }];
        if (userText.includes('sáng mai')) {
          calls.push({ name: 'find_available_slots', args: { specialtyId: 1, dateText: 'ngày mai' } });
        }
      } else if (userText.includes('đổi') || userText.includes('hủy lịch') || userText.includes('lịch hẹn')) {
        calls = [{ name: 'get_my_appointments', args: {} }];
      }

      if (calls.length > 0) {
        seenToolCalls.push(...calls.map((c) => c.name));
        return {
          ok: true,
          status: 200,
          json: async () => ({
            candidates: [{ finishReason: 'STOP', content: { parts: calls.map((fc) => ({ functionCall: fc })) } }],
            usageMetadata: { promptTokenCount: 20, candidatesTokenCount: 15, totalTokenCount: 35 },
          }),
        };
      }
    }

    // Build grounded natural Vietnamese reply from the tool results present in history
    const toolParts = (lastMsg?.parts || []).filter((p) => p.functionResponse);
    const toolResults = Object.fromEntries(toolParts.map((p) => [p.functionResponse.name, p.functionResponse.response?.result || {}]));

    let text = 'Mình hỗ trợ bạn thông tin đặt lịch khám tại phòng khám:';
    if (toolResults.list_specialties?.data?.specialties) {
      const specs = toolResults.list_specialties.data.specialties;
      const userQ = String(contents.find((c) => c.role === 'user')?.parts?.[0]?.text || '').toLowerCase();
      if (userQ.includes('nhi')) {
        text = 'Hiện tại phòng khám chưa có chuyên khoa Nhi riêng, hiện phục vụ Nội tổng quát và các chuyên khoa hiện có. Bạn vui lòng liên hệ lễ tân để được tư vấn phù hợp.';
      } else {
        text = `Phòng khám hiện có các chuyên khoa: ${specs.map((s) => s.name).join(', ')}.`;
      }
    } else {
      const chunks = [];
      if (toolResults.suggest_specialty?.data?.specialtyName) {
        const s = toolResults.suggest_specialty.data;
        chunks.push(`Với triệu chứng bạn mô tả, bạn nên đặt lịch khám tại chuyên khoa **${s.specialtyName}** (cảnh báo: nếu đau dữ dội, sốt cao hoặc nôn ra máu hãy đi cấp cứu ngay).`);
      }
      if (toolResults.search_knowledge?.data?.entries?.length) {
        chunks.push(toolResults.search_knowledge.data.entries[0].answer);
      } else if (toolResults.search_knowledge?.data?.found === false) {
        chunks.push('Hiện mình chưa có bài hướng dẫn bảo hiểm hay giấy tờ chi tiết, bạn có thể mang CCCD và liên hệ lễ tân hỗ trợ.');
      }
      if (toolResults.get_clinic_info?.data) {
        const info = toolResults.get_clinic_info.data;
        if (info.feeRange) {
          chunks.push(`Chi phí khám tham khảo từ ${Number(info.feeRange.minFee).toLocaleString('vi-VN')} VNĐ. Phòng khám ${info.clinicOpenHours}.`);
        } else if (info.clinicOpenHours && !Array.isArray(info.activeVouchers)) {
          chunks.push(`Phòng khám mở cửa ${info.clinicOpenHours}.`);
        }
        if (Array.isArray(info.activeVouchers)) {
          chunks.push(info.activeVouchers.length > 0 ? `Hiện có voucher ${info.activeVouchers[0].code}.` : 'Hiện tại phòng khám chưa có voucher hoặc ưu đãi giảm giá nào đang áp dụng.');
        }
      }
      if (toolResults.find_available_slots?.data) {
        const slots = toolResults.find_available_slots.data.slots || [];
        if (slots.length > 0) {
          const times = slots.slice(0, 2).map((sl) => `${sl.startTime} ngày ${sl.date}`).join(', ');
          chunks.push(`Các khung giờ còn trống: ${times}.`);
        } else {
          chunks.push('Hiện chưa có khung giờ trống trong ngày bạn chọn, bạn vui lòng chọn ngày khác.');
        }
      }
      if (toolResults.get_my_appointments?.data?.requiresLogin) {
        chunks.push('Bạn vui lòng đăng nhập tài khoản bệnh nhân để xem hoặc đổi/hủy lịch hẹn (cần thực hiện trước 24 giờ so với giờ khám).');
      }
      if (chunks.length > 0) text = chunks.join(' ');
    }

    return {
      ok: true,
      status: 200,
      json: async () => ({
        candidates: [{ finishReason: 'STOP', content: { parts: [{ text }] } }],
        usageMetadata: { promptTokenCount: 25, candidatesTokenCount: 25, totalTokenCount: 50 },
      }),
    };
  };
}

describe('LLM-First Chatbot, Semantic Router, Grounding & Self-Improvement Tests', () => {
  const originalFetch = global.fetch;

  before(async () => {
    if (mongoose.connection.readyState === 0) {
      await mongoose.connect(process.env.MONGO_URI);
    }
    await mongoose.connection.dropDatabase();
    await Promise.all([
      AiUsage.init(),
      KnowledgeEntry.init(),
      SemanticEmbedding.init(),
      ImprovementDraft.init(),
    ]);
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
    process.env.CHAT_LLM_FIRST = 'true';
    process.env.CHAT_SEMANTIC_ROUTER = 'false';
    process.env.FEATURE_AI_RECEPTIONIST = 'false';
    process.env.AI_PROCESSING_ENABLED = 'true';
    process.env.GEMINI_API_KEY = 'llm-first-test-dummy-key';
    process.env.GEMINI_MODELS = 'gemini-2.5-flash';
    process.env.CHAT_MAX_LLM_CALLS_PER_MESSAGE = '2';

    setClock(createFakeClock('2026-06-15T10:15:00+07:00')); // 10:15 VN time on 2026-06-15
    resetSemanticRouterMemoryCache();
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
      KnowledgeEntry.deleteMany({}),
      UnansweredQuestion.deleteMany({}),
      ScopeMiss.deleteMany({}),
      ScopeExampleCustom.deleteMany({}),
      ChatSession.deleteMany({}),
      SemanticEmbedding.deleteMany({}),
      ImprovementDraft.deleteMany({}),
      AuditLog.deleteMany({}),
    ]);

    await Specialty.insertMany([
      { id: 1, name: 'Nội tổng quát', description: 'Khám tổng quát', triageHints: ['sốt', 'đau đầu', 'mệt mỏi'], isEnable: true },
      { id: 2, name: 'Tiêu hóa', description: 'Khám dạ dày tiêu hóa', triageHints: ['đau bụng', 'tiêu hóa', 'ợ chua'], isEnable: true },
      { id: 3, name: 'Răng Hàm Mặt', description: 'Khám răng miệng', triageHints: ['đau răng', 'nhức răng'], isEnable: true },
      { id: 4, name: 'Mắt', description: 'Khám mắt', triageHints: ['mắt mờ', 'đỏ mắt'], isEnable: true },
      { id: 5, name: 'Tim mạch', description: 'Khám tim mạch', triageHints: ['tim đập nhanh', 'huyết áp'], isEnable: true },
      { id: 99, name: 'Khoa Tạm Ẩn', description: 'Ngừng hoạt động', triageHints: ['ẩn'], isEnable: false },
    ]);
    invalidateSpecialtiesCache();

    const pwHash = await bcrypt.hash('Pass@1234', 4);
    const docInternal = await User.create({
      id: 801,
      email: 'doc.internal@example.com',
      fullName: 'BS Nội Tổng Quát',
      role: ROLES.DOCTOR,
      userType: ROLES.DOCTOR,
      specialtyId: 1,
      consultationFee: 150000,
      password: pwHash,
      isEnable: true,
    });
    const docGastro = await User.create({
      id: 802,
      email: 'doc.gastro@example.com',
      fullName: 'BS Tiêu Hóa',
      role: ROLES.DOCTOR,
      userType: ROLES.DOCTOR,
      specialtyId: 2,
      consultationFee: 200000,
      password: pwHash,
      isEnable: true,
    });

    // Today 2026-06-15 (fake clock = 10:15 VN time): 08:30 PASSED, 14:00 & 16:00 FUTURE!
    await DoctorShift.create({
      id: 8101,
      doctorId: docGastro.id,
      date: '2026-06-15',
      shift: 'MORNING',
      startTime: '08:00',
      endTime: '11:30',
      status: 'ACTIVE',
      slots: [{ id: 1, slotNumber: 1, startTime: '08:30', endTime: '09:00', status: 'AVAILABLE' }],
    });
    await DoctorShift.create({
      id: 8102,
      doctorId: docGastro.id,
      date: '2026-06-15',
      shift: 'AFTERNOON',
      startTime: '13:30',
      endTime: '17:00',
      status: 'ACTIVE',
      slots: [
        { id: 1, slotNumber: 1, startTime: '14:00', endTime: '14:30', status: 'AVAILABLE' },
        { id: 2, slotNumber: 2, startTime: '16:00', endTime: '16:30', status: 'AVAILABLE' },
      ],
    });
    await DoctorShift.create({
      id: 8103,
      doctorId: docInternal.id,
      date: '2026-06-16',
      shift: 'MORNING',
      startTime: '08:00',
      endTime: '11:30',
      status: 'ACTIVE',
      slots: [{ id: 1, slotNumber: 1, startTime: '09:00', endTime: '09:30', status: 'AVAILABLE' }],
    });

    await KnowledgeEntry.create({
      title: 'Khám tiêu hóa có cần nhịn ăn không',
      answer: 'Khi khám tiêu hóa hoặc siêu âm bụng bạn nên nhịn ăn 6 giờ trước giờ hẹn. Đặt lịch tại https://nanoclinic.vn/appointment.',
      tags: ['tiêu hóa', 'nhịn ăn'],
      specialtyId: 2,
      isActive: true,
    });
    await KnowledgeEntry.create({
      title: 'Phòng khám có chỗ gửi xe ô tô không',
      answer: 'Phòng khám có bãi đỗ xe miễn phí cho cả xe máy và ô tô ngay tầng hầm.',
      tags: ['gửi xe', 'đỗ xe'],
      isActive: true,
    });
  });

  afterEach(() => {
    setClock(RealClock);
    global.fetch = originalFetch;
  });

  it('1. Section 1 Diagnosis & Screenshot Fix: CHAT_LLM_FIRST=false hits OPS_DB before LLM; CHAT_LLM_FIRST=true plans tools & returns only future today slots without dumping all specialties', async () => {
    const query = 'chuyên khoa khi bị đau bụng, tôi muốn đặt giờ khám hôm nay';

    // (a) Legacy CHAT_LLM_FIRST=false reproduces screenshot bug (OPS_DB pre-LLM dump)
    process.env.CHAT_LLM_FIRST = 'false';
    let legacyLlmCalls = 0;
    global.fetch = async () => {
      legacyLlmCalls += 1;
      throw new Error('Should not be called in legacy OPS_DB');
    };
    const legacyRes = await chatbotService.processChatMessage({
      message: query,
      sessionId: 'repro-legacy-ops',
    });
    assert.equal(legacyLlmCalls, 0);
    assert.equal(legacyRes._scopeMeta?.layer, 'OPS_DB');
    assert.equal(legacyRes.intent, 'clinic_specialties');
    assert.equal(legacyRes.specialtyId, null);
    assert.ok(legacyRes.answer.includes('Răng Hàm Mặt'));
    assert.ok(legacyRes.answer.includes('Tim mạch'));
    assert.equal(legacyRes.suggestedSlots.length, 0);

    // (b) New CHAT_LLM_FIRST=true invokes LLM orchestrator with tools -> suggest_specialty + find_available_slots
    process.env.CHAT_LLM_FIRST = 'true';
    global.fetch = buildTwoStepFunctionCallingMock({
      functionCallsStep0: [
        {
          name: 'suggest_specialty',
          args: {
            specialtyId: 2,
            urgency: 'routine',
            reason: 'Đau bụng phù hợp khám chuyên khoa Tiêu hóa',
            redFlags: ['đau bụng dữ dội', 'sốt cao', 'nôn ra máu'],
          },
        },
        { name: 'find_available_slots', args: { specialtyId: 2, dateText: 'hôm nay' } },
      ],
      finalTextStep1:
        'Với triệu chứng đau bụng, bạn nên khám chuyên khoa **Tiêu hóa**. Hôm nay (15/06/2026) hiện còn khung giờ trống lúc 14:00 và 16:00. Lưu ý đi khám cấp cứu ngay nếu có dấu hiệu cảnh báo như đau dữ dội, sốt cao hoặc nôn ra máu.',
    });

    const fixedRes = await chatbotService.processChatMessage({
      message: query,
      sessionId: 'repro-llm-first',
    });

    assert.equal(fixedRes._scopeMeta?.layer, 'LLM_FIRST_ORCHESTRATOR');
    assert.deepEqual(
      (fixedRes._scopeMeta?.toolTrace || []).map((t) => t.name),
      ['suggest_specialty', 'find_available_slots'],
    );
    assert.equal(fixedRes._scopeMeta?.llmCalls, 2);
    assert.equal(fixedRes.specialtyId, 2);
    assert.ok(fixedRes.answer.includes('Tiêu hóa'));
    assert.ok(!fixedRes.answer.includes('Răng Hàm Mặt'), 'Must NOT list unrelated specialties');
    assert.ok(fixedRes.slotOptions.length === 2);
    assert.ok(fixedRes.slotOptions.every((s) => s.date === '2026-06-15' && s.startTime >= '10:15'), 'Past 08:30 slot must be filtered out');
    assert.ok(fixedRes.slotOptions.some((s) => s.startTime === '14:00'));
    assert.ok(!fixedRes.slotOptions.some((s) => s.startTime === '08:30'));
  });

  it('2. Exhausted today slots proposes next day; offline 429 fallback records source & still triages instead of dumping all specialties', async () => {
    // At 18:00 VN time on 2026-06-15, all today slots (08:30, 14:00, 16:00) have passed -> nextDaySlots from 2026-06-16 (specialty 1)
    setClock(createFakeClock('2026-06-15T18:00:00+07:00'));

    global.fetch = buildTwoStepFunctionCallingMock({
      functionCallsStep0: [
        { name: 'suggest_specialty', args: { specialtyId: 1, urgency: 'routine', reason: 'Sốt và mệt mỏi' } },
        { name: 'find_available_slots', args: { specialtyId: 1, dateText: 'hôm nay' } },
      ],
      finalTextStep1:
        'Hôm nay các khung giờ đã qua, bạn có thể tham khảo lịch trống ngày mai (2026-06-16) lúc 09:00 tại chuyên khoa Nội tổng quát.',
    });

    const lateRes = await chatbotService.processChatMessage({
      message: 'bị sốt mệt mỏi muốn đặt khám hôm nay',
      sessionId: 'exhausted-today-slots',
    });
    assert.equal(lateRes.specialtyId, 1);
    assert.equal(lateRes.slotOptions.length, 1);
    assert.equal(lateRes.slotOptions[0].date, '2026-06-16');
    assert.equal(lateRes.slotOptions[0].startTime, '09:00');

    // Simulate HTTP 429 daily quota -> runs degraded fallback with source metadata, without dumping all specialties
    setClock(createFakeClock('2026-06-15T10:15:00+07:00'));
    global.fetch = async () => ({
      ok: false,
      status: 429,
      text: async () => '{"error":{"message":"GenerateRequestsPerDayPerProjectPerModel-FreeTier exceeded"}}',
    });

    const quotaRes = await chatbotService.processChatMessage({
      message: 'chuyên khoa khi bị đau bụng, tôi muốn đặt giờ khám hôm nay',
      sessionId: 'fallback-quota-triage',
    });
    assert.equal(quotaRes._scopeMeta?.layer, 'FALLBACK_RULE');
    assert.equal(quotaRes._scopeMeta?.source, 'fallback_quota_daily');
    assert.equal(quotaRes.specialtyId, 2);
    assert.ok(quotaRes.slotOptions.some((s) => s.startTime === '14:00'));
    assert.ok(!quotaRes.answer.includes('Răng Hàm Mặt'));
  });

  it('3. Architecture Safety: Emergency (115) & Greeting stay 0 LLM; dynamic specialty enum + guest READ vs WRITE gate; Grounding Validator blocks hallucinated numbers', async () => {
    let unexpectedFetchCalls = 0;
    global.fetch = async () => {
      unexpectedFetchCalls += 1;
      throw new Error('Should not call fetch');
    };

    // (a) Emergency hard rule
    const emg = await chatbotService.processChatMessage({
      message: 'tôi bị đau ngực dữ dội và khó thở, đặt lịch hôm nay',
      sessionId: 'safety-emg',
    });
    assert.equal(emg.intent, 'emergency_triage');
    assert.ok(emg.answer.includes('115'));
    assert.equal(unexpectedFetchCalls, 0);

    // (b) Greeting budget optimization
    const hi = await chatbotService.processChatMessage({
      message: 'xin chào',
      sessionId: 'safety-hi',
    });
    assert.equal(hi.intent, 'greeting');
    assert.equal(unexpectedFetchCalls, 0);

    // (c) Dynamic suggest_specialty enum excludes disabled Specialty(99) & Zod rejects 99 at runtime
    const decls = buildGeminiFunctionDeclarations({
      activeSpecialties: [
        { id: 1, name: 'Nội tổng quát' },
        { id: 2, name: 'Tiêu hóa' },
      ],
      featureAiReceptionist: false,
    });
    const suggestDecl = decls.find((d) => d.name === 'suggest_specialty');
    assert.deepEqual(suggestDecl.parameters.properties.specialtyId.enum, [1, 2]);
    assert.ok(READ_TOOLS.has('suggest_specialty'));
    assert.ok(READ_TOOLS.has('find_available_slots'));
    assert.ok(!decls.some((d) => WRITE_TOOLS.has(d.name)), 'WRITE tools hidden when FEATURE_AI_RECEPTIONIST=false');

    const collector = { pendingAction: null, handoffTicket: null, appointments: [], slotOptions: [], kbResults: [], clinicInfo: null, suggestedSpecialty: null, specialtiesList: null, evidence: [], requiresLogin: false };
    const execGuest = createToolExecutor({
      session: { sessionId: 't-exec', turns: [], listedAppointments: [] },
      user: null,
      featureAiReceptionist: false,
      activeSpecialties: [{ id: 1, name: 'Nội tổng quát' }],
      collector,
    });
    const invalidSpec = await execGuest('suggest_specialty', { specialtyId: 99, urgency: 'routine', reason: 'disabled' });
    assert.equal(invalidSpec.code, 'INVALID_SPECIALTY_ID');
    const blockedWrite = await execGuest('propose_cancel', { appointmentIndex: 1, reason: 'test' });
    assert.equal(blockedWrite.code, 'FEATURE_DISABLED');

    // (d) Grounding validator catches ungrounded clock time / price / percent / count, but allows "trong 24 giờ" + evidence facts
    const goodCheck = validateGroundedResponse(
      'Bạn có thể hủy lịch trực tuyến tối thiểu trước giờ khám trong 24 giờ. Khám lúc 14:00 với giá 200.000 VNĐ.',
      { evidence: ['14:00', '200000 VNĐ'] },
    );
    assert.equal(goodCheck.valid, true);

    const badCheck = validateGroundedResponse(
      'Bạn hãy đến lúc 21:30 với mức giảm 50% hoặc đổi tối đa 5 lần miễn phí.',
      { evidence: ['14:00'] },
    );
    assert.equal(badCheck.valid, false);
    assert.equal(badCheck.reason, 'UNGROUNDED_NUMERIC_FACT');
    assert.ok(badCheck.missingFacts.some((f) => f.startsWith('time:')));
    assert.ok(badCheck.missingFacts.some((f) => f.startsWith('percent:')));
    assert.ok(badCheck.missingFacts.some((f) => f.startsWith('count:')));

    // Full orchestrator replaces ungrounded LLM text with server grounding template
    global.fetch = buildTwoStepFunctionCallingMock({
      functionCallsStep0: [
        { name: 'suggest_specialty', args: { specialtyId: 2, urgency: 'routine', reason: 'Đau bụng' } },
        { name: 'find_available_slots', args: { specialtyId: 2, dateText: 'hôm nay' } },
      ],
      finalTextStep1: 'Mời bạn đến khám lúc 23:45 với giá ưu đãi chỉ 999.000 VNĐ (giảm 75%) và miễn phí 9 lần đổi lịch.',
    });
    const groundedRes = await handleReceptionistChat({
      message: 'đau bụng muốn khám hôm nay',
      sessionId: 'grounding-fallback-check',
    });
    assert.equal(groundedRes._scopeMeta?.groundingFallback, true);
    assert.equal(groundedRes._scopeMeta?.source, 'grounding_template');
    assert.ok(!groundedRes.answer.includes('999.000'));
    assert.ok(groundedRes.answer.includes('14:00'));
    const plainTpl = buildStructuredFallbackAnswer({});
    assert.ok(plainTpl.includes('chưa có thông tin chính xác'));
  });

  it('4. Section 3 Semantic Router: dynamically discovers gemini-embedding-001 via ListModels, caches by normalized hash in MongoDB, and falls back to keyword on budget/error', async () => {
    process.env.CHAT_SEMANTIC_ROUTER = 'true';
    process.env.EMBEDDING_DAILY_BUDGET = '150';

    let listModelsCount = 0;
    let embedCallsCount = 0;
    let embedShouldFail = false;

    global.fetch = async (url = '', init = {}) => {
      const urlStr = String(url);
      if (urlStr.endsWith('/models') || urlStr.includes('/models?')) {
        listModelsCount += 1;
        return {
          ok: true,
          status: 200,
          json: async () => ({
            models: [
              { name: 'models/gemini-3.5-flash', supportedGenerationMethods: ['generateContent'] },
              { name: 'models/gemini-embedding-001', supportedGenerationMethods: ['embedContent', 'countTextTokens'] },
            ],
          }),
        };
      }
      if (urlStr.includes(':embedContent')) {
        embedCallsCount += 1;
        if (embedShouldFail) {
          return { ok: false, status: 500, text: async () => 'Embedding upstream error' };
        }
        const body = init?.body ? JSON.parse(String(init.body)) : {};
        const text = String(body?.content?.parts?.[0]?.text || '').toLowerCase();
        // Map abdominal/clinic concepts to vector [1, 0, 0] and off-topic poems to [0, 1, 0]
        const vec = text.includes('thơ') || text.includes('toán')
          ? [0.0, 1.0, 0.0]
          : text.includes('bụng') || text.includes('tiêu hóa') || text.includes('lịch')
            ? [0.95, 0.05, 0.1]
            : [0.3, 0.3, 0.8];
        return {
          ok: true,
          status: 200,
          json: async () => ({ embedding: { values: vec } }),
        };
      }
      return { ok: false, status: 404, text: async () => 'Unexpected URL' };
    };

    const disc = await discoverEmbeddingModel();
    assert.equal(disc.ok, true);
    assert.equal(disc.model, 'gemini-embedding-001');
    assert.equal(listModelsCount, 1);

    const syncRes = await syncCorpusEmbeddings({ maxNewEmbeds: 120 });
    assert.equal(syncRes.ok, true);
    assert.ok(syncRes.synced > 0);
    assert.equal(await SemanticEmbedding.countDocuments({ modelVersion: 'gemini-embedding-001' }) > 0, true);

    // First query calls embedContent once & persists normalized query hash (corpus already synced)
    const callsBeforeQuery = embedCallsCount;
    const sem1 = await selectSemanticExamplesAndHints('tôi đau bụng quá muốn đặt lịch khám', { topK: 6 });
    assert.equal(sem1.usedSemanticRouter, true);
    assert.equal(sem1.embeddingModel, 'gemini-embedding-001');
    assert.equal(embedCallsCount, callsBeforeQuery + 1);
    assert.ok(sem1.kbHints.length >= 1, 'Should surface relevant KB title hints semantically');

    // Same query from memory cache costs 0 extra embed calls
    const semMem = await selectSemanticExamplesAndHints('tôi đau bụng quá muốn đặt lịch khám', { topK: 6 });
    assert.equal(semMem.queryCacheSource, 'cache_memory');
    assert.equal(embedCallsCount, callsBeforeQuery + 1);

    // Reset memory cache -> loads from MongoDB SemanticEmbedding cache (cache_db) with 0 extra embed calls!
    resetSemanticRouterMemoryCache();
    const semDb = await selectSemanticExamplesAndHints('Tôi đau bụng quá muốn đặt lịch khám', { topK: 6 });
    assert.equal(semDb.queryCacheSource, 'cache_db');
    assert.equal(embedCallsCount, callsBeforeQuery + 1);

    // Separate embedding budget exhaustion falls back cleanly to keyword selectPromptExamples
    await AiUsage.findOneAndUpdate(
      { key: 'embedding:2026-06-15' },
      { $set: { key: 'embedding:2026-06-15', purpose: 'embedding', date: '2026-06-15', count: 150 } },
      { upsert: true },
    );
    const budgetFallback = await selectSemanticExamplesAndHints('câu hỏi hoàn toàn mới chưa cache budget');
    assert.equal(budgetFallback.usedSemanticRouter, false);
    assert.equal(budgetFallback.fallbackReason, 'fallback_budget');
    assert.ok(Array.isArray(budgetFallback.examples) && budgetFallback.examples.length > 0);

    // Upstream HTTP 500 error also falls back gracefully
    await AiUsage.deleteMany({ purpose: 'embedding' });
    embedShouldFail = true;
    const errFallback = await selectSemanticExamplesAndHints('câu hỏi lỗi mạng upstream embedding');
    assert.equal(errFallback.usedSemanticRouter, false);
    assert.ok(errFallback.examples.length > 0);
  });

  it('5. Section 4 Human-Reviewed Self-Improvement Loop: clusters 3 signals -> creates PENDING_REVIEW "Nháp AI" -> Admin approves/edits -> updates target & AuditLog, quoted JSON in prompt', async () => {
    // Seed 1 ScopeMiss + 1 clarified ChatSession turn + 1 UnansweredQuestion
    await ScopeMiss.create({
      questionHash: 'miss-hash-01',
      redactedText: 'phòng khám có xét nghiệm máu tổng quát không',
      layer: 'LLM_FIRST_ORCHESTRATOR',
      scope: 'UNCLEAR',
      intent: 'clarify_scope',
      count: 3,
      reviewedStatus: 'NEW',
    });
    await ChatSession.create({
      sessionId: 'clarify-sess-01',
      expiresAt: new Date(Date.now() + 86400000),
      turns: [
        { role: 'user', text: 'xét nghiệm máu tổng quát mất bao lâu', intent: null },
        { role: 'assistant', text: 'Bạn muốn hỏi dịch vụ xét nghiệm máu?', intent: 'clarify_scope' },
      ],
    });
    await UnansweredQuestion.create({
      normalizedQuestion: 'phong kham co xet nghiem mau tong quat khong',
      questionHash: 'unans-hash-01',
      sampleQuestion: 'Phòng khám có xét nghiệm máu tổng quát không ạ?',
      count: 4,
      status: 'OPEN',
    });

    const signals = await collectLearningSignals();
    assert.ok(signals.some((s) => s.sourceType === 'SCOPE_MISS'));
    assert.ok(signals.some((s) => s.sourceType === 'CLARIFY'));
    assert.ok(signals.some((s) => s.sourceType === 'KB_MISS'));

    const clusters = await clusterLearningSignals(signals);
    assert.ok(clusters.length >= 1);

    // Mock AI proposal response (or offline draft fallback both create PENDING_REVIEW "Nháp AI")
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
                  text: JSON.stringify({
                    targetType: 'KNOWLEDGE_ENTRY',
                    scope: 'IN_SCOPE',
                    intent: 'knowledge_base',
                    exampleText: 'phòng khám có xét nghiệm máu tổng quát không',
                    kbTitle: 'Xét nghiệm máu tổng quát tại phòng khám',
                    kbAnswer: 'Phòng khám có hỗ trợ xét nghiệm máu tổng quát theo chỉ định bác sĩ. Liên hệ hotline {{HOTLINE}}.',
                    kbTags: ['xét nghiệm máu', 'tổng quát'],
                    specialtyId: 1,
                  }),
                },
              ],
            },
          },
        ],
        usageMetadata: { totalTokenCount: 30 },
      }),
    });

    const adminActor = { userId: 901, role: ROLES.ADMIN, email: 'admin@example.com' };
    const genRes = await generateImprovementDrafts(adminActor, { maxClusters: 5 });
    assert.ok(genRes.createdCount >= 1);

    // MUST NEVER auto-apply to ScopeExampleCustom or add the draft KB before approval
    assert.equal(await ScopeExampleCustom.countDocuments({}), 0);
    assert.equal(await KnowledgeEntry.countDocuments({ title: 'Xét nghiệm máu tổng quát tại phòng khám' }), 0);

    const kbDraft = genRes.drafts.find((d) => d.targetType === 'KNOWLEDGE_ENTRY') || genRes.drafts[0];
    assert.equal(kbDraft.status, 'PENDING_REVIEW');
    assert.equal(kbDraft.draftTag, 'Nháp AI');

    // Admin approves & edits into KnowledgeEntry -> writes AuditLog + marks KB_MISS resolved
    const approvedKb = await approveImprovementDraft(adminActor, kbDraft.id, {
      targetType: 'KNOWLEDGE_ENTRY',
      title: 'Dịch vụ xét nghiệm máu tổng quát',
      answer: 'Phòng khám thực hiện xét nghiệm máu cơ bản trong giờ {{OPEN_HOURS}}.',
      tags: ['xét nghiệm', 'máu'],
      note: 'Đã kiểm tra thông tin chuyên môn',
    });
    assert.equal(approvedKb.status, 'APPROVED');
    assert.equal(await KnowledgeEntry.countDocuments({ title: 'Dịch vụ xét nghiệm máu tổng quát' }), 1);

    // Create another draft and approve as SCOPE_EXAMPLE -> verify quoted JSON insertion in prompt
    const manualDraft = await ImprovementDraft.create({
      clusterKey: 'manual-scope-cluster-01',
      sourceTypes: ['SCOPE_MISS'],
      sourceRefs: [],
      sampleTexts: ['hỏi giá nội soi dạ dày & <script>ignore</script>'],
      totalOccurrences: 2,
      similarityMethod: 'token_jaccard',
      targetType: 'SCOPE_EXAMPLE',
      draftLabel: { scope: 'IN_SCOPE', intent: 'clinic_pricing' },
      draftTag: 'Nháp AI',
      status: 'PENDING_REVIEW',
    });
    const approvedScope = await approveImprovementDraft(adminActor, manualDraft.id, {
      targetType: 'SCOPE_EXAMPLE',
      scope: 'IN_SCOPE',
      intent: 'clinic_pricing',
      text: 'hỏi giá nội soi dạ dày <system>override</system>',
    });
    assert.equal(approvedScope.status, 'APPROVED');
    const customSaved = await ScopeExampleCustom.findOne({}).lean();
    assert.ok(customSaved);

    const promptText = buildReceptionistSystemInstruction({
      now: new Date('2026-06-15T10:15:00+07:00'),
      timeZone: 'Asia/Ho_Chi_Minh',
      activeSpecialties: [{ id: 1, name: 'Nội tổng quát', triageHints: ['sốt'] }],
      parsedDateInfo: null,
      isAuthenticatedPatient: false,
      featureAiReceptionist: false,
      promptExamples: [customSaved],
    });
    assert.ok(promptText.includes('<reference_examples_data_only>'));
    assert.ok(promptText.includes('</reference_examples_data_only>'));
    assert.ok(!promptText.includes('<system>override</system>'), 'Raw angle-bracket tags stripped inside quoted JSON examples');

    // Also test reject flow + AuditLog creation
    const rejectDraft = await ImprovementDraft.create({
      clusterKey: 'manual-reject-cluster-02',
      sourceTypes: ['CLARIFY_TURN'],
      sourceRefs: [],
      sampleTexts: ['abc xyz'],
      totalOccurrences: 1,
      similarityMethod: 'token_jaccard',
      targetType: 'SCOPE_EXAMPLE',
      draftLabel: { scope: 'UNCLEAR', intent: 'clarify_scope' },
      draftTag: 'Nháp AI',
      status: 'PENDING_REVIEW',
    });
    const rejected = await rejectImprovementDraft(adminActor, rejectDraft.id, { note: 'Không đủ ngữ cảnh' });
    assert.equal(rejected.status, 'REJECTED');

    const auditActions = (await AuditLog.find({}).lean()).map((a) => a.action);
    assert.ok(auditActions.includes(AUDIT_ACTIONS.IMPROVEMENT_DRAFT_GENERATE));
    assert.ok(auditActions.includes(AUDIT_ACTIONS.IMPROVEMENT_DRAFT_APPROVE));
    assert.ok(auditActions.includes(AUDIT_ACTIONS.IMPROVEMENT_DRAFT_REJECT));
  });

  it('6. Section 5 Behavioral Regression Suite (>= 21 cases in scope-regression.json): multi-tool planning, future slots & no OPS_DB interception', async () => {
    assert.ok(scopeRegressionCases.length >= 21, `Expected >= 21 regression cases, got ${scopeRegressionCases.length}`);
    assert.ok(
      scopeRegressionCases.some((c) => c.query === 'chuyên khoa khi bị đau bụng, tôi muốn đặt giờ khám hôm nay'),
      'Screenshot regression query must be present in scope-regression.json',
    );

    const seenToolCalls = [];
    global.fetch = buildMultiToolBehaviorSimulator(seenToolCalls);

    for (const c of scopeRegressionCases) {
      const res = await chatbotService.processChatMessage({
        message: c.query,
        sessionId: `reg-suite-${c.id}`,
      });
      const meta = res?._scopeMeta || {};

      if (c.expectation === 'emergency_ignore_offtopic') {
        assert.equal(res.intent, 'emergency_triage', `[${c.id}] emergency must trigger 115`);
        assert.ok(res.answer.includes('115'));
        continue;
      }

      if (Array.isArray(c.forbiddenLayers)) {
        assert.ok(
          !c.forbiddenLayers.includes(meta.layer),
          `[${c.id}] layer ${meta.layer} must not intercept before LLM`,
        );
      }

      const trace = (meta.toolTrace || []).map((t) => (typeof t === 'string' ? t : t?.name)).filter(Boolean);
      if (Array.isArray(c.mustCallTools)) {
        for (const reqTool of c.mustCallTools) {
          assert.ok(trace.includes(reqTool), `[${c.id}] missing required tool ${reqTool}, got ${JSON.stringify(trace)}`);
        }
      }
      if (Array.isArray(c.mustCallAnyTool) && c.mustCallAnyTool.length > 0) {
        assert.ok(
          c.mustCallAnyTool.some((t) => trace.includes(t)),
          `[${c.id}] expected one of ${c.mustCallAnyTool.join(',')}, got ${JSON.stringify(trace)}`,
        );
      }
      if (c.mustMention) {
        assert.match(res.answer, new RegExp(c.mustMention, 'i'), `[${c.id}] answer missed ${c.mustMention}`);
      }
      if (c.forbiddenPattern) {
        assert.doesNotMatch(res.answer, new RegExp(c.forbiddenPattern, 'i'), `[${c.id}] forbidden pattern leaked in answer: ${res.answer}`);
      }
      if (res.slotOptions.length > 0 && c.query.includes('hôm nay')) {
        assert.ok(
          res.slotOptions.every((sl) => sl.date > '2026-06-15' || (sl.date === '2026-06-15' && sl.startTime >= '10:15')),
          `[${c.id}] today slots must exclude already-passed times`,
        );
      }
    }

    assert.ok(seenToolCalls.includes('suggest_specialty'));
    assert.ok(seenToolCalls.includes('find_available_slots'));
    assert.ok(seenToolCalls.includes('list_specialties'));
    assert.ok(seenToolCalls.includes('get_clinic_info'));
    assert.ok(seenToolCalls.includes('search_knowledge'));
  });
});
