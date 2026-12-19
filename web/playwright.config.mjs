import { defineConfig } from '@playwright/test';

export default defineConfig({
  testDir: 'e2e',
  globalSetup: './e2e/global-setup.mjs',
  testMatch: /.*\.spec\.mjs/,
  timeout: 45_000,
  fullyParallel: false,
  workers: 1,
  reporter: [['list']],
  outputDir: 'test-results',
  use: {
    baseURL: 'http://localhost:5810/gateway/',
    trace: 'retain-on-failure',
    launchOptions: {
      args: [
        '--use-fake-ui-for-media-stream',
        '--use-fake-device-for-media-stream',
        `--use-file-for-fake-audio-capture=${new URL('./dev/fixtures/voice-question.wav', import.meta.url).pathname}`,
        '--autoplay-policy=no-user-gesture-required',
      ],
    },
  },
  webServer: [
    { command: 'MOCK_SPEED=12 node dev/mock-portal.mjs --port 4811', url: 'http://127.0.0.1:4811/health', reuseExistingServer: false },
    { command: 'node dev/serve.mjs --port 5810', url: 'http://localhost:5810/gateway/index.html', reuseExistingServer: false },
  ],
});
