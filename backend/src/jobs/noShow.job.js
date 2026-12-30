const { Appointment, DoctorShift, User } = require('../models');
const { APPOINTMENT_STATUSES, AUDIT_ACTIONS } = require('../constants/enums');
const env = require('../config/env');
const { clock } = require('../services/clock.service');
const { acquireLock, releaseLock } = require('../utils/jobLock');
const appointmentStateService = require('../services/appointmentState.service');
const stateService = appointmentStateService.appointmentStateService || appointmentStateService;
const auditService = require('../services/audit.service');
const { parseClinicDateTimeToUtc } = require('../utils/timezone');

const JOB_LOCK_NAME = 'no_show_maintenance_job';
const LOCK_TTL_MS = 120000; // 2 minutes
const BATCH_SIZE = 100;
const MAX_BATCHES_PER_RUN = 10;

let noShowInterval = null;
let currentExecution = null;

/**
 * Scan CONFIRMED appointments where shift has ended and patient has not checked in.
 * Automatically marks them as NO_SHOW and increments patient penalty count.
 */
async function runNoShowScan() {
  const lock = await acquireLock(JOB_LOCK_NAME, LOCK_TTL_MS).catch(() => ({ acquired: false }));
  if (!lock || !lock.acquired) return;

  try {
    const now = clock.now();
    const tz = env.clinicTimeZone || 'Asia/Ho_Chi_Minh';
    const todayStr = now.toISOString().slice(0, 10);

    // 1. Quá ngày hoặc quá giờ hẹn trong ngày: Lịch hẹn chờ phê duyệt (PENDING_CONFIRMATION) quá giờ hẹn mà chưa được xác nhận -> chuyển EXPIRED (Quá hạn)
    const currentTimeStr = clock.currentTime();
    let pendingLastId = 0;
    for (let batchIdx = 0; batchIdx < MAX_BATCHES_PER_RUN; batchIdx += 1) {
      const pendingQuery = {
        type: { $ne: 'ONLINE' },
        status: APPOINTMENT_STATUSES.PENDING_CONFIRMATION,
        $or: [
          { appointmentDate: { $lt: todayStr } },
          { appointmentDate: todayStr, appointmentTime: { $lt: currentTimeStr } },
        ],
      };
      if (pendingLastId > 0) pendingQuery.id = { $gt: pendingLastId };

      const pendingExpiredList = await Appointment.find(pendingQuery)
        .sort({ id: 1 })
        .limit(BATCH_SIZE)
        .lean();
      if (pendingExpiredList.length === 0) break;
      pendingLastId = pendingExpiredList[pendingExpiredList.length - 1].id || pendingLastId;

      for (const appt of pendingExpiredList) {
        const apptIdentifier = appt.id ?? String(appt._id);
        try {
          await stateService.transition({
            appointmentId: apptIdentifier,
            fromStatuses: [APPOINTMENT_STATUSES.PENDING_CONFIRMATION],
            toStatus: APPOINTMENT_STATUSES.EXPIRED,
            actor: { id: 0, role: 'SYSTEM' },
            extraFields: { note: 'Tự động chuyển sang Quá hạn do qua giờ/ngày hẹn mà chưa được xác nhận' },
          });
        } catch (err) {
          console.warn(`[noShowScan] Lỗi chuyển trạng thái EXPIRED cho lịch #${apptIdentifier}:`, err.message);
        }
      }

      if (pendingExpiredList.length < BATCH_SIZE) break;
    }

    // 2. Quá ngày: Lịch hẹn đã xác nhận (CONFIRMED) quá ngày hẹn -> chuyển COMPLETED (Đã xong)
    let confirmedLastId = 0;
    for (let batchIdx = 0; batchIdx < MAX_BATCHES_PER_RUN; batchIdx += 1) {
      const confirmedQuery = {
        type: { $ne: 'ONLINE' },
        status: APPOINTMENT_STATUSES.CONFIRMED,
        appointmentDate: { $lt: todayStr },
      };
      if (confirmedLastId > 0) confirmedQuery.id = { $gt: confirmedLastId };

      const confirmedPassedList = await Appointment.find(confirmedQuery)
        .sort({ id: 1 })
        .limit(BATCH_SIZE)
        .lean();
      if (confirmedPassedList.length === 0) break;
      confirmedLastId = confirmedPassedList[confirmedPassedList.length - 1].id || confirmedLastId;

      for (const appt of confirmedPassedList) {
        const apptIdentifier = appt.id ?? String(appt._id);
        try {
          await stateService.transition({
            appointmentId: apptIdentifier,
            fromStatuses: [APPOINTMENT_STATUSES.CONFIRMED],
            toStatus: APPOINTMENT_STATUSES.COMPLETED,
            actor: { id: 0, role: 'SYSTEM' },
            extraFields: { note: 'Tự động chuyển sang Đã xong do lịch hẹn đã xác nhận và đã qua ngày khám' },
          });
        } catch (err) {
          console.warn(`[noShowScan] Lỗi chuyển trạng thái COMPLETED cho lịch #${apptIdentifier}:`, err.message);
        }
      }

      if (confirmedPassedList.length < BATCH_SIZE) break;
    }

    // 3. Trong ngày hôm nay: Find appointments that are CONFIRMED but past shift end (batch-fetch shifts to avoid N+1)
    let todayLastId = 0;
    for (let batchIdx = 0; batchIdx < MAX_BATCHES_PER_RUN; batchIdx += 1) {
      const todayQuery = {
        type: { $ne: 'ONLINE' },
        status: APPOINTMENT_STATUSES.CONFIRMED,
        appointmentDate: todayStr,
        checkedIn: false,
      };
      if (todayLastId > 0) todayQuery.id = { $gt: todayLastId };

      const candidates = await Appointment.find(todayQuery)
        .sort({ id: 1 })
        .limit(BATCH_SIZE)
        .lean();
      if (candidates.length === 0) break;
      todayLastId = candidates[candidates.length - 1].id || todayLastId;

      const shiftIds = [...new Set(candidates.map((a) => a.shiftId).filter(Boolean))];
      const shifts = shiftIds.length > 0
        ? await DoctorShift.find({ id: { $in: shiftIds } }).select('id endTime').lean()
        : [];
      const shiftMap = new Map(shifts.map((s) => [s.id, s]));

      for (const appt of candidates) {
        const shift = shiftMap.get(appt.shiftId);
        const endTime = shift?.endTime || '20:00';

        const shiftEndUtc = parseClinicDateTimeToUtc(appt.appointmentDate, endTime, tz);

        // Grace period after shift end before marking NO_SHOW (e.g. 30 minutes)
        const gracePeriodMs = 30 * 60 * 1000;
        if (now.getTime() > shiftEndUtc.getTime() + gracePeriodMs) {
          // Transition to NO_SHOW via State Machine
          const apptIdentifier = appt.id ?? String(appt._id);
          try {
            await stateService.transition({
              appointmentId: apptIdentifier,
              fromStatuses: [APPOINTMENT_STATUSES.CONFIRMED],
              toStatus: APPOINTMENT_STATUSES.NO_SHOW,
              actor: { id: 0, role: 'SYSTEM' },
              extraFields: { note: 'Tự động đánh dấu No-show do bệnh nhân không đến khám trong ca trực' },
            });

            // Increment patient penalty counter & apply booking lock if threshold reached
            const patientUser = await User.findOne({ id: appt.patientId });
            if (patientUser) {
              patientUser.noShowCount = (patientUser.noShowCount || 0) + 1;

              const lockThreshold = env.cancelLockThreshold || 3;
              if (patientUser.noShowCount >= lockThreshold) {
                const lockDurationHours = env.bookingLockDurationHours || 24;
                patientUser.isBookingLocked = true;
                patientUser.bookingLockedAt = now;
                patientUser.bookingLockedUntil = new Date(now.getTime() + lockDurationHours * 3600 * 1000);
                patientUser.bookingLockedReason = `Đạt ngưỡng ${lockThreshold} lần không đến khám (No-show)`;

                await auditService.log({
                  actor: { id: 0, role: 'SYSTEM' },
                  action: AUDIT_ACTIONS.PATIENT_LOCKED,
                  target: { id: patientUser.id, role: 'Patient' },
                  note: `Khóa tài khoản bệnh nhân do No-show ${patientUser.noShowCount} lần`,
                });
              }

              await patientUser.save();
            }
          } catch (transErr) {
            console.warn(`[noShowScan] Lỗi chuyển trạng thái NO_SHOW cho lịch #${apptIdentifier}:`, transErr.message);
          }
        }
      }

      if (candidates.length < BATCH_SIZE) break;
    }
  } catch (err) {
    console.warn('[noShow.job] Error:', err.message);
  } finally {
    await releaseLock(JOB_LOCK_NAME).catch(() => {});
  }
}

function startNoShowJob(intervalMs = 60000) {
  if (noShowInterval) return;
  noShowInterval = setInterval(async () => {
    currentExecution = runNoShowScan();
    await currentExecution;
  }, intervalMs);

  if (typeof noShowInterval.unref === 'function') {
    noShowInterval.unref();
  }
}

async function stopNoShowJob() {
  if (noShowInterval) {
    clearInterval(noShowInterval);
    noShowInterval = null;
  }
  if (currentExecution) {
    await currentExecution;
    currentExecution = null;
  }
}

module.exports = {
  startNoShowJob,
  stopNoShowJob,
  runNoShowScan,
};

