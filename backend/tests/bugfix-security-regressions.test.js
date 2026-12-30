const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const https = require('node:https');
const path = require('node:path');
const express = require('express');
const mongoose = require('mongoose');
const bcrypt = require('bcryptjs');
const nodemailer = require('nodemailer');

process.env.NODE_ENV = 'test';
process.env.JWT_SECRET = 'bugfix_security_regression_jwt_secret_key_32chars';
process.env.TRUST_PROXY = '';

const TEST_DB_URI =
  process.env.MONGO_TEST_URI_BUGFIX ||
  'mongodb://127.0.0.1:27017/clinic_booking_test_bugfix_regressions';

const app = require('../src/app');
const { ConfigService } = require('../src/config/config.service');
const { createRateLimiter } = require('../src/middlewares/rateLimiter.middleware');
const { clock, setClock, createFakeClock, RealClock } = require('../src/services/clock.service');
const { bookAppointment, cancelPatientAppointment } = require('../src/services/patientAppointment.service');
const { feedbackService } = require('../src/services/feedback.service');
const voucherService = require('../src/services/voucher.service');
const emailService = require('../src/services/email.service');
const logger = require('../src/utils/logger');
const { signAccessToken } = require('../src/utils/jwt');
const { ROLES, APPOINTMENT_STATUSES, FEEDBACK_STATUSES, AUDIT_ACTIONS } = require('../src/constants/enums');
const {
  User,
  Specialty,
  DoctorShift,
  Appointment,
  Feedback,
  Voucher,
  UserVoucher,
  AuditLog,
} = require('../src/models');

let server;
let baseUrl;

async function apiRequest(method, path, { token, body, headers = {} } = {}) {
  const reqHeaders = { ...headers };
  if (token) reqHeaders.Authorization = `Bearer ${token}`;
  if (body !== undefined) reqHeaders['Content-Type'] = 'application/json';

  const res = await fetch(`${baseUrl}${path}`, {
    method,
    headers: reqHeaders,
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const json = await res.json().catch(() => ({}));
  return { status: res.status, headers: res.headers, body: json };
}

describe('Security & Bugfix Regressions (clock, rate-limiter, trust-proxy, voucher-idor, doctor-ownership)', () => {
  let patientA;
  let patientB;
  let doctorA;
  let doctorB;
  let receptionist;
  let specialty1;

  let doctorAToken;
  let doctorBToken;
  let receptionistToken;

  before(async () => {
    if (mongoose.connection.readyState === 0) {
      await mongoose.connect(TEST_DB_URI);
    }
    await mongoose.connection.dropDatabase();

    const pwHash = await bcrypt.hash('Password@123', 6);
    specialty1 = await Specialty.create({ id: 1, name: 'Nội tổng quát', description: 'Khoa Nội' });

    patientA = await User.create({
      id: 2101,
      email: 'patientA@bugfix.test',
      password: pwHash,
      fullName: 'Patient Bugfix A',
      userType: ROLES.PATIENT,
      isEnable: true,
    });
    patientB = await User.create({
      id: 2102,
      email: 'patientB@bugfix.test',
      password: pwHash,
      fullName: 'Patient Bugfix B',
      userType: ROLES.PATIENT,
      isEnable: true,
    });
    doctorA = await User.create({
      id: 2201,
      email: 'doctorA@bugfix.test',
      password: pwHash,
      fullName: 'Doctor Bugfix A',
      userType: ROLES.DOCTOR,
      specialtyId: specialty1.id,
      consultationFee: 200000,
      isEnable: true,
    });
    doctorB = await User.create({
      id: 2202,
      email: 'doctorB@bugfix.test',
      password: pwHash,
      fullName: 'Doctor Bugfix B',
      userType: ROLES.DOCTOR,
      specialtyId: specialty1.id,
      consultationFee: 200000,
      isEnable: true,
    });
    receptionist = await User.create({
      id: 2301,
      email: 'recep@bugfix.test',
      password: pwHash,
      fullName: 'Receptionist Bugfix',
      userType: ROLES.RECEPTIONIST,
      isEnable: true,
    });

    doctorAToken = signAccessToken(doctorA);
    doctorBToken = signAccessToken(doctorB);
    receptionistToken = signAccessToken(receptionist);

    await new Promise((resolve) => {
      server = http.createServer(app);
      server.listen(0, '127.0.0.1', () => {
        baseUrl = `http://127.0.0.1:${server.address().port}/api`;
        resolve();
      });
    });
  });

  after(async () => {
    process.env.NODE_ENV = 'test';
    setClock(new RealClock());
    if (server) await new Promise((resolve) => server.close(resolve));
    if (mongoose.connection.readyState !== 0) {
      await mongoose.connection.dropDatabase();
      await mongoose.disconnect();
    }
  });

  it('1. Bugfix (clock): patientAppointment.service honors FakeClock across booking & 24h cancellation window', async () => {
    const fakeClock = createFakeClock(new Date('2026-11-05T01:00:00.000Z')); // 08:00 GMT+7
    setClock(fakeClock);
    try {
      const shift = await DoctorShift.create({
        id: 8101,
        doctorId: doctorA.id,
        date: '2026-11-07',
        shift: 'MORNING',
        startTime: '08:30',
        endTime: '11:30',
        type: 'OFFLINE',
        status: 'ACTIVE',
        slots: [{ id: 1, slotNumber: 1, startTime: '08:30', endTime: '09:00', status: 'AVAILABLE' }],
      });

      const created = await bookAppointment(
        patientA,
        { specialtyId: specialty1.id, doctorId: doctorA.id },
        {
          shiftId: shift.id,
          patients: [{ fullName: 'Patient Bugfix A', gender: 'Male' }],
        },
      );
      assert.equal(created.appointmentDate, '2026-11-07');

      const cancelled = await cancelPatientAppointment(patientA, created.id, { reason: 'Doi lich' });
      assert.equal(cancelled.status, APPOINTMENT_STATUSES.CANCELLED);
    } finally {
      setClock(new RealClock());
    }
  });

  it('2. Bugfix (clock): feedback.service creates timestamps using clock.now() so edit window enforces 7 days cleanly', async () => {
    const fakeClock = createFakeClock(new Date('2026-11-01T10:00:00.000Z'));
    setClock(fakeClock);
    try {
      const shift = await DoctorShift.create({
        id: 8102,
        doctorId: doctorA.id,
        date: '2026-11-01',
        shift: 'MORNING',
        startTime: '08:00',
        endTime: '10:00',
        status: 'ACTIVE',
        slots: [{ id: 1, slotNumber: 1, startTime: '08:00', endTime: '08:30', status: 'BOOKED' }],
      });
      const completedAppt = await Appointment.create({
        id: 8201,
        appointmentNo: 'FBCLOCK01',
        patientId: patientA.id,
        doctorId: doctorA.id,
        specialtyId: specialty1.id,
        shiftId: shift.id,
        appointmentDate: '2026-11-01',
        appointmentTime: '08:00',
        status: APPOINTMENT_STATUSES.COMPLETED,
      });

      const fb = await feedbackService.createFeedback(patientA, {
        appointmentId: completedAppt.id,
        rating: 5,
        comment: 'Rat tot',
      });
      assert.equal(fb.status, FEEDBACK_STATUSES.PENDING);

      fakeClock.advanceByHours(8 * 24);
      await assert.rejects(
        () => feedbackService.updateFeedback(patientA, fb.id, { comment: 'Qua han' }),
        (err) => err?.statusCode === 409 && err?.code === 'FEEDBACK_EDIT_WINDOW_CLOSED',
      );
    } finally {
      setClock(new RealClock());
    }
  });

  it('3. Security (i & ii): x-test-rate-limit is ignored in production; trust proxy is OFF by default and X-Forwarded-For does not change limiter key', async () => {
    assert.equal(new ConfigService({}).trustProxy, false);
    assert.equal(new ConfigService({ TRUST_PROXY: '' }).trustProxy, false);
    assert.equal(new ConfigService({ TRUST_PROXY: 'false' }).trustProxy, false);
    assert.equal(new ConfigService({ TRUST_PROXY: 'loopback' }).trustProxy, 'loopback');
    assert.equal(app.get('trust proxy'), false);

    const savedNodeEnv = process.env.NODE_ENV;
    const savedRequireSecret = process.env.ADMIN_BOOTSTRAP_REQUIRE_SECRET;
    process.env.NODE_ENV = 'production';
    process.env.ADMIN_BOOTSTRAP_REQUIRE_SECRET = 'true';

    try {
      // (i) Unit proof on createRateLimiter in production mode: x-test-rate-limit omitted or set is always counted
      const limiter = createRateLimiter({ windowMs: 60000, max: 2, keyGenerator: () => 'prod-key' });
      const headerStore = {};
      const mockRes = { setHeader: (k, v) => { headerStore[k] = v; } };

      limiter({ headers: {} }, mockRes, () => {});
      limiter({ headers: { 'x-test-rate-limit': '0' } }, mockRes, () => {});
      assert.throws(
        () => limiter({ headers: { 'x-test-rate-limit': '1' } }, mockRes, () => {}),
        (err) => err?.statusCode === 429 && err?.code === 'RATE_LIMIT_EXCEEDED',
      );
      assert.ok(Number(headerStore['Retry-After']) >= 1);

      // (ii) HTTP integration proof in production mode with TRUST_PROXY off:
      // 5 requests with distinct spoofed X-Forwarded-For headers must still hit the same socket IP key -> 6th returns 429
      for (let i = 1; i <= 5; i += 1) {
        const res = await apiRequest('POST', '/auth/register-admin', {
          headers: {
            'X-Forwarded-For': `203.0.113.${i}`,
            'x-test-rate-limit': '1',
          },
          body: { fullName: 'Blocked', email: `blocked${i}@bugfix.test`, password: 'Password@123' },
        });
        assert.equal(res.status, 403);
      }

      const sixth = await apiRequest('POST', '/auth/register-admin', {
        headers: {
          'X-Forwarded-For': '198.51.100.77',
          'x-test-rate-limit': '0',
        },
        body: { fullName: 'Blocked 6', email: 'blocked6@bugfix.test', password: 'Password@123' },
      });
      assert.equal(sixth.status, 429);
      assert.equal(sixth.body.error?.code, 'ADMIN_REGISTER_RATE_LIMITED');
      assert.ok(sixth.headers.get('retry-after'));
    } finally {
      process.env.NODE_ENV = savedNodeEnv;
      if (savedRequireSecret === undefined) delete process.env.ADMIN_BOOTSTRAP_REQUIRE_SECRET;
      else process.env.ADMIN_BOOTSTRAP_REQUIRE_SECRET = savedRequireSecret;
    }
  });

  it('4. Security (iii): useVoucher rejects IDOR with 404 on BOTH Voucher.id and UserVoucher.id branches when user does not own voucher', async () => {
    const voucherA = await Voucher.create({
      id: 9010,
      code: 'IDOR_VOUCHER_A',
      name: 'Voucher cua A',
      discountValue: 50000,
      type: 'SERVICE_TICKET',
      enable: true,
      expiryDate: new Date(Date.now() + 7 * 24 * 60 * 60 * 1000),
    });
    // Also create a second voucher whose Voucher.id matches UserVoucher.id below to prove Branch 1 + Branch 2 both enforce userId
    await Voucher.create({
      id: 9101,
      code: 'IDOR_DECOY_9101',
      name: 'Decoy Voucher 9101',
      discountValue: 10000,
      type: 'SERVICE_TICKET',
      enable: true,
      expiryDate: new Date(Date.now() + 7 * 24 * 60 * 60 * 1000),
    });

    const uvA = await UserVoucher.create({
      id: 9101,
      voucherId: voucherA.id,
      userId: patientA.id,
      voucherCode: voucherA.code,
      voucherName: voucherA.name,
      discountValue: voucherA.discountValue,
      type: voucherA.type,
      expiryDate: voucherA.expiryDate,
      used: false,
    });

    // Branch 1 IDOR: UserVoucher.id (9101) owned by A, targeted for userId = B -> 404
    const resBranch1 = await apiRequest('POST', `/vouchers/${uvA.id}/use?userId=${patientB.id}`, {
      token: receptionistToken,
    });
    assert.equal(resBranch1.status, 404);
    assert.equal(resBranch1.body.error?.code, 'VOUCHER_NOT_FOUND');

    // Branch 2 IDOR: Voucher.id (9010) owned by A, targeted for userId = B -> 404
    const resBranch2 = await apiRequest('POST', `/vouchers/${voucherA.id}/use?userId=${patientB.id}`, {
      token: receptionistToken,
    });
    assert.equal(resBranch2.status, 404);
    assert.equal(resBranch2.body.error?.code, 'VOUCHER_NOT_FOUND');

    // A's voucher remains untouched, and succeeds for A
    const stillUnused = await UserVoucher.findOne({ id: uvA.id }).lean();
    assert.equal(stillUnused.used, false);

    const resOwner = await apiRequest('POST', `/vouchers/${uvA.id}/use?userId=${patientA.id}`, {
      token: receptionistToken,
    });
    assert.equal(resOwner.status, 200);
    assert.equal(resOwner.body.data.used, true);
  });

  it('5. Security (iv): Doctor can only cancel/reschedule own appointments; targeting another doctor appointment returns 404 (fix-3 parity)', async () => {
    const shiftA1 = await DoctorShift.create({
      id: 8301,
      doctorId: doctorA.id,
      date: '2099-12-10',
      shift: 'MORNING',
      startTime: '08:00',
      endTime: '12:00',
      status: 'ACTIVE',
      slots: [
        { id: 1, slotNumber: 1, startTime: '08:00', endTime: '08:30', status: 'BOOKED', bookingRef: 'DOCOWN1' },
      ],
    });
    const shiftA2 = await DoctorShift.create({
      id: 8302,
      doctorId: doctorA.id,
      date: '2099-12-11',
      shift: 'MORNING',
      startTime: '08:00',
      endTime: '12:00',
      status: 'ACTIVE',
      slots: [
        { id: 1, slotNumber: 1, startTime: '08:00', endTime: '08:30', status: 'AVAILABLE', bookingRef: null },
      ],
    });

    const apptDoctorA = await Appointment.create({
      id: 8401,
      appointmentNo: 'DOCOWN1',
      patientId: patientA.id,
      doctorId: doctorA.id,
      specialtyId: specialty1.id,
      shiftId: shiftA1.id,
      slotIds: [1],
      appointmentDate: shiftA1.date,
      appointmentTime: '08:00',
      status: APPOINTMENT_STATUSES.CONFIRMED,
    });

    // Doctor B cannot reschedule Doctor A's appointment -> 404 (hides existence across doctors like fix-3)
    const resOtherResched = await apiRequest('PUT', `/appointments/reschedule/${apptDoctorA.id}`, {
      token: doctorBToken,
      body: { newShiftId: shiftA2.id, reason: 'Bac si khac doi ho' },
    });
    assert.equal(resOtherResched.status, 404);
    assert.equal(resOtherResched.body.error?.code, 'APPOINTMENT_NOT_FOUND');

    // Doctor B cannot cancel Doctor A's appointment -> 404
    const resOtherCancel = await apiRequest('PUT', `/appointments/cancel/${apptDoctorA.id}`, {
      token: doctorBToken,
      body: { reason: 'Bac si khac huy ho' },
    });
    assert.equal(resOtherCancel.status, 404);
    assert.equal(resOtherCancel.body.error?.code, 'APPOINTMENT_NOT_FOUND');

    // Doctor A can reschedule their OWN appointment -> 200
    const resOwnResched = await apiRequest('PUT', `/appointments/reschedule/${apptDoctorA.id}`, {
      token: doctorAToken,
      body: { newShiftId: shiftA2.id, reason: 'Bac si chinh chu doi lich' },
    });
    assert.equal(resOwnResched.status, 200);
    const newApptId = resOwnResched.body.data?.id;
    assert.ok(newApptId, 'Reschedule response must return new appointment id');

    // Doctor A can cancel their OWN appointment -> 200, and Doctor B calling cancel even on CANCELLED gets 404
    const resOwnCancel = await apiRequest('PUT', `/appointments/cancel/${newApptId}`, {
      token: doctorAToken,
      body: { reason: 'Bac si chinh chu huy lich' },
    });
    assert.equal(resOwnCancel.status, 200);

    const resOtherCancelCompleted = await apiRequest('PUT', `/appointments/cancel/${newApptId}`, {
      token: doctorBToken,
      body: { reason: 'Thu truy cap idempotent lich nguoi khac' },
    });
    assert.equal(resOtherCancelCompleted.status, 404);
    assert.equal(resOtherCancelCompleted.body.error?.code, 'APPOINTMENT_NOT_FOUND');
  });

  it('6. Voucher (1a, 1b, 1c): fail-closed actor check, named internal path, enable=false check, explicit IDs prevent UserVoucher.id==Voucher.id collision, deprecated positional warning', async () => {
    const futureExpiry = new Date(Date.now() + 14 * 24 * 60 * 60 * 1000);

    // Voucher A & Voucher B setup where UserVoucher #9200 (Voucher A) shares numeric id 9200 with Voucher B (id: 9200)!
    const voucherA = await Voucher.create({
      id: 9201,
      code: 'COLLIDE_A_9201',
      name: 'Voucher A Target',
      discountValue: 40000,
      type: 'SERVICE_TICKET',
      enable: true,
      expiryDate: futureExpiry,
    });
    const voucherB = await Voucher.create({
      id: 9200,
      code: 'COLLIDE_B_9200',
      name: 'Voucher B Colliding Template ID',
      discountValue: 75000,
      type: 'SERVICE_TICKET',
      enable: true,
      expiryDate: futureExpiry,
    });
    const disabledVoucher = await Voucher.create({
      id: 9250,
      code: 'DISABLED_V_9250',
      name: 'Disabled Voucher',
      discountValue: 50000,
      type: 'SERVICE_TICKET',
      enable: false,
      expiryDate: futureExpiry,
    });

    const uvA = await UserVoucher.create({
      id: 9200, // collides with voucherB.id!
      voucherId: voucherA.id,
      userId: patientA.id,
      voucherCode: voucherA.code,
      voucherName: voucherA.name,
      discountValue: voucherA.discountValue,
      type: voucherA.type,
      expiryDate: voucherA.expiryDate,
      used: false,
    });
    const uvB = await UserVoucher.create({
      id: 9299,
      voucherId: voucherB.id,
      userId: patientA.id,
      voucherCode: voucherB.code,
      voucherName: voucherB.name,
      discountValue: voucherB.discountValue,
      type: voucherB.type,
      expiryDate: voucherB.expiryDate,
      used: false,
    });
    const uvDisabled = await UserVoucher.create({
      id: 9251,
      voucherId: disabledVoucher.id,
      userId: patientA.id,
      voucherCode: disabledVoucher.code,
      voucherName: disabledVoucher.name,
      discountValue: disabledVoucher.discountValue,
      type: disabledVoucher.type,
      expiryDate: disabledVoucher.expiryDate,
      used: false,
    });
    const uvInternal = await UserVoucher.create({
      id: 9260,
      voucherId: voucherA.id,
      userId: patientA.id,
      voucherCode: voucherA.code,
      voucherName: voucherA.name,
      discountValue: voucherA.discountValue,
      type: voucherA.type,
      expiryDate: voucherA.expiryDate,
      used: false,
    });
    const uvDeprecated = await UserVoucher.create({
      id: 9261,
      voucherId: voucherA.id,
      userId: patientA.id,
      voucherCode: voucherA.code,
      voucherName: voucherA.name,
      discountValue: voucherA.discountValue,
      type: voucherA.type,
      expiryDate: voucherA.expiryDate,
      used: false,
    });

    // (1a) Fail-closed when actor is missing / invalid / non-staff role
    await assert.rejects(
      () => voucherService.useVoucher(null, { userVoucherId: uvA.id }, patientA.id),
      (err) => err?.statusCode === 403 && err?.code === 'FORBIDDEN_ROLE',
    );
    await assert.rejects(
      () => voucherService.useVoucher({}, { userVoucherId: uvA.id }, patientA.id),
      (err) => err?.statusCode === 403 && err?.code === 'FORBIDDEN_ROLE',
    );
    await assert.rejects(
      () => voucherService.useVoucher(patientA, { userVoucherId: uvA.id }, patientA.id),
      (err) => err?.statusCode === 403 && err?.code === 'FORBIDDEN_ROLE',
    );

    // Named internal path works with explicit target and records SYSTEM audit; rejects ambiguous dual IDs
    await assert.rejects(
      () => voucherService.useVoucherInternal({ userVoucherId: uvInternal.id, voucherId: voucherA.id, userId: patientA.id }),
      (err) => err?.statusCode === 400 && err?.code === 'INVALID_VOUCHER_TARGET',
    );
    const internalRedeemed = await voucherService.useVoucherInternal({
      userVoucherId: uvInternal.id,
      userId: patientA.id,
      reason: 'System test internal redemption',
    });
    assert.equal(internalRedeemed.used, true);
    const sysAudit = await AuditLog.findOne({ action: AUDIT_ACTIONS.VOUCHER_REDEEM, targetId: uvInternal.id }).lean();
    assert.equal(sysAudit?.actorId, 'SYSTEM');

    // (1b) Schema field `enable: false` blocks redemption with 400 VOUCHER_DISABLED
    const resDisabled = await apiRequest('POST', `/vouchers/${uvDisabled.id}/use?userId=${patientA.id}&userVoucherId=${uvDisabled.id}`, {
      token: receptionistToken,
    });
    assert.equal(resDisabled.status, 400);
    assert.equal(resDisabled.body.error?.code, 'VOUCHER_DISABLED');

    // (1c) ID collision: UserVoucher.id === 9200 (Voucher A) vs Voucher.id === 9200 (Voucher B) on SAME user
    // Passing explicit voucherId=9200 must redeem uvB (Voucher B) and NEVER touch uvA #9200!
    const resExplicitVoucher = await apiRequest('POST', `/vouchers/9200/use?userId=${patientA.id}&voucherId=9200`, {
      token: receptionistToken,
    });
    assert.equal(resExplicitVoucher.status, 200);
    assert.equal(resExplicitVoucher.body.data.id, uvB.id);
    assert.equal(resExplicitVoucher.body.data.voucherId, voucherB.id);
    assert.equal((await UserVoucher.findOne({ id: uvA.id }).lean()).used, false, 'uvA must NOT be touched when voucherId=9200');

    // Passing explicit userVoucherId=9200 must redeem uvA #9200 (Voucher A)
    const resExplicitUv = await apiRequest('POST', `/vouchers/9200/use?userId=${patientA.id}&userVoucherId=9200`, {
      token: receptionistToken,
    });
    assert.equal(resExplicitUv.status, 200);
    assert.equal(resExplicitUv.body.data.id, uvA.id);
    assert.equal(resExplicitUv.body.data.voucherId, voucherA.id);

    // Deprecated positional single-ID call still succeeds for backwards compatibility and logs DEPRECATED warning
    const warnCalls = [];
    const origWarn = logger.warn.bind(logger);
    logger.warn = (...warnArgs) => {
      warnCalls.push(warnArgs);
      return origWarn(...warnArgs);
    };
    try {
      const legacyResult = await voucherService.useVoucher(receptionist, uvDeprecated.id, patientA.id);
      assert.equal(legacyResult.used, true);
      assert.ok(
        warnCalls.some((args) => args.some((a) => typeof a === 'string' && a.includes('DEPRECATED'))),
        'Positional single-ID call must emit DEPRECATED warning log',
      );
    } finally {
      logger.warn = origWarn;
    }
  });

  it('7. Hermetic test environment (3): scrubs real secret env vars and blocks external fetch, http/https, OAuth & SMTP while keeping loopback working', async () => {
    assert.equal(process.env.NODE_ENV, 'test');
    assert.equal(process.env.SMTP_HOST, undefined);
    assert.equal(process.env.SMTP_USER, undefined);
    assert.equal(process.env.SMTP_PASS, undefined);
    assert.equal(process.env.GOOGLE_CLIENT_ID, undefined);
    assert.equal(process.env.FACEBOOK_CLIENT_ID, undefined);
    assert.equal(process.env.GEMINI_API_KEY_EVAL, undefined);
    assert.equal(process.env.ADMIN_BOOTSTRAP_SECRET, undefined);

    // Fake placeholders must be non-real deterministic test values
    assert.equal(process.env.VNP_TMN_CODE, 'HERMETIC_TMN_CODE');
    assert.equal(process.env.GEMINI_API_KEY, 'hermetic-dummy-gemini-key');

    // Deliberate external HTTP(S) fetch, http.request/get, https.request/get must be blocked while loopback works
    await assert.rejects(
      () => fetch('https://example.com/should-be-blocked'),
      (err) => err?.code === 'ERR_HERMETIC_NETWORK_BLOCKED',
    );
    assert.throws(
      () => https.request('https://oauth2.googleapis.com/token', { method: 'POST' }),
      (err) => err?.code === 'ERR_HERMETIC_NETWORK_BLOCKED',
    );
    assert.throws(
      () => https.get({ host: 'graph.facebook.com', path: '/v19.0/me' }),
      (err) => err?.code === 'ERR_HERMETIC_NETWORK_BLOCKED',
    );
    assert.throws(
      () => http.request('http://example.com/should-be-blocked'),
      (err) => err?.code === 'ERR_HERMETIC_NETWORK_BLOCKED',
    );
    assert.throws(
      () => http.get('http://example.com/should-be-blocked'),
      (err) => err?.code === 'ERR_HERMETIC_NETWORK_BLOCKED',
    );

    // Loopback http.get to 127.0.0.1 must continue to succeed cleanly
    const rootUrl = baseUrl.replace(/\/api$/, '/');
    const loopbackStatus = await new Promise((resolve, reject) => {
      const req = http.get(rootUrl, (res) => {
        res.resume();
        resolve(res.statusCode);
      });
      req.on('error', reject);
    });
    assert.equal(loopbackStatus, 200);

    // Deliberate OAuth2 Google callback branch (uses https.request) must be blocked by hermetic guard
    const prevGoogleClientId = process.env.GOOGLE_CLIENT_ID;
    process.env.GOOGLE_CLIENT_ID = 'hermetic-dummy-google-client-id';
    try {
      const rootBase = baseUrl.replace(/\/api$/, '');
      const authInitRes = await fetch(`${rootBase}/oauth2/authorization/google`, { redirect: 'manual' });
      assert.equal(authInitRes.status, 302);
      const authLocation = new URL(authInitRes.headers.get('location'));
      const signedState = authLocation.searchParams.get('state');
      const rawSetCookies = typeof authInitRes.headers.getSetCookie === 'function'
        ? authInitRes.headers.getSetCookie()
        : [authInitRes.headers.get('set-cookie')].filter(Boolean);
      const cookieHeader = rawSetCookies.map((c) => c.split(';')[0]).join('; ');

      const loggedErrors = [];
      const origLoggerError = logger.error.bind(logger);
      logger.error = (...errArgs) => {
        loggedErrors.push(errArgs);
        return origLoggerError(...errArgs);
      };
      let callbackRes;
      try {
        callbackRes = await fetch(
          `${rootBase}/oauth2/callback/google?code=dummy-auth-code&state=${encodeURIComponent(signedState)}`,
          {
            redirect: 'manual',
            headers: cookieHeader ? { Cookie: cookieHeader } : {},
          },
        );
      } finally {
        logger.error = origLoggerError;
      }
      assert.equal(callbackRes.status, 302);
      const callbackLocation = decodeURIComponent(callbackRes.headers.get('location') || '');
      assert.ok(
        loggedErrors.some((args) => args[0]?.errCode === 'ERR_HERMETIC_NETWORK_BLOCKED'),
        'Expected OAuth outbound https.request to be blocked cleanly by hermetic guard',
      );
      assert.equal(
        callbackLocation.includes('ERR_HERMETIC_NETWORK_BLOCKED'),
        false,
        `Internal error code must NOT leak into public redirect URL, got Location: ${callbackLocation}`,
      );
      assert.ok(
        callbackLocation.includes('Đăng nhập mạng xã hội thất bại'),
        `Expected safe generic OAuth failure message, got Location: ${callbackLocation}`,
      );
    } finally {
      if (prevGoogleClientId === undefined) delete process.env.GOOGLE_CLIENT_ID;
      else process.env.GOOGLE_CLIENT_ID = prevGoogleClientId;
    }

    // Deliberate nodemailer SMTP sendMail must be blocked
    const fakeTransport = nodemailer.createTransport({
      host: 'smtp.example.com',
      port: 587,
      auth: { user: 'real@example.com', pass: 'secret' },
    });
    await assert.rejects(
      () => fakeTransport.sendMail({ to: 'patient@example.com', subject: 'Blocked', text: 'Should fail' }),
      (err) => err?.code === 'ERR_HERMETIC_EMAIL_BLOCKED',
    );

    // Deliberate emailService.sendGenericEmail when SMTP env vars are populated in test must also be blocked
    process.env.SMTP_HOST = 'smtp.example.com';
    process.env.SMTP_USER = 'test-smtp-user';
    process.env.SMTP_PASS = 'test-smtp-pass';
    try {
      await assert.rejects(
        () => emailService.sendGenericEmail({ to: 'patient@example.com', subject: 'Blocked', text: 'Test' }),
        (err) => err?.code === 'ERR_HERMETIC_EMAIL_BLOCKED',
      );
    } finally {
      delete process.env.SMTP_HOST;
      delete process.env.SMTP_USER;
      delete process.env.SMTP_PASS;
    }
  });

  it('8. Deployment TRUST_PROXY (4): TRUST_PROXY=1 resolves client req.ip & separates rate limits; prod warns when X-Forwarded-For arrives with TRUST_PROXY=false', async () => {
    const cfgTrustOne = new ConfigService({ TRUST_PROXY: '1' });
    assert.equal(cfgTrustOne.trustProxy, 1);

    const proxyApp = express();
    proxyApp.set('trust proxy', cfgTrustOne.trustProxy);
    const perClientLimiter = createRateLimiter({ windowMs: 60000, max: 1 });
    proxyApp.get('/whoami', perClientLimiter, (req, res) => {
      res.json({ ip: req.ip });
    });

    const proxyServer = await new Promise((resolve) => {
      const s = proxyApp.listen(0, '127.0.0.1', () => resolve(s));
    });
    try {
      const port = proxyServer.address().port;
      const url = `http://127.0.0.1:${port}/whoami`;

      const resClientA1 = await fetch(url, {
        headers: { 'X-Forwarded-For': '198.51.100.42', 'x-test-rate-limit': '1' },
      });
      assert.equal(resClientA1.status, 200);
      assert.equal((await resClientA1.json()).ip, '198.51.100.42');

      const resClientB1 = await fetch(url, {
        headers: { 'X-Forwarded-For': '203.0.113.9', 'x-test-rate-limit': '1' },
      });
      assert.equal(resClientB1.status, 200);
      assert.equal((await resClientB1.json()).ip, '203.0.113.9');

      // Second request from 198.51.100.42 hits limiter separately from 203.0.113.9
      const resClientA2 = await fetch(url, {
        headers: { 'X-Forwarded-For': '198.51.100.42', 'x-test-rate-limit': '1' },
      });
      assert.equal(resClientA2.status, 429);
    } finally {
      await new Promise((resolve) => proxyServer.close(resolve));
    }

    // Production warning when X-Forwarded-For arrives while main app has TRUST_PROXY=false
    const warnCalls = [];
    const origWarn = logger.warn.bind(logger);
    const savedNodeEnv = process.env.NODE_ENV;
    logger.warn = (...warnArgs) => {
      warnCalls.push(warnArgs);
      return origWarn(...warnArgs);
    };
    app.locals.__resetUntrustedProxyWarning();
    process.env.NODE_ENV = 'production';
    try {
      await apiRequest('GET', '/', {
        headers: { 'X-Forwarded-For': '198.51.100.55' },
      });
      const hitWarn = warnCalls.find((args) =>
        args.some((a) => typeof a === 'object' && a?.event === 'X_FORWARDED_FOR_WITH_TRUST_PROXY_OFF'),
      );
      assert.ok(hitWarn, 'Production mode with TRUST_PROXY=false and X-Forwarded-For must emit warning');
    } finally {
      process.env.NODE_ENV = savedNodeEnv;
      logger.warn = origWarn;
    }
  });

  it('9. Test DB isolation: hermetic bootstrap assigns distinct MONGO_URI DB names per test file and never collides', () => {
    const {
      deriveIsolatedTestDbName,
      applyIsolatedTestDbEnv,
    } = require('../src/config/testHermetic');

    // (a) Every test file in tests/*.test.js yields a unique <= 58 char DB name
    const testFiles = fs.readdirSync(__dirname).filter((f) => f.endsWith('.test.js')).sort();
    const derivedNames = testFiles.map((f) => deriveIsolatedTestDbName(path.join(__dirname, f)));
    assert.equal(new Set(derivedNames).size, testFiles.length, 'Every test file must map to a unique DB name');
    for (const dbName of derivedNames) {
      assert.ok(dbName.length <= 63, `DB name exceeds MongoDB 63-byte limit: ${dbName}`);
    }

    // (b) Even with shared MONGO_URI / MONGO_TEST_URI from CI, two test files never share the same DB name
    const envFileA = {
      MONGO_URI: 'mongodb://127.0.0.1:27017/clinic_ci_test',
      MONGO_TEST_URI: 'mongodb://127.0.0.1:27017/shared_test_db',
    };
    const envFileB = {
      MONGO_URI: 'mongodb://127.0.0.1:27017/clinic_ci_test',
      MONGO_TEST_URI: 'mongodb://127.0.0.1:27017/shared_test_db',
    };
    const resA = applyIsolatedTestDbEnv(path.join(__dirname, 'alpha-sample.test.js'), envFileA);
    const resB = applyIsolatedTestDbEnv(path.join(__dirname, 'beta-sample.test.js'), envFileB);
    assert.ok(resA && resB);
    assert.notEqual(resA.dbName, resB.dbName);
    assert.notEqual(envFileA.MONGO_URI, envFileB.MONGO_URI);
    assert.notEqual(envFileA.MONGO_TEST_URI, envFileB.MONGO_TEST_URI);

    // (c) Current test process preloaded by hermetic.setup.js got its own isolated MONGO_URI matching this file
    const expectedSelfDb = deriveIsolatedTestDbName(__filename);
    const mongoUriBase = String(process.env.MONGO_URI || '').split('?')[0];
    assert.ok(
      mongoUriBase.endsWith(`/${expectedSelfDb}`),
      `Expected process.env.MONGO_URI path to end with /${expectedSelfDb}, got ${process.env.MONGO_URI}`,
    );

    // (d) Replica set query parameters (e.g., ?replicaSet=rs0 in CI) are preserved after DB isolation
    const envReplica = {
      MONGO_URI: 'mongodb://127.0.0.1:27017/clinic_ci_test?replicaSet=rs0',
    };
    const resReplica = applyIsolatedTestDbEnv(path.join(__dirname, 'replica-sample.test.js'), envReplica);
    assert.ok(resReplica);
    assert.equal(
      envReplica.MONGO_URI,
      `mongodb://127.0.0.1:27017/${resReplica.dbName}?replicaSet=rs0`,
    );
  });
});
