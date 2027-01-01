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
});
