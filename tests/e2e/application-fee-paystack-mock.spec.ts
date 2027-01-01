import { expect, test } from '@playwright/test';

test('application fee unlocks only after isolated provider verification and duplicate verification is idempotent', async ({ page }) => {
  await page.goto('/');
  await page.getByRole('button', { name: 'Sign In' }).first().click();
  await page.getByRole('button', { name: /Create Fresh Test Applicant/i }).click();

  const emailInput = page.getByLabel('Email Address');
  const testEmail = await emailInput.inputValue();
  expect(testEmail).toMatch(/^test\.applicant\.\d+@example\.com$/);

  await page.getByPlaceholder('e.g. Omoregie Osaretin David').fill('E2E PAYSTACK MOCK APPLICANT');
  await page.getByRole('textbox', { name: 'Password' }).fill('TestApplicant123!');
  await page.getByRole('button', { name: 'Create Account & Proceed' }).click();

  await expect(page.getByText('E2E PAYSTACK MOCK APPLICANT', { exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Admissions', exact: true }).first().click();
  await page.getByRole('button', { name: 'Start Online Application Form', exact: true }).click();

  await expect(page.getByRole('heading', { name: 'Application Form Fee Payment', exact: true })).toBeVisible();
  await expect(page.getByRole('option', { name: /National Diploma \(ND\).*7,500/ })).toBeVisible();
  await page.getByRole('button', { name: 'Continue to Secure Paystack Checkout' }).click();

  await expect(page).toHaveURL(/\/__e2e\/paystack\/checkout\?reference=/);
  await expect(page.getByRole('heading', { name: 'Paystack Test Checkout (Mock)' })).toBeVisible();
  await expect(page.getByText(/does not charge money and is not a real Paystack page/i)).toBeVisible();

  await page.getByRole('button', { name: 'Complete test payment' }).click();
  await expect(page).toHaveURL(/[?]reference=EDOCASTI-PSK-/);
  await expect(page.getByText(/Online Application Wizard/i)).toBeVisible();
  await expect(page.getByRole('button', { name: 'Submit Application' })).toBeVisible();

  const session = await page.evaluate(() => {
    const key = Object.keys(sessionStorage).find((item) => item.startsWith('edocasti-appfee:'));
    return key ? { reference: key.slice('edocasti-appfee:'.length), credential: sessionStorage.getItem(key) || '' } : null;
  });
  expect(session).not.toBeNull();
  expect(session?.credential).toBeTruthy();

  const token = await page.evaluate(() => localStorage.getItem('edocasti_token') || '');
  expect(token).toBeTruthy();

  const invalidCredential = await page.evaluate(async ({ reference }) => {
    const response = await fetch('/api/v1/admissions/application-fee/paystack/verify', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ reference, credential: 'invalid-e2e-credential' }),
    });
    return response.status;
  }, { reference: session!.reference });
  expect(invalidCredential).toBe(403);

  const duplicateVerification = await page.evaluate(async ({ reference, credential }) => {
    const response = await fetch('/api/v1/admissions/application-fee/paystack/verify', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ reference, credential }),
    });
    return { status: response.status, body: await response.json() };
  }, session!);
  expect(duplicateVerification.status).toBe(200);
  expect(duplicateVerification.body.success).toBe(true);
  expect(duplicateVerification.body.verified).toBe(true);

  const paymentStatus = await page.evaluate(async (authToken) => {
    const response = await fetch('/api/v1/admissions/payment-status', {
      headers: { Authorization: `Bearer ${authToken}` },
    });
    return { status: response.status, body: await response.json() };
  }, token);
  expect(paymentStatus.status).toBe(200);
  expect(paymentStatus.body.applicationFeePaid).toBe(true);
  const appFeePayments = paymentStatus.body.payments.filter((payment: any) =>
    String(payment.feeType || '').toUpperCase() === 'APPLICATION_FEE'
  );
  expect(appFeePayments).toHaveLength(1);
  expect(appFeePayments[0].verificationSource).toBe('EDOCASTI_PAYSTACK_TEST_MOCK');
  expect(String(appFeePayments[0].providerTransactionId)).toMatch(/^EDOCASTI-MOCK-/);
});
