const { describe, it, before, after, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const mongoose = require('mongoose');
const bcrypt = require('bcryptjs');

process.env.NODE_ENV = 'test';
if (!process.env.JWT_SECRET) {
  process.env.JWT_SECRET = 'checkin_qr_' + 'unit_test_secret_value';
}
const TEST_DB_URI =
  process.env.MONGO_TEST_URI || 'mongodb://127.0.0.1:27017/clinic_booking_test_checkin_qr';

const app = require('../src/app');
const {
  User,
  Specialty,
  DoctorShift,
  Appointment,
  AuditLog,
} = require('../src/models');
const { ROLES, APPOINTMENT_STATUSES, AUDIT_ACTIONS } = require('../src/constants/enums');
const { signAccessToken } = require('../src/utils/jwt');
const { setClock, createFakeClock, RealClock } = require('../src/services/clock.service');
const {
  CHECKIN_QR_TTL_SECONDS,
  signCheckinToken,
  verifyCheckinToken,
} = require('../src/services/checkinQrToken.service');

let server;
let baseUrl;

let patient1;
let patient1Token;
let patient2;
let patient2Token;
let doctor1;
let doctor1Token;
let receptionist1;
let receptionist1Token;
let specialty1;
let activeShift;
let nextApptId = 4000;

function makeAccessToken(user) {
  return signAccessToken({
    id: user.id,
    userId: user.id,
    sub: String(user.id),
    userType: user.userType,
    email: user.email,
  });
}

async function apiRequest(method, path, { token, body, headers: extraHeaders = {} } = {}) {
  const headers = { ...extraHeaders };
  if (token) headers.Authorization = `Bearer ${token}`;
  if (body !== undefined) headers['Content-Type'] = 'application/json';

  const res = await fetch(`${baseUrl}${path}`, {
    method,
    headers,
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });

  const json = await res.json().catch(() => ({}));
  return { status: res.status, headers: res.headers, body: json };
}

function twoPatientsFixture() {
  return [
    {
      id: 1001,
      fullName: 'Nguyễn Văn An',
      gender: 'Male',
      phoneNumber: '0901112233',
      dob: '1992-03-10',
      relationship: 'SELF',
    },
    {
      id: 1002,
      fullName: 'Nguyễn Thị Bình',
      gender: 'Female',
      phoneNumber: '0904445566',
      dob: '2018-07-15',
      relationship: 'CHILD',
    },
  ];
}

async function createSampleAppointment(overrides = {}) {
  nextApptId += 1;
  const id = overrides.id ?? nextApptId;
  return Appointment.create({
    id,
    appointmentNo: `QRCHK${id}`,
    patientId: patient1.id,
    doctorId: doctor1.id,
    specialtyId: specialty1.id,
    shiftId: activeShift.id,
    slotIds: [1, 2],
    appointmentDate: '2026-12-16',
    appointmentTime: '09:00',
    type: 'OFFLINE',
    status: APPOINTMENT_STATUSES.CONFIRMED,
    patients: twoPatientsFixture(),
    ...overrides,
  });
}

describe('Signed Per-Patient Check-in QR (Unit + Integration + Concurrency)', () => {
  before(async () => {
    if (mongoose.connection.readyState === 0) {
      await mongoose.connect(TEST_DB_URI);
    }
    await mongoose.connection.dropDatabase();

    const hashedPassword = await bcrypt.hash('Test@123456', 10);

    specialty1 = await Specialty.create({
      id: 10,
      name: 'Nội tổng quát',
      isEnable: true,
    });

    patient1 = await User.create({
      id: 101,
      fullName: 'Chủ lịch 101',
      email: 'patient101_qr@test.com',
      phoneNumber: '0901112233',
      password: hashedPassword,
      userType: ROLES.PATIENT,
      isEnable: true,
    });
    patient1Token = makeAccessToken(patient1);

    patient2 = await User.create({
      id: 102,
      fullName: 'Người dùng khác 102',
      email: 'patient102_qr@test.com',
      phoneNumber: '0909998877',
      password: hashedPassword,
      userType: ROLES.PATIENT,
      isEnable: true,
    });
    patient2Token = makeAccessToken(patient2);

    doctor1 = await User.create({
      id: 201,
      fullName: 'BS. Trần Minh',
      email: 'doctor201_qr@test.com',
      password: hashedPassword,
      userType: ROLES.DOCTOR,
      isEnable: true,
    });
    doctor1Token = makeAccessToken(doctor1);

    receptionist1 = await User.create({
      id: 301,
      fullName: 'Lễ tân Mai',
      email: 'recep301_qr@test.com',
      password: hashedPassword,
      userType: ROLES.RECEPTIONIST,
      isEnable: true,
    });
    receptionist1Token = makeAccessToken(receptionist1);

    activeShift = await DoctorShift.create({
      id: 501,
      doctorId: doctor1.id,
      date: '2026-12-16',
      shift: 'MORNING',
      startTime: '08:00',
      endTime: '12:00',
      status: 'ACTIVE',
      slots: [
        { id: 1, slotNumber: 1, startTime: '09:00', endTime: '09:20', status: 'BOOKED' },
        { id: 2, slotNumber: 2, startTime: '09:20', endTime: '09:40', status: 'BOOKED' },
      ],
    });

    await new Promise((resolve) => {
      server = app.listen(0, () => {
        const port = server.address().port;
        baseUrl = `http://127.0.0.1:${port}/api`;
        resolve();
      });
    });
  });

  after(async () => {
    setClock(new RealClock());
    if (server) {
      await new Promise((resolve) => server.close(resolve));
    }
    if (mongoose.connection.readyState !== 0) {
      await mongoose.connection.dropDatabase();
      await mongoose.disconnect();
    }
  });

  beforeEach(async () => {
    // 2026-12-16 08:30 GMT+7 = 01:30 UTC (inside check-in window for 09:00 slot)
    setClock(createFakeClock('2026-12-16T01:30:00.000Z'));
    await Appointment.deleteMany({});
    await AuditLog.deleteMany({});
  });

  it('Unit: signs zero-PII HKDF token, verifies, caps at shiftEnd, and rejects tamper/wrong secret/expiry(410)', () => {
    const signed = signCheckinToken({
      appointmentId: '656f1234567890abcdef1234',
      patientIndex: 0,
    });
    const parts = signed.token.split('.');
    assert.equal(parts.length, 3);
    assert.equal(parts[0], 'v1');

    const decodedJson = JSON.parse(Buffer.from(parts[1], 'base64url').toString('utf8'));
    assert.deepEqual(Object.keys(decodedJson).sort(), ['a', 'e', 'p']);
    assert.equal(decodedJson.a, '656f1234567890abcdef1234');
    assert.equal(decodedJson.p, 0);
    assert.equal(decodedJson.fullName, undefined);
    assert.equal(decodedJson.phoneNumber, undefined);

    const verified = verifyCheckinToken(signed.token);
    assert.equal(verified.appointmentId, '656f1234567890abcdef1234');
    assert.equal(verified.patientIndex, 0);

    // Tamper patientIndex 0 -> 1 inside payload without changing signature
    const tamperedPersonPayload = Buffer.from(
      JSON.stringify({ a: decodedJson.a, p: 1, e: decodedJson.e }),
      'utf8',
    ).toString('base64url');
    assert.throws(
      () => verifyCheckinToken(`v1.${tamperedPersonPayload}.${parts[2]}`),
      (err) => err.statusCode === 400 && err.code === 'TOKEN_INVALID',
    );

    // Wrong signing secret
    assert.throws(
      () => verifyCheckinToken(signed.token, { secret: 'different_' + 'secret_value' }),
      (err) => err.statusCode === 400 && err.code === 'TOKEN_INVALID',
    );

    // Over 512 chars must reject cleanly without echoing token
    const oversized = `${'x'.repeat(513)}`;
    assert.throws(
      () => verifyCheckinToken(oversized),
      (err) =>
        err.statusCode === 400 &&
        err.code === 'TOKEN_INVALID' &&
        !err.message.includes('xxxxx'),
    );

    // Expired via FakeClock (+16 minutes) -> 410 TOKEN_EXPIRED (never 401)
    setClock(createFakeClock('2026-12-16T01:46:00.000Z'));
    assert.throws(
      () => verifyCheckinToken(signed.token),
      (err) => err.statusCode === 410 && err.code === 'TOKEN_EXPIRED',
    );

    // Shift-end cap
    setClock(createFakeClock('2026-12-16T04:55:00.000Z')); // 11:55 GMT+7
    const shiftEndSec = Math.floor(new Date('2026-12-16T05:00:00.000Z').getTime() / 1000); // 12:00 GMT+7
    const capped = signCheckinToken({
      appointmentId: '656f1234567890abcdef1234',
      patientIndex: 0,
      maxExpiresAtSec: shiftEndSec,
      ttlSeconds: CHECKIN_QR_TTL_SECONDS,
    });
    assert.equal(capped.exp, shiftEndSec);
    assert.equal(capped.expiresInSeconds, 300);

    // At/after shift end -> 409 CHECKIN_WINDOW_CLOSED
    setClock(createFakeClock('2026-12-16T05:00:00.000Z'));
    assert.throws(
      () =>
        signCheckinToken({
          appointmentId: '656f1234567890abcdef1234',
          patientIndex: 0,
          maxExpiresAtSec: shiftEndSec,
        }),
      (err) => err.statusCode === 409 && err.code === 'CHECKIN_WINDOW_CLOSED',
    );
  });

  it('Issue API: enforces Cache-Control no-store, IDOR 404, role 403, patientIndex validation, Decision B dates & statuses', async () => {
    const apptToday = await createSampleAppointment();

    // Valid issue on CONFIRMED today
    const okRes = await apiRequest(
      'GET',
      `/appointments/${apptToday.id}/patients/0/checkin-token`,
      { token: patient1Token },
    );
    assert.equal(okRes.status, 200);
    assert.match(okRes.headers.get('cache-control') || '', /no-store/i);
    assert.ok(okRes.body.data.token.startsWith('v1.'));
    assert.equal(okRes.body.data.patientIndex, 0);

    // IDOR: other patient -> 404
    const idorRes = await apiRequest(
      'GET',
      `/appointments/${apptToday.id}/patients/0/checkin-token`,
      { token: patient2Token },
    );
    assert.equal(idorRes.status, 404);

    // Non-patient role -> 403
    const staffRes = await apiRequest(
      'GET',
      `/appointments/${apptToday.id}/patients/0/checkin-token`,
      { token: receptionist1Token },
    );
    assert.equal(staffRes.status, 403);

    // Invalid / out-of-range patientIndex -> 400 INVALID_PATIENT_INDEX
    for (const badIndex of ['-1', 'abc', '1.5', '01', '2', '99']) {
      const badRes = await apiRequest(
        'GET',
        `/appointments/${apptToday.id}/patients/${badIndex}/checkin-token`,
        { token: patient1Token },
      );
      assert.equal(badRes.status, 400, `Expected 400 for badIndex=${badIndex}`);
      assert.equal(badRes.body.error.code, 'INVALID_PATIENT_INDEX');
    }

    // Decision B future date -> 409 CHECKIN_NOT_YET_OPEN
    const futureAppt = await createSampleAppointment({ appointmentDate: '2026-12-20' });
    const futureRes = await apiRequest(
      'GET',
      `/appointments/${futureAppt.id}/patients/0/checkin-token`,
      { token: patient1Token },
    );
    assert.equal(futureRes.status, 409);
    assert.equal(futureRes.body.error.code, 'CHECKIN_NOT_YET_OPEN');

    // Decision B past date -> 409 CHECKIN_WINDOW_CLOSED
    const pastAppt = await createSampleAppointment({ appointmentDate: '2026-12-10' });
    const pastRes = await apiRequest(
      'GET',
      `/appointments/${pastAppt.id}/patients/0/checkin-token`,
      { token: patient1Token },
    );
    assert.equal(pastRes.status, 409);
    assert.equal(pastRes.body.error.code, 'CHECKIN_WINDOW_CLOSED');

    // Past shift end today -> 409 CHECKIN_WINDOW_CLOSED
    setClock(createFakeClock('2026-12-16T05:05:00.000Z')); // 12:05 GMT+7
    const afterShiftRes = await apiRequest(
      'GET',
      `/appointments/${apptToday.id}/patients/0/checkin-token`,
      { token: patient1Token },
    );
    assert.equal(afterShiftRes.status, 409);
    assert.equal(afterShiftRes.body.error.code, 'CHECKIN_WINDOW_CLOSED');
    setClock(createFakeClock('2026-12-16T01:30:00.000Z'));

    // Blocked statuses
    const blockedStatuses = [
      APPOINTMENT_STATUSES.PENDING_PAYMENT,
      APPOINTMENT_STATUSES.PENDING_CONFIRMATION,
      APPOINTMENT_STATUSES.IN_PROGRESS,
      APPOINTMENT_STATUSES.COMPLETED,
      APPOINTMENT_STATUSES.CANCELLED,
      APPOINTMENT_STATUSES.EXPIRED,
      APPOINTMENT_STATUSES.NO_SHOW,
      APPOINTMENT_STATUSES.RESCHEDULED,
    ];
    for (const status of blockedStatuses) {
      const blockedAppt = await createSampleAppointment({ status });
      const res = await apiRequest(
        'GET',
        `/appointments/${blockedAppt.id}/patients/0/checkin-token`,
        { token: patient1Token },
      );
      assert.equal(res.status, 409, `Expected 409 for blocked status ${status}`);
      assert.equal(res.body.error.code, 'INVALID_STATE');
    }

    // ONLINE appointments must not use counter QR check-in (issue or scan)
    const onlineAppt = await createSampleAppointment({ type: 'ONLINE' });
    const onlineIssueRes = await apiRequest(
      'GET',
      `/appointments/${onlineAppt.id}/patients/0/checkin-token`,
      { token: patient1Token },
    );
    assert.equal(onlineIssueRes.status, 409);
    assert.equal(onlineIssueRes.body.error.code, 'ONLINE_APPOINTMENT_NO_QR');

    const forgedOnlineToken = signCheckinToken({
      appointmentId: String(onlineAppt._id),
      patientIndex: 0,
    }).token;
    const onlineScanRes = await apiRequest('POST', '/appointments/checkin/scan', {
      token: receptionist1Token,
      body: { token: forgedOnlineToken },
    });
    assert.equal(onlineScanRes.status, 409);
    assert.equal(onlineScanRes.body.error.code, 'ONLINE_APPOINTMENT_NO_QR');

    const manual = await apiRequest('PUT', `/appointments/checkin/${onlineAppt.id}`, {
      token: receptionist1Token,
      body: { patientIndex: 0, verificationType: 'ID_CARD' },
    });
    assert.equal(manual.status, 409);
    assert.equal(manual.body.error.code, 'IN_PERSON_ONLY');
  });

  it('Scan API: checks in per-patient sequentially, transitions once, keeps 1 AuditLog without token, and handles idempotency', async () => {
    const appt = await createSampleAppointment();

    const issue0 = await apiRequest('GET', `/appointments/${appt.id}/patients/0/checkin-token`, {
      token: patient1Token,
    });
    const issue1 = await apiRequest('GET', `/appointments/${appt.id}/patients/1/checkin-token`, {
      token: patient1Token,
    });
    const token0 = issue0.body.data.token;
    const token1 = issue1.body.data.token;

    // Patient/Doctor cannot scan -> 403
    const forbidRes = await apiRequest('POST', '/appointments/checkin/scan', {
      token: patient1Token,
      body: { token: token0 },
    });
    assert.equal(forbidRes.status, 403);

    const docForbidRes = await apiRequest('POST', '/appointments/checkin/scan', {
      token: doctor1Token,
      body: { token: token0 },
    });
    assert.equal(docForbidRes.status, 403);

    // Cross-appointment tamper: take payload signed for appt2 and verify it cannot mutate appt
    const appt2 = await createSampleAppointment();
    const otherSigned = signCheckinToken({
      appointmentId: String(appt2._id),
      patientIndex: 0,
    });
    const appt2TokenParts = otherSigned.token.split('.');
    const mixedToken = `${appt2TokenParts[0]}.${issue0.body.data.token.split('.')[1]}.${appt2TokenParts[2]}`;
    const tamperRes = await apiRequest('POST', '/appointments/checkin/scan', {
      token: receptionist1Token,
      body: { token: mixedToken },
    });
    assert.equal(tamperRes.status, 400);
    assert.equal(tamperRes.body.error.code, 'TOKEN_INVALID');

    // Scan person 0
    const scan0 = await apiRequest('POST', '/appointments/checkin/scan', {
      token: receptionist1Token,
      body: { token: token0 },
    });
    assert.equal(scan0.status, 200);
    assert.equal(scan0.body.data.alreadyCheckedIn, false);
    assert.equal(scan0.body.data.patientIndex, 0);
    assert.equal(scan0.body.data.patientName, 'Nguyễn Văn An');
    assert.equal(scan0.body.data.checkedInCount, 1);
    assert.equal(scan0.body.data.totalPatients, 2);
    assert.equal(scan0.body.data.doctorName, 'BS. Trần Minh');
    assert.equal(scan0.body.data.specialtyName, 'Nội tổng quát');
    assert.equal(scan0.body.data.appointment.status, APPOINTMENT_STATUSES.CHECKED_IN);
    assert.ok(scan0.body.data.appointment.patients[0].checkedInAt);
    assert.equal(scan0.body.data.appointment.patients[0].checkInMethod, 'QR');
    assert.equal(scan0.body.data.appointment.patients[1].checkedInAt, null);

    // Already checked-in person 0 cannot be re-issued QR token
    const reissue0 = await apiRequest('GET', `/appointments/${appt.id}/patients/0/checkin-token`, {
      token: patient1Token,
    });
    assert.equal(reissue0.status, 409);
    assert.equal(reissue0.body.error.code, 'ALREADY_CHECKED_IN');

    // Unchecked person 1 on CHECKED_IN appointment STILL gets token & scans cleanly
    const issue1WhileCheckedIn = await apiRequest(
      'GET',
      `/appointments/${appt.id}/patients/1/checkin-token`,
      { token: patient1Token },
    );
    assert.equal(issue1WhileCheckedIn.status, 200);

    // Repeat scan of person 0 -> idempotent, NO new AuditLog
    const repeatScan0 = await apiRequest('POST', '/appointments/checkin/scan', {
      token: receptionist1Token,
      body: { token: token0 },
    });
    assert.equal(repeatScan0.status, 200);
    assert.equal(repeatScan0.body.data.alreadyCheckedIn, true);
    assert.equal(repeatScan0.body.data.checkedInCount, 1);

    // Scan person 1 -> checkedInCount 2/2
    const scan1 = await apiRequest('POST', '/appointments/checkin/scan', {
      token: receptionist1Token,
      body: { token: token1 },
    });
    assert.equal(scan1.status, 200);
    assert.equal(scan1.body.data.alreadyCheckedIn, false);
    assert.equal(scan1.body.data.checkedInCount, 2);

    const logs = await AuditLog.find({ targetId: String(appt.id), action: AUDIT_ACTIONS.CHECKIN }).lean();
    assert.equal(logs.length, 2);
    assert.equal(typeof logs[0].changes.after.checkedInAt, 'string');
    const serializedLogs = JSON.stringify(logs);
    assert.equal(serializedLogs.includes(token0), false);
    assert.equal(serializedLogs.includes(token1), false);
  });

  it('Scan API: blocks post-issue cancellation and enforces 410 expiry + check-in time window', async () => {
    const appt = await createSampleAppointment();
    const issue0 = await apiRequest('GET', `/appointments/${appt.id}/patients/0/checkin-token`, {
      token: patient1Token,
    });
    const token0 = issue0.body.data.token;

    // Cancellation after token was issued must block scan
    await Appointment.updateOne(
      { _id: appt._id },
      { $set: { status: APPOINTMENT_STATUSES.CANCELLED } },
    );
    const cancelledScan = await apiRequest('POST', '/appointments/checkin/scan', {
      token: receptionist1Token,
      body: { token: token0 },
    });
    assert.equal(cancelledScan.status, 409);
    assert.equal(cancelledScan.body.error.code, 'INVALID_STATE');

    // Restore CONFIRMED, move time before early window (07:30 GMT+7 -> 00:30 UTC)
    await Appointment.updateOne(
      { _id: appt._id },
      { $set: { status: APPOINTMENT_STATUSES.CONFIRMED } },
    );
    setClock(createFakeClock('2026-12-16T00:30:00.000Z'));
    const earlyToken = signCheckinToken({ appointmentId: String(appt._id), patientIndex: 0 }).token;
    const earlyScan = await apiRequest('POST', '/appointments/checkin/scan', {
      token: receptionist1Token,
      body: { token: earlyToken },
    });
    assert.equal(earlyScan.status, 409);
    assert.equal(earlyScan.body.error.code, 'CHECKIN_TOO_EARLY');

    // Expired token -> 410 TOKEN_EXPIRED
    setClock(createFakeClock('2026-12-16T02:00:00.000Z'));
    const expiredScan = await apiRequest('POST', '/appointments/checkin/scan', {
      token: receptionist1Token,
      body: { token: token0 },
    });
    assert.equal(expiredScan.status, 410);
    assert.equal(expiredScan.body.error.code, 'TOKEN_EXPIRED');
  });

  it('Concurrency: simultaneous scans of 2 different patients vs 1 identical patient maintain single state transition & exact AuditLogs', async () => {
    // Case 1: 2 different patients concurrently
    const apptTwo = await createSampleAppointment();
    const t0 = signCheckinToken({ appointmentId: String(apptTwo._id), patientIndex: 0 }).token;
    const t1 = signCheckinToken({ appointmentId: String(apptTwo._id), patientIndex: 1 }).token;

    const [res0, res1] = await Promise.all([
      apiRequest('POST', '/appointments/checkin/scan', {
        token: receptionist1Token,
        body: { token: t0 },
      }),
      apiRequest('POST', '/appointments/checkin/scan', {
        token: receptionist1Token,
        body: { token: t1 },
      }),
    ]);

    assert.equal(res0.status, 200);
    assert.equal(res1.status, 200);
    assert.equal(res0.body.data.alreadyCheckedIn, false);
    assert.equal(res1.body.data.alreadyCheckedIn, false);

    const dbTwo = await Appointment.findById(apptTwo._id).lean();
    assert.equal(dbTwo.status, APPOINTMENT_STATUSES.CHECKED_IN);
    assert.ok(dbTwo.patients[0].checkedInAt);
    assert.ok(dbTwo.patients[1].checkedInAt);

    const logsTwo = await AuditLog.find({ targetId: String(apptTwo.id), action: AUDIT_ACTIONS.CHECKIN }).lean();
    assert.equal(logsTwo.length, 2);

    // Case 2: 2 concurrent scans of the SAME patient
    const apptSame = await createSampleAppointment();
    const tSame = signCheckinToken({ appointmentId: String(apptSame._id), patientIndex: 0 }).token;

    const [sameA, sameB] = await Promise.all([
      apiRequest('POST', '/appointments/checkin/scan', {
        token: receptionist1Token,
        body: { token: tSame },
      }),
      apiRequest('POST', '/appointments/checkin/scan', {
        token: receptionist1Token,
        body: { token: tSame },
      }),
    ]);

    assert.equal(sameA.status, 200);
    assert.equal(sameB.status, 200);
    const newlyChecked = [sameA.body.data.alreadyCheckedIn, sameB.body.data.alreadyCheckedIn].filter(
      (v) => v === false,
    );
    const idempotentHits = [sameA.body.data.alreadyCheckedIn, sameB.body.data.alreadyCheckedIn].filter(
      (v) => v === true,
    );
    assert.equal(newlyChecked.length, 1);
    assert.equal(idempotentHits.length, 1);

    const logsSame = await AuditLog.find({ targetId: String(apptSame.id), action: AUDIT_ACTIONS.CHECKIN }).lean();
    assert.equal(logsSame.length, 1);
  });

  it('Legacy empty patients[]: allows patientIndex=0 only, initializes concurrently once with User name & 1 AuditLog', async () => {
    const legacyAppt = await createSampleAppointment({ patients: [], slotIds: [1] });

    // patientIndex=1 must return 400 INVALID_PATIENT_INDEX
    const badIssue = await apiRequest(
      'GET',
      `/appointments/${legacyAppt.id}/patients/1/checkin-token`,
      { token: patient1Token },
    );
    assert.equal(badIssue.status, 400);
    assert.equal(badIssue.body.error.code, 'INVALID_PATIENT_INDEX');

    const issue0 = await apiRequest(
      'GET',
      `/appointments/${legacyAppt.id}/patients/0/checkin-token`,
      { token: patient1Token },
    );
    assert.equal(issue0.status, 200);
    assert.equal(issue0.body.data.patientName, 'Chủ lịch 101');

    const [scanA, scanB] = await Promise.all([
      apiRequest('POST', '/appointments/checkin/scan', {
        token: receptionist1Token,
        body: { token: issue0.body.data.token },
      }),
      apiRequest('POST', '/appointments/checkin/scan', {
        token: receptionist1Token,
        body: { token: issue0.body.data.token },
      }),
    ]);
    assert.equal(scanA.status, 200);
    assert.equal(scanB.status, 200);
    const legacyNewly = [scanA.body.data.alreadyCheckedIn, scanB.body.data.alreadyCheckedIn].filter(
      (v) => v === false,
    );
    const legacyRepeat = [scanA.body.data.alreadyCheckedIn, scanB.body.data.alreadyCheckedIn].filter(
      (v) => v === true,
    );
    assert.equal(legacyNewly.length, 1);
    assert.equal(legacyRepeat.length, 1);

    const dbLegacy = await Appointment.findById(legacyAppt._id).lean();
    assert.equal(dbLegacy.patients.length, 1);
    assert.equal(dbLegacy.patients[0].fullName, 'Chủ lịch 101');
    assert.ok(dbLegacy.patients[0].checkedInAt);

    const logsLegacy = await AuditLog.find({
      targetId: String(legacyAppt.id),
      action: AUDIT_ACTIONS.CHECKIN,
    }).lean();
    assert.equal(logsLegacy.length, 1);
  });

  it('Manual per-patient check-in: supports late arrival during IN_PROGRESS with verificationType, no duplicate AuditLog on QR scan', async () => {
    const appt = await createSampleAppointment({
      status: APPOINTMENT_STATUSES.IN_PROGRESS,
      checkedIn: true,
      patients: [
        {
          ...twoPatientsFixture()[0],
          checkedInAt: new Date('2026-12-16T01:15:00.000Z'),
          checkedInBy: receptionist1.id,
          checkInMethod: 'QR',
        },
        twoPatientsFixture()[1],
      ],
    });

    const manualRes = await apiRequest('PUT', `/appointments/checkin/${appt.id}`, {
      token: receptionist1Token,
      body: { patientIndex: 1, verificationType: 'ID_CARD' },
    });
    assert.equal(manualRes.status, 200);
    assert.equal(manualRes.body.data.alreadyCheckedIn, false);
    assert.equal(manualRes.body.data.checkInMethod, 'MANUAL');
    assert.equal(manualRes.body.data.checkedInCount, 2);
    assert.equal(manualRes.body.data.totalPatients, 2);
    assert.equal(manualRes.body.data.appointment.status, APPOINTMENT_STATUSES.IN_PROGRESS);
    assert.equal(manualRes.body.data.appointment.patients[1].checkInMethod, 'MANUAL');
    assert.equal(manualRes.body.data.appointment.patients[1].verificationType, 'ID_CARD');

    const logs = await AuditLog.find({ targetId: String(appt.id), action: AUDIT_ACTIONS.CHECKIN }).lean();
    assert.equal(logs.length, 1);
    assert.equal(logs[0].changes.after.verificationType, 'ID_CARD');
    assert.equal(logs[0].changes.after.checkInMethod, 'MANUAL');

    // Confirmed appointment checked in manually for person 0 -> repeat QR scan creates 0 extra audit logs
    const appt2 = await createSampleAppointment();
    const issue0 = await apiRequest('GET', `/appointments/${appt2.id}/patients/0/checkin-token`, {
      token: patient1Token,
    });
    // PHONE_LAST4 must not be bypassed when identityVerified=true
    const bypassAttempt = await apiRequest('PUT', `/appointments/checkin/${appt2.id}`, {
      token: receptionist1Token,
      body: { patientIndex: 0, verificationType: 'PHONE_LAST4', identityVerified: true },
    });
    assert.equal(bypassAttempt.status, 400);
    assert.equal(bypassAttempt.body.error.code, 'MISSING_VERIFICATION_INFO');

    const wrongDigitsWithIdentity = await apiRequest('PUT', `/appointments/checkin/${appt2.id}`, {
      token: receptionist1Token,
      body: {
        patientIndex: 0,
        verificationType: 'PHONE_LAST4',
        identityVerified: true,
        verifyPhoneLast4: '9999',
      },
    });
    assert.equal(wrongDigitsWithIdentity.status, 409);
    assert.equal(wrongDigitsWithIdentity.body.error.code, 'IDENTITY_VERIFICATION_FAILED');

    const manual0 = await apiRequest('PUT', `/appointments/checkin/${appt2.id}`, {
      token: receptionist1Token,
      body: { patientIndex: 0, verifyPhoneLast4: '2233', verificationType: 'PHONE_LAST4' },
    });
    assert.equal(manual0.status, 200);
    assert.equal(manual0.body.data.alreadyCheckedIn, false);

    // Legacy empty patients[] appointment checked in via legacy endpoint must expose checkedIn & checkedInAt on /my-upcoming
    const legacyCheckedAppt = await createSampleAppointment({
      patients: [],
      slotIds: [1],
      status: APPOINTMENT_STATUSES.CHECKED_IN,
      checkedIn: true,
      checkedInAt: new Date('2026-12-16T01:20:00.000Z'),
    });
    const myUpcomingRes = await apiRequest('GET', '/appointments/my-upcoming', {
      token: patient1Token,
    });
    assert.equal(myUpcomingRes.status, 200);
    const serializedLegacy = (myUpcomingRes.body.data || []).find(
      (item) => item.id === legacyCheckedAppt.id,
    );
    assert.ok(serializedLegacy);
    assert.equal(serializedLegacy.checkedIn, true);
    assert.equal(serializedLegacy.checkedInAt, '2026-12-16T01:20:00.000Z');

    const postManualQr = await apiRequest('POST', '/appointments/checkin/scan', {
      token: receptionist1Token,
      body: { token: issue0.body.data.token },
    });
    assert.equal(postManualQr.status, 200);
    assert.equal(postManualQr.body.data.alreadyCheckedIn, true);

    const logsAppt2 = await AuditLog.find({ targetId: String(appt2.id), action: AUDIT_ACTIONS.CHECKIN }).lean();
    assert.equal(logsAppt2.length, 1);
  });

  it('Rate limiting: enforces 429 on issue (>30/min) and scan (>60/min) when x-test-rate-limit=1', async () => {
    const hashed = await bcrypt.hash('Test@123456', 10);
    const ratePatient = await User.create({
      id: 199,
      fullName: 'Rate Limit Patient',
      email: 'ratelimit_pat@test.com',
      password: hashed,
      userType: ROLES.PATIENT,
      isEnable: true,
    });
    const ratePatientToken = makeAccessToken(ratePatient);

    const rateRecep = await User.create({
      id: 399,
      fullName: 'Rate Limit Recep',
      email: 'ratelimit_rec@test.com',
      password: hashed,
      userType: ROLES.RECEPTIONIST,
      isEnable: true,
    });
    const rateRecepToken = makeAccessToken(rateRecep);

    const rateAppt = await createSampleAppointment({ patientId: ratePatient.id });
    const rlHeaders = { 'x-test-rate-limit': '1' };

    for (let i = 0; i < 30; i += 1) {
      const r = await apiRequest('GET', `/appointments/${rateAppt.id}/patients/0/checkin-token`, {
        token: ratePatientToken,
        headers: rlHeaders,
      });
      assert.equal(r.status, 200);
    }
    const overIssue = await apiRequest('GET', `/appointments/${rateAppt.id}/patients/0/checkin-token`, {
      token: ratePatientToken,
      headers: rlHeaders,
    });
    assert.equal(overIssue.status, 429);

    const validToken = signCheckinToken({ appointmentId: String(rateAppt._id), patientIndex: 0 }).token;
    for (let i = 0; i < 60; i += 1) {
      const r = await apiRequest('POST', '/appointments/checkin/scan', {
        token: rateRecepToken,
        body: { token: validToken },
        headers: rlHeaders,
      });
      assert.equal(r.status, 200);
    }
    const overScan = await apiRequest('POST', '/appointments/checkin/scan', {
      token: rateRecepToken,
      body: { token: validToken },
      headers: rlHeaders,
    });
    assert.equal(overScan.status, 429);
  });
});
