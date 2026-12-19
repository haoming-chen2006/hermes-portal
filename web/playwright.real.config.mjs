import { defineConfig } from '@playwright/test';
import base from './playwright.config.mjs';

// Runs e2e/real.spec.mjs against lane 1's real portal (REAL_PORTAL_URL, default http://127.0.0.1:4810).
export default defineConfig({
  ...base,
  testMatch: /real\.spec\.mjs/,
  timeout: 240_000,
  webServer: [base.webServer[1]],
});
