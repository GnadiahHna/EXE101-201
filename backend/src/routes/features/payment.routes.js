const { Router } = require('express');
const paymentController = require('../../controllers/payment.controller');
const { authenticate, requireRoles } = require('../../middlewares/auth.middleware');
const { createRateLimiter } = require('../../middlewares/rateLimiter.middleware');
const { ROLES } = require('../../constants/enums');

const router = Router();

const paymentCreateLimiter = createRateLimiter({
  windowMs: 15 * 60 * 1000,
  max: 15,
  message: 'Bạn đã tạo quá nhiều yêu cầu thanh toán trong thời gian ngắn. Vui lòng thử lại sau.',
  keyGenerator: (req) => `payment-create:${req.user?.id || req.ip}`,
});

// 1. Tạo thanh toán VNPay (chỉ chấp nhận POST theo chuẩn bảo mật RESTful)
router.post('/create', authenticate, requireRoles(ROLES.PATIENT), paymentCreateLimiter, paymentController.createPayment);

// 2. Callback từ VNPay (Public nhưng bắt buộc kiểm tra chữ ký HMAC-SHA512)
router.get('/vnpay-return', paymentController.vnpayReturn);
router.get('/vnpay-ipn', paymentController.vnpayIpn);

// 3. Danh sách giao dịch cá nhân (GET /payment/my và GET /payment)
router.get('/my', authenticate, requireRoles(ROLES.PATIENT), paymentController.getMyPayments);
router.get('/', authenticate, requireRoles(ROLES.PATIENT), paymentController.getMyPayments);

module.exports = {
  basePath: '/payment',
  router,
};
