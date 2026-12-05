// Explicit hardware integration test: opens COM8 via the app's read-only bridge.
import { chromium, expect } from '@playwright/test';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';

await mkdir('artifacts', { recursive: true });
const context = await chromium.launchPersistentContext(path.resolve('.app-profile'), {
  channel: 'msedge', headless: true, viewport: { width: 1440, height: 1100 }, acceptDownloads: true,
});
const raw = [];
const errors = [];
const page = await context.newPage();
page.on('pageerror', error => errors.push(error.message));
page.on('websocket', socket => socket.on('framereceived', frame => {
  try { const message = JSON.parse(String(frame.payload)); if (message.type === 'data') raw.push(Buffer.from(message.base64, 'base64')); } catch {}
}));
try {
  await page.goto('http://127.0.0.1:4173');
  await page.getByRole('button', { name: 'USB am PC' }).click();
  await expect(page.getByTestId('lambda-value')).not.toHaveText('—', { timeout: 45000 });
  const live = {
    timestamp: new Date().toISOString(),
    lambda: await page.getByTestId('lambda-value').textContent(),
    battery: await page.locator('.metric').nth(2).locator('strong').textContent(),
    diagnosis: await page.locator('.diagnosis').textContent(),
  };
  expect(live.diagnosis).toBe('No failure, Diagnosis OK');
  await page.getByRole('button', { name: 'Aufzeichnung starten' }).click();
  await expect(page.getByText('Aufzeichnung läuft')).toBeVisible();
  await page.waitForTimeout(5000);
  await page.getByRole('button', { name: 'Aufzeichnung stoppen' }).click();
  await expect(page.getByRole('button', { name: /CSV exportieren/ }).first()).toBeVisible();
  const downloading = page.waitForEvent('download');
  await page.getByRole('button', { name: /CSV exportieren/ }).first().click();
  const download = await downloading;
  await download.saveAs('artifacts/UNO-COM8-Messung.csv');
  const csv = await readFile('artifacts/UNO-COM8-Messung.csv', 'utf8');
  expect(csv).toContain('USB · COM8');
  expect(csv.split('\r\n').length).toBeGreaterThan(7);
  expect(errors).toEqual([]);
  await page.screenshot({ path: 'artifacts/desktop-live.png', fullPage: true });
  await page.getByRole('button', { name: 'Verbindung trennen' }).click();
  await writeFile('artifacts/UNO-live-result.json', JSON.stringify({ ...live, csvRows: csv.split('\r\n').filter(Boolean).length - 1, errors }, null, 2));
  console.log(JSON.stringify({ ...live, csvRows: csv.split('\r\n').filter(Boolean).length - 1, errors }));
} finally {
  await context.close();
  await writeFile('artifacts/UNO-COM8-Rohdaten.log', Buffer.concat(raw));
}
