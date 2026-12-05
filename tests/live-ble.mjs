// Explicit hardware test. Chooses only the previously identified O2_SHIELD.
// DeviceAccess is the Chromium device-picker API; no simulated Bluetooth is used.
import { chromium, expect } from '@playwright/test';
import { mkdir, readFile, writeFile } from 'node:fs/promises';

await mkdir('artifacts', { recursive: true });
const browser = await chromium.launch({ channel: 'msedge', headless: true });
const page = await browser.newPage({ viewport: { width: 1440, height: 1100 }, acceptDownloads: true });
const cdp = await page.context().newCDPSession(page);
const report = { startedAt: new Date().toISOString(), selected: null, connected: false, lambda: null, csvRows: 0, errors: [] };
let choosing = false;
let lastPrompt;
await cdp.send('DeviceAccess.enable');
cdp.on('DeviceAccess.deviceRequestPrompted', event => {
  lastPrompt = event.id;
  const device = event.devices.find(device => device.name === 'O2_SHIELD');
  if (!device || choosing) return;
  choosing = true; report.selected = device.name;
  void cdp.send('DeviceAccess.selectPrompt', { id: event.id, deviceId: device.id }).catch(error => report.errors.push(error.message));
});
page.on('pageerror', error => report.errors.push(error.message));
try {
  await page.goto('http://127.0.0.1:4173');
  await page.getByRole('button', { name: 'Bluetooth verbinden' }).click();
  await expect(page.getByRole('button', { name: 'Verbindung trennen' })).toBeVisible({ timeout: 35000 });
  report.connected = true;
  await expect(page.getByTestId('lambda-value')).not.toHaveText('—', { timeout: 45000 });
  report.lambda = await page.getByTestId('lambda-value').textContent();
  await page.getByRole('button', { name: 'Aufzeichnung starten' }).click();
  await expect(page.getByText('Aufzeichnung läuft')).toBeVisible();
  await page.waitForTimeout(5000);
  await page.getByRole('button', { name: 'Aufzeichnung stoppen' }).click();
  const downloading = page.waitForEvent('download');
  await page.getByRole('button', { name: /CSV exportieren/ }).click();
  const download = await downloading;
  await download.saveAs('artifacts/BLE-O2-SHIELD-Messung.csv');
  const csv = await readFile('artifacts/BLE-O2-SHIELD-Messung.csv', 'utf8');
  expect(csv).toContain('Bluetooth');
  report.csvRows = csv.split('\r\n').filter(Boolean).length - 1;
  expect(report.csvRows).toBeGreaterThan(5);
  await page.screenshot({ path: 'artifacts/desktop-ble-live.png', fullPage: true });
} catch (error) {
  report.errors.push(error.message);
  report.uiMessage = await page.locator('[role="alert"]').allTextContents().catch(() => []);
  process.exitCode = 1;
} finally {
  if (report.connected) await page.getByRole('button', { name: 'Verbindung trennen' }).click().catch(() => undefined);
  else if (lastPrompt) await cdp.send('DeviceAccess.cancelPrompt', { id: lastPrompt }).catch(() => undefined);
  report.finishedAt = new Date().toISOString();
  await writeFile('artifacts/BLE-ui-result.json', JSON.stringify(report, null, 2));
  await browser.close();
  console.log(JSON.stringify(report));
}
