const { ChatSession } = require('../models');
const { configService } = require('../config/config.service');
const { getPrincipal } = require('../middlewares/auth.middleware');
const { sendSuccess } = require('../utils/response');
const ApiError = require('../utils/ApiError');

const actionConfirmService = require('../services/aiReceptionist/actionConfirm.service');
const handoffService = require('../services/aiReceptionist/handoff.service');
const knowledgeService = require('../services/aiReceptionist/knowledge.service');
const scopeLearningService = require('../services/aiReceptionist/scopeLearning.service');
const sessionService = require('../services/aiReceptionist/session.service');
const { createToolExecutor } = require('../services/aiReceptionist/tools.service');

function ensureFeatureEnabled(_req, _res, next) {
  if (!configService.featureAiReceptionist) {
    return next(new ApiError(503, 'Tính năng AI Lễ tân 24/7 hiện đang tạm tắt.', 'FEATURE_DISABLED'));
  }
  return next();
}

/**
 * POST /api/chat/actions/propose-reschedule
 * Allows Patient UI to directly propose a reschedule after clicking a slot card (without wasting another LLM roundtrip).
 */
async function proposeRescheduleFromSelection(req, res, next) {
  try {
    const { sessionId, appointmentIndex = 1, optionId, reason = '' } = req.body || {};
    if (!sessionId || !optionId) {
      throw new ApiError(400, 'Thiếu sessionId hoặc optionId', 'MISSING_PARAMS');
    }

    const session = await ChatSession.findOne({
      sessionId: String(sessionId).trim(),
      userId: Number(req.user.id),
    });
    if (!session) {
      throw new ApiError(404, 'Không tìm thấy phiên hội thoại hợp lệ', 'SESSION_NOT_FOUND');
    }

    const collector = {
      appointments: [],
      slotOptions: [],
      kbResults: [],
      clinicInfo: null,
      pendingAction: null,
      handoffTicket: null,
      requiresLogin: false,
      evidence: [],
    };
    const executeTool = createToolExecutor({ user: req.user, session, req, collector });
    const toolRes = await executeTool('propose_reschedule', {
      appointmentIndex: Number(appointmentIndex),
      optionId: String(optionId),
      ...(reason ? { reason: String(reason).slice(0, 300) } : {}),
    });
    await session.save();

    return sendSuccess(res, {
      statusCode: 200,
      message: 'Tạo đề xuất đổi lịch thành công',
      data: {
        pendingAction: collector.pendingAction
          ? {
              pendingActionId: collector.pendingAction.pendingActionId,
              type: collector.pendingAction.type,
              status: collector.pendingAction.status,
              idempotencyKey: collector.pendingAction.idempotencyKey,
              expiresAt: collector.pendingAction.expiresAt,
              preview: collector.pendingAction.preview,
              warnings: collector.pendingAction.warnings,
            }
          : null,
        handoffTicket: collector.handoffTicket
          ? {
              code: collector.handoffTicket.code,
              reason: collector.handoffTicket.reason,
              urgency: collector.handoffTicket.urgency,
              status: collector.handoffTicket.status,
            }
          : null,
        toolResult: toolRes?.data || toolRes,
      },
    });
  } catch (err) {
    next(err);
  }
}

/**
 * POST /api/chat/actions/:pendingActionId/confirm
 */
async function confirmAction(req, res, next) {
  try {
    const idempotencyKey = req.get('Idempotency-Key') || req.body?.idempotencyKey || null;
    const result = await actionConfirmService.confirmPendingAction({
      user: req.user,
      pendingActionId: req.params.pendingActionId,
      idempotencyKey,
      req,
    });

    return sendSuccess(res, {
      statusCode: 200,
      message: result.message,
      data: result,
    });
  } catch (err) {
    next(err);
  }
}

/**
 * POST /api/chat/actions/:pendingActionId/dismiss
 */
async function dismissAction(req, res, next) {
  try {
    const result = await actionConfirmService.dismissPendingAction({
      user: req.user,
      pendingActionId: req.params.pendingActionId,
    });

    return sendSuccess(res, {
      statusCode: 200,
      message: result.message,
      data: result,
    });
  } catch (err) {
    next(err);
  }
}

/**
 * GET /api/chat/session/:sessionId
 * Return current session state (demo banner, pendingAction, last handoff ticket) safely scoped.
 */
async function getSessionState(req, res, next) {
  try {
    const cleanSid = String(req.params.sessionId || '').trim();
    if (!cleanSid) {
      throw new ApiError(400, 'Thiếu sessionId');
    }
    const session = await sessionService.getOrCreateSession({
      sessionId: cleanSid,
      user: req.user || null,
    });

    let handoffTicket = null;
    if (session.handoffTicketCode) {
      handoffTicket = await handoffService
        .getScopedHandoffTicket({
          ticketCode: session.handoffTicketCode,
          sessionId: session.sessionId,
          user: req.user || null,
        })
        .catch(() => null);
    }

    return sendSuccess(res, {
      statusCode: 200,
      data: {
        sessionId: session.sessionId,
        pendingAction: session.pendingAction?.status === 'PENDING' ? session.pendingAction : null,
        handoffTicket,
        demoMode: configService.demoMode,
        featureAiReceptionist: configService.featureAiReceptionist,
      },
    });
  } catch (err) {
    next(err);
  }
}

/**
 * POST /api/chat/handoffs/:code/contact
 */
async function submitHandoffContact(req, res, next) {
  try {
    const { sessionId, phone, name, note } = req.body || {};
    const result = await handoffService.submitHandoffContact({
      ticketCode: req.params.code,
      sessionId: String(sessionId || ''),
      user: req.user || null,
      phone,
      name,
      note,
    });
    return sendSuccess(res, {
      statusCode: 200,
      message: 'Đã lưu số điện thoại để lễ tân liên hệ lại',
      data: result,
    });
  } catch (err) {
    next(err);
  }
}

/**
 * GET /api/chat/handoffs/:code
 */
async function getScopedHandoffStatus(req, res, next) {
  try {
    const sessionId = String(req.query.sessionId || '');
    const ticket = await handoffService.getScopedHandoffTicket({
      ticketCode: req.params.code,
      sessionId,
      user: req.user || null,
    });
    if (!ticket) {
      throw new ApiError(404, 'Không tìm thấy phiếu hỗ trợ');
    }
    return sendSuccess(res, { statusCode: 200, data: ticket });
  } catch (err) {
    next(err);
  }
}

// --- Receptionist Queue ---
async function listHandoffs(req, res, next) {
  try {
    const data = await handoffService.listHandoffTickets(req.query || {});
    return sendSuccess(res, { statusCode: 200, data });
  } catch (err) {
    next(err);
  }
}

async function ackHandoff(req, res, next) {
  try {
    const actor = getPrincipal(req);
    const ticket = await handoffService.ackHandoffTicket(actor, req.params.id, req);
    return sendSuccess(res, {
      statusCode: 200,
      message: `Đã tiếp nhận phiếu #${ticket.code}`,
      data: ticket,
    });
  } catch (err) {
    next(err);
  }
}

async function resolveHandoff(req, res, next) {
  try {
    const actor = getPrincipal(req);
    const { resolutionNote, replyToPatient = true } = req.body || {};
    const ticket = await handoffService.resolveHandoffTicket(
      actor,
      req.params.id,
      { resolutionNote, replyToPatient },
      req,
    );
    return sendSuccess(res, {
      statusCode: 200,
      message: `Đã hoàn tất xử lý phiếu #${ticket.code}`,
      data: ticket,
    });
  } catch (err) {
    next(err);
  }
}

// --- Knowledge Base & Unanswered Questions Admin/Receptionist ---
async function listKnowledge(req, res, next) {
  try {
    const entries = await knowledgeService.listKnowledgeEntries(req.query || {});
    return sendSuccess(res, { statusCode: 200, data: entries });
  } catch (err) {
    next(err);
  }
}

async function createKnowledge(req, res, next) {
  try {
    const actor = getPrincipal(req);
    const created = await knowledgeService.createKnowledgeEntry(actor, req.body || {}, req);
    return sendSuccess(res, {
      statusCode: 201,
      message: 'Thêm mục Knowledge Base thành công',
      data: created,
    });
  } catch (err) {
    next(err);
  }
}

async function updateKnowledge(req, res, next) {
  try {
    const actor = getPrincipal(req);
    const updated = await knowledgeService.updateKnowledgeEntry(actor, req.params.id, req.body || {}, req);
    return sendSuccess(res, {
      statusCode: 200,
      message: 'Cập nhật Knowledge Base thành công',
      data: updated,
    });
  } catch (err) {
    next(err);
  }
}

async function deleteKnowledge(req, res, next) {
  try {
    const actor = getPrincipal(req);
    const deleted = await knowledgeService.deleteKnowledgeEntry(actor, req.params.id, req);
    return sendSuccess(res, {
      statusCode: 200,
      message: 'Đã xóa mục Knowledge Base',
      data: deleted,
    });
  } catch (err) {
    next(err);
  }
}

async function listUnanswered(req, res, next) {
  try {
    const items = await knowledgeService.listUnansweredQuestions(req.query || {});
    return sendSuccess(res, { statusCode: 200, data: items });
  } catch (err) {
    next(err);
  }
}

async function updateUnansweredStatus(req, res, next) {
  try {
    const updated = await knowledgeService.updateUnansweredStatus(req.params.id, req.body?.status);
    return sendSuccess(res, {
      statusCode: 200,
      message: 'Cập nhật trạng thái câu hỏi thành công',
      data: updated,
    });
  } catch (err) {
    next(err);
  }
}

// --- Admin Scope Misses & Custom Few-Shot Learning Loop (Admin Only) ---
async function listScopeMisses(req, res, next) {
  try {
    const data = await scopeLearningService.listScopeMisses(req.query || {});
    return sendSuccess(res, { statusCode: 200, data });
  } catch (err) {
    next(err);
  }
}

async function updateScopeMissReview(req, res, next) {
  try {
    const actor = getPrincipal(req);
    const updated = await scopeLearningService.updateScopeMissReview(actor, req.params.id, req.body || {}, req);
    return sendSuccess(res, {
      statusCode: 200,
      message: 'Cập nhật nhãn scope_miss thành công',
      data: updated,
    });
  } catch (err) {
    next(err);
  }
}

async function promoteScopeMiss(req, res, next) {
  try {
    const actor = getPrincipal(req);
    const created = await scopeLearningService.promoteScopeMissToExample(actor, req.params.id, req.body || {}, req);
    return sendSuccess(res, {
      statusCode: 201,
      message: 'Đã thêm vào bộ ví dụ few-shot tùy chỉnh',
      data: created,
    });
  } catch (err) {
    next(err);
  }
}

async function createCustomScopeExample(req, res, next) {
  try {
    const actor = getPrincipal(req);
    const created = await scopeLearningService.promoteScopeMissToExample(actor, null, req.body || {}, req);
    return sendSuccess(res, {
      statusCode: 201,
      message: 'Đã tạo ví dụ few-shot tùy chỉnh',
      data: created,
    });
  } catch (err) {
    next(err);
  }
}

async function deleteCustomScopeExample(req, res, next) {
  try {
    const actor = getPrincipal(req);
    const data = await scopeLearningService.deleteCustomScopeExample(actor, req.params.id, req);
    return sendSuccess(res, {
      statusCode: 200,
      message: 'Đã xóa ví dụ few-shot tùy chỉnh',
      data,
    });
  } catch (err) {
    next(err);
  }
}

async function exportScopeExamples(_req, res, next) {
  try {
    const data = await scopeLearningService.exportScopeExamplesJson();
    return sendSuccess(res, {
      statusCode: 200,
      message: 'Xuất danh sách ví dụ few-shot thành công',
      data,
    });
  } catch (err) {
    next(err);
  }
}

async function listImprovementDrafts(req, res, next) {
  try {
    const data = await scopeLearningService.listImprovementDrafts(req.query || {});
    return sendSuccess(res, { statusCode: 200, data });
  } catch (err) {
    next(err);
  }
}

async function generateImprovementDrafts(req, res, next) {
  try {
    const actor = getPrincipal(req);
    const data = await scopeLearningService.generateImprovementDrafts(actor, req.body || {}, req);
    return sendSuccess(res, {
      statusCode: 200,
      message: `Đã tạo ${data.createdCount} nháp AI chờ duyệt`,
      data,
    });
  } catch (err) {
    next(err);
  }
}

async function approveImprovementDraft(req, res, next) {
  try {
    const actor = getPrincipal(req);
    const data = await scopeLearningService.approveImprovementDraft(actor, req.params.id, req.body || {}, req);
    return sendSuccess(res, {
      statusCode: 200,
      message: 'Đã duyệt và áp dụng đề xuất vào hệ thống',
      data,
    });
  } catch (err) {
    next(err);
  }
}

async function rejectImprovementDraft(req, res, next) {
  try {
    const actor = getPrincipal(req);
    const data = await scopeLearningService.rejectImprovementDraft(actor, req.params.id, req.body || {}, req);
    return sendSuccess(res, {
      statusCode: 200,
      message: 'Đã từ chối bản nháp đề xuất',
      data,
    });
  } catch (err) {
    next(err);
  }
}

module.exports = {
  ensureFeatureEnabled,
  proposeRescheduleFromSelection,
  confirmAction,
  dismissAction,
  getSessionState,
  submitHandoffContact,
  getScopedHandoffStatus,
  listHandoffs,
  ackHandoff,
  resolveHandoff,
  listKnowledge,
  createKnowledge,
  updateKnowledge,
  deleteKnowledge,
  listUnanswered,
  updateUnansweredStatus,
  listScopeMisses,
  updateScopeMissReview,
  promoteScopeMiss,
  createCustomScopeExample,
  deleteCustomScopeExample,
  exportScopeExamples,
  listImprovementDrafts,
  generateImprovementDrafts,
  approveImprovementDraft,
  rejectImprovementDraft,
};
