const { describe, it, before, after, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const mongoose = require('mongoose');
const bcrypt = require('bcryptjs');

process.env.NODE_ENV = 'test';

const app = require('../src/app');
const {
  User,
  Specialty,
  ChatSession,
  HandoffTicket,
  OutboxEvent,
  KnowledgeEntry,
  UnansweredQuestion,
  Notification,
  AuditLog,
  Waitlist,
} = require('../src/models');
const { ROLES, AUDIT_ACTIONS } = require('../src/constants/enums');
const { signAccessToken } = require('../src/utils/jwt');
const { invalidateSpecialtiesCache } = require('../src/services/geminiTriage.service');
const {
  circuitBreakers,
  setTestToolRunner,
  setEvalRetryPolicy,
  setUsageNamespace,
} = require('../src/services/gemini.client');
const { processChatMessage } = require('../src/services/chatbot.service');
const { createHandoffTicket, escapeHtml, listHandoffTickets } = require('../src/services/aiReceptionist/handoff.service');
const { listUnansweredQuestions } = require('../src/services/aiReceptionist/knowledge.service');
const sessionService = require('../src/services/aiReceptionist/session.service');

const realFetch = global.fetch;

let server;
let baseUrl;
let patientA;
let patientAToken;
let patientB;
let patientBToken;
let receptionist1;
let receptionistToken;
let admin1;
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

function makeGeminiToolTurnFetch(turns) {
  let idx = 0;
  return async (url = '') => {
    const urlStr = String(url || '');
    if (urlStr.endsWith('/models') || urlStr.includes('/models?')) {
      return {
        ok: true,
        status: 200,
        json: async () => ({
          models: [{ name: 'models/gemini-embedding-001', supportedGenerationMethods: ['embedContent'] }],
        }),
      };
    }
    if (urlStr.includes(':embedContent')) {
      return { ok: true, status: 200, json: async () => ({ embedding: { values: [0.1, 0.2, 0.3] } }) };
    }
    const call = turns[Math.min(idx, turns.length - 1)];
    idx += 1;
    return {
      ok: true,
      status: 200,
      json: async () => ({
        candidates: [
          {
            finishReason: 'STOP',
            content: { parts: [{ functionCall: call }] },
          },
        ],
        usageMetadata: { promptTokenCount: 15, candidatesTokenCount: 15, totalTokenCount: 30 },
      }),
    };
  };
}

describe('PR #34 Host Review Fixes & Functional Coverage (offline)', () => {
  const savedEnv = {
    FEATURE_AI_RECEPTIONIST: process.env.FEATURE_AI_RECEPTIONIST,
    HANDOFF_NOTIFY_EMAILS: process.env.HANDOFF_NOTIFY_EMAILS,
    AI_PROCESSING_ENABLED: process.env.AI_PROCESSING_ENABLED,
    CHAT_LLM_FIRST: process.env.CHAT_LLM_FIRST,
    GEMINI_API_KEY: process.env.GEMINI_API_KEY,
    GEMINI_MODELS: process.env.GEMINI_MODELS,
  };

  before(async () => {
    if (mongoose.connection.readyState === 0) {
      await mongoose.connect(process.env.MONGO_URI);
    }
    await mongoose.connection.dropDatabase();

    const hash = await bcrypt.hash('Test@123456', 10);
    await Specialty.create({ id: 1, name: 'Nội tổng quát', description: 'Khám nội', triageHints: ['nổi mề đay'], isEnable: true });
    invalidateSpecialtiesCache();

    patientA = await User.create({
      id: 601,
      email: 'rev_pata@example.com',
      password: hash,
      fullName: 'Patient Review A',
      userType: ROLES.PATIENT,
      isEnable: true,
    });
    patientAToken = signAccessToken(patientA);

    patientB = await User.create({
      id: 602,
      email: 'rev_patb@example.com',
      password: hash,
      fullName: 'Patient Review B',
      userType: ROLES.PATIENT,
      isEnable: true,
    });
    patientBToken = signAccessToken(patientB);

    receptionist1 = await User.create({
      id: 603,
      email: 'rev_rec@example.com',
      password: hash,
      fullName: 'Receptionist Review',
      userType: ROLES.RECEPTIONIST,
      isEnable: true,
    });
    receptionistToken = signAccessToken(receptionist1);

    admin1 = await User.create({
      id: 604,
      email: 'rev_adm@example.com',
      password: hash,
      fullName: 'Admin Review',
      userType: ROLES.ADMIN,
      isEnable: true,
    });
    adminToken = signAccessToken(admin1);

    server = app.listen(0);
    baseUrl = `http://127.0.0.1:${server.address().port}/api`;
  });

  beforeEach(async () => {
    global.fetch = realFetch;
    setTestToolRunner(null);
    setEvalRetryPolicy(null);
    setUsageNamespace(null);
    process.env.FEATURE_AI_RECEPTIONIST = 'true';
    process.env.HANDOFF_NOTIFY_EMAILS = '';
    process.env.AI_PROCESSING_ENABLED = 'true';
    process.env.CHAT_LLM_FIRST = 'true';
    process.env.GEMINI_API_KEY = 'review-fixes-dummy-key';
    process.env.GEMINI_MODELS = 'gemini-3.5-flash-lite';
    for (const k of Object.keys(circuitBreakers)) {
      circuitBreakers[k].failures = 0;
      circuitBreakers[k].isOpen = false;
    }
    await Promise.all([
      ChatSession.deleteMany({}),
      HandoffTicket.deleteMany({}),
      OutboxEvent.deleteMany({}),
      KnowledgeEntry.deleteMany({}),
      UnansweredQuestion.deleteMany({}),
      Notification.deleteMany({}),
      AuditLog.deleteMany({}),
      Waitlist.deleteMany({}),
    ]);
  });

  after(async () => {
    global.fetch = realFetch;
    setTestToolRunner(null);
    setEvalRetryPolicy(null);
    setUsageNamespace(null);
    for (const [k, v] of Object.entries(savedEnv)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
    if (server) server.close();
    if (mongoose.connection.readyState !== 0) {
      await mongoose.connection.dropDatabase();
      await mongoose.disconnect();
    }
  });

  it('1. Blocking Fix (Queue Starvation): DB sorts NEW/EMERGENCY ahead of >50 older RESOLVED tickets before limit', async () => {
    const baseTime = new Date('2026-12-01T00:00:00Z').getTime();
    const resolvedDocs = [];
    for (let i = 1; i <= 60; i += 1) {
      resolvedDocs.push({
        id: 1000 + i,
        code: `HO-OLD-${String(i).padStart(3, '0')}`,
        sessionId: `s_old_${i}`,
        reason: 'HUMAN_REQUEST',
        urgency: 'routine',
        summary: `Old resolved ${i}`,
        status: 'RESOLVED',
        createdAt: new Date(baseTime + i * 60000),
      });
    }
    await HandoffTicket.insertMany(resolvedDocs);

    await HandoffTicket.create([
      {
        id: 2001,
        code: 'HO-ACKED-NEWEST',
        sessionId: 's_acked',
        reason: 'COMPLEX',
        urgency: 'urgent',
        summary: 'Acked urgent ticket',
        status: 'ACKED',
        createdAt: new Date(baseTime + 70 * 60000),
      },
      {
        id: 2002,
        code: 'HO-NEW-ROUTINE',
        sessionId: 's_new_routine',
        reason: 'HUMAN_REQUEST',
        urgency: 'routine',
        summary: 'Newest routine ticket',
        status: 'NEW',
        createdAt: new Date(baseTime + 71 * 60000),
      },
      {
        id: 2003,
        code: 'HO-NEW-EMERGENCY',
        sessionId: 's_new_emg',
        reason: 'EMERGENCY',
        urgency: 'emergency',
        summary: 'Newest emergency ticket',
        status: 'NEW',
        createdAt: new Date(baseTime + 72 * 60000),
      },
    ]);

    const resAll = await apiRequest('GET', '/receptionist/handoffs?status=ALL&limit=50', { token: receptionistToken });
    assert.equal(resAll.status, 200);
    const { tickets, counts } = resAll.body.data;
    assert.equal(tickets.length, 50);
    assert.equal(tickets[0].code, 'HO-NEW-EMERGENCY');
    assert.equal(tickets[1].code, 'HO-NEW-ROUTINE');
    assert.equal(tickets[2].code, 'HO-ACKED-NEWEST');
    assert.equal(counts.newCount, 2);
    assert.equal(counts.emergencyNewCount, 1);

    const resOpen = await apiRequest('GET', '/receptionist/handoffs?status=OPEN&limit=50', { token: receptionistToken });
    assert.equal(resOpen.status, 200);
    assert.deepEqual(
      resOpen.body.data.tickets.map((t) => t.code),
      ['HO-NEW-EMERGENCY', 'HO-NEW-ROUTINE', 'HO-ACKED-NEWEST'],
    );
  });

  it('2. Blocking Fix (HTML Injection): HANDOFF_EMERGENCY_ALERT email HTML escapes payload fields', async () => {
    assert.equal(escapeHtml('<script>"a" & \'b\'</script>'), '&lt;script&gt;&quot;a&quot; &amp; &#39;b&#39;&lt;/script&gt;');

    process.env.HANDOFF_NOTIFY_EMAILS = 'oncall@example.com';
    const xssPayload = '<img src=x onerror=alert(1)> <a href="https://evil.example">Click</a> & \'test\'';
    const { ticket } = await createHandoffTicket({
      patientId: patientA.id,
      sessionId: 's_emg_xss',
      reason: 'EMERGENCY',
      urgency: 'emergency',
      summary: xssPayload,
    });

    const outbox = await OutboxEvent.findOne({ eventType: 'HANDOFF_EMERGENCY_ALERT' }).lean();
    assert.ok(outbox, 'Expected HANDOFF_EMERGENCY_ALERT outbox event');
    assert.equal(outbox.payload.to, 'oncall@example.com');
    assert.ok(outbox.payload.html.includes(ticket.code));
    assert.ok(outbox.payload.html.includes('&lt;img src=x onerror=alert(1)&gt;'));
    assert.ok(outbox.payload.html.includes('&lt;a href=&quot;https://evil.example&quot;&gt;Click&lt;/a&gt;'));
    assert.ok(outbox.payload.html.includes('&amp; &#39;test&#39;'));
    assert.ok(!outbox.payload.html.includes('<img'));
    assert.ok(!outbox.payload.html.includes('<a '));
  });

  it('3. Should-fix (Safety Sync): suggest_specialty emergency creates HandoffTicket when FEATURE_AI_RECEPTIONIST=true only', async () => {
    // 3a. Feature enabled -> must create EMERGENCY HandoffTicket & update ChatSession
    global.fetch = makeGeminiToolTurnFetch([
      {
        name: 'suggest_specialty',
        args: {
          specialtyId: 1,
          urgency: 'emergency',
          reason: 'Nghi phản vệ cấp sau khi dùng thuốc',
          redFlags: ['sưng môi', 'nổi mề đay toàn thân'],
        },
      },
      {
        name: 'final_answer',
        args: {
          scope: 'in_scope',
          intent: 'symptom_triage',
          answer: 'Cần xử trí y tế ngay.',
          sources: ['tool:suggest_specialty'],
          offTopicPartPresent: false,
        },
      },
    ]);

    try {
      const resOn = await processChatMessage({
        message: 'em mới uống thuốc xong bị sưng môi và nổi mề đay khắp người',
        sessionId: 'sess_tool_emg_on',
        user: patientA,
      });

      assert.equal(resOn._scopeMeta.layer, 'EMERGENCY');
      assert.equal(resOn._scopeMeta.source, 'live');
      assert.ok(resOn.handoffTicket?.code, 'Expected handoffTicket on suggest_specialty emergency');
      assert.equal(resOn.handoffTicket.reason, 'EMERGENCY');
      assert.equal(resOn.handoffTicket.urgency, 'emergency');
      assert.equal(resOn.handoffTicket.status, 'NEW');

      const dbTicket = await HandoffTicket.findOne({ code: resOn.handoffTicket.code }).lean();
      assert.ok(dbTicket);
      assert.equal(dbTicket.sessionId, 'sess_tool_emg_on');

      const dbSess = await ChatSession.findOne({ sessionId: 'sess_tool_emg_on' }).lean();
      assert.equal(dbSess.handedOff, true);
      assert.equal(dbSess.handoffTicketCode, resOn.handoffTicket.code);
    } finally {
      global.fetch = realFetch;
    }

    // 3b. Feature disabled -> escalates to 115 without writing HandoffTicket
    process.env.FEATURE_AI_RECEPTIONIST = 'false';
    global.fetch = makeGeminiToolTurnFetch([
      {
        name: 'suggest_specialty',
        args: { specialtyId: 1, urgency: 'emergency', reason: 'Cấp cứu', redFlags: ['khẩn cấp'] },
      },
    ]);

    try {
      const beforeCount = await HandoffTicket.countDocuments({});
      const resOff = await processChatMessage({
        message: 'em bị sưng môi toàn thân sau khi uống thuốc lạ',
        sessionId: 'sess_tool_emg_off',
        user: patientA,
      });
      assert.equal(resOff._scopeMeta.layer, 'EMERGENCY');
      assert.equal(resOff.handoffTicket, undefined);
      assert.equal(await HandoffTicket.countDocuments({}), beforeCount);
    } finally {
      global.fetch = realFetch;
    }
  });

  it('4. Should-fix (API Hygiene): GET /chat/sessions/:sessionId is strictly read-only and filters internal pendingAction fields', async () => {
    // 4a. Non-existent sessionId does NOT insert a document on GET
    const resMissing = await apiRequest('GET', '/chat/sessions/does_not_exist_123', { token: patientAToken });
    assert.equal(resMissing.status, 200);
    assert.equal(resMissing.body.data.sessionId, 'does_not_exist_123');
    assert.equal(resMissing.body.data.pendingAction, null);
    assert.equal(await ChatSession.countDocuments({ sessionId: 'does_not_exist_123' }), 0);

    // 4b. Existing session with sensitive internal pendingAction fields
    const now = new Date();
    await ChatSession.create({
      sessionId: 'sess_proj_a',
      userId: patientA.id,
      expiresAt: new Date(now.getTime() + 1800000),
      pendingAction: {
        pendingActionId: 'pa_proj_1',
        type: 'RESCHEDULE',
        status: 'PENDING',
        userId: patientA.id,
        appointmentId: 9001,
        appointmentNo: 'OFF9001',
        targetOptionId: 'opt_123',
        targetShiftId: 501,
        targetSlotIds: [11, 12],
        reason: 'Bận đột xuất',
        preview: { summaryText: 'Đổi lịch sang ngày mai' },
        warnings: ['Tối đa 2 lần'],
        idempotencyKey: 'idem_proj_1',
        createdAt: now,
        expiresAt: new Date(now.getTime() + 600000),
        resultSummary: { internalNote: 'secret' },
      },
    });

    // Cross-user GET gets isolated fresh ID without persisting a DB document
    const resB = await apiRequest('GET', '/chat/sessions/sess_proj_a', { token: patientBToken });
    assert.equal(resB.status, 200);
    assert.notEqual(resB.body.data.sessionId, 'sess_proj_a');
    assert.equal(resB.body.data.pendingAction, null);
    assert.equal(await ChatSession.countDocuments({}), 1);

    // Owning user GET receives ONLY safe projected fields
    const resA = await apiRequest('GET', '/chat/sessions/sess_proj_a', { token: patientAToken });
    assert.equal(resA.status, 200);
    const pa = resA.body.data.pendingAction;
    assert.deepEqual(Object.keys(pa).sort(), [
      'expiresAt',
      'idempotencyKey',
      'pendingActionId',
      'preview',
      'status',
      'type',
      'warnings',
    ]);
    assert.equal(pa.userId, undefined);
    assert.equal(pa.appointmentId, undefined);
    assert.equal(pa.targetShiftId, undefined);
    assert.equal(pa.targetSlotIds, undefined);
    assert.equal(pa.resultSummary, undefined);

    // Expired PENDING action returns null without mutating status in DB on GET
    await ChatSession.create({
      sessionId: 'sess_expired_a',
      userId: patientA.id,
      expiresAt: new Date(now.getTime() + 1800000),
      pendingAction: {
        pendingActionId: 'pa_exp_1',
        type: 'CANCEL',
        status: 'PENDING',
        userId: patientA.id,
        appointmentId: 9002,
        idempotencyKey: 'idem_exp_1',
        createdAt: new Date(now.getTime() - 900000),
        expiresAt: new Date(now.getTime() - 60000),
      },
    });
    const resExp = await apiRequest('GET', '/chat/sessions/sess_expired_a', { token: patientAToken });
    assert.equal(resExp.status, 200);
    assert.equal(resExp.body.data.pendingAction, null);
    const untouched = await ChatSession.findOne({ sessionId: 'sess_expired_a' }).lean();
    assert.equal(untouched.pendingAction.status, 'PENDING');
  });

  it('5. Functional Coverage: Receptionist PATCH /ack and /resolve update status, audit, and notify patient', async () => {
    const ticket = await HandoffTicket.create({
      id: 3001,
      code: 'HO-WORKFLOW-1',
      patientId: patientA.id,
      sessionId: 'sess_wf_1',
      reason: 'HUMAN_REQUEST',
      urgency: 'routine',
      summary: 'Khách cần hỗ trợ đổi lịch đặc biệt',
      status: 'NEW',
    });

    const ack1 = await apiRequest('PATCH', `/receptionist/handoffs/${ticket.id}/ack`, { token: receptionistToken });
    assert.equal(ack1.status, 200);
    assert.equal(ack1.body.data.status, 'ACKED');
    assert.equal(ack1.body.data.assignedTo, receptionist1.id);

    const ack2 = await apiRequest('PATCH', `/receptionist/handoffs/${ticket.id}/ack`, { token: receptionistToken });
    assert.equal(ack2.status, 200);
    assert.equal(ack2.body.data.status, 'ACKED');

    const badResolve = await apiRequest('PATCH', `/receptionist/handoffs/${ticket.id}/resolve`, {
      token: receptionistToken,
      body: { resolutionNote: '   ', replyToPatient: true },
    });
    assert.equal(badResolve.status, 400);

    const okResolve = await apiRequest('PATCH', `/receptionist/handoffs/${ticket.id}/resolve`, {
      token: receptionistToken,
      body: { resolutionNote: 'Đã gọi điện xác nhận dời lịch giúp bệnh nhân', replyToPatient: true },
    });
    assert.equal(okResolve.status, 200);
    assert.equal(okResolve.body.data.status, 'RESOLVED');
    assert.equal(okResolve.body.data.repliedToPatient, true);

    const notif = await Notification.findOne({ userId: patientA.id }).lean();
    assert.ok(notif && notif.title.includes('HO-WORKFLOW-1'));

    const ackAudit = await AuditLog.findOne({ action: AUDIT_ACTIONS.HANDOFF_ACK, targetId: ticket.id }).lean();
    const resolveAudit = await AuditLog.findOne({ action: AUDIT_ACTIONS.HANDOFF_RESOLVE, targetId: ticket.id }).lean();
    assert.ok(ackAudit);
    assert.ok(resolveAudit);

    const ackAfterResolve = await apiRequest('PATCH', `/receptionist/handoffs/${ticket.id}/ack`, { token: receptionistToken });
    assert.equal(ackAfterResolve.status, 409);
  });

  it('6. Functional Coverage: Admin CRUD /api/admin/knowledge resolves UnansweredQuestion & increments version/audits', async () => {
    const unanswered = await UnansweredQuestion.create({
      id: 4001,
      normalizedQuestion: 'kham co can nhin an khong',
      questionHash: 'hash_uq_4001',
      sampleQuestion: 'Khám có cần nhịn ăn không?',
      count: 3,
      status: 'OPEN',
    });

    const createRes = await apiRequest('POST', '/admin/knowledge', {
      token: adminToken,
      body: {
        title: 'Hướng dẫn nhịn ăn trước xét nghiệm',
        answer: 'Vui lòng nhịn ăn 8 tiếng hoặc gọi {{CLINIC_HOTLINE}} để được hướng dẫn.',
        tags: ['nhịn ăn', 'xét nghiệm'],
        unansweredId: unanswered.id,
      },
    });
    assert.equal(createRes.status, 201);
    const createdId = createRes.body.data.id;
    assert.equal(createRes.body.data.version, 1);

    const uqUpdated = await UnansweredQuestion.findOne({ id: unanswered.id }).lean();
    assert.equal(uqUpdated.status, 'RESOLVED');
    assert.equal(uqUpdated.linkedKnowledgeId, createdId);

    const listRes = await apiRequest('GET', '/admin/knowledge?search=nhin+an', { token: adminToken });
    assert.equal(listRes.status, 200);
    assert.equal(listRes.body.data.length, 1);
    assert.ok(!listRes.body.data[0].renderedAnswer.includes('{{CLINIC_HOTLINE}}'));

    const updateRes = await apiRequest('PUT', `/admin/knowledge/${createdId}`, {
      token: adminToken,
      body: {
        title: 'Hướng dẫn nhịn ăn cập nhật',
        answer: 'Nhịn ăn 8-10 tiếng trước xét nghiệm máu.',
        isActive: false,
      },
    });
    assert.equal(updateRes.status, 200);
    assert.equal(updateRes.body.data.version, 2);
    assert.equal(updateRes.body.data.isActive, false);

    const delRes = await apiRequest('DELETE', `/admin/knowledge/${createdId}`, { token: adminToken });
    assert.equal(delRes.status, 200);
    assert.equal(delRes.body.data.deleted, true);

    const delAgain = await apiRequest('DELETE', `/admin/knowledge/${createdId}`, { token: adminToken });
    assert.equal(delAgain.status, 404);

    assert.equal(await AuditLog.countDocuments({ action: { $in: [AUDIT_ACTIONS.KB_CREATE, AUDIT_ACTIONS.KB_UPDATE, AUDIT_ACTIONS.KB_DELETE] } }), 3);
  });

  it('7. Functional Coverage: GET /api/admin/analytics/ai-receptionist computes accurate KPIs', async () => {
    const t0 = new Date('2026-12-05T08:00:00Z');
    await ChatSession.create([
      { sessionId: 'kpi_s1', handedOff: false, expiresAt: new Date(t0.getTime() + 1800000) },
      { sessionId: 'kpi_s2', handedOff: false, expiresAt: new Date(t0.getTime() + 1800000) },
      { sessionId: 'kpi_s3', handedOff: false, expiresAt: new Date(t0.getTime() + 1800000) },
      { sessionId: 'kpi_s4', handedOff: true, expiresAt: new Date(t0.getTime() + 1800000) },
    ]);

    await AuditLog.create([
      { actorId: patientA.id, actorRole: ROLES.PATIENT, action: AUDIT_ACTIONS.CHAT_RESCHEDULE_APPOINTMENT, targetType: 'Appointment', targetId: 1 },
      { actorId: patientA.id, actorRole: ROLES.PATIENT, action: AUDIT_ACTIONS.CHAT_RESCHEDULE_APPOINTMENT, targetType: 'Appointment', targetId: 2 },
      { actorId: patientA.id, actorRole: ROLES.PATIENT, action: AUDIT_ACTIONS.CHAT_CANCEL_APPOINTMENT, targetType: 'Appointment', targetId: 3 },
    ]);

    await HandoffTicket.create([
      {
        id: 5001,
        code: 'HO-KPI-1',
        sessionId: 'kpi_s4',
        reason: 'EMERGENCY',
        urgency: 'emergency',
        summary: 'Emergency 1',
        status: 'RESOLVED',
        createdAt: t0,
        resolvedAt: new Date(t0.getTime() + 30 * 60000),
      },
      {
        id: 5002,
        code: 'HO-KPI-2',
        sessionId: 'kpi_s4',
        reason: 'EMERGENCY',
        urgency: 'emergency',
        summary: 'Emergency 2',
        status: 'RESOLVED',
        createdAt: t0,
        resolvedAt: new Date(t0.getTime() + 60 * 60000),
      },
      {
        id: 5003,
        code: 'HO-KPI-3',
        sessionId: 'kpi_s4',
        reason: 'NO_ANSWER',
        urgency: 'routine',
        summary: 'No answer',
        status: 'NEW',
        createdAt: t0,
      },
    ]);

    await UnansweredQuestion.create([
      { id: 6001, normalizedQuestion: 'cau hoi 1', questionHash: 'h_6001', sampleQuestion: 'Câu hỏi 1?', count: 5, status: 'OPEN' },
      { id: 6002, normalizedQuestion: 'cau hoi 2', questionHash: 'h_6002', sampleQuestion: 'Câu hỏi 2?', count: 2, status: 'OPEN' },
    ]);

    await Waitlist.create([
      { patientId: patientB.id, specialtyId: 1, dateFrom: '2026-12-06', dateTo: '2026-12-06', status: 'HOLDING', releasedSource: 'chat_reschedule' },
      { patientId: patientB.id, specialtyId: 1, dateFrom: '2026-12-07', dateTo: '2026-12-07', status: 'BOOKED', releasedSource: 'chat_reschedule' },
    ]);

    const res = await apiRequest('GET', '/admin/analytics/ai-receptionist', { token: adminToken });
    assert.equal(res.status, 200);
    const kpi = res.body.data;
    assert.equal(kpi.totalChatSessions, 4);
    assert.equal(kpi.resolvedWithoutHandoffCount, 3);
    assert.equal(kpi.resolvedWithoutHandoffRatePercent, 75);
    assert.equal(kpi.chatRescheduleCount, 2);
    assert.equal(kpi.chatCancelCount, 1);
    assert.equal(kpi.resolvedHandoffsCount, 2);
    assert.equal(kpi.avgHandoffResolutionMinutes, 45);
    assert.equal(kpi.waitlistSlotsFilledAfterChatReschedule, 2);
    assert.equal(kpi.waitlistBookedAfterChatReschedule, 1);
    assert.equal(kpi.handoffsByReason[0].reason, 'EMERGENCY');
    assert.equal(kpi.handoffsByReason[0].count, 2);
    assert.equal(kpi.topUnansweredQuestions.length, 2);
    assert.equal(kpi.topUnansweredQuestions[0].count, 5);
  });

  it('8. Safety Fail-open: DB/timeout errors in emergency handoff or session.save still return 115 emergency guidance (never fallback_app_error)', async () => {
    const origGetOrCreateSession = sessionService.getOrCreateSession;
    const origHandoffCreate = HandoffTicket.create;
    const origSessionSave = ChatSession.prototype.save;

    const dbErr = () => {
      const e = new Error('Simulated MongoNetworkTimeoutError');
      e.name = 'MongoNetworkTimeoutError';
      return e;
    };

    try {
      // 8a. Layer 1 emergency with FEATURE_AI_RECEPTIONIST=false and getOrCreateSession + save failing
      process.env.FEATURE_AI_RECEPTIONIST = 'false';
      sessionService.getOrCreateSession = async () => {
        throw dbErr();
      };
      ChatSession.prototype.save = async () => {
        throw dbErr();
      };
      const layer1ResFalse = await processChatMessage({
        message: 'bố em đang đau ngực dữ dội và khó thở',
        sessionId: 'emg_db_fail_1',
        user: patientA,
      });
      assert.equal(layer1ResFalse._scopeMeta.layer, 'EMERGENCY');
      assert.equal(layer1ResFalse.intent, 'emergency_triage');
      assert.equal(layer1ResFalse.urgency, 'emergency');
      assert.ok(layer1ResFalse.answer.includes('115'), layer1ResFalse.answer);

      // 8b. Layer 1 emergency with FEATURE_AI_RECEPTIONIST=true and HandoffTicket.create + save failing
      process.env.FEATURE_AI_RECEPTIONIST = 'true';
      sessionService.getOrCreateSession = origGetOrCreateSession;
      HandoffTicket.create = async () => {
        throw dbErr();
      };
      const layer1ResTrue = await processChatMessage({
        message: 'đau ngực dữ dội cấp cứu',
        sessionId: 'emg_db_fail_2',
        user: patientA,
      });
      assert.equal(layer1ResTrue._scopeMeta.layer, 'EMERGENCY');
      assert.equal(layer1ResTrue.intent, 'emergency_triage');
      assert.equal(layer1ResTrue.urgency, 'emergency');
      assert.ok(layer1ResTrue.answer.includes('115'), layer1ResTrue.answer);
      assert.equal(layer1ResTrue.handoffTicket, undefined);

      // 8c. suggest_specialty emergency path with HandoffTicket.create + save failing -> still keeps 115
      global.fetch = makeGeminiToolTurnFetch([
        {
          name: 'suggest_specialty',
          args: { specialtyId: 1, urgency: 'emergency', reason: 'Nghi phản vệ', redFlags: ['sưng họng'] },
        },
      ]);
      const toolEmgRes = await processChatMessage({
        message: 'em mới uống thuốc bị sưng môi khắp người',
        sessionId: 'emg_db_fail_3',
        user: patientA,
      });
      assert.equal(toolEmgRes._scopeMeta.layer, 'EMERGENCY');
      assert.equal(toolEmgRes.intent, 'emergency_triage');
      assert.equal(toolEmgRes.urgency, 'emergency');
      assert.ok(toolEmgRes.answer.includes('115'), toolEmgRes.answer);
      assert.equal(toolEmgRes.handoffTicket, undefined);
    } finally {
      global.fetch = realFetch;
      sessionService.getOrCreateSession = origGetOrCreateSession;
      HandoffTicket.create = origHandoffCreate;
      ChatSession.prototype.save = origSessionSave;
    }
  });

  it('9. Defense-in-depth: handoff & unanswered list filters ignore NoSQL operator objects and enforce enum whitelists', async () => {
    await HandoffTicket.create([
      {
        id: 7001,
        code: 'HO-FLT-NEW',
        sessionId: 's_flt_1',
        reason: 'HUMAN_REQUEST',
        urgency: 'routine',
        summary: 'New ticket',
        status: 'NEW',
      },
      {
        id: 7002,
        code: 'HO-FLT-RES',
        sessionId: 's_flt_2',
        reason: 'COMPLAINT',
        urgency: 'urgent',
        summary: 'Resolved ticket',
        status: 'RESOLVED',
      },
    ]);

    const injectedHandoffDirect = await listHandoffTickets({
      status: { $ne: 'NEW' },
      reason: { $gt: '' },
    });
    assert.equal(injectedHandoffDirect.tickets.length, 2);

    const injectedHandoffHttp = await apiRequest(
      'GET',
      '/receptionist/handoffs?status[$ne]=NEW&reason[$gt]=',
      { token: receptionistToken },
    );
    assert.equal(injectedHandoffHttp.status, 200);
    assert.equal(injectedHandoffHttp.body.data.tickets.length, 2);

    await UnansweredQuestion.create([
      { id: 8001, normalizedQuestion: 'open q', questionHash: 'h_uq_open', sampleQuestion: 'Open?', status: 'OPEN' },
      { id: 8002, normalizedQuestion: 'resolved q', questionHash: 'h_uq_res', sampleQuestion: 'Resolved?', status: 'RESOLVED' },
      { id: 8003, normalizedQuestion: 'ignored q', questionHash: 'h_uq_ign', sampleQuestion: 'Ignored?', status: 'IGNORED' },
    ]);

    const injectedUqDirect = await listUnansweredQuestions({ status: { $ne: 'OPEN' } });
    assert.equal(injectedUqDirect.length, 1);
    assert.equal(injectedUqDirect[0].status, 'OPEN');

    const injectedUqHttp = await apiRequest(
      'GET',
      '/admin/unanswered-questions?status[$ne]=OPEN',
      { token: adminToken },
    );
    assert.equal(injectedUqHttp.status, 200);
    assert.equal(injectedUqHttp.body.data.length, 1);
    assert.equal(injectedUqHttp.body.data[0].status, 'OPEN');
  });
});
