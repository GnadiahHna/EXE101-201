const { Router } = require('express');
const multer = require('multer');
const aiAgentController = require('../controllers/aiAgent.controller');
const {
  authenticate,
  requireRoles,
} = require('../middlewares/auth.middleware');
const { aiAgentRateLimiter } = require('../middlewares/rateLimiter.middleware');
const { ROLES } = require('../constants/enums');
const ApiError = require('../utils/ApiError');
const { MAX_AUDIO_BYTES, isSupportedAudioMime } = require('../services/ai/speech.service');

const router = Router();

// Only requests without credentials may start a guest session. Return 401 on
// expiration so the shared HTTP client can refresh before retrying the turn.
function authenticateIfPresent(req, res, next) {
  if (req.headers.authorization === undefined) return next();
  return authenticate(req, res, next);
}

const voiceUpload = multer({
  storage: multer.memoryStorage(),
  limits: {
    fileSize: MAX_AUDIO_BYTES,
    files: 1,
  },
  fileFilter: (_req, file, cb) => {
    if (isSupportedAudioMime(file?.mimetype)) {
      cb(null, true);
    } else {
      cb(
        new ApiError(
          400,
          'Định dạng tệp âm thanh không được hỗ trợ. Vui lòng dùng micro trên trình duyệt.',
          'UNSUPPORTED_AUDIO_TYPE',
        ),
      );
    }
  },
});

// Public/Guest + Patient chat (Guest can run Group A read tools; Group B/C/D return REQUIRE_LOGIN card)
router.post('/chat', authenticateIfPresent, aiAgentRateLimiter, aiAgentController.chat);

// Public/Guest + Patient voice speech-to-text (in-memory only, never saved to disk or DB)
router.post(
  '/transcribe',
  authenticateIfPresent,
  aiAgentRateLimiter,
  voiceUpload.single('audio'),
  aiAgentController.transcribeVoice,
);

// Public/Guest + Patient neural female Vietnamese text-to-speech
router.post('/tts', authenticateIfPresent, aiAgentRateLimiter, aiAgentController.synthesizeVoice);

// Authenticated Patient-only Human-in-the-Loop resume, threads & Zero-AI PDF stream
router.post(
  '/resume',
  authenticate,
  requireRoles(ROLES.PATIENT),
  aiAgentRateLimiter,
  aiAgentController.resume,
);

router.get('/threads', authenticate, requireRoles(ROLES.PATIENT), aiAgentController.listThreads);

router.post(
  '/threads/:threadId/open',
  authenticate,
  requireRoles(ROLES.PATIENT),
  aiAgentController.openThread,
);

router.get(
  '/threads/:threadId',
  authenticate,
  requireRoles(ROLES.PATIENT),
  aiAgentController.getThreadDetail,
);

router.delete(
  '/threads/:threadId',
  authenticate,
  requireRoles(ROLES.PATIENT),
  aiAgentController.deleteThread,
);

router.get(
  '/reports/:token',
  authenticate,
  requireRoles(ROLES.PATIENT),
  aiAgentController.downloadReportPdf,
);

module.exports = router;
