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
});
