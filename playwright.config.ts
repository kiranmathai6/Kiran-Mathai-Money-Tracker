import { defineConfig, devices } from '@playwright/test';

// PW_CHROMIUM: use a pre-installed Chromium (e.g. in sandboxed environments). CI installs its own.
const executablePath = process.env.PW_CHROMIUM || undefined;

export default defineConfig({
  testDir: 'tests/e2e',
  timeout: 30_000,
  retries: process.env.CI ? 1 : 0,
  reporter: process.env.CI ? 'github' : 'list',
  use: {
    baseURL: 'http://localhost:4173/',
    timezoneId: 'Australia/Adelaide',
    locale: 'en-AU',
    launchOptions: executablePath ? { executablePath } : {},
  },
  webServer: { command: 'npx vite preview --port 4173 --strictPort', port: 4173, reuseExistingServer: true },
  projects: [
    { name: 'phone', use: { ...devices['iPhone 14'], browserName: 'chromium', deviceScaleFactor: 1 } },
    { name: 'desktop', use: { viewport: { width: 1360, height: 900 } } },
  ],
});
