import { expect, test } from '@playwright/test';

test('public portal loads and the sign-in dialog is usable', async ({ page, request }) => {
  const health = await request.get('/api/health');
  expect(health.status()).toBe(200);
  const healthBody = await health.json();
  expect(healthBody.status).toBe('UP');
  expect(healthBody.persistentStateReady).toBe(true);

  await page.goto('/');
  await expect(page).toHaveTitle(/EDOCASTI Portal/);
  await expect(page.getByRole('button', { name: 'Sign In' }).first()).toBeVisible();

  await page.getByRole('button', { name: 'Sign In' }).first().click();
  await expect(page.getByRole('heading', { name: 'Portal Sign In' })).toBeVisible();
  await expect(page.getByLabel('Email Address or Username')).toBeVisible();
  await expect(page.getByRole('textbox', { name: 'Password' })).toBeVisible();
});

test('invalid credentials are rejected without opening a browser-native dialog', async ({ page }) => {
  let nativeDialogSeen = false;
  page.on('dialog', async (dialog) => {
    nativeDialogSeen = true;
    await dialog.dismiss();
  });

  await page.goto('/');
  await page.getByRole('button', { name: 'Sign In' }).first().click();

  await page.getByLabel('Email Address or Username').fill('e2e.invalid@example.test');
  await page.getByRole('textbox', { name: 'Password' }).fill('Incorrect-E2E-Password-123!');
  await page.getByRole('button', { name: 'Sign In' }).last().click();

  const loginError = page.getByRole('alert');
  await expect(loginError).toBeVisible();
  await expect(loginError).toContainText(/invalid email or password|login was not successful|authentication failed|invalid credentials|account details/i);

  // A failed login must leave the user on the sign-in screen.
  await expect(page.getByRole('heading', { name: 'Portal Sign In' })).toBeVisible();
  expect(nativeDialogSeen).toBe(false);
});

test('fresh applicant can register, sign in again, and retain the session after reload', async ({ page }) => {
  await page.goto('/');
  await page.getByRole('button', { name: 'Sign In' }).first().click();

  await page.getByRole('button', { name: /Create Fresh Test Applicant/i }).click();
  await expect(page.getByRole('heading', { name: 'Create Applicant Account' })).toBeVisible();

  const emailInput = page.getByLabel('Email Address');
  await expect(emailInput).toBeVisible();
  const testEmail = await emailInput.inputValue();
  expect(testEmail).toMatch(/^test\.applicant\.\d+@example\.com$/);

  await page.getByPlaceholder('e.g. Omoregie Osaretin David').fill('E2E TEST APPLICANT');
  await page.getByRole('textbox', { name: 'Password' }).fill('TestApplicant123!');
  await page.getByRole('button', { name: 'Create Account & Proceed' }).click();

  await expect(page.getByRole('heading', { name: 'Create Applicant Account' })).toHaveCount(0);
  await expect(page.getByText('E2E TEST APPLICANT', { exact: true })).toBeVisible();
  await expect(page.getByText('APPLICANT', { exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Admissions', exact: true }).first()).toBeVisible();
  await expect(page.getByRole('button', { name: 'Student Portal', exact: true })).toHaveCount(0);

  const authenticatedProfile = await page.evaluate(async () => {
    const token = localStorage.getItem('edocasti_token');
    const response = await fetch('/api/v1/auth/me', {
      headers: { Authorization: `Bearer ${token || ''}` },
    });
    return { status: response.status, body: await response.json() };
  });
  expect(authenticatedProfile.status).toBe(200);
  expect(authenticatedProfile.body.success).toBe(true);
  expect(authenticatedProfile.body.user.role).toBe('APPLICANT');
  expect(authenticatedProfile.body.user.email).toBe(testEmail);

  // Sign out, then prove the newly-created applicant can authenticate normally.
  await page.getByTitle('Logout from portal').click();
  await expect(page.getByRole('button', { name: 'Sign In' }).first()).toBeVisible();
  await page.getByRole('button', { name: 'Sign In' }).first().click();
  await page.getByLabel('Email Address or Username').fill(testEmail);
  await page.getByRole('textbox', { name: 'Password' }).fill('TestApplicant123!');
  await page.getByRole('button', { name: 'Secure Sign In' }).click();

  await expect(page.getByText('E2E TEST APPLICANT', { exact: true })).toBeVisible();
  await expect(page.getByText('APPLICANT', { exact: true })).toBeVisible();

  // The authenticated session must survive a full browser reload.
  await page.reload();
  await expect(page.getByText('E2E TEST APPLICANT', { exact: true })).toBeVisible();
  await expect(page.getByText('APPLICANT', { exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Student Portal', exact: true })).toHaveCount(0);

  const reloadedProfile = await page.evaluate(async () => {
    const token = localStorage.getItem('edocasti_token');
    const response = await fetch('/api/v1/auth/me', {
      headers: { Authorization: `Bearer ${token || ''}` },
    });
    return { status: response.status, body: await response.json() };
  });
  expect(reloadedProfile.status).toBe(200);
  expect(reloadedProfile.body.success).toBe(true);
  expect(reloadedProfile.body.user.role).toBe('APPLICANT');
});

test('student can open the student workspace without staff navigation', async ({ page }) => {
  await page.goto('/');
  await page.getByRole('button', { name: 'Sign In' }).first().click();
  await page.getByRole('button', { name: 'Student (Blessing)', exact: true }).click();
  await page.getByRole('button', { name: 'Secure Sign In' }).click();

  await expect(page.getByText('STUDENT', { exact: true })).toBeVisible();
  const studentAdminGuard = await page.evaluate(async () => {
    const token = localStorage.getItem('edocasti_token');
    const response = await fetch('/api/v1/staging/demo-data/status', {
      headers: { Authorization: `Bearer ${token || ''}` },
    });
    return response.status;
  });
  expect(studentAdminGuard).toBe(403);

  const studentPortalButton = page.getByRole('button', { name: 'Student Portal', exact: true });
  await expect(studentPortalButton).toBeVisible();
  await studentPortalButton.click();

  await expect(page.getByRole('button', { name: 'Course Enrolment & Slips' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Exam Results' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Bursary Fees & Payments' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Management' })).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Admissions', exact: true })).toHaveCount(0);
});

test('Super Admin can open Document Studio and inspect templates without saving changes', async ({ page }) => {
  await page.goto('/');
  await page.getByRole('button', { name: 'Sign In' }).first().click();
  await page.getByRole('button', { name: 'Super Admin', exact: true }).click();
  await page.getByRole('button', { name: 'Secure Sign In' }).click();

  await expect(page.getByText('SUPER ADMIN', { exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Management' }).click();

  const documentStudioNav = page.getByRole('button', { name: 'Document Studio', exact: true });
  await expect(documentStudioNav).toBeVisible();
  await documentStudioNav.click();

  await expect(page.getByRole('heading', { name: 'Document Studio', exact: true })).toBeVisible();
  await expect(page.getByLabel('Choose document')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Save template' })).toBeVisible();
  await expect(page.getByText(/sample preview/i)).toBeVisible();
});

test('new applicant must pass the server-verified application-fee gate before the form opens', async ({ page }) => {
  await page.goto('/');
  await page.getByRole('button', { name: 'Sign In' }).first().click();
  await page.getByRole('button', { name: /Create Fresh Test Applicant/i }).click();

  const emailInput = page.getByLabel('Email Address');
  const testEmail = await emailInput.inputValue();
  expect(testEmail).toMatch(/^test\\.applicant\\.\\d+@example\\.com$/);

  await page.getByPlaceholder('e.g. Omoregie Osaretin David').fill('E2E PAYMENT GATE APPLICANT');
  await page.getByRole('textbox', { name: 'Password' }).fill('TestApplicant123!');
  await page.getByRole('button', { name: 'Create Account & Proceed' }).click();

  await expect(page.getByText('E2E PAYMENT GATE APPLICANT', { exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Admissions', exact: true }).first().click();

  const startApplication = page.getByRole('button', { name: 'Start Online Application Form', exact: true });
  await expect(startApplication).toBeVisible();
  await startApplication.click();

  await expect(page.getByRole('heading', { name: 'Application Form Fee Payment', exact: true })).toBeVisible();
  await expect(page.getByText(/application form unlocks only after the server verifies the transaction/i)).toBeVisible();
  await expect(page.getByRole('button', { name: /Continue to Secure Paystack Checkout/i })).toBeVisible();

  // No application wizard or submission is available before provider verification.
  await expect(page.getByText(/Online Application Wizard/i)).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Submit Application' })).toHaveCount(0);
});
