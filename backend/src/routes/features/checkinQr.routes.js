const { Router } = require('express');
const checkinQrController = require('../../controllers/checkinQr.controller');
const { authenticate, requireRoles } = require('../../middlewares/auth.middleware');
const { createRateLimiter } = require('../../middlewares/rateLimiter.middleware');
const { ROLES } = require('../../constants/enums');

const router = Router();

const issueTokenLimiter = createRateLimiter({
  windowMs: 60 * 1000,
  max: 30,
  message: 'Bạn yêu cầu cấp mã QR quá nhanh. Vui lòng thử lại sau ít phút',
  keyGenerator: (req) => {
    const uid = req.user?.id || req.user?.userId;
    return `checkin-qr:issue:${uid || req.ip}`;
  },
});

const scanTokenLimiter = createRateLimiter({
  windowMs: 60 * 1000,
  max: 60,
  message: 'Quét mã QR vượt giới hạn tốc độ. Vui lòng thử lại sau',
  keyGenerator: (req) => {
    const uid = req.user?.id || req.user?.userId;
    return `checkin-qr:scan:${uid || req.ip}`;
  },
});

router.get(
  '/:appointmentId/patients/:patientIndex/checkin-token',
  authenticate,
  requireRoles(ROLES.PATIENT),
  issueTokenLimiter,
  checkinQrController.issuePatientCheckinToken,
);

router.post(
  '/checkin/scan',
  authenticate,
  requireRoles(ROLES.RECEPTIONIST, ROLES.ADMIN),
  scanTokenLimiter,
  checkinQrController.scanPatientCheckinToken,
);

module.exports = {
  basePath: '/appointments',
  router,
};
