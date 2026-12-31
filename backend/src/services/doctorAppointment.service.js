const { Appointment, DoctorShift, PatientProfile, Prescription, User } = require('../models');
const ApiError = require('../utils/ApiError');
const { appointmentStateService } = require('./appointmentState.service');
const { clock } = require('./clock.service');
const { parsePagination, buildPaginationMeta } = require('../utils/pagination');

const STATUSES = new Set(['CANCELLED', 'CHECKED_IN', 'COMPLETED', 'CONFIRMED', 'EXPIRED', 'IN_PROGRESS', 'NO_SHOW', 'PENDING_CONFIRMATION', 'PENDING_PAYMENT', 'RESCHEDULED']);
const idOf = (value) => { const id = Number(value); if (!Number.isSafeInteger(id) || id < 1) throw new ApiError(400, 'Invalid numeric ID'); return id; };
const validDate = (date) => { if (date === undefined) return; if (typeof date !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(date) || Number.isNaN(Date.parse(`${date}T00:00:00Z`)) || new Date(`${date}T00:00:00Z`).toISOString().slice(0, 10) !== date) throw new ApiError(400, 'date must be a valid YYYY-MM-DD date'); return date; };
const dedupeStrings = (...lists) => {
  const seen = new Set();
  const out = [];
  for (const list of lists) {
    if (!Array.isArray(list)) continue;
    for (const raw of list) {
      const val = String(raw ?? '').trim();
      if (!val) continue;
      const key = val.toLowerCase();
      if (!seen.has(key)) {
        seen.add(key);
        out.push(val);
      }
    }
  }
  return out;
};

const enrichWithProfileAllergies = async (rawAppointments) => {
  const isSingle = !Array.isArray(rawAppointments);
  const list = isSingle ? [rawAppointments] : rawAppointments;
  if (!list.length) return isSingle ? null : [];

  const profileIds = new Set();
  for (const appt of list) {
    const patients = Array.isArray(appt?.patients) ? appt.patients : [];
    for (const p of patients) {
      const pid = Number(p?.id);
      if (Number.isSafeInteger(pid) && pid >= 1) {
        profileIds.add(pid);
      }
    }
  }

  const profileMap = new Map();
  if (profileIds.size > 0) {
    const profiles = await PatientProfile.find({
      id: { $in: Array.from(profileIds) },
      isArchived: false,
    })
      .select('id ownerId allergies medicalHistory')
      .lean();
    for (const prof of profiles) {
      profileMap.set(Number(prof.id), prof);
    }
  }

  const enriched = list.map((rawAppt) => {
    const appt = typeof rawAppt?.toObject === 'function' ? rawAppt.toObject() : { ...rawAppt };
    const rawPatients = Array.isArray(appt.patients) ? appt.patients : [];
    const patients = rawPatients.map((p) => {
      const pid = Number(p?.id);
      const profile = Number.isSafeInteger(pid) ? profileMap.get(pid) : null;
      const validProfile = profile && Number(profile.ownerId) === Number(appt.patientId) ? profile : null;
      const existingIntake = p?.intake && typeof p.intake === 'object' ? { ...p.intake } : null;
      const allergies = dedupeStrings(existingIntake?.allergies, p?.allergies, validProfile?.allergies);
      const medicalHistory = dedupeStrings(existingIntake?.medicalHistory, validProfile?.medicalHistory);

      if (!existingIntake && allergies.length === 0 && medicalHistory.length === 0) {
        return { ...p };
      }
      return {
        ...p,
        intake: {
          symptoms: existingIntake?.symptoms ?? null,
          duration: existingIntake?.duration ?? null,
          currentMedications: existingIntake?.currentMedications ?? null,
          allergies,
          medicalHistory,
          weightKg: existingIntake?.weightKg ?? null,
          heightCm: existingIntake?.heightCm ?? null,
          notes: existingIntake?.notes ?? null,
        },
      };
    });

    const baseIntake = appt.intake && typeof appt.intake === 'object' ? { ...appt.intake } : null;
    const mergedTopAllergies = dedupeStrings(
      baseIntake?.allergies,
      ...patients.map((p) => p.intake?.allergies),
    );
    const mergedTopHistory = dedupeStrings(
      baseIntake?.medicalHistory,
      ...patients.map((p) => p.intake?.medicalHistory),
    );

    const intake =
      baseIntake || mergedTopAllergies.length > 0 || mergedTopHistory.length > 0
        ? {
            symptoms: baseIntake?.symptoms ?? null,
            duration: baseIntake?.duration ?? null,
            currentMedications: baseIntake?.currentMedications ?? null,
            allergies: mergedTopAllergies,
            medicalHistory: mergedTopHistory,
            weightKg: baseIntake?.weightKg ?? null,
            heightCm: baseIntake?.heightCm ?? null,
            notes: baseIntake?.notes ?? null,
            submittedAt: baseIntake?.submittedAt ?? null,
          }
        : null;

    return {
      ...appt,
      patients,
      intake,
    };
  });

  return isSingle ? enriched[0] : enriched;
};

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
    intakeSummaryDoc: appointment.intakeSummaryDoc || null,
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
const completeAppointment = async (doctor, appointmentId) => {
  const id = idOf(appointmentId);
  const current = await getOwned(doctor, id).lean();
  if (!current) throw new ApiError(404, 'Appointment not found');
  if (current.status === 'COMPLETED') return serialize(await enrichWithProfileAllergies(current), doctor.fullName);
  if (current.status !== 'IN_PROGRESS') throw new ApiError(409, 'Only an in-progress appointment can be completed');
  if (!(await Prescription.exists({ appointmentId: id }))) throw new ApiError(409, 'Add at least one prescription before completing this appointment');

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

  return serialize(await enrichWithProfileAllergies(appointment), doctor.fullName);
};
module.exports = { getMyByStatus, getByMyShift, getMyDetail, startAppointment, completeAppointment };
