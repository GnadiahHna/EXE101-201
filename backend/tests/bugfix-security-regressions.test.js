const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const mongoose = require('mongoose');
const bcrypt = require('bcryptjs');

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
const { signAccessToken } = require('../src/utils/jwt');
const { ROLES, APPOINTMENT_STATUSES, FEEDBACK_STATUSES } = require('../src/constants/enums');
const {
  User,
  Specialty,
  DoctorShift,
  Appointment,
  Feedback,
  Voucher,
  UserVoucher,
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

  it('5. Security (iv): Doctor can only cancel/reschedule own appointments; targeting another doctor appointment returns 403', async () => {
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

    // Doctor B cannot reschedule Doctor A's appointment -> 403
    const resOtherResched = await apiRequest('PUT', `/appointments/reschedule/${apptDoctorA.id}`, {
      token: doctorBToken,
      body: { newShiftId: shiftA2.id, reason: 'Bac si khac doi ho' },
    });
    assert.equal(resOtherResched.status, 403);
    assert.equal(resOtherResched.body.error?.code, 'FORBIDDEN_DOCTOR_APPOINTMENT');

    // Doctor B cannot cancel Doctor A's appointment -> 403
    const resOtherCancel = await apiRequest('PUT', `/appointments/cancel/${apptDoctorA.id}`, {
      token: doctorBToken,
      body: { reason: 'Bac si khac huy ho' },
    });
    assert.equal(resOtherCancel.status, 403);
    assert.equal(resOtherCancel.body.error?.code, 'FORBIDDEN_DOCTOR_APPOINTMENT');

    // Doctor A can reschedule their OWN appointment -> 200
    const resOwnResched = await apiRequest('PUT', `/appointments/reschedule/${apptDoctorA.id}`, {
      token: doctorAToken,
      body: { newShiftId: shiftA2.id, reason: 'Bac si chinh chu doi lich' },
    });
    assert.equal(resOwnResched.status, 200);
    const newApptId = resOwnResched.body.data?.id;
    assert.ok(newApptId, 'Reschedule response must return new appointment id');

    // Doctor A can cancel their OWN appointment -> 200, and Doctor B calling cancel even on CANCELLED gets 403
    const resOwnCancel = await apiRequest('PUT', `/appointments/cancel/${newApptId}`, {
      token: doctorAToken,
      body: { reason: 'Bac si chinh chu huy lich' },
    });
    assert.equal(resOwnCancel.status, 200);

    const resOtherCancelCompleted = await apiRequest('PUT', `/appointments/cancel/${newApptId}`, {
      token: doctorBToken,
      body: { reason: 'Thu truy cap idempotent lich nguoi khac' },
    });
    assert.equal(resOtherCancelCompleted.status, 403);
  });
});
