const path = require('path');
const crypto = require('crypto');
const { ensureHermeticTestEnv } = require('./testHermetic');

if (process.env.NODE_ENV === 'test') {
  ensureHermeticTestEnv();
} else {
  require('dotenv').config();
  require('dotenv').config({ path: path.resolve(__dirname, '../../.env') });
}

// Ephemeral dev/test secret generated per process runtime if not explicitly set
const ephemeralDevSecret = crypto.randomBytes(32).toString('hex');

class ConfigService {
  constructor(sourceEnv = process.env) {
    this.raw = sourceEnv;
  }

  getString(key, defaultValue = '') {
    const val = this.raw[key];
    if (val === undefined || val === null || val === '') return defaultValue;
    return String(val).trim();
  }

  getNumber(key, defaultValue = 0) {
    const val = this.raw[key];
    if (val === undefined || val === null || val === '') return defaultValue;
    const num = Number(val);
    return Number.isFinite(num) ? num : defaultValue;
  }

  getBoolean(key, defaultValue = false) {
    const val = this.raw[key];
    if (val === undefined || val === null || val === '') return defaultValue;
    const lower = String(val).trim().toLowerCase();
    return lower === 'true' || lower === '1' || lower === 'yes';
  }

  getArray(key, defaultValue = [], delimiter = ',') {
    const val = this.raw[key];
    if (val === undefined || val === null || val === '') return defaultValue;
    return String(val)
      .split(delimiter)
      .map((item) => item.trim())
      .filter(Boolean);
  }

  // --- Core Environment & Server ---
  get nodeEnv() {
    return this.getString('NODE_ENV', 'development');
  }

  get isProduction() {
    return this.nodeEnv === 'production';
  }

  get isTest() {
    return this.nodeEnv === 'test';
  }

  get port() {
    return this.getNumber('PORT', 3000);
  }

  get mongoUri() {
    return this.getString('MONGO_URI', 'mongodb://127.0.0.1:27017/clinic_booking');
  }

  get clinicTimeZone() {
    return this.getString('CLINIC_TIMEZONE', this.getString('CLINIC_TIME_ZONE', 'Asia/Ho_Chi_Minh'));
  }

  get enableMongoTransactions() {
    return this.getBoolean('ENABLE_MONGO_TRANSACTIONS', true);
  }

  // --- Security & JWT ---
  get jwtSecret() {
    const val = this.raw['JWT_SECRET'];
    if (val !== undefined && val !== null && String(val).trim() !== '') {
      return String(val).trim();
    }
    if (this.isProduction) {
      return '';
    }
    if (!this._warnedDevJwt) {
      console.warn('[ConfigService] JWT_SECRET not configured. Generated ephemeral random secret for this session.');
      this._warnedDevJwt = true;
    }
    return ephemeralDevSecret;
  }

  get jwtExpiresIn() {
    return this.getString('JWT_EXPIRES_IN', '15m');
  }

  get refreshTokenExpiresInDays() {
    return this.getNumber('REFRESH_TOKEN_EXPIRES_IN_DAYS', 7);
  }

  get bcryptRounds() {
    return this.getNumber('BCRYPT_ROUNDS', 12);
  }

  get trustProxy() {
    const raw = this.getString('TRUST_PROXY', '');
    if (!raw || ['false', '0', 'off', 'no'].includes(raw.toLowerCase())) {
      return false;
    }
    if (['true', 'yes'].includes(raw.toLowerCase())) {
      return true;
    }
    if (/^\d+$/.test(raw)) {
      return Number(raw);
    }
    return raw;
  }

  get redisUrl() {
    return this.getString('REDIS_URL', '');
  }

  get requireEmailVerification() {
    return this.getBoolean('REQUIRE_EMAIL_VERIFICATION', this.isProduction);
  }

  get oauthRedirectBaseUrl() {
    return this.getString('OAUTH_REDIRECT_BASE_URL', this.getString('BACKEND_URL', 'http://localhost:3000'));
  }

  get corsOrigins() {
    return this.getArray('CORS_ORIGINS', ['http://localhost:5173']);
  }

  get frontendUrl() {
    return this.getString('FRONTEND_URL', 'http://localhost:5173').replace(/\/+$/, '');
  }

  // --- OAuth2 (Google & Facebook) ---
  get googleClientId() {
    return this.getString('GOOGLE_CLIENT_ID', '');
  }

  get googleClientSecret() {
    return this.getString('GOOGLE_CLIENT_SECRET', '');
  }

  get facebookClientId() {
    return this.getString('FACEBOOK_CLIENT_ID', this.getString('FACEBOOK_APP_ID', ''));
  }

  get facebookClientSecret() {
    return this.getString('FACEBOOK_CLIENT_SECRET', this.getString('FACEBOOK_APP_SECRET', ''));
  }

  // --- Rate Limiting ---
  get rateLimitWindowMs() {
    return this.getNumber('RATE_LIMIT_WINDOW_MS', 60000);
  }

  get rateLimitMax() {
    return this.getNumber('RATE_LIMIT_MAX', 1000);
  }

  // --- Outbox & Background Processing ---
  get outboxEnableWorker() {
    return this.getBoolean('OUTBOX_ENABLE_WORKER', true);
  }

  get outboxPollIntervalMs() {
    return this.getNumber('OUTBOX_POLL_INTERVAL_MS', 5000);
  }

  get outboxMaxRetries() {
    return this.getNumber('OUTBOX_MAX_RETRIES', 5);
  }

  // --- Email / SMTP ---
  get smtpHost() {
    return this.getString('SMTP_HOST', '');
  }

  get smtpPort() {
    return this.getNumber('SMTP_PORT', 587);
  }

  get smtpUser() {
    return this.getString('SMTP_USER', '');
  }

  get smtpPass() {
    return this.getString('SMTP_PASS', '');
  }

  get smtpFrom() {
    return this.getString('SMTP_FROM', '');
  }

  // --- Uploads & File Management ---
  get uploadsDir() {
    return this.getString('UPLOADS_DIR', path.join(__dirname, '../../uploads'));
  }

  // --- Clinic Booking Rules ---
  get maxPatientsPerAppointment() {
    return this.getNumber('MAX_PATIENTS_PER_APPOINTMENT', 4);
  }

  get maxPendingAppointmentsPerPatient() {
    return this.getNumber('MAX_PENDING_APPOINTMENTS_PER_PATIENT', 5);
  }

  get cancelMinHours() {
    return this.getNumber('CANCEL_MIN_HOURS', 24);
  }

  get cancelLockThreshold() {
    return this.getNumber('CANCEL_LOCK_THRESHOLD', 3);
  }

  get bookingLockDurationHours() {
    return this.getNumber('BOOKING_LOCK_DURATION_HOURS', 24);
  }

  get adminBootstrapSecret() {
    return this.getString('ADMIN_BOOTSTRAP_SECRET', '');
  }

  get adminBootstrapRequireSecret() {
    return this.getBoolean('ADMIN_BOOTSTRAP_REQUIRE_SECRET', false);
  }

  // --- Receptionist / Appointment Settings ---
  get checkinEarlyMinutes() {
    return this.getNumber('CHECKIN_EARLY_MINUTES', 60);
  }

  get shiftCancelPolicy() {
    return this.getString('SHIFT_CANCEL_POLICY', 'BLOCK_UNTIL_RESOLVED');
  }

  get receptionSearchRatePerMin() {
    return this.getNumber('RECEPTION_SEARCH_RATE_PER_MIN', 30);
  }

  // --- Payment & VNPay (UC-PAT-10) ---
  get paymentPendingTtlMinutes() {
    return this.getNumber('PAYMENT_PENDING_TTL_MINUTES', 15);
  }

  get paymentSuccessTargetStateOffline() {
    return this.getString('PAYMENT_SUCCESS_TARGET_STATE_OFFLINE', 'PENDING_CONFIRMATION');
  }

  get vnpTmnCode() {
    return this.getString('VNP_TMN_CODE', '');
  }

  get vnpHashSecret() {
    return this.getString('VNP_HASH_SECRET', '');
  }

  get vnpUrl() {
    return this.getString('VNP_URL', 'https://sandbox.vnpayment.vn/paymentv2/vpcpay.html');
  }

  get vnpReturnUrl() {
    return this.getString('VNP_RETURN_URL', 'http://localhost:5173/payment/vnpay-return');
  }

  get vnpIpnUrl() {
    return this.getString('VNP_IPN_URL', 'http://localhost:3000/api/payments/vnpay-ipn');
  }

  get paymentAppointmentHoldMinutes() {
    const hold = this.getNumber('PAYMENT_APPOINTMENT_HOLD_MINUTES', 30);
    const ttl = this.paymentPendingTtlMinutes;
    if (hold < ttl) {
      console.warn(`[Config] PAYMENT_APPOINTMENT_HOLD_MINUTES (${hold}) nhỏ hơn PAYMENT_PENDING_TTL_MINUTES (${ttl}). Tự động nâng lên ${ttl} phút.`);
      return ttl;
    }
    return hold;
  }

  get paymentJobEnabled() {
    return this.getBoolean('PAYMENT_JOB_ENABLED', true);
  }

  get paymentJobIntervalMs() {
    return this.getNumber('PAYMENT_JOB_INTERVAL_MS', 60000);
  }

  // --- Patient Feedback (UC-PAT-11 / UC-PAT-12) ---
  get feedbackEditDays() {
    return this.getNumber('FEEDBACK_EDIT_DAYS', 7);
  }

  get feedbackRatePerHour() {
    return this.getNumber('FEEDBACK_RATE_PER_HOUR', 10);
  }

  get demoMode() {
    return this.getBoolean('DEMO_MODE', true);
  }

  get aiProcessingEnabled() {
    return this.getBoolean('AI_PROCESSING_ENABLED', true);
  }

  get featureIntakeSummary() {
    return this.getBoolean('FEATURE_INTAKE_SUMMARY', true);
  }

  get intakeSummaryPregenerate() {
    return this.getBoolean('INTAKE_SUMMARY_PREGENERATE', false);
  }

  get geminiApiKey() {
    return this.getString('GEMINI_API_KEY', '');
  }

  get geminiApiKeyEval() {
    return this.getString('GEMINI_API_KEY_EVAL', '');
  }

  get geminiModels() {
    const raw = this.getString('GEMINI_MODELS', 'gemini-3.5-flash-lite,gemini-3.5-flash');
    return raw.split(',').map((s) => s.trim()).filter(Boolean);
  }

  get chatDailyBudget() {
    return this.getNumber('CHAT_DAILY_BUDGET', 200); // Max daily Gemini calls for chat
  }

  get intakeSummaryDailyBudget() {
    return this.getNumber('INTAKE_SUMMARY_DAILY_BUDGET', 100); // Max daily Gemini calls for intake summary
  }

  get chatMaxLlmCallsPerMessage() {
    const raw = this.getNumber('CHAT_MAX_LLM_CALLS_PER_MESSAGE', 2);
    return Math.min(4, Math.max(1, Number.isFinite(raw) ? raw : 2));
  }

  get maxCustomScopeExamples() {
    return Math.max(1, this.getNumber('MAX_CUSTOM_SCOPE_EXAMPLES', 100));
  }

  get chatMinConfidence() {
    return this.getNumber('CHAT_MIN_CONFIDENCE', 0.55);
  }

  get chatOfftopicMinConfidence() {
    return this.getNumber('CHAT_OFFTOPIC_MIN_CONFIDENCE', 0.8);
  }

  get chatVetoMinConfidence() {
    return this.getNumber('CHAT_VETO_MIN_CONFIDENCE', 0.9);
  }

  get clinicName() {
    return this.getString('CLINIC_NAME', 'Phòng khám Đa khoa Quốc tế Nano Clinic');
  }

  get clinicAddress() {
    return this.getString('CLINIC_ADDRESS', '123 Đường Nguyễn Trãi, Quận 1, TP. Hồ Chí Minh');
  }

  get clinicHotline() {
    return this.getString('CLINIC_HOTLINE', '1900 6868');
  }

  get clinicOpenHours() {
    return this.getString('CLINIC_OPEN_HOURS', 'Thứ 2 - Thứ 7: 07:30 - 20:00, Chủ Nhật: 08:00 - 12:00');
  }

  get clinicParkingInfo() {
    return this.getString('CLINIC_PARKING_INFO', '');
  }

  get clinicBookingSteps() {
    const raw = this.getString('CLINIC_BOOKING_STEPS', '');
    if (!raw) return [];
    return raw
      .split(/\s*\|\|\s*|\r?\n/)
      .map((s) => s.trim())
      .filter(Boolean);
  }

  get clinicPaymentMethods() {
    const raw = this.getString('CLINIC_PAYMENT_METHODS', '');
    if (!raw) return [];
    return raw
      .split(/\s*\|\|\s*|\r?\n/)
      .map((s) => s.trim())
      .filter(Boolean);
  }

  get clinicWebsiteDomain() {
    return this.getString('CLINIC_WEBSITE_DOMAIN', 'nanoclinic.vn').toLowerCase();
  }

  get chatLlmFirst() {
    return this.getBoolean('CHAT_LLM_FIRST', true);
  }

  get chatTotalTimeoutMs() {
    const raw = this.getNumber('CHAT_TOTAL_TIMEOUT_MS', 15000);
    return Math.max(50, Number.isFinite(raw) ? Math.floor(raw) : 15000);
  }

  get chatFinalAnswerMode() {
    const raw = this.getString('CHAT_FINAL_ANSWER_MODE', 'any').toLowerCase();
    return raw === 'two_step' ? 'two_step' : 'any';
  }

  get chatRateLimitGuestMax() {
    const raw = this.getNumber('CHAT_RATE_LIMIT_GUEST_MAX', 8);
    return Math.max(1, Number.isFinite(raw) ? raw : 8);
  }

  get chatRateLimitUserMax() {
    const raw = this.getNumber('CHAT_RATE_LIMIT_USER_MAX', 10);
    return Math.max(1, Number.isFinite(raw) ? raw : 10);
  }

  get chatSemanticRouter() {
    return this.getBoolean('CHAT_SEMANTIC_ROUTER', false);
  }

  get embeddingDailyBudget() {
    return this.getNumber('EMBEDDING_DAILY_BUDGET', 150);
  }

  get chatEmbeddingModel() {
    return this.getString('CHAT_EMBEDDING_MODEL', '');
  }

  get chatSemanticTopK() {
    const raw = this.getNumber('CHAT_SEMANTIC_TOP_K', 8);
    return Math.min(20, Math.max(1, Number.isFinite(raw) ? raw : 8));
  }

  get featureAiReceptionist() {
    return this.getBoolean('FEATURE_AI_RECEPTIONIST', false);
  }

  get aiReceptionistDailyBudget() {
    return this.getNumber('AI_RECEPTIONIST_DAILY_BUDGET', 150);
  }

  get aiUsageNamespace() {
    const raw = this.getString('AI_USAGE_NAMESPACE', 'app')
      .toLowerCase()
      .replace(/[^a-z0-9_-]/g, '');
    return raw || 'app';
  }

  get aiEvalDailyBudget() {
    return this.getNumber('AI_EVAL_DAILY_BUDGET', 10000);
  }

  get evalRequestTimeoutMs() {
    const raw = this.getNumber('EVAL_REQUEST_TIMEOUT_MS', 30000);
    return Math.max(50, Number.isFinite(raw) ? Math.floor(raw) : 30000);
  }

  get chatMaxActionsPerDay() {
    return this.getNumber('CHAT_MAX_ACTIONS_PER_DAY', 5);
  }

  get maxPatientReschedules() {
    return this.getNumber('MAX_PATIENT_RESCHEDULES', 2);
  }

  get chatSessionTtlMinutes() {
    return this.getNumber('CHAT_SESSION_TTL_MINUTES', 30);
  }

  get pendingActionTtlMinutes() {
    return this.getNumber('PENDING_ACTION_TTL_MINUTES', 10);
  }

  get handoffNotifyEmails() {
    return this.getArray('HANDOFF_NOTIFY_EMAILS', []);
  }

  get slotSuggestMinLeadMinutes() {
    // Booking flow (patientAppointment.bookAppointment / patientShift) currently enforces `slot.startTime > currentTime` (0 min lead);
    // chatbot slot suggestion defaults to max(30, bookingRule) = 30 minutes minimum lead time.
    const bookingRuleMinMinutes = 0;
    const fallbackDefault = Math.max(30, bookingRuleMinMinutes);
    const raw = this.getNumber('SLOT_SUGGEST_MIN_LEAD_MINUTES', fallbackDefault);
    return Math.max(30, Number.isFinite(raw) ? Math.floor(raw) : fallbackDefault);
  }

  get emergencyGeneralNotice() {
    return this.getString(
      'EMERGENCY_GENERAL_NOTICE',
      '⚠️ **Lưu ý an toàn:** Nếu xuất hiện dấu hiệu nặng hoặc bất thường đột ngột (đau dữ dội, khó thở, yếu liệt, nói khó, sốt cao không hạ, nôn nhiều, lú lẫn...), hãy gọi **115** hoặc đến cơ sở cấp cứu gần nhất ngay.',
    );
  }

  // --- Patient AI Agent V3 (LangGraph + OpenAI GPT-6 Luna) ---
  get openaiApiKey() {
    return this.getString('OPENAI_API_KEY', '');
  }

  get openaiModel() {
    return this.getString('OPENAI_MODEL', 'gpt-6-luna');
  }

  get openaiComplexModel() {
    return this.getString('OPENAI_COMPLEX_MODEL', 'gpt-6.1-terra');
  }

  get openaiReasoningEffort() {
    const raw = this.getString('OPENAI_REASONING_EFFORT', 'low').toLowerCase();
    const allowed = ['none', 'low', 'medium', 'high'];
    return allowed.includes(raw) ? raw : 'low';
  }

  get pdfTokenSecret() {
    const explicit = this.getString('PDF_TOKEN_SECRET', '');
    if (explicit) return explicit;
    return crypto.createHmac('sha256', this.jwtSecret).update('clinic_pdf_report_token_v3').digest('hex');
  }

  get pdfTokenTtlSeconds() {
    const raw = this.getNumber('PDF_TOKEN_TTL_SECONDS', 300);
    return Math.max(60, Math.min(3600, Math.floor(raw || 300)));
  }

  get aiAgentRateLimitGuestMax() {
    return Math.max(1, this.getNumber('AI_AGENT_RATE_LIMIT_GUEST_MAX', 12));
  }

  get aiAgentRateLimitUserMax() {
    return Math.max(1, this.getNumber('AI_AGENT_RATE_LIMIT_USER_MAX', 20));
  }

  get aiAgentDailyBudget() {
    return Math.max(0, this.getNumber('AI_AGENT_DAILY_BUDGET', 300));
  }

  get aiSpeechDailyBudget() {
    return Math.max(0, this.getNumber('AI_SPEECH_DAILY_BUDGET', 150));
  }

  get aiGuestSessionSecret() {
    return crypto.createHmac('sha256', this.jwtSecret).update('clinic_ai_guest_session_v3').digest('hex');
  }

  /**
   * Export config snapshot object for backwards compatibility.
   */
  toObject() {
    return {
      nodeEnv: this.nodeEnv,
      isProduction: this.isProduction,
      isTest: this.isTest,
      port: this.port,
      mongoUri: this.mongoUri,
      clinicTimeZone: this.clinicTimeZone,
      enableMongoTransactions: this.enableMongoTransactions,
      jwtSecret: this.jwtSecret,
      jwtExpiresIn: this.jwtExpiresIn,
      corsOrigins: this.corsOrigins,
      frontendUrl: this.frontendUrl,
      rateLimitWindowMs: this.rateLimitWindowMs,
      rateLimitMax: this.rateLimitMax,
      outboxEnableWorker: this.outboxEnableWorker,
      outboxPollIntervalMs: this.outboxPollIntervalMs,
      outboxMaxRetries: this.outboxMaxRetries,
      smtpHost: this.smtpHost,
      smtpPort: this.smtpPort,
      smtpUser: this.smtpUser,
      smtpFrom: this.smtpFrom,
      uploadsDir: this.uploadsDir,
      maxPatientsPerAppointment: this.maxPatientsPerAppointment,
      maxPendingAppointmentsPerPatient: this.maxPendingAppointmentsPerPatient,
      cancelMinHours: this.cancelMinHours,
      cancelLockThreshold: this.cancelLockThreshold,
      bookingLockDurationHours: this.bookingLockDurationHours,
      adminBootstrapSecret: this.adminBootstrapSecret,
      adminBootstrapRequireSecret: this.adminBootstrapRequireSecret,
      checkinEarlyMinutes: this.checkinEarlyMinutes,
      shiftCancelPolicy: this.shiftCancelPolicy,
      receptionSearchRatePerMin: this.receptionSearchRatePerMin,
      paymentPendingTtlMinutes: this.paymentPendingTtlMinutes,
      paymentSuccessTargetStateOffline: this.paymentSuccessTargetStateOffline,
      vnpTmnCode: this.vnpTmnCode,
      vnpHashSecret: this.vnpHashSecret,
      vnpUrl: this.vnpUrl,
      vnpReturnUrl: this.vnpReturnUrl,
      vnpIpnUrl: this.vnpIpnUrl,
      paymentAppointmentHoldMinutes: this.paymentAppointmentHoldMinutes,
      paymentJobEnabled: this.paymentJobEnabled,
      paymentJobIntervalMs: this.paymentJobIntervalMs,
      feedbackEditDays: this.feedbackEditDays,
      feedbackRatePerHour: this.feedbackRatePerHour,
      geminiApiKey: this.geminiApiKey,
      geminiModels: this.geminiModels,
      chatDailyBudget: this.chatDailyBudget,
      intakeSummaryDailyBudget: this.intakeSummaryDailyBudget,
      chatMaxLlmCallsPerMessage: this.chatMaxLlmCallsPerMessage,
      maxCustomScopeExamples: this.maxCustomScopeExamples,
      chatMinConfidence: this.chatMinConfidence,
      chatOfftopicMinConfidence: this.chatOfftopicMinConfidence,
      chatVetoMinConfidence: this.chatVetoMinConfidence,
      clinicName: this.clinicName,
      clinicAddress: this.clinicAddress,
      clinicHotline: this.clinicHotline,
      clinicOpenHours: this.clinicOpenHours,
      clinicParkingInfo: this.clinicParkingInfo,
      clinicBookingSteps: this.clinicBookingSteps,
      clinicPaymentMethods: this.clinicPaymentMethods,
      clinicWebsiteDomain: this.clinicWebsiteDomain,
      chatLlmFirst: this.chatLlmFirst,
      chatTotalTimeoutMs: this.chatTotalTimeoutMs,
      chatFinalAnswerMode: this.chatFinalAnswerMode,
      chatRateLimitGuestMax: this.chatRateLimitGuestMax,
      chatRateLimitUserMax: this.chatRateLimitUserMax,
      chatSemanticRouter: this.chatSemanticRouter,
      embeddingDailyBudget: this.embeddingDailyBudget,
      chatEmbeddingModel: this.chatEmbeddingModel,
      chatSemanticTopK: this.chatSemanticTopK,
      featureAiReceptionist: this.featureAiReceptionist,
      aiReceptionistDailyBudget: this.aiReceptionistDailyBudget,
      aiUsageNamespace: this.aiUsageNamespace,
      aiEvalDailyBudget: this.aiEvalDailyBudget,
      evalRequestTimeoutMs: this.evalRequestTimeoutMs,
      chatMaxActionsPerDay: this.chatMaxActionsPerDay,
      maxPatientReschedules: this.maxPatientReschedules,
      chatSessionTtlMinutes: this.chatSessionTtlMinutes,
      pendingActionTtlMinutes: this.pendingActionTtlMinutes,
      handoffNotifyEmails: this.handoffNotifyEmails,
      slotSuggestMinLeadMinutes: this.slotSuggestMinLeadMinutes,
      emergencyGeneralNotice: this.emergencyGeneralNotice,
      openaiApiKey: this.openaiApiKey,
      openaiModel: this.openaiModel,
      openaiComplexModel: this.openaiComplexModel,
      openaiReasoningEffort: this.openaiReasoningEffort,
      pdfTokenSecret: this.pdfTokenSecret,
      pdfTokenTtlSeconds: this.pdfTokenTtlSeconds,
      aiAgentRateLimitGuestMax: this.aiAgentRateLimitGuestMax,
      aiAgentRateLimitUserMax: this.aiAgentRateLimitUserMax,
      aiAgentDailyBudget: this.aiAgentDailyBudget,
      aiSpeechDailyBudget: this.aiSpeechDailyBudget,
    };
  }
}

const configService = new ConfigService();

module.exports = {
  ConfigService,
  configService,
};
