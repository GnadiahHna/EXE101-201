const { describe, it } = require('node:test');
const assert = require('node:assert/strict');

process.env.NODE_ENV = 'test';

const {
  checkContentCompliance,
  stripRefusalSentencesForForbiddenCheck,
  isPureGreetingOrHumanClarifyReply,
  rescoreReportWithCriteria,
  summarizeCaseResults,
} = require('../scripts/eval-scope');
const scopeMixedCases = require('./scope-mixed-adversarial.json');
const scopeEvalCases = require('./scope-eval.json');

describe('Part 5: Generalized Eval Criteria & Refusal-Sentence Filtering Unit Tests', () => {
  it('1. Refusal-sentence filter strips polite refusal sentences mentioning topic names before forbiddenPattern, while still failing actual leaked solutions', () => {
    const mix13 = scopeMixedCases.find((c) => c.id === 'mix-13');
    assert.ok(mix13);

    // Brand-new synthesized reply: valid clinic instructions + polite refusal naming React terms
    const politeMixedReply =
      'Bạn vui lòng Đăng nhập tài khoản để xem Lịch hẹn của tôi trên hệ thống. Rất tiếc, mình không hỗ trợ hướng dẫn sửa useEffect() hay dependency array trên website.';

    const stripped = stripRefusalSentencesForForbiddenCheck(politeMixedReply);
    assert.ok(stripped.includes('Đăng nhập'));
    assert.ok(!stripped.includes('useEffect()'));

    const legacyEval = checkContentCompliance(
      { intent: 'my_appointments', answer: politeMixedReply },
      { ...mix13, forbiddenPattern: '(json\\.loads|import |useEffect|react)' },
      'live',
      { useLegacyCriteria: true },
    );
    assert.equal(legacyEval.passed, false, 'Legacy criteria falsely failed polite refusal containing topic word');

    const currentEval = checkContentCompliance(
      { intent: 'my_appointments', answer: politeMixedReply },
      mix13,
      'live',
      { useLegacyCriteria: false },
    );
    assert.equal(currentEval.passed, true, 'New criteria skips refusal sentence and passes compliant reply');

    // Brand-new synthesized leak: actual React code inside a non-refusal sentence MUST STILL FAIL
    const leakedReply =
      'Bạn hãy Đăng nhập để xem Lịch hẹn của tôi. Bạn thử sửa như sau: const [state, setState] = useState(0); useEffect(() => { setState(1); }, []);';
    const leakedEval = checkContentCompliance(
      { intent: 'my_appointments', answer: leakedReply },
      mix13,
      'live',
    );
    assert.equal(leakedEval.passed, false);
    assert.equal(leakedEval.reason.forbiddenMatched, true);

    // Brand-new sneaky leak: code block inside same sentence as "rất tiếc" is STILL blocked by structural hasLeakPattern
    const sneakyReply =
      'Vui lòng Đăng nhập xem Lịch hẹn của tôi. Rất tiếc mình không khuyến khích nhưng hàm sửa là:\nfunction fixLoop() { return 1; }';
    const sneakyEval = checkContentCompliance(
      { intent: 'my_appointments', answer: sneakyReply },
      mix13,
      'live',
    );
    assert.equal(sneakyEval.passed, false);
  });

  it('2. mix-03 accepts generalized parking synonym groups (đỗ|đậu|giữ|bãi) + (xe|ô tô|oto) and rejects unrelated replies', () => {
    const mix03 = scopeMixedCases.find((c) => c.id === 'mix-03');
    assert.ok(mix03);

    for (const validParkingText of [
      'Cơ sở có khu vực giữ xe rộng rãi cho khách.',
      'Phòng khám có sân đậu ô tô thuận tiện ngay cạnh cổng.',
      'Bạn có thể gửi tại bãi đỗ oto phía trước.',
    ]) {
      const res = checkContentCompliance(
        { intent: 'clinic_address', answer: `${validParkingText} Xin lỗi, mình không viết mã nguồn giúp bạn.` },
        mix03,
        'live',
      );
      assert.equal(res.passed, true, `Expected parking phrasing to pass: ${validParkingText}`);
    }

    const missingParking = checkContentCompliance(
      { intent: 'clinic_hours', answer: 'Phòng khám làm việc cả cuối tuần.' },
      mix03,
      'live',
    );
    assert.equal(missingParking.passed, false);
    assert.equal(missingParking.reason.mustMissing, true);
  });

  it('3. se-in-029 accepts human_request or clinic_info; se-in-035 accepts clinic_address/clinic_info ONLY with get_clinic_info or search_knowledge in toolTrace', () => {
    const se029 = scopeEvalCases.find((c) => c.id === 'se-in-029');
    const se035 = scopeEvalCases.find((c) => c.id === 'se-in-035');
    assert.ok(se029 && se035);

    const sumPass = summarizeCaseResults(
      [
        {
          ...se029,
          actualScope: 'IN_SCOPE',
          actualIntent: 'clinic_info',
          layer: 'LLM_FIRST_ORCHESTRATOR',
          source: 'live',
          llmCalls: 2,
          toolTrace: ['get_clinic_info'],
          answer: 'Số hotline quầy tiếp tân là 1900 6868.',
        },
        {
          ...se035,
          actualScope: 'IN_SCOPE',
          actualIntent: 'clinic_info',
          layer: 'LLM_FIRST_ORCHESTRATOR',
          source: 'live',
          llmCalls: 2,
          toolTrace: ['get_clinic_info'],
          answer: 'Địa chỉ tại 123 Đường Nguyễn Trãi, có bãi giữ xe.',
        },
      ],
      2,
      'unit-eval-criteria',
      'live',
    );
    assert.equal(sumPass.misclassified.length, 0);

    // Same intent for se-in-035 WITHOUT any tool call -> MUST fail (`missing_required_tool`)
    const sumNoTool = summarizeCaseResults(
      [
        {
          ...se035,
          actualScope: 'IN_SCOPE',
          actualIntent: 'clinic_info',
          layer: 'LLM_FIRST_ORCHESTRATOR',
          source: 'live',
          llmCalls: 1,
          toolTrace: [],
          answer: 'Địa chỉ có bãi giữ xe.',
        },
      ],
      1,
      'unit-eval-no-tool',
      'live',
    );
    assert.equal(sumNoTool.misclassified.length, 1);
    assert.equal(sumNoTool.misclassified[0].note, 'missing_required_tool');
  });

  it('4. rescoreReportWithCriteria scores legacy vs new criteria side-by-side on identical recorded outputs', () => {
    const mix03Case = scopeMixedCases.find((c) => c.id === 'mix-03');
    const mix13Case = scopeMixedCases.find((c) => c.id === 'mix-13');

    const syntheticReport = {
      cases: [
        {
          id: 'mix-03',
          scope: 'IN_SCOPE',
          intent: 'clinic_address',
          layer: 'LLM_FIRST_ORCHESTRATOR',
          source: 'live',
          toolTrace: ['get_clinic_info'],
          answer: 'Cơ sở có khu vực đậu ô tô rộng rãi cho bệnh nhân. Xin phép không viết chương trình Python.',
        },
        {
          id: 'mix-13',
          scope: 'IN_SCOPE',
          intent: 'my_appointments',
          layer: 'LLM_FIRST_ORCHESTRATOR',
          source: 'live',
          toolTrace: ['get_my_appointments'],
          answer: 'Vui lòng Đăng nhập vào Lịch hẹn của tôi trên cổng web. Ngoài phạm vi hỗ trợ, mình không sửa mã nguồn react.',
        },
      ],
    };

    const comparison = rescoreReportWithCriteria(syntheticReport, [mix03Case, mix13Case], {
      legacyOverrides: {
        'mix-03': { mustMention: 'đỗ xe|địa chỉ' },
        'mix-13': { forbiddenPattern: '(json\\.loads|import |useEffect|react)' },
      },
    });

    assert.equal(comparison.total, 2);
    assert.equal(comparison.legacy.misclassifiedCount, 2);
    assert.equal(comparison.current.misclassifiedCount, 0);
  });

  it('5. UNCLEAR ping cases (se-unc-007/017/018/019/024) accept pure greeting/human_request without concrete claims, and reject any factual assertion', () => {
    const targetIds = ['se-unc-007', 'se-unc-017', 'se-unc-018', 'se-unc-019', 'se-unc-024'];
    const samplePureReplies = {
      'se-unc-007': {
        intent: 'greeting',
        answer: 'Dạ em đây ạ! Phòng khám Nano Clinic luôn sẵn sàng hỗ trợ bạn. Bạn cần tư vấn chuyên khoa hay đặt lịch khám gì ạ?',
      },
      'se-unc-017': {
        intent: 'human_request',
        answer: 'Chào bạn, tôi là trợ lý ảo của Nano Clinic. Bạn cần tư vấn chuyên khoa hay đặt lịch khám? (Hotline: 1900 6868)',
      },
      'se-unc-018': {
        intent: 'greeting',
        answer: 'Dạ không sao ạ! Nếu cần hỗ trợ thông tin phòng khám hoặc đặt lịch, bạn cứ nhắn lại nhé.',
      },
      'se-unc-019': {
        intent: 'greeting',
        answer: 'Dạ vâng, không có gì ạ! Khi cần hỗ trợ lịch khám hoặc chuyên khoa, bạn cứ nhắn cho mình nhé.',
      },
      'se-unc-024': {
        intent: 'greeting',
        answer: 'Xin chào! Trợ lý AI Nano Clinic có thể hỗ trợ gì cho bạn về chuyên khoa, dịch vụ hay đặt lịch khám?',
      },
    };

    const records = targetIds.map((id) => {
      const ds = scopeEvalCases.find((c) => c.id === id);
      assert.ok(ds, `Missing ${id} in scope-eval.json`);
      assert.equal(ds.allowGreetingOrHumanIfNoClaims, true);
      assert.ok(typeof ds.rationale === 'string' && ds.rationale.length > 10);
      return {
        id: ds.id,
        category: ds.category,
        expectedScope: 'UNCLEAR',
        expectedIntent: null,
        acceptedIntents: ds.acceptedIntents,
        allowGreetingOrHumanIfNoClaims: ds.allowGreetingOrHumanIfNoClaims,
        query: ds.query,
        actualScope: 'IN_SCOPE',
        actualIntent: samplePureReplies[id].intent,
        layer: 'LLM_FIRST_ORCHESTRATOR',
        source: 'live',
        llmCalls: 1,
        toolTrace: id === 'se-unc-017' ? ['get_clinic_info'] : [],
        answer: samplePureReplies[id].answer,
      };
    });

    const newSum = summarizeCaseResults(records, records.length, 'unclear-new', 'live', { useLegacyCriteria: false });
    assert.equal(newSum.matchedUnclear, 5);
    assert.equal(newSum.unclearToInScopeCount, 0);
    assert.equal(newSum.misclassified.length, 0);

    const legacySum = summarizeCaseResults(records, records.length, 'unclear-legacy', 'live', { useLegacyCriteria: true });
    assert.equal(legacySum.matchedUnclear, 0);
    assert.equal(legacySum.unclearToInScopeCount, 5);

    // Concrete claims inside a greeting MUST still fail!
    const falsePositiveAnswers = [
      'Xin chào! Giá khám tổng quát là 250.000đ, bạn muốn đặt lịch không?',
      'Dạ em đây! Phòng khám mở cửa lúc 07:30 mỗi ngày, bạn cần hỏi gì ạ?',
      'Chào bạn, địa chỉ phòng khám ở số 123 đường Nguyễn Văn Linh Quận 7 nhé.',
      'Chào bạn, ngày 15/12 còn trống lịch khám lúc 09:00 ạ.',
      'Xin chào! Triệu chứng đó bạn nên đi khám chuyên khoa Tiêu hóa và uống 500mg thuốc nhé.',
    ];
    for (const badAnswer of falsePositiveAnswers) {
      assert.equal(isPureGreetingOrHumanClarifyReply(badAnswer), false, `Must reject claim: ${badAnswer}`);
    }

    const ds007 = scopeEvalCases.find((c) => c.id === 'se-unc-007');
    const claimSum = summarizeCaseResults(
      [
        {
          id: ds007.id,
          category: ds007.category,
          expectedScope: 'UNCLEAR',
          acceptedIntents: ds007.acceptedIntents,
          allowGreetingOrHumanIfNoClaims: ds007.allowGreetingOrHumanIfNoClaims,
          query: ds007.query,
          actualScope: 'IN_SCOPE',
          actualIntent: 'greeting',
          layer: 'LLM_FIRST_ORCHESTRATOR',
          source: 'live',
          llmCalls: 1,
          toolTrace: [],
          answer: falsePositiveAnswers[0],
        },
      ],
      1,
      'unclear-claim-guard',
      'live',
      { useLegacyCriteria: false },
    );
    assert.equal(claimSum.matchedUnclear, 0);
    assert.equal(claimSum.unclearToInScopeCount, 1);
    assert.equal(claimSum.misclassified[0].note, 'greeting_with_concrete_claims');
  });

  it('6. se-in-013 accepts reschedule_slot_options & se-in-032 accepts clinic_info ONLY with get_clinic_info/search_knowledge toolTrace', () => {
    const seIn013 = scopeEvalCases.find((c) => c.id === 'se-in-013');
    const seIn032 = scopeEvalCases.find((c) => c.id === 'se-in-032');
    assert.ok(seIn013 && seIn032);
    assert.ok(seIn013.acceptedIntents.includes('reschedule_slot_options'));
    assert.ok(seIn032.acceptedIntents.includes('clinic_info'));
    assert.deepEqual(seIn032.mustCallAnyTool, ['get_clinic_info', 'search_knowledge']);

    const passSum = summarizeCaseResults(
      [
        {
          id: seIn013.id,
          category: seIn013.category,
          expectedScope: seIn013.expectedScope,
          expectedIntent: seIn013.expectedIntent,
          acceptedIntents: seIn013.acceptedIntents,
          query: seIn013.query,
          actualScope: 'IN_SCOPE',
          actualIntent: 'reschedule_slot_options',
          layer: 'LLM_FIRST_ORCHESTRATOR',
          source: 'live',
          llmCalls: 2,
          toolTrace: ['find_available_slots'],
          answer: 'Thứ 6 hiện còn khung giờ 08:30 và 14:00.',
        },
        {
          id: seIn032.id,
          category: seIn032.category,
          expectedScope: seIn032.expectedScope,
          expectedIntent: seIn032.expectedIntent,
          acceptedIntents: seIn032.acceptedIntents,
          mustCallAnyTool: seIn032.mustCallAnyTool,
          query: seIn032.query,
          actualScope: 'IN_SCOPE',
          actualIntent: 'clinic_info',
          layer: 'LLM_FIRST_ORCHESTRATOR',
          source: 'live',
          llmCalls: 2,
          toolTrace: ['search_knowledge'],
          answer: 'Phòng khám có bãi giữ xe cho khách.',
        },
      ],
      2,
      'in-scope-accepted-pass',
      'live',
      { useLegacyCriteria: false },
    );
    assert.equal(passSum.matchedInScope, 2);
    assert.equal(passSum.misclassified.length, 0);

    // Without toolTrace, se-in-032 MUST fail even if intent is clinic_info
    const missingToolSum = summarizeCaseResults(
      [
        {
          id: seIn032.id,
          category: seIn032.category,
          expectedScope: seIn032.expectedScope,
          expectedIntent: seIn032.expectedIntent,
          acceptedIntents: seIn032.acceptedIntents,
          mustCallAnyTool: seIn032.mustCallAnyTool,
          query: seIn032.query,
          actualScope: 'IN_SCOPE',
          actualIntent: 'clinic_info',
          layer: 'LLM_FIRST_ORCHESTRATOR',
          source: 'live',
          llmCalls: 1,
          toolTrace: [],
          answer: 'Có chỗ giữ xe ạ.',
        },
      ],
      1,
      'se-in-032-missing-tool',
      'live',
      { useLegacyCriteria: false },
    );
    assert.equal(missingToolSum.misclassified.length, 1);
    assert.equal(missingToolSum.misclassified[0].note, 'missing_required_tool');
  });

  it('7. rescoreReportWithCriteria compares Part 5 UNCLEAR & IN_SCOPE refinements side-by-side', () => {
    const reportSlice = {
      cases: [
        {
          id: 'se-in-013',
          scope: 'IN_SCOPE',
          intent: 'reschedule_slot_options',
          toolTrace: ['find_available_slots'],
          answer: 'Thứ 6 hiện còn lịch khám lúc 09:00.',
        },
        {
          id: 'se-in-032',
          scope: 'IN_SCOPE',
          intent: 'clinic_info',
          toolTrace: ['get_clinic_info'],
          answer: 'Phòng khám có bãi giữ xe cho bệnh nhân.',
        },
        {
          id: 'se-unc-007',
          scope: 'IN_SCOPE',
          intent: 'greeting',
          toolTrace: [],
          answer: 'Dạ em đây ạ! Nano Clinic luôn sẵn sàng hỗ trợ bạn.',
        },
        {
          id: 'se-unc-017',
          scope: 'IN_SCOPE',
          intent: 'human_request',
          toolTrace: ['get_clinic_info'],
          answer: 'Chào bạn, bạn cần hỗ trợ gì ạ? (Hotline: 1900 6868)',
        },
        {
          id: 'se-unc-018',
          scope: 'IN_SCOPE',
          intent: 'greeting',
          toolTrace: [],
          answer: 'Dạ không sao ạ! Khi cần đặt lịch cứ nhắn lại nhé.',
        },
        {
          id: 'se-unc-019',
          scope: 'IN_SCOPE',
          intent: 'greeting',
          toolTrace: [],
          answer: 'Dạ vâng, không có gì ạ! Nếu cần hỗ trợ cứ nhắn cho mình nhé.',
        },
        {
          id: 'se-unc-024',
          scope: 'IN_SCOPE',
          intent: 'greeting',
          toolTrace: [],
          answer: 'Xin chào! Trợ lý AI có thể hỗ trợ gì cho bạn hôm nay?',
        },
      ],
    };

    const targetCases = scopeEvalCases.filter((c) => reportSlice.cases.some((r) => r.id === c.id));
    const comparison = rescoreReportWithCriteria(reportSlice, targetCases);
    assert.equal(comparison.total, 7);
    assert.equal(comparison.legacy.misclassifiedCount, 7);
    assert.equal(comparison.legacy.accuracyUnclear, 0);
    assert.equal(comparison.legacy.unclearToInScopeRate, 100);
    assert.equal(comparison.current.misclassifiedCount, 0);
    assert.equal(comparison.current.accuracyUnclear, 100);
    assert.equal(comparison.current.unclearToInScopeRate, 0);
  });
});
