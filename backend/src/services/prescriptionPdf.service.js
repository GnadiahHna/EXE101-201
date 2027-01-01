const { MedicalRecord, Prescription, User } = require('../models');
const { configService } = require('../config/config.service');
const { AUDIT_ACTIONS, ROLES } = require('../constants/enums');
const ApiError = require('../utils/ApiError');
const { buildPrescriptionPdfBuffer } = require('../utils/prescriptionPdf');
const auditService = require('./audit.service');
const {
  buildPatientScopeFilter,
  filterLatestPerPatient,
  reconcilePendingPrescriptionsForAppointment,
  resolveTargetPatient,
  serialize,
} = require('./doctorPrescription.service');
const {
  getAccessibleAppointment,
  reconcilePendingEmrForAppointment,
} = require('./emr.service');

const isPresent = (val) => val !== undefined && val !== null && String(val).trim() !== '';

const getPrintData = async (actor, appointmentId, query = {}, req = null, opts = {}) => {
  const { appointment, isPatientView } = await getAccessibleAppointment(actor, appointmentId);
  const target = resolveTargetPatient(appointment, {
    patientIndex: query.patientIndex,
    patientProfileId: query.patientProfileId,
  });

  await Promise.all([
    reconcilePendingPrescriptionsForAppointment(appointment, target.patientIndex),
    reconcilePendingEmrForAppointment(appointment, target.patientIndex),
  ]);

  const patientScope = {
    ...buildPatientScopeFilter(appointment.id, target.patientIndex),
    isCommitted: { $ne: false },
  };
  const allRows = await Prescription.find(patientScope)
    .sort({ version: -1, id: 1 })
    .lean();

  const availableVersions = Array.from(
    new Set(allRows.map((row) => row.version || 1)),
  ).sort((a, b) => b - a);

  let selectedRows;
  let version = 1;
  if (isPresent(query.version)) {
    const requestedVersion = Number(query.version);
    if (!Number.isSafeInteger(requestedVersion) || requestedVersion < 1) {
      throw new ApiError(400, 'Invalid prescription version', 'INVALID_VERSION');
    }
    selectedRows = allRows.filter((row) => (row.version || 1) === requestedVersion);
    version = requestedVersion;
  } else {
    selectedRows = filterLatestPerPatient(allRows);
    version = selectedRows[0]?.version || 1;
  }

  const [doctor, emrDoc] = await Promise.all([
    appointment.doctorId
      ? User.findOne({ id: appointment.doctorId })
        .select('id fullName degree practiceLicenseNo signatureLabel')
        .lean()
      : null,
    MedicalRecord.findOne({
      appointmentId: appointment.id,
      patientIndex: target.patientIndex,
      isCommitted: { $ne: false },
    })
      .select(isPatientView ? '-internalNotes -pendingWrite -writeFenceToken' : '-pendingWrite -writeFenceToken')
      .lean(),
  ]);

  const patients = Array.isArray(appointment.patients) ? appointment.patients : [];
  const targetPatient = patients[target.patientIndex] || null;
  let ownerUser = null;
  if (!targetPatient && appointment.patientId) {
    ownerUser = await User.findOne({ id: appointment.patientId })
      .select('fullName gender phoneNumber')
      .lean();
  }

  const serializedMeds = serialize(selectedRows);
  const firstMed = serializedMeds[0] || null;

  if (isPatientView && !opts.skipAudit) {
    await auditService.recordAudit({
      actor: {
        id: actor.id,
        userId: actor.id,
        role: actor.userType || actor.role || ROLES.PATIENT,
        email: actor.email,
      },
      action: AUDIT_ACTIONS.VIEW_PRESCRIPTION,
      targetType: 'Appointment',
      targetId: appointment.id,
      summary: `Bệnh nhân xem bản in đơn thuốc lịch hẹn #${appointment.appointmentNo || appointment.id}`,
      changes: {
        after: {
          appointmentId: appointment.id,
          patientIndex: target.patientIndex,
          version,
          count: serializedMeds.length,
        },
      },
      req,
    });
  }

  return {
    clinic: {
      name: configService.clinicName,
      address: configService.clinicAddress,
      hotline: configService.clinicHotline,
    },
    appointmentId: appointment.id,
    appointmentNo: appointment.appointmentNo,
    appointmentDate: appointment.appointmentDate,
    appointmentTime: appointment.appointmentTime,
    appointmentStatus: appointment.status,
    reason: appointment.reason || null,
    patientIndex: target.patientIndex,
    patientProfileId: target.patientProfileId,
    patient: {
      fullName: targetPatient?.fullName || ownerUser?.fullName || 'N/A',
      gender: targetPatient?.gender || ownerUser?.gender || 'Other',
      dob: targetPatient?.dob || null,
      phoneNumber: targetPatient?.phoneNumber || ownerUser?.phoneNumber || null,
      relationship: targetPatient?.relationship || null,
    },
    patients: patients.map((p, idx) => ({
      patientIndex: idx,
      patientProfileId: Number.isSafeInteger(Number(p?.id)) ? Number(p.id) : null,
      fullName: p?.fullName || `Bệnh nhân #${idx + 1}`,
      relationship: p?.relationship || null,
    })),
    doctor: {
      id: doctor?.id || appointment.doctorId || null,
      fullName: doctor?.fullName || 'Bác sĩ',
      degree: doctor?.degree || null,
      practiceLicenseNo: doctor?.practiceLicenseNo || null,
      signatureLabel: doctor?.signatureLabel || null,
    },
    emr: emrDoc
      ? {
        diagnosis: emrDoc.diagnosis || null,
        icd10Code: emrDoc.icd10Code || null,
        icd10Name: emrDoc.icd10Name || null,
        secondaryDiagnoses: Array.isArray(emrDoc.secondaryDiagnoses) ? emrDoc.secondaryDiagnoses : [],
        vitals: emrDoc.vitals || {},
        treatmentPlan: emrDoc.treatmentPlan || null,
        noPrescriptionNeeded: Boolean(emrDoc.noPrescriptionNeeded),
        noPrescriptionReason: emrDoc.noPrescriptionReason || null,
        followUpDate: emrDoc.followUpDate || null,
        followUpInstructions: emrDoc.followUpInstructions || null,
        addenda: Array.isArray(emrDoc.addenda) ? emrDoc.addenda : [],
      }
      : null,
    version,
    availableVersions,
    isAmendment: Boolean(firstMed?.isAmendment),
    amendmentReason: firstMed?.amendmentReason || null,
    prescribedAt: firstMed?.createdAt || appointment.actualEndTime || appointment.updatedAt || appointment.createdAt,
    medicines: serializedMeds,
  };
};

const getHistory = async (actor, appointmentId, query = {}, req = null) => {
  const { appointment, isPatientView } = await getAccessibleAppointment(actor, appointmentId);
  const hasPatientFilter = isPresent(query.patientIndex) || isPresent(query.patientProfileId);
  const target = hasPatientFilter ? resolveTargetPatient(appointment, query) : null;
  await reconcilePendingPrescriptionsForAppointment(appointment, target?.patientIndex ?? null);
  const filter = { appointmentId: appointment.id, isCommitted: { $ne: false } };
  if (target) {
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
        patientName: row.patientName || appointment.patients?.[pIdx]?.fullName || null,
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

  const maxByPatient = new Map();
  for (const group of grouped.values()) {
    const cur = maxByPatient.get(group.patientIndex) ?? 0;
    if (group.version > cur) maxByPatient.set(group.patientIndex, group.version);
  }
  const versions = Array.from(grouped.values())
    .map((group) => ({
      ...group,
      isLatest: group.isLatest && group.version === maxByPatient.get(group.patientIndex),
    }))
    .sort((a, b) => (a.patientIndex !== b.patientIndex ? a.patientIndex - b.patientIndex : b.version - a.version));

  if (isPatientView) {
    await auditService.recordAudit({
      actor: {
        id: actor.id,
        userId: actor.id,
        role: actor.userType || actor.role || ROLES.PATIENT,
        email: actor.email,
      },
      action: AUDIT_ACTIONS.VIEW_PRESCRIPTION,
      targetType: 'Appointment',
      targetId: appointment.id,
      summary: `Bệnh nhân xem lịch sử phiên bản đơn thuốc lịch hẹn #${appointment.appointmentNo || appointment.id}`,
      changes: { after: { appointmentId: appointment.id, versionGroups: versions.length } },
      req,
    });
  }

  return versions;
};

const exportPdf = async (actor, appointmentId, query = {}, req = null) => {
  const printData = await getPrintData(actor, appointmentId, query, null, { skipAudit: true });
  if (!printData.medicines || printData.medicines.length === 0) {
    throw new ApiError(404, 'Prescription not found for the requested patient/version', 'PRESCRIPTION_NOT_FOUND');
  }

  const buffer = buildPrescriptionPdfBuffer(printData);
  const safeApptNo = String(printData.appointmentNo || printData.appointmentId)
    .replace(/[^A-Za-z0-9_-]/g, '')
    .slice(0, 40) || String(printData.appointmentId);
  const fileName = `don-thuoc-${safeApptNo}-p${printData.patientIndex}-v${printData.version}.pdf`;

  await auditService.recordAudit({
    actor: {
      id: actor.id,
      userId: actor.id,
      role: actor.userType || actor.role,
      email: actor.email,
    },
    action: AUDIT_ACTIONS.PRESCRIPTION_PDF_EXPORT,
    targetType: 'Appointment',
    targetId: printData.appointmentId,
    summary: `Xuất PDF đơn thuốc lịch hẹn #${printData.appointmentNo || printData.appointmentId} (p${printData.patientIndex}, v${printData.version})`,
    changes: {
      after: {
        appointmentId: printData.appointmentId,
        patientIndex: printData.patientIndex,
        version: printData.version,
        itemCount: printData.medicines.length,
      },
    },
    req,
  });

  return { buffer, fileName, version: printData.version };
};

module.exports = {
  exportPdf,
  getHistory,
  getPrintData,
};
