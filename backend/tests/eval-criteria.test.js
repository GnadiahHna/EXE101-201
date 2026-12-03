const { describe, it } = require('node:test');
const assert = require('node:assert/strict');

process.env.NODE_ENV = 'test';

const {
  checkContentCompliance,
  stripRefusalSentencesForForbiddenCheck,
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
});
