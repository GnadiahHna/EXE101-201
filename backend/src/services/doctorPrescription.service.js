const crypto = require('crypto');
const mongoose = require('mongoose');
const { Appointment, JobLock, Prescription, PatientProfile } = require('../models');
const { configService } = require('../config/config.service');
const { AUDIT_ACTIONS, ROLES } = require('../constants/enums');
const ApiError = require('../utils/ApiError');
const {
  checkAllergiesForMedicines,
  evaluatePrescriptionSafety,
} = require('../utils/drugSafetyChecker');
const auditService = require('./audit.service');
const { clock } = require('./clock.service');

const MIN_OVERRIDE_REASON_LENGTH = 5;
const MAX_OVERRIDE_REASON_LENGTH = 500;
const MIN_AMENDMENT_REASON_LENGTH = 5;
const MAX_AMENDMENT_REASON_LENGTH = 500;

const numericId = (value) => {
  const id = Number(value);
  if (!Number.isSafeInteger(id) || id < 1) throw new ApiError(400, 'Invalid numeric ID');
  return id;
};

const isPresent = (value) => value !== undefined && value !== null && String(value).trim() !== '';

const getAppointment = async (user, appointmentId, requiredStatus) => {
  const id = numericId(appointmentId);
  const query = { id };
  if (user.userType === ROLES.DOCTOR || user.role === ROLES.DOCTOR) query.doctorId = user.id;
  else if (user.userType === ROLES.PATIENT || user.role === ROLES.PATIENT) query.patientId = user.id;
  else if (![ROLES.ADMIN, ROLES.RECEPTIONIST].includes(user.userType || user.role)) {
    throw new ApiError(403, 'You cannot view this appointment');
  }
  const appointment = await Appointment.findOne(query).lean();
  if (!appointment) throw new ApiError(404, 'Appointment not found');
  if (requiredStatus && appointment.status !== requiredStatus) {
    const msg =
      requiredStatus === 'COMPLETED'
        ? 'Prescription amendments can only be added to COMPLETED appointments'
        : 'Prescriptions can only be managed while the appointment is IN_PROGRESS';
    throw new ApiError(409, msg);
  }
  return appointment;
};

/**
 * Resolve target patient inside an appointment (supports multi-patient group bookings).
 * When neither patientIndex nor patientProfileId is supplied, defaults to patientIndex 0
 * while keeping safetyTargetPatientIndex = null for backward-compatible whole-appointment checks.
 */
const resolveTargetPatient = (appointment, options = {}) => {
  const patients = Array.isArray(appointment.patients) ? appointment.patients : [];
  const hasIndex = isPresent(options.patientIndex);
  const hasProfileId = isPresent(options.patientProfileId);

  if (!hasIndex && !hasProfileId) {
    const first = patients[0] || null;
    const rawFirstId = Number(first?.id);
    return {
      explicitTarget: false,
      patientIndex: 0,
      patientProfileId: Number.isSafeInteger(rawFirstId) && rawFirstId >= 1 ? rawFirstId : null,
      patientName: typeof first?.fullName === 'string' ? first.fullName.trim() || null : null,
      safetyTargetPatientIndex: null,
    };
  }

  let resolvedIndex = null;
  let resolvedProfileId = null;

  if (hasIndex) {
    const parsed = Number(String(options.patientIndex).trim());
    const maxCount = Math.max(1, patients.length);
    if (!Number.isSafeInteger(parsed) || parsed < 0 || parsed >= maxCount) {
      throw new ApiError(
        400,
        `Invalid patientIndex. Must be an integer between 0 and ${maxCount - 1}.`,
        'INVALID_PATIENT_INDEX',
      );
    }
    resolvedIndex = parsed;
  }

  if (hasProfileId) {
    const parsedPid = Number(String(options.patientProfileId).trim());
    if (!Number.isSafeInteger(parsedPid) || parsedPid < 1) {
      throw new ApiError(400, 'Invalid patientProfileId', 'INVALID_PATIENT_PROFILE_ID');
    }
    resolvedProfileId = parsedPid;
  }

  if (resolvedIndex !== null && resolvedProfileId !== null) {
    const targetEntry = patients[resolvedIndex];
    const entryPid = Number(targetEntry?.id);
    if (!Number.isSafeInteger(entryPid) || entryPid < 1 || entryPid !== resolvedProfileId) {
      throw new ApiError(
        400,
        'patientProfileId does not match the patient at patientIndex',
        'PATIENT_TARGET_MISMATCH',
      );
    }
  } else if (resolvedIndex === null && resolvedProfileId !== null) {
    const foundIdx = patients.findIndex((p) => Number(p?.id) === resolvedProfileId);
    if (foundIdx === -1) {
      throw new ApiError(
        404,
        'Patient profile not found in this appointment',
        'PATIENT_NOT_IN_APPOINTMENT',
      );
    }
    resolvedIndex = foundIdx;
  }

  const target = patients[resolvedIndex] || null;
  const targetPid = Number(target?.id);
  const finalProfileId =
    Number.isSafeInteger(targetPid) && targetPid >= 1
      ? targetPid
      : null;

  return {
    explicitTarget: true,
    patientIndex: resolvedIndex,
    patientProfileId: finalProfileId,
    patientName: typeof target?.fullName === 'string' ? target.fullName.trim() || null : null,
    safetyTargetPatientIndex: resolvedIndex,
  };
};

const buildPatientScopeFilter = (appointmentId, patientIndex) => {
  if (patientIndex === 0) {
    return {
      appointmentId,
      $or: [
        { patientIndex: 0 },
        { patientIndex: { $exists: false } },
        { patientIndex: null },
      ],
    };
  }
  return { appointmentId, patientIndex };
};

const filterLatestPerPatient = (rows) => {
  const maxVersionByPatient = new Map();
  for (const row of rows) {
    const pIdx = Number.isInteger(row.patientIndex) ? row.patientIndex : 0;
    const ver = Number(row.version || 1);
    const currentMax = maxVersionByPatient.get(pIdx) ?? 0;
    if (ver > currentMax) maxVersionByPatient.set(pIdx, ver);
  }
  return rows.filter((row) => {
    if (row.isLatest === false) return false;
    const pIdx = Number.isInteger(row.patientIndex) ? row.patientIndex : 0;
    const ver = Number(row.version || 1);
    return ver === maxVersionByPatient.get(pIdx);
  });
};

const deriveDurationDays = (durationStr) => {
  if (typeof durationStr !== 'string') return null;
  const parts = durationStr.trim().toLowerCase().split(/\s+/);
  if (parts.length < 2) return null;
  const amount = Number(parts[0]);
  if (!Number.isFinite(amount) || amount <= 0) return null;
  const unit = parts.slice(1).join(' ');
  if (unit.includes('ngày') || unit.includes('day')) return Math.min(365, Math.round(amount));
  if (unit.includes('tuần') || unit.includes('week')) return Math.min(365, Math.round(amount * 7));
  if (unit.includes('tháng') || unit.includes('month')) return Math.min(365, Math.round(amount * 30));
  return null;
};

const validateItems = (input) => {
  if (!Array.isArray(input) || input.length < 1 || input.length > 50) {
    throw new ApiError(400, 'Provide between 1 and 50 prescription items');
  }
  return input.map((item, index) => {
    if (!item || typeof item !== 'object' || Array.isArray(item)) {
      throw new ApiError(400, `Prescription item ${index + 1} must be an object`);
    }
    const medicineName = typeof item.medicineName === 'string' ? item.medicineName.trim() : '';
    if (!medicineName || medicineName.length > 255) {
      throw new ApiError(400, `Prescription item ${index + 1} requires a medicineName of at most 255 characters`);
    }
    const text = (key, required = false) => {
      const value = item[key];
      if (value == null || value === '') {
        if (required) throw new ApiError(400, `Prescription item ${index + 1} requires ${key}`);
        return null;
      }
      if (typeof value !== 'string' || value.trim().length > 255) {
        throw new ApiError(400, `${key} must be a string of at most 255 characters`);
      }
      return value.trim() || null;
    };

    const duration = text('duration', true);
    let durationDays = null;
    if (item.durationDays !== undefined && item.durationDays !== null && item.durationDays !== '') {
      const numDays = Number(item.durationDays);
      if (!Number.isSafeInteger(numDays) || numDays < 1 || numDays > 365) {
        throw new ApiError(400, `Prescription item ${index + 1} durationDays must be an integer between 1 and 365`);
      }
      durationDays = numDays;
    } else {
      durationDays = deriveDurationDays(duration);
    }

    return {
      medicineName,
      dosage: text('dosage', true),
      duration,
      instructions: text('instructions'),
      strength: text('strength'),
      dosageForm: text('dosageForm'),
      dose: text('dose'),
      frequency: text('frequency'),
      durationDays,
      route: text('route') || 'Uống',
      activeIngredient: text('activeIngredient'),
      quantity: text('quantity'),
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
 * - Issue #58 optional targetPatientIndex scoping when prescribing per patient in a group appointment.
 */
const evaluateAppointmentSafety = async (appointment, items, scopeOpts = {}) => {
  const patients = Array.isArray(appointment.patients) ? appointment.patients : [];
  const hasScopedPatient =
    Number.isSafeInteger(scopeOpts.targetPatientIndex) &&
    scopeOpts.targetPatientIndex >= 0 &&
    scopeOpts.targetPatientIndex < patients.length;

  const allergyWarnings = [];
  let linkedProfiles = [];
  let medicalHistory = [];
  let currentMedications = [];

  if (patients.length > 0) {
    const indicesToCheck = hasScopedPatient
      ? [scopeOpts.targetPatientIndex]
      : patients.map((_, idx) => idx);

    // Load linked profiles for ALL patients so we know which appointment-level intake entries
    // are already attributed to a specific patient vs unattributed (shared/legacy intake).
    const allProfileIds = Array.from(
      new Set(
        patients
          .map((p) => Number(p?.id))
          .filter((id) => Number.isSafeInteger(id) && id >= 1),
      ),
    );

    const profileById = new Map();
    if (allProfileIds.length > 0) {
      const allProfiles = await PatientProfile.find({
        id: { $in: allProfileIds },
        ownerId: appointment.patientId,
        isArchived: false,
      }).lean();
      for (const profile of allProfiles) {
        profileById.set(Number(profile.id), profile);
      }
      linkedProfiles = indicesToCheck
        .map((idx) => profileById.get(Number(patients[idx]?.id)))
        .filter(Boolean);
    }

    const checkedAllergyKeys = new Set();
    for (const idx of indicesToCheck) {
      const patient = patients[idx];
      const pid = Number(patient?.id);
      const linkedProfile = Number.isSafeInteger(pid) ? profileById.get(pid) : null;
      const perPatientAllergies = dedupeStrings(
        patient?.intake?.allergies,
        patient?.allergies,
        linkedProfile?.allergies,
        patients.length === 1 ? appointment.intake?.allergies : null,
      );

      if (perPatientAllergies.length === 0) continue;
      for (const a of perPatientAllergies) checkedAllergyKeys.add(a.toLowerCase());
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

    // Always evaluate unattributed appointment-level allergies even when patientIndex is supplied.
    // For new bookings with explicit provenance, check unattributedAllergies directly (even if the
    // same string also appears on another patient). For legacy docs without provenance, fail safe by
    // checking appointment.intake.allergies without subtracting other patients' allergies.
    if (patients.length > 1) {
      const rawTopAllergies = Array.isArray(appointment.intake?.unattributedAllergies)
        ? dedupeStrings(appointment.intake.unattributedAllergies)
        : dedupeStrings(appointment.intake?.allergies);
      const extraTopAllergies = rawTopAllergies.filter(
        (allergy) => !checkedAllergyKeys.has(allergy.toLowerCase()),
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

    const scopedPatients = indicesToCheck.map((idx) => patients[idx]);
    const unattributedTopHistory =
      patients.length > 1
        ? (
          Array.isArray(appointment.intake?.unattributedMedicalHistory)
            ? dedupeStrings(appointment.intake.unattributedMedicalHistory)
            : dedupeStrings(appointment.intake?.medicalHistory)
        )
        : dedupeStrings(appointment.intake?.medicalHistory);
    medicalHistory = dedupeStrings(
      unattributedTopHistory,
      ...scopedPatients.map((p) => p?.intake?.medicalHistory),
      ...scopedPatients.map((p) => p?.medicalHistory),
      ...linkedProfiles.map((profile) => profile?.medicalHistory),
    );

    const topMedParts = appointment.intake?.currentMedications
      ? String(appointment.intake.currentMedications)
        .split(';')
        .map((m) => m.trim())
        .filter(Boolean)
      : [];
    const unattributedTopMeds =
      patients.length > 1
        ? (
          appointment.intake?.unattributedCurrentMedications !== undefined
            ? (
              appointment.intake.unattributedCurrentMedications
                ? String(appointment.intake.unattributedCurrentMedications)
                  .split(';')
                  .map((m) => m.trim())
                  .filter(Boolean)
                : []
            )
            : topMedParts
        )
        : topMedParts;
    currentMedications = dedupeStrings(
      unattributedTopMeds,
      ...scopedPatients.map((p) => (p?.intake?.currentMedications ? [p.intake.currentMedications] : [])),
    );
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
    medicalHistory = dedupeStrings(
      appointment.intake?.medicalHistory,
      ...linkedProfiles.map((profile) => profile?.medicalHistory),
    );
    currentMedications = dedupeStrings(
      appointment.intake?.currentMedications ? [appointment.intake.currentMedications] : [],
    );
  }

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
  const safetyReport = await evaluateAppointmentSafety(appointment, items, {
    targetPatientIndex: options.safetyTargetPatientIndex ?? null,
  });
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
  target,
  version,
  req,
  session = null,
}) => {
  if (!warnings.length) return null;
  return auditService.recordAudit({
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
    summary: `Bác sĩ ghi đè ${warnings.length} cảnh báo an toàn/dị ứng thuốc khi ${operation === 'create' ? 'kê' : operation === 'amend' ? 'bổ sung' : 'cập nhật'} đơn thuốc (v${version}) cho lịch hẹn #${appointment.appointmentNo || appointment.id}`,
    changes: {
      after: {
        operation,
        appointmentId: appointment.id,
        appointmentNo: appointment.appointmentNo || null,
        patientIndex: target?.patientIndex ?? 0,
        patientProfileId: target?.patientProfileId ?? null,
        version,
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

const auditPrescriptionWrite = async ({
  doctor,
  appointment,
  action,
  target,
  prevVersion = null,
  prevItemCount = 0,
  nextVersion,
  nextItemCount,
  reason = null,
  req,
  session = null,
}) => auditService.recordAudit({
  actor: {
    id: doctor.id,
    userId: doctor.id,
    role: doctor.userType || doctor.role || ROLES.DOCTOR,
    email: doctor.email,
  },
  action,
  targetType: 'Appointment',
  targetId: appointment.id,
  reason,
  summary: `${action} lịch hẹn #${appointment.appointmentNo || appointment.id} (bệnh nhân #${target.patientIndex}, v${nextVersion}, ${nextItemCount} thuốc)`,
  changes: {
    before: prevVersion !== null ? { version: prevVersion, itemCount: prevItemCount } : null,
    after: {
      appointmentId: appointment.id,
      patientIndex: target.patientIndex,
      patientProfileId: target.patientProfileId,
      version: nextVersion,
      itemCount: nextItemCount,
    },
  },
  req: req || null,
  session,
});

const serialize = (rows) => rows.map((item) => ({
  id: item.id,
  appointmentId: item.appointmentId,
  patientProfileId: item.patientProfileId ?? null,
  patientIndex: Number.isInteger(item.patientIndex) ? item.patientIndex : 0,
  patientName: item.patientName ?? null,
  medicineName: item.medicineName,
  dosage: item.dosage,
  duration: item.duration,
  instructions: item.instructions,
  strength: item.strength ?? null,
  dosageForm: item.dosageForm ?? null,
  dose: item.dose ?? null,
  frequency: item.frequency ?? null,
  durationDays: item.durationDays ?? null,
  route: item.route ?? 'Uống',
  activeIngredient: item.activeIngredient ?? null,
  quantity: item.quantity ?? null,
  allergyWarningAcknowledged: Boolean(item.allergyWarningAcknowledged),
  allergyOverrideReason: item.allergyOverrideReason ?? null,
  version: item.version || 1,
  isLatest: item.isLatest !== false,
  isAmendment: Boolean(item.isAmendment),
  amendmentReason: item.amendmentReason ?? null,
  supersededAt: item.supersededAt ? new Date(item.supersededAt).toISOString() : null,
  prescribedBy: item.prescribedBy ?? null,
  createdAt: item.createdAt ? new Date(item.createdAt).toISOString() : undefined,
}));

const CLINICAL_KEYS = [
  'medicineName',
  'dosage',
  'duration',
  'instructions',
  'strength',
  'dosageForm',
  'dose',
  'frequency',
  'durationDays',
  'route',
  'activeIngredient',
  'quantity',
];

const same = (left, right) =>
  left.length === right.length &&
  left.every((item, i) =>
    CLINICAL_KEYS.every((key) => (item[key] ?? null) === (right[i][key] ?? null)),
  );

const cleanupAuditLogs = async (auditIds) => {
  if (!Array.isArray(auditIds) || auditIds.length === 0) return;
  const { AuditLog } = require('../models');
  await AuditLog.deleteMany({ _id: { $in: auditIds } }).catch(() => {});
};

const getByAppointment = async (user, appointmentId, query = {}) => {
  const appointment = await getAppointment(user, appointmentId);
  const filter = { appointmentId: appointment.id, isCommitted: { $ne: false } };

  if (isPresent(query.patientIndex) || isPresent(query.patientProfileId)) {
    const target = resolveTargetPatient(appointment, query);
    Object.assign(filter, buildPatientScopeFilter(appointment.id, target.patientIndex));
  }

  const requestedVersion = isPresent(query.version) ? Number(query.version) : null;
  if (requestedVersion !== null) {
    if (!Number.isSafeInteger(requestedVersion) || requestedVersion < 1) {
      throw new ApiError(400, 'Invalid prescription version');
    }
    filter.version = requestedVersion;
  }

  const rows = await Prescription.find(filter)
    .sort({ patientIndex: 1, version: -1, id: 1 })
    .lean();

  if (requestedVersion !== null || query.includeHistory === 'true' || query.includeHistory === true) {
    return serialize(rows);
  }
  return serialize(filterLatestPerPatient(rows));
};

const getHistoryByAppointment = async (user, appointmentId, query = {}) => {
  const appointment = await getAppointment(user, appointmentId);
  const filter = { appointmentId: appointment.id, isCommitted: { $ne: false } };
  if (isPresent(query.patientIndex) || isPresent(query.patientProfileId)) {
    const target = resolveTargetPatient(appointment, query);
    Object.assign(filter, buildPatientScopeFilter(appointment.id, target.patientIndex));
  }

  const rows = await Prescription.find(filter)
    .sort({ patientIndex: 1, version: -1, id: 1 })
    .lean();

  const grouped = new Map();
  for (const row of rows) {
    const pIdx = Number.isInteger(row.patientIndex) ? row.patientIndex : 0;
    const ver = row.version || 1;
    const key = `${pIdx}:${ver}`;
    if (!grouped.has(key)) {
      grouped.set(key, {
        patientIndex: pIdx,
        patientProfileId: row.patientProfileId ?? null,
        patientName:
          row.patientName ||
          appointment.patients?.[pIdx]?.fullName ||
          null,
        version: ver,
        isLatest: row.isLatest !== false,
        isAmendment: Boolean(row.isAmendment),
        amendmentReason: row.amendmentReason ?? null,
        prescribedBy: row.prescribedBy ?? null,
        createdAt: row.createdAt ? new Date(row.createdAt).toISOString() : null,
        supersededAt: row.supersededAt ? new Date(row.supersededAt).toISOString() : null,
        items: [],
      });
    }
    grouped.get(key).items.push(serialize([row])[0]);
  }

  // Mark latest per patient if legacy rows lack isLatest:false
  const maxByPatient = new Map();
  for (const group of grouped.values()) {
    const cur = maxByPatient.get(group.patientIndex) ?? 0;
    if (group.version > cur) maxByPatient.set(group.patientIndex, group.version);
  }
  const result = Array.from(grouped.values()).map((group) => ({
    ...group,
    isLatest: group.isLatest && group.version === maxByPatient.get(group.patientIndex),
  }));

  result.sort((a, b) => (a.patientIndex !== b.patientIndex ? a.patientIndex - b.patientIndex : b.version - a.version));
  return result;
};

const checkSafety = async (doctor, appointmentId, input, options = {}) => {
  const appointment = await getAppointment(doctor, appointmentId);
  const target = resolveTargetPatient(appointment, options);
  const items = sanitizeSafetyItems(input);
  return evaluateAppointmentSafety(appointment, items, {
    targetPatientIndex: target.safetyTargetPatientIndex,
  });
};

const claimPrescriptionVersion = async ({
  appointmentId,
  patientIndex,
  requiredStatus,
  expectedPrevVersion,
  nextVersion,
  session,
}) => {
  const verField = `prescriptionVersions.${patientIndex}`;
  const versionCond =
    expectedPrevVersion === 0
      ? { $or: [{ [verField]: { $exists: false } }, { [verField]: 0 }, { [verField]: null }] }
      : { $or: [{ [verField]: expectedPrevVersion }, { [verField]: { $exists: false } }, { [verField]: null }] };
  const opts = session ? { new: true, session } : { new: true };
  const claimed = await Appointment.findOneAndUpdate(
    { id: appointmentId, status: requiredStatus, ...versionCond },
    { $set: { [verField]: nextVersion } },
    opts,
  ).lean();
  if (!claimed) {
    const latestAppt = await Appointment.findOne({ id: appointmentId }).select('status').lean();
    if (latestAppt && latestAppt.status !== requiredStatus) {
      const msg =
        requiredStatus === 'COMPLETED'
          ? 'Prescription amendments can only be added to COMPLETED appointments'
          : 'Prescriptions can only be managed while the appointment is IN_PROGRESS';
      throw new ApiError(409, msg, 'CONCURRENT_PRESCRIPTION_UPDATE');
    }
    throw new ApiError(
      409,
      'Đơn thuốc của bệnh nhân này đã được cập nhật bởi yêu cầu khác, vui lòng tải lại và thử lại.',
      'CONCURRENT_PRESCRIPTION_UPDATE',
    );
  }
  return claimed;
};

const rollbackClaimedVersion = async ({
  appointmentId,
  patientIndex,
  expectedPrevVersion,
  nextVersion,
}) => {
  const verField = `prescriptionVersions.${patientIndex}`;
  const updateOp =
    expectedPrevVersion === 0
      ? { $unset: { [verField]: '' } }
      : { $set: { [verField]: expectedPrevVersion } };
  await Appointment.updateOne(
    { id: appointmentId, [verField]: nextVersion },
    updateOp,
  ).catch(() => {});
};

const reclaimClaimedVersion = async ({
  appointmentId,
  patientIndex,
  expectedPrevVersion,
  nextVersion,
}) => {
  const verField = `prescriptionVersions.${patientIndex}`;
  const updateOp =
    expectedPrevVersion === 0
      ? { $unset: { [verField]: '' } }
      : { $set: { [verField]: expectedPrevVersion } };
  const reclaimed = await Appointment.findOneAndUpdate(
    { id: appointmentId, [verField]: nextVersion },
    updateOp,
    { new: true },
  ).lean();
  return Boolean(reclaimed);
};

const withPrescriptionWriteLock = async (appointmentId, patientIndex, work) => {
  const jobName = `rx-write:${appointmentId}:${patientIndex}`;
  const token = crypto.randomUUID();
  const now = clock.now();
  const expiresAt = new Date(now.getTime() + 15000);
  await JobLock.deleteOne({ jobName, expiresAt: { $lte: now } }).catch(() => {});
  try {
    await JobLock.create({ jobName, lockedBy: token, lockedAt: now, expiresAt });
  } catch (err) {
    if (err && err.code === 11000) {
      throw new ApiError(
        409,
        'Đơn thuốc của bệnh nhân này đang được cập nhật đồng thời, vui lòng tải lại và thử lại.',
        'CONCURRENT_PRESCRIPTION_UPDATE',
      );
    }
    throw err;
  }

  const isLockHeld = async () => {
    const held = await JobLock.exists({
      jobName,
      lockedBy: token,
      expiresAt: { $gt: clock.now() },
    });
    return Boolean(held);
  };

  const assertLockHeld = async () => {
    if (!(await isLockHeld())) {
      throw new ApiError(
        409,
        'Khóa cập nhật đơn thuốc đã hết hạn do xử lý đồng thời, vui lòng tải lại và thử lại.',
        'CONCURRENT_PRESCRIPTION_UPDATE',
      );
    }
  };

  try {
    return await work({ lockToken: token, isLockHeld, assertLockHeld });
  } finally {
    await JobLock.deleteOne({ jobName, lockedBy: token }).catch(() => {});
  }
};

const cleanupFailedBatch = async (appointmentId, writeBatchId, batchObjectIds) => {
  const conds = [];
  if (writeBatchId) conds.push({ writeBatchId });
  if (Array.isArray(batchObjectIds) && batchObjectIds.length > 0) {
    conds.push({ _id: { $in: batchObjectIds } });
  }
  if (conds.length === 0) return;
  await Prescription.deleteMany({ appointmentId, $or: conds }).catch(() => {});
};

const createWithSafety = async (doctor, appointmentId, input, options = {}) => {
  const items = validateItems(input);
  const initialAppt = await getAppointment(doctor, appointmentId, 'IN_PROGRESS');
  const initialTarget = resolveTargetPatient(initialAppt, options);
  const scopeFilter = {
    ...buildPatientScopeFilter(initialAppt.id, initialTarget.patientIndex),
    isLatest: { $ne: false },
    isCommitted: { $ne: false },
  };

  return withPrescriptionWriteLock(initialAppt.id, initialTarget.patientIndex, async ({ assertLockHeld }) => {
    // Re-fetch appointment status inside lock to guard against concurrent completion
    const appointment = await getAppointment(doctor, initialAppt.id, 'IN_PROGRESS');
    const target = resolveTargetPatient(appointment, options);

    const existingCheck = filterLatestPerPatient(
      await Prescription.find(scopeFilter).sort({ version: -1, id: 1 }).lean(),
    );
    if (existingCheck.length) {
      if (same(existingCheck, items)) {
        const safetyReport = await evaluateAppointmentSafety(appointment, items, {
          targetPatientIndex: target.safetyTargetPatientIndex,
        });
        return { prescriptions: serialize(existingCheck), safetyReport };
      }
      throw new ApiError(409, 'A prescription already exists for this patient; use the update endpoint');
    }

    const { warnings, overrideReason, safetyReport } = await verifyAllergies(appointment, items, {
      ...options,
      safetyTargetPatientIndex: target.safetyTargetPatientIndex,
    });
    const itemsToPersist = annotateOverriddenItems(items, warnings, overrideReason);

    try {
      const prescriptions = await runWithOptionalTransaction(async (session) => {
        const findExisting = Prescription.find(scopeFilter).sort({ version: -1, id: 1 });
        if (session) findExisting.session(session);
        const existing = filterLatestPerPatient(await findExisting.lean());
        if (existing.length) {
          if (same(existing, items)) return serialize(existing);
          throw new ApiError(409, 'A prescription already exists for this patient; use the update endpoint');
        }

        const expectedPrevVersion = 0;
        const nextVersion = 1;
        let claimedVersion = false;
        let promotedBatch = false;
        const writeBatchId = crypto.randomUUID();
        const docs = itemsToPersist.map((item, idx) => ({
          ...item,
          _id: new mongoose.Types.ObjectId(),
          writeBatchId,
          lineIndex: idx,
          appointmentId: appointment.id,
          patientIndex: target.patientIndex,
          patientProfileId: target.patientProfileId,
          patientName: target.patientName,
          version: nextVersion,
          isLatest: false,
          isCommitted: false,
          supersededAt: null,
          isAmendment: false,
          amendmentReason: null,
          prescribedBy: doctor.id,
        }));
        const batchObjectIds = docs.map((d) => d._id);
        const updateOpts = session ? { session } : undefined;
        const insertOpts = session ? { ordered: true, session } : { ordered: true };
        const createdAuditIds = [];

        try {
          // Stage rows invisibly first (isCommitted: false, isLatest: false), then fence & audit before publishing.
          const created = await Prescription.insertMany(docs, insertOpts);

          await assertLockHeld();
          await claimPrescriptionVersion({
            appointmentId: appointment.id,
            patientIndex: target.patientIndex,
            requiredStatus: 'IN_PROGRESS',
            expectedPrevVersion,
            nextVersion,
            session,
          });
          claimedVersion = true;

          const createAudit = await auditPrescriptionWrite({
            doctor,
            appointment,
            action: AUDIT_ACTIONS.PRESCRIPTION_CREATE,
            target,
            prevVersion: null,
            prevItemCount: 0,
            nextVersion: 1,
            nextItemCount: created.length,
            req: options.req,
            session,
          });
          if (createAudit?._id) createdAuditIds.push(createAudit._id);

          const overrideAudit = await auditAllergyOverride({
            doctor,
            appointment,
            warnings,
            overrideReason,
            operation: 'create',
            target,
            version: 1,
            req: options.req,
            session,
          });
          if (overrideAudit?._id) createdAuditIds.push(overrideAudit._id);

          if (!session) {
            await assertLockHeld();
            const stillInProgress = await Appointment.exists({ id: appointment.id, status: 'IN_PROGRESS' });
            if (!stillInProgress) {
              throw new ApiError(
                409,
                'Prescriptions can only be managed while the appointment is IN_PROGRESS',
                'CONCURRENT_PRESCRIPTION_UPDATE',
              );
            }
          }

          await Prescription.updateMany(
            { appointmentId: appointment.id, writeBatchId },
            { $set: { isCommitted: true, isLatest: true } },
            updateOpts,
          );
          promotedBatch = true;

          return serialize(
            created.map((d) => ({
              ...(d.toObject ? d.toObject() : d),
              isCommitted: true,
              isLatest: true,
            })),
          );
        } catch (err) {
          if (!session) {
            if (promotedBatch) {
              const reclaimed = await reclaimClaimedVersion({
                appointmentId: appointment.id,
                patientIndex: target.patientIndex,
                expectedPrevVersion,
                nextVersion,
              });
              if (reclaimed) {
                await cleanupFailedBatch(appointment.id, writeBatchId, batchObjectIds);
                await cleanupAuditLogs(createdAuditIds);
              } else {
                await Prescription.updateMany(
                  { appointmentId: appointment.id, writeBatchId },
                  { $set: { isLatest: false } },
                ).catch(() => {});
              }
            } else {
              await cleanupFailedBatch(appointment.id, writeBatchId, batchObjectIds);
              if (claimedVersion && err?.code !== 11000) {
                await rollbackClaimedVersion({
                  appointmentId: appointment.id,
                  patientIndex: target.patientIndex,
                  expectedPrevVersion,
                  nextVersion,
                });
              }
              await cleanupAuditLogs(createdAuditIds);
            }
          }
          if (err?.code === 11000) {
            throw new ApiError(
              409,
              'Đơn thuốc của bệnh nhân này đang được cập nhật đồng thời, vui lòng tải lại và thử lại.',
              'CONCURRENT_PRESCRIPTION_UPDATE',
            );
          }
          throw err;
        }
      });
      return { prescriptions, safetyReport };
    } catch (error) {
      if (error.code === 11000) {
        throw new ApiError(
          409,
          'Could not create prescriptions; refresh and retry',
          'CONCURRENT_PRESCRIPTION_UPDATE',
        );
      }
      throw error;
    }
  });
};

const create = async (doctor, appointmentId, input, options = {}) => {
  const { prescriptions } = await createWithSafety(doctor, appointmentId, input, options);
  return prescriptions;
};

/**
 * Immutable versioned update (IN_PROGRESS only).
 * Stages new rows invisibly (isCommitted: false, isLatest: false), then acquires Appointment CAS
 * fencing (status=IN_PROGRESS, expectedPrevVersion -> nextVersion) before promoting the batch to
 * committed/latest and superseding the previous version.
 */
const updateWithSafety = async (doctor, appointmentId, input, options = {}) => {
  const items = validateItems(input);
  const initialAppt = await getAppointment(doctor, appointmentId, 'IN_PROGRESS');
  const initialTarget = resolveTargetPatient(initialAppt, options);
  const scopeFilter = {
    ...buildPatientScopeFilter(initialAppt.id, initialTarget.patientIndex),
    isLatest: { $ne: false },
    isCommitted: { $ne: false },
  };

  return withPrescriptionWriteLock(initialAppt.id, initialTarget.patientIndex, async ({ assertLockHeld }) => {
    const appointment = await getAppointment(doctor, initialAppt.id, 'IN_PROGRESS');
    const target = resolveTargetPatient(appointment, options);

    const existingCheck = filterLatestPerPatient(
      await Prescription.find(scopeFilter).sort({ version: -1, id: 1 }).lean(),
    );
    if (!existingCheck.length) {
      throw new ApiError(404, 'Prescription not found for this patient in the appointment');
    }

    const { warnings, overrideReason, safetyReport } = await verifyAllergies(appointment, items, {
      ...options,
      safetyTargetPatientIndex: target.safetyTargetPatientIndex,
    });
    const itemsToPersist = annotateOverriddenItems(items, warnings, overrideReason);

    const prescriptions = await runWithOptionalTransaction(async (session) => {
      const findExisting = Prescription.find(scopeFilter).sort({ version: -1, id: 1 });
      if (session) findExisting.session(session);
      const existing = filterLatestPerPatient(await findExisting.lean());
      if (!existing.length) {
        throw new ApiError(404, 'Prescription not found for this patient in the appointment');
      }

      const existingIds = existing.map((row) => row.id);
      const prevVersion = existing.reduce((max, row) => Math.max(max, row.version || 1), 1);
      const nextVersion = prevVersion + 1;
      const now = clock.now();
      const updateOpts = session ? { session } : undefined;
      const insertOpts = session ? { ordered: true, session } : { ordered: true };
      const writeBatchId = crypto.randomUUID();
      const newDocs = itemsToPersist.map((item, idx) => ({
        ...item,
        _id: new mongoose.Types.ObjectId(),
        writeBatchId,
        lineIndex: idx,
        appointmentId: appointment.id,
        patientIndex: target.patientIndex,
        patientProfileId: target.patientProfileId,
        patientName: target.patientName,
        version: nextVersion,
        isLatest: false,
        isCommitted: false,
        supersededAt: null,
        isAmendment: false,
        amendmentReason: null,
        prescribedBy: doctor.id,
      }));
      const batchObjectIds = newDocs.map((d) => d._id);
      const createdAuditIds = [];
      let claimedVersion = false;
      let promotedBatch = false;
      let supersededExisting = false;

      try {
        // Stage rows invisibly first so a concurrent lock-stealer NEVER sees uncommitted v(N+1)
        const created = await Prescription.insertMany(newDocs, insertOpts);

        await assertLockHeld();
        await claimPrescriptionVersion({
          appointmentId: appointment.id,
          patientIndex: target.patientIndex,
          requiredStatus: 'IN_PROGRESS',
          expectedPrevVersion: prevVersion,
          nextVersion,
          session,
        });
        claimedVersion = true;

        const updateAudit = await auditPrescriptionWrite({
          doctor,
          appointment,
          action: AUDIT_ACTIONS.PRESCRIPTION_UPDATE,
          target,
          prevVersion,
          prevItemCount: existing.length,
          nextVersion,
          nextItemCount: created.length,
          req: options.req,
          session,
        });
        if (updateAudit?._id) createdAuditIds.push(updateAudit._id);

        const overrideAudit = await auditAllergyOverride({
          doctor,
          appointment,
          warnings,
          overrideReason,
          operation: 'update',
          target,
          version: nextVersion,
          req: options.req,
          session,
        });
        if (overrideAudit?._id) createdAuditIds.push(overrideAudit._id);

        if (!session) {
          await assertLockHeld();
          const stillInProgress = await Appointment.exists({ id: appointment.id, status: 'IN_PROGRESS' });
          if (!stillInProgress) {
            throw new ApiError(
              409,
              'Prescriptions can only be managed while the appointment is IN_PROGRESS',
              'CONCURRENT_PRESCRIPTION_UPDATE',
            );
          }
        }

        // Promote batch (enforced by unique partial index on committed lineIndex) then supersede prior version
        await Prescription.updateMany(
          { appointmentId: appointment.id, writeBatchId },
          { $set: { isCommitted: true, isLatest: true } },
          updateOpts,
        );
        promotedBatch = true;

        await Prescription.updateMany(
          { appointmentId: appointment.id, id: { $in: existingIds } },
          { $set: { isLatest: false, supersededAt: now } },
          updateOpts,
        );
        supersededExisting = true;

        return serialize(
          created.map((d) => ({
            ...(d.toObject ? d.toObject() : d),
            isCommitted: true,
            isLatest: true,
          })),
        );
      } catch (err) {
        if (!session) {
          if (promotedBatch) {
            const reclaimed = await reclaimClaimedVersion({
              appointmentId: appointment.id,
              patientIndex: target.patientIndex,
              expectedPrevVersion: prevVersion,
              nextVersion,
            });
            if (reclaimed) {
              await cleanupFailedBatch(appointment.id, writeBatchId, batchObjectIds);
              if (supersededExisting) {
                await Prescription.updateMany(
                  { appointmentId: appointment.id, id: { $in: existingIds } },
                  { $set: { isLatest: true, supersededAt: null } },
                ).catch(() => {});
              }
              await cleanupAuditLogs(createdAuditIds);
            } else {
              // Another writer already consumed nextVersion (e.g. committed v3): keep v2 in history
              // and ensure neither existingIds nor writeBatchId remain marked isLatest:true.
              await Prescription.updateMany(
                { appointmentId: appointment.id, writeBatchId },
                { $set: { isLatest: false } },
              ).catch(() => {});
              if (existingIds.length > 0) {
                await Prescription.updateMany(
                  { appointmentId: appointment.id, id: { $in: existingIds } },
                  { $set: { isLatest: false } },
                ).catch(() => {});
              }
            }
          } else {
            await cleanupFailedBatch(appointment.id, writeBatchId, batchObjectIds);
            if (claimedVersion && err?.code !== 11000) {
              await rollbackClaimedVersion({
                appointmentId: appointment.id,
                patientIndex: target.patientIndex,
                expectedPrevVersion: prevVersion,
                nextVersion,
              });
            }
            await cleanupAuditLogs(createdAuditIds);
          }
        }
        if (err?.code === 11000) {
          throw new ApiError(
            409,
            'Đơn thuốc của bệnh nhân này đã được cập nhật bởi yêu cầu khác, vui lòng tải lại và thử lại.',
            'CONCURRENT_PRESCRIPTION_UPDATE',
          );
        }
        throw err;
      }
    });

    return { prescriptions, safetyReport };
  });
};

const update = async (doctor, appointmentId, input, options = {}) => {
  const { prescriptions } = await updateWithSafety(doctor, appointmentId, input, options);
  return prescriptions;
};

/**
 * Post-completion immutable prescription amendment (COMPLETED appointments only).
 * Requires amendmentReason (5..500 chars), stages rows invisibly (isCommitted: false, isLatest: false),
 * then acquires Appointment CAS fencing before promoting & superseding prior versions.
 */
const amendWithSafety = async (doctor, appointmentId, input, options = {}) => {
  const items = validateItems(input);
  const rawReason = options.amendmentReason ?? options.reason ?? '';
  const amendmentReason = typeof rawReason === 'string' ? rawReason.trim() : '';
  if (
    amendmentReason.length < MIN_AMENDMENT_REASON_LENGTH ||
    amendmentReason.length > MAX_AMENDMENT_REASON_LENGTH
  ) {
    throw new ApiError(
      400,
      `Bắt buộc nhập lý do bổ sung/điều chỉnh đơn thuốc (từ ${MIN_AMENDMENT_REASON_LENGTH} đến ${MAX_AMENDMENT_REASON_LENGTH} ký tự).`,
      'AMENDMENT_REASON_REQUIRED',
    );
  }

  const initialAppt = await getAppointment(doctor, appointmentId, 'COMPLETED');
  const initialTarget = resolveTargetPatient(initialAppt, options);
  const scopeFilter = {
    ...buildPatientScopeFilter(initialAppt.id, initialTarget.patientIndex),
    isLatest: { $ne: false },
    isCommitted: { $ne: false },
  };

  return withPrescriptionWriteLock(initialAppt.id, initialTarget.patientIndex, async ({ assertLockHeld }) => {
    const appointment = await getAppointment(doctor, initialAppt.id, 'COMPLETED');
    const target = resolveTargetPatient(appointment, options);

    const { warnings, overrideReason, safetyReport } = await verifyAllergies(appointment, items, {
      ...options,
      safetyTargetPatientIndex: target.safetyTargetPatientIndex,
    });
    const itemsToPersist = annotateOverriddenItems(items, warnings, overrideReason);

    const prescriptions = await runWithOptionalTransaction(async (session) => {
      const findExisting = Prescription.find(scopeFilter).sort({ version: -1, id: 1 });
      if (session) findExisting.session(session);
      const existing = filterLatestPerPatient(await findExisting.lean());
      const existingIds = existing.map((row) => row.id);
      const prevVersion = existing.length
        ? existing.reduce((max, row) => Math.max(max, row.version || 1), 1)
        : null;
      const expectedPrevVersion = prevVersion ?? 0;
      const nextVersion = expectedPrevVersion + 1;
      const now = clock.now();
      const updateOpts = session ? { session } : undefined;
      const insertOpts = session ? { ordered: true, session } : { ordered: true };
      const writeBatchId = crypto.randomUUID();
      const newDocs = itemsToPersist.map((item, idx) => ({
        ...item,
        _id: new mongoose.Types.ObjectId(),
        writeBatchId,
        lineIndex: idx,
        appointmentId: appointment.id,
        patientIndex: target.patientIndex,
        patientProfileId: target.patientProfileId,
        patientName: target.patientName,
        version: nextVersion,
        isLatest: false,
        isCommitted: false,
        supersededAt: null,
        isAmendment: true,
        amendmentReason,
        prescribedBy: doctor.id,
      }));
      const batchObjectIds = newDocs.map((d) => d._id);
      const createdAuditIds = [];
      let claimedVersion = false;
      let promotedBatch = false;
      let supersededExisting = false;

      try {
        const created = await Prescription.insertMany(newDocs, insertOpts);

        await assertLockHeld();
        await claimPrescriptionVersion({
          appointmentId: appointment.id,
          patientIndex: target.patientIndex,
          requiredStatus: 'COMPLETED',
          expectedPrevVersion,
          nextVersion,
          session,
        });
        claimedVersion = true;

        const amendAudit = await auditPrescriptionWrite({
          doctor,
          appointment,
          action: AUDIT_ACTIONS.PRESCRIPTION_AMEND,
          target,
          prevVersion,
          prevItemCount: existing.length,
          nextVersion,
          nextItemCount: created.length,
          reason: amendmentReason,
          req: options.req,
          session,
        });
        if (amendAudit?._id) createdAuditIds.push(amendAudit._id);

        const overrideAudit = await auditAllergyOverride({
          doctor,
          appointment,
          warnings,
          overrideReason,
          operation: 'amend',
          target,
          version: nextVersion,
          req: options.req,
          session,
        });
        if (overrideAudit?._id) createdAuditIds.push(overrideAudit._id);

        if (!session) {
          await assertLockHeld();
          const stillCompleted = await Appointment.exists({ id: appointment.id, status: 'COMPLETED' });
          if (!stillCompleted) {
            throw new ApiError(
              409,
              'Prescription amendments can only be added to COMPLETED appointments',
              'CONCURRENT_PRESCRIPTION_UPDATE',
            );
          }
        }

        await Prescription.updateMany(
          { appointmentId: appointment.id, writeBatchId },
          { $set: { isCommitted: true, isLatest: true } },
          updateOpts,
        );
        promotedBatch = true;

        if (existingIds.length > 0) {
          await Prescription.updateMany(
            { appointmentId: appointment.id, id: { $in: existingIds } },
            { $set: { isLatest: false, supersededAt: now } },
            updateOpts,
          );
          supersededExisting = true;
        }

        return serialize(
          created.map((d) => ({
            ...(d.toObject ? d.toObject() : d),
            isCommitted: true,
            isLatest: true,
          })),
        );
      } catch (err) {
        if (!session) {
          if (promotedBatch) {
            const reclaimed = await reclaimClaimedVersion({
              appointmentId: appointment.id,
              patientIndex: target.patientIndex,
              expectedPrevVersion,
              nextVersion,
            });
            if (reclaimed) {
              await cleanupFailedBatch(appointment.id, writeBatchId, batchObjectIds);
              if (supersededExisting && existingIds.length > 0) {
                await Prescription.updateMany(
                  { appointmentId: appointment.id, id: { $in: existingIds } },
                  { $set: { isLatest: true, supersededAt: null } },
                ).catch(() => {});
              }
              await cleanupAuditLogs(createdAuditIds);
            } else {
              await Prescription.updateMany(
                { appointmentId: appointment.id, writeBatchId },
                { $set: { isLatest: false } },
              ).catch(() => {});
              if (existingIds.length > 0) {
                await Prescription.updateMany(
                  { appointmentId: appointment.id, id: { $in: existingIds } },
                  { $set: { isLatest: false } },
                ).catch(() => {});
              }
            }
          } else {
            await cleanupFailedBatch(appointment.id, writeBatchId, batchObjectIds);
            if (claimedVersion && err?.code !== 11000) {
              await rollbackClaimedVersion({
                appointmentId: appointment.id,
                patientIndex: target.patientIndex,
                expectedPrevVersion,
                nextVersion,
              });
            }
            await cleanupAuditLogs(createdAuditIds);
          }
        }
        if (err?.code === 11000) {
          throw new ApiError(
            409,
            'Đơn thuốc của bệnh nhân này đã được bổ sung bởi yêu cầu khác, vui lòng tải lại và thử lại.',
            'CONCURRENT_PRESCRIPTION_UPDATE',
          );
        }
        throw err;
      }
    });

    return { prescriptions, safetyReport };
  });
};

module.exports = {
  amendWithSafety,
  buildPatientScopeFilter,
  checkSafety,
  create,
  createWithSafety,
  evaluateAppointmentSafety,
  filterLatestPerPatient,
  getAppointment,
  getByAppointment,
  getHistoryByAppointment,
  resolveTargetPatient,
  serialize,
  update,
  updateWithSafety,
};
