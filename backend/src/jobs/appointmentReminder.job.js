const crypto = require('crypto');
const jwt = require('jsonwebtoken');
const { Appointment, User } = require('../models');
const { APPOINTMENT_STATUSES } = require('../constants/enums');
const env = require('../config/env');
const { clock } = require('../services/clock.service');
const { acquireLock, releaseLock } = require('../utils/jobLock');
const { notificationService } = require('../services/notification.service');
const { parseClinicDateTimeToUtc } = require('../utils/timezone');

const JOB_LOCK_NAME = 'appointment_reminder_job';
const LOCK_TTL_MS = 120000; // 2 minutes
const BATCH_SIZE = 100;
const MAX_BATCHES_PER_RUN = 10;

let reminderInterval = null;
let currentExecution = null;

/**
 * Generate a signed one-time reminder token for quick confirmation/cancellation via email link.
 *
 * @param {object} appointment
 * @param {string} action - 'CONFIRM' | 'CANCEL'
 * @returns {string} Signed token
 */
function getReminderTokenSecret() {
  if (!env.jwtSecret) {
    throw new Error('JWT_SECRET must be configured to sign reminder action tokens');
  }
  return crypto
    .createHmac('sha256', env.jwtSecret)
    .update('clinic_reminder_action_token_v1')
    .digest('hex');
}

function generateReminderActionToken(appointment, action) {
  return jwt.sign(
    {
      typ: 'reminder_action',
      appointmentId: appointment.id,
      appointmentNo: appointment.appointmentNo,
      patientId: appointment.patientId,
      action,
    },
    getReminderTokenSecret(),
    { expiresIn: '48h' },
  );
}

function verifyReminderActionToken(token) {
  const decoded = jwt.verify(token, getReminderTokenSecret());
  if (decoded?.typ !== 'reminder_action') {
    throw new Error('Invalid reminder action token type');
  }
  return decoded;
}

/**
 * Run reminder scan once.
 */
async function runReminderScan() {
  const lock = await acquireLock(JOB_LOCK_NAME, LOCK_TTL_MS).catch(() => ({ acquired: false }));
  if (!lock || !lock.acquired) return;

  try {
    const now = clock.now();
    const tz = env.clinicTimeZone || 'Asia/Ho_Chi_Minh';

    // Find CONFIRMED in-person appointments in a bounded window covering T-24h / T-2h + timezone drift
    const todayStr = now.toISOString().slice(0, 10);
    const maxDateStr = new Date(now.getTime() + 3 * 24 * 3600 * 1000).toISOString().slice(0, 10);
    let lastId = 0;

    for (let batchIdx = 0; batchIdx < MAX_BATCHES_PER_RUN; batchIdx += 1) {
      const query = {
        type: { $ne: 'ONLINE' },
        status: APPOINTMENT_STATUSES.CONFIRMED,
        appointmentDate: { $gte: todayStr, $lte: maxDateStr },
      };
      if (lastId > 0) query.id = { $gt: lastId };

      const appointments = await Appointment.find(query)
        .sort({ id: 1 })
        .limit(BATCH_SIZE)
        .lean();

      if (appointments.length === 0) break;
      lastId = appointments[appointments.length - 1].id || lastId;

      const dueItems = [];
      for (const appt of appointments) {
        if (!appt.appointmentDate || !appt.appointmentTime) continue;

        const apptTimeUtc = parseClinicDateTimeToUtc(appt.appointmentDate, appt.appointmentTime, tz);
        const hoursUntil = (apptTimeUtc.getTime() - now.getTime()) / (3600 * 1000);

        const sentReminders = Array.isArray(appt.remindersSent) ? appt.remindersSent : [];
        const hasSent24h = sentReminders.some((r) => r.type === 'T-24H');
        const hasSent2h = sentReminders.some((r) => r.type === 'T-2H');

        if (hoursUntil <= 26 && hoursUntil >= 20 && !hasSent24h) {
          dueItems.push({ appt, reminderType: 'T-24H' });
        } else if (hoursUntil <= 3 && hoursUntil >= 1 && !hasSent2h) {
          dueItems.push({ appt, reminderType: 'T-2H' });
        }
      }

      if (dueItems.length > 0) {
        const patientIds = [...new Set(dueItems.map((d) => d.appt.patientId).filter(Boolean))];
        const patients = patientIds.length > 0
          ? await User.find({ id: { $in: patientIds } }).select('id email fullName').lean()
          : [];
        const patientMap = new Map(patients.map((p) => [p.id, p]));

        for (const { appt, reminderType } of dueItems) {
          await sendReminder(appt, reminderType, patientMap.get(appt.patientId) || null);
        }
      }

      if (appointments.length < BATCH_SIZE) break;
    }
  } catch (err) {
    console.warn('[appointmentReminder.job] Run error:', err.message);
  } finally {
    await releaseLock(JOB_LOCK_NAME).catch(() => {});
  }
}

/**
 * Send milestone reminder and atomically record in remindersSent[] to guarantee idempotency.
 */
async function sendReminder(appt, reminderType, preloadedPatient = null) {
  const patient = preloadedPatient || await User.findOne({ id: appt.patientId }).select('id email fullName').lean();
  if (!patient) return;

  const timeLabel = reminderType === 'T-24H' ? '24 giờ' : '2 giờ';
  const title = `Nhắc lịch khám trước ${timeLabel}`;
  const message = `Lịch khám #${appt.appointmentNo} của bạn sẽ diễn ra vào lúc ${appt.appointmentTime} ngày ${appt.appointmentDate}.`;

  // Atomic update: only send if this reminderType hasn't been added yet
  const updated = await Appointment.findOneAndUpdate(
    {
      id: appt.id,
      'remindersSent.type': { $ne: reminderType },
    },
    {
      $push: {
        remindersSent: {
          type: reminderType,
          sentAt: clock.now(),
          channel: 'email',
        },
      },
    },
    { returnDocument: 'after' },
  );

  if (!updated) return; // Already sent by another concurrent pass

  // Never store raw signed JWT action tokens inside Notification metadata
  await notificationService.notifyUser({
    userId: patient.id,
    title,
    message: `${message} Bạn có thể xác nhận lại lịch hoặc hủy nếu có việc đột xuất.`,
    type: 'REMINDER',
    link: `/appointments/${appt.id}`,
    metadata: {
      appointmentId: appt.id,
      reminderType,
    },
    sendEmail: false,
  });
}

function startReminderJob(intervalMs = 60000) {
  if (reminderInterval) return;
  reminderInterval = setInterval(async () => {
    currentExecution = runReminderScan();
    await currentExecution;
  }, intervalMs);

  if (typeof reminderInterval.unref === 'function') {
    reminderInterval.unref();
  }
}

async function stopReminderJob() {
  if (reminderInterval) {
    clearInterval(reminderInterval);
    reminderInterval = null;
  }
  if (currentExecution) {
    await currentExecution;
    currentExecution = null;
  }
}

module.exports = {
  startReminderJob,
  stopReminderJob,
  runReminderScan,
  generateReminderActionToken,
  verifyReminderActionToken,
};

