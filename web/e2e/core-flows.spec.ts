import { expect, test, type Page } from '@playwright/test';

async function loginViaLampForm(page: Page, email: string, password: string) {
  await page.goto('/login');
  const room = page.locator('#room');
  await expect(room).toBeVisible();
  const className = (await room.getAttribute('class')) || '';
  if (!className.includes('on')) {
    await page.locator('.lamp-prompt').click();
    await expect(page.locator('#room.on')).toBeVisible();
  }
  await page.locator('#email').fill(email);
  await page.locator('#password').fill(password);
  await page.locator('button[type="submit"]').click();
}

test.describe('ClinicBooking core flows (E2E)', () => {
  test('public landing and doctors page load cleanly with zero uncaught page errors', async ({ page }) => {
    const errors: string[] = [];
    page.on('pageerror', (err) => errors.push(err.message));

    await page.goto('/');
    await expect(page).toHaveTitle(/Clinic|Nano|Booking/i);

    await page.goto('/doctors');
    await expect(page.locator('body')).toContainText(/Bác sĩ|Chuyên khoa|Đặt lịch/i);
    expect(errors).toEqual([]);
  });

  test('unauthenticated access to protected routes redirects to /login', async ({ page }) => {
    await page.goto('/admin/dashboard');
    await expect(page).toHaveURL(/\/login/);

    await page.goto('/patient/appointments');
    await expect(page).toHaveURL(/\/login/);
  });

  test('seeded patient logs in, opens appointments, and makes zero requests to api.qrserver.com', async ({ page }) => {
    const externalQrRequests: string[] = [];
    page.on('request', (req) => {
      if (req.url().includes('qrserver.com')) {
        externalQrRequests.push(req.url());
      }
    });

    const appointmentsResponsePromise = page.waitForResponse(
      (res) => res.url().includes('/api/appointments/my-upcoming') && res.status() === 200,
    );

    await loginViaLampForm(page, 'patient.demo01@example.com', '123456');
    await expect(page).toHaveURL(/\/patient\/profile/);

    await page.goto('/patient/appointments');
    const res = await appointmentsResponsePromise;
    expect(res.ok()).toBe(true);
    expect(externalQrRequests).toEqual([]);
  });

  test('seeded receptionist verifies scanner empty-Enter guard and >512 char length validation', async ({ page }) => {
    await loginViaLampForm(page, 'receptionist.demo@example.com', '123456');
    await expect(page).toHaveURL(/\/receptionist\/dashboard/);

    await page.goto('/receptionist/appointment');
    const scannerInput = page.getByLabel('Ô quét mã QR check-in');
    await expect(scannerInput).toBeVisible();

    let scanApiCalls = 0;
    page.on('request', (req) => {
      if (req.url().includes('/api/appointments/checkin/scan')) scanApiCalls += 1;
    });

    await scannerInput.press('Enter');
    await scannerInput.fill('x'.repeat(513));
    await scannerInput.press('Enter');

    await expect(page.getByText('Chuỗi quét QR vượt quá độ dài tối đa 512 ký tự.')).toBeVisible();
    expect(scanApiCalls).toBe(0);
  });
});
