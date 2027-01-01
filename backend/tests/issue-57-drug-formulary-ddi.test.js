const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const mongoose = require('mongoose');
const jwt = require('jsonwebtoken');

const app = require('../src/app');
const env = require('../src/config/env');
const drugDatabase = require('../src/data/drugIngredients.json');
const { Appointment, User, PatientProfile, Prescription, AuditLog } = require('../src/models');
const { APPOINTMENT_STATUSES, AUDIT_ACTIONS } = require('../src/constants/enums');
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

  test.test('7. PR #92 review regressions: Statin tag, inline patient isolation, combo drugs, multi-allergy, negation, duplicate brands, frequency & tablet dose', async () => {
    // 7a. Rosuvastatin must trigger CI_STATIN_PREG_LIVER (tag STATIN)
    const rosuReport = evaluatePrescriptionSafety(
      [{ medicineName: 'Rosuvastatin 10mg' }],
      { medicalHistory: ['suy gan'] },
    );
    assert.ok(rosuReport.contraindicationWarnings.some((w) => w.code === 'CI_STATIN_PREG_LIVER' && w.severity === 'HIGH'));

    // 7b. Inline patient (id: null) must NOT pull allergies/medicalHistory from another relative's PatientProfile
    const inlineAppt = await Appointment.create({
      appointmentNo: `I57_INLINE_${Date.now()}`,
      patientId: patient.id, // same ownerId who owns profile with Aspirin allergy + Loét dạ dày tá tràng
      doctorId: doctor.id,
      specialtyId: 1,
      shiftId: 572,
      appointmentDate: '2026-12-21',
      appointmentTime: '10:00',
      status: APPOINTMENT_STATUSES.IN_PROGRESS,
      patients: [
        {
          id: null,
          fullName: 'Inline Clean Relative',
          intake: {
            allergies: [],
            medicalHistory: [],
            currentMedications: null,
          },
        },
      ],
    });
    try {
      const inlineCheck = await apiRequest('POST', `/api/prescriptions/safety-check/${inlineAppt.id}`, {
        headers: { Authorization: `Bearer ${doctorToken}` },
        body: { prescriptions: [{ medicineName: 'Ibuprofen 400mg', dosage: '400 mg' }] },
      });
      assert.equal(inlineCheck.status, 200);
      assert.equal(inlineCheck.body.data.allergyWarnings.length, 0);
      assert.equal(inlineCheck.body.data.contraindicationWarnings.length, 0);
    } finally {
      await Appointment.deleteMany({ id: inlineAppt.id });
    }

    // 7c. Combination drug resolution & fixed-dose Augmentin ratio
    const comboDdi = evaluatePrescriptionSafety(
      [{ medicineName: 'Paracetamol + Ibuprofen', dosage: '1 viên' }],
      { currentMedications: 'Warfarin 5mg' },
    );
    assert.ok(comboDdi.interactionWarnings.some((w) => w.code === 'DDI_WARFARIN_NSAID' && w.severity === 'MAJOR'));
    assert.equal(comboDdi.unlistedDrugs.length, 0);
    assert.equal(comboDdi.catalogMatches[0].found, true);

    const comboPartialUnlisted = evaluatePrescriptionSafety([{ medicineName: 'Paracetamol + ThuocLa' }]);
    assert.equal(comboPartialUnlisted.unlistedDrugs.length, 1);
    assert.equal(comboPartialUnlisted.catalogMatches[0].found, false);
    assert.ok(comboPartialUnlisted.unlistedDrugs[0].message.includes('ThuocLa'));

    const augmentinRatio = evaluatePrescriptionSafety([{ medicineName: 'Augmentin 875/125mg', dosage: '1 viên' }]);
    assert.equal(augmentinRatio.unlistedDrugs.length, 0);
    assert.equal(augmentinRatio.catalogMatches[0].found, true);
    assert.equal(augmentinRatio.catalogMatches[0].canonicalName, 'Augmentin');

    // 7d. Multiple drugs in one allergy string
    const multiAllergyAspirin = checkDrugAllergies([{ medicineName: 'Aspirin 81mg' }], ['Aspirin và Ciprofloxacin']);
    assert.equal(multiAllergyAspirin.length, 1);
    assert.equal(multiAllergyAspirin[0].allergyGroup, 'NSAID');
    const multiAllergyIbuprofen = checkDrugAllergies([{ medicineName: 'Ibuprofen 400mg' }], ['Aspirin và Ciprofloxacin']);
    assert.equal(multiAllergyIbuprofen.length, 1);
    assert.equal(multiAllergyIbuprofen[0].allergyGroup, 'NSAID');
    const multiAllergyLevo = checkDrugAllergies([{ medicineName: 'Levofloxacin 500mg' }], ['Aspirin và Ciprofloxacin']);
    assert.equal(multiAllergyLevo.length, 1);
    assert.equal(multiAllergyLevo[0].allergyGroup, 'Fluoroquinolone');

    // 7e. Combo component isolation ("Clavulanic acid" must warn Augmentin, NOT Amoxicillin)
    assert.deepEqual(checkDrugAllergies([{ medicineName: 'Amoxicillin 500mg' }], ['Clavulanic acid']), []);
    const clavHit = checkDrugAllergies([{ medicineName: 'Augmentin 625mg' }], ['Clavulanic acid']);
    assert.equal(clavHit.length, 1);
    assert.equal(clavHit[0].code, 'ALLERGY_DIRECT');
    const amoxCurrent = evaluatePrescriptionSafety(
      [{ medicineName: 'Allopurinol 300mg' }],
      { currentMedications: 'Amoxicillin 500mg' },
    );
    assert.equal(
      amoxCurrent.interactionWarnings.filter((w) => w.medicineB.includes('Augmentin')).length,
      0,
    );

    // 7f. Allergy severity priority: DIRECT (HIGH) beats CROSS_REACTIVITY (MODERATE)
    const priorityHits = checkDrugAllergies([{ medicineName: 'Meropenem 1g' }], ['Penicillin', 'Meropenem']);
    assert.equal(priorityHits.length, 1);
    assert.equal(priorityHits[0].code, 'ALLERGY_DIRECT');
    assert.equal(priorityHits[0].severity, 'HIGH');

    // 7g. Duplicate active ingredient across two brands of the same canonical drug & vs currentMedications
    const sameCanonicalBrands = evaluatePrescriptionSafety([
      { medicineName: 'Tylenol 500mg' },
      { medicineName: 'Hapacol 500mg' },
    ]);
    assert.ok(sameCanonicalBrands.interactionWarnings.some((w) => w.code === 'DUPLICATE_ACTIVE_INGREDIENT'));
    const sameCanonicalCurrent = evaluatePrescriptionSafety(
      [{ medicineName: 'Paracetamol 500mg' }],
      { currentMedications: 'Paracetamol 500mg' },
    );
    assert.ok(sameCanonicalCurrent.interactionWarnings.some((w) => w.code === 'DUPLICATE_ACTIVE_INGREDIENT'));

    // 7h. DDI deduplication: Warfarin+NSAID only DDI_WARFARIN_NSAID; Rivaroxaban+NSAID triggers DDI_ANTICOAGULANT_NSAID
    const warfarinOnly = evaluatePrescriptionSafety([
      { medicineName: 'Warfarin 5mg' },
      { medicineName: 'Ibuprofen 400mg' },
    ]);
    assert.ok(warfarinOnly.interactionWarnings.some((w) => w.code === 'DDI_WARFARIN_NSAID'));
    assert.equal(warfarinOnly.interactionWarnings.some((w) => w.code === 'DDI_ANTICOAGULANT_NSAID'), false);
    const doacHit = evaluatePrescriptionSafety([
      { medicineName: 'Rivaroxaban 20mg' },
      { medicineName: 'Ibuprofen 400mg' },
    ]);
    assert.ok(doacHit.interactionWarnings.some((w) => w.code === 'DDI_ANTICOAGULANT_NSAID'));

    // 7i. Negation handling in medicalHistory
    assert.equal(
      evaluatePrescriptionSafety([{ medicineName: 'Enalapril 10mg' }], { medicalHistory: ['Không mang thai'] }).contraindicationWarnings.length,
      0,
    );
    assert.equal(
      evaluatePrescriptionSafety([{ medicineName: 'Ibuprofen 400mg' }], { medicalHistory: ['Không có tiền sử loét dạ dày'] }).contraindicationWarnings.length,
      0,
    );
    assert.ok(
      evaluatePrescriptionSafety([{ medicineName: 'Enalapril 10mg' }], { medicalHistory: ['Không dị ứng, mang thai 20 tuần'] }).contraindicationWarnings.some((w) => w.code === 'CI_ACEI_PREG'),
    );

    // 7j. Frequency parsing & tablet dose conversion / DOSE_UNVERIFIED
    assert.equal(
      evaluatePrescriptionSafety([{ medicineName: 'Amoxicillin 500mg', dosage: '500 mg', instructions: 'Uống trong 10 ngày' }]).doseWarnings.length,
      0,
    );
    assert.equal(
      evaluatePrescriptionSafety([{ medicineName: 'Amoxicillin 500mg', dosage: '500 mg', instructions: 'Hộp 3 vỉ x 10 viên' }]).doseWarnings.length,
      0,
    );
    const tabletExceeded = evaluatePrescriptionSafety([
      { medicineName: 'Paracetamol 500mg', dosage: '2 viên', instructions: 'Ngày uống 5 lần' },
    ]);
    assert.ok(tabletExceeded.doseWarnings.some((w) => w.code === 'MAX_DAILY_DOSE_EXCEEDED' && w.estimatedDailyMg === 5000));
    assert.equal(tabletExceeded.summary.hasBlockingWarnings, true);

    const tabletUnverified = evaluatePrescriptionSafety([
      { medicineName: 'Paracetamol', dosage: '2 viên' },
    ]);
    assert.ok(tabletUnverified.doseWarnings.some((w) => w.code === 'DOSE_UNVERIFIED' && w.severity === 'INFO'));
    assert.equal(tabletUnverified.summary.hasBlockingWarnings, false);
    assert.equal(tabletUnverified.summary.hasWarnings, true);
  });

  test.test('8. PR #92 Round 2 regressions: decimal countable doses and conjunction/comma/unseparated combination drugs', () => {
    // 8a. Decimal countable doses must preserve fractional values
    assert.equal(
      evaluatePrescriptionSafety([
        { medicineName: 'Paracetamol 500mg', dosage: '0.5 viên', instructions: 'Ngày uống 3 lần' },
      ]).doseWarnings.length,
      0,
    );
    assert.equal(
      evaluatePrescriptionSafety([
        { medicineName: 'Paracetamol 500mg', dosage: '0,5 viên', instructions: 'Ngày uống 3 lần' },
      ]).doseWarnings.length,
      0,
    );
    assert.equal(
      evaluatePrescriptionSafety([
        { medicineName: 'Paracetamol 500mg', dosage: '1.5 viên', instructions: 'Ngày uống 4 lần' },
      ]).doseWarnings.length,
      0,
    );
    assert.equal(
      evaluatePrescriptionSafety([
        { medicineName: 'Paracetamol 500mg', dosage: '1,5 viên', instructions: 'Ngày uống 4 lần' },
      ]).doseWarnings.length,
      0,
    );

    const attachedDecimal = evaluatePrescriptionSafety([
      { medicineName: 'Paracetamol 500mg', dosage: '1.5viên', instructions: 'Ngày uống 6 lần' },
    ]);
    assert.ok(attachedDecimal.doseWarnings.some((w) => w.code === 'MAX_DAILY_DOSE_EXCEEDED' && w.estimatedDailyMg === 4500));

    const ninePointFive = evaluatePrescriptionSafety([
      { medicineName: 'Paracetamol 100mg', dosage: '9.5 viên', instructions: 'Ngày uống 5 lần' },
    ]);
    assert.ok(ninePointFive.doseWarnings.some((w) => w.code === 'MAX_DAILY_DOSE_EXCEEDED' && w.estimatedDailyMg === 4750));
    assert.equal(ninePointFive.summary.hasBlockingWarnings, true);

    // 8b. Conjunction, comma, and unseparated multi-drug combination inputs
    for (const comboName of [
      'Paracetamol và Ibuprofen',
      'Paracetamol, Ibuprofen',
      'Paracetamol and Ibuprofen',
      'Paracetamol với Ibuprofen',
      'Paracetamol Ibuprofen',
    ]) {
      const report = evaluatePrescriptionSafety(
        [{ medicineName: comboName }],
        { currentMedications: 'Warfarin 5mg' },
      );
      assert.ok(
        report.interactionWarnings.some((w) => w.code === 'DDI_WARFARIN_NSAID' && w.severity === 'MAJOR'),
        `Expected DDI_WARFARIN_NSAID for '${comboName}'`,
      );
      assert.equal(report.unlistedDrugs.length, 0, `Expected no unlistedDrugs for '${comboName}'`);
      assert.equal(report.catalogMatches[0].found, true, `Expected found=true for '${comboName}'`);
    }

    const conjUnlisted = evaluatePrescriptionSafety([{ medicineName: 'Paracetamol và ThuocLa' }]);
    assert.equal(conjUnlisted.unlistedDrugs.length, 1);
    assert.equal(conjUnlisted.catalogMatches[0].found, false);
    assert.ok(conjUnlisted.unlistedDrugs[0].message.includes('ThuocLa'));

    const augmentinFixed = evaluatePrescriptionSafety([{ medicineName: 'Augmentin 875/125mg', dosage: '1 viên' }]);
    assert.equal(augmentinFixed.unlistedDrugs.length, 0);
    assert.equal(augmentinFixed.catalogMatches[0].canonicalName, 'Augmentin');
  });

  test.test('9. PR #92 Round 3 regressions: multi-drug unseparated segments inside conjunction combinations', () => {
    const mixedCombo = evaluatePrescriptionSafety(
      [{ medicineName: 'Paracetamol Ibuprofen và Omeprazole' }],
      { currentMedications: 'Warfarin 5mg' },
    );
    assert.ok(mixedCombo.interactionWarnings.some((w) => w.code === 'DDI_WARFARIN_NSAID' && w.severity === 'MAJOR'));
    assert.equal(mixedCombo.unlistedDrugs.length, 0);
    assert.equal(mixedCombo.catalogMatches[0].found, true);
    assert.ok(mixedCombo.catalogMatches[0].activeIngredients.includes('Paracetamol'));
    assert.ok(mixedCombo.catalogMatches[0].activeIngredients.includes('Ibuprofen'));
    assert.ok(mixedCombo.catalogMatches[0].activeIngredients.includes('Omeprazole'));

    const mixedWithUnlisted = evaluatePrescriptionSafety(
      [{ medicineName: 'Paracetamol Ibuprofen và ThuocLa' }],
      { currentMedications: 'Warfarin 5mg' },
    );
    assert.ok(mixedWithUnlisted.interactionWarnings.some((w) => w.code === 'DDI_WARFARIN_NSAID' && w.severity === 'MAJOR'));
    assert.equal(mixedWithUnlisted.unlistedDrugs.length, 1);
    assert.ok(mixedWithUnlisted.unlistedDrugs[0].message.includes('ThuocLa'));
    assert.equal(mixedWithUnlisted.catalogMatches[0].found, false);

    const mixedDoseUnverified = evaluatePrescriptionSafety([
      { medicineName: 'Paracetamol Ibuprofen và Omeprazole 20mg', dosage: '1 viên' },
    ]);
    assert.ok(mixedDoseUnverified.doseWarnings.some((w) => w.code === 'DOSE_UNVERIFIED' && w.severity === 'INFO'));
  });

  test.test('10. Unified Issue #56 + #57: blocking cross-reactivity/DDI override requires overrideReason, writes AuditLog, and checks unlisted activeIngredient', async () => {
    // Unlisted medicine with matching activeIngredient triggers ALLERGY_DIRECT_UNLISTED
    const unlistedIngrHits = checkDrugAllergies(
      [{ medicineName: 'BietDuocLa 100mg', activeIngredient: 'ThuocHoatChatLa' }],
      ['ThuocHoatChatLa'],
    );
    assert.equal(unlistedIngrHits.length, 1);
    assert.equal(unlistedIngrHits[0].code, 'ALLERGY_DIRECT_UNLISTED');

    // Fresh appointment with Penicillin allergy + Warfarin currentMedications
    const unifiedAppt = await Appointment.create({
      appointmentNo: `I57_U_${Date.now()}`,
      patientId: patient.id,
      doctorId: doctor.id,
      specialtyId: 1,
      shiftId: 573,
      appointmentDate: '2026-12-22',
      appointmentTime: '11:00',
      status: APPOINTMENT_STATUSES.IN_PROGRESS,
      patients: [
        {
          id: null,
          fullName: 'Unified Test Patient',
          intake: {
            allergies: ['Penicillin'],
            medicalHistory: [],
            currentMedications: 'Warfarin 5mg',
          },
        },
      ],
    });

    try {
      // Missing / short overrideReason must return 400 ALLERGY_OVERRIDE_REASON_REQUIRED
      const shortReasonRes = await apiRequest('POST', `/api/prescriptions/batch-create/${unifiedAppt.id}`, {
        headers: { Authorization: `Bearer ${doctorToken}` },
        body: {
          prescriptions: [
            { medicineName: 'Zinnat 250mg', dosage: '250 mg', duration: '5 ngày' },
            { medicineName: 'Ibuprofen 400mg', dosage: '400 mg', duration: '5 ngày' },
          ],
          overrideAllergyConfirmation: true,
          overrideReason: 'ok',
        },
      });
      assert.equal(shortReasonRes.status, 400);
      assert.equal(shortReasonRes.body.error.code, 'ALLERGY_OVERRIDE_REASON_REQUIRED');
      assert.ok(shortReasonRes.body.error.details.some((w) => w.patientName === 'Unified Test Patient' && w.code === 'ALLERGY_CROSS_REACTIVITY'));
      assert.ok(shortReasonRes.body.error.details.some((w) => w.code === 'DDI_WARFARIN_NSAID'));

      // Valid clinical overrideReason succeeds with 201, marks both overridden rows, creates AuditLog, and includes meta.safetyReport
      const reason = 'Đã hội chẩn lâm sàng và theo dõi sát INR / phản ứng dị ứng';
      const overrideRes = await apiRequest('POST', `/api/prescriptions/batch-create/${unifiedAppt.id}`, {
        headers: { Authorization: `Bearer ${doctorToken}` },
        body: {
          prescriptions: [
            { medicineName: 'Zinnat 250mg', dosage: '250 mg', duration: '5 ngày' },
            { medicineName: 'Ibuprofen 400mg', dosage: '400 mg', duration: '5 ngày' },
          ],
          overrideAllergyConfirmation: true,
          overrideReason: reason,
        },
      });
      assert.equal(overrideRes.status, 201);
      assert.equal(overrideRes.body.data[0].allergyWarningAcknowledged, true);
      assert.equal(overrideRes.body.data[0].allergyOverrideReason, reason);
      assert.equal(overrideRes.body.data[1].allergyWarningAcknowledged, true);
      assert.equal(overrideRes.body.data[1].allergyOverrideReason, reason);
      assert.ok(overrideRes.body.meta.safetyReport.allergyWarnings.length >= 1);
      assert.ok(overrideRes.body.meta.safetyReport.interactionWarnings.some((w) => w.code === 'DDI_WARFARIN_NSAID'));

      const auditLogs = await AuditLog.find({
        action: AUDIT_ACTIONS.PRESCRIPTION_ALLERGY_OVERRIDE,
        targetId: unifiedAppt.id,
      }).lean();
      assert.equal(auditLogs.length, 1);
      assert.equal(auditLogs[0].reason, reason);
      assert.ok(auditLogs[0].changes.after.overriddenWarnings.some((w) => w.code === 'ALLERGY_CROSS_REACTIVITY'));
      assert.ok(auditLogs[0].changes.after.overriddenWarnings.some((w) => w.code === 'DDI_WARFARIN_NSAID'));
    } finally {
      await AuditLog.deleteMany({ action: AUDIT_ACTIONS.PRESCRIPTION_ALLERGY_OVERRIDE, targetId: unifiedAppt.id });
      await Prescription.deleteMany({ appointmentId: unifiedAppt.id });
      await Appointment.deleteMany({ id: unifiedAppt.id });
    }
  });
});
