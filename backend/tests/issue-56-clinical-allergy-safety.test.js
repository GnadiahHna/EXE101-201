'use strict';

const { describe, it, before, after, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const http = require('http');
const mongoose = require('mongoose');
const bcrypt = require('bcryptjs');

process.env.NODE_ENV = 'test';

const app = require('../src/app');
const {
  User,
  Specialty,
  DoctorShift,
  PatientProfile,
  Appointment,
  Prescription,
  AuditLog,
} = require('../src/models');
const { AUDIT_ACTIONS } = require('../src/constants/enums');
const { signAccessToken } = require('../src/utils/jwt');

function buildIsolatedMongoUri(defaultDb) {
  const base = process.env.MONGO_URI || `mongodb://127.0.0.1:27017/${defaultDb}`;
  const [pathPart, queryPart] = base.split('?');
  const updatedPath = pathPart.replace(/\/[^/]+$/, `/${defaultDb}`);
  return queryPart ? `${updatedPath}?${queryPart}` : updatedPath;
}

const TEST_DB_URI =
  process.env.MONGO_TEST_URI_ISSUE56 || buildIsolatedMongoUri('clinic_issue56_test');

let server;
let baseUrl;
let specialty;
let patientUser;
let doctorUser;
let patientToken;
let doctorToken;
let shift;
let profileSelf;
let profileChild;

async function apiReq(method, urlPath, { token = null, body = undefined } = {}) {
  const headers = {};
  if (token) headers.Authorization = `Bearer ${token}`;
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  const res = await fetch(`${baseUrl}${urlPath}`, {
    method,
    headers,
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const json = await res.json().catch(() => null);
  return { status: res.status, body: json };
}

describe('Issue #56: Clinical Safety — Doctor Intake/Allergy Display, Multi-Patient Verification & Audited Override', () => {
  before(async () => {
    if (mongoose.connection.readyState === 0) {
      await mongoose.connect(TEST_DB_URI);
    }

    await Promise.all([
      User.deleteMany({ email: /@issue56\.test$/ }),
      Specialty.deleteMany({ name: /^Issue56/ }),
      PatientProfile.deleteMany({ fullName: /^Issue56/ }),
      Appointment.deleteMany({ reason: /^Issue56/ }),
      AuditLog.deleteMany({ action: AUDIT_ACTIONS.PRESCRIPTION_ALLERGY_OVERRIDE }),
    ]);

    const passwordHash = await bcrypt.hash('TestPass123!', 4);
    specialty = await Specialty.create({ name: 'Issue56 Nội tổng quát' });

    patientUser = await User.create({
      fullName: 'Issue56 Parent',
      email: 'patient@issue56.test',
      password: passwordHash,
      userType: 'Patient',
      isEnable: true,
      emailVerified: true,
    });

    doctorUser = await User.create({
      fullName: 'Issue56 Doctor',
      email: 'doctor@issue56.test',
      password: passwordHash,
      userType: 'Doctor',
      specialtyId: specialty.id,
      isEnable: true,
      emailVerified: true,
    });

    profileSelf = await PatientProfile.create({
      ownerId: patientUser.id,
      fullName: 'Issue56 Me',
      gender: 'Female',
      relationship: 'Bản thân',
      allergies: [],
      medicalHistory: [],
    });

    profileChild = await PatientProfile.create({
      ownerId: patientUser.id,
      fullName: 'Issue56 Be Minh',
      gender: 'Male',
      relationship: 'Con',
      allergies: ['Penicillin'],
      medicalHistory: ['Hen phế quản'],
    });

    const futureDate = new Date(Date.now() + 2 * 24 * 60 * 60 * 1000).toISOString().slice(0, 10);
    shift = await DoctorShift.create({
      doctorId: doctorUser.id,
      date: futureDate,
      shift: 'MORNING',
      startTime: '08:00',
      endTime: '12:00',
      maxPatients: 10,
      status: 'ACTIVE',
      slots: Array.from({ length: 10 }, (_, idx) => ({
        id: idx + 1,
        slotNumber: idx + 1,
        startTime: `08:${String(idx * 5).padStart(2, '0')}`,
        endTime: `08:${String(idx * 5 + 5).padStart(2, '0')}`,
        status: 'AVAILABLE',
      })),
    });

    patientToken = signAccessToken(patientUser);
    doctorToken = signAccessToken(doctorUser);

    server = http.createServer(app);
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    baseUrl = `http://127.0.0.1:${server.address().port}`;
  });

  after(async () => {
    if (server) {
      await new Promise((resolve) => server.close(resolve));
    }
    const appts = await Appointment.find({ doctorId: doctorUser?.id }).select('id').lean();
    const apptIds = appts.map((a) => a.id);
    await Promise.all([
      Prescription.deleteMany({ appointmentId: { $in: apptIds } }),
      Appointment.deleteMany({ id: { $in: apptIds } }),
      PatientProfile.deleteMany({ ownerId: patientUser?.id }),
      DoctorShift.deleteMany({ id: shift?.id }),
      AuditLog.deleteMany({ actorId: doctorUser?.id }),
      User.deleteMany({ email: /@issue56\.test$/ }),
      Specialty.deleteMany({ id: specialty?.id }),
    ]);
    if (mongoose.connection.readyState !== 0) {
      await mongoose.disconnect();
    }
  });

  beforeEach(async () => {
    await AuditLog.deleteMany({ action: AUDIT_ACTIONS.PRESCRIPTION_ALLERGY_OVERRIDE });
    await Appointment.deleteMany({ doctorId: doctorUser.id });
    await Prescription.deleteMany({});
    await PatientProfile.updateOne({ id: profileSelf.id }, { $set: { allergies: [] } });
    await PatientProfile.updateOne({ id: profileChild.id }, { $set: { allergies: ['Penicillin'] } });
    await DoctorShift.updateOne(
      { id: shift.id },
      { $set: { 'slots.$[].status': 'AVAILABLE', 'slots.$[].bookingRef': null, 'slots.$[].bookedAt': null } },
    );
  });

  it('1. Preserves Step 3 & saved profile allergies in multi-patient bookings and exposes them to doctor APIs (including live profile updates)', async () => {
    const bookRes = await apiReq(
      'POST',
      `/api/appointments/create?specialtyId=${specialty.id}&doctorId=${doctorUser.id}`,
      {
        token: patientToken,
        body: {
          shiftId: shift.id,
          appointment: { type: 'OFFLINE', reason: 'Issue56 Multi Booking' },
          patients: [
            // Saved profile with ONLY symptoms entered at Step 3 must keep profile allergies/history if any
            { id: profileSelf.id, intake: { symptoms: 'Đau vai gáy' } },
            // Saved child profile with symptoms only must NOT wipe Penicillin allergy
            { id: profileChild.id, intake: { symptoms: 'Ho sốt nhẹ', duration: '2 ngày' } },
            // Inline manual patient with Aspirin allergy
            {
              fullName: 'Issue56 Ong Ngoai',
              gender: 'Male',
              phoneNumber: '0912345678',
              dob: '1955-05-05',
              relationship: 'Ông',
              intake: { symptoms: 'Đau khớp', allergies: ['Aspirin'] },
            },
          ],
        },
      },
    );

    assert.equal(bookRes.status, 201, JSON.stringify(bookRes.body));
    const apptId = bookRes.body?.data?.id;
    assert.ok(apptId);

    // Simulate allergy added to profileSelf AFTER booking (doctor view should enrich live)
    await PatientProfile.updateOne({ id: profileSelf.id }, { $set: { allergies: ['Sulfonamide'] } });

    const shiftListRes = await apiReq('GET', `/api/appointments/by-shift/${shift.id}`, {
      token: doctorToken,
    });
    assert.equal(shiftListRes.status, 200);
    const listed = (shiftListRes.body?.data || []).find((a) => a.id === apptId);
    assert.ok(listed);
    assert.deepEqual(listed.patients[0].intake.allergies, ['Sulfonamide']);
    assert.deepEqual(listed.patients[1].intake.allergies, ['Penicillin']);
    assert.deepEqual(listed.patients[2].intake.allergies, ['Aspirin']);
    assert.ok(listed.intake.allergies.includes('Penicillin'));
    assert.ok(listed.intake.allergies.includes('Aspirin'));
    assert.ok(listed.intake.allergies.includes('Sulfonamide'));

    const detailRes = await apiReq('GET', `/api/appointments/${apptId}`, { token: doctorToken });
    assert.equal(detailRes.status, 200);
    assert.deepEqual(detailRes.body?.data?.patients[1]?.intake?.allergies, ['Penicillin']);
    assert.ok(detailRes.body?.data?.intake?.allergies.includes('Sulfonamide'));
  });

  it('2. Verifies allergies against the exact booked PatientProfile.id (never arbitrary findOne) and inline patients[].intake.allergies', async () => {
    // Appointment A: ONLY profileSelf (no allergies, LOWER id) -> prescribing Amoxicillin MUST succeed
    const apptSelf = await Appointment.create({
      appointmentNo: `ISS56_SELF_${Date.now()}`,
      patientId: patientUser.id,
      doctorId: doctorUser.id,
      specialtyId: specialty.id,
      shiftId: shift.id,
      appointmentDate: shift.date,
      appointmentTime: '08:00',
      status: 'IN_PROGRESS',
      reason: 'Issue56 self only',
      patients: [
        {
          id: profileSelf.id,
          fullName: profileSelf.fullName,
          relationship: 'Bản thân',
          intake: { symptoms: 'Viêm họng', allergies: [] },
        },
      ],
    });

    const selfPrescRes = await apiReq('POST', `/api/prescriptions/batch-create/${apptSelf.id}`, {
      token: doctorToken,
      body: {
        prescriptions: [{ medicineName: 'Amoxicillin 500mg', dosage: '500 mg', duration: '5 ngày' }],
      },
    });
    assert.equal(selfPrescRes.status, 201, JSON.stringify(selfPrescRes.body));

    // Appointment B: ONLY profileChild (Penicillin allergy, HIGHER id) -> Amoxicillin MUST 409 ALLERGY_WARNING naming child
    const apptChild = await Appointment.create({
      appointmentNo: `ISS56_CHILD_${Date.now()}`,
      patientId: patientUser.id,
      doctorId: doctorUser.id,
      specialtyId: specialty.id,
      shiftId: shift.id,
      appointmentDate: shift.date,
      appointmentTime: '08:10',
      status: 'IN_PROGRESS',
      reason: 'Issue56 child only',
      patients: [
        {
          id: profileChild.id,
          fullName: profileChild.fullName,
          relationship: 'Con',
          intake: { symptoms: 'Viêm họng', allergies: [] }, // even if snapshot empty, live profileChild allergy catches it!
        },
      ],
    });

    const childWarnRes = await apiReq('POST', `/api/prescriptions/batch-create/${apptChild.id}`, {
      token: doctorToken,
      body: {
        prescriptions: [{ medicineName: 'Amoxicillin 500mg', dosage: '500 mg', duration: '5 ngày' }],
      },
    });
    assert.equal(childWarnRes.status, 409);
    assert.equal(childWarnRes.body?.error?.code, 'ALLERGY_WARNING');
    assert.equal(childWarnRes.body?.error?.details?.[0]?.patientName, profileChild.fullName);
    assert.equal(childWarnRes.body?.error?.details?.[0]?.patientId, profileChild.id);

    // Appointment C: Multi-patient [profileSelf (clean), inline manual patient (Aspirin allergy)] -> Ibuprofen (NSAID) MUST 409 naming inline patient
    const apptMulti = await Appointment.create({
      appointmentNo: `ISS56_MULTI_${Date.now()}`,
      patientId: patientUser.id,
      doctorId: doctorUser.id,
      specialtyId: specialty.id,
      shiftId: shift.id,
      appointmentDate: shift.date,
      appointmentTime: '08:20',
      status: 'IN_PROGRESS',
      reason: 'Issue56 multi',
      patients: [
        {
          id: profileSelf.id,
          fullName: profileSelf.fullName,
          relationship: 'Bản thân',
          intake: { symptoms: 'Cảm cúm', allergies: [] },
        },
        {
          id: null,
          fullName: 'Issue56 Inline Guest',
          relationship: 'Người thân',
          intake: { symptoms: 'Đau răng', allergies: ['NSAID'] },
        },
      ],
    });

    const multiWarnRes = await apiReq('POST', `/api/prescriptions/batch-create/${apptMulti.id}`, {
      token: doctorToken,
      body: {
        prescriptions: [{ medicineName: 'Ibuprofen 400mg', dosage: '400 mg', duration: '3 ngày' }],
      },
    });
    assert.equal(multiWarnRes.status, 409);
    assert.equal(multiWarnRes.body?.error?.code, 'ALLERGY_WARNING');
    assert.equal(multiWarnRes.body?.error?.details?.[0]?.patientName, 'Issue56 Inline Guest');
    assert.equal(multiWarnRes.body?.error?.details?.[0]?.patientIndex, 1);
  });

  it('3. Requires clinical overrideReason on allergy override, persists reason, and writes AuditLog on create & update', async () => {
    const appt = await Appointment.create({
      appointmentNo: `ISS56_AUD_${Date.now()}`,
      patientId: patientUser.id,
      doctorId: doctorUser.id,
      specialtyId: specialty.id,
      shiftId: shift.id,
      appointmentDate: shift.date,
      appointmentTime: '08:30',
      status: 'IN_PROGRESS',
      reason: 'Issue56 override audit',
      patients: [
        {
          id: profileChild.id,
          fullName: profileChild.fullName,
          relationship: 'Con',
          intake: { symptoms: 'Viêm tai giữa', allergies: ['Penicillin'] },
        },
      ],
    });

    // Missing overrideReason -> 400, zero prescriptions, zero audit logs
    const missingReasonRes = await apiReq('POST', `/api/prescriptions/batch-create/${appt.id}`, {
      token: doctorToken,
      body: {
        prescriptions: [{ medicineName: 'Amoxicillin 500mg', dosage: '500 mg', duration: '5 ngày' }],
        overrideAllergyConfirmation: true,
      },
    });
    assert.equal(missingReasonRes.status, 400);
    assert.equal(missingReasonRes.body?.error?.code, 'ALLERGY_OVERRIDE_REASON_REQUIRED');
    assert.equal(await Prescription.countDocuments({ appointmentId: appt.id }), 0);
    assert.equal(
      await AuditLog.countDocuments({ action: AUDIT_ACTIONS.PRESCRIPTION_ALLERGY_OVERRIDE }),
      0,
    );

    // Too-short overrideReason -> 400
    const shortReasonRes = await apiReq('POST', `/api/prescriptions/batch-create/${appt.id}`, {
      token: doctorToken,
      body: {
        prescriptions: [{ medicineName: 'Amoxicillin 500mg', dosage: '500 mg', duration: '5 ngày' }],
        overrideAllergyConfirmation: true,
        overrideReason: 'ok',
      },
    });
    assert.equal(shortReasonRes.status, 400);
    assert.equal(shortReasonRes.body?.error?.code, 'ALLERGY_OVERRIDE_REASON_REQUIRED');

    // Valid overrideReason -> 201 + allergyOverrideReason stored + 1 AuditLog
    const createReason = 'Đã test nội bì âm tính, không còn thuốc thay thế phù hợp';
    const okCreateRes = await apiReq('POST', `/api/prescriptions/batch-create/${appt.id}`, {
      token: doctorToken,
      body: {
        prescriptions: [
          { medicineName: 'Amoxicillin 500mg', dosage: '500 mg', duration: '5 ngày' },
          { medicineName: 'Paracetamol 500mg', dosage: '500 mg', duration: '3 ngày' },
        ],
        overrideAllergyConfirmation: true,
        overrideReason: createReason,
      },
    });
    assert.equal(okCreateRes.status, 201, JSON.stringify(okCreateRes.body));
    const amox = okCreateRes.body?.data?.find((p) => p.medicineName === 'Amoxicillin 500mg');
    const para = okCreateRes.body?.data?.find((p) => p.medicineName === 'Paracetamol 500mg');
    assert.equal(amox?.allergyWarningAcknowledged, true);
    assert.equal(amox?.allergyOverrideReason, createReason);
    assert.equal(para?.allergyWarningAcknowledged, false);
    assert.equal(para?.allergyOverrideReason, null);

    const createLogs = await AuditLog.find({
      action: AUDIT_ACTIONS.PRESCRIPTION_ALLERGY_OVERRIDE,
      targetId: appt.id,
    }).lean();
    assert.equal(createLogs.length, 1);
    assert.equal(createLogs[0].reason, createReason);
    assert.equal(createLogs[0].actorId, doctorUser.id);
    assert.equal(createLogs[0].targetType, 'Appointment');
    assert.equal(createLogs[0].changes?.after?.operation, 'create');
    assert.equal(createLogs[0].changes?.after?.overriddenWarnings?.length, 1);

    // Update flow: 409 without override -> 400 without reason -> 200 with reason + AuditLog
    const updateWarnRes = await apiReq('PUT', `/api/prescriptions/update/${appt.id}`, {
      token: doctorToken,
      body: {
        prescriptions: [{ medicineName: 'Augmentin 625mg', dosage: '625 mg', duration: '7 ngày' }],
      },
    });
    assert.equal(updateWarnRes.status, 409);
    assert.equal(updateWarnRes.body?.error?.code, 'ALLERGY_WARNING');

    const updateNoReasonRes = await apiReq('PUT', `/api/prescriptions/update/${appt.id}`, {
      token: doctorToken,
      body: {
        prescriptions: [{ medicineName: 'Augmentin 625mg', dosage: '625 mg', duration: '7 ngày' }],
        overrideAllergyConfirmation: true,
      },
    });
    assert.equal(updateNoReasonRes.status, 400);
    assert.equal(updateNoReasonRes.body?.error?.code, 'ALLERGY_OVERRIDE_REASON_REQUIRED');

    const updateReason = 'Theo dõi sát phản ứng dị ứng tại phòng khám khi đổi sang Augmentin';
    const updateOkRes = await apiReq('PUT', `/api/prescriptions/update/${appt.id}`, {
      token: doctorToken,
      body: {
        prescriptions: [{ medicineName: 'Augmentin 625mg', dosage: '625 mg', duration: '7 ngày' }],
        overrideAllergyConfirmation: true,
        overrideReason: updateReason,
      },
    });
    assert.equal(updateOkRes.status, 200);
    assert.equal(updateOkRes.body?.data?.[0]?.allergyOverrideReason, updateReason);

    const allLogs = await AuditLog.find({
      action: AUDIT_ACTIONS.PRESCRIPTION_ALLERGY_OVERRIDE,
      targetId: appt.id,
    })
      .sort({ createdAt: 1 })
      .lean();
    assert.equal(allLogs.length, 2);
    assert.equal(allLogs[1].changes?.after?.operation, 'update');
    assert.equal(allLogs[1].reason, updateReason);
  });
});
