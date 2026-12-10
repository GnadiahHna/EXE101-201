const crypto = require('crypto');
const { ChatSession, AuditLog } = require('../../models');
const { configService } = require('../../config/config.service');
const { AUDIT_ACTIONS } = require('../../constants/enums');
const { redactPII } = require('../../utils/chatText');
const { toClinicDateString, parseClinicDateTimeToUtc } = require('../../utils/timezone');
const { clock } = require('../clock.service');

function buildNewExpiry(minutes) {
  // MongoDB's background TTL monitor checks `expiresAt` against real wall clock time.
  // Clamping to at least `Date.now()` prevents tests using historical FakeClocks (e.g. 2026-06-15)
  // from having active ChatSession documents swept mid-turn by `mongod`.
  return new Date(Math.max(clock.now().getTime(), Date.now()) + minutes * 60 * 1000);
}

/**
 * Load or create server-side ChatSession (TTL 30m).
 * Enforces cross-user session isolation: if a sessionId belongs to a different userId, generates a fresh sessionId.
 */
async function getOrCreateSession({ sessionId = '', user = null, channel = 'web' } = {}) {
  const actorUserId = user?.id ? Number(user.id) : null;
  const ttlMinutes = configService.chatSessionTtlMinutes || 30;
  const now = clock.now();
  const cleanSid = String(sessionId || '').trim();

  if (cleanSid) {
    const existing = await ChatSession.findOne({ sessionId: cleanSid });
    if (existing) {
      // Cross-user isolation: never reuse another authenticated user's session
      if (existing.userId && actorUserId && Number(existing.userId) !== actorUserId) {
        return createFreshSession({ userId: actorUserId, channel, ttlMinutes, now });
      }
      if (existing.userId && !actorUserId) {
        // Logged-out client sending an authenticated session's ID: isolate into fresh guest session
        return createFreshSession({ userId: null, channel, ttlMinutes, now });
      }
      // Attach newly logged-in userId to previously anonymous session, clearing stale actions
      if (!existing.userId && actorUserId) {
        existing.userId = actorUserId;
        existing.pendingAction = null;
      }

      // Expire overdue pendingAction automatically
      if (
        existing.pendingAction &&
        existing.pendingAction.status === 'PENDING' &&
        existing.pendingAction.expiresAt &&
        now.getTime() > new Date(existing.pendingAction.expiresAt).getTime()
      ) {
        existing.pendingAction.status = 'EXPIRED';
      }

      existing.expiresAt = buildNewExpiry(ttlMinutes);
      await existing.save();
      return existing;
    }
  }

  return createFreshSession({
    sessionId: cleanSid || undefined,
    userId: actorUserId,
    channel,
    ttlMinutes,
    now,
  });
}

async function createFreshSession({ sessionId, userId = null, channel = 'web', ttlMinutes = 30 } = {}) {
  const newSid = sessionId || `cs_${crypto.randomBytes(12).toString('hex')}`;
  return ChatSession.create({
    sessionId: newSid,
    userId: userId ? Number(userId) : null,
    channel,
    turns: [],
    listedAppointments: [],
    slotOptions: [],
    pendingAction: null,
    consecutiveKbMisses: 0,
    expiresAt: buildNewExpiry(ttlMinutes),
  });
}

function appendTurns(session, userText, assistantText, assistantIntent = null) {
  const now = clock.now();
  const cleanUser = redactPII(String(userText || '')).trim().slice(0, 500);
  const cleanBot = String(assistantText || '').trim().slice(0, 1200);
  if (cleanUser) {
    session.turns.push({ role: 'user', text: cleanUser, intent: assistantIntent || null, createdAt: now });
  }
  if (cleanBot) {
    session.turns.push({ role: 'assistant', text: cleanBot, intent: assistantIntent || null, createdAt: now });
  }
  if (session.turns.length > 10) {
    session.turns = session.turns.slice(-10);
  }
}

/**
 * Store user's fetched appointments in session indexed 1..n.
 * Returns ONLY sanitized fields (never exposing raw appointmentId/shiftId/slotId to LLM).
 */
function saveListedAppointments(session, rawAppointments = []) {
  const mapped = rawAppointments.slice(0, 10).map((a, idx) => ({
    index: idx + 1,
    appointmentId: Number(a.id),
    appointmentNo: a.appointmentNo,
    appointmentDate: a.appointmentDate,
    appointmentTime: a.appointmentTime,
    doctorId: Number(a.doctorId),
    doctorName: a.doctorName || 'Bác sĩ',
    specialtyId: a.specialtyId ? Number(a.specialtyId) : null,
    specialtyName: a.specialtyName || '',
    status: a.status,
    type: a.type || 'OFFLINE',
    finalAmount: Number(a.finalAmount || 0),
    patientCount: Array.isArray(a.patients) && a.patients.length > 0 ? a.patients.length : 1,
    rescheduleCount: Number(a.rescheduleCount || 0),
  }));
  session.listedAppointments = mapped;

  return mapped.map((item) => ({
    index: item.index,
    appointmentNo: item.appointmentNo,
    date: item.appointmentDate,
    time: item.appointmentTime,
    doctorName: item.doctorName,
    specialtyName: item.specialtyName,
    status: item.status,
    type: item.type,
    patientCount: item.patientCount,
    rescheduleCount: item.rescheduleCount,
    finalAmount: item.finalAmount,
  }));
}

/**
 * Assign opaque optionId (opt_xxxx) for each available slot option and persist raw IDs server-side only.
 */
function saveSlotOptions(session, rawSlots = []) {
  const stored = rawSlots.slice(0, 5).map((s) => ({
    optionId: `opt_${crypto.randomBytes(4).toString('hex')}`,
    shiftId: Number(s.shiftId),
    slotId: Number(s.slotId),
    slotIds: Array.isArray(s.slotIds) && s.slotIds.length > 0 ? s.slotIds.map(Number) : [Number(s.slotId)],
    date: s.date,
    startTime: s.startTime,
    endTime: s.endTime,
    shiftType: s.shiftType || null,
    doctorId: Number(s.doctorId),
    doctorName: s.doctorName || 'Bác sĩ chuyên khoa',
    specialtyId: s.specialtyId ? Number(s.specialtyId) : null,
    specialtyName: s.specialtyName || '',
    consultationFee: Number(s.consultationFee || 0),
  }));
  session.slotOptions = stored;

  return stored.map((o) => ({
    optionId: o.optionId,
    date: o.date,
    startTime: o.startTime,
    endTime: o.endTime,
    shiftType: o.shiftType,
    doctorName: o.doctorName,
    specialtyId: o.specialtyId,
    specialtyName: o.specialtyName,
    consultationFee: o.consultationFee,
  }));
}

function createPendingActionData({
  type,
  userId,
  appointmentId,
  appointmentNo,
  targetOptionId = null,
  targetShiftId = null,
  targetSlotIds = [],
  reason = '',
  preview = {},
  warnings = [],
}) {
  const now = clock.now();
  const ttlMinutes = configService.pendingActionTtlMinutes || 10;
  return {
    pendingActionId: `pa_${crypto.randomBytes(6).toString('hex')}`,
    type,
    status: 'PENDING',
    userId: Number(userId),
    appointmentId: Number(appointmentId),
    appointmentNo,
    targetOptionId,
    targetShiftId: targetShiftId ? Number(targetShiftId) : null,
    targetSlotIds: Array.isArray(targetSlotIds) ? targetSlotIds.map(Number) : [],
    reason: String(reason || '').slice(0, 300),
    preview,
    warnings,
    idempotencyKey: `idem_${crypto.randomBytes(8).toString('hex')}`,
    createdAt: now,
    expiresAt: new Date(now.getTime() + ttlMinutes * 60 * 1000),
    executedAt: null,
    resultSummary: null,
  };
}

/**
 * Project pendingAction to public client-safe fields only (never exposing internal IDs or resultSummary).
 */
function toPublicPendingAction(pendingAction) {
  if (!pendingAction) return null;
  return {
    pendingActionId: pendingAction.pendingActionId,
    type: pendingAction.type,
    status: pendingAction.status,
    idempotencyKey: pendingAction.idempotencyKey,
    expiresAt: pendingAction.expiresAt,
    preview: pendingAction.preview,
    warnings: Array.isArray(pendingAction.warnings) ? pendingAction.warnings : [],
  };
}

/**
 * Strictly read-only lookup for GET /api/chat/sessions/:sessionId.
 * Never creates or mutates ChatSession documents and isolates cross-user/logged-out access.
 */
async function getSessionReadOnly({ sessionId = '', user = null } = {}) {
  const actorUserId = user?.id ? Number(user.id) : null;
  const now = clock.now();
  const cleanSid = String(sessionId || '').trim();

  const existing = cleanSid ? await ChatSession.findOne({ sessionId: cleanSid }).lean() : null;
  if (!existing) {
    return {
      session: null,
      sessionId: cleanSid || '',
      pendingAction: null,
      handoffTicketCode: null,
      isolated: false,
    };
  }

  // Cross-user / logged-out isolation: never expose another user's session state
  if (existing.userId && (!actorUserId || Number(existing.userId) !== actorUserId)) {
    return {
      session: null,
      sessionId: `cs_${crypto.randomBytes(12).toString('hex')}`,
      pendingAction: null,
      handoffTicketCode: null,
      isolated: true,
    };
  }

  let publicPendingAction = null;
  const rawAction = existing.pendingAction;
  // Authenticated user inspecting a previously anonymous session must not receive stale guest actions
  const canExposePendingAction = Boolean(existing.userId || !actorUserId);
  if (canExposePendingAction && rawAction && rawAction.status === 'PENDING') {
    const expiresAtMs = rawAction.expiresAt ? new Date(rawAction.expiresAt).getTime() : null;
    if (!expiresAtMs || now.getTime() <= expiresAtMs) {
      publicPendingAction = toPublicPendingAction(rawAction);
    }
  }

  return {
    session: existing,
    sessionId: existing.sessionId,
    pendingAction: publicPendingAction,
    handoffTicketCode: existing.handoffTicketCode || null,
    isolated: false,
  };
}

/**
 * Count how many write actions (CHAT_RESCHEDULE_APPOINTMENT, CHAT_CANCEL_APPOINTMENT)
 * an authenticated patient executed today via chatbot.
 */
async function countUserChatActionsToday(userId) {
  if (!userId) return 0;
  const tz = configService.clinicTimeZone || 'Asia/Ho_Chi_Minh';
  const todayStr = toClinicDateString(clock.now(), tz);
  const dayStartUtc = parseClinicDateTimeToUtc(todayStr, '00:00', tz);

  return AuditLog.countDocuments({
    actorId: Number(userId),
    action: {
      $in: [AUDIT_ACTIONS.CHAT_RESCHEDULE_APPOINTMENT, AUDIT_ACTIONS.CHAT_CANCEL_APPOINTMENT],
    },
    createdAt: { $gte: dayStartUtc },
  });
}

module.exports = {
  getOrCreateSession,
  getSessionReadOnly,
  toPublicPendingAction,
  appendTurns,
  saveListedAppointments,
  saveSlotOptions,
  createPendingActionData,
  countUserChatActionsToday,
};
