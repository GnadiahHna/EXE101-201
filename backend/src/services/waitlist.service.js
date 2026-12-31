const { Waitlist, DoctorShift, User } = require('../models');
const { holdSlot, releaseSlot } = require('./appointmentSlot.service');
const { notificationService } = require('./notification.service');
const { clock } = require('./clock.service');
const ApiError = require('../utils/ApiError');

const HOLD_DURATION_MINUTES = 10;
const MAX_ACTIVE_WAITLIST_PER_PATIENT = 5;
const MAX_WAITLIST_RANGE_DAYS = 31;
const VALID_WAITLIST_SHIFTS = new Set(['MORNING', 'AFTERNOON', 'EVENING', 'ANY']);

function isValidIsoDate(val) {
  if (typeof val !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(val)) return false;
  const parsed = new Date(`${val}T00:00:00.000Z`);
  return !Number.isNaN(parsed.getTime()) && parsed.toISOString().slice(0, 10) === val;
}

/**
 * Register patient to the waitlist for a specific doctor or specialty within a date range.
 *
 * @param {object} params
 * @param {number} params.patientId
 * @param {number} [params.doctorId]
 * @param {number} [params.specialtyId]
 * @param {string} params.dateFrom - "YYYY-MM-DD"
 * @param {string} params.dateTo - "YYYY-MM-DD"
 * @param {string} [params.preferredShift='ANY']
 * @param {string} [params.notes]
 * @returns {Promise<object>} Created Waitlist entry
 */
async function addToWaitlist({
  patientId,
  doctorId = null,
  specialtyId = null,
  dateFrom,
  dateTo,
  preferredShift = 'ANY',
  notes = null,
}) {
  const numPatientId = Number(patientId);
  if (!Number.isSafeInteger(numPatientId) || numPatientId <= 0 || !dateFrom || !dateTo) {
    throw new ApiError(400, 'Thiếu thông tin bắt buộc: patientId, dateFrom, dateTo');
  }

  if (!isValidIsoDate(dateFrom) || !isValidIsoDate(dateTo)) {
    throw new ApiError(400, 'dateFrom và dateTo phải đúng định dạng ngày YYYY-MM-DD hợp lệ', 'INVALID_DATE_FORMAT');
  }
  if (dateFrom > dateTo) {
    throw new ApiError(400, 'Ngày bắt đầu không được lớn hơn ngày kết thúc', 'INVALID_DATE_RANGE');
  }
  const rangeDays =
    Math.round((new Date(`${dateTo}T00:00:00Z`) - new Date(`${dateFrom}T00:00:00Z`)) / 86400000) + 1;
  if (rangeDays > MAX_WAITLIST_RANGE_DAYS) {
    throw new ApiError(
      400,
      `Khoảng ngày đăng ký danh sách chờ tối đa là ${MAX_WAITLIST_RANGE_DAYS} ngày`,
      'WAITLIST_RANGE_EXCEEDED',
    );
  }

  let parsedDoctorId = null;
  if (doctorId !== null && doctorId !== undefined && doctorId !== '') {
    parsedDoctorId = Number(doctorId);
    if (!Number.isSafeInteger(parsedDoctorId) || parsedDoctorId <= 0) {
      throw new ApiError(400, 'doctorId không hợp lệ', 'INVALID_DOCTOR_ID');
    }
  }

  let parsedSpecialtyId = null;
  if (specialtyId !== null && specialtyId !== undefined && specialtyId !== '') {
    parsedSpecialtyId = Number(specialtyId);
    if (!Number.isSafeInteger(parsedSpecialtyId) || parsedSpecialtyId <= 0) {
      throw new ApiError(400, 'specialtyId không hợp lệ', 'INVALID_SPECIALTY_ID');
    }
  }

  const normalizedShift =
    typeof preferredShift === 'string' && preferredShift.trim()
      ? preferredShift.trim().toUpperCase()
      : 'ANY';
  if (!VALID_WAITLIST_SHIFTS.has(normalizedShift)) {
    throw new ApiError(400, 'Ca ưu tiên (preferredShift) không hợp lệ', 'INVALID_PREFERRED_SHIFT');
  }

  let cleanNotes = null;
  if (notes !== null && notes !== undefined && notes !== '') {
    if (typeof notes !== 'string') {
      throw new ApiError(400, 'Ghi chú (notes) phải là chuỗi văn bản', 'INVALID_NOTES');
    }
    cleanNotes = notes.trim().slice(0, 500) || null;
  }

  const activeCount = await Waitlist.countDocuments({
    patientId: numPatientId,
    status: { $in: ['WAITING', 'HOLDING'] },
  });
  if (activeCount >= MAX_ACTIVE_WAITLIST_PER_PATIENT) {
    throw new ApiError(
      409,
      `Bạn chỉ được giữ tối đa ${MAX_ACTIVE_WAITLIST_PER_PATIENT} yêu cầu danh sách chờ đang hoạt động`,
      'WAITLIST_LIMIT_REACHED',
    );
  }

  // Prevent multiple active waiting entries for the same patient in overlapping criteria
  const existing = await Waitlist.findOne({
    patientId: numPatientId,
    status: { $in: ['WAITING', 'HOLDING'] },
    dateFrom,
    dateTo,
    $or: [{ doctorId: parsedDoctorId }, { specialtyId: parsedSpecialtyId }],
  });

  if (existing) {
    throw new ApiError(409, 'Bạn đã có một yêu cầu trong danh sách chờ tương tự');
  }

  const entry = await Waitlist.create({
    patientId: numPatientId,
    doctorId: parsedDoctorId,
    specialtyId: parsedSpecialtyId,
    dateFrom,
    dateTo,
    preferredShift: normalizedShift,
    notes: cleanNotes,
    status: 'WAITING',
  });

  return entry;
}

/**
 * Trigger waitlist fulfillment when a slot is released or an appointment is cancelled/expired.
 * Finds the earliest registered eligible patient (FIFO) and holds the slot for 10 minutes.
 *
 * @param {object} params
 * @param {number} params.shiftId
 * @param {number} params.slotId
 * @returns {Promise<{ matched: boolean, waitlistEntry?: object }>}
 */
async function processWaitlistForReleasedSlot({
  shiftId,
  slotId,
  sourceAppointmentId = null,
  releasedSource = null,
  excludePatientId = null,
}) {
  if (!shiftId || !slotId) return { matched: false };

  const shift = await DoctorShift.findOne({ id: Number(shiftId), status: 'ACTIVE' }).lean();
  if (!shift) return { matched: false };

  const slot = (shift.slots || []).find((s) => s.id === Number(slotId) && s.status === 'AVAILABLE');
  if (!slot) return { matched: false };

  const shiftDate = shift.date; // "YYYY-MM-DD"
  const shiftType = shift.shift; // "MORNING" | "AFTERNOON" | "EVENING"
  const doctorId = shift.doctorId;
  const doctor = await User.findOne({ id: Number(doctorId) }).select('specialtyId').lean();
  const specialtyId = doctor?.specialtyId ? Number(doctor.specialtyId) : null;

  // Query earliest waiting entry matching date, doctor/specialty, and shift preference
  const orMatch = [{ doctorId: Number(doctorId) }];
  if (specialtyId) {
    orMatch.push({ doctorId: null, specialtyId });
  } else {
    orMatch.push({ doctorId: null, specialtyId: null });
  }

  const filter = {
    status: 'WAITING',
    dateFrom: { $lte: shiftDate },
    dateTo: { $gte: shiftDate },
    $or: orMatch,
    preferredShift: { $in: [shiftType, 'ANY'] },
  };
  if (excludePatientId !== null && excludePatientId !== undefined) {
    filter.patientId = { $ne: Number(excludePatientId) };
  }

  const candidate = await Waitlist.findOne(filter).sort({ createdAt: 1 });
  if (!candidate) return { matched: false };

  const now = clock.now();
  const holdExpiresAt = new Date(now.getTime() + HOLD_DURATION_MINUTES * 60 * 1000);
  const heldSlotRef = `WAITLIST_HOLD_${candidate.id}_${slot.id}`;

  try {
    // 1. Hold slot atomically
    await holdSlot({
      shiftId: shift.id,
      slotId: slot.id,
      bookingRef: heldSlotRef,
    });

    // 2. Update candidate status to HOLDING
    candidate.status = 'HOLDING';
    candidate.heldSlotRef = heldSlotRef;
    candidate.heldShiftId = shift.id;
    candidate.heldSlotId = slot.id;
    candidate.holdExpiresAt = holdExpiresAt;
    if (sourceAppointmentId !== null && sourceAppointmentId !== undefined) {
      candidate.sourceAppointmentId = Number(sourceAppointmentId);
    }
    if (releasedSource) {
      candidate.releasedSource = releasedSource;
    }
    await candidate.save();

    // 3. Notify patient
    await notificationService.notifyUser({
      userId: candidate.patientId,
      title: 'Có slot khám khả dụng từ Danh Sách Chờ!',
      message: `Đã có slot khám trống vào ngày ${shift.date} (${slot.startTime} - ${slot.endTime}). Slot được giữ độc quyền cho bạn trong 10 phút.`,
      type: 'WAITLIST_AVAILABLE',
      link: '/booking',
      metadata: {
        waitlistId: candidate.id,
        shiftId: shift.id,
        slotId: slot.id,
        holdExpiresAt,
      },
      sendEmail: true,
    });

    return { matched: true, waitlistEntry: candidate };
  } catch (err) {
    console.warn(`[Waitlist] Lỗi giữ slot cho waitlist #${candidate.id}:`, err.message);
    return { matched: false };
  }
}

async function processWaitlistForReleasedSlots({
  shiftId,
  slotIds = [],
  sourceAppointmentId = null,
  releasedSource = null,
  excludePatientId = null,
}) {
  if (!shiftId || !Array.isArray(slotIds) || slotIds.length === 0) return [];
  const results = [];
  for (const sId of slotIds) {
    const res = await processWaitlistForReleasedSlot({
      shiftId,
      slotId: sId,
      sourceAppointmentId,
      releasedSource,
      excludePatientId,
    }).catch(() => ({ matched: false }));
    if (res?.matched) {
      results.push(res.waitlistEntry);
    }
  }
  return results;
}

/**
 * Routine scan: Release expired waitlist holds and offer the slot to the next patient in line.
 */
async function cleanExpiredWaitlistHolds() {
  const now = clock.now();
  const expiredHolds = await Waitlist.find({
    status: 'HOLDING',
    holdExpiresAt: { $lte: now },
  });

  for (const entry of expiredHolds) {
    if (entry.heldShiftId && entry.heldSlotId && entry.heldSlotRef) {
      // Release slot back to AVAILABLE
      await releaseSlot({
        shiftId: entry.heldShiftId,
        slotIds: [entry.heldSlotId],
        bookingRef: entry.heldSlotRef,
      }).catch(() => {});

      entry.status = 'EXPIRED';
      await entry.save();

      // Trigger fulfillment for the next waiting candidate
      await processWaitlistForReleasedSlot({
        shiftId: entry.heldShiftId,
        slotId: entry.heldSlotId,
      }).catch(() => {});
    }
  }
}

module.exports = {
  addToWaitlist,
  processWaitlistForReleasedSlot,
  processWaitlistForReleasedSlots,
  cleanExpiredWaitlistHolds,
};

