const { describe, it, before, after, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const mongoose = require('mongoose');
const bcrypt = require('bcryptjs');

process.env.NODE_ENV = 'test';
process.env.FEATURE_AI_RECEPTIONIST = 'true';
const TEST_DB_URI = process.env.MONGO_URI || 'mongodb://127.0.0.1:27017/clinic_ai_receptionist_idor_test';

const app = require('../src/app');
const { User, ChatSession, HandoffTicket } = require('../src/models');
const { ROLES } = require('../src/constants/enums');
const { signAccessToken } = require('../src/utils/jwt');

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

async function apiRequest(method, path, { token, body } = {}) {
  const headers = {};
  if (token) headers.Authorization = `Bearer ${token}`;
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  const res = await fetch(`${baseUrl}${path}`, {
    method,
    headers,
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const json = await res.json().catch(() => ({}));
  return { status: res.status, body: json };
}

describe('AI Receptionist IDOR & RBAC Security Suite', () => {
  before(async () => {
    if (mongoose.connection.readyState === 0) {
      await mongoose.connect(TEST_DB_URI);
    }
    await mongoose.connection.dropDatabase();
    const hash = await bcrypt.hash('Test@123456', 10);

    patientA = await User.create({
      id: 401,
      email: 'idor_pata@clinic.test',
      password: hash,
      fullName: 'Patient A',
      userType: ROLES.PATIENT,
      isEnable: true,
    });
    patientAToken = signAccessToken(patientA);

    patientB = await User.create({
      id: 402,
      email: 'idor_patb@clinic.test',
      password: hash,
      fullName: 'Patient B',
      userType: ROLES.PATIENT,
      isEnable: true,
    });
    patientBToken = signAccessToken(patientB);

    receptionist1 = await User.create({
      id: 403,
      email: 'idor_rec@clinic.test',
      password: hash,
      fullName: 'Receptionist',
      userType: ROLES.RECEPTIONIST,
      isEnable: true,
    });
    receptionistToken = signAccessToken(receptionist1);

    admin1 = await User.create({
      id: 404,
      email: 'idor_adm@clinic.test',
      password: hash,
      fullName: 'Admin',
      userType: ROLES.ADMIN,
      isEnable: true,
    });
    adminToken = signAccessToken(admin1);

    server = app.listen(0);
    baseUrl = `http://127.0.0.1:${server.address().port}/api`;
  });

  after(async () => {
    if (server) server.close();
    if (mongoose.connection.readyState !== 0) {
      await mongoose.connection.dropDatabase();
      await mongoose.disconnect();
    }
  });

  beforeEach(async () => {
    await Promise.all([ChatSession.deleteMany({}), HandoffTicket.deleteMany({})]);
  });

  it('1. Patient B cannot confirm or dismiss Patient A pendingAction (404 IDOR)', async () => {
    const now = new Date();
    await ChatSession.create({
      sessionId: 'sess_pat_a',
      userId: patientA.id,
      expiresAt: new Date(now.getTime() + 1800000),
      pendingAction: {
        pendingActionId: 'pa_secret_a1',
        type: 'CANCEL',
        status: 'PENDING',
        userId: patientA.id,
        appointmentId: 999,
        appointmentNo: 'OFF999',
        idempotencyKey: 'idem_a1',
        createdAt: now,
        expiresAt: new Date(now.getTime() + 600000),
      },
    });

    const confirmAsB = await apiRequest('POST', '/chat/actions/pa_secret_a1/confirm', {
      token: patientBToken,
      body: { idempotencyKey: 'idem_a1' },
    });
    assert.equal(confirmAsB.status, 404);

    const dismissAsB = await apiRequest('POST', '/chat/actions/pa_secret_a1/dismiss', {
      token: patientBToken,
    });
    assert.equal(dismissAsB.status, 404);
  });

  it('2. Unauthenticated user cannot call confirm or dismiss endpoints (401)', async () => {
    const res = await apiRequest('POST', '/chat/actions/pa_any/confirm', {});
    assert.equal(res.status, 401);
  });

  it('3. Patient B / unrelated session cannot view or update Patient A handoff ticket (404)', async () => {
    await HandoffTicket.create({
      code: 'HO-IDOR-01',
      patientId: patientA.id,
      sessionId: 'sess_a_only',
      reason: 'HUMAN_REQUEST',
      urgency: 'routine',
      summary: 'Cần hỗ trợ riêng',
      status: 'NEW',
    });

    const viewAsB = await apiRequest('GET', '/chat/handoffs/HO-IDOR-01?sessionId=sess_b_wrong', {
      token: patientBToken,
    });
    assert.equal(viewAsB.status, 404);

    const contactAsGuest = await apiRequest('POST', '/chat/handoffs/HO-IDOR-01/contact', {
      body: { sessionId: 'sess_b_wrong', phone: '0912345678' },
    });
    assert.equal(contactAsGuest.status, 404);

    // Owner session succeeds
    const viewAsA = await apiRequest('GET', '/chat/handoffs/HO-IDOR-01?sessionId=sess_a_only', {
      token: patientAToken,
    });
    assert.equal(viewAsA.status, 200);
    assert.equal(viewAsA.body.data.code, 'HO-IDOR-01');
  });

  it('4. RBAC blocks Patient from receptionist handoffs, KB management, and AI analytics (403)', async () => {
    const handoffsAsPat = await apiRequest('GET', '/receptionist/handoffs', { token: patientAToken });
    assert.equal(handoffsAsPat.status, 403);

    const kbCreateAsPat = await apiRequest('POST', '/admin/knowledge', {
      token: patientAToken,
      body: { title: 'Test', answer: 'Blocked' },
    });
    assert.equal(kbCreateAsPat.status, 403);

    const analyticsAsRecep = await apiRequest('GET', '/admin/analytics/ai-receptionist', {
      token: receptionistToken,
    });
    assert.equal(analyticsAsRecep.status, 403);

    const analyticsAsAdm = await apiRequest('GET', '/admin/analytics/ai-receptionist', {
      token: adminToken,
    });
    assert.equal(analyticsAsAdm.status, 200);
  });
});
