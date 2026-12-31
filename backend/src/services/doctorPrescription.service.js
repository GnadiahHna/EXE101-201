const mongoose = require('mongoose');
const { Appointment, Prescription, PatientProfile } = require('../models');
const { configService } = require('../config/config.service');
const { AUDIT_ACTIONS, ROLES } = require('../constants/enums');
const ApiError = require('../utils/ApiError');
const {
  checkAllergiesForMedicines,
  evaluatePrescriptionSafety,
} = require('../utils/drugSafetyChecker');
const auditService = require('./audit.service');

const MIN_OVERRIDE_REASON_LENGTH = 5;
const MAX_OVERRIDE_REASON_LENGTH = 500;

const numericId = (value) => { const id = Number(value); if (!Number.isSafeInteger(id) || id < 1) throw new ApiError(400, 'Invalid numeric ID'); return id; };
const getAppointment = async (user, appointmentId, requiredStatus) => {
  const id = numericId(appointmentId);
  const query = { id };
  if (user.userType === ROLES.DOCTOR || user.role === ROLES.DOCTOR) query.doctorId = user.id;
  else if (user.userType === ROLES.PATIENT || user.role === ROLES.PATIENT) query.patientId = user.id;
  else if (![ROLES.ADMIN, ROLES.RECEPTIONIST].includes(user.userType || user.role)) throw new ApiError(403, 'You cannot view this appointment');
  const appointment = await Appointment.findOne(query).lean();
  if (!appointment) throw new ApiError(404, 'Appointment not found');
  if (requiredStatus && appointment.status !== requiredStatus) throw new ApiError(409, 'Prescriptions can only be managed while the appointment is IN_PROGRESS');
  return appointment;
};
const validateItems = (input) => {
  if (!Array.isArray(input) || input.length < 1 || input.length > 50) throw new ApiError(400, 'Provide between 1 and 50 prescription items');
  return input.map((item, index) => {
    if (!item || typeof item !== 'object' || Array.isArray(item)) throw new ApiError(400, `Prescription item ${index + 1} must be an object`);
    const medicineName = typeof item.medicineName === 'string' ? item.medicineName.trim() : '';
    if (!medicineName || medicineName.length > 255) throw new ApiError(400, `Prescription item ${index + 1} requires a medicineName of at most 255 characters`);
    const text = (key, required = false) => {
      const value = item[key];
      if (value == null || value === '') { if (required) throw new ApiError(400, `Prescription item ${index + 1} requires ${key}`); return null; }
      if (typeof value !== 'string' || value.trim().length > 255) throw new ApiError(400, `${key} must be a string of at most 255 characters`);
      return value.trim() || null;
    };
    return {
      medicineName,
      dosage: text('dosage', true),
      duration: text('duration', true),
      instructions: text('instructions'),
      strength: text('strength'),
      dosageForm: text('dosageForm'),
      dose: text('dose'),
      frequency: text('frequency'),
      durationDays: typeof item.durationDays === 'number' ? item.durationDays : null,
      route: text('route') || 'Uống',
      activeIngredient: text('activeIngredient'),
      // Always reset server-controlled allergy override flags; only annotateOverriddenItems sets them.
      allergyWarningAcknowledged: false,
      allergyOverrideReason: null,
    };
  });
};

const sanitizeSafetyItems = (input) => {
  if (!Array.isArray(input)) throw new ApiError(400, 'Provide an array of prescription items to check');
  if (input.length > 50) throw new ApiError(400, 'Provide at most 50 prescription items');
  const optionalText = (value) => (typeof value === 'string' ? value.trim().slice(0, 255) : '');
  return input
    .filter((item) => item && typeof item === 'object' && !Array.isArray(item))
    .map((item) => ({
      medicineName: optionalText(item.medicineName),
      dosage: optionalText(item.dosage),
      dose: optionalText(item.dose),
      strength: optionalText(item.strength),
      frequency: optionalText(item.frequency),
      instructions: optionalText(item.instructions),
      activeIngredient: optionalText(item.activeIngredient),
    }))
    .filter((item) => Boolean(item.medicineName));
};

const dedupeStrings = (...lists) => {
  const seen = new Set();
  const result = [];
  for (const list of lists) {
    if (!Array.isArray(list)) continue;
    for (const entry of list) {
      const cleaned = String(entry ?? '').trim();
      if (!cleaned) continue;
      const key = cleaned.toLowerCase();
      if (!seen.has(key)) {
        seen.add(key);
        result.push(cleaned);
      }
    }
  }
  return result;
};

/**
 * Evaluate full deterministic prescription safety combining:
 * - Issue #56 per-patient allergy attribution (exact linked PatientProfile.id, never leaking
 *   other relatives when patients[] holds inline id: null entries; legacy fallback only when patients[] is empty)
 * - Issue #57 ATC formulary, cross-reactivity, DDI, duplicate ingredients, medicalHistory contraindications,
 *   dosage limits, and unlisted drug detection.
 */
const evaluateAppointmentSafety = async (appointment, items) => {
  const patients = Array.isArray(appointment.patients) ? appointment.patients : [];
  const allergyWarnings = [];
  let linkedProfiles = [];

  if (patients.length > 0) {
    const profileIds = Array.from(
      new Set(
        patients
          .map((p) => Number(p?.id))
          .filter((id) => Number.isSafeInteger(id) && id >= 1),
      ),
    );

    const profileById = new Map();
    if (profileIds.length > 0) {
      linkedProfiles = await PatientProfile.find({
        id: { $in: profileIds },
        ownerId: appointment.patientId,
        isArchived: false,
      }).lean();
      for (const profile of linkedProfiles) {
        profileById.set(Number(profile.id), profile);
      }
    }

    const attributedAllergyKeys = new Set();
    for (let idx = 0; idx < patients.length; idx += 1) {
      const patient = patients[idx];
      const pid = Number(patient?.id);
      const linkedProfile = Number.isSafeInteger(pid) ? profileById.get(pid) : null;
      const perPatientAllergies = dedupeStrings(
        patient?.intake?.allergies,
        patient?.allergies,
        linkedProfile?.allergies,
        patients.length === 1 ? appointment.intake?.allergies : null,
      );

      for (const allergy of perPatientAllergies) {
        attributedAllergyKeys.add(allergy.toLowerCase());
      }

      if (perPatientAllergies.length === 0) continue;
      const patientName = String(patient?.fullName || '').trim() || `Bệnh nhân #${idx + 1}`;
      const patientWarnings = checkAllergiesForMedicines(items, perPatientAllergies);
      for (const w of patientWarnings) {
        allergyWarnings.push({
          ...w,
          patientIndex: idx,
          patientId: Number.isSafeInteger(pid) && pid >= 1 ? pid : null,
          patientName,
          message: `[${patientName}] ${w.message}`,
        });
      }
    }

    if (patients.length > 1) {
      const extraTopAllergies = dedupeStrings(appointment.intake?.allergies).filter(
        (allergy) => !attributedAllergyKeys.has(allergy.toLowerCase()),
      );
      if (extraTopAllergies.length > 0) {
        const extraWarnings = checkAllergiesForMedicines(items, extraTopAllergies);
        for (const w of extraWarnings) {
          allergyWarnings.push({
            ...w,
            patientIndex: null,
            patientId: null,
            patientName: null,
          });
        }
      }
    }
  } else {
    // Legacy appointment without embedded patients[]: merge all active profiles of owner
    linkedProfiles = await PatientProfile.find({
      ownerId: appointment.patientId,
      isArchived: false,
    }).lean();
    const combinedAllergies = dedupeStrings(
      appointment.intake?.allergies,
      ...linkedProfiles.map((p) => p.allergies),
    );
    const legacyWarnings = checkAllergiesForMedicines(items, combinedAllergies);
    for (const w of legacyWarnings) {
      allergyWarnings.push({
        ...w,
        patientIndex: null,
        patientId: null,
        patientName: null,
      });
    }
  }

  const medicalHistory = dedupeStrings(
    appointment.intake?.medicalHistory,
    ...patients.map((p) => p?.intake?.medicalHistory),
    ...patients.map((p) => p?.medicalHistory),
    ...linkedProfiles.map((profile) => profile?.medicalHistory),
  );

  const currentMedications = dedupeStrings(
    appointment.intake?.currentMedications ? [appointment.intake.currentMedications] : [],
    ...patients.map((p) => (p?.intake?.currentMedications ? [p.intake.currentMedications] : [])),
  );

  const baseReport = evaluatePrescriptionSafety(items, {
    allergies: [],
    medicalHistory,
    currentMedications,
  });

  const blockingWarnings = [
    ...allergyWarnings,
    ...baseReport.interactionWarnings.filter(
      (w) => w.severity === 'CONTRAINDICATED' || w.severity === 'MAJOR',
    ),
    ...baseReport.contraindicationWarnings.filter((w) => w.severity === 'HIGH'),
    ...baseReport.doseWarnings.filter((w) => w.severity === 'HIGH'),
  ];

  const hasWarnings =
    allergyWarnings.length > 0 ||
    baseReport.interactionWarnings.length > 0 ||
    baseReport.contraindicationWarnings.length > 0 ||
    baseReport.doseWarnings.length > 0;

  return {
    allergyWarnings,
    interactionWarnings: baseReport.interactionWarnings,
    contraindicationWarnings: baseReport.contraindicationWarnings,
    doseWarnings: baseReport.doseWarnings,
    unlistedDrugs: baseReport.unlistedDrugs,
    catalogMatches: baseReport.catalogMatches,
    blockingWarnings,
    summary: {
      totalMedicines: baseReport.summary.totalMedicines,
      catalogMatchedCount: baseReport.summary.catalogMatchedCount,
      unlistedCount: baseReport.summary.unlistedCount,
      allergyWarningCount: allergyWarnings.length,
      interactionWarningCount: baseReport.interactionWarnings.length,
      contraindicationWarningCount: baseReport.contraindicationWarnings.length,
      doseWarningCount: baseReport.doseWarnings.length,
      blockingCount: blockingWarnings.length,
      hasWarnings,
      hasBlockingWarnings: blockingWarnings.length > 0,
    },
  };
};

/**
 * Verify drug allergies (per patient), cross-reactivity, DDI, contraindications, and max dose limits.
 * Requires a clinical overrideReason (5..500 chars) when overriding any blocking warning.
 */
const verifyAllergies = async (appointment, items, options = {}) => {
  const safetyReport = await evaluateAppointmentSafety(appointment, items);
  const warnings = safetyReport.blockingWarnings;

  if (warnings.length === 0) {
    return { warnings: [], overrideReason: null, safetyReport };
  }

  if (!options.overrideAllergyConfirmation) {
    const message = warnings.map((w) => w.message).join(' | ');
    throw new ApiError(
      409,
      `CẢNH BÁO AN TOÀN ĐƠN THUỐC: ${message}. Vui lòng xác nhận ghi đè kèm lý do lâm sàng (overrideAllergyConfirmation: true, overrideReason) nếu đây là chủ đích điều trị.`,
      'ALLERGY_WARNING',
      warnings,
    );
  }

  const rawReason = options.overrideReason ?? options.overrideAllergyReason ?? '';
  const overrideReason = typeof rawReason === 'string' ? rawReason.trim() : '';
  if (
    overrideReason.length < MIN_OVERRIDE_REASON_LENGTH ||
    overrideReason.length > MAX_OVERRIDE_REASON_LENGTH
  ) {
    throw new ApiError(
      400,
      `Bắt buộc nhập lý do lâm sàng (từ ${MIN_OVERRIDE_REASON_LENGTH} đến ${MAX_OVERRIDE_REASON_LENGTH} ký tự) khi ghi đè cảnh báo an toàn đơn thuốc.`,
      'ALLERGY_OVERRIDE_REASON_REQUIRED',
      warnings,
    );
  }

  return { warnings, overrideReason, safetyReport };
};

const isTransactionUnsupportedError = (err) => {
  if (!err) return false;
  if (err.code === 20 || err.codeName === 'IllegalOperation') return true;
  return /Transaction numbers are only allowed on a replica set|transactions are not supported/i.test(
    String(err.message || ''),
  );
};

const runWithOptionalTransaction = async (work) => {
  if (!configService.enableMongoTransactions) {
    return work(null);
  }

  let session = null;
  try {
    session = await mongoose.startSession();
  } catch (err) {
    if (isTransactionUnsupportedError(err)) {
      return work(null);
    }
    throw err;
  }

  try {
    let result;
    await session.withTransaction(async () => {
      result = await work(session);
    });
    return result;
  } catch (err) {
    if (isTransactionUnsupportedError(err)) {
      return work(null);
    }
    throw err;
  } finally {
    await session.endSession();
  }
};

const annotateOverriddenItems = (items, warnings, overrideReason) => {
  const warnedMeds = new Set();
  for (const w of warnings) {
    for (const candidate of [w.medicineName, w.medicineA, w.medicineB]) {
      const normalized = String(candidate || '').toLowerCase().trim();
      if (normalized) warnedMeds.add(normalized);
    }
  }
  return items.map((item) => {
    const key = String(item.medicineName || '').toLowerCase().trim();
    const isWarned = warnedMeds.has(key);
    return {
      ...item,
      allergyWarningAcknowledged: isWarned,
      allergyOverrideReason: isWarned ? overrideReason : null,
    };
  });
};

const auditAllergyOverride = async ({
  doctor,
  appointment,
  warnings,
  overrideReason,
  operation,
  req,
  session = null,
}) => {
  if (!warnings.length) return;
  await auditService.recordAudit({
    actor: {
      id: doctor.id,
      userId: doctor.id,
      role: doctor.userType || doctor.role || ROLES.DOCTOR,
      email: doctor.email,
    },
    action: AUDIT_ACTIONS.PRESCRIPTION_ALLERGY_OVERRIDE,
    targetType: 'Appointment',
    targetId: appointment.id,
    reason: overrideReason,
    summary: `Bác sĩ ghi đè ${warnings.length} cảnh báo an toàn/dị ứng thuốc khi ${operation === 'create' ? 'kê' : 'cập nhật'} đơn thuốc cho lịch hẹn #${appointment.appointmentNo || appointment.id}`,
    changes: {
      after: {
        operation,
        appointmentId: appointment.id,
        appointmentNo: appointment.appointmentNo || null,
        overrideReason,
        overriddenWarnings: warnings.map((w) => ({
          code: w.code || null,
          severity: w.severity || null,
          patientIndex: w.patientIndex ?? null,
          patientId: w.patientId ?? null,
          patientName: w.patientName ?? null,
          medicineName:
            w.medicineName ||
            [w.medicineA, w.medicineB].filter(Boolean).join(' + ') ||
            null,
          matchedAllergy: w.matchedAllergy || null,
          allergyGroup: w.allergyGroup || null,
        })),
      },
    },
    req: req || null,
    session,
  });
};

const serialize = (rows) => rows.map((item) => ({
  id: item.id,
  medicineName: item.medicineName,
  dosage: item.dosage,
  duration: item.duration,
  instructions: item.instructions,
  strength: item.strength,
  dosageForm: item.dosageForm,
  dose: item.dose,
  frequency: item.frequency,
  durationDays: item.durationDays,
  route: item.route,
  activeIngredient: item.activeIngredient,
  allergyWarningAcknowledged: item.allergyWarningAcknowledged,
  allergyOverrideReason: item.allergyOverrideReason ?? null,
  createdAt: item.createdAt?.toISOString(),
  appointmentId: item.appointmentId,
}));

const same = (left, right) => left.length === right.length && left.every((item, i) => ['medicineName', 'dosage', 'duration', 'instructions'].every((key) => (item[key] || null) === (right[i][key] || null)));
const getByAppointment = async (user, appointmentId) => { const a = await getAppointment(user, appointmentId); return serialize(await Prescription.find({ appointmentId: a.id }).sort({ id: 1 }).lean()); };

const checkSafety = async (doctor, appointmentId, input) => {
  const appointment = await getAppointment(doctor, appointmentId);
  const items = sanitizeSafetyItems(input);
  return evaluateAppointmentSafety(appointment, items);
};

const stripMongoMeta = (doc) => {
  const copy = { ...doc };
  delete copy._id;
  delete copy.__v;
  return copy;
};

const createWithSafety = async (doctor, appointmentId, input, options = {}) => {
  const items = validateItems(input);
  const appointment = await getAppointment(doctor, appointmentId, 'IN_PROGRESS');

  const existingCheck = await Prescription.find({ appointmentId: appointment.id }).sort({ id: 1 }).lean();
  if (existingCheck.length) {
    if (same(existingCheck, items)) {
      const safetyReport = await evaluateAppointmentSafety(appointment, items);
      return { prescriptions: serialize(existingCheck), safetyReport };
    }
    throw new ApiError(409, 'A prescription already exists; use the update endpoint');
  }

  const { warnings, overrideReason, safetyReport } = await verifyAllergies(appointment, items, options);
  const itemsToPersist = annotateOverriddenItems(items, warnings, overrideReason);

  try {
    const prescriptions = await runWithOptionalTransaction(async (session) => {
      const findExisting = Prescription.find({ appointmentId: appointment.id }).sort({ id: 1 });
      if (session) findExisting.session(session);
      const existing = await findExisting.lean();
      if (existing.length) {
        if (same(existing, items)) return serialize(existing);
        throw new ApiError(409, 'A prescription already exists; use the update endpoint');
      }

      const docs = itemsToPersist.map((item) => ({ ...item, appointmentId: appointment.id }));
      const insertOpts = session ? { ordered: true, session } : { ordered: true };
      const created = await Prescription.insertMany(docs, insertOpts);
      const createdIds = created.map((row) => row.id);

      try {
        await auditAllergyOverride({
          doctor,
          appointment,
          warnings,
          overrideReason,
          operation: 'create',
          req: options.req,
          session,
        });
      } catch (auditErr) {
        if (!session && createdIds.length > 0) {
          await Prescription.deleteMany({
            appointmentId: appointment.id,
            id: { $in: createdIds },
          }).catch(() => {});
        }
        throw auditErr;
      }

      return serialize(created);
    });
    return { prescriptions, safetyReport };
  } catch (error) {
    if (error.code === 11000) throw new ApiError(409, 'Could not create prescriptions; refresh and retry');
    throw error;
  }
};

const create = async (doctor, appointmentId, input, options = {}) => {
  const { prescriptions } = await createWithSafety(doctor, appointmentId, input, options);
  return prescriptions;
};

const updateWithSafety = async (doctor, appointmentId, input, options = {}) => {
  const items = validateItems(input);
  const appointment = await getAppointment(doctor, appointmentId, 'IN_PROGRESS');

  const existingCheck = await Prescription.find({ appointmentId: appointment.id }).sort({ id: 1 }).lean();
  if (!existingCheck.length) throw new ApiError(404, 'Prescription not found for this appointment');

  const { warnings, overrideReason, safetyReport } = await verifyAllergies(appointment, items, options);
  const itemsToPersist = annotateOverriddenItems(items, warnings, overrideReason);

  const prescriptions = await runWithOptionalTransaction(async (session) => {
    const findExisting = Prescription.find({ appointmentId: appointment.id }).sort({ id: 1 });
    if (session) findExisting.session(session);
    const existing = await findExisting.lean();
    if (!existing.length) throw new ApiError(404, 'Prescription not found for this appointment');

    const snapshot = existing.map((row) => stripMongoMeta(row));
    const existingIds = snapshot.map((row) => row.id);
    const updateOpts = session ? { runValidators: true, session } : { runValidators: true };
    const deleteOpts = session ? { session } : undefined;
    const insertOpts = session ? { ordered: true, session } : { ordered: true };

    try {
      // Preserve IDs and createdAt for existing rows where possible, replacing values in order.
      const common = Math.min(existing.length, itemsToPersist.length);
      for (let i = 0; i < common; i += 1) {
        await Prescription.updateOne(
          { id: existing[i].id, appointmentId: appointment.id },
          { $set: itemsToPersist[i] },
          updateOpts,
        );
      }
      if (itemsToPersist.length < existing.length) {
        await Prescription.deleteMany(
          {
            appointmentId: appointment.id,
            id: { $in: existing.slice(itemsToPersist.length).map((row) => row.id) },
          },
          deleteOpts,
        );
      }
      if (itemsToPersist.length > existing.length) {
        await Prescription.insertMany(
          itemsToPersist.slice(existing.length).map((item) => ({ ...item, appointmentId: appointment.id })),
          insertOpts,
        );
      }

      await auditAllergyOverride({
        doctor,
        appointment,
        warnings,
        overrideReason,
        operation: 'update',
        req: options.req,
        session,
      });
    } catch (err) {
      if (!session) {
        // Compensating rollback when transactions are unavailable/disabled
        await Prescription.deleteMany({
          appointmentId: appointment.id,
          id: { $nin: existingIds },
        }).catch(() => {});
        for (const orig of snapshot) {
          await Prescription.updateOne(
            { id: orig.id, appointmentId: appointment.id },
            { $set: orig },
            { upsert: true, timestamps: false },
          ).catch(() => {});
        }
      }
      throw err;
    }

    const reloadQuery = Prescription.find({ appointmentId: appointment.id }).sort({ id: 1 });
    if (session) reloadQuery.session(session);
    return serialize(await reloadQuery.lean());
  });

  return { prescriptions, safetyReport };
};

const update = async (doctor, appointmentId, input, options = {}) => {
  const { prescriptions } = await updateWithSafety(doctor, appointmentId, input, options);
  return prescriptions;
};

module.exports = { checkSafety, create, createWithSafety, getByAppointment, update, updateWithSafety };
