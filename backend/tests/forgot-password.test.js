const crypto = require('crypto');
const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const mongoose = require('mongoose');
const bcrypt = require('bcryptjs');

process.env.NODE_ENV = 'test';
process.env.JWT_SECRET = 'forgot_password_test_secret';
const TEST_DB_URI = process.env.MONGO_TEST_URI || 'mongodb://127.0.0.1:27017/clinic_booking_test_forgot_password';

const app = require('../src/app');
const { User } = require('../src/models');
const { ROLES, GENDERS } = require('../src/constants/enums');

let server;
let baseUrl;

async function apiRequest(method, path, body) {
  const headers = { 'Content-Type': 'application/json' };
  const res = await fetch(`${baseUrl}${path}`, {
    method,
    headers,
    body: body ? JSON.stringify(body) : undefined,
  });
  const data = await res.json().catch(() => ({}));
  return { status: res.status, body: data };
}

describe('Forgot & Reset Password API Tests', () => {
  before(async () => {
    await mongoose.connect(TEST_DB_URI);
    await mongoose.connection.db.dropDatabase();

    await User.create({
      id: 9991,
      email: 'user.forgot@example.com',
      fullName: 'Nguyen Van Test',
      password: await bcrypt.hash('oldPassword123', 10),
      userType: ROLES.PATIENT,
      gender: GENDERS.MALE,
      isEnable: true,
    });

    await new Promise((resolve) => {
      server = http.createServer(app);
      server.listen(0, () => {
        const port = server.address().port;
        baseUrl = `http://127.0.0.1:${port}`;
        resolve();
      });
    });
  });

  after(async () => {
    if (server) {
      await new Promise((resolve) => server.close(resolve));
    }
    await mongoose.connection.db.dropDatabase();
    await mongoose.disconnect();
  });

  it('1. Không lộ email khi email không tồn tại trong hệ thống (trả 200 anti-enumeration)', async () => {
    const res = await apiRequest('POST', '/api/auth/forgot-password', { email: 'notfound@example.com' });
    assert.strictEqual(res.status, 200);
    assert.strictEqual(res.body.success, true);
  });

  it('2. Gửi yêu cầu quên mật khẩu thành công và tạo resetPasswordTokenHash (15 phút)', async () => {
    const res = await apiRequest('POST', '/api/auth/forgot-password', { email: 'user.forgot@example.com' });
    assert.strictEqual(res.status, 200);
    assert.strictEqual(res.body.success, true);

    const user = await User.findOne({ email: 'user.forgot@example.com' });
    assert.ok(user.resetPasswordTokenHash);
    assert.ok(user.resetPasswordExpires instanceof Date);
    assert.ok(user.resetPasswordExpires.getTime() > Date.now());
  });

  it('3. Đặt lại mật khẩu với token không hợp lệ -> 400', async () => {
    const res = await apiRequest('POST', '/api/auth/reset-password', {
      token: 'WRONG_RESET_TOKEN',
      newPassword: 'NewPassword@123',
      confirmPassword: 'NewPassword@123',
    });
    assert.strictEqual(res.status, 400);
  });

  it('4. Đặt lại mật khẩu thành công với đúng token reset (single-use)', async () => {
    const rawToken = crypto.randomBytes(32).toString('hex');
    const user = await User.findOne({ email: 'user.forgot@example.com' });
    user.resetPasswordTokenHash = crypto.createHash('sha256').update(rawToken).digest('hex');
    user.resetPasswordExpires = new Date(Date.now() + 15 * 60 * 1000);
    await user.save();

    const res = await apiRequest('POST', '/api/auth/reset-password', {
      token: rawToken,
      newPassword: 'MyBrandNewPassword@123',
      confirmPassword: 'MyBrandNewPassword@123',
    });
    assert.strictEqual(res.status, 200);

    // Verify login with new password
    const loginRes = await apiRequest('POST', '/api/auth/login', {
      email: 'user.forgot@example.com',
      password: 'MyBrandNewPassword@123',
    });
    assert.strictEqual(loginRes.status, 200);
    assert.strictEqual(loginRes.body.success, true);
  });
});

