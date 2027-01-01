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
