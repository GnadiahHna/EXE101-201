const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');
const mongoose = require('mongoose');
const app = require('../src/app');
const {
  User,
  PatientProfile,
  DoctorShift,
  Appointment,
  Prescription,
  UserVoucher,
  Voucher,
  Event,
  Feedback,
} = require('../src/models');
const { signAccessToken } = require('../src/utils/jwt');
const { ROLES } = require('../src/constants/enums');

const TEST_DB_URI = process.env.MONGO_TEST_URI_PHASE3 || 'mongodb://127.0.0.1:27017/clinic_booking_test_phase3';
let server;
let baseUrl;

async function apiRequest(method, path, { token = null, body = undefined, headers = {}, rawBody = null } = {}) {
  const reqHeaders = { 'Content-Type': 'application/json', ...headers };
  if (token) reqHeaders.Authorization = `Bearer ${token}`;

  let requestBody = undefined;
  if (rawBody !== null) {
    requestBody = rawBody;
  } else if (body !== undefined) {
    requestBody = JSON.stringify(body);
  }

  const res = await fetch(`${baseUrl}${path}`, {
    method,
    headers: reqHeaders,
    body: requestBody,
  });

  const json = await res.json().catch(() => ({}));
  return { status: res.status, headers: res.headers, body: json };
}

describe('PHASE 3: Authorization (IDOR) & Public Data Leakage Security Suite', () => {
  let patientA;
  let patientB;
  let doctorA;
  let doctorB;
  let receptionist;
  let tokenPatientA;
  let tokenPatientB;
  let tokenDoctorA;
  let tokenDoctorB;
  let tokenReceptionist;

  before(async () => {
    if (mongoose.connection.readyState === 0) {
      await mongoose.connect(TEST_DB_URI);
    }
    await User.deleteMany({ email: /@idor-test\.com$/ });

    patientA = await User.create({
      fullName: 'Bệnh Nhân A IDOR',
      email: 'patientA@idor-test.com',
      phoneNumber: '0901111111',
      password: 'Password123!',
      userType: 'Patient',
      emailVerified: true,
    });

    patientB = await User.create({
      fullName: 'Bệnh Nhân B IDOR',
      email: 'patientB@idor-test.com',
      phoneNumber: '0902222222',
      password: 'Password123!',
      userType: 'Patient',
      emailVerified: true,
    });

    doctorA = await User.create({
      fullName: 'Bác Sĩ A IDOR',
      email: 'doctorA@idor-test.com',
      phoneNumber: '0903333333',
      password: 'Password123!',
      userType: 'Doctor',
      specialtyId: 1,
      consultationFee: 200000,
      isVip: true,
      emailVerified: true,
    });

    doctorB = await User.create({
      fullName: 'Bác Sĩ B IDOR',
      email: 'doctorB@idor-test.com',
      phoneNumber: '0904444444',
      password: 'Password123!',
      userType: 'Doctor',
      specialtyId: 1,
      consultationFee: 250000,
      isVip: false,
      emailVerified: true,
    });

    receptionist = await User.create({
      fullName: 'Lễ Tân IDOR',
      email: 'receptionist@idor-test.com',
      phoneNumber: '0905555555',
      password: 'Password123!',
      userType: 'Receptionist',
      emailVerified: true,
    });

    tokenPatientA = signAccessToken({ id: patientA.id, role: ROLES.PATIENT, tokenVersion: 0 });
    tokenPatientB = signAccessToken({ id: patientB.id, role: ROLES.PATIENT, tokenVersion: 0 });
    tokenDoctorA = signAccessToken({ id: doctorA.id, role: ROLES.DOCTOR, tokenVersion: 0 });
    tokenDoctorB = signAccessToken({ id: doctorB.id, role: ROLES.DOCTOR, tokenVersion: 0 });
    tokenReceptionist = signAccessToken({ id: receptionist.id, role: ROLES.RECEPTIONIST, tokenVersion: 0 });

    server = app.listen(0);
    const port = server.address().port;
    baseUrl = `http://127.0.0.1:${port}/api`;
  });

  after(async () => {
    if (server) await new Promise((resolve) => server.close(resolve));
    await User.deleteMany({ email: /@idor-test\.com$/ });
    if (mongoose.connection.readyState !== 0) {
      await mongoose.disconnect();
    }
  });

  it('1. Patient Profile IDOR: Patient A cannot read or mutate Patient B dependent profile', async () => {
    const profileB = await PatientProfile.create({
      ownerId: patientB.id,
      fullName: 'Con Của Bệnh Nhân B',
      gender: 'Male',
      dob: '2020-01-01',
      relationship: 'Con',
    });

    // Patient A tries to read profile B -> 403 Forbidden
    const getRes = await apiRequest('GET', `/patients-info/${profileB.id}`, { token: tokenPatientA });
    assert.equal(getRes.status, 403, 'Patient A must be forbidden from reading Patient B profile');

    // Patient A tries to update profile B -> 403 Forbidden
    const putRes = await apiRequest('PUT', `/patients-info/update/${profileB.id}`, {
      token: tokenPatientA,
      body: { fullName: 'Hacker Tampered Name' },
    });
    assert.equal(putRes.status, 403, 'Patient A must be forbidden from updating Patient B profile');

    await PatientProfile.deleteOne({ id: profileB.id });
  });

  it('2. Appointment IDOR: Patient A cannot view detail or cancel appointment of Patient B', async () => {
    const apptB = await Appointment.create({
      appointmentNo: `APPT-IDOR-${Date.now()}`,
      patientId: patientB.id,
      doctorId: doctorA.id,
      specialtyId: 1,
      shiftId: 100,
      appointmentDate: '2026-12-01',
      appointmentTime: '09:00 - 09:30',
      status: 'CONFIRMED',
      type: 'OFFLINE',
    });

    // Patient A tries to view appointment B detail -> 404 Not Found (avoids user enumeration)
    const getRes = await apiRequest('GET', `/appointments/${apptB.id}`, { token: tokenPatientA });
    assert.equal(getRes.status, 404, 'Patient A viewing Patient B appointment must return 404');

    // Patient A tries to cancel appointment B -> 403 Forbidden
    const cancelRes = await apiRequest('PUT', `/appointments/cancel/${apptB.id}`, {
      token: tokenPatientA,
      body: { cancellationReason: 'Tamper cancel' },
    });
    assert.equal(cancelRes.status, 403, 'Patient A canceling Patient B appointment must return 403');

    await Appointment.deleteOne({ id: apptB.id });
  });

  it('3. Prescription IDOR: Patient A cannot view prescriptions for Patient B appointment', async () => {
    const apptB = await Appointment.create({
      appointmentNo: `APPT-RX-${Date.now()}`,
      patientId: patientB.id,
      doctorId: doctorA.id,
      specialtyId: 1,
      shiftId: 101,
      appointmentDate: '2026-12-01',
      appointmentTime: '10:00 - 10:30',
      status: 'COMPLETED',
      type: 'OFFLINE',
    });

    const rx = await Prescription.create({
      appointmentId: apptB.id,
      medicineName: 'Amoxicillin 500mg',
      dosage: '1 viên/lần',
      duration: '7 ngày',
    });

    const rxRes = await apiRequest('GET', `/prescriptions/by-appointment/${apptB.id}`, { token: tokenPatientA });
    assert.equal(rxRes.status, 404, 'Patient A must receive 404 when querying prescription of Patient B');

    await Prescription.deleteOne({ id: rx.id });
    await Appointment.deleteOne({ id: apptB.id });
  });

  it('4. Doctor Prescription & Shift IDOR: Doctor B cannot alter prescription of Doctor A appointment', async () => {
    const apptA = await Appointment.create({
      appointmentNo: `APPT-DOC-${Date.now()}`,
      patientId: patientA.id,
      doctorId: doctorA.id,
      specialtyId: 1,
      shiftId: 102,
      appointmentDate: '2026-12-01',
      appointmentTime: '14:00 - 14:30',
      status: 'IN_PROGRESS',
      type: 'OFFLINE',
    });

    const createRx = await apiRequest('POST', `/prescriptions/create/${apptA.id}`, {
      token: tokenDoctorB,
      body: { medicineName: 'Paracetamol 500mg', dosage: '1 viên', duration: '3 ngày' },
    });
    assert.equal(createRx.status, 404, 'Doctor B must receive 404 when modifying Doctor A appointment prescription');

    await Appointment.deleteOne({ id: apptA.id });
  });

  it('5. Removed consultation route denies patient access for other appointments', async () => {
    const apptB = await Appointment.create({
      appointmentNo: `APPT-TELE-${Date.now()}`,
      patientId: patientB.id,
      doctorId: doctorA.id,
      specialtyId: 1,
      shiftId: 103,
      appointmentDate: '2026-12-01',
      appointmentTime: '15:00 - 15:30',
      status: 'CONFIRMED',
      type: 'ONLINE',
    });

    const joinRes = await apiRequest('POST', `/appointments/${apptB.id}/join-online`, { token: tokenPatientA });
    assert.equal(joinRes.status, 403);

    await Appointment.deleteOne({ id: apptB.id });
  });

  it('6. User Voucher IDOR: Patient A cannot redeem voucher owned by Patient B', async () => {
    const voucher = await Voucher.create({
      code: `VOUCHER-IDOR-${Date.now()}`,
      name: 'Voucher IDOR Test',
      discountValue: 50000,
      discountType: 'AMOUNT',
      type: 'DISCOUNT',
      enable: true,
    });

    const userVoucherB = await UserVoucher.create({
      userId: patientB.id,
      voucherId: voucher.id,
      used: false,
    });

    const redeemRes = await apiRequest('POST', `/vouchers/my/${userVoucherB.id}/redeem`, {
      token: tokenPatientA,
      body: { totalAmount: 100000 },
    });
    assert.equal(redeemRes.status, 404, 'Patient A redeeming Patient B voucher must return 404');

    await UserVoucher.deleteOne({ id: userVoucherB.id });
    await Voucher.deleteOne({ id: voucher.id });
  });

  it('7. Feedback IDOR: Patient A cannot update or delete feedback posted by Patient B', async () => {
    const fbB = await Feedback.create({
      userId: patientB.id,
      doctorId: doctorA.id,
      rating: 5,
      comment: 'Bác sĩ rất nhiệt tình và chu đáo',
      category: 'Dịch vụ',
      status: 'APPROVED',
    });

    const updateRes = await apiRequest('PUT', `/feedbacks/${fbB.id}`, {
      token: tokenPatientA,
      body: { comment: 'Hacker modified review' },
    });
    assert.equal(updateRes.status, 403, 'Patient A updating Patient B feedback must return 403');

    const delRes = await apiRequest('DELETE', `/feedbacks/${fbB.id}`, {
      token: tokenPatientA,
    });
    assert.equal(delRes.status, 404, 'Patient A deleting Patient B feedback must return 404 (or 403) to prevent enumeration');

    await Feedback.deleteOne({ id: fbB.id });
  });

  it('8. Doctor Public DTO: Does NOT leak email, phoneNumber or internal fields', async () => {
    // 8a. GET /api/doctors/:id
    const resDetail = await apiRequest('GET', `/doctors/${doctorA.id}`);
    assert.equal(resDetail.status, 200);
    const docData = resDetail.body.data;
    assert.equal(docData.id, doctorA.id);
    assert.equal(docData.fullName, 'Bác Sĩ A IDOR');
    assert.equal(docData.email, undefined, 'Public doctor DTO must not expose email');
    assert.equal(docData.phoneNumber, undefined, 'Public doctor DTO must not expose phoneNumber');
    assert.equal(docData.password, undefined, 'Public doctor DTO must not expose password');

    // 8b. GET /api/doctors/search
    const resSearch = await apiRequest('GET', `/doctors/search?keyword=IDOR`);
    assert.equal(resSearch.status, 200);
    const searchItems = resSearch.body.data;
    assert.ok(Array.isArray(searchItems) && searchItems.length > 0);
    for (const item of searchItems) {
      assert.equal(item.email, undefined, 'Search doctors must not expose email');
      assert.equal(item.phoneNumber, undefined, 'Search doctors must not expose phoneNumber');
    }

    // 8c. Query by phone number does NOT return results on public doctor search
    const resPhoneSearch = await apiRequest('GET', `/doctors/search?keyword=0903333333`);
    assert.equal(resPhoneSearch.status, 200);
    assert.equal(resPhoneSearch.body.data.length, 0, 'Public search must not filter by phone number');
  });

  it('9. Zod Input Validation & Payload Size Limit', async () => {
    // 9a. Oversized JSON payload (> 100kb) must be rejected with 413 Payload Too Large
    const oversizedBody = JSON.stringify({ largeText: 'x'.repeat(150 * 1024) });
    const sizeRes = await apiRequest('POST', '/auth/login', { rawBody: oversizedBody });
    assert.equal(sizeRes.status, 413, 'Payload exceeding 100kb must be rejected with HTTP 413');

    // 9b. Unexpected NoSQL object in string field is rejected with 400
    const nosqlRes = await apiRequest('POST', '/auth/login', {
      body: { email: { $ne: null }, password: 'Password123!' },
    });
    assert.equal(nosqlRes.status, 400, 'Object injected into email field must be rejected with 400');
  });

  it('10. H1 Cross-Doctor Shift Bookings IDOR: Doctor B cannot inspect Doctor A shift bookings', async () => {
    const shiftA = await DoctorShift.create({
      doctorId: doctorA.id,
      date: '2026-12-15',
      shift: 'MORNING',
      startTime: '08:00',
      endTime: '12:00',
      status: 'ACTIVE',
      slots: [{ id: 1, slotNumber: 1, startTime: '08:00', endTime: '08:30', status: 'BOOKED' }],
    });

    const ownRes = await apiRequest('GET', `/shifts/${shiftA.id}`, { token: tokenDoctorA });
    assert.equal(ownRes.status, 200);

    const crossRes = await apiRequest('GET', `/shifts/${shiftA.id}`, { token: tokenDoctorB });
    assert.equal(crossRes.status, 403, 'Doctor B must be blocked from inspecting Doctor A shift bookings');
    assert.equal(crossRes.body.error?.code, 'FORBIDDEN_SHIFT_ACCESS');

    await DoctorShift.deleteOne({ id: shiftA.id });
  });

  it('11. H2 Patient Profile PHI IDOR: unrelated Doctor blocked (403); Receptionist gets non-clinical masked DTO', async () => {
    const profileB = await PatientProfile.create({
      ownerId: patientB.id,
      fullName: 'Hồ Sơ Y Tế Bệnh Nhân B',
      gender: 'Female',
      phoneNumber: '0908887777',
      dob: '1992-04-15',
      allergies: ['Penicillin'],
      medicalHistory: ['Hen suyễn'],
      weightKg: 55,
      heightCm: 162,
      relationship: 'Bản thân',
    });

    // Unrelated Doctor B has no appointment with Patient B -> 403
    const unrelatedDocRes = await apiRequest('GET', `/patients-info/${profileB.id}`, {
      token: tokenDoctorB,
    });
    assert.equal(unrelatedDocRes.status, 403);

    // Treating Doctor A with linked appointment -> 200 with clinical fields
    const linkedAppt = await Appointment.create({
      appointmentNo: `APPT-PROF-${Date.now()}`,
      patientId: patientB.id,
      doctorId: doctorA.id,
      specialtyId: 1,
      shiftId: 109,
      appointmentDate: '2026-12-20',
      appointmentTime: '09:00',
      status: 'CONFIRMED',
      type: 'OFFLINE',
      patients: [{ id: profileB.id, fullName: profileB.fullName }],
    });

    const treatingDocRes = await apiRequest('GET', `/patients-info/${profileB.id}`, {
      token: tokenDoctorA,
    });
    assert.equal(treatingDocRes.status, 200);
    assert.deepEqual(treatingDocRes.body.data.allergies, ['Penicillin']);

    const sibling = await PatientProfile.create({
      ownerId: patientB.id, fullName: 'Người thân', gender: 'Male',
      dob: '1994-01-01', phoneNumber: '0908765432', relationship: 'Khác',
    });
    const readAsDoctor = (id) => apiRequest('GET', `/patients-info/${id}`, { token: tokenDoctorA });
    assert.equal((await readAsDoctor(sibling.id)).status, 403);
    await PatientProfile.deleteOne({ id: sibling.id });
    await Appointment.updateOne({ id: linkedAppt.id }, { $set: { status: 'CANCELLED' } });
    assert.equal((await readAsDoctor(profileB.id)).status, 403);

    // Receptionist gets masked non-clinical operational DTO only
    const recepRes = await apiRequest('GET', `/patients-info/${profileB.id}`, {
      token: tokenReceptionist,
    });
    assert.equal(recepRes.status, 200);
    assert.equal(recepRes.body.data.allergies, undefined);
    assert.equal(recepRes.body.data.medicalHistory, undefined);
    assert.equal(recepRes.body.data.dob, undefined);
    assert.equal(recepRes.body.data.phoneNumber, '09****777');

    await Appointment.deleteOne({ id: linkedAppt.id });
    await PatientProfile.deleteOne({ id: profileB.id });
  });

  it('12. H9 & H10: Receptionist blocked from clinical prescriptions, gets masked PII, and Patient cannot search doctors by phone/email', async () => {
    const apptB = await Appointment.create({
      appointmentNo: `APPT-RX-REC-${Date.now()}`,
      patientId: patientB.id,
      doctorId: doctorA.id,
      specialtyId: 1,
      shiftId: 110,
      appointmentDate: '2026-12-21',
      appointmentTime: '10:00',
      status: 'COMPLETED',
      type: 'OFFLINE',
      patients: [{ id: 1, fullName: 'Bệnh Nhân B', phoneNumber: '0902222222', dob: '1990-01-01', allergies: ['Sulfa'] }],
    });
    const rx = await Prescription.create({
      appointmentId: apptB.id,
      medicineName: 'SecretMed 10mg',
      dosage: '1 viên',
      duration: '5 ngày',
    });

    // H9: Receptionist must NOT read clinical prescriptions
    const recepRx = await apiRequest('GET', `/prescriptions/by-appointment/${apptB.id}`, {
      token: tokenReceptionist,
    });
    assert.equal(recepRx.status, 403);

    // H9: Receptionist operational schedule masks patient phone & strips allergies/dob
    const schedRes = await apiRequest('GET', '/appointments/schedule?date=2026-12-21', {
      token: tokenReceptionist,
    });
    assert.equal(schedRes.status, 200);
    const schedAppt = schedRes.body.data.appointments.find((a) => a.id === apptB.id);
    assert.ok(schedAppt);
    assert.equal(schedAppt.patients[0].phoneNumber, '09****222');
    assert.equal(schedAppt.patients[0].allergies, undefined);
    assert.equal(schedAppt.patients[0].dob, undefined);

    // H9: Receptionist bulk /admin/patients returns masked Patient PII
    const recepPatients = await apiRequest('GET', '/admin/patients', { token: tokenReceptionist });
    assert.equal(recepPatients.status, 200);
    const patEntry = recepPatients.body.data.find((u) => u.id === patientB.id);
    assert.ok(patEntry);
    assert.equal(patEntry.email, 'p***@idor-test.com');
    assert.equal(patEntry.phoneNumber, '09****222');

    // H9: Receptionist /users/search cannot enumerate Doctors or Admins
    const recepDocSearch = await apiRequest('GET', '/users/search?keyword=doctorA@idor-test.com', {
      token: tokenReceptionist,
    });
    assert.equal(recepDocSearch.status, 200);
    assert.equal(recepDocSearch.body.data.length, 0);

    // H10: Authenticated Patient cannot search /admin/doctors by doctor's phone or email (PII oracle)
    const oraclePhone = await apiRequest('GET', `/admin/doctors?search=${encodeURIComponent(doctorA.phoneNumber)}`, {
      token: tokenPatientA,
    });
    assert.equal(oraclePhone.status, 200);
    assert.equal(oraclePhone.body.data.length, 0, 'Authenticated patient must not match doctors via phone number');

    const oracleEmail = await apiRequest('GET', `/admin/doctors?search=${encodeURIComponent(doctorA.email)}`, {
      token: tokenPatientA,
    });
    assert.equal(oracleEmail.status, 200);
    assert.equal(oracleEmail.body.data.length, 0, 'Authenticated patient must not match doctors via email');

    // H10: Receptionist calling /admin/doctors receives public doctors (NOT Patients!)
    const recepDocs = await apiRequest('GET', '/admin/doctors', { token: tokenReceptionist });
    assert.equal(recepDocs.status, 200);
    assert.ok(recepDocs.body.data.some((d) => d.id === doctorA.id));
    assert.ok(!recepDocs.body.data.some((d) => d.id === patientA.id));
    assert.equal(recepDocs.body.data[0].email, undefined);

    await Prescription.deleteOne({ id: rx.id });
    await Appointment.deleteOne({ id: apptB.id });
  });

  it('13. H11 Event-Exclusive Vouchers: hidden from /vouchers/public, blocked from free claim, GET /:id, and unowned booking', async () => {
    const eventVoucher = await Voucher.create({
      code: `VIP_EVENT_${Date.now()}`,
      name: 'Voucher Tri Ân Sự Kiện Riêng',
      discountValue: 50,
      type: 'DISCOUNT',
      enable: true,
      expiryDate: new Date('2099-12-31T23:59:59Z'),
    });
    const linkedEvent = await Event.create({
      title: 'Hội thảo Tim Mạch VIP',
      description: 'Sự kiện nội bộ',
      location: 'Hội trường A',
      startDate: new Date('2099-06-01T08:00:00Z'),
      endDate: new Date('2099-06-01T12:00:00Z'),
      voucherId: eventVoucher.id,
      enable: true,
    });

    // Hidden from /vouchers/public
    const pubRes = await apiRequest('GET', '/vouchers/public');
    assert.equal(pubRes.status, 200);
    assert.equal(pubRes.body.data.some((v) => v.id === eventVoucher.id), false);

    // Patient cannot inspect unowned event-exclusive voucher via GET /vouchers/:id
    const inspectRes = await apiRequest('GET', `/vouchers/${eventVoucher.id}`, { token: tokenPatientA });
    assert.equal(inspectRes.status, 404);

    // Patient cannot self-claim event-exclusive voucher via POST /vouchers/:id/claim
    const claimRes = await apiRequest('POST', `/vouchers/${eventVoucher.id}/claim`, { token: tokenPatientA });
    assert.equal(claimRes.status, 403);
    assert.equal(claimRes.body.error?.code, 'EVENT_EXCLUSIVE_VOUCHER');

    // Patient cannot bypass ownership by passing event voucher code directly during booking
    const voucherService = require('../src/services/voucher.service');
    await assert.rejects(
      () => voucherService.prepareBookingVouchers({ voucherCode: eventVoucher.code }, 200000, null, patientA.id),
      (err) => err?.statusCode === 403 && err?.code === 'VOUCHER_NOT_OWNED',
    );

    // Once legitimately granted via Event attendance (UserVoucher exists), patient CAN inspect & preview it
    const grantedUv = await UserVoucher.create({
      userId: patientA.id,
      voucherId: eventVoucher.id,
      voucherCode: eventVoucher.code,
      used: false,
    });
    const ownedInspect = await apiRequest('GET', `/vouchers/${eventVoucher.id}`, { token: tokenPatientA });
    assert.equal(ownedInspect.status, 200);
    const ownedPreview = await voucherService.prepareBookingVouchers(
      { voucherCode: eventVoucher.code },
      200000,
      null,
      patientA.id,
    );
    assert.equal(ownedPreview.fields.discountAmount, 100000);

    await UserVoucher.deleteOne({ id: grantedUv.id });
    await Event.deleteOne({ id: linkedEvent.id });
    await Voucher.deleteOne({ id: eventVoucher.id });
  });
});
