const crypto = require('crypto');
const { Appointment, JobLock, MedicalRecord, PatientProfile } = require('../models');
const { AUDIT_ACTIONS, ROLES } = require('../constants/enums');
const ApiError = require('../utils/ApiError');
const auditService = require('./audit.service');
const { clock } = require('./clock.service');
const { resolveTargetPatient } = require('./doctorPrescription.service');
const icd10Catalog = require('../data/icd10Common.json');

const DATE_REGEX = /^\d{4}-\d{2}-\d{2}$/;
const MAX_LAB_ATTACHMENTS = 10;

const isValidIcd10Code = (code) => {
  if (typeof code !== 'string') return false;
  if (code.length === 3) return /^[A-Z]\d{2}$/.test(code);
  if (code.length >= 5 && code.length <= 8 && code[3] === '.') {
    return /^[A-Z]\d{2}$/.test(code.slice(0, 3)) && /^[0-9A-Z]+$/.test(code.slice(4));
  }
  return false;
};

const normalizeFold = (value) =>
  String(value || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/đ/g, 'd')
    .replace(/Đ/g, 'D')
    .toLowerCase()
    .trim();

const numericId = (value) => {
  const id = Number(value);
  if (!Number.isSafeInteger(id) || id < 1) {
    throw new ApiError(400, 'Invalid numeric ID', 'INVALID_ID');
  }
  return id;
};

const isValidCalendarDate = (value) => {
  if (typeof value !== 'string' || !DATE_REGEX.test(value)) return false;
  const parsed = new Date(`${value}T00:00:00Z`);
  return !Number.isNaN(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value;
};

const isSafeAttachmentUrl = (rawUrl) => {
  if (typeof rawUrl !== 'string') return false;
  const trimmed = rawUrl.trim();
  if (!trimmed || trimmed.length > 1000) return false;
  if (trimmed.startsWith('//')) return false;
  if (trimmed.startsWith('/uploads/') || trimmed.startsWith('/api/images/')) return true;
  try {
    const parsed = new URL(trimmed);
    return parsed.protocol === 'https:' || parsed.protocol === 'http:';
  } catch {
    return false;
  }
};

const optionalString = (value, fieldName, maxLen = 500) => {
  if (value === undefined) return undefined;
  if (value === null || value === '') return null;
  if (typeof value !== 'string') {
    throw new ApiError(400, `${fieldName} must be a string`);
  }
  const trimmed = value.trim();
  if (trimmed.length > maxLen) {
    throw new ApiError(400, `${fieldName} must be at most ${maxLen} characters`);
  }
  return trimmed || null;
};

const sanitizeVitals = (raw) => {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {};
  const checkBound = (val, key, min, max) => {
    if (val === undefined || val === null || val === '') return null;
    const num = Number(val);
    if (!Number.isFinite(num) || num < min || num > max) {
      throw new ApiError(400, `${key} must be a number between ${min} and ${max}`);
    }
    return num;
  };
  return {
    bloodPressureSys: checkBound(raw.bloodPressureSys, 'bloodPressureSys', 40, 300),
    bloodPressureDia: checkBound(raw.bloodPressureDia, 'bloodPressureDia', 20, 200),
    heartRate: checkBound(raw.heartRate, 'heartRate', 20, 260),
    temperatureC: checkBound(raw.temperatureC, 'temperatureC', 30, 45),
    respiratoryRate: checkBound(raw.respiratoryRate, 'respiratoryRate', 5, 80),
    spo2: checkBound(raw.spo2, 'spo2', 40, 100),
    weightKg: checkBound(raw.weightKg, 'weightKg', 0.5, 500),
    heightCm: checkBound(raw.heightCm, 'heightCm', 20, 260),
  };
};

const sanitizeSecondaryDiagnoses = (raw) => {
  if (!Array.isArray(raw)) return [];
  if (raw.length > 10) {
    throw new ApiError(400, 'Provide at most 10 secondary diagnoses');
  }
  const result = [];
  for (const item of raw) {
    if (!item || typeof item !== 'object') continue;
    const code = optionalString(item.icd10Code, 'secondaryDiagnoses.icd10Code', 20);
    const normalizedCode = code ? code.toUpperCase() : null;
    if (normalizedCode && !isValidIcd10Code(normalizedCode)) {
      throw new ApiError(400, `Invalid ICD-10 code: ${normalizedCode}`, 'INVALID_ICD10_CODE');
    }
    const name = optionalString(item.icd10Name, 'secondaryDiagnoses.icd10Name', 255) || null;
    const diagnosis = optionalString(item.diagnosis, 'secondaryDiagnoses.diagnosis', 500) || null;
    if (normalizedCode || name || diagnosis) {
      result.push({ icd10Code: normalizedCode, icd10Name: name, diagnosis });
    }
  }
  return result;
};

const sanitizeLabAttachments = (raw, uploadedBy) => {
  if (!Array.isArray(raw)) return [];
  if (raw.length > MAX_LAB_ATTACHMENTS) {
    throw new ApiError(400, `At most ${MAX_LAB_ATTACHMENTS} lab attachments are allowed`);
  }
  const allowedCategories = new Set(['LAB', 'IMAGING', 'REFERRAL', 'OTHER']);
  return raw.map((item, idx) => {
    if (!item || typeof item !== 'object') {
      throw new ApiError(400, `labAttachments[${idx}] must be an object`);
    }
    const title = optionalString(item.title, 'labAttachments.title', 200);
    if (!title) {
      throw new ApiError(400, `labAttachments[${idx}] requires title`);
    }
    const rawUrl = typeof item.url === 'string' ? item.url.trim() : '';
    if (!isSafeAttachmentUrl(rawUrl)) {
      throw new ApiError(
        400,
        `labAttachments[${idx}].url must be a valid http/https URL or relative /uploads/ or /api/images/ path`,
        'INVALID_ATTACHMENT_URL',
      );
    }

    let uploadedAt = clock.now();
    if (item.uploadedAt !== undefined && item.uploadedAt !== null && item.uploadedAt !== '') {
      const parsedDate = new Date(item.uploadedAt);
      if (Number.isNaN(parsedDate.getTime())) {
        throw new ApiError(400, `labAttachments[${idx}].uploadedAt is not a valid date`, 'VALIDATION_ERROR');
      }
      uploadedAt = parsedDate;
    }

    const rawCategory = String(item.category || 'LAB').toUpperCase();
    return {
      title,
      category: allowedCategories.has(rawCategory) ? rawCategory : 'OTHER',
      url: rawUrl,
      fileName: optionalString(item.fileName, 'labAttachments.fileName', 255) || null,
      notes: optionalString(item.notes, 'labAttachments.notes', 500) || null,
      uploadedAt,
      uploadedBy: Number.isSafeInteger(Number(item.uploadedBy)) ? Number(item.uploadedBy) : uploadedBy,
    };
  });
};

const sleep = (ms) => new Promise((resolve) => { setTimeout(resolve, ms); });

/**
 * Shared per-Appointment clinical lock coordinating EMR upsert, post-completion addendum,
 * and appointment completion so an in-flight EMR write cannot overwrite records after COMPLETED.
 */
const withClinicalLock = async (appointmentId, work) => {
  const jobName = `appt-clinical:${appointmentId}`;
  const token = crypto.randomUUID();
  const maxAttempts = 40;
  let acquired = false;

  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    const now = clock.now();
    const expiresAt = new Date(now.getTime() + 15000);
    await JobLock.deleteOne({ jobName, expiresAt: { $lte: now } }).catch(() => {});
    try {
      await JobLock.create({ jobName, lockedBy: token, lockedAt: now, expiresAt });
      acquired = true;
      break;
    } catch (err) {
      if (err && err.code === 11000) {
        if (attempt < maxAttempts) {
          await sleep(25);
          continue;
        }
        throw new ApiError(
          409,
          'Lịch hẹn đang được cập nhật đồng thời, vui lòng thử lại.',
          'CONCURRENT_CLINICAL_UPDATE',
        );
      }
      throw err;
    }
  }

  if (!acquired) {
    throw new ApiError(409, 'Lịch hẹn đang được cập nhật đồng thời, vui lòng thử lại.', 'CONCURRENT_CLINICAL_UPDATE');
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
        'Khóa cập nhật hồ sơ đã hết hạn do xử lý đồng thời, vui lòng tải lại và thử lại.',
        'CONCURRENT_CLINICAL_UPDATE',
      );
    }
  };

  try {
    return await work({ lockToken: token, isLockHeld, assertLockHeld });
  } finally {
    await JobLock.deleteOne({ jobName, lockedBy: token }).catch(() => {});
  }
};

const searchIcd10 = (query = '') => {
  const normalized = normalizeFold(query);
  if (!normalized) return icd10Catalog.slice(0, 30);
  return icd10Catalog
    .filter((entry) => {
      const codeNorm = normalizeFold(entry.code);
      const nameNorm = normalizeFold(entry.nameVi);
      const catNorm = normalizeFold(entry.category);
      return (
        codeNorm.includes(normalized) ||
        nameNorm.includes(normalized) ||
        catNorm.includes(normalized)
      );
    })
    .slice(0, 30);
};

const getAccessibleAppointment = async (actor, appointmentId) => {
  const id = numericId(appointmentId);
  const role = actor?.userType || actor?.role;

  if (role === ROLES.DOCTOR) {
    const appt = await Appointment.findOne({ id, doctorId: actor.id }).lean();
    if (!appt) throw new ApiError(404, 'Appointment not found');
    return { appointment: appt, isPatientView: false };
  }

  if (role === ROLES.PATIENT) {
    const ownedProfiles = await PatientProfile.find({
      ownerId: actor.id,
      isArchived: false,
    }).select('id').lean();
    const ownedProfileIds = ownedProfiles.map((p) => p.id).filter(Boolean);
    const orConds = [{ patientId: actor.id }];
    if (ownedProfileIds.length > 0) {
      orConds.push({ 'patients.id': { $in: ownedProfileIds } });
    }
    const appt = await Appointment.findOne({ id, $or: orConds }).lean();
    if (!appt) throw new ApiError(404, 'Appointment not found');
    return { appointment: appt, isPatientView: true };
  }

  if (role === ROLES.ADMIN) {
    const appt = await Appointment.findOne({ id }).lean();
    if (!appt) throw new ApiError(404, 'Appointment not found');
    return { appointment: appt, isPatientView: false };
  }

  throw new ApiError(403, 'You do not have permission to access medical records', 'FORBIDDEN_ROLE');
};

const serializeRecord = (record, { isPatientView = false } = {}) => {
  const data = {
    id: record.id,
    appointmentId: record.appointmentId,
    patientId: record.patientId,
    patientProfileId: record.patientProfileId ?? null,
    patientIndex: Number.isInteger(record.patientIndex) ? record.patientIndex : 0,
    patientName: record.patientName || null,
    doctorId: record.doctorId,
    chiefComplaint: record.chiefComplaint || null,
    clinicalExamNotes: record.clinicalExamNotes || null,
    diagnosis: record.diagnosis || null,
    icd10Code: record.icd10Code || null,
    icd10Name: record.icd10Name || null,
    secondaryDiagnoses: Array.isArray(record.secondaryDiagnoses) ? record.secondaryDiagnoses : [],
    vitals: record.vitals || {},
    treatmentPlan: record.treatmentPlan || null,
    noPrescriptionNeeded: Boolean(record.noPrescriptionNeeded),
    noPrescriptionReason: record.noPrescriptionReason || null,
    followUpDate: record.followUpDate || null,
    followUpInstructions: record.followUpInstructions || null,
    labAttachments: Array.isArray(record.labAttachments) ? record.labAttachments : [],
    addenda: Array.isArray(record.addenda) ? record.addenda : [],
    version: record.version || 1,
    createdAt: record.createdAt ? new Date(record.createdAt).toISOString() : null,
    updatedAt: record.updatedAt ? new Date(record.updatedAt).toISOString() : null,
  };
  if (!isPatientView) {
    data.internalNotes = record.internalNotes || null;
  }
  return data;
};

const getByAppointment = async (actor, appointmentId, req = null) => {
  const { appointment, isPatientView } = await getAccessibleAppointment(actor, appointmentId);
  const query = MedicalRecord.find({
    appointmentId: appointment.id,
    isCommitted: { $ne: false },
  }).sort({ patientIndex: 1 });
  if (isPatientView) query.select('-internalNotes');
  const records = await query.lean();

  // Audit PHI read without logging clinical contents or internalNotes
  await auditService.recordAudit({
    actor: {
      id: actor.id,
      userId: actor.id,
      role: actor.userType || actor.role,
      email: actor.email,
    },
    action: AUDIT_ACTIONS.VIEW_EMR,
    targetType: 'Appointment',
    targetId: appointment.id,
    summary: `Xem hồ sơ bệnh án lịch hẹn #${appointment.appointmentNo || appointment.id}`,
    changes: {
      after: {
        appointmentId: appointment.id,
        recordCount: records.length,
      },
    },
    req,
  });

  return records.map((rec) => serializeRecord(rec, { isPatientView }));
};

const upsertMedicalRecordDoc = async (
  appointmentId,
  patientIndex,
  {
    setFields = {},
    setOnInsertFields = {},
    pushFields = null,
    requireUnlocked = false,
    writeFenceToken = null,
    stageInsert = false,
    insertCompletedLocked = false,
  } = {},
) => {
  const baseQuery = { appointmentId, patientIndex };
  const updateQuery = requireUnlocked
    ? { ...baseQuery, completedLocked: { $ne: true }, isCommitted: { $ne: false } }
    : { ...baseQuery, isCommitted: { $ne: false } };
  const finalSetFields = writeFenceToken
    ? { ...setFields, writeFenceToken }
    : { ...setFields };
  const updateDoc = { $inc: { version: 1 } };
  if (Object.keys(finalSetFields).length > 0) updateDoc.$set = finalSetFields;
  if (pushFields) updateDoc.$push = pushFields;

  const createDoc = {
    ...setOnInsertFields,
    ...finalSetFields,
    appointmentId,
    patientIndex,
    version: 1,
    completedLocked: Boolean(insertCompletedLocked),
    isCommitted: !stageInsert,
  };
  if (pushFields) {
    for (const [field, entry] of Object.entries(pushFields)) {
      createDoc[field] = [entry];
    }
  }

  for (let attempt = 0; attempt < 2; attempt += 1) {
    const existing = await MedicalRecord.findOne(baseQuery).lean();
    if (existing && existing.isCommitted === false) {
      await MedicalRecord.deleteOne({ _id: existing._id, isCommitted: false });
      continue;
    }
    if (existing) {
      if (requireUnlocked && existing.completedLocked) {
        throw new ApiError(
          409,
          'Hồ sơ bệnh án đã khóa sau khi hoàn tất khám. Vui lòng dùng chức năng bổ sung (addendum).',
          'CONCURRENT_CLINICAL_UPDATE',
        );
      }
      const updated = await MedicalRecord.findOneAndUpdate(updateQuery, updateDoc, {
        new: true,
        runValidators: true,
      }).lean();
      if (!updated) {
        if (requireUnlocked) {
          throw new ApiError(
            409,
            'Hồ sơ bệnh án đã khóa sau khi hoàn tất khám. Vui lòng dùng chức năng bổ sung (addendum).',
            'CONCURRENT_CLINICAL_UPDATE',
          );
        }
        continue;
      }
      return { record: updated, created: false, beforeSnapshot: existing };
    }

    try {
      const created = await MedicalRecord.create(createDoc);
      return { record: created.toObject ? created.toObject() : created, created: true, beforeSnapshot: null };
    } catch (err) {
      if (err && err.code === 11000) {
        const winner = await MedicalRecord.findOne(baseQuery).lean();
        if (winner && winner.isCommitted === false) {
          await MedicalRecord.deleteOne({ _id: winner._id, isCommitted: false });
          continue;
        }
        if (requireUnlocked && winner?.completedLocked) {
          throw new ApiError(
            409,
            'Hồ sơ bệnh án đã khóa sau khi hoàn tất khám. Vui lòng dùng chức năng bổ sung (addendum).',
            'CONCURRENT_CLINICAL_UPDATE',
          );
        }
        const updated = await MedicalRecord.findOneAndUpdate(updateQuery, updateDoc, {
          new: true,
          runValidators: true,
        }).lean();
        if (!updated) {
          if (requireUnlocked) {
            throw new ApiError(
              409,
              'Hồ sơ bệnh án đã khóa sau khi hoàn tất khám. Vui lòng dùng chức năng bổ sung (addendum).',
              'CONCURRENT_CLINICAL_UPDATE',
            );
          }
          continue;
        }
        return { record: updated, created: false, beforeSnapshot: winner || null };
      }
      throw err;
    }
  }

  throw new ApiError(
    409,
    'Hồ sơ bệnh án đang được cập nhật đồng thời, vui lòng tải lại và thử lại.',
    'CONCURRENT_CLINICAL_UPDATE',
  );
};

const rollbackEmrFenceWrite = async (appointmentId, patientIndex, { created, beforeSnapshot, lockToken }) => {
  if (created) {
    await MedicalRecord.deleteOne({
      appointmentId,
      patientIndex,
      writeFenceToken: lockToken,
      isCommitted: false,
    }).catch(() => {});
    return;
  }
  if (beforeSnapshot) {
    const restore = { ...beforeSnapshot };
    delete restore._id;
    delete restore.id;
    delete restore.createdAt;
    delete restore.updatedAt;
    delete restore.__v;
    delete restore.completedLocked;
    delete restore.addenda;
    restore.writeFenceToken = beforeSnapshot.writeFenceToken ?? null;
    // Match writeFenceToken even if completeAppointment already flipped completedLocked=true
    // or addAddendum appended addenda, restoring original clinical content without clobbering either.
    await MedicalRecord.updateOne(
      { appointmentId, patientIndex, writeFenceToken: lockToken },
      { $set: restore },
    ).catch(() => {});
  }
};

/**
 * Shared inline consultation-without-prescription save (invoked inside withClinicalLock
 * by completeAppointment when noPrescriptionNeeded: true). Validates inputs and records EMR_UPSERT.
 */
const saveInlineConsultationRecord = async (doctor, appointment, payload = {}, req = null, lockCtx = null) => {
  const target = resolveTargetPatient(appointment, {
    patientIndex: payload.patientIndex,
    patientProfileId: payload.patientProfileId,
  });
  const reasonText = optionalString(payload.noPrescriptionReason, 'noPrescriptionReason', 500);
  const diagnosisText = optionalString(payload.diagnosis, 'diagnosis', 500);

  const existing = await MedicalRecord.findOne({
    appointmentId: appointment.id,
    patientIndex: target.patientIndex,
    isCommitted: { $ne: false },
  }).lean();

  if (lockCtx?.assertLockHeld) await lockCtx.assertLockHeld();

  const setFields = {
    patientId: appointment.patientId,
    patientProfileId: target.patientProfileId,
    patientName: target.patientName,
    doctorId: doctor.id,
    noPrescriptionNeeded: true,
    noPrescriptionReason: reasonText || 'Khám tư vấn, không chỉ định thuốc',
  };
  if (diagnosisText) setFields.diagnosis = diagnosisText;

  const { record: saved } = await upsertMedicalRecordDoc(appointment.id, target.patientIndex, {
    setFields,
    requireUnlocked: true,
    writeFenceToken: lockCtx?.lockToken || null,
  });

  await auditService.recordAudit({
    actor: {
      id: doctor.id,
      userId: doctor.id,
      role: doctor.userType || doctor.role || ROLES.DOCTOR,
      email: doctor.email,
    },
    action: AUDIT_ACTIONS.EMR_UPSERT,
    targetType: 'Appointment',
    targetId: appointment.id,
    summary: `${existing ? 'Cập nhật' : 'Tạo'} hồ sơ khám tư vấn không kê thuốc lịch hẹn #${appointment.appointmentNo || appointment.id} (bệnh nhân #${target.patientIndex}, v${saved.version})`,
    changes: {
      after: {
        appointmentId: appointment.id,
        medicalRecordId: saved.id,
        patientIndex: target.patientIndex,
        version: saved.version,
        hasDiagnosis: Boolean(saved.diagnosis),
        icd10Code: saved.icd10Code || null,
        noPrescriptionNeeded: true,
      },
    },
    req,
  });

  return serializeRecord(saved, { isPatientView: false });
};

const upsertRecord = async (doctor, appointmentId, payload = {}, req = null) => {
  const id = numericId(appointmentId);
  return withClinicalLock(id, async ({ lockToken, isLockHeld, assertLockHeld }) => {
    const appointment = await Appointment.findOne({ id, doctorId: doctor.id }).lean();
    if (!appointment) throw new ApiError(404, 'Appointment not found');
    if (appointment.status !== 'IN_PROGRESS') {
      throw new ApiError(409, 'Medical records can only be edited while the appointment is IN_PROGRESS. Use addendum for COMPLETED visits.');
    }

    const target = resolveTargetPatient(appointment, {
      patientIndex: payload.patientIndex,
      patientProfileId: payload.patientProfileId,
    });

    const icd10CodeRaw = optionalString(payload.icd10Code, 'icd10Code', 20);
    const icd10Code = icd10CodeRaw ? icd10CodeRaw.toUpperCase() : null;
    if (icd10Code && !isValidIcd10Code(icd10Code)) {
      throw new ApiError(400, `Invalid ICD-10 code: ${icd10Code}`, 'INVALID_ICD10_CODE');
    }

    const matchedIcd = icd10Code ? icd10Catalog.find((e) => e.code === icd10Code) : null;
    const icd10Name =
      optionalString(payload.icd10Name, 'icd10Name', 255) ||
      (matchedIcd ? matchedIcd.nameVi : null);

    const followUpDateRaw = optionalString(payload.followUpDate, 'followUpDate', 20);
    if (followUpDateRaw && !isValidCalendarDate(followUpDateRaw)) {
      throw new ApiError(400, 'followUpDate must be a valid YYYY-MM-DD date');
    }

    const updateFields = {
      patientId: appointment.patientId,
      patientProfileId: target.patientProfileId,
      patientName: target.patientName,
      doctorId: doctor.id,
    };

    const assignIfDefined = (key, maxLen) => {
      const val = optionalString(payload[key], key, maxLen);
      if (val !== undefined) updateFields[key] = val;
    };
    assignIfDefined('chiefComplaint', 1000);
    assignIfDefined('clinicalExamNotes', 3000);
    assignIfDefined('internalNotes', 2000);
    assignIfDefined('diagnosis', 500);
    assignIfDefined('treatmentPlan', 2000);
    assignIfDefined('noPrescriptionReason', 500);
    assignIfDefined('followUpInstructions', 500);

    if (icd10CodeRaw !== undefined) {
      updateFields.icd10Code = icd10Code;
      updateFields.icd10Name = icd10Name;
    }
    if (followUpDateRaw !== undefined) {
      updateFields.followUpDate = followUpDateRaw;
    }
    if (payload.secondaryDiagnoses !== undefined) {
      updateFields.secondaryDiagnoses = sanitizeSecondaryDiagnoses(payload.secondaryDiagnoses);
    }
    if (payload.vitals !== undefined) {
      updateFields.vitals = sanitizeVitals(payload.vitals);
    }
    if (payload.noPrescriptionNeeded !== undefined) {
      updateFields.noPrescriptionNeeded = Boolean(payload.noPrescriptionNeeded);
    }
    if (payload.labAttachments !== undefined) {
      updateFields.labAttachments = sanitizeLabAttachments(payload.labAttachments, doctor.id);
    }

    const existing = await MedicalRecord.findOne({
      appointmentId: appointment.id,
      patientIndex: target.patientIndex,
      isCommitted: { $ne: false },
    }).lean();

    await assertLockHeld();
    const stillInProgress = await Appointment.exists({ id: appointment.id, status: 'IN_PROGRESS' });
    if (!stillInProgress) {
      throw new ApiError(
        409,
        'Medical records can only be edited while the appointment is IN_PROGRESS. Use addendum for COMPLETED visits.',
        'CONCURRENT_CLINICAL_UPDATE',
      );
    }

    const writeResult = await upsertMedicalRecordDoc(appointment.id, target.patientIndex, {
      setFields: updateFields,
      requireUnlocked: true,
      writeFenceToken: lockToken,
      stageInsert: true,
    });
    let saved = writeResult.record;

    // Post-write fence check: if the lock expired or appointment completed mid-write, roll back immediately
    const fenceValid = (await isLockHeld()) && Boolean(await Appointment.exists({ id: appointment.id, status: 'IN_PROGRESS' }));
    if (!fenceValid) {
      await rollbackEmrFenceWrite(appointment.id, target.patientIndex, {
        created: writeResult.created,
        beforeSnapshot: writeResult.beforeSnapshot,
        lockToken,
      });
      throw new ApiError(
        409,
        'Lịch hẹn đã hoàn tất hoặc khóa cập nhật hết hạn khi đang lưu hồ sơ. Vui lòng dùng addendum.',
        'CONCURRENT_CLINICAL_UPDATE',
      );
    }

    if (writeResult.created) {
      const promoted = await MedicalRecord.findOneAndUpdate(
        {
          appointmentId: appointment.id,
          patientIndex: target.patientIndex,
          writeFenceToken: lockToken,
          isCommitted: false,
          completedLocked: { $ne: true },
        },
        { $set: { isCommitted: true } },
        { new: true },
      ).lean();
      if (!promoted) {
        await MedicalRecord.deleteOne({
          appointmentId: appointment.id,
          patientIndex: target.patientIndex,
          writeFenceToken: lockToken,
          isCommitted: false,
        }).catch(() => {});
        throw new ApiError(
          409,
          'Lịch hẹn đã hoàn tất hoặc khóa cập nhật hết hạn khi đang lưu hồ sơ. Vui lòng dùng addendum.',
          'CONCURRENT_CLINICAL_UPDATE',
        );
      }
      saved = promoted;
    }

    await auditService.recordAudit({
      actor: {
        id: doctor.id,
        userId: doctor.id,
        role: doctor.userType || doctor.role || ROLES.DOCTOR,
        email: doctor.email,
      },
      action: AUDIT_ACTIONS.EMR_UPSERT,
      targetType: 'Appointment',
      targetId: appointment.id,
      summary: `${existing ? 'Cập nhật' : 'Tạo'} hồ sơ bệnh án lịch hẹn #${appointment.appointmentNo || appointment.id} (bệnh nhân #${target.patientIndex}, v${saved.version})`,
      changes: {
        after: {
          appointmentId: appointment.id,
          medicalRecordId: saved.id,
          patientIndex: target.patientIndex,
          version: saved.version,
          hasDiagnosis: Boolean(saved.diagnosis),
          icd10Code: saved.icd10Code || null,
          noPrescriptionNeeded: Boolean(saved.noPrescriptionNeeded),
        },
      },
      req,
    });

    return serializeRecord(saved, { isPatientView: false });
  });
};

const addAddendum = async (doctor, appointmentId, payload = {}, req = null) => {
  const id = numericId(appointmentId);
  return withClinicalLock(id, async ({ assertLockHeld }) => {
    const appointment = await Appointment.findOne({ id, doctorId: doctor.id }).lean();
    if (!appointment) throw new ApiError(404, 'Appointment not found');
    if (appointment.status !== 'COMPLETED') {
      throw new ApiError(409, 'Addenda can only be added to COMPLETED appointments');
    }

    const reason = optionalString(payload.reason, 'reason', 500);
    const content = optionalString(payload.content, 'content', 2000);
    if (!reason || reason.length < 5) {
      throw new ApiError(400, 'Addendum reason must be at least 5 characters', 'ADDENDUM_REASON_REQUIRED');
    }
    if (!content || content.length < 5) {
      throw new ApiError(400, 'Addendum content must be at least 5 characters', 'ADDENDUM_CONTENT_REQUIRED');
    }

    const diagnosisUpdate = optionalString(payload.diagnosisUpdate, 'diagnosisUpdate', 500) || null;
    const followUpDateUpdate = optionalString(payload.followUpDateUpdate, 'followUpDateUpdate', 20) || null;
    if (followUpDateUpdate && !isValidCalendarDate(followUpDateUpdate)) {
      throw new ApiError(400, 'followUpDateUpdate must be a valid YYYY-MM-DD date');
    }

    const target = resolveTargetPatient(appointment, {
      patientIndex: payload.patientIndex,
      patientProfileId: payload.patientProfileId,
    });

    const addendumEntry = {
      reason,
      content,
      diagnosisUpdate,
      followUpDateUpdate,
      addedBy: doctor.id,
      addedByName: doctor.fullName || null,
      addedAt: clock.now(),
    };

    await assertLockHeld();
    await MedicalRecord.deleteMany({
      appointmentId: appointment.id,
      patientIndex: target.patientIndex,
      isCommitted: false,
    });
    const { record: saved } = await upsertMedicalRecordDoc(appointment.id, target.patientIndex, {
      pushFields: { addenda: addendumEntry },
      setOnInsertFields: {
        patientId: appointment.patientId,
        patientProfileId: target.patientProfileId,
        patientName: target.patientName,
        doctorId: doctor.id,
      },
      requireUnlocked: false,
      writeFenceToken: null,
      stageInsert: false,
      insertCompletedLocked: true,
    });

    await auditService.recordAudit({
      actor: {
        id: doctor.id,
        userId: doctor.id,
        role: doctor.userType || doctor.role || ROLES.DOCTOR,
        email: doctor.email,
      },
      action: AUDIT_ACTIONS.EMR_ADDENDUM,
      targetType: 'Appointment',
      targetId: appointment.id,
      reason,
      summary: `Bổ sung hồ sơ bệnh án (addendum) cho lịch hẹn #${appointment.appointmentNo || appointment.id} (bệnh nhân #${target.patientIndex})`,
      changes: {
        after: {
          appointmentId: appointment.id,
          medicalRecordId: saved.id,
          patientIndex: target.patientIndex,
          version: saved.version,
          addendumCount: saved.addenda?.length || 0,
        },
      },
      req,
    });

    return serializeRecord(saved, { isPatientView: false });
  });
};

module.exports = {
  addAddendum,
  getAccessibleAppointment,
  getByAppointment,
  saveInlineConsultationRecord,
  searchIcd10,
  serializeRecord,
  upsertMedicalRecordDoc,
  upsertRecord,
  withClinicalLock,
};
