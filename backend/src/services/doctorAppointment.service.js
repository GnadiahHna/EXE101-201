const { Appointment, DoctorShift, MedicalRecord, Prescription, User } = require('../models');
const ApiError = require('../utils/ApiError');
const { appointmentStateService } = require('./appointmentState.service');
const { clock } = require('./clock.service');
const { parsePagination, buildPaginationMeta } = require('../utils/pagination');
const { enrichWithProfileAllergies } = require('./patientAllergyEnrichment');
const { computeIntakeSummaryHashForAppointment } = require('./intakeSummary.service');
const { reconcilePendingEmrForAppointment, saveInlineConsultationRecord, withClinicalLock } = require('./emr.service');
const { reconcilePendingPrescriptionsForAppointment } = require('./doctorPrescription.service');

const STATUSES = new Set(['CANCELLED', 'CHECKED_IN', 'COMPLETED', 'CONFIRMED', 'EXPIRED', 'IN_PROGRESS', 'NO_SHOW', 'PENDING_CONFIRMATION', 'PENDING_PAYMENT', 'RESCHEDULED']);
const idOf = (value) => { const id = Number(value); if (!Number.isSafeInteger(id) || id < 1) throw new ApiError(400, 'Invalid numeric ID'); return id; };
const validDate = (date) => { if (date === undefined) return; if (typeof date !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(date) || Number.isNaN(Date.parse(`${date}T00:00:00Z`)) || new Date(`${date}T00:00:00Z`).toISOString().slice(0, 10) !== date) throw new ApiError(400, 'date must be a valid YYYY-MM-DD date'); return date; };
const serialize = (appointment, doctorName, fallbackName) => {
  const patientsList = Array.isArray(appointment.patients) ? appointment.patients : [];
  let patientName = fallbackName || appointment.patientName || 'N/A';
  if (patientsList.length > 0 && patientsList[0]?.fullName) {
    if (patientsList.length > 1) {
      patientName = patientsList.map((p) => p.fullName).join(', ');
    } else {
      patientName = patientsList[0].fullName;
    }
  }

  let intakeSummaryDoc = null;
  if (appointment.intakeSummaryDoc && typeof appointment.intakeSummaryDoc === 'object') {
    const rawDoc =
      typeof appointment.intakeSummaryDoc.toObject === 'function'
        ? appointment.intakeSummaryDoc.toObject()
        : { ...appointment.intakeSummaryDoc };
    const { inputHash } = computeIntakeSummaryHashForAppointment(appointment);
    intakeSummaryDoc = {
      ...rawDoc,
      stale: Boolean(rawDoc.inputHash && rawDoc.inputHash !== inputHash),
    };
  }

  return {
    id: appointment.id,
    appointmentNo: appointment.appointmentNo,
    appointmentDate: appointment.appointmentDate,
    appointmentTime: appointment.appointmentTime,
    createdAt: appointment.createdAt?.toISOString ? appointment.createdAt.toISOString() : (appointment.createdAt ? new Date(appointment.createdAt).toISOString() : undefined),
    status: appointment.status,
    patientName,
    patientId: appointment.patientId,
    doctorName,
    doctorId: appointment.doctorId,
    shiftId: appointment.shiftId,
    specialtyId: appointment.specialtyId,
    reason: appointment.reason || undefined,
    type: appointment.type,
    slotIds: Array.isArray(appointment.slotIds) ? appointment.slotIds : [],
    patients: patientsList,
    intake: appointment.intake || null,
    intakeSummary: appointment.intakeSummary || null,
    intakeSummaryDoc,
  };
};
const getOwned = (doctor, appointmentId) => Appointment.findOne({ id: idOf(appointmentId), doctorId: doctor.id });

const getMyByStatus = async (doctor, status, date, paginationQuery = {}) => {
  const normalized = String(status || '').toUpperCase();
  if (normalized !== 'ALL' && !STATUSES.has(normalized)) throw new ApiError(400, 'Unknown appointment status');
  const query = { doctorId: doctor.id };
  if (normalized !== 'ALL') query.status = normalized;
  const appointmentDate = validDate(date); if (appointmentDate) query.appointmentDate = appointmentDate;
  const paging = parsePagination(paginationQuery, { defaultLimit: 100, maxLimit: 100 });
  const [appointments, total] = await Promise.all([
    Appointment.find(query)
      .sort({ appointmentDate: 1, appointmentTime: 1 })
      .skip(paging.skip)
      .limit(paging.limit)
      .lean(),
    Appointment.countDocuments(query),
  ]);
  const pagination = buildPaginationMeta({ page: paging.page, limit: paging.limit, total });
  if (!appointments.length) return paginationQuery?.withPagination ? { items: [], pagination } : [];
  const missingUserIds = appointments.filter((a) => !a.patients?.[0]?.fullName && a.patientId).map((a) => a.patientId);
  const userMap = new Map();
  if (missingUserIds.length > 0) {
    const users = await User.find({ id: { $in: missingUserIds } }).select('id fullName').lean();
    for (const u of users) userMap.set(u.id, u.fullName);
  }
  const enriched = await enrichWithProfileAllergies(appointments);
  const items = enriched.map((a) => serialize(a, doctor.fullName, userMap.get(a.patientId)));
  return paginationQuery?.withPagination ? { items, pagination } : items;
};
const getByMyShift = async (doctor, shiftId, paginationQuery = {}) => {
  const shift = await DoctorShift.findOne({ id: idOf(shiftId), doctorId: doctor.id }).lean();
  if (!shift) throw new ApiError(404, 'Shift not found');
  const filter = { doctorId: doctor.id, shiftId: shift.id };
  const paging = parsePagination(paginationQuery, { defaultLimit: 100, maxLimit: 100 });
  const [appointments, total] = await Promise.all([
    Appointment.find(filter)
      .sort({ appointmentTime: 1 })
      .skip(paging.skip)
      .limit(paging.limit)
      .lean(),
    Appointment.countDocuments(filter),
  ]);
  const pagination = buildPaginationMeta({ page: paging.page, limit: paging.limit, total });
  if (!appointments.length) return paginationQuery?.withPagination ? { items: [], pagination } : [];
  const missingUserIds = appointments.filter((a) => !a.patients?.[0]?.fullName && a.patientId).map((a) => a.patientId);
  const userMap = new Map();
  if (missingUserIds.length > 0) {
    const users = await User.find({ id: { $in: missingUserIds } }).select('id fullName').lean();
    for (const u of users) userMap.set(u.id, u.fullName);
  }
  const enriched = await enrichWithProfileAllergies(appointments);
  const items = enriched.map((a) => serialize(a, doctor.fullName, userMap.get(a.patientId)));
  return paginationQuery?.withPagination ? { items, pagination } : items;
};
const getMyDetail = async (doctor, appointmentId) => {
  const appointment = await getOwned(doctor, appointmentId).lean();
  if (!appointment) throw new ApiError(404, 'Appointment not found');
  return serialize(await enrichWithProfileAllergies(appointment), doctor.fullName);
};
const startAppointment = async (doctor, appointmentId) => {
  const id = idOf(appointmentId);
  const current = await getOwned(doctor, id).lean();
  if (!current) throw new ApiError(404, 'Appointment not found');
  if (current.status === 'IN_PROGRESS') return serialize(await enrichWithProfileAllergies(current), doctor.fullName);
  if (current.status !== 'CHECKED_IN') throw new ApiError(409, 'Only a checked-in appointment can be started');

  const nowIso = clock.toISOString();
  const actor = {
    userId: doctor.id,
    id: doctor.id,
    role: doctor.userType || 'DOCTOR',
    email: doctor.email,
  };

  const { appointment } = await appointmentStateService.transition({
    appointmentId: id,
    fromStatus: 'CHECKED_IN',
    toStatus: 'IN_PROGRESS',
    actor,
    extraFields: {
      actualStartTime: nowIso,
    },
  });

  return serialize(await enrichWithProfileAllergies(appointment), doctor.fullName);
};
const completeAppointment = async (doctor, appointmentId, payload = {}, req = null) => {
  const id = idOf(appointmentId);
  return withClinicalLock(id, async ({ lockToken, isLockHeld, assertLockHeld }) => {
    const current = await getOwned(doctor, id).lean();
    if (!current) throw new ApiError(404, 'Appointment not found');
    if (current.status === 'COMPLETED') {
      await Promise.all([
        reconcilePendingPrescriptionsForAppointment(current),
        reconcilePendingEmrForAppointment(current),
      ]);
      await MedicalRecord.deleteMany({ appointmentId: id, isCommitted: false });
      await MedicalRecord.updateMany(
        { appointmentId: id, isCommitted: { $ne: false } },
        { $set: { completedLocked: true, pendingWrite: null } },
      );
      return serialize(await enrichWithProfileAllergies(current), doctor.fullName);
    }
    if (current.status !== 'IN_PROGRESS') throw new ApiError(409, 'Only an in-progress appointment can be completed');

    // Support inline consultation-without-prescription completion with full validation & EMR_UPSERT audit
    if (payload && payload.noPrescriptionNeeded === true) {
      await saveInlineConsultationRecord(doctor, current, payload, req, { lockToken, isLockHeld, assertLockHeld });
    }

    // Roll forward any Rx/EMR write that already committed on Appointment before checking completion prerequisites.
    await Promise.all([
      reconcilePendingPrescriptionsForAppointment(id),
      reconcilePendingEmrForAppointment(id),
    ]);

    const [hasPrescription, hasClinicalRecord] = await Promise.all([
      Prescription.exists({ appointmentId: id, isLatest: { $ne: false }, isCommitted: { $ne: false } }),
      MedicalRecord.exists({
        appointmentId: id,
        isCommitted: { $ne: false },
        $or: [
          { noPrescriptionNeeded: true },
          { diagnosis: { $nin: [null, ''] } },
        ],
      }),
    ]);

    if (!hasPrescription && !hasClinicalRecord) {
      throw new ApiError(
        409,
        'Add at least one prescription or save a clinical examination record (diagnosis / consultation without medication) before completing this appointment',
      );
    }

    await assertLockHeld();

    const nowIso = clock.toISOString();
    const actor = {
      userId: doctor.id,
      id: doctor.id,
      role: doctor.userType || 'DOCTOR',
      email: doctor.email,
    };

    const { appointment } = await appointmentStateService.transition({
      appointmentId: id,
      fromStatus: 'IN_PROGRESS',
      toStatus: 'COMPLETED',
      actor,
      extraFields: {
        actualEndTime: nowIso,
      },
    });

    // After COMPLETED is linearized on Appointment, roll forward any commits that won before transition,
    // discard uncommitted staging rows, and lock committed EMR documents.
    await Promise.all([
      reconcilePendingPrescriptionsForAppointment(appointment),
      reconcilePendingEmrForAppointment(appointment),
    ]);
    await MedicalRecord.deleteMany({ appointmentId: id, isCommitted: false });
    await MedicalRecord.updateMany(
      { appointmentId: id, isCommitted: { $ne: false } },
      { $set: { completedLocked: true, pendingWrite: null } },
    );

    return serialize(await enrichWithProfileAllergies(appointment), doctor.fullName);
  });
};
module.exports = { getMyByStatus, getByMyShift, getMyDetail, startAppointment, completeAppointment };
