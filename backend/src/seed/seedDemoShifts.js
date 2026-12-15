const { connectDB, disconnectDB } = require('../config/db');
const { User, DoctorShift, Counter, syncSequenceFloor } = require('../models');
const { SHIFT_TIMES } = require('../services/doctorShift.service');
const { clock } = require('../services/clock.service');
const { toClinicDateString, toClinicTimeString } = require('../utils/timezone');
const { addDaysToDateStr } = require('../utils/viDateParser');

const DEMO_TIMEZONE = 'Asia/Ho_Chi_Minh';
const DEFAULT_DAYS_AHEAD = 14;
const DEMO_SLOT_DURATION_MINUTES = 20;
const DEMO_SHIFT_TYPES = ['MORNING', 'AFTERNOON', 'EVENING'];

function timeToMinutes(hhmm) {
  const [h, m] = String(hhmm || '00:00').split(':').map(Number);
  return h * 60 + m;
}

function minutesToTime(totalMinutes) {
  const hh = String(Math.floor(totalMinutes / 60)).padStart(2, '0');
  const mm = String(totalMinutes % 60).padStart(2, '0');
  return `${hh}:${mm}`;
}

/**
 * Generates standard 20-minute slots for a shift window, optionally filtering out
 * slots that have already started/passed relative to `minExclusiveTime` (for today).
 */
function generateDemoSlots(shiftType, minExclusiveTime = null) {
  const windowCfg = SHIFT_TIMES[shiftType];
  if (!windowCfg) return [];

  const endMin = timeToMinutes(windowCfg.endTime);
  const slots = [];
  for (let cur = timeToMinutes(windowCfg.startTime); cur + DEMO_SLOT_DURATION_MINUTES <= endMin; cur += DEMO_SLOT_DURATION_MINUTES) {
    const startTime = minutesToTime(cur);
    const endTime = minutesToTime(cur + DEMO_SLOT_DURATION_MINUTES);
    if (minExclusiveTime && startTime <= minExclusiveTime) {
      continue;
    }
    slots.push({
      id: null,
      slotNumber: slots.length + 1,
      startTime,
      endTime,
      status: 'AVAILABLE',
    });
  }
  return slots;
}

/**
 * Seed synthetic demo `DoctorShift` schedules for ALL active doctors over
 * today (future slots strictly after current `Asia/Ho_Chi_Minh` time) + next `daysAhead` days.
 * Strictly dev/demo-only (`NODE_ENV=production` is always rejected) and idempotent on re-run.
 */
async function seedDemoShifts({
  now = clock.now(),
  daysAhead = DEFAULT_DAYS_AHEAD,
  timeZone = DEMO_TIMEZONE,
  nodeEnv = process.env.NODE_ENV,
} = {}) {
  const normalizedEnv = String(nodeEnv || '').trim().toLowerCase();
  if (normalizedEnv === 'production') {
    throw new Error('[SEED BLOCKED] seed:demo-shifts chi danh cho dev/demo, tu choi chay khi NODE_ENV=production.');
  }

  const effectiveNow = now instanceof Date ? now : new Date(now);
  const todayStr = toClinicDateString(effectiveNow, timeZone);
  const currentTimeStr = toClinicTimeString(effectiveNow, timeZone);
  const parsedDays = daysAhead === undefined || daysAhead === null ? DEFAULT_DAYS_AHEAD : Number(daysAhead);
  const totalDays = Number.isFinite(parsedDays) ? Math.max(0, parsedDays) : DEFAULT_DAYS_AHEAD;

  const doctors = await User.find({
    $or: [{ role: 'Doctor' }, { userType: 'Doctor' }],
    isEnable: true,
    isDeleted: { $ne: true },
  })
    .select('id fullName')
    .sort({ id: 1 })
    .lean();

  if (doctors.length === 0) {
    return {
      todayStr,
      currentTimeStr,
      timeZone,
      doctorCount: 0,
      createdShifts: 0,
      skippedExisting: 0,
      skippedPastToday: 0,
    };
  }

  const dateWindow = [];
  for (let offset = 0; offset <= totalDays; offset += 1) {
    dateWindow.push(addDaysToDateStr(todayStr, offset));
  }
  const endDateStr = dateWindow[dateWindow.length - 1];
  const doctorIds = doctors.map((d) => d.id);

  const existingShifts = await DoctorShift.find({
    doctorId: { $in: doctorIds },
    date: { $gte: todayStr, $lte: endDateStr },
  })
    .select('doctorId date shift')
    .lean();

  const existingKeys = new Set(existingShifts.map((s) => `${s.doctorId}|${s.date}|${s.shift}`));

  let createdShifts = 0;
  let skippedExisting = 0;
  let skippedPastToday = 0;

  for (const doctor of doctors) {
    for (const dateStr of dateWindow) {
      const isToday = dateStr === todayStr;
      for (const shiftType of DEMO_SHIFT_TYPES) {
        const key = `${doctor.id}|${dateStr}|${shiftType}`;
        if (existingKeys.has(key)) {
          skippedExisting += 1;
          continue;
        }

        const slots = generateDemoSlots(shiftType, isToday ? currentTimeStr : null);
        if (slots.length === 0) {
          if (isToday) skippedPastToday += 1;
          continue;
        }

        const slotCounter = await Counter.findByIdAndUpdate(
          'shift_slots',
          { $inc: { seq: slots.length } },
          { returnDocument: 'after', upsert: true },
        );
        const firstSlotId = slotCounter.seq - slots.length + 1;
        slots.forEach((slot, idx) => {
          slot.id = firstSlotId + idx;
        });

        try {
          await DoctorShift.create({
            doctorId: doctor.id,
            date: dateStr,
            shift: shiftType,
            startTime: slots[0].startTime,
            endTime: slots[slots.length - 1].endTime,
            slotDurationMinutes: DEMO_SLOT_DURATION_MINUTES,
            bufferMinutes: 0,
            maxPatients: slots.length,
            note: 'Demo synthetic schedule (auto-generated)',
            repeatWeekly: false,
            repeatCount: 0,
            status: 'ACTIVE',
            slots,
          });
          existingKeys.add(key);
          createdShifts += 1;
        } catch (err) {
          if (err && err.code === 11000) {
            existingKeys.add(key);
            skippedExisting += 1;
          } else {
            throw err;
          }
        }
      }
    }
  }

  const maxShift = await DoctorShift.findOne().sort({ id: -1 }).lean();
  if (maxShift?.id) {
    await syncSequenceFloor('doctor_shifts', maxShift.id);
  }

  return {
    todayStr,
    currentTimeStr,
    timeZone,
    doctorCount: doctors.length,
    createdShifts,
    skippedExisting,
    skippedPastToday,
  };
}

async function runCli() {
  if (String(process.env.NODE_ENV || '').trim().toLowerCase() === 'production') {
    console.error('[SEED BLOCKED] seed:demo-shifts chi danh cho dev/demo, tu choi chay khi NODE_ENV=production.');
    process.exit(1);
  }

  await connectDB();
  try {
    const result = await seedDemoShifts();
    console.log(
      `[seed:demo-shifts] (${result.timeZone} ${result.todayStr} ${result.currentTimeStr}) doctors=${result.doctorCount}, created=${result.createdShifts}, skippedExisting=${result.skippedExisting}, skippedPastToday=${result.skippedPastToday}`,
    );
  } finally {
    await disconnectDB();
  }
}

if (require.main === module) {
  runCli().catch((err) => {
    console.error('[seed:demo-shifts] Failed:', err?.message || err);
    process.exit(1);
  });
}

module.exports = {
  seedDemoShifts,
  generateDemoSlots,
  DEMO_TIMEZONE,
  DEFAULT_DAYS_AHEAD,
  DEMO_SHIFT_TYPES,
};
