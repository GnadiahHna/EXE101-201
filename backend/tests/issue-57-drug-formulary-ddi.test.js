const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const mongoose = require('mongoose');
const jwt = require('jsonwebtoken');

const app = require('../src/app');
const env = require('../src/config/env');
const drugDatabase = require('../src/data/drugIngredients.json');
const { Appointment, User, PatientProfile, Prescription } = require('../src/models');
const { APPOINTMENT_STATUSES } = require('../src/constants/enums');
const { checkDrugAllergies } = require('../src/utils/drugAllergyChecker');
const { evaluatePrescriptionSafety } = require('../src/utils/drugSafetyChecker');

test.describe('Issue #57: Drug formulary (ATC), cross-reactivity, DDI, contraindications & dose checks', () => {
  let server;
  let port;
  let patient;
  let doctor;
  let otherDoctor;
  let profile;
  let appointment;
  let doctorToken;
  let otherDoctorToken;
  let patientToken;

  async function apiRequest(method, path, options = {}) {
    const res = await fetch(`http://127.0.0.1:${port}${path}`, {
      method,
      headers: {
        'Content-Type': 'application/json',
        ...(options.headers || {}),
      },
      body: options.body ? JSON.stringify(options.body) : undefined,
    });
    const body = await res.json().catch(() => null);
    return { status: res.status, body };
  }

  test.before(async () => {
    const mongoUri = process.env.MONGO_URI || 'mongodb://127.0.0.1:27017/clinic_booking_test_issue57';
    if (mongoose.connection.readyState === 0) {
      await mongoose.connect(mongoUri);
    }
    server = http.createServer(app);
    await new Promise((resolve) => {
      server.listen(0, '127.0.0.1', () => {
        port = server.address().port;
        resolve();
      });
    });

    await User.deleteMany({ email: /@issue57-test\.com$/ });

    patient = await User.create({
      fullName: 'Issue 57 Patient',
      email: 'patient@issue57-test.com',
      role: 'Patient',
      userType: 'Patient',
      password: 'Password123!',
      emailVerified: true,
    });

    doctor = await User.create({
      fullName: 'Issue 57 Doctor',
      email: 'doctor@issue57-test.com',
      role: 'Doctor',
      userType: 'Doctor',
      specialtyId: 1,
      password: 'Password123!',
      emailVerified: true,
    });

    otherDoctor = await User.create({
      fullName: 'Issue 57 Other Doctor',
      email: 'other-doctor@issue57-test.com',
      role: 'Doctor',
      userType: 'Doctor',
      specialtyId: 1,
      password: 'Password123!',
      emailVerified: true,
    });

    profile = await PatientProfile.create({
      ownerId: patient.id,
      fullName: 'Issue 57 Patient Profile',
      allergies: ['Aspirin'],
      medicalHistory: ['Loét dạ dày tá tràng'],
      isArchived: false,
    });

    appointment = await Appointment.create({
      appointmentNo: `I57_${Date.now()}`,
      patientId: patient.id,
      doctorId: doctor.id,
      specialtyId: 1,
      shiftId: 571,
      appointmentDate: '2026-12-20',
      appointmentTime: '09:00',
      status: APPOINTMENT_STATUSES.IN_PROGRESS,
      patients: [
        {
          id: profile.id,
          fullName: profile.fullName,
          intake: {
            allergies: ['Penicillin'],
            medicalHistory: [],
            currentMedications: 'Đang dùng Warfarin 5mg mỗi tối',
          },
        },
      ],
    });

    doctorToken = jwt.sign(
      { userId: doctor.id, id: doctor.id, role: 'Doctor', tokenVersion: 0 },
      env.jwtSecret,
    );
    otherDoctorToken = jwt.sign(
      { userId: otherDoctor.id, id: otherDoctor.id, role: 'Doctor', tokenVersion: 0 },
      env.jwtSecret,
    );
    patientToken = jwt.sign(
      { userId: patient.id, id: patient.id, role: 'Patient', tokenVersion: 0 },
      env.jwtSecret,
    );
  });

  test.after(async () => {
    try {
      const userIds = [patient?.id, doctor?.id, otherDoctor?.id].filter(Boolean);
      if (appointment?.id) {
        await Prescription.deleteMany({ appointmentId: appointment.id });
        await Appointment.deleteMany({ id: appointment.id });
      }
      if (profile?.id) {
        await PatientProfile.deleteMany({ id: profile.id });
      }
      if (userIds.length > 0) {
        await User.deleteMany({ id: { $in: userIds } });
      }
    } catch {
      // ignore cleanup error
    }
    if (server) {
      await new Promise((resolve) => server.close(resolve));
    }
    if (mongoose.connection.readyState !== 0) {
      await mongoose.disconnect();
    }
  });

  test.test('1. Formulary integrity: >= 50 entries with ATC codes and VN brand names', () => {
    assert.ok(Array.isArray(drugDatabase), 'drugIngredients.json must be an array');
    assert.ok(drugDatabase.length >= 50, `Expected >= 50 formulary entries, got ${drugDatabase.length}`);

    const atcPattern = /^[A-Z]\d{2}[A-Z]{2}\d{2}$/;
    for (const entry of drugDatabase) {
      assert.ok(entry.name, 'name is required');
      assert.match(entry.atcCode, atcPattern, `Invalid ATC code for ${entry.name}: ${entry.atcCode}`);
      assert.ok(entry.activeIngredient, `activeIngredient required for ${entry.name}`);
      assert.ok(Array.isArray(entry.activeIngredients) && entry.activeIngredients.length >= 1);
      assert.ok(Array.isArray(entry.brandNames) && entry.brandNames.length >= 1);
      assert.ok(entry.drugClass, `drugClass required for ${entry.name}`);
      assert.ok(entry.allergyGroup, `allergyGroup required for ${entry.name}`);
      assert.ok(Array.isArray(entry.interactionTags), `interactionTags array required for ${entry.name}`);
    }

    const originalSampleNames = ['Amoxicillin', 'Augmentin', 'Cephalexin', 'Cefuroxime', 'Aspirin', 'Ibuprofen', 'Paracetamol', 'Bactrim'];
    for (const name of originalSampleNames) {
      assert.ok(drugDatabase.some((d) => d.name === name), `Missing baseline drug ${name}`);
    }
  });

  test.test('2. NSAID group allergy mapping & β-lactam cross-reactivity', () => {
    const nsaidHits = checkDrugAllergies(
      [{ medicineName: 'Ibuprofen 400mg' }, { medicineName: 'Voltaren 50mg' }],
      ['Aspirin'],
    );
    assert.equal(nsaidHits.length, 2);
    assert.equal(nsaidHits[0].allergyGroup, 'NSAID');
    assert.equal(nsaidHits[0].matchType, 'GROUP_CLASS');
    assert.equal(nsaidHits[1].allergyGroup, 'NSAID');
    assert.equal(nsaidHits[1].matchType, 'GROUP_CLASS');

    const paraHit = checkDrugAllergies([{ medicineName: 'Panadol 500mg' }], ['Acetaminophen']);
    assert.equal(paraHit.length, 1);
    assert.equal(paraHit[0].allergyGroup, 'Paracetamol');

    const cephHits = checkDrugAllergies(
      [
        { medicineName: 'Cephalexin 500mg' },
        { medicineName: 'Zinnat 250mg' },
        { medicineName: 'Cefixime 200mg' },
      ],
      ['Penicillin'],
    );
    assert.equal(cephHits.length, 3);
    for (const hit of cephHits) {
      assert.equal(hit.code, 'ALLERGY_CROSS_REACTIVITY');
      assert.equal(hit.allergyGroup, 'Cephalosporin');
      assert.equal(hit.severity, 'HIGH');
    }

    const carbapenemHit = checkDrugAllergies([{ medicineName: 'Meropenem 1g' }], ['Penicillin']);
    assert.equal(carbapenemHit.length, 1);
    assert.equal(carbapenemHit[0].code, 'ALLERGY_CROSS_REACTIVITY');
    assert.equal(carbapenemHit[0].allergyGroup, 'Carbapenem');
    assert.equal(carbapenemHit[0].severity, 'MODERATE');

    const betaLactamHits = checkDrugAllergies(
      [{ medicineName: 'Amoxicillin 500mg' }, { medicineName: 'Cefuroxime 500mg' }],
      ['β-lactam'],
    );
    assert.equal(betaLactamHits.length, 2);
  });

  test.test('3. Whole-phrase boundary & Vietnamese diacritic normalization', () => {
    assert.deepEqual(checkDrugAllergies([{ medicineName: 'Aspirin 81mg' }], ['sin']), []);
    assert.deepEqual(checkDrugAllergies([{ medicineName: 'Penicillin V 500mg' }], ['in']), []);

    const unlistedMatch = checkDrugAllergies([{ medicineName: 'Thuốc Lạ' }], ['thuoc la']);
    assert.equal(unlistedMatch.length, 1);
    assert.equal(unlistedMatch[0].code, 'ALLERGY_DIRECT_UNLISTED');

    const report = evaluatePrescriptionSafety(
      [{ medicineName: 'Ibuprofen 400mg', dosage: '400 mg' }],
      { medicalHistory: ['loet da day'] },
    );
    assert.equal(report.contraindicationWarnings.length, 1);
    assert.equal(report.contraindicationWarnings[0].code, 'CI_NSAID_GI');
  });

  test.test('4. Drug-drug interactions, duplicate active ingredient, and currentMedications', () => {
    const warfarinNsaid = evaluatePrescriptionSafety([
      { medicineName: 'Warfarin 5mg' },
      { medicineName: 'Ibuprofen 400mg' },
    ]);
    assert.ok(warfarinNsaid.interactionWarnings.some((w) => w.code === 'DDI_WARFARIN_NSAID' && w.severity === 'MAJOR'));
    assert.equal(warfarinNsaid.summary.hasBlockingWarnings, true);

    const nitratePde5 = evaluatePrescriptionSafety([
      { medicineName: 'Nitromint' },
      { medicineName: 'Viagra 50mg' },
    ]);
    assert.ok(nitratePde5.interactionWarnings.some((w) => w.code === 'DDI_NITRATE_PDE5' && w.severity === 'CONTRAINDICATED'));
    assert.equal(nitratePde5.summary.hasBlockingWarnings, true);

    const clopiPpi = evaluatePrescriptionSafety([
      { medicineName: 'Plavix 75mg' },
      { medicineName: 'Losec 20mg' },
    ]);
    assert.ok(clopiPpi.interactionWarnings.some((w) => w.code === 'DDI_CLOPIDOGREL_PPI_CYP2C19' && w.severity === 'MAJOR'));

    const duplicatePara = evaluatePrescriptionSafety([
      { medicineName: 'Panadol 500mg' },
      { medicineName: 'Efferalgan 500mg' },
    ]);
    assert.ok(duplicatePara.interactionWarnings.some((w) => w.code === 'DUPLICATE_ACTIVE_INGREDIENT' && w.severity === 'MODERATE'));
    assert.equal(duplicatePara.summary.hasBlockingWarnings, false);

    const currentMedHit = evaluatePrescriptionSafety(
      [{ medicineName: 'Diclofenac 50mg' }],
      { currentMedications: 'Đang dùng Warfarin 5mg mỗi tối' },
    );
    assert.ok(currentMedHit.interactionWarnings.some((w) => w.code === 'DDI_WARFARIN_NSAID' && w.source === 'CURRENT_MEDICATION'));
  });

  test.test('5. Contraindications, dose limits, and unlisted drug warning', () => {
    const ciReport = evaluatePrescriptionSafety(
      [
        { medicineName: 'Ibuprofen 400mg' },
        { medicineName: 'Glucophage 500mg' },
      ],
      { medicalHistory: ['Loét dạ dày tá tràng', 'Suy thận mạn'] },
    );
    assert.ok(ciReport.contraindicationWarnings.some((w) => w.code === 'CI_NSAID_GI'));
    assert.ok(ciReport.contraindicationWarnings.some((w) => w.code === 'CI_METFORMIN_RENAL'));

    const doseSingle = evaluatePrescriptionSafety([
      { medicineName: 'Paracetamol', dosage: '1500 mg' },
    ]);
    assert.ok(doseSingle.doseWarnings.some((w) => w.code === 'MAX_SINGLE_DOSE_EXCEEDED'));

    const doseDailyFreq = evaluatePrescriptionSafety([
      { medicineName: 'Paracetamol', dosage: '1000 mg', frequency: '5 lần/ngày' },
    ]);
    assert.ok(doseDailyFreq.doseWarnings.some((w) => w.code === 'MAX_DAILY_DOSE_EXCEEDED'));

    const doseDailyVn = evaluatePrescriptionSafety([
      { medicineName: 'Paracetamol', dosage: '1000 mg', instructions: 'Ngày uống 5 lần' },
    ]);
    assert.ok(doseDailyVn.doseWarnings.some((w) => w.code === 'MAX_DAILY_DOSE_EXCEEDED'));

    const doseSafe = evaluatePrescriptionSafety([
      { medicineName: 'Paracetamol', dosage: '500 mg', frequency: '3 lần/ngày' },
    ]);
    assert.equal(doseSafe.doseWarnings.length, 0);

    const unlisted = evaluatePrescriptionSafety([{ medicineName: 'ThuocBiAn 100mg' }]);
    assert.equal(unlisted.unlistedDrugs.length, 1);
    assert.equal(unlisted.unlistedDrugs[0].code, 'UNLISTED_DRUG');
    assert.ok(unlisted.unlistedDrugs[0].message.includes('chưa có trong danh mục kiểm tra'));
    assert.equal(unlisted.catalogMatches[0].found, false);
  });

  test.test('6. HTTP integration: safety-check RBAC, blocking 409, and unlisted meta', async () => {
    const forbiddenRes = await apiRequest('POST', `/api/prescriptions/safety-check/${appointment.id}`, {
      headers: { Authorization: `Bearer ${patientToken}` },
      body: { prescriptions: [{ medicineName: 'Ibuprofen 400mg' }] },
    });
    assert.equal(forbiddenRes.status, 403);

    const otherDoctorRes = await apiRequest('POST', `/api/prescriptions/safety-check/${appointment.id}`, {
      headers: { Authorization: `Bearer ${otherDoctorToken}` },
      body: { prescriptions: [{ medicineName: 'Ibuprofen 400mg' }] },
    });
    assert.equal(otherDoctorRes.status, 404);

    const invalidIdRes = await apiRequest('POST', '/api/prescriptions/safety-check/abc', {
      headers: { Authorization: `Bearer ${doctorToken}` },
      body: { prescriptions: [{ medicineName: 'Ibuprofen 400mg' }] },
    });
    assert.equal(invalidIdRes.status, 400);

    const checkRes = await apiRequest('POST', `/api/prescriptions/safety-check/${appointment.id}`, {
      headers: { Authorization: `Bearer ${doctorToken}` },
      body: {
        prescriptions: [
          { medicineName: 'Ibuprofen 400mg', dosage: '400 mg' },
          { medicineName: 'Zinnat 250mg', dosage: '250 mg' },
          { medicineName: 'ThuocBiAn 100mg', dosage: '100 mg' },
        ],
      },
    });
    assert.equal(checkRes.status, 200);
    assert.ok(checkRes.body.data.allergyWarnings.some((w) => w.medicineName === 'Ibuprofen 400mg' && w.allergyGroup === 'NSAID'));
    assert.ok(checkRes.body.data.allergyWarnings.some((w) => w.medicineName === 'Zinnat 250mg' && w.code === 'ALLERGY_CROSS_REACTIVITY'));
    assert.ok(checkRes.body.data.interactionWarnings.some((w) => w.code === 'DDI_WARFARIN_NSAID'));
    assert.ok(checkRes.body.data.contraindicationWarnings.some((w) => w.code === 'CI_NSAID_GI'));
    assert.equal(checkRes.body.data.unlistedDrugs.length, 1);

    const blockedRes = await apiRequest('POST', `/api/prescriptions/batch-create/${appointment.id}`, {
      headers: { Authorization: `Bearer ${doctorToken}` },
      body: {
        prescriptions: [
          { medicineName: 'Ibuprofen 400mg', dosage: '400 mg', duration: '5 ngày' },
        ],
      },
    });
    assert.equal(blockedRes.status, 409);
    assert.equal(blockedRes.body.error.code, 'ALLERGY_WARNING');
    assert.ok(blockedRes.body.error.details.length >= 1);

    const createdUnlistedRes = await apiRequest('POST', `/api/prescriptions/batch-create/${appointment.id}`, {
      headers: { Authorization: `Bearer ${doctorToken}` },
      body: {
        prescriptions: [
          { medicineName: 'ThuocBiAn 100mg', dosage: '100 mg', duration: '5 ngày' },
        ],
      },
    });
    assert.equal(createdUnlistedRes.status, 201);
    assert.equal(createdUnlistedRes.body.meta.safetyReport.unlistedDrugs.length, 1);
  });
});
