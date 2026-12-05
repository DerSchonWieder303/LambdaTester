import { defineConfig } from '@playwright/test';
export default defineConfig({
  testDir: './tests', testMatch: '**/*.spec.ts', timeout: 30000,
  use: { baseURL: 'http://127.0.0.1:4173', channel: 'msedge', headless: true, viewport: { width: 1440, height: 1100 }, acceptDownloads: true },
  outputDir: 'artifacts/ui', reporter: 'list'
});
