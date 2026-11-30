const { ChatSession } = require('../../models');
const { configService } = require('../../config/config.service');
const { ROLES } = require('../../constants/enums');
const { clock } = require('../clock.service');
const patientAppointmentService = require('../patientAppointment.service');
const sessionService = require('./session.service');
const ApiError = require('../../utils/ApiError');

/**
 * Execute a previously proposed pendingAction (RESCHEDULE or CANCEL) ONLY after explicit user confirmation.
 * Enforces:
 * - Authenticated Patient JWT
 * - Strict ownership check (userId must match pendingAction.userId)
 * - Idempotency (returns saved result if already EXECUTED)
 * - 10-minute expiration window
 * - Daily action cap (CHAT_MAX_ACTIONS_PER_DAY)
 * - Atomic state lock (PENDING -> PROCESSING -> EXECUTED)
 * - Live re-validation of slot availability and business policies
 */
async function confirmPendingAction({ user, pendingActionId, idempotencyKey = null, req = null }) {
  if (!user || user.userType !== ROLES.PATIENT || !user.id) {
    throw new ApiError(403, 'Chỉ bệnh nhân đã đăng nhập mới có quyền xác nhận thao tác lịch hẹn', 'FORBIDDEN_ROLE');
  }

  const cleanActionId = String(pendingActionId || '').trim();
  if (!cleanActionId) {
    throw new ApiError(400, 'Thiếu mã xác nhận thao tác (pendingActionId)', 'MISSING_PENDING_ACTION_ID');
  }

  const actorUserId = Number(user.id);
  const now = clock.now();

  // Look up session scoped strictly to this action AND this user (IDOR safe: return 404 for other users)
  const existingSession = await ChatSession.findOne({
    'pendingAction.pendingActionId': cleanActionId,
    'pendingAction.userId': actorUserId,
  });

  if (!existingSession || !existingSession.pendingAction) {
    throw new ApiError(404, 'Không tìm thấy yêu cầu xác nhận hợp lệ', 'PENDING_ACTION_NOT_FOUND');
  }

  const action = existingSession.pendingAction;

  if (idempotencyKey && action.idempotencyKey && String(idempotencyKey) !== String(action.idempotencyKey)) {
    throw new ApiError(400, 'Idempotency key không khớp với thao tác chờ xác nhận', 'IDEMPOTENCY_KEY_MISMATCH');
  }

  // Idempotent replay check
  if (action.status === 'EXECUTED') {
    return {
      idempotent: true,
      pendingActionId: action.pendingActionId,
      type: action.type,
      status: 'EXECUTED',
      result: action.resultSummary,
      message: 'Thao tác này đã được xác nhận trước đó.',
    };
  }

  if (action.status === 'CANCELLED') {
    throw new ApiError(409, 'Thao tác này đã bị hủy trước khi xác nhận', 'PENDING_ACTION_CANCELLED');
  }

  if (action.status === 'EXPIRED' || (action.expiresAt && now.getTime() > new Date(action.expiresAt).getTime())) {
    if (action.status !== 'EXPIRED') {
      await ChatSession.updateOne(
        { sessionId: existingSession.sessionId, 'pendingAction.pendingActionId': cleanActionId },
        { $set: { 'pendingAction.status': 'EXPIRED' } },
      );
    }
    throw new ApiError(
      410,
      'Yêu cầu xác nhận đã hết hạn (quá 10 phút). Vui lòng nhắn lại với trợ lý để kiểm tra khung giờ mới.',
      'PENDING_ACTION_EXPIRED',
    );
  }

  // Daily write action limit check
  const maxActions = configService.chatMaxActionsPerDay || 5;
  const usedToday = await sessionService.countUserChatActionsToday(actorUserId);
  if (usedToday >= maxActions) {
    throw new ApiError(
      429,
      `Bạn đã sử dụng hết ${maxActions} lượt đổi/hủy lịch qua trợ lý chat trong ngày hôm nay.`,
      'CHAT_ACTION_DAILY_LIMIT_EXCEEDED',
    );
  }

  // Atomic transition PENDING -> PROCESSING to block concurrent double-clicks
  const locked = await ChatSession.findOneAndUpdate(
    {
      sessionId: existingSession.sessionId,
      'pendingAction.pendingActionId': cleanActionId,
      'pendingAction.userId': actorUserId,
      'pendingAction.status': 'PENDING',
    },
    {
      $set: { 'pendingAction.status': 'PROCESSING' },
    },
    { returnDocument: 'after' },
  );

  if (!locked) {
    // Re-read to handle race between 2 simultaneous clicks
    const fresh = await ChatSession.findOne({ sessionId: existingSession.sessionId }).lean();
    if (fresh?.pendingAction?.status === 'EXECUTED') {
      return {
        idempotent: true,
        pendingActionId: cleanActionId,
        type: fresh.pendingAction.type,
        status: 'EXECUTED',
        result: fresh.pendingAction.resultSummary,
        message: 'Thao tác này đã được xác nhận trước đó.',
      };
    }
    throw new ApiError(409, 'Yêu cầu xác nhận đang được xử lý, vui lòng đợi giây lát', 'CONCURRENT_CONFIRMATION');
  }

  try {
    let execResult = null;
    if (action.type === 'RESCHEDULE') {
      const firstSlotId = Array.isArray(action.targetSlotIds) && action.targetSlotIds.length > 0
        ? action.targetSlotIds[0]
        : null;

      const reschedRes = await patientAppointmentService.rescheduleAppointmentByPatient(
        user,
        action.appointmentId,
        {
          newShiftId: action.targetShiftId,
          newSlotId: firstSlotId,
          reason: action.reason || 'Bệnh nhân xác nhận đổi lịch qua AI Lễ tân',
          actorType: 'chatbot',
          source: 'chatbot',
        },
      );

      execResult = {
        actionType: 'RESCHEDULE',
        oldAppointmentId: reschedRes.oldAppointmentId,
        newAppointmentId: reschedRes.newAppointmentId,
        newAppointmentNo: reschedRes.appointment?.appointmentNo,
        newDate: reschedRes.appointment?.appointmentDate,
        newTime: reschedRes.appointment?.appointmentTime,
        waitlistNotifiedCount: reschedRes.waitlistNotifiedCount || 0,
        message: `Đổi lịch thành công! Mã lịch mới của bạn là #${reschedRes.appointment?.appointmentNo} vào ${reschedRes.appointment?.appointmentTime} ngày ${reschedRes.appointment?.appointmentDate}.`,
      };
    } else if (action.type === 'CANCEL') {
      const cancelRes = await patientAppointmentService.cancelPatientAppointment(
        user,
        action.appointmentId,
        { reason: action.reason || 'Bệnh nhân xác nhận hủy lịch qua AI Lễ tân' },
        req,
        { actorType: 'chatbot', actionSource: 'chatbot' },
      );

      execResult = {
        actionType: 'CANCEL',
        appointmentId: action.appointmentId,
        appointmentNo: cancelRes?.appointmentNo || action.appointmentNo,
        status: cancelRes?.status || 'CANCELLED',
        message: `Đã hủy lịch hẹn #${cancelRes?.appointmentNo || action.appointmentNo} thành công và giải phóng khung giờ khám.`,
      };
    } else {
      throw new ApiError(400, `Loại thao tác không được hỗ trợ: ${action.type}`, 'UNSUPPORTED_ACTION_TYPE');
    }

    await ChatSession.updateOne(
      { sessionId: existingSession.sessionId, 'pendingAction.pendingActionId': cleanActionId },
      {
        $set: {
          'pendingAction.status': 'EXECUTED',
          'pendingAction.executedAt': clock.now(),
          'pendingAction.resultSummary': execResult,
          actionTaken: true,
        },
      },
    );

    return {
      idempotent: false,
      pendingActionId: cleanActionId,
      type: action.type,
      status: 'EXECUTED',
      result: execResult,
      message: execResult.message,
    };
  } catch (err) {
    // Mark expired if target slot was lost to concurrency or policy blocked, so stale proposal cannot be reused
    const nextStatus = [
      'SLOT_ALREADY_BOOKED',
      'NO_AVAILABLE_SLOTS',
      'INVALID_STATE',
      'RESCHEDULE_TOO_LATE',
      'CANCEL_TOO_LATE',
      'DOCTOR_CHANGE_REQUIRES_STAFF',
      'PAYMENT_DIFFERENCE_REQUIRES_STAFF',
      'PAID_APPOINTMENT_RESCHEDULE_REQUIRES_STAFF',
      'SPECIALTY_MISMATCH',
    ].includes(err?.code)
      ? 'EXPIRED'
      : 'PENDING';

    await ChatSession.updateOne(
      { sessionId: existingSession.sessionId, 'pendingAction.pendingActionId': cleanActionId },
      { $set: { 'pendingAction.status': nextStatus } },
    ).catch(() => {});

    throw err;
  }
}

/**
 * Allow user to dismiss ("Giữ nguyên") a pending action explicitly without touching Appointments.
 */
async function dismissPendingAction({ user, pendingActionId }) {
  if (!user || user.userType !== ROLES.PATIENT || !user.id) {
    throw new ApiError(403, 'Chỉ bệnh nhân đã đăng nhập mới có quyền thực hiện thao tác này', 'FORBIDDEN_ROLE');
  }
  const cleanActionId = String(pendingActionId || '').trim();
  const actorUserId = Number(user.id);

  const updated = await ChatSession.findOneAndUpdate(
    {
      'pendingAction.pendingActionId': cleanActionId,
      'pendingAction.userId': actorUserId,
      'pendingAction.status': 'PENDING',
    },
    {
      $set: { 'pendingAction.status': 'CANCELLED' },
    },
    { returnDocument: 'after' },
  );

  if (!updated) {
    throw new ApiError(404, 'Không tìm thấy đề xuất đang chờ hoặc đã được xử lý trước đó', 'PENDING_ACTION_NOT_FOUND');
  }

  return {
    pendingActionId: cleanActionId,
    status: 'CANCELLED',
    message: 'Đã giữ nguyên lịch hẹn hiện tại của bạn.',
  };
}

module.exports = {
  confirmPendingAction,
  dismissPendingAction,
};
