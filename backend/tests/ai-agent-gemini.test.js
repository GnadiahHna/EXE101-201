const { before, it } = require('node:test');
const assert = require('node:assert/strict');

process.env.NODE_ENV = 'test';
process.env.OPENAI_API_KEY = '';
process.env.GEMINI_API_KEY = 'test-only';
process.env.GEMINI_MODELS = 'gemini-3.5-flash-lite,gemini-3.5-flash';

let tools;
let getBoundClinicModel;
let question;

before(async () => {
  const { HumanMessage } = await import('@langchain/core/messages');
  ({ allClinicTools: tools } = await import('../src/services/ai/clinic.graph.mjs'));
  ({ getBoundClinicModel } = await import('../src/services/ai/prompts.mjs'));
  question = new HumanMessage('Cho tôi xem danh sách các bác sĩ đang khám tại phòng khám');
});

// Use the installed LangChain and Google SDKs. Only the HTTP transport is fake,
// so this test sees the final JSON, including any changes made by Zod converters.
function captureGeminiRequests(t, failures = []) {
  const requests = [];
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    const path = new URL(url).pathname;
    assert.match(path, /:generateContent$/);
    requests.push({ path, body: JSON.parse(options.body) });
    const status = failures.shift();
    if (status) {
      return Response.json({ error: { code: status, message: 'Invalid JSON payload' } }, { status });
    }
    return Response.json({
      candidates: [{
        index: 0,
        finishReason: 'STOP',
        content: { role: 'model', parts: [{ functionCall: { name: 'get_doctors', args: {} } }] },
      }],
    });
  });
  return requests;
}

it('serializes all clinic tools for Gemini without const, even for doctor lookups', async (t) => {
  const requests = captureGeminiRequests(t);
  const model = getBoundClinicModel({ tools });
  assert.equal(model.provider, 'gemini');
  const answer = await model.invoke([question]);
  assert.equal(answer.tool_calls[0].name, 'get_doctors');
  assert.equal(requests.length, 1);
  const declarations = requests[0].body.tools.flatMap((group) => group.functionDeclarations);
  assert.equal(declarations.length, 14);
  assert.deepEqual(declarations.map((d) => d.name), tools.map((tool) => tool.name));
  for (const declaration of declarations) {
    assert.doesNotMatch(JSON.stringify(declaration), /"const"\s*:/, declaration.name);
  }
  const booking = declarations.find((d) => d.name === 'create_appointment').parameters;
  assert.deepEqual(booking.properties.appointmentType.enum, ['OFFLINE']);
  assert.ok(!booking.required?.includes('appointmentType'));
});

it('does not resend malformed schemas to other Gemini models on HTTP 400', async (t) => {
  const requests = captureGeminiRequests(t, [400]);
  await assert.rejects(getBoundClinicModel({ tools }).invoke([question]), /Invalid JSON payload/);
  assert.equal(requests.length, 1);
});

it('switches models on transient errors and records which one answered', async (t) => {
  const requests = captureGeminiRequests(t, [503, 503]);
  const executionMeta = {};
  const result = await getBoundClinicModel({ tools }).invoke([question], { configurable: { executionMeta } });
  assert.equal(result.tool_calls[0].name, 'get_doctors');
  assert.equal(requests.length, 3);
  assert.equal(new Set(requests.map((r) => r.path)).size, 3);
  assert.ok(requests.at(-1).path.endsWith('/' + executionMeta.model + ':generateContent'));
});

it('keeps whole tool exchanges, shortens old history and retains all tools for ambiguity', async () => {
  const { recentMessages, toolsForTurn } = await import('../src/services/ai/modelInput.mjs');
  const { HumanMessage, AIMessage, ToolMessage } = await import('@langchain/core/messages');
  const pair = [
    question,
    new AIMessage({ content: '', tool_calls: [{ name: 'get_doctors', args: {}, id: 'doc' }] }),
    new ToolMessage({ content: '[]', tool_call_id: 'doc', name: 'get_doctors' }),
    new AIMessage('Bạn chọn ai?'),
  ];
  const next = new HumanMessage('Tôi chọn bác sĩ đầu tiên');
  const context = recentMessages([...pair, ...pair, ...pair, next], 2);
  assert.deepEqual(context, [...pair, next]);
  assert.equal(toolsForTurn(tools, context).length, 14);
  assert.equal(toolsForTurn(tools, [question], true).length, 14);
  const directory = toolsForTurn(tools, [new HumanMessage('Bác sĩ chuyên khoa nào?')]);
  assert.deepEqual(directory.map((t) => t.name).sort(), ['get_available_slots', 'get_doctors', 'get_specialties']);
  const card = new HumanMessage('Tôi muốn đổi giờ lịch hẹn (appointmentId=1)');
  assert.ok(toolsForTurn(tools, [...pair, card]).some((t) => t.name === 'reschedule_appointment'));
  assert.deepEqual(toolsForTurn(tools, [new HumanMessage('Có chỗ đậu xe không?')]).map((t) => t.name),
    ['get_clinic_info']);
});

it('streams Gemini text in order through the real SDK and switches immediately on 429', async (t) => {
  const events = [];
  const paths = [];
  t.mock.method(globalThis, 'fetch', async (url) => {
    paths.push(new URL(url).pathname);
    if (paths.length === 1) return Response.json({ error: { code: 429, message: 'quota' } }, { status: 429 });
    const data = ['Xin ', 'chào!'].map((text) => 'data: ' + JSON.stringify({
      candidates: [{ index: 0, content: { role: 'model', parts: [{ text }] } }],
    }) + '\n\n').join('');
    return new Response(data, { headers: { 'Content-Type': 'text/event-stream' } });
  });
  const answer = await getBoundClinicModel({ tools }).invoke([question], {
    configurable: { onProgress: (event, data) => events.push([event, data]) },
  });
  assert.equal(paths.length, 2);
  assert.notEqual(paths[0], paths[1]);
  assert.match(paths[1], /:streamGenerateContent$/);
  assert.deepEqual(events, [['delta', 'Xin '], ['delta', 'chào!']]);
  assert.equal(answer.content, 'Xin chào!');
});
