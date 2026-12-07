const { DoctorShift, User, Specialty } = require('../models');
const { clock } = require('./clock.service');
const { toClinicDateString, toClinicTimeString } = require('../utils/timezone');
const { configService } = require('../config/config.service');
const { formatDoctorDisplayName } = require('../utils/chatText');

/**
 * Check if a slot on `shiftDate` at `startTime` (HH:mm) satisfies the configured
 * minimum suggestion lead time (`SLOT_SUGGEST_MIN_LEAD_MINUTES`, >= 30 mins) relative to `now`.
 */
function isSlotEligibleForSuggestion(
  shiftDate,
  startTime,
  {
    now = clock.now(),
    timeZone = configService.clinicTimeZone || 'Asia/Ho_Chi_Minh',
    minLeadMinutes = configService.slotSuggestMinLeadMinutes,
  } = {},
) {
  if (!shiftDate || !startTime) return false;
  const leadMins = Math.max(30, Number(minLeadMinutes || 30));
  const cutoff = new Date(now.getTime() + leadMins * 60 * 1000);
  const cutoffDateStr = toClinicDateString(cutoff, timeZone);
  const cutoffTimeStr = toClinicTimeString(cutoff, timeZone);
  if (shiftDate < cutoffDateStr) return false;
  if (shiftDate === cutoffDateStr && String(startTime) < cutoffTimeStr) return false;
  return true;
}

/**
 * Retrieve diverse upcoming available slots for a given specialty:
 * - Distributed across different doctors and different shift times (Sáng, Chiều, Tối).
 * - Avoids taking all slots from just one shift of a single doctor.
 */
async function getSuggestedSlotsForSpecialty(specialtyId, limit = 4) {
  if (!specialtyId) return [];

  try {
    const specNum = Number(specialtyId);
    const specialty = await Specialty.findOne({ id: specNum, isEnable: true }).select('name').lean();
    const specialtyName = specialty?.name || '';

    const doctors = await User.find({
      $or: [{ role: 'Doctor' }, { userType: 'Doctor' }],
      specialtyId: specNum,
      isEnable: true,
      isDeleted: { $ne: true },
    })
      .select('id fullName degree')
      .lean();

    if (!doctors.length) return [];
    const doctorMap = new Map(doctors.map((d) => [d.id, formatDoctorDisplayName(d)]));
    const doctorIds = doctors.map((d) => d.id);

    const tz = configService.clinicTimeZone || 'Asia/Ho_Chi_Minh';
    const now = clock.now();
    const todayStr = toClinicDateString(now, tz);
    const minLeadMinutes = configService.slotSuggestMinLeadMinutes;

    const shifts = await DoctorShift.find({
      doctorId: { $in: doctorIds },
      date: { $gte: todayStr },
      status: 'ACTIVE',
    })
      .sort({ date: 1, startTime: 1 })
      .lean();

    if (!shifts.length) return [];

    const shiftGroups = [];
    for (const shift of shifts) {
      const avail = (shift.slots || []).filter((s) => {
        if (s.status !== 'AVAILABLE') return false;
        return isSlotEligibleForSuggestion(shift.date, s.startTime, {
          now,
          timeZone: tz,
          minLeadMinutes,
        });
      });
      if (avail.length > 0) {
        shiftGroups.push({
          shift,
          slots: avail,
        });
      }
    }

    if (!shiftGroups.length) return [];

    const suggestedSlots = [];
    const seenDoctorAndShift = new Set();

    // Round 1: Pick the first available slot from each distinct (doctor, shiftType) to ensure variety
    for (const group of shiftGroups) {
      if (suggestedSlots.length >= limit) break;
      const key = `${group.shift.doctorId}-${group.shift.shift || group.shift.shiftType}`;
      if (!seenDoctorAndShift.has(key)) {
        seenDoctorAndShift.add(key);
        const slot = group.slots[0];
        suggestedSlots.push({
          shiftId: group.shift.id,
          slotId: slot.id,
          slotNumber: slot.slotNumber,
          date: group.shift.date,
          startTime: slot.startTime,
          endTime: slot.endTime,
          shiftType: group.shift.shift || group.shift.shiftType,
          doctorId: group.shift.doctorId,
          doctorName: doctorMap.get(group.shift.doctorId) || 'Bác sĩ chuyên khoa',
          specialtyName,
        });
      }
    }

    // Round 2: If still under limit, fill with remaining available slots
    if (suggestedSlots.length < limit) {
      for (const group of shiftGroups) {
        if (suggestedSlots.length >= limit) break;
        for (const slot of group.slots) {
          if (suggestedSlots.length >= limit) break;
          const alreadyPicked = suggestedSlots.some(
            (s) => s.shiftId === group.shift.id && s.slotId === slot.id,
          );
          if (!alreadyPicked) {
            suggestedSlots.push({
              shiftId: group.shift.id,
              slotId: slot.id,
              slotNumber: slot.slotNumber,
              date: group.shift.date,
              startTime: slot.startTime,
              endTime: slot.endTime,
              shiftType: group.shift.shift || group.shift.shiftType,
              doctorId: group.shift.doctorId,
              doctorName: doctorMap.get(group.shift.doctorId) || 'Bác sĩ chuyên khoa',
              specialtyName,
            });
          }
        }
      }
    }

    return suggestedSlots;
  } catch (err) {
    console.warn('[chatbot] Error getting suggested slots:', err.message);
    return [];
  }
}

async function resolveMatchingDoctorIds({ specialtyId = null, doctorId = null } = {}) {
  const doctorFilter = {
    $or: [{ role: 'Doctor' }, { userType: 'Doctor' }],
    isEnable: true,
    isDeleted: { $ne: true },
  };
  if (doctorId) {
    doctorFilter.id = Number(doctorId);
  } else if (specialtyId) {
    doctorFilter.specialtyId = Number(specialtyId);
  }
  const doctors = await User.find(doctorFilter)
    .select('id fullName degree specialtyId consultationFee')
    .lean();
  return doctors;
}

/**
 * Determine whether any active DoctorShift exists on `date` for matching doctor/specialty/shift.
 * Distinguishes "no shift scheduled on that day" from "all future slots passed/booked".
 */
async function hasActiveShiftForDate({
  specialtyId = null,
  doctorId = null,
  date,
  partOfDay = null,
} = {}) {
  if (!date) return false;
  const doctors = await resolveMatchingDoctorIds({ specialtyId, doctorId });
  if (!doctors.length) return false;
  const shiftFilter = {
    doctorId: { $in: doctors.map((d) => d.id) },
    status: 'ACTIVE',
    date,
  };
  if (partOfDay && ['MORNING', 'AFTERNOON', 'EVENING'].includes(partOfDay)) {
    shiftFilter.shift = partOfDay;
  }
  const found = await DoctorShift.exists(shiftFilter);
  return Boolean(found);
}

/**
 * Find real available slots filtered by specialty/doctor, date window, partOfDay/time window,
 * and consecutive slot count (supports multi-patient rescheduling).
 */
async function findAvailableSlotOptions({
  specialtyId = null,
  doctorId = null,
  dateFrom = null,
  dateTo = null,
  partOfDay = null,
  minTime = null,
  maxTime = null,
  neededSlotCount = 1,
  limit = 5,
} = {}) {
  const tz = configService.clinicTimeZone || 'Asia/Ho_Chi_Minh';
  const now = clock.now();
  const todayStr = toClinicDateString(now, tz);
  const minLeadMinutes = configService.slotSuggestMinLeadMinutes;

  const doctors = await resolveMatchingDoctorIds({ specialtyId, doctorId });
  if (!doctors.length) return [];

  const specialties = await Specialty.find({ isEnable: true }).select('id name').lean();
  const specMap = new Map(specialties.map((s) => [s.id, s.name]));
  const doctorMap = new Map(doctors.map((d) => [d.id, d]));
  const doctorIds = doctors.map((d) => d.id);

  const effectiveDateFrom = dateFrom && dateFrom >= todayStr ? dateFrom : todayStr;
  const shiftFilter = {
    doctorId: { $in: doctorIds },
    status: 'ACTIVE',
    date: dateTo ? { $gte: effectiveDateFrom, $lte: dateTo } : { $gte: effectiveDateFrom },
  };

  if (partOfDay && ['MORNING', 'AFTERNOON', 'EVENING'].includes(partOfDay)) {
    shiftFilter.shift = partOfDay;
  }

  const shifts = await DoctorShift.find(shiftFilter).sort({ date: 1, startTime: 1 }).lean();
  if (!shifts.length) return [];

  const reqCount = Math.max(1, Number(neededSlotCount) || 1);
  const maxOptions = Math.min(Math.max(1, Number(limit) || 5), 5);
  const candidates = [];

  for (const shift of shifts) {
    if (candidates.length >= maxOptions) break;
    const allSlots = Array.isArray(shift.slots) ? shift.slots : [];
    const doc = doctorMap.get(shift.doctorId);

    for (let i = 0; i <= allSlots.length - reqCount; i += 1) {
      if (candidates.length >= maxOptions) break;
      const windowSlots = allSlots.slice(i, i + reqCount);
      if (windowSlots.some((s) => s.status !== 'AVAILABLE')) continue;

      const firstSlot = windowSlots[0];
      if (!isSlotEligibleForSuggestion(shift.date, firstSlot.startTime, { now, timeZone: tz, minLeadMinutes })) continue;
      if (minTime && firstSlot.startTime < minTime) continue;
      if (maxTime && firstSlot.startTime > maxTime) continue;

      candidates.push({
        shiftId: shift.id,
        slotId: firstSlot.id,
        slotIds: windowSlots.map((s) => s.id),
        slotNumber: firstSlot.slotNumber,
        date: shift.date,
        startTime: firstSlot.startTime,
        endTime: windowSlots[windowSlots.length - 1].endTime,
        shiftType: shift.shift,
        doctorId: shift.doctorId,
        doctorName: formatDoctorDisplayName(doc, 'Bác sĩ chuyên khoa'),
        specialtyId: doc?.specialtyId || specialtyId || null,
        specialtyName: doc?.specialtyId ? specMap.get(doc.specialtyId) || '' : '',
        consultationFee: Number(doc?.consultationFee || 0),
      });
    }
  }

  return candidates;
}

module.exports = {
  getSuggestedSlotsForSpecialty,
  findAvailableSlotOptions,
  hasActiveShiftForDate,
  isSlotEligibleForSuggestion,
};
