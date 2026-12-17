const crypto = require('crypto');
const ApiError = require('../utils/ApiError');
const env = require('../config/env');
const { clock } = require('./clock.service');

const TOKEN_VERSION = 'v1';
const CHECKIN_QR_TTL_SECONDS = 15 * 60;
const MAX_CHECKIN_TOKEN_LENGTH = 512;
const HKDF_SALT = 'clinic-checkin';
const HKDF_INFO = 'clinic-checkin-v1';
const HKDF_KEY_LENGTH = 32;
const BASE64URL_SEGMENT_RE = /^[A-Za-z0-9_-]+$/;

function deriveSigningKey(secretOverride) {
  const secret = secretOverride || env.jwtSecret;
  if (!secret || typeof secret !== 'string') {
    throw new Error('JWT secret is required to derive check-in QR signing key');
  }
  const derived = crypto.hkdfSync(
    'sha256',
    Buffer.from(secret, 'utf8'),
    Buffer.from(HKDF_SALT, 'utf8'),
    Buffer.from(HKDF_INFO, 'utf8'),
    HKDF_KEY_LENGTH,
  );
  return Buffer.from(derived);
}

function signCheckinToken({
  appointmentId,
  patientIndex,
  maxExpiresAtSec = null,
  ttlSeconds = CHECKIN_QR_TTL_SECONDS,
  nowMs = null,
  secret = null,
} = {}) {
  const normalizedAppointmentId =
    appointmentId === null || appointmentId === undefined
      ? ''
      : String(appointmentId).trim();

  if (!normalizedAppointmentId) {
    throw ApiError.badRequest('Mã lịch hẹn không hợp lệ', 'INVALID_APPOINTMENT_ID');
  }

  if (!Number.isSafeInteger(patientIndex) || patientIndex < 0) {
    throw ApiError.badRequest('Chỉ số người khám không hợp lệ', 'INVALID_PATIENT_INDEX');
  }

  const rawNow = clock.now();
  const currentMs = Number.isFinite(nowMs)
    ? nowMs
    : (rawNow instanceof Date ? rawNow.getTime() : Number(rawNow));
  const nowSec = Math.floor(currentMs / 1000);
  const rawExp = nowSec + Math.max(1, Math.floor(ttlSeconds));
  const exp =
    Number.isFinite(maxExpiresAtSec) && maxExpiresAtSec !== null
      ? Math.min(rawExp, Math.floor(maxExpiresAtSec))
      : rawExp;

  if (exp <= nowSec) {
    throw ApiError.conflict(
      'Đã hết thời gian mở mã QR check-in cho ca khám này',
      'CHECKIN_WINDOW_CLOSED',
    );
  }

  const payload = {
    a: normalizedAppointmentId,
    p: patientIndex,
    e: exp,
  };
  const payloadSegment = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
  const signingInput = `${TOKEN_VERSION}.${payloadSegment}`;
  const key = deriveSigningKey(secret);
  const signatureSegment = crypto
    .createHmac('sha256', key)
    .update(signingInput, 'utf8')
    .digest('base64url');
  const token = `${signingInput}.${signatureSegment}`;

  if (token.length > MAX_CHECKIN_TOKEN_LENGTH) {
    throw new Error('Generated check-in QR token exceeded maximum allowed length');
  }

  return {
    token,
    exp,
    expiresAt: new Date(exp * 1000).toISOString(),
    expiresInSeconds: exp - nowSec,
  };
}

function verifyCheckinToken(rawToken, options = {}) {
  if (typeof rawToken !== 'string') {
    throw ApiError.badRequest('Mã QR check-in không hợp lệ', 'TOKEN_INVALID');
  }

  const trimmed = rawToken.trim();
  if (!trimmed || trimmed.length > MAX_CHECKIN_TOKEN_LENGTH) {
    throw ApiError.badRequest('Mã QR check-in không hợp lệ', 'TOKEN_INVALID');
  }

  const parts = trimmed.split('.');
  if (parts.length !== 3) {
    throw ApiError.badRequest('Mã QR check-in không đúng định dạng', 'TOKEN_INVALID');
  }

  const [version, payloadSegment, signatureSegment] = parts;
  if (
    version !== TOKEN_VERSION ||
    !BASE64URL_SEGMENT_RE.test(payloadSegment) ||
    !BASE64URL_SEGMENT_RE.test(signatureSegment)
  ) {
    throw ApiError.badRequest('Mã QR check-in không đúng định dạng', 'TOKEN_INVALID');
  }

  const key = deriveSigningKey(options.secret);
  const signingInput = `${version}.${payloadSegment}`;
  const expectedSig = crypto
    .createHmac('sha256', key)
    .update(signingInput, 'utf8')
    .digest();
  const actualSig = Buffer.from(signatureSegment, 'base64url');

  if (
    actualSig.length !== expectedSig.length ||
    !crypto.timingSafeEqual(actualSig, expectedSig)
  ) {
    throw ApiError.badRequest(
      'Mã QR check-in không hợp lệ hoặc đã bị thay đổi',
      'TOKEN_INVALID',
    );
  }

  let parsed;
  try {
    parsed = JSON.parse(Buffer.from(payloadSegment, 'base64url').toString('utf8'));
  } catch {
    throw ApiError.badRequest('Mã QR check-in không hợp lệ', 'TOKEN_INVALID');
  }

  if (
    !parsed ||
    typeof parsed !== 'object' ||
    Array.isArray(parsed) ||
    Object.keys(parsed).length !== 3 ||
    typeof parsed.a !== 'string' ||
    !parsed.a.trim() ||
    !Number.isSafeInteger(parsed.p) ||
    parsed.p < 0 ||
    !Number.isSafeInteger(parsed.e) ||
    parsed.e <= 0
  ) {
    throw ApiError.badRequest('Mã QR check-in chứa dữ liệu không hợp lệ', 'TOKEN_INVALID');
  }

  const rawNow = clock.now();
  const currentMs = Number.isFinite(options.nowMs)
    ? options.nowMs
    : (rawNow instanceof Date ? rawNow.getTime() : Number(rawNow));
  const nowSec = Math.floor(currentMs / 1000);
  if (parsed.e <= nowSec) {
    throw new ApiError(
      410,
      'Mã QR check-in đã hết hạn. Vui lòng yêu cầu bệnh nhân làm mới mã QR',
      'TOKEN_EXPIRED',
    );
  }

  return {
    appointmentId: parsed.a.trim(),
    patientIndex: parsed.p,
    exp: parsed.e,
  };
}

module.exports = {
  TOKEN_VERSION,
  CHECKIN_QR_TTL_SECONDS,
  MAX_CHECKIN_TOKEN_LENGTH,
  deriveSigningKey,
  signCheckinToken,
  verifyCheckinToken,
};
