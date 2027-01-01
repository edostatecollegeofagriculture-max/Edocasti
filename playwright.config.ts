import { defineConfig, devices } from '@playwright/test';

const baseURL = process.env.PLAYWRIGHT_BASE_URL || 'http://127.0.0.1:3000';

export default defineConfig({
  testDir: './tests/e2e',
  testMatch: 'public-portal.spec.ts',
  fullyParallel: false,
  forbidOnly: Boolean(process.env.CI),
  retries: process.env.CI ? 1 : 0,
  workers: process.env.CI ? 1 : undefined,
  reporter: process.env.CI ? 'github' : 'list',
  timeout: 30_000,
  expect: { timeout: 8_000 },
  use: {
    baseURL,
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
    video: 'retain-on-failure',
  },
  projects: [
    {
      name: 'chromium',
      use: { ...devices['Desktop Chrome'] },
    },
  ],
  webServer: process.env.PLAYWRIGHT_BASE_URL
    ? undefined
    : {
        command: 'npm run e2e:prepare-db && npm run dev',
        url: baseURL,
        reuseExistingServer: !process.env.CI,
        timeout: 120_000,
        env: {
          NODE_ENV: 'test',
          PORT: '3000',
          JWT_SECRET: 'playwright-local-test-secret-not-for-production',
          EDOCASTI_DATABASE_ADAPTER: 'sqlite',
          EDOCASTI_DATA_FILE: './data/e2e-browser.sqlite',
          EDOCASTI_SEED_DEMO_DATA: 'false',
          EDOCASTI_PAYSTACK_TEST_MOCK: '',
          PAYSTACK_ENABLED: 'false',
          PAYSTACK_SECRET_KEY: '',
          PAYSTACK_PUBLIC_KEY: '',
          // Browser tests do not use Vite HMR; avoid the shared default socket port.
          DISABLE_HMR: 'true',
        },
      },
});
