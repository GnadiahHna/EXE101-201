const { requireInPerson } = require('./appointmentMode');
const { Appointment, DoctorShift, User, Specialty } = require('../models');
const { ROLES, APPOINTMENT_STATUSES, AUDIT_ACTIONS } = require('../constants/enums');
const { appointmentStateService } = require('./appointmentState.service');
const auditService = require('./audit.service');
const { clock } = require('./clock.service');
const env = require('../config/env');
const ApiError = require('../utils/ApiError');
const { parseClinicDateTimeToUtc } = require('../utils/timezone');
const {
  CHECKIN_QR_TTL_SECONDS,
  signCheckinToken,
  verifyCheckinToken,
} = require('./checkinQrToken.service');

const QR_ALLOWED_STATUSES = [
  APPOINTMENT_STATUSES.CONFIRMED,
  APPOINTMENT_STATUSES.CHECKED_IN,
];

const MANUAL_ALLOWED_STATUSES = [
  APPOINTMENT_STATUSES.CONFIRMED,
  APPOINTMENT_STATUSES.CHECKED_IN,
  APPOINTMENT_STATUSES.IN_PROGRESS,
];

const VALID_VERIFICATION_TYPES = ['PHONE_LAST4', 'ID_CARD', 'OTHER'];

function buildAppointmentQuery(identifier) {
  if (identifier === null || identifier === undefined || String(identifier).trim() === '') {
    throw ApiError.badRequest('Mã lịch hẹn không được để trống', 'INVALID_APPOINTMENT_ID');
  }

  const str = String(identifier).trim();
  const conditions = [];
  const num = Number(str);

  if (Number.isSafeInteger(num) && num > 0 && /^(0|[1-9][0-9]*)$/.test(str)) {
    conditions.push({ id: num });
  }
  if (str.length === 24 && /^[0-9a-fA-F]{24}$/.test(str)) {
    conditions.push({ _id: str });
  }
  conditions.push({ appointmentNo: str });

  return conditions.length === 1 ? conditions[0] : { $or: conditions };
}

function parseTimeToMinutes(timeStr) {
  if (!timeStr || typeof timeStr !== 'string') return 0;
  const [hh, mm] = timeStr.split(':').map(Number);
  return (hh || 0) * 60 + (mm || 0);
}

function formatDateVi(dateStr) {
  const parts = typeof dateStr === 'string' ? dateStr.split('-') : [];
  if (parts.length !== 3) return dateStr || '';
  return `${parts[2]}/${parts[1]}/${parts[0]}`;
}

function formatTimeHHMM(dateValue) {
  if (!dateValue) return '';
  const dt = dateValue instanceof Date ? dateValue : new Date(dateValue);
  if (Number.isNaN(dt.getTime())) return '';
  return new Intl.DateTimeFormat('vi-VN', {
    timeZone: env.clinicTimeZone || 'Asia/Ho_Chi_Minh',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  }).format(dt);
}

function parsePatientIndex(rawIndex, patients) {
  let index;
  if (typeof rawIndex === 'number') {
    if (!Number.isSafeInteger(rawIndex) || rawIndex < 0) {
      throw ApiError.badRequest('Chỉ số người khám không hợp lệ', 'INVALID_PATIENT_INDEX');
    }
    index = rawIndex;
  } else if (typeof rawIndex === 'string') {
    const trimmed = rawIndex.trim();
    if (!/^(0|[1-9][0-9]*)$/.test(trimmed)) {
      throw ApiError.badRequest('Chỉ số người khám không hợp lệ', 'INVALID_PATIENT_INDEX');
    }
    index = Number(trimmed);
    if (!Number.isSafeInteger(index) || index < 0) {
      throw ApiError.badRequest('Chỉ số người khám không hợp lệ', 'INVALID_PATIENT_INDEX');
    }
  } else {
    throw ApiError.badRequest('Chỉ số người khám không hợp lệ', 'INVALID_PATIENT_INDEX');
  }

  const list = Array.isArray(patients) ? patients : [];
  if (list.length === 0) {
    if (index !== 0) {
      throw ApiError.badRequest(
        'Chỉ số người khám vượt quá danh sách lịch hẹn',
        'INVALID_PATIENT_INDEX',
      );
    }
    return 0;
  }

  if (index >= list.length) {
    throw ApiError.badRequest(
      'Chỉ số người khám vượt quá danh sách lịch hẹn',
      'INVALID_PATIENT_INDEX',
    );
  }

  return index;
}

function getPatientCheckinState(appointment, patientIndex) {
  const list = Array.isArray(appointment.patients) ? appointment.patients : [];
  if (list.length === 0) {
    return {
      isLegacyEmpty: true,
      checkedInAt: appointment.checkedIn ? (appointment.checkedInAt || clock.now()) : null,
      checkInMethod: null,
      patient: null,
    };
  }
  const target = list.at(patientIndex) || null;
  return {
    isLegacyEmpty: false,
    checkedInAt: target?.checkedInAt || null,
    checkInMethod: target?.checkInMethod || null,
    patient: target,
  };
}

function validateClinicDate(appointment) {
  const todayClinic = clock.today();
  if (appointment.appointmentDate > todayClinic) {
    throw ApiError.conflict(
      `Mã QR chỉ mở vào ngày khám ${formatDateVi(appointment.appointmentDate)}`,
      'CHECKIN_NOT_YET_OPEN',
    );
  }
  if (appointment.appointmentDate < todayClinic) {
    throw ApiError.conflict(
      `Lịch hẹn ngày ${formatDateVi(appointment.appointmentDate)} đã qua. Cửa sổ check-in đã đóng`,
      'CHECKIN_WINDOW_CLOSED',
    );
  }
}

async function validateShiftAndWindow(appointment, { enforceEarlyWindow }) {
  const shift = appointment.shiftId
    ? await DoctorShift.findOne({ id: appointment.shiftId }).lean()
    : null;

  if (!shift || shift.status !== 'ACTIVE') {
    throw ApiError.conflict(
      'Ca trực của lịch hẹn không còn tồn tại hoặc không ở trạng thái ACTIVE',
      'SHIFT_NOT_ACTIVE',
    );
  }

  const currentMinutes = parseTimeToMinutes(clock.currentTime());
  const shiftEndMinutes = parseTimeToMinutes(shift.endTime);

  if (currentMinutes > shiftEndMinutes) {
    throw ApiError.conflict(
      `Đã quá giờ kết thúc ca trực (${shift.endTime}). Cửa sổ check-in đã đóng`,
      'CHECKIN_WINDOW_CLOSED',
    );
  }

  if (enforceEarlyWindow) {
    const slotMinutes = parseTimeToMinutes(appointment.appointmentTime);
    const earlyMinutes = env.checkinEarlyMinutes !== undefined ? env.checkinEarlyMinutes : 60;
    const earliestMinutes = slotMinutes - earlyMinutes;
    if (currentMinutes < earliestMinutes) {
      const openHH = String(Math.floor(Math.max(0, earliestMinutes) / 60)).padStart(2, '0');
      const openMM = String(Math.max(0, earliestMinutes) % 60).padStart(2, '0');
      throw ApiError.conflict(
        `Chưa đến giờ check-in. Cửa sổ check-in mở trước giờ khám ${earlyMinutes} phút (từ ${openHH}:${openMM})`,
        'CHECKIN_TOO_EARLY',
      );
    }
  }

  const shiftEndUtc = parseClinicDateTimeToUtc(
    appointment.appointmentDate,
    shift.endTime,
    env.clinicTimeZone || 'Asia/Ho_Chi_Minh',
  );

  return {
    shift,
    shiftEndSec: Math.floor(shiftEndUtc.getTime() / 1000),
  };
}

function getSlotTimeRange(appointment, shift, patientIndex) {
  const slotId = Array.isArray(appointment.slotIds) ? appointment.slotIds.at(patientIndex) : null;
  const matchedSlot =
    slotId != null && Array.isArray(shift?.slots)
      ? shift.slots.find((s) => Number(s.id) === Number(slotId))
      : null;

  return {
    slotStartTime: matchedSlot?.startTime || appointment.appointmentTime || null,
    slotEndTime: matchedSlot?.endTime || null,
  };
}

function countCheckedInPatients(appointment) {
  const list = Array.isArray(appointment.patients) ? appointment.patients : [];
  if (list.length === 0) {
    return {
      checkedInCount: appointment.checkedIn ? 1 : 0,
      totalPatients: 1,
    };
  }
  const checkedInCount = list.filter((p) => Boolean(p?.checkedInAt)).length;
  return {
    checkedInCount,
    totalPatients: list.length,
  };
}

async function resolvePatientDisplayName(appointment, patientIndex) {
  const list = Array.isArray(appointment.patients) ? appointment.patients : [];
  const snapshot = list.at(patientIndex);
  if (snapshot?.fullName) return snapshot.fullName;

  const user = await User.findOne({ id: appointment.patientId }).select('fullName').lean();
  return user?.fullName || 'Bệnh nhân';
}

async function buildReceptionistResult({
  appointment,
  shift,
  patientIndex,
  alreadyCheckedIn,
  checkedInAt,
  checkInMethod,
}) {
  const [doctor, specialty, patientName] = await Promise.all([
    appointment.doctorId
      ? User.findOne({ id: appointment.doctorId }).select('fullName title').lean()
      : null,
    appointment.specialtyId
      ? Specialty.findOne({ id: appointment.specialtyId }).select('name').lean()
      : null,
    resolvePatientDisplayName(appointment, patientIndex),
  ]);

  const { slotStartTime, slotEndTime } = getSlotTimeRange(appointment, shift, patientIndex);
  const { checkedInCount, totalPatients } = countCheckedInPatients(appointment);
  const checkedInAtIso = checkedInAt ? new Date(checkedInAt).toISOString() : null;
  const timeText = formatTimeHHMM(checkedInAtIso);
  const plainAppointment = appointment.toJSON ? appointment.toJSON() : appointment;

  const message = alreadyCheckedIn
    ? `${patientName} đã check-in trước đó lúc ${timeText} (${checkedInCount}/${totalPatients})`
    : `Check-in thành công cho ${patientName} (${checkedInCount}/${totalPatients})`;

  return {
    alreadyCheckedIn,
    message,
    patientIndex,
    patientName,
    checkedInAt: checkedInAtIso,
    checkInMethod,
    checkedInCount,
    totalPatients,
    slotStartTime,
    slotEndTime,
    doctorName: doctor?.fullName || null,
    specialtyName: specialty?.name || null,
    appointment: plainAppointment,
  };
}

function resolveActorId(actor) {
  return actor?.userId ?? actor?.id ?? actor?.raw?.id ?? null;
}

function assertOfflineAppointmentForQr(appointment) {
  if (String(appointment?.type || 'OFFLINE').toUpperCase() === 'ONLINE') {
    throw ApiError.conflict(
      'Lịch thuộc dịch vụ đã ngừng, không thể check-in tại quầy',
      'ONLINE_APPOINTMENT_NO_QR',
    );
  }
}

/**
 * Issue short-lived signed QR token for one patient in an appointment.
 */
async function issuePatientCheckinToken(actor, appointmentId, rawPatientIndex) {
  const actorId = resolveActorId(actor);
  if (!actor || !actorId) {
    throw ApiError.unauthorized('Không xác định được tài khoản người dùng', 'UNAUTHORIZED');
  }

  const appointment = await Appointment.findOne(buildAppointmentQuery(appointmentId)).lean();
  if (!appointment || Number(appointment.patientId) !== Number(actorId)) {
    // 404 prevents IDOR enumeration across patient accounts
    throw ApiError.notFound('Không tìm thấy lịch hẹn', 'APPOINTMENT_NOT_FOUND');
  }

  const patientIndex = parsePatientIndex(rawPatientIndex, appointment.patients);
  assertOfflineAppointmentForQr(appointment);
  const state = getPatientCheckinState(appointment, patientIndex);

  if (state.checkedInAt) {
    throw ApiError.conflict('Người khám này đã hoàn tất check-in', 'ALREADY_CHECKED_IN');
  }

  if (!QR_ALLOWED_STATUSES.includes(appointment.status)) {
    throw ApiError.conflict(
      'Chỉ có thể lấy mã QR check-in khi lịch hẹn ở trạng thái đã xác nhận',
      'INVALID_STATE',
    );
  }

  validateClinicDate(appointment);
  const { shiftEndSec } = await validateShiftAndWindow(appointment, {
    enforceEarlyWindow: false,
  });

  const signed = signCheckinToken({
    appointmentId: String(appointment._id),
    patientIndex,
    maxExpiresAtSec: shiftEndSec,
    ttlSeconds: CHECKIN_QR_TTL_SECONDS,
  });

  const patientName = await resolvePatientDisplayName(appointment, patientIndex);

  return {
    token: signed.token,
    expiresAt: signed.expiresAt,
    expiresInSeconds: signed.expiresInSeconds,
    patientIndex,
    patientName,
    appointmentId: appointment.id ?? String(appointment._id),
    appointmentNo: appointment.appointmentNo || null,
  };
}

async function resolveManualVerification(appointment, patientIndex, verificationPayload = {}) {
  const { verifyPhoneLast4, identityVerified, verificationType } = verificationPayload;

  if (
    verificationType !== undefined &&
    verificationType !== null &&
    verificationType !== '' &&
    !VALID_VERIFICATION_TYPES.includes(verificationType)
  ) {
    throw ApiError.badRequest(
      'Loại xác minh danh tính không hợp lệ',
      'INVALID_VERIFICATION_TYPE',
    );
  }

  const requiresPhoneLast4 = verificationType === 'PHONE_LAST4';
  const isDirectlyVerified =
    !requiresPhoneLast4 &&
    (identityVerified === true ||
      identityVerified === 'true' ||
      verificationType === 'ID_CARD' ||
      verificationType === 'OTHER');

  const hasPhoneLast4 =
    verifyPhoneLast4 !== undefined &&
    verifyPhoneLast4 !== null &&
    String(verifyPhoneLast4).trim() !== '';

  if (requiresPhoneLast4 && !hasPhoneLast4) {
    throw ApiError.badRequest(
      'Phương thức xác minh PHONE_LAST4 bắt buộc phải cung cấp 4 số cuối số điện thoại',
      'MISSING_VERIFICATION_INFO',
    );
  }

  if (!isDirectlyVerified && !hasPhoneLast4) {
    throw ApiError.badRequest(
      'Vui lòng cung cấp 4 số cuối số điện thoại hoặc xác nhận giấy tờ/danh tính trực tiếp',
      'MISSING_VERIFICATION_INFO',
    );
  }

  if (requiresPhoneLast4 || (hasPhoneLast4 && !isDirectlyVerified)) {
    const inputLast4 = String(verifyPhoneLast4).trim();
    if (!/^\d{4}$/.test(inputLast4)) {
      throw ApiError.badRequest(
        '4 số cuối điện thoại phải là chuỗi đúng 4 chữ số',
        'INVALID_PHONE_LAST4_FORMAT',
      );
    }

    const candidatePhones = [];
    const list = Array.isArray(appointment.patients) ? appointment.patients : [];
    const targetPatient = list.at(patientIndex);
    if (targetPatient?.phoneNumber) {
      candidatePhones.push(String(targetPatient.phoneNumber).trim());
    } else {
      for (const p of list) {
        if (p?.phoneNumber) candidatePhones.push(String(p.phoneNumber).trim());
      }
    }

    const patientUser = await User.findOne({ id: appointment.patientId })
      .select('phoneNumber')
      .lean();
    if (patientUser?.phoneNumber) {
      candidatePhones.push(String(patientUser.phoneNumber).trim());
    }

    const matched = candidatePhones.some((phone) => {
      const digits = phone.replace(/\D/g, '');
      return digits.endsWith(inputLast4);
    });

    if (!matched) {
      throw ApiError.conflict(
        '4 số cuối điện thoại không khớp với hồ sơ bệnh nhân đăng ký lịch khám',
        'IDENTITY_VERIFICATION_FAILED',
      );
    }
  }

  return verificationType || (hasPhoneLast4 ? 'PHONE_LAST4' : 'OTHER');
}

async function atomicallyCheckinPatient({
  appointment,
  patientIndex,
  allowedStatuses,
  actor,
  checkInMethod,
  verificationType,
  nowDate,
}) {
  const actorId = Number(resolveActorId(actor)) || null;
  const list = Array.isArray(appointment.patients) ? appointment.patients : [];

  if (list.length === 0) {
    const patientUser = await User.findOne({ id: appointment.patientId })
      .select('id fullName gender phoneNumber dob')
      .lean();

    const legacySnapshot = {
      id: patientUser?.id ?? appointment.patientId ?? null,
      fullName: patientUser?.fullName || 'Bệnh nhân',
      gender: patientUser?.gender || 'Other',
      phoneNumber: patientUser?.phoneNumber || null,
      dob: patientUser?.dob || null,
      relationship: 'SELF',
      checkedInAt: nowDate,
      checkedInBy: actorId,
      checkInMethod,
      ...(verificationType ? { verificationType } : {}),
    };

    const legacyUpdated = await Appointment.findOneAndUpdate(
      {
        _id: appointment._id,
        status: { $in: allowedStatuses },
        checkedIn: { $ne: true },
        $or: [{ patients: { $exists: false } }, { patients: { $size: 0 } }],
      },
      { $set: { patients: [legacySnapshot] } },
      { returnDocument: 'after' },
    );

    if (legacyUpdated) {
      return { won: true, appointment: legacyUpdated };
    }

    // Re-read in case another request concurrently materialized patients[0] without checking it in
    const refreshed = await Appointment.findById(appointment._id);
    if (!refreshed) {
      throw ApiError.notFound('Không tìm thấy lịch hẹn', 'APPOINTMENT_NOT_FOUND');
    }
    if (!Array.isArray(refreshed.patients) || refreshed.patients.length === 0) {
      return { won: false, appointment: refreshed };
    }
    // Fall through once to array element conditional update if patients[0] still has checkedInAt=null
  }

  const checkedInAtField = `patients.${patientIndex}.checkedInAt`;
  const setPayload = {
    [`patients.${patientIndex}.checkedInAt`]: nowDate,
    [`patients.${patientIndex}.checkedInBy`]: actorId,
    [`patients.${patientIndex}.checkInMethod`]: checkInMethod,
  };
  if (verificationType) {
    setPayload[`patients.${patientIndex}.verificationType`] = verificationType;
  }

  const updated = await Appointment.findOneAndUpdate(
    {
      _id: appointment._id,
      status: { $in: allowedStatuses },
      [checkedInAtField]: { $not: { $type: 'date' } },
    },
    { $set: setPayload },
    { returnDocument: 'after' },
  );

  if (updated) {
    return { won: true, appointment: updated };
  }

  const latest = await Appointment.findById(appointment._id);
  return { won: false, appointment: latest };
}

async function performPatientCheckin({
  appointment,
  shift,
  patientIndex,
  allowedStatuses,
  actor,
  checkInMethod,
  verificationType,
  req,
}) {
  const existingState = getPatientCheckinState(appointment, patientIndex);
  if (existingState.checkedInAt) {
    return buildReceptionistResult({
      appointment,
      shift,
      patientIndex,
      alreadyCheckedIn: true,
      checkedInAt: existingState.checkedInAt,
      checkInMethod: existingState.checkInMethod || checkInMethod,
    });
  }

  const previousStatus = appointment.status;
  const nowDate = clock.now();
  const { won, appointment: postClaimDoc } = await atomicallyCheckinPatient({
    appointment,
    patientIndex,
    allowedStatuses,
    actor,
    checkInMethod,
    verificationType,
    nowDate,
  });

  if (!postClaimDoc) {
    throw ApiError.notFound('Không tìm thấy lịch hẹn', 'APPOINTMENT_NOT_FOUND');
  }

  if (!won) {
    const latestState = getPatientCheckinState(postClaimDoc, patientIndex);
    if (latestState.checkedInAt) {
      return buildReceptionistResult({
        appointment: postClaimDoc,
        shift,
        patientIndex,
        alreadyCheckedIn: true,
        checkedInAt: latestState.checkedInAt,
        checkInMethod: latestState.checkInMethod || checkInMethod,
      });
    }
    throw ApiError.conflict(
      `Không thể check-in khi lịch hẹn đang ở trạng thái '${postClaimDoc.status}'`,
      'INVALID_STATE',
    );
  }

  const actorId = resolveActorId(actor);
  const appointmentObjectId = postClaimDoc._id;
  let finalDoc = postClaimDoc;
  if (postClaimDoc.status === APPOINTMENT_STATUSES.CONFIRMED) {
    try {
      const transitionRes = await appointmentStateService.transition({
        appointmentId: appointmentObjectId,
        fromStatuses: APPOINTMENT_STATUSES.CONFIRMED,
        toStatus: APPOINTMENT_STATUSES.CHECKED_IN,
        actor: {
          userId: actorId,
          role: actor.role,
        },
        options: {
          skipAudit: true,
          outboxEventType: 'DOCTOR_PATIENT_CHECKED_IN',
        },
      });
      if (transitionRes?.appointment) {
        finalDoc = transitionRes.appointment;
      }
    } catch (err) {
      // Another patient in the same appointment may have transitioned CONFIRMED -> CHECKED_IN concurrently
      const reFetched = await Appointment.findById(appointmentObjectId).lean();
      if (reFetched && reFetched.status === APPOINTMENT_STATUSES.CHECKED_IN) {
        finalDoc = reFetched;
      } else {
        throw err;
      }
    }
  }

  const finalState = getPatientCheckinState(finalDoc, patientIndex);
  const { checkedInCount, totalPatients } = countCheckedInPatients(finalDoc);

  await auditService.log({
    actor: {
      userId: actorId,
      id: actorId,
      role: actor.role,
      email: actor.email || null,
    },
    action: AUDIT_ACTIONS.CHECKIN,
    resource: {
      type: 'Appointment',
      id: String(finalDoc.id || appointmentObjectId),
    },
    summary: `Check-in (${checkInMethod}) người khám #${patientIndex} cho lịch hẹn ${finalDoc.appointmentNo || finalDoc.id || finalDoc._id}`,
    changes: {
      before: {
        appointmentStatus: previousStatus,
        patientIndex,
        checkedInAt: null,
      },
      after: {
        appointmentStatus: finalDoc.status,
        patientIndex,
        checkedInAt: new Date(finalState.checkedInAt || nowDate).toISOString(),
        checkInMethod,
        ...(verificationType ? { verificationType } : {}),
        checkedInCount,
        totalPatients,
      },
    },
    req,
  });

  return buildReceptionistResult({
    appointment: finalDoc,
    shift,
    patientIndex,
    alreadyCheckedIn: false,
    checkedInAt: finalState.checkedInAt || nowDate,
    checkInMethod,
  });
}

function assertStaffActor(actor) {
  if (!actor || ![ROLES.RECEPTIONIST, ROLES.ADMIN].includes(actor.role)) {
    throw ApiError.forbidden('Chỉ lễ tân hoặc quản trị viên mới có quyền check-in', 'FORBIDDEN');
  }
}

/**
 * Receptionist / Admin scans signed patient QR token.
 */
async function scanPatientCheckinToken(actor, rawToken, req = null) {
  assertStaffActor(actor);

  const decoded = verifyCheckinToken(rawToken);
  const appointment = await Appointment.findOne(buildAppointmentQuery(decoded.appointmentId));
  if (!appointment) {
    throw ApiError.notFound('Không tìm thấy lịch hẹn từ mã QR', 'APPOINTMENT_NOT_FOUND');
  }

  const patientIndex = parsePatientIndex(decoded.patientIndex, appointment.patients);
  assertOfflineAppointmentForQr(appointment);

  if (!QR_ALLOWED_STATUSES.includes(appointment.status)) {
    throw ApiError.conflict(
      `Mã QR không còn hiệu lực vì lịch hẹn đang ở trạng thái '${appointment.status}'`,
      'INVALID_STATE',
    );
  }

  const state = getPatientCheckinState(appointment, patientIndex);
  // Idempotent repeat scan: return success immediately without re-checking time window
  if (state.checkedInAt) {
    const shift = appointment.shiftId
      ? await DoctorShift.findOne({ id: appointment.shiftId }).lean()
      : null;
    return buildReceptionistResult({
      appointment,
      shift,
      patientIndex,
      alreadyCheckedIn: true,
      checkedInAt: state.checkedInAt,
      checkInMethod: state.checkInMethod || 'QR',
    });
  }

  validateClinicDate(appointment);
  const { shift } = await validateShiftAndWindow(appointment, {
    enforceEarlyWindow: true,
  });

  return performPatientCheckin({
    appointment,
    shift,
    patientIndex,
    allowedStatuses: QR_ALLOWED_STATUSES,
    actor,
    checkInMethod: 'QR',
    verificationType: null,
    req,
  });
}

/**
 * Receptionist / Admin manually checks in a single patient (including late arrival during IN_PROGRESS).
 */
async function manualCheckinPatient(
  actor,
  appointmentId,
  rawPatientIndex,
  verificationPayload = {},
  req = null,
) {
  assertStaffActor(actor);

  const appointment = await Appointment.findOne(buildAppointmentQuery(appointmentId));
  if (!appointment) {
    throw ApiError.notFound('Không tìm thấy lịch hẹn', 'APPOINTMENT_NOT_FOUND');
  }

  requireInPerson(appointment.type);
  const patientIndex = parsePatientIndex(rawPatientIndex, appointment.patients);

  if (!MANUAL_ALLOWED_STATUSES.includes(appointment.status)) {
    throw ApiError.conflict(
      `Không thể check-in thủ công khi lịch hẹn đang ở trạng thái '${appointment.status}'`,
      'INVALID_STATE',
    );
  }

  const state = getPatientCheckinState(appointment, patientIndex);
  if (state.checkedInAt) {
    const shift = appointment.shiftId
      ? await DoctorShift.findOne({ id: appointment.shiftId }).lean()
      : null;
    return buildReceptionistResult({
      appointment,
      shift,
      patientIndex,
      alreadyCheckedIn: true,
      checkedInAt: state.checkedInAt,
      checkInMethod: state.checkInMethod || 'MANUAL',
    });
  }

  validateClinicDate(appointment);
  const { shift } = await validateShiftAndWindow(appointment, {
    enforceEarlyWindow: true,
  });

  const resolvedVerificationType = await resolveManualVerification(
    appointment,
    patientIndex,
    verificationPayload,
  );

  return performPatientCheckin({
    appointment,
    shift,
    patientIndex,
    allowedStatuses: MANUAL_ALLOWED_STATUSES,
    actor,
    checkInMethod: 'MANUAL',
    verificationType: resolvedVerificationType,
    req,
  });
}

module.exports = {
  QR_ALLOWED_STATUSES,
  MANUAL_ALLOWED_STATUSES,
  VALID_VERIFICATION_TYPES,
  parsePatientIndex,
  issuePatientCheckinToken,
  scanPatientCheckinToken,
  manualCheckinPatient,
};
