const { defineConfig } = require('@playwright/test');
const path = require('path');

const root = path.resolve(__dirname, '../../..');
const port = Number(process.env.WEB_E2E_PORT ?? 4173);
const mockPort = Number(process.env.WEB_E2E_MOCK_PORT ?? 9998);
const baseURL = `http://127.0.0.1:${port}`;
const apiURL = `http://127.0.0.1:${mockPort}`;

module.exports = defineConfig({
  testDir: __dirname,
  testMatch: '*.spec.js',
  workers: 1,
  retries: 0,
  forbidOnly: true,
  timeout: 30000,
  outputDir: path.join(root, 'e2e-results/web/artifacts'),
  reporter: [
    ['list'],
    ['junit', { outputFile: path.join(root, 'e2e-results/web/report.xml') }],
  ],
  use: {
    baseURL,
    browserName: 'chromium',
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
  },
  webServer: [
    {
      command: `node scripts/e2e/mock-api.js ${mockPort}`,
      url: `${apiURL}/__mode`,
      cwd: root,
      reuseExistingServer: false,
    },
    {
      command: `npx expo export --platform web --output-dir dist/e2e-web && node scripts/e2e/web/server.js ${port}`,
      url: baseURL,
      cwd: root,
      env: {
        APP_VARIANT: 'development',
        EXPO_PUBLIC_APP_ENV: 'development',
        EXPO_PUBLIC_API_URL: apiURL,
        EXPO_PUBLIC_AUTH_API_URL: apiURL,
        EXPO_PUBLIC_API_TRUSTED_ORIGINS: '',
      },
      timeout: 180000,
      reuseExistingServer: false,
    },
  ],
});
