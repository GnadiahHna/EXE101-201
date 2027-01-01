const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');
const mongoose = require('mongoose');
const bcrypt = require('bcryptjs');

process.env.NODE_ENV = 'test';
process.env.JWT_SECRET = 'issue_58_test_jwt_secret_key_sdn302';
const TEST_DB_URI =
  process.env.MONGO_TEST_URI || 'mongodb://127.0.0.1:27017/clinic_booking_test_issue_58';

const app = require('../src/app');
const {
  Appointment,
  AuditLog,
  DoctorShift,
  MedicalRecord,
  PatientProfile,
  Prescription,
  Specialty,
  User,
} = require('../src/models');
const { APPOINTMENT_STATUSES, AUDIT_ACTIONS, ROLES } = require('../src/constants/enums');
const { signAccessToken } = require('../src/utils/jwt');

const futureDate = (daysAhead = 2) => new Date(Date.now() + daysAhead * 86400000).toISOString().slice(0, 10);

let server;
let baseUrl;
let doctor1;
let doctor1Token;
let doctor2;
let doctor2Token;
let patient1;
let patient1Token;
let patient2;
let patient2Token;
let receptionist;
let receptionistToken;
let specialty;
let shift;
let profileDad;
let profileChild;

async function apiReq(method, path, { token, body } = {}) {
  const headers = {};
  if (token) headers.Authorization = `Bearer ${token}`;
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  const res = await fetch(`${baseUrl}${path}`, {
    method,
    headers,
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const contentType = res.headers.get('content-type') || '';
  if (contentType.includes('application/pdf')) {
    const buf = Buffer.from(await res.arrayBuffer());
    return { status: res.status, headers: res.headers, buffer: buf, text: buf.toString('latin1') };
  }
  const json = await res.json().catch(() => ({}));
  return { status: res.status, headers: res.headers, body: json };
}

describe('Issue #58: EMR, TT 52/2017/TT-BYT Prescriptions, Immutable Versioning, PDF & Doctor Patients', () => {
  before(async () => {
    if (mongoose.connection.readyState === 0) {
      await mongoose.connect(TEST_DB_URI);
    }
    await mongoose.connection.dropDatabase();

    await new Promise((resolve) => {
      server = app.listen(0, () => {
        baseUrl = `http://127.0.0.1:${server.address().port}/api`;
        resolve();
      });
    });

    const hash = await bcrypt.hash('Secret@123', 8);

    specialty = await Specialty.create({
      id: 5801,
      name: 'Nội tổng quát',
      description: 'Khám nội khoa tổng quát',
    });

    doctor1 = await User.create({
      id: 58101,
      email: 'doc1.i58@test.com',
      password: hash,
      fullName: 'Nguyễn Minh Quân',
      degree: 'BS.CKII',
      practiceLicenseNo: '001234/HCM-CCHN',
      signatureLabel: 'BS.CKII Nguyễn Minh Quân',
      userType: ROLES.DOCTOR,
      specialtyId: specialty.id,
      gender: 'Male',
      isEnable: true,
    });
    doctor1Token = signAccessToken(doctor1);

    doctor2 = await User.create({
      id: 58102,
      email: 'doc2.i58@test.com',
      password: hash,
      fullName: 'Trần Thu Hà',
      degree: 'ThS.BS',
      practiceLicenseNo: '009999/HCM-CCHN',
      userType: ROLES.DOCTOR,
      specialtyId: specialty.id,
      gender: 'Female',
      isEnable: true,
    });
    doctor2Token = signAccessToken(doctor2);

    patient1 = await User.create({
      id: 58201,
      email: 'pat1.i58@test.com',
      password: hash,
      fullName: 'Lê Văn An',
      phoneNumber: '0901000200',
      userType: ROLES.PATIENT,
      gender: 'Male',
      isEnable: true,
    });
    patient1Token = signAccessToken(patient1);

    patient2 = await User.create({
      id: 58202,
      email: 'pat2.i58@test.com',
      password: hash,
      fullName: 'Phạm Thị Bình',
      phoneNumber: '0903000400',
      userType: ROLES.PATIENT,
      gender: 'Female',
      isEnable: true,
    });
    patient2Token = signAccessToken(patient2);

    receptionist = await User.create({
      id: 58301,
      email: 'rec.i58@test.com',
      password: hash,
      fullName: 'Lễ tân Test',
      userType: ROLES.RECEPTIONIST,
      gender: 'Female',
      isEnable: true,
    });
    receptionistToken = signAccessToken(receptionist);

    profileDad = await PatientProfile.create({
      id: 58401,
      ownerId: patient1.id,
      fullName: 'Lê Văn An',
      gender: 'Male',
      dob: '1988-05-12',
      phoneNumber: '0901000200',
      relationship: 'SELF',
      allergies: [],
      medicalHistory: [],
      isArchived: false,
    });

    profileChild = await PatientProfile.create({
      id: 58402,
      ownerId: patient1.id,
      fullName: 'Bé Lê Minh',
      gender: 'Male',
      dob: '2020-08-20',
      phoneNumber: '0901000200',
      relationship: 'CHILD',
      allergies: ['Penicillin'],
      medicalHistory: [],
      isArchived: false,
    });

    const todayStr = futureDate(0);
    shift = await DoctorShift.create({
      id: 58501,
      doctorId: doctor1.id,
      date: todayStr,
      shift: 'MORNING',
      startTime: '08:00',
      endTime: '12:00',
      status: 'ACTIVE',
      slots: [],
    });
  });

  after(async () => {
    if (server) await new Promise((resolve) => server.close(resolve));
    if (mongoose.connection.readyState !== 0) {
      await mongoose.connection.dropDatabase();
      await mongoose.disconnect();
    }
  });

  it('1. Per-patient prescriptions with isolated allergy checks and structured TT 52 fields returned to both Doctor & Patient', async () => {
    const appt = await Appointment.create({
      id: 58601,
      appointmentNo: 'OFF580001',
      patientId: patient1.id,
      doctorId: doctor1.id,
      specialtyId: specialty.id,
      shiftId: shift.id,
      appointmentDate: shift.date,
      appointmentTime: '08:00',
      status: APPOINTMENT_STATUSES.IN_PROGRESS,
      reason: 'Khám hai bố con',
      patients: [
        {
          id: profileDad.id,
          fullName: profileDad.fullName,
          gender: 'Male',
          dob: profileDad.dob,
          phoneNumber: profileDad.phoneNumber,
          relationship: 'SELF',
          intake: { symptoms: 'Đau đầu nhẹ', allergies: [] },
        },
        {
          id: profileChild.id,
          fullName: profileChild.fullName,
          gender: 'Male',
          dob: profileChild.dob,
          phoneNumber: profileChild.phoneNumber,
          relationship: 'CHILD',
          intake: { symptoms: 'Viêm họng', allergies: ['Penicillin'] },
        },
      ],
    });

    // Prescribe Amoxicillin to Dad (patientIndex=0) -> MUST succeed (child's Penicillin allergy does NOT block Dad)
    const dadRes = await apiReq('POST', `/prescriptions/batch-create/${appt.id}`, {
      token: doctor1Token,
      body: {
        patientIndex: 0,
        patientProfileId: profileDad.id,
        prescriptions: [
          {
            medicineName: 'Amoxicillin 500mg',
            activeIngredient: 'Amoxicillin',
            strength: '500mg',
            dosageForm: 'Viên nang',
            dose: '1 viên',
            frequency: '3 lần/ngày (sáng, trưa, tối)',
            dosage: '500 mg',
            duration: '5 ngày',
            durationDays: 5,
            route: 'Uống',
            quantity: '15 viên',
            instructions: 'Uống sau ăn',
          },
        ],
      },
    });
    assert.equal(dadRes.status, 201, JSON.stringify(dadRes.body));
    assert.equal(dadRes.body.data[0].patientIndex, 0);
    assert.equal(dadRes.body.data[0].patientProfileId, profileDad.id);
    assert.equal(dadRes.body.data[0].activeIngredient, 'Amoxicillin');
    assert.equal(dadRes.body.data[0].strength, '500mg');
    assert.equal(dadRes.body.data[0].dosageForm, 'Viên nang');
    assert.equal(dadRes.body.data[0].dose, '1 viên');
    assert.equal(dadRes.body.data[0].frequency, '3 lần/ngày (sáng, trưa, tối)');
    assert.equal(dadRes.body.data[0].durationDays, 5);
    assert.equal(dadRes.body.data[0].route, 'Uống');
    assert.equal(dadRes.body.data[0].quantity, '15 viên');

    // Prescribe Amoxicillin to Child (patientIndex=1) -> MUST be blocked 409 ALLERGY_WARNING
    const childBlocked = await apiReq('POST', `/prescriptions/batch-create/${appt.id}`, {
      token: doctor1Token,
      body: {
        patientIndex: 1,
        patientProfileId: profileChild.id,
        prescriptions: [
          {
            medicineName: 'Amoxicillin 250mg',
            dosage: '250 mg',
            duration: '5 ngày',
          },
        ],
      },
    });
    assert.equal(childBlocked.status, 409);
    assert.equal(childBlocked.body?.error?.code, 'ALLERGY_WARNING');

    // Prescribe Paracetamol to Child -> succeeds separately from Dad
    const childOk = await apiReq('POST', `/prescriptions/batch-create/${appt.id}`, {
      token: doctor1Token,
      body: {
        patientIndex: 1,
        patientProfileId: profileChild.id,
        prescriptions: [
          {
            medicineName: 'Hapacol 250mg',
            activeIngredient: 'Paracetamol',
            strength: '250mg',
            dosageForm: 'Gói',
            dose: '1 gói',
            frequency: '3 lần/ngày khi sốt',
            dosage: '250 mg',
            duration: '3 ngày',
            route: 'Uống',
            quantity: '9 gói',
          },
        ],
      },
    });
    assert.equal(childOk.status, 201);
    assert.equal(childOk.body.data[0].patientIndex, 1);
    assert.equal(childOk.body.data[0].patientProfileId, profileChild.id);
    assert.equal(childOk.body.data[0].durationDays, 3);

    // Patient API MUST return structured fields and filter by patientIndex
    const patAll = await apiReq('GET', `/prescriptions/by-appointment/${appt.id}`, {
      token: patient1Token,
    });
    assert.equal(patAll.status, 200);
    assert.equal(patAll.body.data.length, 2);
    assert.equal(patAll.body.doctor?.practiceLicenseNo, '001234/HCM-CCHN');

    const patChildOnly = await apiReq('GET', `/prescriptions/by-appointment/${appt.id}?patientIndex=1`, {
      token: patient1Token,
    });
    assert.equal(patChildOnly.status, 200);
    assert.equal(patChildOnly.body.data.length, 1);
    assert.equal(patChildOnly.body.data[0].medicineName, 'Hapacol 250mg');
    assert.equal(patChildOnly.body.data[0].strength, '250mg');
    assert.equal(patChildOnly.body.data[0].dosageForm, 'Gói');
    assert.equal(patChildOnly.body.data[0].quantity, '9 gói');
    assert.equal(patChildOnly.body.data[0].route, 'Uống');

    // Invalid patientIndex -> 400
    const badIdx = await apiReq('POST', `/prescriptions/batch-create/${appt.id}`, {
      token: doctor1Token,
      body: {
        patientIndex: 9,
        prescriptions: [{ medicineName: 'Vitamin C', dosage: '500 mg', duration: '3 ngày' }],
      },
    });
    assert.equal(badIdx.status, 400);
    assert.equal(badIdx.body?.error?.code, 'INVALID_PATIENT_INDEX');
  });

  it('2. Immutable versioning (v1 -> v2 -> v3) preserves old rows + AuditLog and supports post-completion amendment', async () => {
    const appt = await Appointment.create({
      id: 58602,
      appointmentNo: 'OFF580002',
      patientId: patient1.id,
      doctorId: doctor1.id,
      specialtyId: specialty.id,
      shiftId: shift.id,
      appointmentDate: shift.date,
      appointmentTime: '08:30',
      status: APPOINTMENT_STATUSES.IN_PROGRESS,
      patients: [{ id: profileDad.id, fullName: profileDad.fullName, relationship: 'SELF' }],
    });

    // v1 create
    const v1 = await apiReq('POST', `/prescriptions/batch-create/${appt.id}`, {
      token: doctor1Token,
      body: {
        prescriptions: [{ medicineName: 'Paracetamol 500mg', dosage: '500 mg', duration: '3 ngày' }],
      },
    });
    assert.equal(v1.status, 201);
    assert.equal(v1.body.data[0].version, 1);

    // v2 update
    const v2 = await apiReq('PUT', `/prescriptions/update/${appt.id}`, {
      token: doctor1Token,
      body: {
        prescriptions: [{ medicineName: 'Paracetamol 500mg', dosage: '500 mg', duration: '5 ngày' }],
      },
    });
    assert.equal(v2.status, 200);
    assert.equal(v2.body.data[0].version, 2);

    // v3 update
    const v3 = await apiReq('PUT', `/prescriptions/update/${appt.id}`, {
      token: doctor1Token,
      body: {
        prescriptions: [
          { medicineName: 'Paracetamol 500mg', dosage: '500 mg', duration: '5 ngày' },
          { medicineName: 'Vitamin C 500mg', dosage: '500 mg', duration: '7 ngày' },
        ],
      },
    });
    assert.equal(v3.status, 200);
    assert.equal(v3.body.data[0].version, 3);

    // DB MUST keep all historical rows untouched!
    const allDbRows = await Prescription.find({ appointmentId: appt.id }).sort({ version: 1, id: 1 }).lean();
    assert.equal(allDbRows.length, 4); // v1(1) + v2(1) + v3(2)
    assert.equal(allDbRows[0].version, 1);
    assert.equal(allDbRows[0].isLatest, false);
    assert.ok(allDbRows[0].supersededAt);
    assert.equal(allDbRows[1].version, 2);
    assert.equal(allDbRows[1].isLatest, false);
    assert.equal(allDbRows[2].isLatest, true);
    assert.equal(allDbRows[3].isLatest, true);

    // Default GET returns latest v3 only (2 rows)
    const latestRes = await apiReq('GET', `/prescriptions/by-appointment/${appt.id}`, { token: doctor1Token });
    assert.equal(latestRes.status, 200);
    assert.equal(latestRes.body.data.length, 2);
    assert.equal(latestRes.body.data[0].version, 3);

    // History returns 3 versions descending
    const historyRes = await apiReq('GET', `/prescriptions/history/${appt.id}`, { token: doctor1Token });
    assert.equal(historyRes.status, 200);
    assert.equal(historyRes.body.data.length, 3);
    assert.deepEqual(
      historyRes.body.data.map((g) => g.version),
      [3, 2, 1],
    );

    // AuditLogs for create + 2 updates
    assert.equal(await AuditLog.countDocuments({ action: AUDIT_ACTIONS.PRESCRIPTION_CREATE, targetId: appt.id }), 1);
    assert.equal(await AuditLog.countDocuments({ action: AUDIT_ACTIONS.PRESCRIPTION_UPDATE, targetId: appt.id }), 2);

    // Complete appointment -> update must fail 409, amend requires reason >= 5 chars
    const compRes = await apiReq('PUT', `/appointments/complete/${appt.id}`, { token: doctor1Token });
    assert.equal(compRes.status, 200);

    const updateAfterComp = await apiReq('PUT', `/prescriptions/update/${appt.id}`, {
      token: doctor1Token,
      body: { prescriptions: [{ medicineName: 'Vitamin C 500mg', dosage: '500 mg', duration: '10 ngày' }] },
    });
    assert.equal(updateAfterComp.status, 409);

    const amendNoReason = await apiReq('POST', `/prescriptions/amend/${appt.id}`, {
      token: doctor1Token,
      body: {
        prescriptions: [{ medicineName: 'Vitamin C 500mg', dosage: '500 mg', duration: '10 ngày' }],
        amendmentReason: 'ok',
      },
    });
    assert.equal(amendNoReason.status, 400);
    assert.equal(amendNoReason.body?.error?.code, 'AMENDMENT_REASON_REQUIRED');

    const amendOk = await apiReq('POST', `/prescriptions/amend/${appt.id}`, {
      token: doctor1Token,
      body: {
        prescriptions: [{ medicineName: 'Vitamin C 500mg', dosage: '500 mg', duration: '10 ngày' }],
        amendmentReason: 'Bệnh nhân đã hết sốt, chỉ giữ bổ sung vitamin C',
      },
    });
    assert.equal(amendOk.status, 201);
    assert.equal(amendOk.body.data[0].version, 4);
    assert.equal(amendOk.body.data[0].isAmendment, true);
    assert.equal(await AuditLog.countDocuments({ action: AUDIT_ACTIONS.PRESCRIPTION_AMEND, targetId: appt.id }), 1);
  });

  it('3. EMR lifecycle, ICD-10 search, consultation-without-prescription completion, internalNotes privacy, and attachment URL validation', async () => {
    // ICD-10 diacritic-insensitive search
    const icdRes = await apiReq('GET', '/emr/icd10?q=viem hong', { token: doctor1Token });
    assert.equal(icdRes.status, 200);
    assert.ok(icdRes.body.data.some((entry) => entry.code === 'J02' || entry.code === 'J02.9'));

    const consultAppt = await Appointment.create({
      id: 58603,
      appointmentNo: 'OFF580003',
      patientId: patient1.id,
      doctorId: doctor1.id,
      specialtyId: specialty.id,
      shiftId: shift.id,
      appointmentDate: shift.date,
      appointmentTime: '09:00',
      status: APPOINTMENT_STATUSES.IN_PROGRESS,
      patients: [{ id: profileDad.id, fullName: profileDad.fullName, relationship: 'SELF' }],
    });

    // Cannot complete before prescription OR EMR
    const prematureComplete = await apiReq('PUT', `/appointments/complete/${consultAppt.id}`, { token: doctor1Token });
    assert.equal(prematureComplete.status, 409);

    // Reject javascript: attachment URL
    const badAttach = await apiReq('PUT', `/emr/appointments/${consultAppt.id}`, {
      token: doctor1Token,
      body: {
        diagnosis: 'Khám sức khỏe',
        labAttachments: [{ title: 'XSS', url: 'javascript:alert(1)', category: 'LAB' }],
      },
    });
    assert.equal(badAttach.status, 400);
    assert.equal(badAttach.body?.error?.code, 'INVALID_ATTACHMENT_URL');

    const followUp = futureDate(14);
    const saveEmr = await apiReq('PUT', `/emr/appointments/${consultAppt.id}`, {
      token: doctor1Token,
      body: {
        chiefComplaint: 'Khám tư vấn định kỳ',
        clinicalExamNotes: 'Tim phổi bình thường',
        internalNotes: 'Bí mật nội bộ của bác sĩ',
        diagnosis: 'Viêm họng cấp nhẹ',
        icd10Code: 'J02.9',
        vitals: { bloodPressureSys: 120, bloodPressureDia: 80, heartRate: 76, temperatureC: 36.8, spo2: 99, weightKg: 68 },
        treatmentPlan: 'Nghỉ ngơi, súc họng nước muối ấm',
        noPrescriptionNeeded: true,
        noPrescriptionReason: 'Triệu chứng nhẹ, chưa cần dùng thuốc',
        followUpDate: followUp,
        followUpInstructions: 'Tái khám nếu sốt trên 38.5 độ',
        labAttachments: [{ title: 'Công thức máu', url: 'https://clinic.example.com/labs/cbc-1.pdf', category: 'LAB' }],
      },
    });
    assert.equal(saveEmr.status, 200);
    assert.ok(Number.isSafeInteger(saveEmr.body.data.id) && saveEmr.body.data.id >= 1);
    assert.equal(saveEmr.body.data.internalNotes, 'Bí mật nội bộ của bác sĩ');
    assert.equal(saveEmr.body.data.icd10Code, 'J02.9');
    assert.equal(await AuditLog.countDocuments({ action: AUDIT_ACTIONS.EMR_UPSERT, targetId: consultAppt.id }), 1);

    // Saving a second MedicalRecord on another appointment must assign a distinct numeric id (no E11000 id: null)
    const secondEmr = await apiReq('PUT', '/emr/appointments/58601', {
      token: doctor1Token,
      body: {
        patientIndex: 1,
        patientProfileId: profileChild.id,
        diagnosis: 'Viêm họng cấp trẻ em',
        icd10Code: 'J02',
      },
    });
    assert.equal(secondEmr.status, 200, JSON.stringify(secondEmr.body));
    assert.ok(Number.isSafeInteger(secondEmr.body.data.id) && secondEmr.body.data.id >= 1);
    assert.notEqual(secondEmr.body.data.id, saveEmr.body.data.id);

    // Complete WITHOUT any prescription -> MUST succeed 200!
    const completeOk = await apiReq('PUT', `/appointments/complete/${consultAppt.id}`, { token: doctor1Token });
    assert.equal(completeOk.status, 200);
    assert.equal(completeOk.body.data.status, APPOINTMENT_STATUSES.COMPLETED);
    assert.equal(await Prescription.countDocuments({ appointmentId: consultAppt.id }), 0);

    // Post-completion addendum works and writes EMR_ADDENDUM audit
    const addendumRes = await apiReq('POST', `/emr/appointments/${consultAppt.id}/addendum`, {
      token: doctor1Token,
      body: {
        reason: 'Có kết quả xét nghiệm bổ sung',
        content: 'CRP trong giới hạn bình thường, tiếp tục theo dõi tại nhà.',
      },
    });
    assert.equal(addendumRes.status, 201);
    assert.equal(addendumRes.body.data.addenda.length, 1);
    assert.equal(await AuditLog.countDocuments({ action: AUDIT_ACTIONS.EMR_ADDENDUM, targetId: consultAppt.id }), 1);

    // Patient view strips internalNotes; Receptionist gets 403; other patient/doctor get 404
    const patEmr = await apiReq('GET', `/emr/appointments/${consultAppt.id}`, { token: patient1Token });
    assert.equal(patEmr.status, 200);
    assert.equal('internalNotes' in patEmr.body.data[0], false);
    assert.equal(patEmr.body.data[0].icd10Code, 'J02.9');

    const recEmr = await apiReq('GET', `/emr/appointments/${consultAppt.id}`, { token: receptionistToken });
    assert.equal(recEmr.status, 403);

    const otherPatEmr = await apiReq('GET', `/emr/appointments/${consultAppt.id}`, { token: patient2Token });
    assert.equal(otherPatEmr.status, 404);

    const otherDocEmr = await apiReq('GET', `/emr/appointments/${consultAppt.id}`, { token: doctor2Token });
    assert.equal(otherDocEmr.status, 404);
  });

  it('4. TT 52/2017/TT-BYT PDF export returns valid PDF binary with CCHN/version, caches no-store, audits without drug names, enforces RBAC', async () => {
    const appt = await Appointment.findOne({ id: 58601 }).lean();
    assert.ok(appt);

    await MedicalRecord.create({
      appointmentId: appt.id,
      patientId: patient1.id,
      patientProfileId: profileDad.id,
      patientIndex: 0,
      patientName: profileDad.fullName,
      doctorId: doctor1.id,
      diagnosis: 'Viêm đường hô hấp trên cấp',
      icd10Code: 'J06.9',
      icd10Name: 'Nhiễm khuẩn đường hô hấp trên cấp, không đặc hiệu',
      vitals: { weightKg: 68, temperatureC: 37.2 },
      followUpDate: futureDate(7),
    });

    const docPdf = await apiReq('GET', `/prescriptions/pdf/${appt.id}?patientIndex=0`, { token: doctor1Token });
    assert.equal(docPdf.status, 200);
    assert.match(docPdf.headers.get('content-type') || '', /application\/pdf/);
    assert.equal(docPdf.headers.get('cache-control'), 'no-store');
    assert.ok(docPdf.text.startsWith('%PDF-1.4'));
    assert.ok(docPdf.text.trimEnd().endsWith('%%EOF'));
    assert.ok(docPdf.text.includes('Thong tu 52/2017/TT-BYT'));
    assert.ok(docPdf.text.includes('001234/HCM-CCHN'));
    assert.ok(docPdf.text.includes('J06.9'));
    assert.ok(docPdf.text.includes('Amoxicillin 500mg'));

    // Owning patient can also download PDF (must write PRESCRIPTION_PDF_EXPORT only, not duplicate VIEW_PRESCRIPTION)
    const viewCountBefore = await AuditLog.countDocuments({ action: AUDIT_ACTIONS.VIEW_PRESCRIPTION, targetId: appt.id });
    const patPdf = await apiReq('GET', `/prescriptions/pdf/${appt.id}?patientIndex=1`, { token: patient1Token });
    assert.equal(patPdf.status, 200);
    assert.ok(patPdf.text.includes('Hapacol 250mg'));
    const viewCountAfter = await AuditLog.countDocuments({ action: AUDIT_ACTIONS.VIEW_PRESCRIPTION, targetId: appt.id });
    assert.equal(viewCountAfter, viewCountBefore);

    // PDF audit log MUST NOT leak medicine names
    const pdfLogs = await AuditLog.find({ action: AUDIT_ACTIONS.PRESCRIPTION_PDF_EXPORT, targetId: appt.id }).lean();
    assert.equal(pdfLogs.length, 2);
    const serializedAudit = JSON.stringify(pdfLogs);
    assert.ok(!serializedAudit.includes('Amoxicillin'));
    assert.ok(!serializedAudit.includes('Hapacol'));

    // RBAC checks
    assert.equal((await apiReq('GET', `/prescriptions/pdf/${appt.id}`, { token: receptionistToken })).status, 403);
    assert.equal((await apiReq('GET', `/prescriptions/pdf/${appt.id}`, { token: patient2Token })).status, 404);
    assert.equal((await apiReq('GET', `/prescriptions/pdf/${appt.id}`, { token: doctor2Token })).status, 404);
  });

  it('5. Doctor patient history scopes strictly to the attending doctor (IDOR protected)', async () => {
    const listDoc1 = await apiReq('GET', '/doctor/patients?search=Le%20Minh', { token: doctor1Token });
    assert.equal(listDoc1.status, 200);
    assert.equal(listDoc1.body.data.length, 1);
    assert.equal(listDoc1.body.data[0].patientKey, `profile:${profileChild.id}`);
    assert.ok(listDoc1.body.data[0].allergies.includes('Penicillin'));

    const historyDoc1 = await apiReq('GET', `/doctor/patients/profile:${profileChild.id}/history`, { token: doctor1Token });
    assert.equal(historyDoc1.status, 200);
    assert.equal(historyDoc1.body.data.visits.length, 1);
    assert.equal(historyDoc1.body.data.visits[0].prescriptions[0].medicineName, 'Hapacol 250mg');

    // Doctor 2 has NEVER seen this patient -> MUST get 404
    const historyDoc2 = await apiReq('GET', `/doctor/patients/profile:${profileChild.id}/history`, { token: doctor2Token });
    assert.equal(historyDoc2.status, 404);

    // Non-doctor roles -> 403
    assert.equal((await apiReq('GET', '/doctor/patients', { token: patient1Token })).status, 403);
    assert.equal((await apiReq('GET', '/doctor/patients', { token: receptionistToken })).status, 403);
  });

  it('6. PDF preserves clinical Unicode symbols (50 mcg, 1/2 vien, 1 1/2 vien, 1/10 vien, 2x10^6 IU, SpO2, ⅟₂) and wrapText keeps all 93 chars without truncation', () => {
    const { buildPrescriptionPdfBuffer, foldVietnamese } = require('../src/utils/prescriptionPdf');
    assert.equal(foldVietnamese('2·10⁶ IU'), '2x10^6 IU');
    assert.equal(foldVietnamese('2×10⁶ IU'), '2x10^6 IU');
    assert.equal(foldVietnamese('2·10⁶ IU'), foldVietnamese('2×10⁶ IU'));
    assert.equal(foldVietnamese('• Uống sau ăn'), '- Uong sau an');

    const longWord = 'A'.repeat(93);
    const pdfBuf = buildPrescriptionPdfBuffer({
      appointmentNo: 'OFF580999',
      appointmentDate: futureDate(0),
      patient: { fullName: 'Test Unicode', gender: 'Male' },
      doctor: { fullName: 'BS Test', degree: 'BS', practiceLicenseNo: '00001/TEST' },
      version: 1,
      emr: { diagnosis: 'Theo dõi SpO₂' },
      medicines: [
        {
          medicineName: 'Levothyroxine',
          strength: '50 µg',
          dose: '½ viên',
          frequency: '⅒ viên mỗi tối',
          quantity: '2·10⁶ IU',
          duration: '30 ngày',
          instructions: longWord,
        },
        {
          medicineName: 'Calcium D3',
          dosage: '1½ viên',
          duration: '14 ngày',
        },
        {
          medicineName: 'Alpha Chymo',
          dose: '⅟₂ viên',
          frequency: '1⅟₂ viên sáng',
          duration: '7 ngày',
        },
      ],
    });
    const pdfText = pdfBuf.toString('latin1');
    assert.ok(pdfText.includes('50 mcg'), 'expected µg to normalize to mcg');
    assert.ok(pdfText.includes('1/2 vien'), 'expected ½ viên to normalize to 1/2 vien');
    assert.ok(pdfText.includes('1 1/2 vien'), 'expected 1½ viên to normalize to 1 1/2 vien');
    assert.ok(pdfText.includes('1/10 vien'), 'expected ⅒ viên to normalize to 1/10 vien');
    assert.ok(pdfText.includes('2x10^6 IU'), 'expected 2·10⁶ IU to normalize to 2x10^6 IU');
    assert.ok(!pdfText.includes('2-10^6 IU'), 'must never map middle-dot multiplication to minus');
    assert.ok(pdfText.includes('SpO2'), 'expected SpO₂ to normalize to SpO2');
    assert.ok(pdfText.includes('Lieu moi lan: 1/2 vien'), 'expected ⅟₂ viên to normalize to 1/2 vien (not 2 vien)');
    assert.ok(!pdfText.includes('Lieu moi lan: 2 vien'), 'must never drop ⅟ leaving 2 vien');
    assert.ok(pdfText.includes('Tan suat: 1 1/2 vien sang'), 'expected 1⅟₂ viên to normalize to 1 1/2 vien');

    // Reconstruct every emitted PDF text string literal `(…) Tj` and verify all 93 As survived
    const tjLiterals = [...pdfText.matchAll(/\(([^()]*)\) Tj/g)].map((m) => m[1]);
    const joinedRuns = tjLiterals.join('');
    assert.ok(joinedRuns.includes(longWord), `expected wrapped PDF text to retain all 93 A chars, got literals: ${JSON.stringify(tjLiterals.filter((s) => s.includes('AAAA')))}`);
  });

  it('7. Unattributed appointment.intake allergies still warn on multi-patient target, and foreign patientProfileId is rejected', async () => {
    const appt = await Appointment.create({
      id: 58610,
      appointmentNo: 'OFF580010',
      patientId: patient1.id,
      doctorId: doctor1.id,
      specialtyId: specialty.id,
      shiftId: shift.id,
      appointmentDate: shift.date,
      appointmentTime: '09:30',
      status: APPOINTMENT_STATUSES.IN_PROGRESS,
      intake: { symptoms: 'Sốt', allergies: ['Penicillin'] },
      patients: [
        {
          id: null,
          fullName: 'Người khám inline A',
          gender: 'Male',
          dob: '1992-01-01',
          phoneNumber: '0901111222',
          relationship: 'SELF',
          intake: { symptoms: 'Đau họng', allergies: [] },
        },
        {
          id: null,
          fullName: 'Người khám inline B',
          gender: 'Female',
          dob: '1994-02-02',
          phoneNumber: '0901111333',
          relationship: 'SPOUSE',
          intake: { symptoms: 'Ho', allergies: [] },
        },
      ],
    });

    // Unattributed appointment.intake.allergies must still block Amoxicillin when targeting patientIndex=0
    const blocked = await apiReq('POST', `/prescriptions/batch-create/${appt.id}`, {
      token: doctor1Token,
      body: {
        patientIndex: 0,
        prescriptions: [{ medicineName: 'Amoxicillin 500mg', dosage: '500 mg', duration: '5 ngày' }],
      },
    });
    assert.equal(blocked.status, 409, JSON.stringify(blocked.body));
    assert.equal(blocked.body?.error?.code, 'ALLERGY_WARNING');

    // Foreign patientProfileId supplied for an inline patient (patients[0].id === null) must be rejected 400
    const spoofed = await apiReq('POST', `/prescriptions/batch-create/${appt.id}`, {
      token: doctor1Token,
      body: {
        patientIndex: 0,
        patientProfileId: 9999,
        prescriptions: [{ medicineName: 'Paracetamol 500mg', dosage: '500 mg', duration: '3 ngày' }],
      },
    });
    assert.equal(spoofed.status, 400, JSON.stringify(spoofed.body));
    assert.equal(spoofed.body?.error?.code, 'PATIENT_TARGET_MISMATCH');

    // Legacy multi-patient appointment WITHOUT unattributedAllergies where top-level and patients[1] share Penicillin:
    // fail-safe must STILL warn patientIndex=0 instead of subtracting patients[1]'s allergy
    const legacyOverlap = await Appointment.create({
      id: 58619,
      appointmentNo: 'OFF580019',
      patientId: patient1.id,
      doctorId: doctor1.id,
      specialtyId: specialty.id,
      shiftId: shift.id,
      appointmentDate: shift.date,
      appointmentTime: '09:45',
      status: APPOINTMENT_STATUSES.IN_PROGRESS,
      intake: { symptoms: 'Sốt', allergies: ['Penicillin'] },
      patients: [
        { id: null, fullName: 'Legacy A', gender: 'Male', dob: '1990-01-01', relationship: 'SELF', intake: { allergies: [] } },
        { id: null, fullName: 'Legacy B', gender: 'Female', dob: '1992-02-02', relationship: 'SPOUSE', intake: { allergies: ['Penicillin'] } },
      ],
    });
    const legacyBlocked = await apiReq('POST', `/prescriptions/batch-create/${legacyOverlap.id}`, {
      token: doctor1Token,
      body: {
        patientIndex: 0,
        prescriptions: [{ medicineName: 'Amoxicillin 500mg', dosage: '500 mg', duration: '5 ngày' }],
      },
    });
    assert.equal(legacyBlocked.status, 409, JSON.stringify(legacyBlocked.body));
    assert.equal(legacyBlocked.body?.error?.code, 'ALLERGY_WARNING');
  });

  it('8. Non-transaction partial insertMany failure rolls back partial v2 rows and concurrent updates yield 1 winner + 1 409', async () => {
    const prevTxFlag = process.env.ENABLE_MONGO_TRANSACTIONS;
    process.env.ENABLE_MONGO_TRANSACTIONS = 'false';

    try {
      const appt = await Appointment.create({
        id: 58611,
        appointmentNo: 'OFF580011',
        patientId: patient1.id,
        doctorId: doctor1.id,
        specialtyId: specialty.id,
        shiftId: shift.id,
        appointmentDate: shift.date,
        appointmentTime: '10:00',
        status: APPOINTMENT_STATUSES.IN_PROGRESS,
        patients: [{ id: profileDad.id, fullName: profileDad.fullName, relationship: 'SELF' }],
      });

      // Seed v1
      const v1 = await apiReq('POST', `/prescriptions/batch-create/${appt.id}`, {
        token: doctor1Token,
        body: {
          prescriptions: [{ medicineName: 'Paracetamol 500mg', dosage: '500 mg', duration: '3 ngày' }],
        },
      });
      assert.equal(v1.status, 201, JSON.stringify(v1.body));

      // Inject partial insertMany failure: actually write docs[0] to DB then throw before docs[1]
      const origInsertMany = Prescription.insertMany.bind(Prescription);
      Prescription.insertMany = async (docs, opts) => {
        if (Array.isArray(docs) && docs.length >= 2 && docs[0].appointmentId === appt.id && docs[0].version === 2) {
          await origInsertMany([docs[0]], opts);
          throw new Error('simulated mid-batch insertMany failure');
        }
        return origInsertMany(docs, opts);
      };

      let partialFailRes;
      try {
        partialFailRes = await apiReq('PUT', `/prescriptions/update/${appt.id}`, {
          token: doctor1Token,
          body: {
            prescriptions: [
              { medicineName: 'Paracetamol 500mg', dosage: '500 mg', duration: '5 ngày' },
              { medicineName: 'Vitamin C 500mg', dosage: '500 mg', duration: '7 ngày' },
            ],
          },
        });
      } finally {
        Prescription.insertMany = origInsertMany;
      }
      assert.equal(partialFailRes.status, 500);

      // Partially inserted v2 row must be cleaned up and v1 must remain isLatest: true
      const afterFailRows = await Prescription.find({ appointmentId: appt.id }).sort({ version: 1 }).lean();
      assert.equal(afterFailRows.length, 1, `expected only v1 row left, got ${JSON.stringify(afterFailRows)}`);
      assert.equal(afterFailRows[0].version, 1);
      assert.equal(afterFailRows[0].isLatest, true);
      assert.equal(afterFailRows[0].supersededAt, null);

      // Concurrent non-transaction updates: ensure JobLock unique index exists, then race two updates
      const { JobLock } = require('../src/models');
      await JobLock.syncIndexes();

      const [resA, resB] = await Promise.all([
        apiReq('PUT', `/prescriptions/update/${appt.id}`, {
          token: doctor1Token,
          body: {
            prescriptions: [{ medicineName: 'Paracetamol 500mg', dosage: '500 mg', duration: '4 ngày' }],
          },
        }),
        apiReq('PUT', `/prescriptions/update/${appt.id}`, {
          token: doctor1Token,
          body: {
            prescriptions: [{ medicineName: 'Ibuprofen 400mg', dosage: '400 mg', duration: '4 ngày' }],
          },
        }),
      ]);

      const statuses = [resA.status, resB.status].sort((a, b) => a - b);
      assert.deepEqual(statuses, [200, 409], `expected [200, 409], got A=${JSON.stringify(resA.body)} B=${JSON.stringify(resB.body)}`);
      const loser = resA.status === 409 ? resA : resB;
      assert.equal(loser.body?.error?.code, 'CONCURRENT_PRESCRIPTION_UPDATE');

      const latestV2 = await Prescription.find({ appointmentId: appt.id, isLatest: true }).lean();
      assert.equal(latestV2.length, 1);
      assert.equal(latestV2[0].version, 2);
    } finally {
      if (prevTxFlag === undefined) delete process.env.ENABLE_MONGO_TRANSACTIONS;
      else process.env.ENABLE_MONGO_TRANSACTIONS = prevTxFlag;
    }
  });

  it('9. EMR validates uploadedAt, inline completion writes EMR_UPSERT, GET EMR writes VIEW_EMR without PHI leak, and post-COMPLETED race is blocked', async () => {
    const appt = await Appointment.create({
      id: 58612,
      appointmentNo: 'OFF580012',
      patientId: patient1.id,
      doctorId: doctor1.id,
      specialtyId: specialty.id,
      shiftId: shift.id,
      appointmentDate: shift.date,
      appointmentTime: '10:30',
      status: APPOINTMENT_STATUSES.IN_PROGRESS,
      patients: [{ id: profileDad.id, fullName: profileDad.fullName, relationship: 'SELF' }],
    });

    // Invalid labAttachments[].uploadedAt -> 400 VALIDATION_ERROR (not 500)
    const badDate = await apiReq('PUT', `/emr/appointments/${appt.id}`, {
      token: doctor1Token,
      body: {
        diagnosis: 'Khám kiểm tra',
        labAttachments: [
          {
            title: 'Xét nghiệm máu',
            url: 'https://clinic.example.com/labs/bad-date.pdf',
            uploadedAt: 'not-a-date',
          },
        ],
      },
    });
    assert.equal(badDate.status, 400, JSON.stringify(badDate.body));
    assert.equal(badDate.body?.error?.code, 'VALIDATION_ERROR');

    // Inline completeAppointment with noPrescriptionNeeded creates EMR + EMR_UPSERT audit
    const inlineDone = await apiReq('PUT', `/appointments/complete/${appt.id}`, {
      token: doctor1Token,
      body: {
        noPrescriptionNeeded: true,
        noPrescriptionReason: 'Tư vấn theo dõi thêm tại nhà',
        diagnosis: 'Viêm họng nhẹ bí mật',
        internalNotes: 'Ghi chú nội bộ cực mật',
      },
    });
    assert.equal(inlineDone.status, 200, JSON.stringify(inlineDone.body));
    assert.equal(inlineDone.body.data.status, APPOINTMENT_STATUSES.COMPLETED);
    assert.equal(await AuditLog.countDocuments({ action: AUDIT_ACTIONS.EMR_UPSERT, targetId: appt.id }), 1);
    const savedRec = await MedicalRecord.findOne({ appointmentId: appt.id, patientIndex: 0 }).lean();
    assert.ok(savedRec);
    assert.equal(savedRec.noPrescriptionNeeded, true);

    // GET /emr/appointments/:id writes VIEW_EMR audit without leaking diagnosis/internalNotes
    const viewBefore = await AuditLog.countDocuments({ action: AUDIT_ACTIONS.VIEW_EMR, targetId: appt.id });
    const getEmr = await apiReq('GET', `/emr/appointments/${appt.id}`, { token: doctor1Token });
    assert.equal(getEmr.status, 200);
    const viewAfter = await AuditLog.countDocuments({ action: AUDIT_ACTIONS.VIEW_EMR, targetId: appt.id });
    assert.equal(viewAfter, viewBefore + 1);
    const viewLogs = await AuditLog.find({ action: AUDIT_ACTIONS.VIEW_EMR, targetId: appt.id }).lean();
    const viewSerialized = JSON.stringify(viewLogs);
    assert.ok(!viewSerialized.includes('Viêm họng nhẹ bí mật'));
    assert.ok(!viewSerialized.includes('Ghi chú nội bộ cực mật'));

    // Concurrent upsertRecord vs completeAppointment on another appointment: once COMPLETED, upsertRecord returns 409
    const raceAppt = await Appointment.create({
      id: 58613,
      appointmentNo: 'OFF580013',
      patientId: patient1.id,
      doctorId: doctor1.id,
      specialtyId: specialty.id,
      shiftId: shift.id,
      appointmentDate: shift.date,
      appointmentTime: '11:00',
      status: APPOINTMENT_STATUSES.IN_PROGRESS,
      patients: [{ id: profileDad.id, fullName: profileDad.fullName, relationship: 'SELF' }],
    });
    await apiReq('POST', `/prescriptions/batch-create/${raceAppt.id}`, {
      token: doctor1Token,
      body: { prescriptions: [{ medicineName: 'Vitamin C 500mg', dosage: '500 mg', duration: '3 ngày' }] },
    });

    const [completeRace, upsertRace] = await Promise.all([
      apiReq('PUT', `/appointments/complete/${raceAppt.id}`, { token: doctor1Token }),
      apiReq('PUT', `/emr/appointments/${raceAppt.id}`, {
        token: doctor1Token,
        body: { diagnosis: 'Ghi sau khi complete' },
      }),
    ]);
    assert.equal(completeRace.status, 200);
    const finalAppt = await Appointment.findOne({ id: raceAppt.id }).lean();
    assert.equal(finalAppt.status, APPOINTMENT_STATUSES.COMPLETED);
    // Either upsert won the lock BEFORE complete (200) or ran AFTER complete and got rejected (409)
    assert.ok([200, 409].includes(upsertRace.status), `unexpected status ${upsertRace.status}`);
    // Subsequent upsert MUST always return 409
    const lateUpsert = await apiReq('PUT', `/emr/appointments/${raceAppt.id}`, {
      token: doctor1Token,
      body: { diagnosis: 'Ghi đè sau hoàn tất' },
    });
    assert.equal(lateUpsert.status, 409);
  });

  it('10. DoctorPatients preserves identity for legacy inline snapshots, distinct same-name inline patients, single-patient intake, and archived profiles', async () => {
    const ownerPat = await User.create({
      id: 58209,
      email: 'pat.identity.i58@test.com',
      password: await bcrypt.hash('Secret@123', 8),
      fullName: 'Chủ tài khoản Identity',
      phoneNumber: '0909888777',
      userType: ROLES.PATIENT,
      gender: 'Female',
      isEnable: true,
    });

    // (a) Saved profile + legacy appointment snapshot with id: null matching same (ownerId, fullName, dob, phoneNumber)
    const savedProfile = await PatientProfile.create({
      id: 58490,
      ownerId: ownerPat.id,
      fullName: 'Nguyễn Thị Hoa',
      gender: 'Female',
      dob: '1991-03-15',
      phoneNumber: '0909888777',
      relationship: 'SELF',
      allergies: ['Ibuprofen'],
      isArchived: false,
    });
    await Appointment.create([
      {
        id: 58620,
        appointmentNo: 'OFF580020',
        patientId: ownerPat.id,
        doctorId: doctor1.id,
        specialtyId: specialty.id,
        shiftId: shift.id,
        appointmentDate: shift.date,
        appointmentTime: '08:00',
        status: APPOINTMENT_STATUSES.COMPLETED,
        patients: [{ id: null, fullName: 'Nguyễn Thị Hoa', gender: 'Female', dob: '1991-03-15', phoneNumber: '0909888777', relationship: 'SELF' }],
      },
      {
        id: 58621,
        appointmentNo: 'OFF580021',
        patientId: ownerPat.id,
        doctorId: doctor1.id,
        specialtyId: specialty.id,
        shiftId: shift.id,
        appointmentDate: shift.date,
        appointmentTime: '08:20',
        status: APPOINTMENT_STATUSES.COMPLETED,
        patients: [{ id: savedProfile.id, fullName: 'Nguyễn Thị Hoa', gender: 'Female', dob: '1991-03-15', phoneNumber: '0909888777', relationship: 'SELF' }],
      },
    ]);

    // (b) Two inline patients with the exact same fullName but different dob
    const sameNameAppt = await Appointment.create({
      id: 58622,
      appointmentNo: 'OFF580022',
      patientId: ownerPat.id,
      doctorId: doctor1.id,
      specialtyId: specialty.id,
      shiftId: shift.id,
      appointmentDate: shift.date,
      appointmentTime: '08:40',
      status: APPOINTMENT_STATUSES.COMPLETED,
      patients: [
        { id: null, fullName: 'Trần Trung Tên', gender: 'Male', dob: '1990-01-01', phoneNumber: '0901000001', relationship: 'OTHER' },
        { id: null, fullName: 'Trần Trung Tên', gender: 'Male', dob: '2015-06-06', phoneNumber: '0901000002', relationship: 'CHILD' },
      ],
    });
    await MedicalRecord.create([
      { appointmentId: sameNameAppt.id, patientId: ownerPat.id, patientIndex: 0, doctorId: doctor1.id, diagnosis: 'Bệnh người lớn' },
      { appointmentId: sameNameAppt.id, patientId: ownerPat.id, patientIndex: 1, doctorId: doctor1.id, diagnosis: 'Bệnh trẻ em' },
    ]);

    // (c) Single-patient appointment with p.intake: null inherits appointment.intake.allergies
    await Appointment.create({
      id: 58623,
      appointmentNo: 'OFF580023',
      patientId: ownerPat.id,
      doctorId: doctor1.id,
      specialtyId: specialty.id,
      shiftId: shift.id,
      appointmentDate: shift.date,
      appointmentTime: '09:00',
      status: APPOINTMENT_STATUSES.COMPLETED,
      intake: { symptoms: 'Ngứa', allergies: ['Aspirin'] },
      patients: [{ id: null, fullName: 'Đơn lẻ Intake', gender: 'Female', dob: '1998-09-09', phoneNumber: '0908000111', relationship: 'OTHER', intake: null }],
    });

    // (d) Archived PatientProfile still reports allergies consistently in both listPatients and getPatientHistory
    const archivedProfile = await PatientProfile.create({
      id: 58491,
      ownerId: ownerPat.id,
      fullName: 'Hồ sơ Đã lưu trữ',
      gender: 'Male',
      dob: '1980-12-12',
      phoneNumber: '0907000222',
      relationship: 'PARENT',
      allergies: ['Sulfa'],
      isArchived: true,
    });
    await Appointment.create({
      id: 58624,
      appointmentNo: 'OFF580024',
      patientId: ownerPat.id,
      doctorId: doctor1.id,
      specialtyId: specialty.id,
      shiftId: shift.id,
      appointmentDate: shift.date,
      appointmentTime: '09:20',
      status: APPOINTMENT_STATUSES.COMPLETED,
      patients: [{ id: archivedProfile.id, fullName: archivedProfile.fullName, gender: 'Male', dob: archivedProfile.dob, phoneNumber: archivedProfile.phoneNumber, relationship: 'PARENT' }],
    });

    const listRes = await apiReq('GET', '/doctor/patients?limit=100', { token: doctor1Token });
    assert.equal(listRes.status, 200);
    const items = listRes.body.data;

    // Check (a): merged into single profile:${savedProfile.id} with visitCount=2
    const hoaRows = items.filter((i) => i.fullName === 'Nguyễn Thị Hoa');
    assert.equal(hoaRows.length, 1);
    assert.equal(hoaRows[0].patientKey, `profile:${savedProfile.id}`);
    assert.equal(hoaRows[0].visitCount, 2);

    // Check (b): two distinct keys with separate EMR diagnoses
    const sameNameRows = items.filter((i) => i.fullName === 'Trần Trung Tên');
    assert.equal(sameNameRows.length, 2);
    assert.notEqual(sameNameRows[0].patientKey, sameNameRows[1].patientKey);
    const diagSet = new Set();
    for (const row of sameNameRows) {
      const hist = await apiReq('GET', `/doctor/patients/${encodeURIComponent(row.patientKey)}/history`, { token: doctor1Token });
      assert.equal(hist.status, 200);
      assert.equal(hist.body.data.visits.length, 1);
      diagSet.add(hist.body.data.visits[0].medicalRecord?.diagnosis);
    }
    assert.deepEqual([...diagSet].sort(), ['Bệnh người lớn', 'Bệnh trẻ em']);

    // Check (c): single-patient inherited Aspirin allergy
    const singleRow = items.find((i) => i.fullName === 'Đơn lẻ Intake');
    assert.ok(singleRow);
    assert.ok(singleRow.allergies.includes('Aspirin'));
    const singleHist = await apiReq('GET', `/doctor/patients/${encodeURIComponent(singleRow.patientKey)}/history`, { token: doctor1Token });
    assert.ok(singleHist.body.data.patient.allergies.includes('Aspirin'));

    // Check (d): archived profile retains Sulfa allergy consistently
    const archRow = items.find((i) => i.patientKey === `profile:${archivedProfile.id}`);
    assert.ok(archRow);
    assert.ok(archRow.allergies.includes('Sulfa'));
    const archHist = await apiReq('GET', `/doctor/patients/${encodeURIComponent(archRow.patientKey)}/history`, { token: doctor1Token });
    assert.ok(archHist.body.data.patient.allergies.includes('Sulfa'));
  });

  it('11. Overlapping body.intake.allergies and patient[1].intake.allergies still warns patientIndex=0, while isolated patient[1] allergy does not', async () => {
    const patientAppointmentService = require('../src/services/patientAppointment.service');
    const bookingShiftDate = futureDate(3);
    const bookingShift = await DoctorShift.create({
      id: 58511,
      doctorId: doctor1.id,
      date: bookingShiftDate,
      shift: 'MORNING',
      startTime: '08:00',
      endTime: '11:00',
      status: 'ACTIVE',
      slots: [
        { id: 5851101, slotNumber: 1, startTime: '08:00', endTime: '08:20', status: 'AVAILABLE' },
        { id: 5851102, slotNumber: 2, startTime: '08:20', endTime: '08:40', status: 'AVAILABLE' },
        { id: 5851103, slotNumber: 3, startTime: '08:40', endTime: '09:00', status: 'AVAILABLE' },
        { id: 5851104, slotNumber: 4, startTime: '09:00', endTime: '09:20', status: 'AVAILABLE' },
      ],
    });

    const patOverlap = await User.create({
      id: 58211,
      email: 'pat.overlap.i58@test.com',
      password: await bcrypt.hash('Secret@123', 8),
      fullName: 'Overlap Booking Owner',
      phoneNumber: '0904111222',
      userType: ROLES.PATIENT,
      gender: 'Male',
      isEnable: true,
    });

    // Case A: body.intake.allergies=['Penicillin'] AND patients[1].intake.allergies=['Penicillin']
    const overlapBooked = await patientAppointmentService.bookAppointment(
      patOverlap,
      { specialtyId: specialty.id, doctorId: doctor1.id },
      {
        shiftId: bookingShift.id,
        slotIds: [5851101, 5851102],
        type: 'OFFLINE',
        reason: 'Khám 2 người có dị ứng trùng top-level',
        intake: { symptoms: 'Sốt', allergies: ['Penicillin'] },
        patients: [
          {
            fullName: 'Overlap Patient One',
            gender: 'Male',
            dob: '1990-01-10',
            phoneNumber: '0904111223',
            relationship: 'SELF',
            intake: { symptoms: 'Ho nhẹ', allergies: [] },
          },
          {
            fullName: 'Overlap Patient Two',
            gender: 'Female',
            dob: '1993-05-12',
            phoneNumber: '0904111224',
            relationship: 'SPOUSE',
            intake: { symptoms: 'Đau họng', allergies: ['Penicillin'] },
          },
        ],
      },
    );
    const overlapApptId = overlapBooked.id;
    const overlapDoc = await Appointment.findOne({ id: overlapApptId }).lean();
    assert.deepEqual(overlapDoc.intake.unattributedAllergies, ['Penicillin']);
    await Appointment.updateOne({ id: overlapApptId }, { $set: { status: APPOINTMENT_STATUSES.IN_PROGRESS } });

    const overlapBlocked = await apiReq('POST', `/prescriptions/batch-create/${overlapApptId}`, {
      token: doctor1Token,
      body: {
        patientIndex: 0,
        prescriptions: [{ medicineName: 'Amoxicillin 500mg', dosage: '500 mg', duration: '5 ngày' }],
      },
    });
    assert.equal(overlapBlocked.status, 409, JSON.stringify(overlapBlocked.body));
    assert.equal(overlapBlocked.body?.error?.code, 'ALLERGY_WARNING');

    // Case B: empty body.intake.allergies, ONLY patients[1] has Penicillin -> patientIndex=0 succeeds
    const isolatedBooked = await patientAppointmentService.bookAppointment(
      patOverlap,
      { specialtyId: specialty.id, doctorId: doctor1.id },
      {
        shiftId: bookingShift.id,
        slotIds: [5851103, 5851104],
        type: 'OFFLINE',
        reason: 'Khám 2 người dị ứng cô lập',
        intake: { symptoms: 'Khám tổng quát', allergies: [] },
        patients: [
          {
            fullName: 'Isolated Patient One',
            gender: 'Male',
            dob: '1990-01-11',
            phoneNumber: '0904111225',
            relationship: 'SELF',
            intake: { symptoms: 'Ho nhẹ', allergies: [] },
          },
          {
            fullName: 'Isolated Patient Two',
            gender: 'Female',
            dob: '1993-05-13',
            phoneNumber: '0904111226',
            relationship: 'SPOUSE',
            intake: { symptoms: 'Đau họng', allergies: ['Penicillin'] },
          },
        ],
      },
    );
    const isolatedApptId = isolatedBooked.id;
    const isolatedDoc = await Appointment.findOne({ id: isolatedApptId }).lean();
    assert.deepEqual(isolatedDoc.intake.unattributedAllergies, []);
    await Appointment.updateOne({ id: isolatedApptId }, { $set: { status: APPOINTMENT_STATUSES.IN_PROGRESS } });

    const isolatedOk = await apiReq('POST', `/prescriptions/batch-create/${isolatedApptId}`, {
      token: doctor1Token,
      body: {
        patientIndex: 0,
        prescriptions: [{ medicineName: 'Amoxicillin 500mg', dosage: '500 mg', duration: '5 ngày' }],
      },
    });
    assert.equal(isolatedOk.status, 201, JSON.stringify(isolatedOk.body));
  });

  it('12. Twins with same fullName, same dob, no phoneNumber, different gender get separate profiles & patientKeys (including legacy id:null)', async () => {
    const patientAppointmentService = require('../src/services/patientAppointment.service');
    const twinShift = await DoctorShift.create({
      id: 58512,
      doctorId: doctor1.id,
      date: futureDate(4),
      shift: 'MORNING',
      startTime: '08:00',
      endTime: '10:00',
      status: 'ACTIVE',
      slots: [
        { id: 5851201, slotNumber: 1, startTime: '08:00', endTime: '08:20', status: 'AVAILABLE' },
        { id: 5851202, slotNumber: 2, startTime: '08:20', endTime: '08:40', status: 'AVAILABLE' },
      ],
    });

    const patTwins = await User.create({
      id: 58212,
      email: 'pat.twins.i58@test.com',
      password: await bcrypt.hash('Secret@123', 8),
      fullName: 'Twin Parent',
      phoneNumber: '0905222333',
      userType: ROLES.PATIENT,
      gender: 'Female',
      isEnable: true,
    });

    const booked = await patientAppointmentService.bookAppointment(
      patTwins,
      { specialtyId: specialty.id, doctorId: doctor1.id },
      {
        shiftId: twinShift.id,
        slotIds: [5851201, 5851202],
        type: 'OFFLINE',
        reason: 'Khám hai bé song sinh',
        patients: [
          {
            fullName: 'Bé Song Sinh',
            gender: 'Male',
            dob: '2021-07-07',
            relationship: 'CHILD',
          },
          {
            fullName: 'Bé Song Sinh',
            gender: 'Female',
            dob: '2021-07-07',
            relationship: 'CHILD',
          },
        ],
      },
    );

    const apptDoc = await Appointment.findOne({ id: booked.id }).lean();
    assert.ok(apptDoc.patients[0].id, 'expected male twin to auto-save profile id');
    assert.ok(apptDoc.patients[1].id, 'expected female twin to auto-save profile id');
    assert.notEqual(apptDoc.patients[0].id, apptDoc.patients[1].id, 'twins of different genders must not share PatientProfile.id');

    await MedicalRecord.create([
      { appointmentId: apptDoc.id, patientId: patTwins.id, patientIndex: 0, patientProfileId: apptDoc.patients[0].id, doctorId: doctor1.id, diagnosis: 'Chẩn đoán bé trai' },
      { appointmentId: apptDoc.id, patientId: patTwins.id, patientIndex: 1, patientProfileId: apptDoc.patients[1].id, doctorId: doctor1.id, diagnosis: 'Chẩn đoán bé gái' },
    ]);

    // Also add a legacy id:null Female snapshot matching an existing Male-only profile to verify profileMatchKey checks gender
    const maleOnlyProfile = await PatientProfile.create({
      id: 58492,
      ownerId: patTwins.id,
      fullName: 'Nguyễn Legacy Gender',
      gender: 'Male',
      dob: '2000-02-02',
      phoneNumber: null,
      relationship: 'OTHER',
      isArchived: false,
    });
    await Appointment.create({
      id: 58629,
      appointmentNo: 'OFF580029',
      patientId: patTwins.id,
      doctorId: doctor1.id,
      specialtyId: specialty.id,
      shiftId: shift.id,
      appointmentDate: shift.date,
      appointmentTime: '11:40',
      status: APPOINTMENT_STATUSES.COMPLETED,
      patients: [{ id: null, fullName: 'Nguyễn Legacy Gender', gender: 'Female', dob: '2000-02-02', phoneNumber: null, relationship: 'OTHER' }],
    });

    const listRes = await apiReq('GET', '/doctor/patients?limit=100', { token: doctor1Token });
    assert.equal(listRes.status, 200);
    const twinRows = listRes.body.data.filter((r) => r.fullName === 'Bé Song Sinh');
    assert.equal(twinRows.length, 2);
    assert.notEqual(twinRows[0].patientKey, twinRows[1].patientKey);

    const diags = new Set();
    for (const row of twinRows) {
      const hist = await apiReq('GET', `/doctor/patients/${encodeURIComponent(row.patientKey)}/history`, { token: doctor1Token });
      assert.equal(hist.status, 200);
      assert.equal(hist.body.data.visits.length, 1);
      diags.add(hist.body.data.visits[0].medicalRecord?.diagnosis);
    }
    assert.deepEqual([...diags].sort(), ['Chẩn đoán bé gái', 'Chẩn đoán bé trai']);

    const legacyGenderRow = listRes.body.data.find((r) => r.fullName === 'Nguyễn Legacy Gender');
    assert.ok(legacyGenderRow);
    assert.notEqual(legacyGenderRow.patientKey, `profile:${maleOnlyProfile.id}`);
    assert.ok(legacyGenderRow.patientKey.startsWith('inline:'));
  });

  it('13. Fencing survives >15s lock expiry for Prescription versioning, Rx vs COMPLETED cross-race, and EMR vs COMPLETED', async () => {
    const { JobLock } = require('../src/models');
    const { createFakeClock, getClock, setClock } = require('../src/services/clock.service');
    await Promise.all([JobLock.syncIndexes(), Prescription.syncIndexes()]);

    const prevTxFlag = process.env.ENABLE_MONGO_TRANSACTIONS;
    process.env.ENABLE_MONGO_TRANSACTIONS = 'false';
    const origClock = getClock();
    const fakeClock = createFakeClock(new Date());
    setClock(fakeClock);

    const createDeferred = () => {
      let resolve;
      const promise = new Promise((r) => { resolve = r; });
      return { promise, resolve };
    };

    const auditService = require('../src/services/audit.service');
    const { appointmentStateService } = require('../src/services/appointmentState.service');
    const origRecordAudit = auditService.recordAudit.bind(auditService);
    const origTransition = appointmentStateService.transition.bind(appointmentStateService);
    const origRxUpdateMany = Prescription.updateMany.bind(Prescription);
    const origEmrCreate = MedicalRecord.create.bind(MedicalRecord);
    const origEmrFindOneAndUpdate = MedicalRecord.findOneAndUpdate.bind(MedicalRecord);

    try {
      // 13a. Prescription update held >15s while lock expires and Request 2 wins v2
      const rxAppt = await Appointment.create({
        id: 58630,
        appointmentNo: 'OFF580030',
        patientId: patient1.id,
        doctorId: doctor1.id,
        specialtyId: specialty.id,
        shiftId: shift.id,
        appointmentDate: shift.date,
        appointmentTime: '08:15',
        status: APPOINTMENT_STATUSES.IN_PROGRESS,
        patients: [{ id: profileDad.id, fullName: profileDad.fullName, relationship: 'SELF' }],
      });
      const v1Seed = await apiReq('POST', `/prescriptions/batch-create/${rxAppt.id}`, {
        token: doctor1Token,
        body: { prescriptions: [{ medicineName: 'Vitamin C 500mg', dosage: '500 mg', duration: '3 ngày' }] },
      });
      assert.equal(v1Seed.status, 201, JSON.stringify(v1Seed.body));

      const rxReq1Paused = createDeferred();
      const rxReq1Resume = createDeferred();
      const origRxFind = Prescription.find.bind(Prescription);
      let pausedOnce = false;
      Prescription.find = function (...args) {
        const q = origRxFind(...args);
        const filter = args[0] || {};
        if (!pausedOnce && filter.appointmentId === rxAppt.id) {
          pausedOnce = true;
          const origLean = q.lean.bind(q);
          q.lean = async () => {
            const res = await origLean();
            rxReq1Paused.resolve();
            await rxReq1Resume.promise;
            return res;
          };
        }
        return q;
      };

      const req1Promise = apiReq('PUT', `/prescriptions/update/${rxAppt.id}`, {
        token: doctor1Token,
        body: { prescriptions: [{ medicineName: 'Paracetamol 500mg', dosage: '500 mg', duration: '5 ngày' }] },
      });

      await rxReq1Paused.promise;
      fakeClock.advanceByMs(16000);

      const req2Res = await apiReq('PUT', `/prescriptions/update/${rxAppt.id}`, {
        token: doctor1Token,
        body: { prescriptions: [{ medicineName: 'Ibuprofen 400mg', dosage: '400 mg', duration: '4 ngày' }] },
      });
      assert.equal(req2Res.status, 200, JSON.stringify(req2Res.body));
      assert.equal(req2Res.body.data[0].version, 2);

      rxReq1Resume.resolve();
      const req1Res = await req1Promise;
      Prescription.find = origRxFind;

      assert.equal(req1Res.status, 409, JSON.stringify(req1Res.body));
      assert.equal(req1Res.body?.error?.code, 'CONCURRENT_PRESCRIPTION_UPDATE');
      const rxLatest = await Prescription.find({ appointmentId: rxAppt.id, isLatest: true }).lean();
      assert.equal(rxLatest.length, 1);
      assert.equal(rxLatest[0].version, 2);
      assert.equal(rxLatest[0].medicineName, 'Ibuprofen 400mg');

      // 13b. Prescription update paused while appointment completes -> blocked 409, retains v1 only
      const crossAppt = await Appointment.create({
        id: 58631,
        appointmentNo: 'OFF580031',
        patientId: patient1.id,
        doctorId: doctor1.id,
        specialtyId: specialty.id,
        shiftId: shift.id,
        appointmentDate: shift.date,
        appointmentTime: '08:35',
        status: APPOINTMENT_STATUSES.IN_PROGRESS,
        patients: [{ id: profileDad.id, fullName: profileDad.fullName, relationship: 'SELF' }],
      });
      await apiReq('POST', `/prescriptions/batch-create/${crossAppt.id}`, {
        token: doctor1Token,
        body: { prescriptions: [{ medicineName: 'Vitamin B1', dosage: '100 mg', duration: '5 ngày' }] },
      });

      const crossPaused = createDeferred();
      const crossResume = createDeferred();
      let crossPausedOnce = false;
      Prescription.find = function (...args) {
        const q = origRxFind(...args);
        const filter = args[0] || {};
        if (!crossPausedOnce && filter.appointmentId === crossAppt.id) {
          crossPausedOnce = true;
          const origLean = q.lean.bind(q);
          q.lean = async () => {
            const res = await origLean();
            crossPaused.resolve();
            await crossResume.promise;
            return res;
          };
        }
        return q;
      };

      const crossUpdatePromise = apiReq('PUT', `/prescriptions/update/${crossAppt.id}`, {
        token: doctor1Token,
        body: { prescriptions: [{ medicineName: 'Vitamin B6', dosage: '50 mg', duration: '5 ngày' }] },
      });
      await crossPaused.promise;
      fakeClock.advanceByMs(16000);

      const crossComplete = await apiReq('PUT', `/appointments/complete/${crossAppt.id}`, { token: doctor1Token });
      assert.equal(crossComplete.status, 200, JSON.stringify(crossComplete.body));

      crossResume.resolve();
      const crossUpdateRes = await crossUpdatePromise;
      Prescription.find = origRxFind;

      assert.equal(crossUpdateRes.status, 409, JSON.stringify(crossUpdateRes.body));
      const crossRows = await Prescription.find({ appointmentId: crossAppt.id }).lean();
      assert.equal(crossRows.length, 1);
      assert.equal(crossRows[0].medicineName, 'Vitamin B1');
      assert.equal(crossRows[0].isLatest, true);

      // 13c. EMR upsertRecord held >15s while lock expires and completeAppointment locks EMR -> blocked 409
      const emrAppt = await Appointment.create({
        id: 58632,
        appointmentNo: 'OFF580032',
        patientId: patient1.id,
        doctorId: doctor1.id,
        specialtyId: specialty.id,
        shiftId: shift.id,
        appointmentDate: shift.date,
        appointmentTime: '09:15',
        status: APPOINTMENT_STATUSES.IN_PROGRESS,
        patients: [{ id: profileDad.id, fullName: profileDad.fullName, relationship: 'SELF' }],
      });
      await apiReq('POST', `/prescriptions/batch-create/${emrAppt.id}`, {
        token: doctor1Token,
        body: { prescriptions: [{ medicineName: 'Paracetamol 500mg', dosage: '500 mg', duration: '3 ngày' }] },
      });
      const origEmrSave = await apiReq('PUT', `/emr/appointments/${emrAppt.id}`, {
        token: doctor1Token,
        body: { diagnosis: 'Chẩn đoán gốc trước hoàn tất' },
      });
      assert.equal(origEmrSave.status, 200);

      const emrPaused = createDeferred();
      const emrResume = createDeferred();
      const origEmrFindOne = MedicalRecord.findOne.bind(MedicalRecord);
      let emrPausedOnce = false;
      MedicalRecord.findOne = function (...args) {
        const q = origEmrFindOne(...args);
        const filter = args[0] || {};
        if (!emrPausedOnce && filter.appointmentId === emrAppt.id) {
          emrPausedOnce = true;
          const origLean = q.lean.bind(q);
          q.lean = async () => {
            const res = await origLean();
            emrPaused.resolve();
            await emrResume.promise;
            return res;
          };
        }
        return q;
      };

      const staleEmrPromise = apiReq('PUT', `/emr/appointments/${emrAppt.id}`, {
        token: doctor1Token,
        body: { diagnosis: 'Ghi đè sau 15s' },
      });
      await emrPaused.promise;
      fakeClock.advanceByMs(16000);

      const emrCompleteRes = await apiReq('PUT', `/appointments/complete/${emrAppt.id}`, { token: doctor1Token });
      assert.equal(emrCompleteRes.status, 200, JSON.stringify(emrCompleteRes.body));

      emrResume.resolve();
      const staleEmrRes = await staleEmrPromise;
      MedicalRecord.findOne = origEmrFindOne;

      assert.equal(staleEmrRes.status, 409, JSON.stringify(staleEmrRes.body));
      assert.equal(staleEmrRes.body?.error?.code, 'CONCURRENT_CLINICAL_UPDATE');
      const finalEmr = await MedicalRecord.findOne({ appointmentId: emrAppt.id, patientIndex: 0 }).lean();
      assert.equal(finalEmr.diagnosis, 'Chẩn đoán gốc trước hoàn tất');
      assert.equal(finalEmr.completedLocked, true);

      // 13a-2. Two-phase staging: Req A inserts staging v2 and pauses AFTER insertMany,
      // lock expires (>15s), Req B sees ONLY v1 and commits v2 cleanly, Req A fails 409 and cleans staging only
      const stageAppt = await Appointment.create({
        id: 58633,
        appointmentNo: 'OFF580033',
        patientId: patient1.id,
        doctorId: doctor1.id,
        specialtyId: specialty.id,
        shiftId: shift.id,
        appointmentDate: shift.date,
        appointmentTime: '09:35',
        status: APPOINTMENT_STATUSES.IN_PROGRESS,
        patients: [{ id: profileDad.id, fullName: profileDad.fullName, relationship: 'SELF' }],
      });
      await apiReq('POST', `/prescriptions/batch-create/${stageAppt.id}`, {
        token: doctor1Token,
        body: { prescriptions: [{ medicineName: 'Vitamin C 500mg', dosage: '500 mg', duration: '3 ngày' }] },
      });

      const stagePaused = createDeferred();
      const stageResume = createDeferred();
      const origInsertMany = Prescription.insertMany.bind(Prescription);
      let stagePausedOnce = false;
      Prescription.insertMany = async (docs, opts) => {
        const res = await origInsertMany(docs, opts);
        if (!stagePausedOnce && Array.isArray(docs) && docs[0]?.appointmentId === stageAppt.id && docs[0]?.version === 2) {
          stagePausedOnce = true;
          stagePaused.resolve();
          await stageResume.promise;
        }
        return res;
      };

      const stageReqAPromise = apiReq('PUT', `/prescriptions/update/${stageAppt.id}`, {
        token: doctor1Token,
        body: { prescriptions: [{ medicineName: 'Paracetamol 500mg', dosage: '500 mg', duration: '5 ngày' }] },
      });
      await stagePaused.promise;
      fakeClock.advanceByMs(16000);

      const stageReqBRes = await apiReq('PUT', `/prescriptions/update/${stageAppt.id}`, {
        token: doctor1Token,
        body: { prescriptions: [{ medicineName: 'Ibuprofen 400mg', dosage: '400 mg', duration: '4 ngày' }] },
      });
      assert.equal(stageReqBRes.status, 200, JSON.stringify(stageReqBRes.body));
      assert.equal(stageReqBRes.body.data[0].version, 2);

      stageResume.resolve();
      const stageReqARes = await stageReqAPromise;
      Prescription.insertMany = origInsertMany;

      assert.equal(stageReqARes.status, 409, JSON.stringify(stageReqARes.body));
      assert.equal(stageReqARes.body?.error?.code, 'CONCURRENT_PRESCRIPTION_UPDATE');
      const stageAllRows = await Prescription.find({ appointmentId: stageAppt.id }).sort({ version: 1 }).lean();
      assert.equal(stageAllRows.length, 2, JSON.stringify(stageAllRows));
      assert.equal(stageAllRows[0].version, 1);
      assert.equal(stageAllRows[0].isLatest, false);
      assert.equal(stageAllRows[0].isCommitted, true);
      assert.equal(stageAllRows[1].version, 2);
      assert.equal(stageAllRows[1].isLatest, true);
      assert.equal(stageAllRows[1].isCommitted, true);
      assert.equal(stageAllRows[1].medicineName, 'Ibuprofen 400mg');
      const stageHistory = await apiReq('GET', `/prescriptions/history/${stageAppt.id}`, { token: doctor1Token });
      assert.deepEqual(stageHistory.body.data.map((g) => g.version), [2, 1]);

      // 13c-2. EMR paused AFTER findOneAndUpdate writes stale diagnosis (right before post-write fence check):
      // lock expires (>15s), completeAppointment locks EMR + transitions COMPLETED, then rollback MUST restore original diagnosis
      const emrPostAppt = await Appointment.create({
        id: 58634,
        appointmentNo: 'OFF580034',
        patientId: patient1.id,
        doctorId: doctor1.id,
        specialtyId: specialty.id,
        shiftId: shift.id,
        appointmentDate: shift.date,
        appointmentTime: '09:55',
        status: APPOINTMENT_STATUSES.IN_PROGRESS,
        patients: [{ id: profileDad.id, fullName: profileDad.fullName, relationship: 'SELF' }],
      });
      await apiReq('POST', `/prescriptions/batch-create/${emrPostAppt.id}`, {
        token: doctor1Token,
        body: { prescriptions: [{ medicineName: 'Paracetamol 500mg', dosage: '500 mg', duration: '3 ngày' }] },
      });
      await apiReq('PUT', `/emr/appointments/${emrPostAppt.id}`, {
        token: doctor1Token,
        body: { diagnosis: 'Chẩn đoán gốc trước hoàn tất' },
      });

      // Subcase 1: pause right BEFORE MedicalRecord.findOneAndUpdate (after assertLockHeld + status check passed)
      const beforeUpdatePaused = createDeferred();
      const beforeUpdateResume = createDeferred();
      let beforePausedOnce = false;
      MedicalRecord.findOneAndUpdate = function (...args) {
        const filter = args[0] || {};
        if (!beforePausedOnce && filter.appointmentId === emrPostAppt.id) {
          beforePausedOnce = true;
          return {
            lean: async () => {
              beforeUpdatePaused.resolve();
              await beforeUpdateResume.promise;
              return origEmrFindOneAndUpdate(...args).lean();
            },
          };
        }
        return origEmrFindOneAndUpdate(...args);
      };

      const preWritePromise = apiReq('PUT', `/emr/appointments/${emrPostAppt.id}`, {
        token: doctor1Token,
        body: { diagnosis: 'Ghi đè trước update' },
      });
      await beforeUpdatePaused.promise;
      fakeClock.advanceByMs(16000);
      const completeRes1 = await apiReq('PUT', `/appointments/complete/${emrPostAppt.id}`, { token: doctor1Token });
      assert.equal(completeRes1.status, 200, JSON.stringify(completeRes1.body));
      beforeUpdateResume.resolve();
      const preWriteRes = await preWritePromise;
      MedicalRecord.findOneAndUpdate = origEmrFindOneAndUpdate;
      assert.equal(preWriteRes.status, 409, JSON.stringify(preWriteRes.body));
      const afterSub1 = await MedicalRecord.findOne({ appointmentId: emrPostAppt.id, patientIndex: 0 }).lean();
      assert.equal(afterSub1.diagnosis, 'Chẩn đoán gốc trước hoàn tất');
      assert.equal(afterSub1.completedLocked, true);

      // Subcase 2: pause right AFTER MedicalRecord.findOneAndUpdate actually commits stale write,
      // then completeAppointment sets completedLocked=true & COMPLETED -> rollbackEmrFenceWrite must STILL restore original diagnosis!
      const emrAfterAppt = await Appointment.create({
        id: 58635,
        appointmentNo: 'OFF580035',
        patientId: patient1.id,
        doctorId: doctor1.id,
        specialtyId: specialty.id,
        shiftId: shift.id,
        appointmentDate: shift.date,
        appointmentTime: '10:15',
        status: APPOINTMENT_STATUSES.IN_PROGRESS,
        patients: [{ id: profileDad.id, fullName: profileDad.fullName, relationship: 'SELF' }],
      });
      await apiReq('POST', `/prescriptions/batch-create/${emrAfterAppt.id}`, {
        token: doctor1Token,
        body: { prescriptions: [{ medicineName: 'Paracetamol 500mg', dosage: '500 mg', duration: '3 ngày' }] },
      });
      await apiReq('PUT', `/emr/appointments/${emrAfterAppt.id}`, {
        token: doctor1Token,
        body: { diagnosis: 'Chẩn đoán gốc trước hoàn tất' },
      });

      const afterUpdatePaused = createDeferred();
      const afterUpdateResume = createDeferred();
      let afterPausedOnce = false;
      MedicalRecord.findOneAndUpdate = function (...args) {
        const filter = args[0] || {};
        if (!afterPausedOnce && filter.appointmentId === emrAfterAppt.id) {
          afterPausedOnce = true;
          const q = origEmrFindOneAndUpdate(...args);
          const origLean = q.lean.bind(q);
          q.lean = async () => {
            const res = await origLean();
            afterUpdatePaused.resolve();
            await afterUpdateResume.promise;
            return res;
          };
          return q;
        }
        return origEmrFindOneAndUpdate(...args);
      };

      const afterWritePromise = apiReq('PUT', `/emr/appointments/${emrAfterAppt.id}`, {
        token: doctor1Token,
        body: { diagnosis: 'Ghi đè sau update' },
      });
      await afterUpdatePaused.promise;
      fakeClock.advanceByMs(16000);
      const completeRes2 = await apiReq('PUT', `/appointments/complete/${emrAfterAppt.id}`, { token: doctor1Token });
      assert.equal(completeRes2.status, 200, JSON.stringify(completeRes2.body));
      afterUpdateResume.resolve();
      const afterWriteRes = await afterWritePromise;
      MedicalRecord.findOneAndUpdate = origEmrFindOneAndUpdate;
      assert.equal(afterWriteRes.status, 409, JSON.stringify(afterWriteRes.body));
      assert.equal(afterWriteRes.body?.error?.code, 'CONCURRENT_CLINICAL_UPDATE');
      const afterSub2 = await MedicalRecord.findOne({ appointmentId: emrAfterAppt.id, patientIndex: 0 }).lean();
      assert.equal(afterSub2.diagnosis, 'Chẩn đoán gốc trước hoàn tất');
      assert.equal(afterSub2.completedLocked, true);

      // 13a-3 Subcase A: AuditLog fails BEFORE the single-document commit point.
      // Lock expires (>15s): Appointment.prescriptionVersions is still 1, so Req B commits v2 cleanly;
      // Req A throws 500 and deletes only its own staged batch + audit logs without disturbing Req B's v2.
      const subAAppt = await Appointment.create({
        id: 58636,
        appointmentNo: 'OFF580036',
        patientId: patient1.id,
        doctorId: doctor1.id,
        specialtyId: specialty.id,
        shiftId: shift.id,
        appointmentDate: shift.date,
        appointmentTime: '10:35',
        status: APPOINTMENT_STATUSES.IN_PROGRESS,
        patients: [{ id: profileDad.id, fullName: profileDad.fullName, relationship: 'SELF' }],
      });
      await apiReq('POST', `/prescriptions/batch-create/${subAAppt.id}`, {
        token: doctor1Token,
        body: { prescriptions: [{ medicineName: 'Vitamin C 500mg', dosage: '500 mg', duration: '3 ngày' }] },
      });

      const auditPaused = createDeferred();
      const auditResume = createDeferred();
      let auditIntercepted = false;
      auditService.recordAudit = async (payload) => {
        if (
          !auditIntercepted &&
          payload?.action === AUDIT_ACTIONS.PRESCRIPTION_UPDATE &&
          payload?.targetId === subAAppt.id
        ) {
          auditIntercepted = true;
          auditPaused.resolve();
          await auditResume.promise;
          throw new Error('Simulated audit failure before publish');
        }
        return origRecordAudit(payload);
      };

      const subAReqAPromise = apiReq('PUT', `/prescriptions/update/${subAAppt.id}`, {
        token: doctor1Token,
        body: { prescriptions: [{ medicineName: 'Paracetamol 500mg', dosage: '500 mg', duration: '5 ngày' }] },
      });
      await auditPaused.promise;
      fakeClock.advanceByMs(16000);

      const subAHistMid = await apiReq('GET', `/prescriptions/history/${subAAppt.id}`, { token: doctor1Token });
      assert.deepEqual(subAHistMid.body.data.map((g) => g.version), [1]);
      const subAReqB = await apiReq('PUT', `/prescriptions/update/${subAAppt.id}`, {
        token: doctor1Token,
        body: { prescriptions: [{ medicineName: 'Ibuprofen 400mg', dosage: '400 mg', duration: '4 ngày' }] },
      });
      assert.equal(subAReqB.status, 200, JSON.stringify(subAReqB.body));
      assert.equal(subAReqB.body.data[0].version, 2);

      auditResume.resolve();
      const subAReqARes = await subAReqAPromise;
      auditService.recordAudit = origRecordAudit;

      assert.equal(subAReqARes.status, 500, JSON.stringify(subAReqARes.body));
      const subARows = await Prescription.find({ appointmentId: subAAppt.id }).sort({ version: -1 }).lean();
      assert.deepEqual(subARows.map((r) => r.version), [2, 1], JSON.stringify(subARows));
      assert.equal(subARows[0].medicineName, 'Ibuprofen 400mg');
      assert.equal(subARows[0].isLatest, true);
      assert.equal(subARows[0].isCommitted, true);
      assert.equal(subARows[1].isLatest, false);
      const subAApptAfter = await Appointment.findOne({ id: subAAppt.id }).lean();
      assert.equal(subAApptAfter.prescriptionVersions?.[0] ?? subAApptAfter.prescriptionVersions?.['0'], 2);

      // 13a-3 Subcase B: Req A promotes v2, pauses on supersede updateMany, lock expires (>15s),
      // Req B reads v2 and commits v3 (200), then Req A's supersede throws -> reclaimClaimedVersion(2 -> 1) refuses,
      // keeping history strictly [3, 2, 1] with only v3 marked isLatest:true.
      const subBAppt = await Appointment.create({
        id: 58637,
        appointmentNo: 'OFF580037',
        patientId: patient1.id,
        doctorId: doctor1.id,
        specialtyId: specialty.id,
        shiftId: shift.id,
        appointmentDate: shift.date,
        appointmentTime: '10:55',
        status: APPOINTMENT_STATUSES.IN_PROGRESS,
        patients: [{ id: profileDad.id, fullName: profileDad.fullName, relationship: 'SELF' }],
      });
      await apiReq('POST', `/prescriptions/batch-create/${subBAppt.id}`, {
        token: doctor1Token,
        body: { prescriptions: [{ medicineName: 'Vitamin C 500mg', dosage: '500 mg', duration: '3 ngày' }] },
      });

      const supPaused = createDeferred();
      const supResume = createDeferred();
      let supFailedOnce = false;
      Prescription.updateMany = async function (filter, update, options) {
        if (
          !supFailedOnce &&
          filter?.appointmentId === subBAppt.id &&
          update?.$set?.isLatest === false &&
          filter?.id?.$in
        ) {
          supFailedOnce = true;
          supPaused.resolve();
          await supResume.promise;
          throw new Error('Simulated supersede failure after promote');
        }
        return origRxUpdateMany(filter, update, options);
      };

      const subBReqAPromise = apiReq('PUT', `/prescriptions/update/${subBAppt.id}`, {
        token: doctor1Token,
        body: { prescriptions: [{ medicineName: 'Paracetamol 500mg', dosage: '500 mg', duration: '5 ngày' }] },
      });
      await supPaused.promise;
      fakeClock.advanceByMs(16000);

      const subBReqB = await apiReq('PUT', `/prescriptions/update/${subBAppt.id}`, {
        token: doctor1Token,
        body: { prescriptions: [{ medicineName: 'Ibuprofen 400mg', dosage: '400 mg', duration: '4 ngày' }] },
      });
      assert.equal(subBReqB.status, 200, JSON.stringify(subBReqB.body));
      assert.equal(subBReqB.body.data[0].version, 3);

      supResume.resolve();
      const subBReqARes = await subBReqAPromise;
      Prescription.updateMany = origRxUpdateMany;

      assert.equal(subBReqARes.status, 500, JSON.stringify(subBReqARes.body));
      const subBRows = await Prescription.find({ appointmentId: subBAppt.id }).sort({ version: -1 }).lean();
      assert.deepEqual(subBRows.map((r) => r.version), [3, 2, 1], JSON.stringify(subBRows));
      assert.deepEqual(subBRows.filter((r) => r.isLatest).map((r) => r.version), [3], JSON.stringify(subBRows));
      assert.equal(subBRows.every((r) => r.isCommitted === true), true);
      const subBHist = await apiReq('GET', `/prescriptions/history/${subBAppt.id}`, { token: doctor1Token });
      assert.deepEqual(subBHist.body.data.map((g) => g.version), [3, 2, 1]);
      assert.deepEqual(subBHist.body.data.filter((g) => g.isLatest).map((g) => g.version), [3]);

      // 13c-3. Appointment has Rx and NO MedicalRecord: upsertRecord stages isCommitted:false and pauses,
      // lock expires (>15s), completeAppointment completes & deletes staging, addAddendum creates committed record
      // with completedLocked:true, then stale upsertRecord resumes -> 409 without leaking diagnosis or clobbering addendum.
      const noEmrAppt = await Appointment.create({
        id: 58638,
        appointmentNo: 'OFF580038',
        patientId: patient1.id,
        doctorId: doctor1.id,
        specialtyId: specialty.id,
        shiftId: shift.id,
        appointmentDate: shift.date,
        appointmentTime: '11:15',
        status: APPOINTMENT_STATUSES.IN_PROGRESS,
        patients: [{ id: profileDad.id, fullName: profileDad.fullName, relationship: 'SELF' }],
      });
      await apiReq('POST', `/prescriptions/batch-create/${noEmrAppt.id}`, {
        token: doctor1Token,
        body: { prescriptions: [{ medicineName: 'Paracetamol 500mg', dosage: '500 mg', duration: '3 ngày' }] },
      });

      const createPaused = createDeferred();
      const createResume = createDeferred();
      let createPausedOnce = false;
      MedicalRecord.create = async function (doc) {
        const res = await origEmrCreate(doc);
        if (!createPausedOnce && doc?.appointmentId === noEmrAppt.id) {
          createPausedOnce = true;
          assert.equal(res.isCommitted, false);
          createPaused.resolve();
          await createResume.promise;
        }
        return res;
      };

      const staleCreatePromise = apiReq('PUT', `/emr/appointments/${noEmrAppt.id}`, {
        token: doctor1Token,
        body: { diagnosis: 'Chẩn đoán stale khi chưa có EMR' },
      });
      await createPaused.promise;

      // Staging row must be invisible to EMR readers
      const hiddenRead = await apiReq('GET', `/emr/appointments/${noEmrAppt.id}`, { token: doctor1Token });
      assert.equal(hiddenRead.status, 200);
      assert.equal(hiddenRead.body.data.length, 0);

      fakeClock.advanceByMs(16000);
      const noEmrComplete = await apiReq('PUT', `/appointments/complete/${noEmrAppt.id}`, { token: doctor1Token });
      assert.equal(noEmrComplete.status, 200, JSON.stringify(noEmrComplete.body));

      const addendumRes = await apiReq('POST', `/emr/appointments/${noEmrAppt.id}/addendum`, {
        token: doctor1Token,
        body: {
          reason: 'Bổ sung sau hoàn tất',
          content: 'Theo dõi thêm sau khi hoàn tất khám',
        },
      });
      assert.equal(addendumRes.status, 201, JSON.stringify(addendumRes.body));

      createResume.resolve();
      const staleCreateRes = await staleCreatePromise;
      MedicalRecord.create = origEmrCreate;

      assert.equal(staleCreateRes.status, 409, JSON.stringify(staleCreateRes.body));
      assert.equal(staleCreateRes.body?.error?.code, 'CONCURRENT_CLINICAL_UPDATE');
      const finalNoEmr = await MedicalRecord.findOne({ appointmentId: noEmrAppt.id, patientIndex: 0 }).lean();
      assert.ok(finalNoEmr);
      assert.equal(finalNoEmr.diagnosis, null);
      assert.equal(finalNoEmr.isCommitted, true);
      assert.equal(finalNoEmr.completedLocked, true);
      assert.equal(finalNoEmr.addenda.length, 1);
      assert.equal(finalNoEmr.addenda[0].reason, 'Bổ sung sau hoàn tất');

      // 13a-4. Crash & stuck counter self-healing recovery (PRRT_kwDOVrnjmM7LMZZ4)
      // Subcase A: crashed after Phase 2 Appointment commit, before Phase 3 promote -> reader rolls forward & next update succeeds
      const crashAppt = await Appointment.create({
        id: 58639,
        appointmentNo: 'OFF580039',
        patientId: patient1.id,
        doctorId: doctor1.id,
        specialtyId: specialty.id,
        shiftId: shift.id,
        appointmentDate: shift.date,
        appointmentTime: '11:35',
        status: APPOINTMENT_STATUSES.IN_PROGRESS,
        patients: [{ id: profileDad.id, fullName: profileDad.fullName, relationship: 'SELF' }],
      });
      const crashSeed = await apiReq('POST', `/prescriptions/batch-create/${crashAppt.id}`, {
        token: doctor1Token,
        body: { prescriptions: [{ medicineName: 'Vitamin C 500mg', dosage: '500 mg', duration: '3 ngày' }] },
      });
      assert.equal(crashSeed.status, 201);
      const crashBatchId = 'crash-batch-58639-v2';
      await Prescription.create({
        appointmentId: crashAppt.id,
        patientIndex: 0,
        patientProfileId: profileDad.id,
        patientName: profileDad.fullName,
        medicineName: 'Paracetamol 500mg',
        dosage: '500 mg',
        duration: '5 ngày',
        version: 2,
        isLatest: false,
        isCommitted: false,
        writeBatchId: crashBatchId,
        lineIndex: 0,
        prescribedBy: doctor1.id,
      });
      await Appointment.updateOne(
        { id: crashAppt.id },
        {
          $set: {
            'prescriptionVersions.0': 2,
            'prescriptionSyncPending.0': {
              version: 2,
              writeBatchId: crashBatchId,
              existingIds: [crashSeed.body.data[0].id],
              committedAt: fakeClock.now(),
            },
          },
        },
      );
      const crashHist = await apiReq('GET', `/prescriptions/history/${crashAppt.id}`, { token: doctor1Token });
      assert.equal(crashHist.status, 200);
      assert.deepEqual(crashHist.body.data.map((g) => g.version), [2, 1]);
      assert.deepEqual(crashHist.body.data.filter((g) => g.isLatest).map((g) => g.version), [2]);
      const crashApptCleared = await Appointment.findOne({ id: crashAppt.id }).lean();
      assert.equal(crashApptCleared.prescriptionSyncPending?.['0'], undefined);
      const crashV3 = await apiReq('PUT', `/prescriptions/update/${crashAppt.id}`, {
        token: doctor1Token,
        body: { prescriptions: [{ medicineName: 'Ibuprofen 400mg', dosage: '400 mg', duration: '4 ngày' }] },
      });
      assert.equal(crashV3.status, 200, JSON.stringify(crashV3.body));
      assert.equal(crashV3.body.data[0].version, 3);

      // Subcase B: orphaned stuck counter (prescriptionVersions.0 = 2, no pending pointer, only v1 committed) -> self-heals
      const stuckAppt = await Appointment.create({
        id: 58640,
        appointmentNo: 'OFF580040',
        patientId: patient1.id,
        doctorId: doctor1.id,
        specialtyId: specialty.id,
        shiftId: shift.id,
        appointmentDate: shift.date,
        appointmentTime: '11:55',
        status: APPOINTMENT_STATUSES.IN_PROGRESS,
        patients: [{ id: profileDad.id, fullName: profileDad.fullName, relationship: 'SELF' }],
      });
      await apiReq('POST', `/prescriptions/batch-create/${stuckAppt.id}`, {
        token: doctor1Token,
        body: { prescriptions: [{ medicineName: 'Vitamin C 500mg', dosage: '500 mg', duration: '3 ngày' }] },
      });
      await Appointment.updateOne({ id: stuckAppt.id }, { $set: { 'prescriptionVersions.0': 2 } });
      const healedUpdate = await apiReq('PUT', `/prescriptions/update/${stuckAppt.id}`, {
        token: doctor1Token,
        body: { prescriptions: [{ medicineName: 'Paracetamol 500mg', dosage: '500 mg', duration: '4 ngày' }] },
      });
      assert.equal(healedUpdate.status, 200, JSON.stringify(healedUpdate.body));
      assert.equal(healedUpdate.body.data[0].version, 2);

      // 13b-2. Rx commit vs completeAppointment linearization (PRRT_kwDOVrnjmM7LMZZ6)
      // Subcase A1: update paused after AuditLog before Phase 2 commit, completeAppointment runs -> update gets 409
      const linUpdAppt = await Appointment.create({
        id: 58641,
        appointmentNo: 'OFF580041',
        patientId: patient1.id,
        doctorId: doctor1.id,
        specialtyId: specialty.id,
        shiftId: shift.id,
        appointmentDate: shift.date,
        appointmentTime: '12:15',
        status: APPOINTMENT_STATUSES.IN_PROGRESS,
        patients: [{ id: profileDad.id, fullName: profileDad.fullName, relationship: 'SELF' }],
      });
      await apiReq('POST', `/prescriptions/batch-create/${linUpdAppt.id}`, {
        token: doctor1Token,
        body: { prescriptions: [{ medicineName: 'Vitamin B1', dosage: '100 mg', duration: '3 ngày' }] },
      });
      const linUpdPaused = createDeferred();
      const linUpdResume = createDeferred();
      let linUpdOnce = false;
      auditService.recordAudit = async (payload) => {
        const res = await origRecordAudit(payload);
        if (!linUpdOnce && payload?.action === AUDIT_ACTIONS.PRESCRIPTION_UPDATE && payload?.targetId === linUpdAppt.id) {
          linUpdOnce = true;
          linUpdPaused.resolve();
          await linUpdResume.promise;
        }
        return res;
      };
      const linUpdPromise = apiReq('PUT', `/prescriptions/update/${linUpdAppt.id}`, {
        token: doctor1Token,
        body: { prescriptions: [{ medicineName: 'Vitamin B6', dosage: '50 mg', duration: '5 ngày' }] },
      });
      await linUpdPaused.promise;
      fakeClock.advanceByMs(16000);
      const linUpdComplete = await apiReq('PUT', `/appointments/complete/${linUpdAppt.id}`, { token: doctor1Token });
      assert.equal(linUpdComplete.status, 200);
      linUpdResume.resolve();
      const linUpdRes = await linUpdPromise;
      auditService.recordAudit = origRecordAudit;
      assert.equal(linUpdRes.status, 409, JSON.stringify(linUpdRes.body));
      const linUpdRows = await Prescription.find({ appointmentId: linUpdAppt.id }).lean();
      assert.equal(linUpdRows.length, 1);
      assert.equal(linUpdRows[0].medicineName, 'Vitamin B1');

      // Subcase A2: create paused after AuditLog before Phase 2 commit on EMR-only visit, completeAppointment runs -> create gets 409
      const linCreateAppt = await Appointment.create({
        id: 58642,
        appointmentNo: 'OFF580042',
        patientId: patient1.id,
        doctorId: doctor1.id,
        specialtyId: specialty.id,
        shiftId: shift.id,
        appointmentDate: shift.date,
        appointmentTime: '12:35',
        status: APPOINTMENT_STATUSES.IN_PROGRESS,
        patients: [{ id: profileDad.id, fullName: profileDad.fullName, relationship: 'SELF' }],
      });
      await apiReq('PUT', `/emr/appointments/${linCreateAppt.id}`, {
        token: doctor1Token,
        body: { diagnosis: 'Cần theo dõi' },
      });
      const linCreatePaused = createDeferred();
      const linCreateResume = createDeferred();
      let linCreateOnce = false;
      auditService.recordAudit = async (payload) => {
        const res = await origRecordAudit(payload);
        if (!linCreateOnce && payload?.action === AUDIT_ACTIONS.PRESCRIPTION_CREATE && payload?.targetId === linCreateAppt.id) {
          linCreateOnce = true;
          linCreatePaused.resolve();
          await linCreateResume.promise;
        }
        return res;
      };
      const linCreatePromise = apiReq('POST', `/prescriptions/batch-create/${linCreateAppt.id}`, {
        token: doctor1Token,
        body: { prescriptions: [{ medicineName: 'Vitamin C 500mg', dosage: '500 mg', duration: '3 ngày' }] },
      });
      await linCreatePaused.promise;
      fakeClock.advanceByMs(16000);
      const linCreateComplete = await apiReq('PUT', `/appointments/complete/${linCreateAppt.id}`, { token: doctor1Token });
      assert.equal(linCreateComplete.status, 200);
      linCreateResume.resolve();
      const linCreateRes = await linCreatePromise;
      auditService.recordAudit = origRecordAudit;
      assert.equal(linCreateRes.status, 409, JSON.stringify(linCreateRes.body));
      assert.equal(await Prescription.countDocuments({ appointmentId: linCreateAppt.id }), 0);

      // Subcase B: update commits Phase 2 while IN_PROGRESS, pauses before Phase 3 promote -> completeAppointment rolls v2 forward
      const linFwdAppt = await Appointment.create({
        id: 58643,
        appointmentNo: 'OFF580043',
        patientId: patient1.id,
        doctorId: doctor1.id,
        specialtyId: specialty.id,
        shiftId: shift.id,
        appointmentDate: shift.date,
        appointmentTime: '12:55',
        status: APPOINTMENT_STATUSES.IN_PROGRESS,
        patients: [{ id: profileDad.id, fullName: profileDad.fullName, relationship: 'SELF' }],
      });
      await apiReq('POST', `/prescriptions/batch-create/${linFwdAppt.id}`, {
        token: doctor1Token,
        body: { prescriptions: [{ medicineName: 'Vitamin C 500mg', dosage: '500 mg', duration: '3 ngày' }] },
      });
      const fwdPaused = createDeferred();
      const fwdResume = createDeferred();
      let fwdOnce = false;
      Prescription.updateMany = async function (filter, update, options) {
        if (
          !fwdOnce &&
          filter?.appointmentId === linFwdAppt.id &&
          filter?.isCommitted === false &&
          update?.$set?.isCommitted === true
        ) {
          fwdOnce = true;
          fwdPaused.resolve();
          await fwdResume.promise;
        }
        return origRxUpdateMany(filter, update, options);
      };
      const fwdPromise = apiReq('PUT', `/prescriptions/update/${linFwdAppt.id}`, {
        token: doctor1Token,
        body: { prescriptions: [{ medicineName: 'Ibuprofen 400mg', dosage: '400 mg', duration: '4 ngày' }] },
      });
      await fwdPaused.promise;
      fakeClock.advanceByMs(16000);
      const fwdComplete = await apiReq('PUT', `/appointments/complete/${linFwdAppt.id}`, { token: doctor1Token });
      assert.equal(fwdComplete.status, 200);
      fwdResume.resolve();
      const fwdRes = await fwdPromise;
      Prescription.updateMany = origRxUpdateMany;
      assert.equal(fwdRes.status, 200, JSON.stringify(fwdRes.body));
      const fwdRows = await Prescription.find({ appointmentId: linFwdAppt.id }).sort({ version: -1 }).lean();
      assert.deepEqual(fwdRows.map((r) => r.version), [2, 1]);
      assert.deepEqual(fwdRows.filter((r) => r.isLatest).map((r) => r.version), [2]);
      assert.equal(fwdRows.every((r) => r.isCommitted === true), true);

      // 13c-4. Inline saveInlineConsultationRecord race vs completeAppointment with Rx (PRRT_kwDOVrnjmM7LLFt5 follow-up)
      const inlineRaceAppt = await Appointment.create({
        id: 58644,
        appointmentNo: 'OFF580044',
        patientId: patient1.id,
        doctorId: doctor1.id,
        specialtyId: specialty.id,
        shiftId: shift.id,
        appointmentDate: shift.date,
        appointmentTime: '13:15',
        status: APPOINTMENT_STATUSES.IN_PROGRESS,
        patients: [{ id: profileDad.id, fullName: profileDad.fullName, relationship: 'SELF' }],
      });
      await apiReq('POST', `/prescriptions/batch-create/${inlineRaceAppt.id}`, {
        token: doctor1Token,
        body: { prescriptions: [{ medicineName: 'Paracetamol 500mg', dosage: '500 mg', duration: '3 ngày' }] },
      });
      const inlinePaused = createDeferred();
      const inlineResume = createDeferred();
      let inlineOnce = false;
      MedicalRecord.create = async function (doc) {
        const res = await origEmrCreate(doc);
        if (!inlineOnce && doc?.appointmentId === inlineRaceAppt.id) {
          inlineOnce = true;
          assert.equal(res.isCommitted, false);
          inlinePaused.resolve();
          await inlineResume.promise;
        }
        return res;
      };
      const inlinePromise = apiReq('PUT', `/appointments/complete/${inlineRaceAppt.id}`, {
        token: doctor1Token,
        body: { noPrescriptionNeeded: true, diagnosis: 'Tư vấn inline stale' },
      });
      await inlinePaused.promise;
      fakeClock.advanceByMs(16000);
      const winnerComplete = await apiReq('PUT', `/appointments/complete/${inlineRaceAppt.id}`, {
        token: doctor1Token,
      });
      assert.equal(winnerComplete.status, 200, JSON.stringify(winnerComplete.body));
      inlineResume.resolve();
      const inlineRes = await inlinePromise;
      MedicalRecord.create = origEmrCreate;
      assert.equal(inlineRes.status, 409, JSON.stringify(inlineRes.body));
      assert.equal(inlineRes.body?.error?.code, 'CONCURRENT_CLINICAL_UPDATE');
      assert.equal(await MedicalRecord.countDocuments({ appointmentId: inlineRaceAppt.id }), 0);

      // 13c-5. completeAppointment must NEVER complete on an uncommitted staged EMR (PRRT_kwDOVrnjmM7LMZZ1)
      const uncommEmrAppt = await Appointment.create({
        id: 58645,
        appointmentNo: 'OFF580045',
        patientId: patient1.id,
        doctorId: doctor1.id,
        specialtyId: specialty.id,
        shiftId: shift.id,
        appointmentDate: shift.date,
        appointmentTime: '13:35',
        status: APPOINTMENT_STATUSES.IN_PROGRESS,
        patients: [{ id: profileDad.id, fullName: profileDad.fullName, relationship: 'SELF' }],
      });
      const uncommPaused = createDeferred();
      const uncommResume = createDeferred();
      let uncommOnce = false;
      MedicalRecord.create = async function (doc) {
        const res = await origEmrCreate(doc);
        if (!uncommOnce && doc?.appointmentId === uncommEmrAppt.id) {
          uncommOnce = true;
          uncommPaused.resolve();
          await uncommResume.promise;
        }
        return res;
      };
      const uncommPromise = apiReq('PUT', `/emr/appointments/${uncommEmrAppt.id}`, {
        token: doctor1Token,
        body: { diagnosis: 'Chẩn đoán đang chờ' },
      });
      await uncommPaused.promise;
      fakeClock.advanceByMs(16000);
      const blockedComplete = await apiReq('PUT', `/appointments/complete/${uncommEmrAppt.id}`, {
        token: doctor1Token,
      });
      assert.equal(blockedComplete.status, 409, JSON.stringify(blockedComplete.body));
      uncommResume.resolve();
      const uncommRes = await uncommPromise;
      MedicalRecord.create = origEmrCreate;
      assert.equal(uncommRes.status, 409, JSON.stringify(uncommRes.body));
      const apptAfterUncomm = await Appointment.findOne({ id: uncommEmrAppt.id }).lean();
      assert.equal(apptAfterUncomm.status, APPOINTMENT_STATUSES.IN_PROGRESS);
      assert.equal(await MedicalRecord.countDocuments({ appointmentId: uncommEmrAppt.id, isCommitted: { $ne: false } }), 0);

      // 13c-6. Stale upsertRecord must NEVER clobber concurrent B's diagnosis or version (PRRT_kwDOVrnjmM7LMZZ8)
      // Subcase A: A reads v1, pauses before Phase 1 findOneAndUpdate; B saves v2; A resumes -> 409, B preserved
      const casApptA = await Appointment.create({
        id: 58646,
        appointmentNo: 'OFF580046',
        patientId: patient1.id,
        doctorId: doctor1.id,
        specialtyId: specialty.id,
        shiftId: shift.id,
        appointmentDate: shift.date,
        appointmentTime: '13:55',
        status: APPOINTMENT_STATUSES.IN_PROGRESS,
        patients: [{ id: profileDad.id, fullName: profileDad.fullName, relationship: 'SELF' }],
      });
      await apiReq('PUT', `/emr/appointments/${casApptA.id}`, {
        token: doctor1Token,
        body: { diagnosis: 'Cũ', chiefComplaint: 'Ho' },
      });
      const casAPaused = createDeferred();
      const casAResume = createDeferred();
      let casAOnce = false;
      MedicalRecord.findOneAndUpdate = function (...args) {
        const filter = args[0] || {};
        if (!casAOnce && filter.appointmentId === casApptA.id) {
          casAOnce = true;
          return {
            lean: async () => {
              casAPaused.resolve();
              await casAResume.promise;
              return origEmrFindOneAndUpdate(...args).lean();
            },
          };
        }
        return origEmrFindOneAndUpdate(...args);
      };
      const casAPromise = apiReq('PUT', `/emr/appointments/${casApptA.id}`, {
        token: doctor1Token,
        body: { chiefComplaint: 'Ho khan' },
      });
      await casAPaused.promise;
      fakeClock.advanceByMs(16000);
      const casBResA = await apiReq('PUT', `/emr/appointments/${casApptA.id}`, {
        token: doctor1Token,
        body: { diagnosis: 'Viêm phế quản' },
      });
      assert.equal(casBResA.status, 200);
      assert.equal(casBResA.body.data.version, 2);
      casAResume.resolve();
      const casAResA = await casAPromise;
      MedicalRecord.findOneAndUpdate = origEmrFindOneAndUpdate;
      assert.equal(casAResA.status, 409, JSON.stringify(casAResA.body));
      const finalCasA = await MedicalRecord.findOne({ appointmentId: casApptA.id, patientIndex: 0 }).lean();
      assert.equal(finalCasA.diagnosis, 'Viêm phế quản');
      assert.equal(finalCasA.version, 2);

      // Subcase B: A stages pendingWrite on v1, pauses AFTER Phase 1 (before Phase 2 commit); B saves v2; A resumes -> 409
      const casApptB = await Appointment.create({
        id: 58647,
        appointmentNo: 'OFF580047',
        patientId: patient1.id,
        doctorId: doctor1.id,
        specialtyId: specialty.id,
        shiftId: shift.id,
        appointmentDate: shift.date,
        appointmentTime: '14:15',
        status: APPOINTMENT_STATUSES.IN_PROGRESS,
        patients: [{ id: profileDad.id, fullName: profileDad.fullName, relationship: 'SELF' }],
      });
      await apiReq('PUT', `/emr/appointments/${casApptB.id}`, {
        token: doctor1Token,
        body: { diagnosis: 'Cũ' },
      });
      const casBPaused = createDeferred();
      const casBResume = createDeferred();
      let casBOnce = false;
      MedicalRecord.findOneAndUpdate = function (...args) {
        const filter = args[0] || {};
        if (!casBOnce && filter.appointmentId === casApptB.id) {
          casBOnce = true;
          const q = origEmrFindOneAndUpdate(...args);
          const origLean = q.lean.bind(q);
          q.lean = async () => {
            const res = await origLean();
            casBPaused.resolve();
            await casBResume.promise;
            return res;
          };
          return q;
        }
        return origEmrFindOneAndUpdate(...args);
      };
      const casBPromise = apiReq('PUT', `/emr/appointments/${casApptB.id}`, {
        token: doctor1Token,
        body: { chiefComplaint: 'Đau ngực' },
      });
      await casBPaused.promise;
      fakeClock.advanceByMs(16000);
      const casBWinner = await apiReq('PUT', `/emr/appointments/${casApptB.id}`, {
        token: doctor1Token,
        body: { diagnosis: 'Viêm phổi' },
      });
      assert.equal(casBWinner.status, 200);
      assert.equal(casBWinner.body.data.version, 2);
      casBResume.resolve();
      const casBLoser = await casBPromise;
      MedicalRecord.findOneAndUpdate = origEmrFindOneAndUpdate;
      assert.equal(casBLoser.status, 409, JSON.stringify(casBLoser.body));
      const finalCasB = await MedicalRecord.findOne({ appointmentId: casApptB.id, patientIndex: 0 }).lean();
      assert.equal(finalCasB.diagnosis, 'Viêm phổi');
      assert.equal(finalCasB.version, 2);
      assert.equal(finalCasB.pendingWrite, null);

      // 13b-3. Patient detail read right after transition(COMPLETED) & idempotent retry reconcile pending v2 (PRRT_kwDOVrnjmM7LMZZ6)
      // Subcase A: completeAppointment finishes its pre-transition reconcile against v1 and pauses BEFORE transition;
      // v2 is then claimed (prescriptionSyncPending.0 set, isCommitted:false) and paused before Phase 3 promote;
      // completeAppointment runs transition(COMPLETED) and pauses before post-transition reconcile;
      // patient GET /appointments/:id MUST roll forward and return v2 (would return v1 without reconcile in getPatientAppointmentDetail).
      const detAppt = await Appointment.create({
        id: 58648,
        appointmentNo: 'OFF580048',
        patientId: patient1.id,
        doctorId: doctor1.id,
        specialtyId: specialty.id,
        shiftId: shift.id,
        appointmentDate: shift.date,
        appointmentTime: '14:35',
        status: APPOINTMENT_STATUSES.IN_PROGRESS,
        patients: [{ id: profileDad.id, fullName: profileDad.fullName, relationship: 'SELF' }],
      });
      await apiReq('POST', `/prescriptions/batch-create/${detAppt.id}`, {
        token: doctor1Token,
        body: { prescriptions: [{ medicineName: 'Vitamin C 500mg', dosage: '500 mg', duration: '3 ngày' }] },
      });

      const beforeTransPaused = createDeferred();
      const beforeTransResume = createDeferred();
      const afterTransPaused = createDeferred();
      const afterTransResume = createDeferred();
      let transOnce = false;
      appointmentStateService.transition = async function (params, ...rest) {
        if (!transOnce && (params?.appointmentId === detAppt.id || params === detAppt.id)) {
          transOnce = true;
          beforeTransPaused.resolve();
          await beforeTransResume.promise;
          const res = await origTransition(params, ...rest);
          afterTransPaused.resolve();
          await afterTransResume.promise;
          return res;
        }
        return origTransition(params, ...rest);
      };

      // 1. Start completeAppointment first so its pre-transition reconcile runs against v1 only.
      const detCompletePromise = apiReq('PUT', `/appointments/complete/${detAppt.id}`, { token: doctor1Token });
      await beforeTransPaused.promise;

      // 2. Claim v2 (sets prescriptionSyncPending.0) and pause BEFORE Phase 3 promote.
      const detFwdPaused = createDeferred();
      const detFwdResume = createDeferred();
      let detFwdOnce = false;
      Prescription.updateMany = async function (filter, update, options) {
        if (
          !detFwdOnce &&
          filter?.appointmentId === detAppt.id &&
          filter?.isCommitted === false &&
          update?.$set?.isCommitted === true
        ) {
          detFwdOnce = true;
          detFwdPaused.resolve();
          await detFwdResume.promise;
        }
        return origRxUpdateMany(filter, update, options);
      };

      const detUpdatePromise = apiReq('PUT', `/prescriptions/update/${detAppt.id}`, {
        token: doctor1Token,
        body: { prescriptions: [{ medicineName: 'Ibuprofen 400mg', dosage: '400 mg', duration: '4 ngày' }] },
      });
      await detFwdPaused.promise;

      // 3. Resume completeAppointment into transition(COMPLETED), then pause BEFORE post-transition reconcile.
      beforeTransResume.resolve();
      await afterTransPaused.promise;

      // Prove v2 is still uncommitted right before the patient reads appointment detail.
      assert.equal(
        await Prescription.countDocuments({ appointmentId: detAppt.id, version: 2, isCommitted: false }),
        1,
      );

      const patDetailMid = await apiReq('GET', `/appointments/${detAppt.id}`, { token: patient1Token });
      assert.equal(patDetailMid.status, 200, JSON.stringify(patDetailMid.body));
      assert.equal(patDetailMid.body.data.status, APPOINTMENT_STATUSES.COMPLETED);
      assert.equal(patDetailMid.body.data.prescriptions[0].medicineName, 'Ibuprofen 400mg');
      assert.equal(patDetailMid.body.data.prescriptions[0].version, 2);
      assert.equal(
        await Prescription.countDocuments({ appointmentId: detAppt.id, version: 2, isCommitted: true }),
        1,
      );

      afterTransResume.resolve();
      detFwdResume.resolve();
      const [detCompleteRes, detUpdateRes] = await Promise.all([detCompletePromise, detUpdatePromise]);
      appointmentStateService.transition = origTransition;
      Prescription.updateMany = origRxUpdateMany;
      assert.equal(detCompleteRes.status, 200, JSON.stringify(detCompleteRes.body));
      assert.equal(detUpdateRes.status, 200, JSON.stringify(detUpdateRes.body));

      // Subcase B: appointment already COMPLETED with unmaterialized prescriptionSyncPending.0 ->
      // idempotent PUT /appointments/complete/:id reconciles v2 and clears pending pointer.
      const retryAppt = await Appointment.create({
        id: 58649,
        appointmentNo: 'OFF580049',
        patientId: patient1.id,
        doctorId: doctor1.id,
        specialtyId: specialty.id,
        shiftId: shift.id,
        appointmentDate: shift.date,
        appointmentTime: '14:55',
        status: APPOINTMENT_STATUSES.IN_PROGRESS,
        patients: [{ id: profileDad.id, fullName: profileDad.fullName, relationship: 'SELF' }],
      });
      const retryV1 = await apiReq('POST', `/prescriptions/batch-create/${retryAppt.id}`, {
        token: doctor1Token,
        body: { prescriptions: [{ medicineName: 'Vitamin B1', dosage: '100 mg', duration: '3 ngày' }] },
      });
      const retryBatchId = 'retry-complete-batch-58649-v2';
      await Prescription.create({
        appointmentId: retryAppt.id,
        patientIndex: 0,
        patientProfileId: profileDad.id,
        patientName: profileDad.fullName,
        medicineName: 'Amoxicillin 500mg',
        dosage: '500 mg',
        duration: '5 ngày',
        version: 2,
        isLatest: false,
        isCommitted: false,
        writeBatchId: retryBatchId,
        lineIndex: 0,
        prescribedBy: doctor1.id,
      });
      await Appointment.updateOne(
        { id: retryAppt.id },
        {
          $set: {
            status: APPOINTMENT_STATUSES.COMPLETED,
            'prescriptionVersions.0': 2,
            'prescriptionSyncPending.0': {
              version: 2,
              writeBatchId: retryBatchId,
              existingIds: [retryV1.body.data[0].id],
              committedAt: fakeClock.now(),
            },
          },
        },
      );
      const retryCompleteRes = await apiReq('PUT', `/appointments/complete/${retryAppt.id}`, { token: doctor1Token });
      assert.equal(retryCompleteRes.status, 200, JSON.stringify(retryCompleteRes.body));
      const retryRows = await Prescription.find({ appointmentId: retryAppt.id }).sort({ version: -1 }).lean();
      assert.deepEqual(retryRows.map((r) => r.version), [2, 1]);
      assert.deepEqual(retryRows.filter((r) => r.isLatest).map((r) => r.version), [2]);
      assert.equal(retryRows.every((r) => r.isCommitted === true), true);
      const retryApptAfter = await Appointment.findOne({ id: retryAppt.id }).lean();
      assert.equal(retryApptAfter.prescriptionSyncPending?.['0'], undefined);
      const retryDetail = await apiReq('GET', `/appointments/${retryAppt.id}`, { token: patient1Token });
      assert.equal(retryDetail.status, 200);
      assert.equal(retryDetail.body.data.prescriptions[0].medicineName, 'Amoxicillin 500mg');

      // 13c-7. Active pendingWrite cannot be overwritten by a stale writer (PRRT_kwDOVrnjmM7LMZZ8)
      const pwAppt = await Appointment.create({
        id: 58650,
        appointmentNo: 'OFF580050',
        patientId: patient1.id,
        doctorId: doctor1.id,
        specialtyId: specialty.id,
        shiftId: shift.id,
        appointmentDate: shift.date,
        appointmentTime: '15:15',
        status: APPOINTMENT_STATUSES.IN_PROGRESS,
        patients: [{ id: profileDad.id, fullName: profileDad.fullName, relationship: 'SELF' }],
      });
      await apiReq('PUT', `/emr/appointments/${pwAppt.id}`, {
        token: doctor1Token,
        body: { diagnosis: 'Cũ', chiefComplaint: 'Ho' },
      });

      const pwAPaused = createDeferred();
      const pwAResume = createDeferred();
      const pwBPaused = createDeferred();
      const pwBResume = createDeferred();
      let pwStageCall = 0;
      MedicalRecord.findOneAndUpdate = function (...args) {
        const filter = args[0] || {};
        if (filter.appointmentId === pwAppt.id && filter.version === 1) {
          pwStageCall += 1;
          if (pwStageCall === 1) {
            return {
              lean: async () => {
                pwAPaused.resolve();
                await pwAResume.promise;
                return origEmrFindOneAndUpdate(...args).lean();
              },
            };
          }
          if (pwStageCall === 2) {
            const q = origEmrFindOneAndUpdate(...args);
            const origLean = q.lean.bind(q);
            q.lean = async () => {
              const res = await origLean();
              pwBPaused.resolve();
              await pwBResume.promise;
              return res;
            };
            return q;
          }
        }
        return origEmrFindOneAndUpdate(...args);
      };

      const pwAPromise = apiReq('PUT', `/emr/appointments/${pwAppt.id}`, {
        token: doctor1Token,
        body: { chiefComplaint: 'Ho kéo dài' },
      });
      await pwAPaused.promise;
      fakeClock.advanceByMs(16000);

      const pwBPromise = apiReq('PUT', `/emr/appointments/${pwAppt.id}`, {
        token: doctor1Token,
        body: { diagnosis: 'Viêm thanh quản' },
      });
      await pwBPaused.promise;

      // Resume stale A while B's lock and pendingWrite.expiresAt are still active -> A must fail 409
      pwAResume.resolve();
      const pwARes = await pwAPromise;
      assert.equal(pwARes.status, 409, JSON.stringify(pwARes.body));
      assert.equal(pwARes.body?.error?.code, 'CONCURRENT_CLINICAL_UPDATE');

      // Resume B -> must commit Phase 2 and apply Phase 3 cleanly with diagnosis preserved
      pwBResume.resolve();
      const pwBRes = await pwBPromise;
      MedicalRecord.findOneAndUpdate = origEmrFindOneAndUpdate;
      assert.equal(pwBRes.status, 200, JSON.stringify(pwBRes.body));
      assert.equal(pwBRes.body.data.diagnosis, 'Viêm thanh quản');
      assert.equal(pwBRes.body.data.version, 2);
      const finalPw = await MedicalRecord.findOne({ appointmentId: pwAppt.id, patientIndex: 0 }).lean();
      assert.equal(finalPw.diagnosis, 'Viêm thanh quản');
      assert.equal(finalPw.version, 2);
      assert.equal(finalPw.pendingWrite, null);
    } finally {
      auditService.recordAudit = origRecordAudit;
      appointmentStateService.transition = origTransition;
      Prescription.updateMany = origRxUpdateMany;
      MedicalRecord.create = origEmrCreate;
      MedicalRecord.findOneAndUpdate = origEmrFindOneAndUpdate;
      setClock(origClock);
      if (prevTxFlag === undefined) delete process.env.ENABLE_MONGO_TRANSACTIONS;
      else process.env.ENABLE_MONGO_TRANSACTIONS = prevTxFlag;
    }
  });
});
