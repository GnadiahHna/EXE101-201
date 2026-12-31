const path = require('path');
const nodemailer = require('nodemailer');
const { ensureHermeticTestEnv } = require('../config/testHermetic');

const ENV_FILE_PATH = path.resolve(__dirname, '../../.env');

if (process.env.NODE_ENV === 'test') {
  ensureHermeticTestEnv();
} else {
  require('dotenv').config({ path: ENV_FILE_PATH, quiet: true });
}
const env = require('../config/env');

let transporter = null;
let transporterCacheKey = '';

function escapeHtml(str) {
  if (str == null) return '';
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#039;');
}

function formatDateVi(dateStr) {
  if (!dateStr) return 'Chưa xác định';
  const match = String(dateStr).trim().match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (!match) return String(dateStr);
  return `${match[3]}/${match[2]}/${match[1]}`;
}

function formatVnd(amount) {
  const num = Number(amount);
  if (!Number.isFinite(num)) return '0 đ';
  return `${Math.round(num).toLocaleString('vi-VN')} đ`;
}

function resolveAppUrl(link) {
  if (!link || typeof link !== 'string') return '';
  const trimmed = link.trim();
  if (!trimmed) return '';
  if (/^https?:\/\//i.test(trimmed)) return trimmed;
  const base = (env.frontendUrl || 'http://localhost:5173').replace(/\/+$/, '');
  return `${base}${trimmed.startsWith('/') ? '' : '/'}${trimmed}`;
}

function getSmtpConfig() {
  if (
    process.env.NODE_ENV !== 'test' &&
    (!process.env.SMTP_HOST || !process.env.SMTP_USER || !process.env.SMTP_PASS)
  ) {
    require('dotenv').config({ path: ENV_FILE_PATH, quiet: true });
  }
  const host = (process.env.SMTP_HOST || env.smtpHost || '').trim();
  const port = Number(process.env.SMTP_PORT || env.smtpPort || 587);
  const user = (process.env.SMTP_USER || env.smtpUser || '').trim();
  const pass = (process.env.SMTP_PASS || env.smtpPass || '').trim();
  const fromRaw = (process.env.SMTP_FROM || env.smtpFrom || '').trim();
  const from =
    fromRaw ||
    (user ? `"Nano Clinic" <${user}>` : `"Nano Clinic" <no-reply@${env.clinicWebsiteDomain || 'nanoclinic.vn'}>`);

  return { host, port, user, pass, from };
}

function isSmtpConfigured() {
  const { host, user, pass } = getSmtpConfig();
  return Boolean(host && user && pass);
}

const DEFAULT_MAIL_HEADERS = {
  'X-Entity-Ref-ID': 'NanoClinic-AutoNotification',
  'Auto-Submitted': 'auto-generated',
};

function buildMailHeaders() {
  const domain = env.clinicWebsiteDomain || 'nanoclinic.vn';
  return {
    ...DEFAULT_MAIL_HEADERS,
    'Message-ID': `<${Date.now()}.${Math.random().toString(36).slice(2)}@${domain}>`,
  };
}

function getTransporter() {
  const { host, port, user, pass } = getSmtpConfig();

  if (process.env.NODE_ENV === 'test') {
    ensureHermeticTestEnv();
    if (host && user && pass) {
      return nodemailer.createTransport({
        host,
        port,
        secure: port === 465,
        auth: { user, pass },
      });
    }
    return null;
  }

  if (!host || !user || !pass) {
    return null;
  }

  const cacheKey = `${host}:${port}:${user}`;
  if (transporter && transporterCacheKey === cacheKey) {
    return transporter;
  }

  transporter = nodemailer.createTransport({
    host,
    port,
    secure: port === 465,
    auth: { user, pass },
    connectionTimeout: 10000,
    greetingTimeout: 10000,
    socketTimeout: 15000,
  });
  transporterCacheKey = cacheKey;
  return transporter;
}

async function verifySmtpConnection() {
  const activeTransporter = getTransporter();
  if (!activeTransporter) {
    return { configured: false, ok: false, reason: 'SMTP_NOT_CONFIGURED' };
  }
  try {
    await activeTransporter.verify();
    return { configured: true, ok: true };
  } catch (err) {
    return { configured: true, ok: false, reason: err.message };
  }
}

function getStatusBadgeMeta(status) {
  const upper = String(status || '').toUpperCase();
  if (upper === 'CONFIRMED') {
    return { label: 'ĐÃ XÁC NHẬN', bg: '#dcfce7', color: '#166534' };
  }
  if (upper === 'PENDING_CONFIRMATION' || upper === 'PENDING_CONFIRM') {
    return { label: 'CHỜ LỄ TÂN XÁC NHẬN', bg: '#fef3c7', color: '#92400e' };
  }
  if (upper === 'PENDING_PAYMENT') {
    return { label: 'CHỜ THANH TOÁN', bg: '#dbeafe', color: '#1e40af' };
  }
  if (upper === 'CANCELLED') {
    return { label: 'ĐÃ HỦY', bg: '#fee2e2', color: '#991b1b' };
  }
  return { label: escapeHtml(upper || 'ĐÃ GHI NHẬN'), bg: '#e2e8f0', color: '#334155' };
}

/**
 * Generate responsive HTML email for appointment confirmation / booking receipt
 */
function buildAppointmentHtml({
  patientName,
  appointment,
  doctorName,
  specialtyName,
  patientsList,
  headingSubtitle,
  introMessage,
  actionLink,
}) {
  const clinicName = escapeHtml(env.clinicName || 'Phòng khám Đa khoa Quốc tế Nano Clinic');
  const clinicAddress = escapeHtml(
    env.clinicAddress || '123 Đường Nguyễn Trãi, Quận 1, TP. Hồ Chí Minh',
  );
  const clinicHotline = escapeHtml(env.clinicHotline || '1900 6868');
  const clinicEmail = 'lienhe@nanoclinic.vn';
  const checkinMinutes = Number(env.checkinEarlyMinutes) > 0 ? Number(env.checkinEarlyMinutes) : 15;

  const safePatientName = escapeHtml(patientName || 'Quý khách');
  const safeDoctorName = escapeHtml(doctorName || 'Bác sĩ chuyên khoa');
  const safeSpecialtyName = escapeHtml(specialtyName || 'Đa khoa');
  const safePatientsList = escapeHtml(patientsList || patientName || 'Người đặt');
  const appointmentNo = escapeHtml(appointment.appointmentNo || `AP${appointment.id}`);
  const apptTime = escapeHtml(appointment.appointmentTime || 'Chưa xác định');
  const apptDate = escapeHtml(formatDateVi(appointment.appointmentDate));
  const apptType =
    String(appointment.type || '').toUpperCase() === 'ONLINE'
      ? 'Dịch vụ đã ngừng. Vui lòng liên hệ lễ tân để được hỗ trợ.'
      : 'Khám trực tiếp tại phòng khám';

  const statusMeta = getStatusBadgeMeta(appointment.status);
  const subtitle = escapeHtml(
    headingSubtitle ||
      (String(appointment.status || '').toUpperCase() === 'CONFIRMED'
        ? 'Xác nhận lịch hẹn khám thành công'
        : 'Ghi nhận đặt lịch hẹn khám thành công'),
  );
  const intro = escapeHtml(
    introMessage ||
      (String(appointment.status || '').toUpperCase() === 'CONFIRMED'
        ? 'Lịch hẹn khám của quý khách tại Nano Clinic đã được xác nhận với thông tin chi tiết như sau:'
        : 'Hệ thống Nano Clinic đã ghi nhận yêu cầu đặt lịch khám của quý khách với thông tin chi tiết như sau:'),
  );

  const originalAmount = Number(appointment.originalAmount);
  const discountAmount = Number(appointment.discountAmount || 0);
  const finalAmount = Number(appointment.finalAmount);
  const hasFeeInfo = Number.isFinite(finalAmount) && finalAmount >= 0 && appointment.finalAmount != null;
  const codes = appointment.appliedVouchers?.map((v) => v.code).join(' + ') || appointment.voucherCode;
  const voucherCode = codes ? escapeHtml(codes) : '';

  let feeRowHtml = '';
  if (hasFeeInfo) {
    if (discountAmount > 0 && Number.isFinite(originalAmount) && originalAmount > finalAmount) {
      feeRowHtml = `
        <div class="info-row">
          <span class="info-label">Chi phí dự kiến:</span>
          <span class="info-val">
            <span style="text-decoration: line-through; color: #94a3b8; font-weight: 400; margin-right: 6px;">${formatVnd(originalAmount)}</span>
            <span style="color: #0e82fd;">${formatVnd(finalAmount)}</span>
            ${voucherCode ? `<span style="display: inline-block; margin-left: 6px; background: #dcfce7; color: #166534; font-size: 11px; padding: 2px 6px; border-radius: 4px;">Mã ${voucherCode}</span>` : ''}
          </span>
        </div>`;
    } else {
      feeRowHtml = `
        <div class="info-row">
          <span class="info-label">Chi phí dự kiến:</span>
          <span class="info-val" style="color: #0e82fd;">${formatVnd(finalAmount)}</span>
        </div>`;
    }
  }

  const ctaUrl = resolveAppUrl(
    actionLink ||
      `/ai-assistant?prompt=${encodeURIComponent(`Kiểm tra lịch hẹn #${appointment.appointmentNo || appointment.id} của tôi`)}`,
  );

  return `
<!DOCTYPE html>
<html lang="vi">
<head>
  <meta charset="utf-8">
  <style>
    body { font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif; background-color: #f4f7fb; margin: 0; padding: 20px; color: #333; }
    .card { max-width: 600px; margin: 0 auto; background: #ffffff; border-radius: 16px; overflow: hidden; box-shadow: 0 4px 16px rgba(0,0,0,0.06); }
    .header { background: linear-gradient(135deg, #1c7ed6 0%, #0b5ed7 100%); color: #ffffff; padding: 28px 24px; text-align: center; }
    .header h1 { margin: 0; font-size: 21px; font-weight: 700; letter-spacing: 0.4px; }
    .header p { margin: 6px 0 0; font-size: 14px; opacity: 0.92; }
    .content { padding: 28px 24px; }
    .greeting { font-size: 16px; font-weight: 600; margin-bottom: 12px; color: #111827; }
    .desc { font-size: 14px; line-height: 1.6; color: #4b5563; margin-bottom: 20px; }
    .info-box { background: #f8fafc; border: 1px solid #e2e8f0; border-radius: 12px; padding: 16px 20px; margin-bottom: 22px; }
    .info-row { padding: 8px 0; border-bottom: 1px dashed #e2e8f0; font-size: 14px; overflow: hidden; }
    .info-row:last-child { border-bottom: none; }
    .info-label { color: #64748b; display: inline-block; }
    .info-val { font-weight: 600; color: #0f172a; float: right; text-align: right; max-width: 65%; }
    .badge-status { display: inline-block; background-color: ${statusMeta.bg}; color: ${statusMeta.color}; font-size: 12px; font-weight: 700; padding: 3px 8px; border-radius: 6px; }
    .cta-wrap { text-align: center; margin: 22px 0; }
    .cta-btn { display: inline-block; background: #1c7ed6; color: #ffffff !important; padding: 12px 24px; border-radius: 8px; text-decoration: none; font-weight: 600; font-size: 14px; }
    .instructions { background: #fffbeb; border: 1px solid #fef3c7; border-radius: 10px; padding: 14px 16px; margin-bottom: 8px; }
    .instructions h4 { margin: 0 0 8px; font-size: 14px; color: #92400e; font-weight: 600; }
    .instructions ul { margin: 0; padding-left: 20px; font-size: 13px; color: #78350f; line-height: 1.55; }
    .footer { text-align: center; font-size: 12px; color: #64748b; padding: 18px 24px 24px; border-top: 1px solid #f1f5f9; background: #f8fafc; }
    .footer p { margin: 4px 0; }
  </style>
</head>
<body>
  <div class="card">
    <div class="header">
      <h1>${clinicName.toUpperCase()}</h1>
      <p>${subtitle}</p>
    </div>
    <div class="content">
      <div class="greeting">Kính gửi ${safePatientName},</div>
      <div class="desc">${intro}</div>

      <div class="info-box">
        <div class="info-row">
          <span class="info-label">Mã lịch hẹn:</span>
          <span class="info-val" style="color: #1c7ed6;">#${appointmentNo}</span>
        </div>
        <div class="info-row">
          <span class="info-label">Bác sĩ phụ trách:</span>
          <span class="info-val">${safeDoctorName}</span>
        </div>
        <div class="info-row">
          <span class="info-label">Chuyên khoa:</span>
          <span class="info-val">${safeSpecialtyName}</span>
        </div>
        <div class="info-row">
          <span class="info-label">Thời gian khám:</span>
          <span class="info-val" style="color: #dc2626;">${apptTime} • ${apptDate}</span>
        </div>
        <div class="info-row">
          <span class="info-label">Hình thức khám:</span>
          <span class="info-val">${apptType}</span>
        </div>
        <div class="info-row">
          <span class="info-label">Người khám:</span>
          <span class="info-val">${safePatientsList}</span>
        </div>
        ${feeRowHtml}
        <div class="info-row">
          <span class="info-label">Trạng thái:</span>
          <span class="info-val"><span class="badge-status">${statusMeta.label}</span></span>
        </div>
      </div>

      ${
        ctaUrl
          ? `<div class="cta-wrap"><a href="${escapeHtml(ctaUrl)}" class="cta-btn" target="_blank">Xem chi tiết &amp; Quản lý lịch hẹn</a></div>`
          : ''
      }

      <div class="instructions">
        <h4>Lưu ý khi đi khám:</h4>
        <ul>
          <li>Vui lòng có mặt và làm thủ tục check-in sớm trước giờ khám (tối đa <strong>${checkinMinutes} phút</strong> trước giờ hẹn; khuyến nghị đến sớm 15 phút).</li>
          <li>Mang theo Căn cước công dân (CCCD) và mã lịch hẹn <strong>#${appointmentNo}</strong> (hoặc mã QR check-in trong Trợ lý AI vào ngày khám).</li>
          <li>Nếu cần đổi giờ hoặc hủy lịch, vui lòng thực hiện trực tiếp qua Trợ lý AI trước giờ khám ít nhất ${Number(env.cancelMinHours) || 24} giờ.</li>
        </ul>
      </div>
    </div>
    <div class="footer">
      <p><strong>${clinicName}</strong></p>
      <p>Địa chỉ: ${clinicAddress}</p>
      <p>Hotline: ${clinicHotline} • Email: ${clinicEmail}</p>
    </div>
  </div>
</body>
</html>
`;
}

/**
 * Send appointment confirmation email directly (used by legacy send-confirmation endpoint or manual test)
 */
async function sendAppointmentConfirmationEmail({
  to,
  patientName,
  appointment,
  doctorName,
  specialtyName,
  patientsList,
  headingSubtitle,
  introMessage,
  actionLink,
}) {
  if (!to) {
    console.warn('[EmailService] Recipient email is missing, skipping email dispatch.');
    return { success: false, reason: 'NO_RECIPIENT' };
  }

  const apptCode = appointment.appointmentNo || appointment.id;
  const subject = `[Nano Clinic] Xác nhận đặt lịch khám thành công - Mã #${apptCode}`;
  const html = buildAppointmentHtml({
    patientName,
    appointment,
    doctorName,
    specialtyName,
    patientsList,
    headingSubtitle,
    introMessage,
    actionLink,
  });

  const activeTransporter = getTransporter();
  const { from } = getSmtpConfig();

  if (activeTransporter) {
    try {
      const info = await activeTransporter.sendMail({
        from,
        to,
        subject,
        html,
        headers: buildMailHeaders(),
      });
      console.log(`[EmailService] Appointment email sent via SMTP to ${to} (MessageId: ${info.messageId})`);
      return { success: true, mode: 'smtp', messageId: info.messageId };
    } catch (err) {
      console.error(`[EmailService] Failed to send appointment email via SMTP:`, err.message);
      throw err;
    }
  }

  // Fallback Dev / Mock logger
  console.log('\n=================== [EMAIL SERVICE - MOCK DISPATCH] ===================');
  console.log(`To: ${to}`);
  console.log(`Subject: ${subject}`);
  console.log(`Appointment: #${apptCode} • Doctor: ${doctorName} • Time: ${appointment.appointmentTime} ${appointment.appointmentDate}`);
  console.log('Status: SMTP not configured -> rendered in Mock/Dev Mode');
  console.log('=======================================================================\n');

  return { success: true, mode: 'mock' };
}

function redactUrlTokenForLog(rawUrl) {
  if (typeof rawUrl !== 'string' || !rawUrl) return '[REDACTED]';
  try {
    const parsed = new URL(rawUrl);
    return `${parsed.origin}${parsed.pathname}?[REDACTED]`;
  } catch {
    return '[REDACTED]';
  }
}

/**
 * Send Password Reset Link Email for Forgot Password flow
 */
async function sendPasswordResetEmail({ to, fullName, resetUrl }) {
  const clinicName = escapeHtml(env.clinicName || 'Phòng khám Đa khoa Quốc tế Nano Clinic');
  const clinicAddress = escapeHtml(
    env.clinicAddress || '123 Đường Nguyễn Trãi, Quận 1, TP. Hồ Chí Minh',
  );
  const clinicHotline = escapeHtml(env.clinicHotline || '1900 6868');
  const safeFullName = escapeHtml(fullName || 'Quý khách');
  const safeResetUrl = escapeHtml(resetUrl);
  const subject = '[Nano Clinic] Yêu cầu đặt lại mật khẩu tài khoản';
  const html = `
<!DOCTYPE html>
<html lang="vi">
<head>
  <meta charset="utf-8">
  <style>
    body { font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif; background-color: #f4f7fb; margin: 0; padding: 20px; color: #333; }
    .card { max-width: 600px; margin: 0 auto; background: #ffffff; border-radius: 16px; overflow: hidden; box-shadow: 0 4px 16px rgba(0,0,0,0.06); }
    .header { background: linear-gradient(135deg, #1c7ed6 0%, #0b5ed7 100%); color: #ffffff; padding: 28px 24px; text-align: center; }
    .header h1 { margin: 0; font-size: 21px; font-weight: 700; }
    .header p { margin: 6px 0 0; font-size: 14px; opacity: 0.9; }
    .content { padding: 28px 24px; }
    .greeting { font-size: 16px; font-weight: 600; margin-bottom: 12px; color: #111827; }
    .desc { font-size: 14px; line-height: 1.6; color: #4b5563; margin-bottom: 20px; }
    .btn-container { text-align: center; margin: 25px 0; }
    .btn { display: inline-block; background: #1c7ed6; color: #ffffff !important; padding: 14px 28px; border-radius: 8px; text-decoration: none; font-weight: 600; font-size: 15px; }
    .notice { font-size: 13px; color: #64748b; line-height: 1.5; margin-bottom: 20px; }
    .url-fallback { word-break: break-all; font-size: 12px; color: #1c7ed6; background: #f8fafc; padding: 10px; border-radius: 6px; }
    .footer { text-align: center; font-size: 12px; color: #64748b; padding: 18px 24px 24px; border-top: 1px solid #f1f5f9; background: #f8fafc; }
  </style>
</head>
<body>
  <div class="card">
    <div class="header">
      <h1>${clinicName.toUpperCase()}</h1>
      <p>Đặt lại mật khẩu tài khoản</p>
    </div>
    <div class="content">
      <div class="greeting">Xin chào ${safeFullName},</div>
      <div class="desc">
        Chúng tôi đã nhận được yêu cầu đặt lại mật khẩu cho tài khoản đăng ký với email này. Vui lòng bấm vào nút bên dưới để thiết lập mật khẩu mới:
      </div>

      <div class="btn-container">
        <a href="${safeResetUrl}" class="btn" target="_blank">Đặt lại mật khẩu</a>
      </div>

      <div class="notice">
        • Đường liên kết này có hiệu lực trong vòng <strong>15 phút</strong> và chỉ sử dụng được <strong>một lần</strong>.<br>
        • Nếu bạn không yêu cầu đặt lại mật khẩu, vui lòng bỏ qua email này hoặc liên hệ hotline phòng khám để được hỗ trợ bảo mật.<br><br>
        Nếu nút trên không bấm được, bạn có thể copy và dán liên kết sau vào trình duyệt:<br>
        <div class="url-fallback">${safeResetUrl}</div>
      </div>
    </div>
    <div class="footer">
      <p>${clinicName} • ${clinicAddress}</p>
      <p>Hotline: ${clinicHotline} • Email: lienhe@nanoclinic.vn</p>
    </div>
  </div>
</body>
</html>
  `;

  const activeTransporter = getTransporter();
  const { from } = getSmtpConfig();

  if (activeTransporter) {
    try {
      const info = await activeTransporter.sendMail({
        from,
        to,
        subject,
        html,
        headers: buildMailHeaders(),
      });
      console.log(`[EmailService] Password reset email sent via SMTP (MessageId: ${info.messageId})`);
      return { success: true, mode: 'smtp', messageId: info.messageId };
    } catch (err) {
      console.error(`[EmailService] Failed to send password reset email via SMTP:`, err.message);
      if (env.isProduction) {
        throw err;
      }
    }
  }

  // Fallback Dev / Mock logger (never log raw password reset token!)
  console.log('\n=================== [EMAIL SERVICE - PASSWORD RESET] ===================');
  console.log(`Subject: ${subject}`);
  console.log(`Reset URL: ${redactUrlTokenForLog(resetUrl)}`);
  console.log('Status: Rendered and dispatched in Mock/Dev Mode (token redacted from logs)');
  console.log('========================================================================\n');

  return { success: true, mode: 'mock' };
}

/**
 * Send Email Verification link
 */
async function sendEmailVerificationEmail({ to, fullName, verifyUrl }) {
  const clinicName = escapeHtml(env.clinicName || 'Phòng khám Đa khoa Quốc tế Nano Clinic');
  const clinicAddress = escapeHtml(
    env.clinicAddress || '123 Đường Nguyễn Trãi, Quận 1, TP. Hồ Chí Minh',
  );
  const clinicHotline = escapeHtml(env.clinicHotline || '1900 6868');
  const safeFullName = escapeHtml(fullName || 'Quý khách');
  const safeVerifyUrl = escapeHtml(verifyUrl);
  const subject = '[Nano Clinic] Xác minh địa chỉ email đăng ký';
  const html = `
<!DOCTYPE html>
<html lang="vi">
<head>
  <meta charset="utf-8">
  <style>
    body { font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif; background-color: #f4f7fb; margin: 0; padding: 20px; color: #333; }
    .card { max-width: 600px; margin: 0 auto; background: #ffffff; border-radius: 16px; overflow: hidden; box-shadow: 0 4px 16px rgba(0,0,0,0.06); }
    .header { background: linear-gradient(135deg, #1c7ed6 0%, #0b5ed7 100%); color: #ffffff; padding: 28px 24px; text-align: center; }
    .header h1 { margin: 0; font-size: 21px; font-weight: 700; }
    .header p { margin: 6px 0 0; font-size: 14px; opacity: 0.9; }
    .content { padding: 28px 24px; }
    .greeting { font-size: 16px; font-weight: 600; margin-bottom: 12px; color: #111827; }
    .desc { font-size: 14px; line-height: 1.6; color: #4b5563; margin-bottom: 20px; }
    .btn-container { text-align: center; margin: 25px 0; }
    .btn { display: inline-block; background: #10b981; color: #ffffff !important; padding: 14px 28px; border-radius: 8px; text-decoration: none; font-weight: 600; font-size: 15px; }
    .notice { font-size: 13px; color: #64748b; line-height: 1.5; margin-bottom: 20px; }
    .url-fallback { word-break: break-all; font-size: 12px; color: #1c7ed6; background: #f8fafc; padding: 10px; border-radius: 6px; }
    .footer { text-align: center; font-size: 12px; color: #64748b; padding: 18px 24px 24px; border-top: 1px solid #f1f5f9; background: #f8fafc; }
  </style>
</head>
<body>
  <div class="card">
    <div class="header">
      <h1>${clinicName.toUpperCase()}</h1>
      <p>Xác minh tài khoản người dùng</p>
    </div>
    <div class="content">
      <div class="greeting">Xin chào ${safeFullName},</div>
      <div class="desc">
        Cảm ơn bạn đã đăng ký tài khoản tại Nano Clinic. Vui lòng bấm vào nút bên dưới để xác minh địa chỉ email của bạn:
      </div>

      <div class="btn-container">
        <a href="${safeVerifyUrl}" class="btn" target="_blank">Xác minh Email</a>
      </div>

      <div class="notice">
        • Đường liên kết này có hiệu lực trong vòng <strong>24 giờ</strong>.<br>
        • Nếu bạn không thực hiện đăng ký tài khoản tại Nano Clinic, vui lòng bỏ qua email này.<br><br>
        Nếu nút trên không bấm được, bạn có thể copy và dán liên kết sau vào trình duyệt:<br>
        <div class="url-fallback">${safeVerifyUrl}</div>
      </div>
    </div>
    <div class="footer">
      <p>${clinicName} • ${clinicAddress}</p>
      <p>Hotline: ${clinicHotline} • Email: lienhe@nanoclinic.vn</p>
    </div>
  </div>
</body>
</html>
  `;

  const activeTransporter = getTransporter();
  const { from } = getSmtpConfig();

  if (activeTransporter) {
    try {
      const info = await activeTransporter.sendMail({
        from,
        to,
        subject,
        html,
        headers: buildMailHeaders(),
      });
      console.log(`[EmailService] Email verification sent via SMTP (MessageId: ${info.messageId})`);
      return { success: true, mode: 'smtp', messageId: info.messageId };
    } catch (err) {
      console.error(`[EmailService] Failed to send email verification via SMTP:`, err.message);
      if (env.isProduction) {
        throw err;
      }
    }
  }

  // Fallback Dev / Mock logger (never log raw verification token!)
  console.log('\n=================== [EMAIL SERVICE - EMAIL VERIFICATION] ===================');
  console.log(`Subject: ${subject}`);
  console.log(`Verify URL: ${redactUrlTokenForLog(verifyUrl)}`);
  console.log('Status: Rendered and dispatched in Mock/Dev Mode (token redacted from logs)');
  console.log('============================================================================\n');

  return { success: true, mode: 'mock' };
}

/**
 * Send Generic Custom HTML Email via SMTP (used by Outbox and Notification channels)
 */
async function sendGenericEmail({ to, subject, html, text }) {
  const activeTransporter = getTransporter();
  const { from } = getSmtpConfig();

  if (activeTransporter) {
    try {
      const info = await activeTransporter.sendMail({
        from,
        to,
        subject: subject || '[Nano Clinic] Thông báo',
        html: html || (text ? `<p>${escapeHtml(text)}</p>` : ''),
        text: text || undefined,
        headers: buildMailHeaders(),
      });
      console.log(`[EmailService] Notification email sent via SMTP to ${to} (MessageId: ${info.messageId})`);
      return { success: true, mode: 'smtp', messageId: info.messageId };
    } catch (err) {
      console.error(`[EmailService] Failed to send email via SMTP:`, err.message);
      throw err;
    }
  }

  // Fallback Dev / Mock logger
  console.log(`[EmailService Mock] To: ${to} | Subject: ${subject}`);
  return { success: true, mode: 'mock' };
}

module.exports = {
  sendAppointmentConfirmationEmail,
  sendPasswordResetEmail,
  sendEmailVerificationEmail,
  sendGenericEmail,
  buildAppointmentHtml,
  isSmtpConfigured,
  verifySmtpConnection,
  escapeHtml,
  resolveAppUrl,
  formatDateVi,
  formatVnd,
};
