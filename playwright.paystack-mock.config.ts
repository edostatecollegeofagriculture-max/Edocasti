import { defineConfig, devices } from '@playwright/test';

const baseURL = 'http://127.0.0.1:3001';

export default defineConfig({
  testDir: './tests/e2e',
  testMatch: 'application-fee-paystack-mock.spec.ts',
  fullyParallel: false,
  workers: 1,
  reporter: 'list',
  timeout: 45_000,
  expect: { timeout: 10_000 },
  use: {
    baseURL,
    ...devices['Desktop Chrome'],
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
    video: 'retain-on-failure',
  },
  webServer: {
    command: 'npm run e2e:prepare-db && npm run dev',
    url: `${baseURL}/api/health`,
    reuseExistingServer: false,
    timeout: 120_000,
    env: {
      NODE_ENV: 'test',
      PORT: '3001',
      JWT_SECRET: 'playwright-local-test-secret-not-for-production',
      EDOCASTI_DATABASE_ADAPTER: 'sqlite',
      EDOCASTI_DATA_FILE: './data/e2e-paystack-mock.sqlite',
      EDOCASTI_SEED_DEMO_DATA: 'false',
      EDOCASTI_PAYSTACK_TEST_MOCK: 'true',
      PAYSTACK_ENABLED: 'false',
      PAYSTACK_SECRET_KEY: '',
      PAYSTACK_PUBLIC_KEY: '',
      // Browser tests do not use Vite HMR; avoid the shared default socket port.
      DISABLE_HMR: 'true',
    },
  },
});
