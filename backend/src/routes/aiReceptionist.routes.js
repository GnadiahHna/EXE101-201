const { Router } = require('express');
const controller = require('../controllers/aiReceptionist.controller');
const { authenticate, optionalAuthenticate, requireRoles } = require('../middlewares/auth.middleware');
const { chatRateLimiter } = require('../middlewares/rateLimiter.middleware');
const { ROLES } = require('../constants/enums');

const router = Router();

// --- Chat Actions & Handoff Status (Patient / Scoped Guest) ---
router.post(
  '/chat/actions/propose-reschedule',
  controller.ensureFeatureEnabled,
  authenticate,
  requireRoles(ROLES.PATIENT),
  chatRateLimiter,
  controller.proposeRescheduleFromSelection,
);

router.post(
  '/chat/actions/:pendingActionId/confirm',
  controller.ensureFeatureEnabled,
  authenticate,
  requireRoles(ROLES.PATIENT),
  chatRateLimiter,
  controller.confirmAction,
);

router.post(
  '/chat/actions/:pendingActionId/dismiss',
  controller.ensureFeatureEnabled,
  authenticate,
  requireRoles(ROLES.PATIENT),
  chatRateLimiter,
  controller.dismissAction,
);

router.get(
  '/chat/sessions/:sessionId',
  optionalAuthenticate,
  chatRateLimiter,
  controller.getSessionState,
);

router.post(
  '/chat/handoffs/:code/contact',
  optionalAuthenticate,
  chatRateLimiter,
  controller.submitHandoffContact,
);

router.get(
  '/chat/handoffs/:code',
  optionalAuthenticate,
  chatRateLimiter,
  controller.getScopedHandoffStatus,
);

// --- Receptionist Handoff Queue ---
router.get(
  '/receptionist/handoffs',
  authenticate,
  requireRoles(ROLES.RECEPTIONIST, ROLES.ADMIN),
  controller.listHandoffs,
);

router.patch(
  '/receptionist/handoffs/:id/ack',
  authenticate,
  requireRoles(ROLES.RECEPTIONIST, ROLES.ADMIN),
  controller.ackHandoff,
);

router.patch(
  '/receptionist/handoffs/:id/resolve',
  authenticate,
  requireRoles(ROLES.RECEPTIONIST, ROLES.ADMIN),
  controller.resolveHandoff,
);

// --- Admin / Receptionist Knowledge Base & Unanswered Questions ---
router.get(
  '/admin/knowledge',
  authenticate,
  requireRoles(ROLES.ADMIN, ROLES.RECEPTIONIST),
  controller.listKnowledge,
);

router.post(
  '/admin/knowledge',
  authenticate,
  requireRoles(ROLES.ADMIN, ROLES.RECEPTIONIST),
  controller.createKnowledge,
);

router.put(
  '/admin/knowledge/:id',
  authenticate,
  requireRoles(ROLES.ADMIN, ROLES.RECEPTIONIST),
  controller.updateKnowledge,
);

router.delete(
  '/admin/knowledge/:id',
  authenticate,
  requireRoles(ROLES.ADMIN, ROLES.RECEPTIONIST),
  controller.deleteKnowledge,
);

router.get(
  '/admin/unanswered-questions',
  authenticate,
  requireRoles(ROLES.ADMIN, ROLES.RECEPTIONIST),
  controller.listUnanswered,
);

router.patch(
  '/admin/unanswered-questions/:id',
  authenticate,
  requireRoles(ROLES.ADMIN, ROLES.RECEPTIONIST),
  controller.updateUnansweredStatus,
);

// --- Admin-only Scope Misses & Custom Few-Shot Learning Loop ---
router.get(
  '/admin/scope-misses',
  authenticate,
  requireRoles(ROLES.ADMIN),
  controller.listScopeMisses,
);

router.patch(
  '/admin/scope-misses/:id',
  authenticate,
  requireRoles(ROLES.ADMIN),
  controller.updateScopeMissReview,
);

router.post(
  '/admin/scope-misses/:id/promote',
  authenticate,
  requireRoles(ROLES.ADMIN),
  controller.promoteScopeMiss,
);

router.post(
  '/admin/scope-examples',
  authenticate,
  requireRoles(ROLES.ADMIN),
  controller.createCustomScopeExample,
);

router.get(
  '/admin/scope-examples/export',
  authenticate,
  requireRoles(ROLES.ADMIN),
  controller.exportScopeExamples,
);

router.delete(
  '/admin/scope-examples/:id',
  authenticate,
  requireRoles(ROLES.ADMIN),
  controller.deleteCustomScopeExample,
);

// --- Admin-only Clustered Self-Improvement AI Drafts (Human-Reviewed) ---
router.get(
  '/admin/ai-improvements',
  authenticate,
  requireRoles(ROLES.ADMIN),
  controller.listImprovementDrafts,
);

router.post(
  '/admin/ai-improvements/generate',
  authenticate,
  requireRoles(ROLES.ADMIN),
  controller.generateImprovementDrafts,
);

router.post(
  '/admin/ai-improvements/:id/approve',
  authenticate,
  requireRoles(ROLES.ADMIN),
  controller.approveImprovementDraft,
);

router.post(
  '/admin/ai-improvements/:id/reject',
  authenticate,
  requireRoles(ROLES.ADMIN),
  controller.rejectImprovementDraft,
);

module.exports = router;
