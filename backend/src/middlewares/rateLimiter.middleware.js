const { rateLimit } = require('express-rate-limit');
const env = require('../config/env');
const { configService } = require('../config/config.service');
const ApiError = require('../utils/ApiError');
const { normalizeEmail } = require('../utils/normalizers');

/**
 * Standard error generator complying with ClinicBooking ApiError format.
 */
function createRateLimitHandler(message, code = 'RATE_LIMIT_EXCEEDED') {
  return (req, res, next, options) => {
    const retryAfter = Math.ceil((options.windowMs) / 1000);
    res.setHeader('Retry-After', retryAfter);
    const err = new ApiError(429, message, code);
    if (typeof next === 'function') {
      next(err);
    } else {
      throw err;
    }
  };
}

/**
 * Standard default limiter
 */
const defaultRateLimiter = rateLimit({
  windowMs: env.rateLimitWindowMs || 60000,
  max: env.rateLimitMax || 1000,
  standardHeaders: 'draft-7',
  legacyHeaders: false,
  skip: (req) => {
    // Never bypass rate limiting for loopback IPs in production (behind local reverse proxies!)
    if (process.env.NODE_ENV === 'production') {
      return false;
    }
    if (process.env.NODE_ENV === 'development') {
      return true;
    }
    if (req.ip === '127.0.0.1' || req.ip === '::1') {
      return req.headers?.['x-test-rate-limit'] !== '1';
    }
    return false;
  },
  handler: createRateLimitHandler('Quá nhiều yêu cầu từ địa chỉ IP này. Vui lòng thử lại sau.'),
});

/**
 * IP-only brute-force guard against credential stuffing across many accounts from one IP.
 */
const loginIpRateLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 30,
  standardHeaders: 'draft-7',
  legacyHeaders: false,
  skip: (req) => process.env.NODE_ENV === 'test' && req.headers?.['x-test-rate-limit'] !== '1',
  handler: createRateLimitHandler(
    'Quá nhiều yêu cầu xác thực từ địa chỉ IP này. Vui lòng thử lại sau 15 phút.',
    'LOGIN_IP_RATE_LIMITED',
  ),
});

/**
 * Limiter for token-sensitive auth endpoints (/refresh, /verify-email, /oauth2/exchange).
 */
const authTokenRateLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 60,
  standardHeaders: 'draft-7',
  legacyHeaders: false,
  skip: (req) => process.env.NODE_ENV === 'test' && req.headers?.['x-test-rate-limit'] !== '1',
  handler: createRateLimitHandler(
    'Quá nhiều yêu cầu xác thực phiên. Vui lòng thử lại sau ít phút.',
    'AUTH_TOKEN_RATE_LIMITED',
  ),
});

/**
 * Login Limiter: strictly keys by IP + normalized email.
 * Allows at most 10 attempts per 15 minutes per IP:Email pair.
 */
const loginRateLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 10,
  standardHeaders: 'draft-7',
  legacyHeaders: false,
  keyGenerator: (req) => {
    const email = typeof req.body?.email === 'string' ? normalizeEmail(req.body.email) : 'anonymous';
    return `${req.ip}:${email}`;
  },
  handler: createRateLimitHandler('Quá nhiều lần thử đăng nhập không thành công. Vui lòng thử lại sau 15 phút.', 'LOGIN_RATE_LIMITED'),
});

/**
 * Register Limiter: keys by IP, max 10 registrations per hour.
 */
const registerRateLimiter = rateLimit({
  windowMs: 60 * 60 * 1000,
  max: 10,
  standardHeaders: 'draft-7',
  legacyHeaders: false,
  handler: createRateLimitHandler('Bạn đã đăng ký quá số lần cho phép trong một khoảng thời gian. Vui lòng thử lại sau.', 'REGISTER_RATE_LIMITED'),
});

/**
 * Forgot / Reset Password Limiter: keys by IP + email, max 5 requests per 15 minutes.
 */
const passwordResetRateLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 5,
  standardHeaders: 'draft-7',
  legacyHeaders: false,
  keyGenerator: (req) => {
    const email = typeof req.body?.email === 'string' ? normalizeEmail(req.body.email) : 'anonymous';
    return `${req.ip}:${email}`;
  },
  handler: createRateLimitHandler('Quá nhiều yêu cầu khôi phục mật khẩu. Vui lòng thử lại sau 15 phút.', 'PASSWORD_RESET_RATE_LIMITED'),
});

/**
 * Chatbot Limiter: tiered rate limit (guests stricter than authenticated users).
 * Default limits stay strictly under Gemini Free Tier 15 RPM to prevent burst 429s
 * when each chat message triggers 1–2 LLM calls.
 */
const chatRateLimiter = rateLimit({
  windowMs: 60 * 1000,
  max: (req) => (req.user?.id ? configService.chatRateLimitUserMax : configService.chatRateLimitGuestMax),
  standardHeaders: 'draft-7',
  legacyHeaders: false,
  skip: (req) => process.env.NODE_ENV === 'test' && req.headers?.['x-test-rate-limit'] !== '1',
  keyGenerator: (req) => {
    if (req.user?.id) {
      return `user:${req.user.id}`;
    }
    return `ip:${req.ip}`;
  },
  handler: createRateLimitHandler('Bạn đang gửi câu hỏi quá nhanh. Vui lòng đợi trong giây lát trước khi gửi câu hỏi tiếp theo.', 'CHAT_RATE_LIMITED'),
});

/**
 * Patient AI Agent V3 Limiter (OpenAI GPT-6 Luna protection):
 * Default 20 req/min/authenticated Patient, 12 req/min/Guest IP.
 */
const aiAgentRateLimiter = rateLimit({
  windowMs: 60 * 1000,
  max: (req) => (req.user?.id ? configService.aiAgentRateLimitUserMax : configService.aiAgentRateLimitGuestMax),
  standardHeaders: 'draft-7',
  legacyHeaders: false,
  skip: (req) => process.env.NODE_ENV === 'test' && req.headers?.['x-test-rate-limit'] !== '1',
  keyGenerator: (req) => {
    if (req.user?.id) {
      return `ai-agent:user:${req.user.id}`;
    }
    return `ai-agent:ip:${req.ip}`;
  },
  handler: createRateLimitHandler('Bạn đang gửi tin nhắn tới Trợ lý AI quá nhanh. Vui lòng đợi ít giây rồi thử lại.', 'AI_AGENT_RATE_LIMITED'),
});

/**
 * Bootstrap / Admin registration limiter: strictly max 5 requests per 15 mins per IP.
 */
const adminBootstrapRateLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 5,
  standardHeaders: 'draft-7',
  legacyHeaders: false,
  skip: (req) => process.env.NODE_ENV === 'test' && req.headers?.['x-test-rate-limit'] !== '1',
  handler: createRateLimitHandler('Quá nhiều yêu cầu đăng ký quản trị viên. Vui lòng thử lại sau.', 'ADMIN_REGISTER_RATE_LIMITED'),
});

function createRateLimiter(options = {}) {
  const windowMs = options.windowMs || 60000;
  const max = options.max || 100;
  const maxEntries = options.maxEntries || 10000;
  const message = options.message || 'Quá nhiều yêu cầu từ địa chỉ IP này. Vui lòng thử lại sau.';
  const hits = new Map();

  // Periodic sweep of expired buckets to prevent unbounded memory growth
  const sweepTimer = setInterval(() => {
    const now = Date.now();
    for (const [key, rec] of hits.entries()) {
      if (now > rec.resetTime) {
        hits.delete(key);
      }
    }
  }, Math.min(60000, Math.max(5000, windowMs)));
  if (typeof sweepTimer.unref === 'function') sweepTimer.unref();

  const middleware = (req, res, next) => {
    if (process.env.NODE_ENV === 'test' && req.headers?.['x-test-rate-limit'] !== '1') {
      return next();
    }

    const key = options.keyGenerator ? options.keyGenerator(req) : req.ip;
    const now = Date.now();
    let record = hits.get(key);
    if (!record || now > record.resetTime) {
      if (hits.size >= maxEntries) {
        const oldestKey = hits.keys().next().value;
        if (oldestKey !== undefined) hits.delete(oldestKey);
      }
      record = { count: 1, resetTime: now + windowMs };
      hits.set(key, record);
    } else {
      record.count += 1;
    }

    if (record.count > max) {
      const retryAfterSeconds = Math.max(1, Math.ceil((record.resetTime - now) / 1000));
      if (typeof res?.setHeader === 'function') {
        res.setHeader('Retry-After', String(retryAfterSeconds));
      }
      const err = new ApiError(429, message, 'RATE_LIMIT_EXCEEDED');
      throw err;
    }

    if (typeof next === 'function') {
      next();
    }
  };

  middleware.reset = () => hits.clear();
  return middleware;
}

module.exports = {
  createRateLimiter,
  defaultRateLimiter,
  loginRateLimiter,
  loginIpRateLimiter,
  authTokenRateLimiter,
  registerRateLimiter,
  passwordResetRateLimiter,
  chatRateLimiter,
  aiAgentRateLimiter,
  adminBootstrapRateLimiter,
  createRateLimitHandler,
};
