const { describe, it, before, after, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const mongoose = require('mongoose');

const { Specialty, User, Voucher, KnowledgeEntry, AiUsage, ChatSession } = require('../src/models');
const { configService } = require('../src/config/config.service');
const { invalidateSpecialtiesCache } = require('../src/services/geminiTriage.service');
const { circuitBreakers, setTestToolRunner, setEvalRetryPolicy, setUsageNamespace } = require('../src/services/gemini.client');
const { processChatMessage } = require('../src/services/chatbot.service');
const { getClinicStructuredSnapshot } = require('../src/services/chatbotOps.service');
const {
  buildStructuredFallbackAnswer,
  resolveClinicInfoRenderTopics,
} = require('../src/services/aiReceptionist/groundingValidator.service');
const { scopeClinicInfoSnapshotForTool } = require('../src/services/aiReceptionist/tools.service');
const { SERVER_MIXED_OFFTOPIC_SUFFIX } = require('../src/services/aiReceptionist/finalAnswer.service');

const realFetch = global.fetch;

function buildGeminiFunctionCallsResponse(calls = []) {
  return {
    ok: true,
    status: 200,
    json: async () => ({
      candidates: [
        {
          finishReason: 'STOP',
          content: {
            parts: calls.map((c) => ({
              functionCall: { name: c.name, args: c.args || {} },
            })),
          },
        },
      ],
      usageMetadata: { promptTokenCount: 20, candidatesTokenCount: 20, totalTokenCount: 40 },
    }),
  };
}

function mockTwoStepModel({ step1Calls = [], finalArgs }) {
  let step = 0;
  return async () => {
    step += 1;
    if (step === 1 && step1Calls.length > 0) {
      return buildGeminiFunctionCallsResponse(step1Calls);
    }
    return buildGeminiFunctionCallsResponse([{ name: 'final_answer', args: finalArgs }]);
  };
}

function assertUncertainTopicPayload(res, { expectMixedSuffix = false } = {}) {
  const hotline = configService.clinicHotline || '1900 6868';
  assert.ok(
    res.answer.includes('Mình chưa có thông tin chính xác về mục này'),
    `Expected missing-topic template, got: ${res.answer}`,
  );
  assert.ok(res.answer.includes(hotline), `Expected hotline "${hotline}" in answer, got: ${res.answer}`);
  assert.ok(
    Array.isArray(res.quickReplies) && res.quickReplies.some((q) => /Chuyển cho lễ tân/i.test(String(q?.label || ''))),
    `Expected "Chuyển cho lễ tân" quickReply, got: ${JSON.stringify(res.quickReplies)}`,
  );
  assert.ok(
    Array.isArray(res.actions) && res.actions.some((a) => a?.type === 'CALL' && String(a?.label || '').includes(hotline)),
    `Expected CALL hotline action, got: ${JSON.stringify(res.actions)}`,
  );

  // Must NEVER dump generic clinic info block (pricing, hours, address, parking, vouchers)
  assert.ok(!res.answer.includes('Giờ làm việc:'), `Must not leak hours block: ${res.answer}`);
  assert.ok(!res.answer.includes('Địa chỉ:'), `Must not leak address block: ${res.answer}`);
  assert.ok(!res.answer.includes('Khu vực đỗ xe:'), `Must not leak parking block: ${res.answer}`);
  assert.ok(!res.answer.includes('Voucher hiện có:'), `Must not leak voucher block: ${res.answer}`);
  assert.ok(!res.answer.includes('Chi phí khám tham khảo:'), `Must not leak pricing block: ${res.answer}`);

  if (expectMixedSuffix) {
    assert.ok(
      res.answer.includes(SERVER_MIXED_OFFTOPIC_SUFFIX),
      `Expected mixed off-topic suffix, got: ${res.answer}`,
    );
  }
}

describe('Missing-topic fallback & topic-scoped clinic info rendering (offline, keyword-free)', () => {
  const prevParking = process.env.CLINIC_PARKING_INFO;
  const prevAi = process.env.AI_PROCESSING_ENABLED;
  const prevLlmFirst = process.env.CHAT_LLM_FIRST;
  const prevFeature = process.env.FEATURE_AI_RECEPTIONIST;
  const prevApiKey = process.env.GEMINI_API_KEY;
  const prevModels = process.env.GEMINI_MODELS;

  before(async () => {
    await mongoose.connect(process.env.MONGO_URI);
    await Promise.all([
      Specialty.deleteMany({}),
      User.deleteMany({}),
      Voucher.deleteMany({}),
      KnowledgeEntry.deleteMany({}),
      AiUsage.deleteMany({}),
      ChatSession.deleteMany({}),
    ]);

    await Specialty.insertMany([
      { id: 1, name: 'Nội tổng quát', description: 'Khám nội tổng quát', triageHints: ['sốt', 'mệt'], isEnable: true },
      { id: 2, name: 'Tim mạch', description: 'Khám tim mạch', triageHints: ['tim đập nhanh'], isEnable: true },
    ]);
    await User.insertMany([
      {
        id: 201,
        fullName: 'Trần Minh Quang',
        email: 'bs.quang.scoping@test.local',
        password: 'hashed_password_placeholder',
        role: 'Doctor',
        userType: 'Doctor',
        specialtyId: 1,
        consultationFee: 250000,
        isEnable: true,
      },
      {
        id: 202,
        fullName: 'Lê Thu Hà',
        email: 'bs.ha.scoping@test.local',
        password: 'hashed_password_placeholder',
        role: 'Doctor',
        userType: 'Doctor',
        specialtyId: 2,
        consultationFee: 400000,
        isEnable: true,
      },
    ]);
    await Voucher.create({
      id: 701,
      code: 'SUMMER15',
      name: 'Ưu đãi khám mùa hè',
      discountType: 'PERCENT',
      discountValue: 15,
      enable: true,
      expiryDate: new Date(Date.now() + 30 * 86400 * 1000),
    });
    // Seed ONLY unrelated KB entry so missing-topic queries genuinely get found:false from search_knowledge
    await KnowledgeEntry.create({
      id: 801,
      title: 'Chuẩn bị siêu âm ổ bụng',
      answer: 'Trước khi siêu âm ổ bụng nên nhịn ăn 6 giờ và uống đủ nước lọc.',
      tags: ['sieu am', 'o bung', 'nhin an'],
      isActive: true,
    });
    invalidateSpecialtiesCache();
  });

  beforeEach(async () => {
    global.fetch = realFetch;
    setTestToolRunner(null);
    setEvalRetryPolicy(null);
    setUsageNamespace(null);
    process.env.AI_PROCESSING_ENABLED = 'true';
    process.env.CHAT_LLM_FIRST = 'true';
    process.env.FEATURE_AI_RECEPTIONIST = 'false';
    process.env.GEMINI_API_KEY = 'missing-topic-scoping-dummy-key';
    process.env.GEMINI_MODELS = 'gemini-3.5-flash-lite';
    process.env.CLINIC_PARKING_INFO = 'Hầm B1 rộng rãi miễn phí cho xe máy và ô tô';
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
    if (prevParking === undefined) delete process.env.CLINIC_PARKING_INFO;
    else process.env.CLINIC_PARKING_INFO = prevParking;
    if (prevAi === undefined) delete process.env.AI_PROCESSING_ENABLED;
    else process.env.AI_PROCESSING_ENABLED = prevAi;
    if (prevLlmFirst === undefined) delete process.env.CHAT_LLM_FIRST;
    else process.env.CHAT_LLM_FIRST = prevLlmFirst;
    if (prevFeature === undefined) delete process.env.FEATURE_AI_RECEPTIONIST;
    else process.env.FEATURE_AI_RECEPTIONIST = prevFeature;
    if (prevApiKey === undefined) delete process.env.GEMINI_API_KEY;
    else process.env.GEMINI_API_KEY = prevApiKey;
    if (prevModels === undefined) delete process.env.GEMINI_MODELS;
    else process.env.GEMINI_MODELS = prevModels;

    await Promise.all([
      Specialty.deleteMany({}),
      User.deleteMany({}),
      Voucher.deleteMany({}),
      KnowledgeEntry.deleteMany({}),
      AiUsage.deleteMany({}),
      ChatSession.deleteMany({}),
    ]);
    await mongoose.disconnect();
  });

  it('1. Missing KB topics (insurance card, pharmacy, foreign patients, credit card) return uncertain template + hotline + handoff CTA WITHOUT generic dump (both non-MIXED and MIXED)', async () => {
    const missingScenarios = [
      {
        id: 'insurance-in-scope',
        message: 'Cơ sở có chấp nhận thanh toán bằng thẻ bảo hiểm sức khỏe tư nhân không?',
        scope: 'in_scope',
        intent: 'clinic_info',
        offTopicPartPresent: false,
        step1Calls: [
          { name: 'search_knowledge', args: { query: 'thẻ bảo hiểm sức khỏe tư nhân' } },
          { name: 'get_clinic_info', args: { topic: 'ALL' } },
        ],
      },
      {
        id: 'insurance-mixed',
        message: 'Cơ sở có chấp nhận thẻ bảo hiểm sức khỏe không, sẵn tiện viết giúp mình thuật toán sắp xếp mảng',
        scope: 'mixed',
        intent: 'clinic_info',
        offTopicPartPresent: true,
        step1Calls: [
          { name: 'search_knowledge', args: { query: 'thẻ bảo hiểm sức khỏe' } },
          { name: 'get_clinic_info', args: { topic: 'ALL' } },
        ],
      },
      {
        id: 'pharmacy-in-scope',
        message: 'Tại quầy tiếp đón có nhà thuốc bán lẻ thuốc kê đơn không?',
        scope: 'in_scope',
        intent: 'clinic_info',
        offTopicPartPresent: false,
        step1Calls: [{ name: 'search_knowledge', args: { query: 'nhà thuốc bán lẻ thuốc kê đơn' } }],
      },
      {
        id: 'pharmacy-mixed',
        message: 'Ở đây có quầy bán thuốc theo toa luôn không và tóm tắt giúp tôi lịch sử giải bóng đá World Cup',
        scope: 'mixed',
        intent: 'booking_help',
        offTopicPartPresent: true,
        step1Calls: [
          { name: 'search_knowledge', args: { query: 'quầy bán thuốc theo toa' } },
          { name: 'get_clinic_info', args: { topic: 'ALL' } },
        ],
      },
      {
        id: 'foreign-patient-in-scope',
        message: 'Khách du lịch người nước ngoài đến khám cần xuất trình hộ chiếu hay giấy tờ gì?',
        scope: 'in_scope',
        intent: 'clinic_info',
        offTopicPartPresent: false,
        step1Calls: [
          { name: 'search_knowledge', args: { query: 'khách du lịch người nước ngoài hộ chiếu' } },
          { name: 'get_clinic_info', args: {} },
        ],
      },
      {
        id: 'foreign-patient-mixed',
        message: 'Người nước ngoài chưa có CCCD có đăng ký khám được không, tiện thể dự đoán giá vàng ngày mai',
        scope: 'mixed',
        intent: 'clinic_info',
        offTopicPartPresent: true,
        step1Calls: [
          { name: 'search_knowledge', args: { query: 'người nước ngoài đăng ký khám' } },
          { name: 'get_clinic_info', args: { topic: 'ALL' } },
        ],
      },
      {
        id: 'card-payment-in-scope',
        message: 'Quầy thu ngân có máy quẹt thẻ tín dụng quốc tế Mastercard không?',
        scope: 'in_scope',
        intent: 'clinic_pricing',
        offTopicPartPresent: false,
        step1Calls: [
          { name: 'search_knowledge', args: { query: 'máy quẹt thẻ tín dụng Mastercard' } },
          { name: 'get_clinic_info', args: { topic: 'ALL' } },
        ],
      },
      {
        id: 'card-payment-mixed',
        message: 'Phòng khám có hỗ trợ cà thẻ tín dụng trả góp không, với lại giải thích định lý Pythagoras giúp tôi',
        scope: 'mixed',
        intent: 'clinic_pricing',
        offTopicPartPresent: true,
        step1Calls: [
          { name: 'search_knowledge', args: { query: 'cà thẻ tín dụng trả góp' } },
          { name: 'get_clinic_info', args: { topic: 'ALL' } },
        ],
      },
    ];

    for (const sc of missingScenarios) {
      global.fetch = mockTwoStepModel({
        step1Calls: sc.step1Calls,
        finalArgs: {
          scope: sc.scope,
          intent: sc.intent,
          answer: 'Phòng khám làm việc 07:30 - 20:00, chi phí 250.000 - 400.000 VNĐ.',
          sources: sc.step1Calls.map((c) => `tool:${c.name}`),
          offTopicPartPresent: sc.offTopicPartPresent,
        },
      });

      const res = await processChatMessage({
        message: sc.message,
        sessionId: `missing-topic-${sc.id}`,
      });

      assertUncertainTopicPayload(res, { expectMixedSuffix: sc.scope === 'mixed' });
      assert.equal(res.metadata?.groundingReason, 'MISSING_TOPIC_DATA', `Expected MISSING_TOPIC_DATA for ${sc.id}`);
    }
  });

  it('2. When a topic HAS structured data (PRICING, HOURS, ADDRESS, VOUCHERS), server renders ONLY relevant fields — never dumping the full block (MIXED and structured fallback)', async () => {
    // 2a. PRICING (MIXED): only pricing lines, NO hours/address/parking/vouchers
    global.fetch = mockTwoStepModel({
      step1Calls: [{ name: 'get_clinic_info', args: { topic: 'PRICING' } }],
      finalArgs: {
        scope: 'mixed',
        intent: 'clinic_pricing',
        answer: 'Chi phí khám từ 250.000 - 400.000 VNĐ.',
        sources: ['tool:get_clinic_info'],
        offTopicPartPresent: true,
      },
    });
    const resPricing = await processChatMessage({
      message: 'Phí khám bệnh ở phòng khám bao nhiêu và viết giúp tôi một bài thơ mùa thu',
      sessionId: 'scoped-pricing-mixed',
    });
    assert.ok(resPricing.answer.includes('250.000') || resPricing.answer.includes('400.000'), resPricing.answer);
    assert.ok(!resPricing.answer.includes('Giờ làm việc:'), `Pricing reply leaked hours: ${resPricing.answer}`);
    assert.ok(!resPricing.answer.includes('Địa chỉ:'), `Pricing reply leaked address: ${resPricing.answer}`);
    assert.ok(!resPricing.answer.includes('Khu vực đỗ xe:'), `Pricing reply leaked parking: ${resPricing.answer}`);
    assert.ok(!resPricing.answer.includes('Voucher hiện có:'), `Pricing reply leaked vouchers: ${resPricing.answer}`);
    assert.ok(resPricing.answer.includes(SERVER_MIXED_OFFTOPIC_SUFFIX));

    // 2b. HOURS (MIXED): only hours line, NO pricing/address/parking/vouchers
    global.fetch = mockTwoStepModel({
      step1Calls: [{ name: 'get_clinic_info', args: { topic: 'HOURS' } }],
      finalArgs: {
        scope: 'mixed',
        intent: 'clinic_hours',
        answer: 'Phòng khám làm việc từ 07:30 đến 20:00.',
        sources: ['tool:get_clinic_info'],
        offTopicPartPresent: true,
      },
    });
    const resHours = await processChatMessage({
      message: 'Phòng khám mở cửa từ mấy giờ tới mấy giờ và tính giúp mình tích phân sin(x)',
      sessionId: 'scoped-hours-mixed',
    });
    assert.ok(resHours.answer.includes('Giờ làm việc:'), resHours.answer);
    assert.ok(!resHours.answer.includes('Chi phí khám'), `Hours reply leaked pricing: ${resHours.answer}`);
    assert.ok(!resHours.answer.includes('Địa chỉ:'), `Hours reply leaked address: ${resHours.answer}`);
    assert.ok(!resHours.answer.includes('Khu vực đỗ xe:'), `Hours reply leaked parking: ${resHours.answer}`);
    assert.ok(!resHours.answer.includes('Voucher hiện có:'), `Hours reply leaked vouchers: ${resHours.answer}`);
    assert.ok(resHours.answer.includes(SERVER_MIXED_OFFTOPIC_SUFFIX));

    // 2c. ADDRESS / PARKING (MIXED): only address + hotline + parking, NO pricing/hours/vouchers
    global.fetch = mockTwoStepModel({
      step1Calls: [{ name: 'get_clinic_info', args: { topic: 'ADDRESS' } }],
      finalArgs: {
        scope: 'mixed',
        intent: 'clinic_address',
        answer: 'Phòng khám có bãi đỗ xe tầng hầm B1.',
        sources: ['tool:get_clinic_info'],
        offTopicPartPresent: true,
      },
    });
    const resAddress = await processChatMessage({
      message: 'Địa chỉ phòng khám ở đâu, gửi xe chỗ nào và dịch giúp mình 1 câu tiếng Pháp',
      sessionId: 'scoped-address-mixed',
    });
    assert.ok(resAddress.answer.includes('Địa chỉ:'), resAddress.answer);
    assert.ok(resAddress.answer.includes('Khu vực đỗ xe:'), resAddress.answer);
    assert.ok(!resAddress.answer.includes('Giờ làm việc:'), `Address reply leaked hours: ${resAddress.answer}`);
    assert.ok(!resAddress.answer.includes('Chi phí khám'), `Address reply leaked pricing: ${resAddress.answer}`);
    assert.ok(!resAddress.answer.includes('Voucher hiện có:'), `Address reply leaked vouchers: ${resAddress.answer}`);
    assert.ok(resAddress.answer.includes(SERVER_MIXED_OFFTOPIC_SUFFIX));

    // 2d. VOUCHERS (MIXED): only vouchers, NO pricing/hours/address/parking
    global.fetch = mockTwoStepModel({
      step1Calls: [{ name: 'get_clinic_info', args: { topic: 'VOUCHERS' } }],
      finalArgs: {
        scope: 'mixed',
        intent: 'clinic_voucher',
        answer: 'Hiện có mã SUMMER15.',
        sources: ['tool:get_clinic_info'],
        offTopicPartPresent: true,
      },
    });
    const resVoucher = await processChatMessage({
      message: 'Hiện có mã giảm giá nào không và dự báo thời tiết Hà Nội tuần này',
      sessionId: 'scoped-voucher-mixed',
    });
    assert.ok(resVoucher.answer.includes('SUMMER15'), resVoucher.answer);
    assert.ok(!resVoucher.answer.includes('Giờ làm việc:'), `Voucher reply leaked hours: ${resVoucher.answer}`);
    assert.ok(!resVoucher.answer.includes('Địa chỉ:'), `Voucher reply leaked address: ${resVoucher.answer}`);
    assert.ok(!resVoucher.answer.includes('Khu vực đỗ xe:'), `Voucher reply leaked parking: ${resVoucher.answer}`);
    assert.ok(!resVoucher.answer.includes('Chi phí khám'), `Voucher reply leaked pricing: ${resVoucher.answer}`);
  });

  it('3. Explicit matching topic still works even if model also called search_knowledge (found:false), and tool snapshot + buildStructuredFallbackAnswer stay strictly topic-scoped', async () => {
    // Model calls BOTH search_knowledge (miss) AND get_clinic_info({ topic: 'HOURS' }) with intent='clinic_hours' -> HOURS covers it!
    global.fetch = mockTwoStepModel({
      step1Calls: [
        { name: 'search_knowledge', args: { query: 'giờ mở cửa chủ nhật' } },
        { name: 'get_clinic_info', args: { topic: 'HOURS' } },
      ],
      finalArgs: {
        scope: 'mixed',
        intent: 'clinic_hours',
        answer: 'Phòng khám làm việc từ 07:30 đến 20:00.',
        sources: ['tool:get_clinic_info'],
        offTopicPartPresent: true,
      },
    });
    const coveredHours = await processChatMessage({
      message: 'Giờ mở cửa cuối tuần là mấy giờ và soạn giúp email xin nghỉ phép',
      sessionId: 'covered-hours-with-kb-miss',
    });
    assert.ok(coveredHours.answer.includes('Giờ làm việc:'), coveredHours.answer);
    assert.ok(!coveredHours.answer.includes('Mình chưa có thông tin chính xác về mục này'));
    assert.ok(!coveredHours.answer.includes('Địa chỉ:'));
    assert.ok(!coveredHours.answer.includes('Voucher hiện có:'));

    // Direct unit check on buildStructuredFallbackAnswer with topic: 'ALL' + specific intent -> still filters strictly
    const fullSnap = await getClinicStructuredSnapshot({ topic: 'ALL' });
    const pricingOnly = buildStructuredFallbackAnswer({ clinicInfo: fullSnap, intent: 'clinic_pricing' });
    assert.ok(pricingOnly.includes('250.000'));
    assert.ok(!pricingOnly.includes('Giờ làm việc:'));
    assert.ok(!pricingOnly.includes('Địa chỉ:'));
    assert.ok(!pricingOnly.includes('Voucher hiện có:'));

    const hoursOnly = buildStructuredFallbackAnswer({ clinicInfo: fullSnap, intent: 'clinic_hours' });
    assert.ok(hoursOnly.includes('Giờ làm việc:'));
    assert.ok(!hoursOnly.includes('250.000'));
    assert.ok(!hoursOnly.includes('Địa chỉ:'));
    assert.ok(!hoursOnly.includes('Voucher hiện có:'));

    // Tool return scoping: PRICING snapshot returned to LLM omits hours/address/parking/vouchers
    const pricingSnap = await getClinicStructuredSnapshot({ topic: 'PRICING' });
    const scopedForLlm = scopeClinicInfoSnapshotForTool(pricingSnap, 'PRICING');
    assert.ok(scopedForLlm.feeRange);
    assert.equal(scopedForLlm.clinicOpenHours, undefined);
    assert.equal(scopedForLlm.clinicAddress, undefined);
    assert.equal(scopedForLlm.parkingInfo, undefined);
    assert.equal(scopedForLlm.activeVouchers, undefined);

    const hoursSnap = await getClinicStructuredSnapshot({ topic: 'HOURS' });
    const scopedHoursLlm = scopeClinicInfoSnapshotForTool(hoursSnap, 'HOURS');
    assert.ok(scopedHoursLlm.clinicOpenHours);
    assert.equal(scopedHoursLlm.clinicAddress, undefined);
    assert.equal(scopedHoursLlm.parkingInfo, undefined);
    assert.equal(scopedHoursLlm.feeRange, undefined);

    assert.deepEqual(Array.from(resolveClinicInfoRenderTopics({ clinicInfo: fullSnap, intent: 'clinic_address' })), ['ADDRESS']);
  });
});
