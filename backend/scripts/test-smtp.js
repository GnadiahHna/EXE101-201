/**
 * Quick SMTP connectivity & real email test script.
 * Usage:
 *   npm run test:smtp -- recipient@example.com
 */
const path = require('path');
require('dotenv').config({ path: path.resolve(__dirname, '../.env') });

const emailService = require('../src/services/email.service');
const env = require('../src/config/env');

async function main() {
  const targetEmail = (process.argv[2] || env.smtpUser || '').trim();

  if (!emailService.isSmtpConfigured()) {
    console.error('❌ Chưa cấu hình SMTP trong backend/.env (cần SMTP_HOST, SMTP_USER, SMTP_PASS).');
    process.exit(1);
  }

  if (!targetEmail) {
    console.error('❌ Vui lòng truyền email người nhận: npm run test:smtp -- tenban@gmail.com');
    process.exit(1);
  }

  console.log(`🔌 Đang kiểm tra kết nối SMTP tới ${env.smtpHost}:${env.smtpPort} (${env.smtpUser})...`);
  const verify = await emailService.verifySmtpConnection();
  if (!verify.ok) {
    console.error(`❌ Kết nối SMTP thất bại: ${verify.reason}`);
    process.exit(1);
  }
  console.log('✅ Kết nối SMTP thành công! Đang gửi email đặt lịch mẫu...');

  const result = await emailService.sendAppointmentConfirmationEmail({
    to: targetEmail,
    patientName: 'Bệnh nhân thử nghiệm',
    appointment: {
      id: 9999,
      appointmentNo: 'OFFTEST01',
      appointmentDate: new Date().toISOString().slice(0, 10),
      appointmentTime: '09:00',
      type: 'OFFLINE',
      status: 'PENDING_CONFIRMATION',
      originalAmount: 200000,
      discountAmount: 0,
      finalAmount: 200000,
    },
    doctorName: 'BS. Nguyễn Văn An',
    specialtyName: 'Nội tổng quát',
    patientsList: 'Bệnh nhân thử nghiệm',
  });

  console.log(`✅ Đã gửi mail thành công tới ${targetEmail} (mode=${result.mode}, messageId=${result.messageId || 'n/a'})`);
}

main().catch((err) => {
  console.error('❌ Lỗi gửi email thử nghiệm:', err.message);
  process.exit(1);
});
