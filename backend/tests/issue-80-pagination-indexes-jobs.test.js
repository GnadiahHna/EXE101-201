const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');
const mongoose = require('mongoose');

const app = require('../src/app');
const env = require('../src/config/env');
const models = require('../src/models');
const {
  Appointment,
  DoctorShift,
  User,
  Specialty,
  Event,
  Feedback,
  HandoffTicket,
} = models;
const { ROLES, APPOINTMENT_STATUSES, FEEDBACK_STATUSES } = require('../src/constants/enums');
const { signAccessToken } = require('../src/utils/jwt');
const { parsePagination, MAX_PAGE_LIMIT } = require('../src/utils/pagination');
const { feedbackService } = require('../src/services/feedback.service');
const { getAiReceptionistAnalytics } = require('../src/services/adminAnalytics.service');
const { runReminderScan } = require('../src/jobs/appointmentReminder.job');
const { runNoShowScan } = require('../src/jobs/noShow.job');
const { setClock, RealClock, FakeClock } = require('../src/services/clock.service');

async function reqJson(baseUrl, path, { token, method = 'GET' } = {}) {
  const headers = { 'Content-Type': 'application/json' };
  if (token) headers.Authorization = `Bearer ${token}`;
  const res = await fetch(`${baseUrl}${path}`, { method, headers });
  const json = await res.json();
  return { status: res.status, body: json };
}

describe('Issue #80: DB Indexes, Max-100 Pagination, Aggregates & Batched Jobs', () => {
  let server;
  let baseUrl;
  let adminToken;
  let patientToken;
  let doctorToken;
  let patientUser;
  let patient2;
  let doctorUser;
  let specialty;
  const createdUserIds = [];
  const createdEventIds = [];
  const createdApptIds = [];
  const createdShiftIds = [];
  const createdFeedbackIds = [];
  const createdTicketIds = [];

  before(async () => {
    if (mongoose.connection.readyState === 0) {
      await mongoose.connect(env.mongoUri);
    }

    await Promise.all([
      User.deleteMany({ email: /issue80-test/i }),
      Event.deleteMany({ title: /^ISSUE80_EVENT_/ }),
      Appointment.deleteMany({ appointmentNo: /^ISSUE80_APPT_/ }),
      DoctorShift.deleteMany({ note: /^ISSUE80_SHIFT_/ }),
      Feedback.deleteMany({ comment: /^ISSUE80_FB_/ }),
      HandoffTicket.deleteMany({ code: /^ISSUE80_HO_/ }),
    ]);

    specialty = await Specialty.findOne({ name: 'ISSUE80_SPEC' })
      || await Specialty.create({ name: 'ISSUE80_SPEC', description: 'Spec test', enable: true });

    const admin = await User.create({
      email: 'admin-issue80-test@example.com',
      password: 'hashed_password_placeholder',
      fullName: 'Admin Issue 80',
      userType: ROLES.ADMIN,
      isEnable: true,
    });
    createdUserIds.push(admin.id);

    doctorUser = await User.create({
      email: 'doctor-issue80-test@example.com',
      password: 'hashed_password_placeholder',
      fullName: 'Doctor Issue 80',
      userType: ROLES.DOCTOR,
      specialtyId: specialty.id,
      isEnable: true,
    });
    createdUserIds.push(doctorUser.id);

    patientUser = await User.create({
      email: 'patient1-issue80-test@example.com',
      password: 'hashed_password_placeholder',
      fullName: 'Patient 1 Issue 80',
      userType: ROLES.PATIENT,
      isEnable: true,
    });
    createdUserIds.push(patientUser.id);

    patient2 = await User.create({
      email: 'patient2-issue80-test@example.com',
      password: 'hashed_password_placeholder',
      fullName: 'Patient 2 Issue 80',
      userType: ROLES.PATIENT,
      isEnable: true,
    });
    createdUserIds.push(patient2.id);

    adminToken = signAccessToken(admin);
    patientToken = signAccessToken(patientUser);
    doctorToken = signAccessToken(doctorUser);

    // Seed 3 shifts on future days
    for (let i = 0; i < 3; i += 1) {
      const date = `2027-03-0${i + 1}`;
      const shift = await DoctorShift.create({
        doctorId: doctorUser.id,
        date,
        shift: 'MORNING',
        startTime: '08:00',
        endTime: '12:00',
        maxPatients: 5,
        status: 'ACTIVE',
        note: `ISSUE80_SHIFT_${i}`,
        slots: [{ id: 8000 + i, slotNumber: 1, startTime: '08:00', endTime: '08:20', status: 'BOOKED' }],
      });
      createdShiftIds.push(shift.id);

      const appt = await Appointment.create({
        appointmentNo: `ISSUE80_APPT_${i}`,
        patientId: patientUser.id,
        doctorId: doctorUser.id,
        specialtyId: specialty.id,
        shiftId: shift.id,
        slotIds: [8000 + i],
        appointmentDate: date,
        appointmentTime: '08:00',
        status: APPOINTMENT_STATUSES.CONFIRMED,
        patients: [{ fullName: patientUser.fullName }],
      });
      createdApptIds.push(appt.id);
    }

    // Seed 3 future events
    const start = new Date(Date.now() + 24 * 3600 * 1000);
    const end = new Date(Date.now() + 10 * 24 * 3600 * 1000);
    for (let i = 0; i < 3; i += 1) {
      const ev = await Event.create({
        title: `ISSUE80_EVENT_${i}`,
        description: 'Desc',
        startDate: new Date(start.getTime() + i * 3600 * 1000),
        endDate: end,
        isEnabled: true,
      });
      createdEventIds.push(ev.id);
    }

    // Seed 3 approved feedbacks with known ratings [5, 4, 3]
    for (const [idx, rating] of [5, 4, 3].entries()) {
      const fb = await Feedback.create({
        userId: patientUser.id,
        appointmentId: createdApptIds[idx],
        doctorId: doctorUser.id,
        rating,
        comment: `ISSUE80_FB_${idx}`,
        status: FEEDBACK_STATUSES.APPROVED,
        deletedAt: null,
      });
      createdFeedbackIds.push(fb.id);
    }

    // Seed 2 resolved handoff tickets (10 min & 20 min resolution)
    const baseTime = new Date('2026-12-10T08:00:00.000Z');
    const t1 = await HandoffTicket.create({
      code: 'ISSUE80_HO_1',
      sessionId: 'sess-issue80-1',
      reason: 'HUMAN_REQUEST',
      summary: 'Test ticket 1',
      status: 'RESOLVED',
      createdAt: baseTime,
      resolvedAt: new Date(baseTime.getTime() + 10 * 60 * 1000),
    });
    const t2 = await HandoffTicket.create({
      code: 'ISSUE80_HO_2',
      sessionId: 'sess-issue80-2',
      reason: 'HUMAN_REQUEST',
      summary: 'Test ticket 2',
      status: 'RESOLVED',
      createdAt: baseTime,
      resolvedAt: new Date(baseTime.getTime() + 20 * 60 * 1000),
    });
    createdTicketIds.push(t1.id, t2.id);

    server = app.listen(0);
    await new Promise((resolve) => server.once('listening', resolve));
    const { port } = server.address();
    baseUrl = `http://127.0.0.1:${port}`;
  });

  after(async () => {
    setClock(new RealClock());
    await Promise.allSettled([
      Appointment.deleteMany({ id: { $in: createdApptIds } }),
      DoctorShift.deleteMany({ id: { $in: createdShiftIds } }),
      Event.deleteMany({ id: { $in: createdEventIds } }),
      Feedback.deleteMany({ id: { $in: createdFeedbackIds } }),
      HandoffTicket.deleteMany({ id: { $in: createdTicketIds } }),
      User.deleteMany({ id: { $in: createdUserIds } }),
      specialty ? Specialty.deleteOne({ id: specialty.id, name: 'ISSUE80_SPEC' }) : Promise.resolve(),
    ]);
    if (server) {
      await new Promise((resolve) => server.close(resolve));
    }
    if (mongoose.connection.readyState !== 0) {
      await mongoose.disconnect();
    }
  });

  it('1. Indexes: required indexes exist, redundant/undeclared dropped, zero duplicate unique+index paths', () => {
    const apptIndexes = Appointment.schema.indexes();
    const shiftIndexes = DoctorShift.schema.indexes();
    const userIndexes = User.schema.indexes();

    assert.ok(
      apptIndexes.some(([f]) => f.patientId === 1 && f.status === 1 && f.appointmentDate === 1),
      'Missing Appointment {patientId,status,appointmentDate}',
    );
    assert.ok(
      apptIndexes.some(([f]) => f.status === 1 && f.createdAt === 1),
      'Missing Appointment {status,createdAt}',
    );
    assert.equal(
      apptIndexes.some(([f]) => f.doctorId === 1 && f.appointmentDate === 1 && Object.keys(f).length === 2),
      false,
      'Redundant Appointment {doctorId,appointmentDate} should be removed',
    );
    assert.equal(
      apptIndexes.some(([f]) => f.legacyId === 1),
      false,
      'Undeclared Appointment {legacyId} index should be removed',
    );
    assert.ok(
      shiftIndexes.some(([f, opts]) => f['slots.bookingRef'] === 1 && opts?.sparse === true),
      'Missing DoctorShift sparse {slots.bookingRef}',
    );
    assert.ok(
      shiftIndexes.some(([f]) => f['slots.status'] === 1),
      'Missing DoctorShift {slots.status}',
    );
    assert.ok(
      userIndexes.some(([f]) => f.userType === 1 && f.isEnable === 1 && f.specialtyId === 1),
      'Missing User {userType,isEnable,specialtyId}',
    );

    const dupPaths = [];
    for (const [name, Model] of Object.entries(models)) {
      if (!Model || !Model.schema) continue;
      Model.schema.eachPath((p, schemaType) => {
        if (schemaType.options?.unique && schemaType.options?.index) {
          dupPaths.push(`${name}.${p}`);
        }
      });
    }
    assert.deepEqual(dupPaths, [], `Found duplicate unique+index paths: ${dupPaths.join(', ')}`);
  });

  it('2. Pagination helper clamps limit to MAX_PAGE_LIMIT (100) and normalizes invalid page/limit', () => {
    assert.equal(MAX_PAGE_LIMIT, 100);
    assert.deepEqual(parsePagination({ page: '0', limit: '999' }), { page: 1, limit: 100, skip: 0 });
    assert.deepEqual(parsePagination({ page: '2', limit: '2' }), { page: 2, limit: 2, skip: 2 });
    assert.deepEqual(parsePagination({ page: '-5', limit: '-3' }, { defaultLimit: 25 }), { page: 1, limit: 25, skip: 0 });
  });

  it('3. List endpoints return array data + pagination metadata and enforce max limit 100', async () => {
    const endpoints = [
      { path: '/api/admin/users?page=2&limit=2', token: adminToken, expectedMinTotal: 4 },
      { path: '/api/appointments/my-upcoming?page=2&limit=2', token: patientToken, expectedMinTotal: 3 },
      { path: '/api/doctor/appointments/status/ALL?page=2&limit=2', token: doctorToken, expectedMinTotal: 3 },
      { path: '/api/shifts/admin/week?start=2027-03-01&end=2027-03-07&page=2&limit=2', token: adminToken, expectedMinTotal: 3 },
      { path: '/api/events?page=2&limit=2', expectedMinTotal: 3 },
      { path: '/api/feedbacks/public?page=2&limit=2', expectedMinTotal: 3 },
    ];

    for (const ep of endpoints) {
      const res = await reqJson(baseUrl, ep.path, { token: ep.token });
      assert.equal(res.status, 200, `Expected 200 for ${ep.path}, got ${res.status}`);
      assert.ok(Array.isArray(res.body.data), `data must remain array for ${ep.path}`);
      assert.ok(res.body.data.length <= 2, `limit=2 not enforced for ${ep.path}`);
      assert.ok(res.body.pagination, `missing pagination metadata for ${ep.path}`);
      assert.equal(res.body.pagination.page, 2, `page mismatch for ${ep.path}`);
      assert.equal(res.body.pagination.limit, 2, `limit mismatch for ${ep.path}`);
      assert.ok(res.body.pagination.total >= ep.expectedMinTotal, `total too low for ${ep.path}`);

      const clampedRes = await reqJson(baseUrl, ep.path.replace('page=2&limit=2', 'limit=999'), { token: ep.token });
      assert.equal(clampedRes.status, 200);
      assert.equal(clampedRes.body.pagination.limit, 100, `limit=999 not clamped for ${ep.path}`);
    }
  });

  it('4. Aggregates compute exact feedback stats and handoff avg resolution without loading all docs', async () => {
    const stats = await feedbackService.getFeedbackStats();
    assert.ok(stats.totalFeedbacks >= 3);
    assert.ok(stats.starCounts[5] >= 1 && stats.starCounts[4] >= 1 && stats.starCounts[3] >= 1);
    assert.ok(stats.averageRating >= 1 && stats.averageRating <= 5);

    const analytics = await getAiReceptionistAnalytics();
    assert.equal(analytics.resolvedHandoffsCount, 2);
    assert.equal(analytics.avgHandoffResolutionMinutes, 15);
  });

  it('5. Background jobs batch-fetch patients (reminder) and shifts (noShow) with $in', async () => {
    const fakeNow = new Date('2027-04-10T01:00:00.000Z'); // 08:00 Asia/Ho_Chi_Minh
    setClock(new FakeClock(fakeNow));

    const rShift1 = await DoctorShift.create({
      doctorId: doctorUser.id,
      date: '2027-04-10',
      shift: 'MORNING',
      startTime: '08:00',
      endTime: '09:00',
      status: 'ACTIVE',
      note: 'ISSUE80_SHIFT_JOB_1',
    });
    const rShift2 = await DoctorShift.create({
      doctorId: doctorUser.id,
      date: '2027-04-10',
      shift: 'AFTERNOON',
      startTime: '13:00',
      endTime: '14:00',
      status: 'ACTIVE',
      note: 'ISSUE80_SHIFT_JOB_2',
    });
    createdShiftIds.push(rShift1.id, rShift2.id);

    const remAppt1 = await Appointment.create({
      appointmentNo: 'ISSUE80_APPT_REM_1',
      patientId: patientUser.id,
      doctorId: doctorUser.id,
      specialtyId: specialty.id,
      shiftId: rShift1.id,
      appointmentDate: '2027-04-10',
      appointmentTime: '10:00', // T-2H window
      status: APPOINTMENT_STATUSES.CONFIRMED,
    });
    const remAppt2 = await Appointment.create({
      appointmentNo: 'ISSUE80_APPT_REM_2',
      patientId: patient2.id,
      doctorId: doctorUser.id,
      specialtyId: specialty.id,
      shiftId: rShift2.id,
      appointmentDate: '2027-04-10',
      appointmentTime: '10:00', // T-2H window
      status: APPOINTMENT_STATUSES.CONFIRMED,
    });
    createdApptIds.push(remAppt1.id, remAppt2.id);

    const origUserFind = User.find;
    const origUserFindOne = User.findOne;
    let userFindBatchCalls = 0;
    let userFindOneCalls = 0;
    User.find = function (...args) {
      if (args[0]?.id?.$in) userFindBatchCalls += 1;
      return origUserFind.apply(this, args);
    };
    User.findOne = function (...args) {
      userFindOneCalls += 1;
      return origUserFindOne.apply(this, args);
    };
    try {
      await runReminderScan();
    } finally {
      User.find = origUserFind;
      User.findOne = origUserFindOne;
    }
    assert.equal(userFindBatchCalls, 1, 'runReminderScan should batch-fetch due patients once per batch');
    assert.equal(userFindOneCalls, 0, 'runReminderScan should not run User.findOne per appointment');

    // Now test noShow batch-fetch of shifts via $in
    const origShiftFind = DoctorShift.find;
    const origShiftFindOne = DoctorShift.findOne;
    let shiftFindBatchCalls = 0;
    let shiftFindOneCalls = 0;
    DoctorShift.find = function (...args) {
      if (args[0]?.id?.$in) shiftFindBatchCalls += 1;
      return origShiftFind.apply(this, args);
    };
    DoctorShift.findOne = function (...args) {
      shiftFindOneCalls += 1;
      return origShiftFindOne.apply(this, args);
    };
    try {
      await runNoShowScan();
    } finally {
      DoctorShift.find = origShiftFind;
      DoctorShift.findOne = origShiftFindOne;
    }
    assert.equal(shiftFindBatchCalls, 1, 'runNoShowScan should batch-fetch shifts once per batch');
    assert.equal(shiftFindOneCalls, 0, 'runNoShowScan should not run DoctorShift.findOne per appointment');
  });
});
