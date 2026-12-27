import { defineConfig } from '@playwright/test';

export default defineConfig({
  testDir: './tests/Browser',
  fullyParallel: true,
  use: { baseURL: 'http://127.0.0.1:8765', trace: 'retain-on-failure', channel: process.env.PLAYWRIGHT_CHANNEL },
  webServer: {
    command: 'php artisan serve --host=127.0.0.1 --port=8765',
    url: 'http://127.0.0.1:8765',
    reuseExistingServer: !process.env.CI,
    env: { APP_ENV: 'testing', APP_DEBUG: 'false', SESSION_SECURE_COOKIE: 'false' },
  },
});
