const {
  Appointment,
  Prescription,
  PatientProfile,
  MedicalRecord,
  User,
} = require('../models');
const {
  ROLES,
  AUDIT_ACTIONS,
} = require('../constants/enums');
const ApiError = require('../utils/ApiError');
const auditService = require('./audit.service');
const {
  buildPatientScopeFilter,
  filterLatestPerPatient,
  reconcilePendingPrescriptionsForAppointment,
  resolveTargetPatient,
} = require('./doctorPrescription.service');
const { reconcilePendingEmrForAppointment } = require('./emr.service');

const isPresent = (val) => val !== undefined && val !== null && String(val).trim() !== '';

class PatientPrescriptionService {
  /**
   * UC-PAT-11 + Issue #58: Bệnh nhân xem đơn thuốc theo lịch hẹn (đa bệnh nhân, trường có cấu trúc TT 52, phiên bản bất biến)
   * Endpoint: GET /prescriptions/by-appointment/:appointmentId?version=...&patientIndex=...&patientProfileId=...
   */
  async getPrescriptionByAppointment(actor, appointmentId, query = {}, req = null) {
    if (!actor || (actor.role !== ROLES.PATIENT && actor.userType !== ROLES.PATIENT)) {
      throw new ApiError(403, 'Chỉ bệnh nhân mới có quyền xem đơn thuốc cá nhân', 'FORBIDDEN_ROLE');
    }

    const numUserId = Number(actor.id || actor.userId);
    if (!Number.isSafeInteger(numUserId) || numUserId <= 0) {
      throw new ApiError(401, 'Thông tin người dùng không hợp lệ', 'INVALID_USER_ID');
    }

    const numApptId = Number(appointmentId);
    const appointmentIdentifierFilter = Number.isSafeInteger(numApptId) && numApptId > 0
      ? { id: numApptId }
      : { appointmentNo: String(appointmentId).trim() };

    const ownedProfiles = await PatientProfile.find({
      ownerId: numUserId,
      isArchived: false,
    }).select('id').lean();
    const ownedProfileIds = ownedProfiles.map((p) => p.id).filter(Boolean);

    const ownershipOrConditions = [{ patientId: numUserId }];
    if (ownedProfileIds.length > 0) {
      ownershipOrConditions.push({ 'patients.id': { $in: ownedProfileIds } });
    }

    const appointment = await Appointment.findOne({
      ...appointmentIdentifierFilter,
      $or: ownershipOrConditions,
    }).lean();
    if (!appointment) {
      throw new ApiError(404, 'Không tìm thấy lịch hẹn hoặc lịch hẹn không thuộc về bạn', 'APPOINTMENT_NOT_FOUND');
    }

    await Promise.all([
      reconcilePendingPrescriptionsForAppointment(appointment),
      reconcilePendingEmrForAppointment(appointment),
    ]);

    const hasPatientFilter = isPresent(query?.patientIndex) || isPresent(query?.patientProfileId);
    const prescriptionFilter = { appointmentId: appointment.id, isCommitted: { $ne: false } };
    if (hasPatientFilter) {
      const target = resolveTargetPatient(appointment, query);
      Object.assign(prescriptionFilter, buildPatientScopeFilter(appointment.id, target.patientIndex));
    }

    const requestedVersion = isPresent(query?.version) ? Number(query.version) : null;
    if (requestedVersion !== null && (!Number.isSafeInteger(requestedVersion) || requestedVersion < 1)) {
      throw new ApiError(400, 'Phiên bản đơn thuốc không hợp lệ', 'INVALID_VERSION');
    }

    const allRows = await Prescription.find(prescriptionFilter)
      .sort({ patientIndex: 1, version: -1, id: 1 })
      .lean();

    const availableVersions = Array.from(
      new Set(allRows.map((p) => p.version || 1)),
    ).sort((a, b) => b - a);

    let matchedPrescriptions;
    let targetVersion = requestedVersion;
    if (requestedVersion !== null) {
      matchedPrescriptions = allRows.filter((p) => (p.version || 1) === requestedVersion);
    } else if (hasPatientFilter) {
      matchedPrescriptions = filterLatestPerPatient(allRows);
      targetVersion = matchedPrescriptions[0]?.version || 1;
    } else {
      matchedPrescriptions = filterLatestPerPatient(allRows);
      targetVersion = matchedPrescriptions.reduce((max, p) => Math.max(max, p.version || 1), 1);
    }

    let doctorInfo = null;
    if (appointment.doctorId) {
      const doctor = await User.findOne({ id: appointment.doctorId })
        .select('id fullName degree practiceLicenseNo signatureLabel')
        .lean();
      if (doctor) {
        doctorInfo = {
          id: doctor.id,
          fullName: doctor.fullName,
          degree: doctor.degree || null,
          practiceLicenseNo: doctor.practiceLicenseNo || null,
          signatureLabel: doctor.signatureLabel || null,
        };
      }
    }

    const medicines = matchedPrescriptions.map((p) => {
      const pIdx = Number.isInteger(p.patientIndex) ? p.patientIndex : 0;
      return {
        id: p.id,
        appointmentId: appointment.id,
        patientIndex: pIdx,
        patientProfileId: p.patientProfileId ?? null,
        patientName: p.patientName || appointment.patients?.[pIdx]?.fullName || null,
        medicineName: p.medicineName,
        dosage: p.dosage || null,
        duration: p.duration || null,
        instructions: p.instructions || null,
        strength: p.strength || null,
        dosageForm: p.dosageForm || null,
        dose: p.dose || null,
        frequency: p.frequency || null,
        durationDays: p.durationDays ?? null,
        route: p.route || 'Uống',
        activeIngredient: p.activeIngredient || null,
        quantity: p.quantity || null,
        version: p.version || 1,
        isLatest: p.isLatest !== false,
        isAmendment: Boolean(p.isAmendment),
        amendmentReason: p.amendmentReason || null,
        createdAt: p.createdAt ? new Date(p.createdAt).toISOString() : null,
      };
    });

    // Patient-safe medical records (strictly strips internalNotes)
    const rawRecords = await MedicalRecord.find({
      appointmentId: appointment.id,
      isCommitted: { $ne: false },
    })
      .sort({ patientIndex: 1 })
      .select('-internalNotes -pendingWrite -writeFenceToken')
      .lean();
    const medicalRecords = rawRecords.map((rec) => ({
      id: rec.id,
      patientIndex: rec.patientIndex ?? 0,
      patientProfileId: rec.patientProfileId ?? null,
      patientName: rec.patientName || null,
      diagnosis: rec.diagnosis || null,
      icd10Code: rec.icd10Code || null,
      icd10Name: rec.icd10Name || null,
      secondaryDiagnoses: Array.isArray(rec.secondaryDiagnoses) ? rec.secondaryDiagnoses : [],
      vitals: rec.vitals || {},
      treatmentPlan: rec.treatmentPlan || null,
      noPrescriptionNeeded: Boolean(rec.noPrescriptionNeeded),
      noPrescriptionReason: rec.noPrescriptionReason || null,
      followUpDate: rec.followUpDate || null,
      followUpInstructions: rec.followUpInstructions || null,
      labAttachments: Array.isArray(rec.labAttachments) ? rec.labAttachments : [],
      addenda: Array.isArray(rec.addenda) ? rec.addenda : [],
      version: rec.version || 1,
    }));

    // 6. Ghi Audit Log VIEW_PRESCRIPTION (TUYỆT ĐỐI không log nội dung đơn thuốc)
    await auditService.log({
      actor: {
        userId: numUserId,
        role: actor.role || actor.userType,
        email: actor.email,
      },
      action: AUDIT_ACTIONS.VIEW_PRESCRIPTION,
      resource: {
        type: 'Appointment',
        id: appointment.id,
      },
      reason: `Bệnh nhân #${numUserId} xem đơn thuốc của lịch hẹn #${appointment.id}`,
      changes: {
        appointmentId: appointment.id,
        version: targetVersion || 1,
        count: medicines.length,
      },
      req,
    });

    return {
      appointmentId: appointment.id,
      appointmentNo: appointment.appointmentNo,
      appointmentStatus: appointment.status,
      doctor: doctorInfo,
      version: targetVersion || 1,
      availableVersions,
      prescribedAt: medicines[0]?.createdAt || appointment.updatedAt || appointment.createdAt,
      medicines,
      medicalRecords,
      data: medicines,
    };
  }
}

const patientPrescriptionService = new PatientPrescriptionService();
module.exports = {
  patientPrescriptionService,
  PatientPrescriptionService,
};
