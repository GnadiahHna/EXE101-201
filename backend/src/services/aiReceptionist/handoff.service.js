const crypto = require('crypto');
const { HandoffTicket } = require('../../models');
const { configService } = require('../../config/config.service');
const { HANDOFF_REASONS, HANDOFF_STATUSES, AUDIT_ACTIONS, ROLES } = require('../../constants/enums');

const VALID_HANDOFF_STATUSES = new Set(HANDOFF_STATUSES);
const VALID_HANDOFF_REASONS = new Set(HANDOFF_REASONS);
const { redactPII } = require('../../utils/chatText');
const { toClinicDateString } = require('../../utils/timezone');
const { normalizePhoneNumber } = require('../../utils/normalizers');
const { clock } = require('../clock.service');
const { notificationService } = require('../notification.service');
const outboxService = require('../outbox.service');
const { recordAudit } = require('../audit.service');
const ApiError = require('../../utils/ApiError');

function escapeHtml(value = '') {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function generateHandoffCode(now = clock.now()) {
  const datePart = toClinicDateString(now, configService.clinicTimeZone).replace(/-/g, '');
  const rand = crypto.randomBytes(2).toString('hex').toUpperCase();
  return `HO-${datePart}-${rand}`;
}

/**
 * Create a Receptionist HandoffTicket (with PII redaction, outbox email for emergencies, and staff notifications).
 */
async function createHandoffTicket({
  patientId = null,
  sessionId,
  reason = 'HUMAN_REQUEST',
  urgency = 'routine',
  summary,
  lastMessages = [],
  appointmentId = null,
  contact = null,
  req = null,
}) {
  if (!sessionId) {
    throw new ApiError(400, 'sessionId là bắt buộc khi tạo phiếu chuyển lễ tân');
  }

  const safeReason = HANDOFF_REASONS.includes(reason) ? reason : 'HUMAN_REQUEST';
  const safeUrgency = safeReason === 'EMERGENCY' ? 'emergency' : urgency || 'routine';
  const safeSummary = redactPII(String(summary || 'Khách hàng cần lễ tân hỗ trợ thêm.')).trim().slice(0, 800);

  const normalizedMessages = (Array.isArray(lastMessages) ? lastMessages : [])
    .slice(-5)
    .map((m) => ({
      role: String(m.role || 'user'),
      text: redactPII(String(m.text || '')).slice(0, 500),
      timestamp: m.timestamp || m.createdAt || clock.now(),
    }));

  // Avoid duplicate active NEW tickets for same session & reason unless upgrading to emergency
  const existingOpen = await HandoffTicket.findOne({
    sessionId,
    reason: safeReason,
    status: 'NEW',
  });
  if (existingOpen) {
    existingOpen.summary = safeSummary;
    existingOpen.lastMessages = normalizedMessages;
    if (appointmentId) existingOpen.appointmentId = Number(appointmentId);
    if (safeUrgency === 'emergency') existingOpen.urgency = 'emergency';
    await existingOpen.save();
    return { ticket: existingOpen, deduplicated: true };
  }

  const code = generateHandoffCode();
  const ticket = await HandoffTicket.create({
    code,
    patientId: patientId ? Number(patientId) : null,
    sessionId,
    reason: safeReason,
    urgency: safeUrgency,
    summary: safeSummary,
    lastMessages: normalizedMessages,
    appointmentId: appointmentId ? Number(appointmentId) : null,
    contact: contact || undefined,
    status: 'NEW',
  });

  // Audit log (never logs chat contents)
  await recordAudit({
    actor: {
      id: patientId ? Number(patientId) : 'GUEST',
      userId: patientId ? String(patientId) : 'GUEST',
      userType: patientId ? ROLES.PATIENT : 'Guest',
      actorType: 'chatbot',
    },
    action: AUDIT_ACTIONS.HANDOFF_CREATE,
    targetType: 'HandoffTicket',
    targetId: ticket.id,
    summary: `Handoff ${ticket.code} (${safeReason}, ${safeUrgency})`,
    req,
  }).catch(() => {});

  // Notify Receptionists in-app
  const isEmergency = safeUrgency === 'emergency' || safeReason === 'EMERGENCY';
  await notificationService
    .broadcastToRole({
      role: ROLES.RECEPTIONIST,
      title: isEmergency ? `🚨 CA KHẨN CẤP từ Chatbot (#${ticket.code})` : `Phiếu chuyển Lễ tân mới (#${ticket.code})`,
      message: `${isEmergency ? '[KHẨN CẤP] ' : ''}Lý do: ${safeReason}. Tóm tắt: ${safeSummary.slice(0, 140)}`,
      type: 'SYSTEM',
      link: '/receptionist/handoffs',
      metadata: {
        handoffId: ticket.id,
        handoffCode: ticket.code,
        reason: safeReason,
        urgency: safeUrgency,
      },
    })
    .catch(() => {});

  // Send email alert via Outbox for emergencies
  if (isEmergency) {
    const notifyEmails = configService.handoffNotifyEmails || [];
    const safeCodeHtml = escapeHtml(ticket.code);
    const safeReasonHtml = escapeHtml(safeReason);
    const safeSummaryHtml = escapeHtml(safeSummary);
    for (const email of notifyEmails) {
      await outboxService
        .recordEvent({
          eventType: 'HANDOFF_EMERGENCY_ALERT',
          channel: 'EMAIL',
          payload: {
            to: email,
            subject: `[KHẨN CẤP - ${configService.clinicName}] Phiếu chuyển lễ tân #${ticket.code}`,
            html: `<h3>Cảnh báo ca khẩn cấp từ AI Lễ tân (#${safeCodeHtml})</h3>
<p><strong>Lý do:</strong> ${safeReasonHtml}</p>
<p><strong>Tóm tắt đã ẩn danh PII:</strong> ${safeSummaryHtml}</p>
<p>Vui lòng truy cập hàng đợi lễ tân <code>/receptionist/handoffs</code> để kiểm tra ngay.</p>`,
          },
        })
        .catch(() => {});
    }
  }

  return { ticket, deduplicated: false };
}

/**
 * List HandoffTickets for Receptionist/Admin queue:
 * prioritize NEW -> ACKED -> RESOLVED and emergency -> urgent -> routine -> info in MongoDB before limit.
 */
async function listHandoffTickets({ status = 'ALL', reason = 'ALL', limit = 50 } = {}) {
  const filter = {};
  const statusStr = typeof status === 'string' ? status.trim().toUpperCase() : '';
  if (statusStr === 'OPEN') {
    filter.status = { $in: ['NEW', 'ACKED'] };
  } else if (VALID_HANDOFF_STATUSES.has(statusStr)) {
    filter.status = statusStr;
  }
  const reasonStr = typeof reason === 'string' ? reason.trim().toUpperCase() : '';
  if (VALID_HANDOFF_REASONS.has(reasonStr)) {
    filter.reason = reasonStr;
  }

  const maxLimit = Math.min(Math.max(Number(limit) || 50, 1), 200);
  const tickets = await HandoffTicket.aggregate([
    { $match: filter },
    {
      $addFields: {
        _statusRank: {
          $switch: {
            branches: [
              { case: { $eq: ['$status', 'NEW'] }, then: 0 },
              { case: { $eq: ['$status', 'ACKED'] }, then: 1 },
              { case: { $eq: ['$status', 'RESOLVED'] }, then: 2 },
            ],
            default: 9,
          },
        },
        _urgencyRank: {
          $switch: {
            branches: [
              { case: { $eq: ['$urgency', 'emergency'] }, then: 0 },
              { case: { $eq: ['$urgency', 'urgent'] }, then: 1 },
              { case: { $eq: ['$urgency', 'routine'] }, then: 2 },
              { case: { $eq: ['$urgency', 'info'] }, then: 3 },
            ],
            default: 9,
          },
        },
      },
    },
    { $sort: { _statusRank: 1, _urgencyRank: 1, createdAt: 1, id: 1 } },
    { $limit: maxLimit },
    { $project: { _statusRank: 0, _urgencyRank: 0 } },
  ]);

  const nowMs = clock.now().getTime();
  const enriched = tickets.map((t) => ({
    ...t,
    waitingMinutes: Math.max(0, Math.round((nowMs - new Date(t.createdAt).getTime()) / 60000)),
  }));

  const newCount = await HandoffTicket.countDocuments({ status: 'NEW' });
  const emergencyNewCount = await HandoffTicket.countDocuments({ status: 'NEW', urgency: 'emergency' });

  return {
    tickets: enriched,
    counts: {
      newCount,
      emergencyNewCount,
    },
  };
}

/**
 * Receptionist acknowledges a handoff ticket.
 */
async function ackHandoffTicket(actor, ticketId, req = null) {
  const staffId = Number(actor?.id || actor?.userId);
  const id = Number(ticketId);
  const ticket = await HandoffTicket.findOne({ id });
  if (!ticket) {
    throw new ApiError(404, 'Không tìm thấy phiếu chuyển lễ tân', 'HANDOFF_NOT_FOUND');
  }
  if (ticket.status === 'RESOLVED') {
    throw new ApiError(409, 'Phiếu này đã được xử lý hoàn tất', 'ALREADY_RESOLVED');
  }

  if (ticket.status === 'ACKED') {
    return ticket;
  }

  ticket.status = 'ACKED';
  ticket.assignedTo = staffId;
  ticket.ackedAt = clock.now();
  await ticket.save();

  await recordAudit({
    actor,
    action: AUDIT_ACTIONS.HANDOFF_ACK,
    targetType: 'HandoffTicket',
    targetId: ticket.id,
    summary: `Receptionist #${staffId} acknowledged handoff ${ticket.code}`,
    req,
  }).catch(() => {});

  return ticket;
}

/**
 * Receptionist resolves a handoff ticket and optionally replies to patient via Notification Center.
 */
async function resolveHandoffTicket(actor, ticketId, { resolutionNote = '', replyToPatient = true } = {}, req = null) {
  const staffId = Number(actor?.id || actor?.userId);
  const id = Number(ticketId);
  const ticket = await HandoffTicket.findOne({ id });
  if (!ticket) {
    throw new ApiError(404, 'Không tìm thấy phiếu chuyển lễ tân', 'HANDOFF_NOT_FOUND');
  }

  const cleanNote = String(resolutionNote || '').trim().slice(0, 1000);
  if (!cleanNote) {
    throw new ApiError(400, 'Vui lòng nhập ghi chú xử lý phiếu', 'RESOLUTION_NOTE_REQUIRED');
  }

  ticket.status = 'RESOLVED';
  ticket.assignedTo = ticket.assignedTo || staffId;
  ticket.ackedAt = ticket.ackedAt || clock.now();
  ticket.resolvedAt = clock.now();
  ticket.resolutionNote = cleanNote;

  let notifiedPatient = false;
  if (replyToPatient && ticket.patientId) {
    await notificationService
      .notifyUser({
        userId: ticket.patientId,
        title: `Phản hồi từ Lễ tân (${ticket.code})`,
        message: cleanNote,
        type: 'SYSTEM',
        link: '/chatbot',
        metadata: {
          handoffId: ticket.id,
          handoffCode: ticket.code,
        },
        sendEmail: false,
      })
      .then(() => {
        notifiedPatient = true;
      })
      .catch(() => {});
  }

  ticket.repliedToPatient = notifiedPatient;
  await ticket.save();

  await recordAudit({
    actor,
    action: AUDIT_ACTIONS.HANDOFF_RESOLVE,
    targetType: 'HandoffTicket',
    targetId: ticket.id,
    summary: `Resolved handoff ${ticket.code}`,
    req,
  }).catch(() => {});

  return ticket;
}

/**
 * Guest (or patient) submits callback phone number for a HandoffTicket scoped to their sessionId/userId.
 */
async function submitHandoffContact({ ticketCode, sessionId, user = null, phone, name = '', note = '' }) {
  const cleanCode = String(ticketCode || '').trim();
  if (!cleanCode) {
    throw new ApiError(400, 'Thiếu mã phiếu chuyển lễ tân');
  }
  const cleanPhone = normalizePhoneNumber(phone, { required: true });

  const ticket = await HandoffTicket.findOne({ code: cleanCode });
  if (!ticket) {
    throw new ApiError(404, 'Không tìm thấy phiếu hỗ trợ');
  }

  const actorUserId = user?.id ? Number(user.id) : null;
  const ownsByUser = actorUserId && ticket.patientId && Number(ticket.patientId) === actorUserId;
  const ownsBySession = sessionId && ticket.sessionId === sessionId;

  if (!ownsByUser && !ownsBySession) {
    throw new ApiError(404, 'Không tìm thấy phiếu hỗ trợ');
  }

  ticket.contact = {
    phone: cleanPhone,
    name: name ? String(name).trim().slice(0, 80) : null,
    note: note ? redactPII(String(note).trim()).slice(0, 200) : null,
  };
  await ticket.save();
  return {
    code: ticket.code,
    status: ticket.status,
    contactSaved: true,
  };
}

/**
 * Get handoff ticket status scoped strictly to owning user or session (IDOR-safe).
 */
async function getScopedHandoffTicket({ ticketCode, sessionId, user = null }) {
  const ticket = await HandoffTicket.findOne({ code: String(ticketCode || '').trim() }).lean();
  if (!ticket) return null;

  const actorUserId = user?.id ? Number(user.id) : null;
  const ownsByUser = actorUserId && ticket.patientId && Number(ticket.patientId) === actorUserId;
  const ownsBySession = sessionId && ticket.sessionId === sessionId;

  if (!ownsByUser && !ownsBySession) {
    throw new ApiError(404, 'Không tìm thấy phiếu hỗ trợ');
  }

  return {
    id: ticket.id,
    code: ticket.code,
    reason: ticket.reason,
    urgency: ticket.urgency,
    status: ticket.status,
    resolutionNote: ticket.resolutionNote || null,
    repliedToPatient: Boolean(ticket.repliedToPatient),
    hasContact: Boolean(ticket.contact?.phone),
    createdAt: ticket.createdAt,
  };
}

module.exports = {
  escapeHtml,
  createHandoffTicket,
  listHandoffTickets,
  ackHandoffTicket,
  resolveHandoffTicket,
  submitHandoffContact,
  getScopedHandoffTicket,
};
