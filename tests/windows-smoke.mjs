/** Run the actual desktop app in an isolated profile, including a real restart. */
import { _electron as electron, expect } from '@playwright/test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { mkdir, mkdtemp, readFile, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

const root = process.cwd();
const require = createRequire(import.meta.url);
const output = path.join(root, 'artifacts/windows/validation');
await mkdir(output, { recursive: true });
const profile = path.join(await mkdtemp(path.join(os.tmpdir(), 'lambda-pro-desktop-test-')), 'first-run-profile');
const executablePath = process.argv[2] ? path.resolve(process.argv[2]) : require('electron');
const packaged = Boolean(process.argv[2]);
const env = { ...process.env, LAMBDA_PRO_TEST_USER_DATA: profile };
delete env.ELECTRON_RUN_AS_NODE;
const errors = [];
const launch = () => electron.launch({
  executablePath, args: [...(packaged ? [] : [root]), '--lambda-pro-test'], env, timeout: 45000,
});
let application;
const report = { packaged, executablePath, checks: [], hardware: 'not requested' };
try {
  application = await launch();
  let page = await application.firstWindow();
  page.on('pageerror', error => errors.push(error.message));
  await expect(page.getByRole('heading', { name: 'Jeder Messwert zählt.' })).toBeVisible({ timeout: 30000 });
  const capabilities = await page.evaluate(() => ({
    node: typeof window.require, process: typeof window.process,
    bluetooth: Boolean(navigator.bluetooth), secure: window.isSecureContext,
  }));
  assert.deepEqual(capabilities, { node: 'undefined', process: 'undefined', bluetooth: true, secure: true });
  report.checks.push('sandboxed renderer and secure Web Bluetooth available');
  const ports = await page.evaluate(async () => {
    const response = await fetch('/api/ports');
    if (!response.ok) throw new Error('Serial enumeration failed');
    return (await response.json()).ports;
  });
  assert(Array.isArray(ports));
  report.checks.push('packaged USB bridge enumerates Windows COM ports');
  await page.getByRole('button', { name: 'Demo ausprobieren' }).click();
  await expect(page.getByTestId('lambda-value')).not.toHaveText('—');
  await page.getByRole('button', { name: 'Aufzeichnung starten' }).click();
  for (const [label, mode] of [['Digital', 'digital'], ['Rundinstrument', 'gauge'], ['Diagramm', 'chart'], ['Kompakt', 'compact']]) {
    await page.getByRole('tab', { name: label, exact: true }).click();
    await expect(page.getByRole('tabpanel')).toHaveAttribute('data-display-mode', mode);
    await expect(page.getByText('Aufzeichnung läuft')).toBeVisible();
  }
  await expect.poll(async () => Number((await page.locator('.recorder p').innerText()).match(/^\d+/)?.[0] ?? 0)).toBeGreaterThanOrEqual(3);
  await page.getByRole('button', { name: 'Aufzeichnung stoppen' }).click();
  await expect(page.getByRole('button', { name: /CSV exportieren/ })).toHaveCount(1);
  report.checks.push('all four views retain an active recording');
  const csvPath = path.join(output, packaged ? 'packaged-demo.csv' : 'development-demo.csv');
  await application.evaluate(({ BrowserWindow }, filename) => {
    const window = BrowserWindow.getAllWindows().find(w => w.webContents.getURL().startsWith('http://127.0.0.1:4175'));
    window.__smokeDownload = null;
    window.webContents.session.once('will-download', (_event, item) => {
      item.setSavePath(filename);
      item.once('done', (_doneEvent, state) => { window.__smokeDownload = state; });
    });
  }, csvPath);
  await page.getByRole('button', { name: /CSV exportieren/ }).click();
  await expect.poll(() => application.evaluate(({ BrowserWindow }) =>
    BrowserWindow.getAllWindows().find(w => w.webContents.getURL().startsWith('http://127.0.0.1:4175')).__smokeDownload)).toBe('completed');
  const csv = await readFile(csvPath, 'utf8');
  assert(csv.startsWith('\uFEFF'));
  assert(csv.includes('Demo') && csv.includes(';'));
  assert(csv.trim().split(/\r?\n/).length >= 2);
  report.checks.push('native CSV download with BOM and Demo source');
  await page.screenshot({ path: path.join(output, packaged ? 'packaged-app.png' : 'development-app.png') });
  await page.getByRole('button', { name: 'Verbindung trennen' }).click();

  const chooserCreated = application.waitForEvent('window');
  await application.evaluate(({ BrowserWindow }) => {
    const main = BrowserWindow.getAllWindows().find(w => w.webContents.getURL().startsWith('http://127.0.0.1:4175'));
    main.__smokeSelection = null;
    main.webContents.emit('select-bluetooth-device', { preventDefault() {} }, [
      { deviceId: 'test-shield', deviceName: 'O2_SHIELD' },
      { deviceId: 'test-html', deviceName: '<img src=x onerror=alert(1)>' },
    ], id => { main.__smokeSelection = id; });
  });
  const chooser = await chooserCreated;
  await expect(chooser.getByText('O2_SHIELD', { exact: true })).toBeVisible();
  await expect(chooser.getByRole('listitem').filter({ hasText: 'O2_SHIELD' })).toBeVisible();
  await chooser.getByRole('listitem').filter({ hasText: 'O2_SHIELD' }).getByRole('button', { name: 'O2_SHIELD wählen', exact: true }).click();
  assert.equal(await application.evaluate(({ BrowserWindow }) =>
    BrowserWindow.getAllWindows().find(w => w.webContents.getURL().startsWith('http://127.0.0.1:4175')).__smokeSelection), 'test-shield');
  report.checks.push('Bluetooth selection window and isolated IPC accept the explicitly chosen device');

  if (process.env.LAMBDA_PRO_TEST_USB === '1') {
    const uno = process.env.LAMBDA_PRO_TEST_COM
      ? ports.find(p => p.path === process.env.LAMBDA_PRO_TEST_COM)
      : ports.find(p => /arduino.*uno|uno/i.test(p.name));
    if (uno) {
      await page.getByLabel('USB-Anschluss', { exact: true }).fill(uno.path);
      await page.getByRole('button', { name: 'USB am PC', exact: true }).click();
      await expect(page.getByRole('button', { name: 'Verbindung trennen' })).toBeVisible({ timeout: 20000 });
      await expect(page.getByTestId('lambda-value')).not.toHaveText('—', { timeout: 20000 });
      report.hardware = 'live Arduino UNO USB telemetry received';
      await page.getByRole('button', { name: 'Verbindung trennen' }).click();
    } else report.hardware = 'Arduino UNO not detected; no hardware opened';
  }
  await application.close(); application = undefined;
  application = await launch();
  page = await application.firstWindow();
  page.on('pageerror', error => errors.push(error.message));
  await expect(page.getByRole('button', { name: /CSV exportieren/ })).toHaveCount(1, { timeout: 30000 });
  await expect(page.getByRole('tab', { name: 'Kompakt', exact: true })).toHaveAttribute('aria-selected', 'true');
  report.checks.push('recording archive and selected view survive full application restart');
  await page.getByRole('button', { name: 'Demo ausprobieren' }).click();
  await expect(page.getByTestId('lambda-value')).not.toHaveText('—');
  await page.getByRole('button', { name: 'Aufzeichnung starten' }).click();
  await expect.poll(async () => Number((await page.locator('.recorder p').innerText()).match(/^\d+/)?.[0] ?? 0)).toBeGreaterThanOrEqual(3);
  const closed = application.waitForEvent('close');
  await application.evaluate(({ BrowserWindow }) => {
    const window = BrowserWindow.getAllWindows().find(w => w.webContents.getURL().startsWith('http://127.0.0.1:4175'));
    setTimeout(() => window.close(), 20);
  });
  await closed;
  application = undefined;
  application = await launch();
  page = await application.firstWindow();
  page.on('pageerror', error => errors.push(error.message));
  await expect(page.getByRole('button', { name: /CSV exportieren/ })).toHaveCount(2, { timeout: 30000 });
  await expect(page.getByText('Unvollständig', { exact: false })).toHaveCount(0);
  report.checks.push('closing the window during recording finalizes and saves the session before exit');
  await page.getByRole('button', { name: 'Demo ausprobieren' }).click();
  await expect(page.getByTestId('lambda-value')).not.toHaveText('—');
  await page.getByRole('button', { name: 'Aufzeichnung starten' }).click();
  await expect.poll(async () => Number((await page.locator('.recorder p').innerText()).match(/^\d+/)?.[0] ?? 0)).toBeGreaterThanOrEqual(3);
  const quit = application.waitForEvent('close');
  await application.evaluate(({ app }) => { setTimeout(() => app.quit(), 20); });
  await quit;
  application = undefined;
  application = await launch();
  page = await application.firstWindow();
  page.on('pageerror', error => errors.push(error.message));
  await expect(page.getByRole('button', { name: /CSV exportieren/ })).toHaveCount(3, { timeout: 30000 });
  await expect(page.getByText('Unvollständig', { exact: false })).toHaveCount(0);
  report.checks.push('application quit during recording also finalizes and persists the session');
  assert.deepEqual(errors, []);
  report.rendererErrors = errors;
  report.success = true;
} catch (error) {
  report.success = false; report.error = error.message;
  throw error;
} finally {
  await application?.close();
  await writeFile(path.join(output, packaged ? 'packaged-smoke.json' : 'development-smoke.json'), JSON.stringify(report, null, 2) + '\n');
  console.log(JSON.stringify(report, null, 2));
}
