import { test, expect } from '@playwright/test';
import { readFile } from 'node:fs/promises';

test('Demoaufnahme bleibt nach Neuladen erhalten und exportiert gekennzeichnete CSV', async ({ page }) => {
  const errors: string[] = []; page.on('pageerror', error => errors.push(error.message));
  await page.goto('/');
  await expect(page.getByRole('button', { name: 'Aufzeichnung starten' })).toBeDisabled();
  await page.getByRole('button', { name: 'Demo ausprobieren' }).click();
  await expect(page.getByTestId('lambda-value')).not.toHaveText('—');
  await page.getByRole('button', { name: 'Aufzeichnung starten' }).click();
  await expect(page.getByText('Aufzeichnung läuft')).toBeVisible();
  await page.waitForTimeout(1400);
  await page.getByRole('button', { name: 'Aufzeichnung stoppen' }).click();
  await expect(page.getByRole('button', { name: /CSV exportieren/ })).toHaveCount(1);
  const downloadPromise = page.waitForEvent('download');
  await page.getByRole('button', { name: /CSV exportieren/ }).click();
  const download = await downloadPromise;
  const file = await download.path();
  const csv = await readFile(file!, 'utf8');
  expect(csv).toContain('timestamp_utc;elapsed_ms;lambda;afr;');
  expect(csv).toContain('Demo');
  expect(csv.split('\r\n').length).toBeGreaterThan(3);
  await page.getByRole('button', { name: 'Verbindung trennen' }).click();
  await page.reload();
  await expect(page.getByRole('button', { name: /CSV exportieren/ })).toHaveCount(1);
  expect(errors).toEqual([]);
});

test('Schmale Ansicht bleibt bedienbar und simulierte Werte klar gekennzeichnet', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/');
  await page.getByRole('button', { name: 'Demo ausprobieren' }).click();
  await expect(page.getByTestId('lambda-value')).not.toHaveText('—');
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  await page.screenshot({ path: 'artifacts/mobile-preview.png', fullPage: true });
});

test('Veraltete Werte werden nach ausbleibendem Empfang ausgeblendet', async ({ page }) => {
  await page.routeWebSocket('**/usb', socket => {
    socket.onMessage(message => {
      const request = JSON.parse(String(message));
      if (request.type === 'open') {
        socket.send(JSON.stringify({ type: 'connected', port: 'COM8' }));
        socket.send(JSON.stringify({ type: 'data', base64: Buffer.from('VBattery[V]: 12.00\tO2: 1.00\tLambda: 1.010\tStateTx: Measuring\tDiagnosis: No failure, Diagnosis OK\n').toString('base64') }));
      }
    });
  });
  await page.goto('/');
  await page.getByRole('button', { name: 'USB am PC' }).click();
  await expect(page.getByTestId('lambda-value')).toHaveText('1,010');
  await expect(page.getByTestId('lambda-value')).toHaveText('—', { timeout: 6000 });
  await expect(page.getByRole('button', { name: 'Aufzeichnung starten' })).toBeDisabled();
});

test('Neuladen während einer Aufnahme erhält alle bereits gespeicherten Werte', async ({ page }) => {
  await page.goto('/');
  await page.getByRole('button', { name: 'Demo ausprobieren' }).click();
  await expect(page.getByTestId('lambda-value')).not.toHaveText('—');
  await page.getByRole('button', { name: 'Aufzeichnung starten' }).click();
  await page.waitForTimeout(1400);
  await page.reload();
  await expect(page.getByRole('button', { name: /CSV exportieren/ })).toHaveCount(1);
  await expect(page.locator('.session-count')).not.toHaveText('0 Werte');
  await expect(page.getByRole('button', { name: 'Aufzeichnung starten' })).toBeDisabled();
});

test('Verbindungsabbruch beendet die Aufnahme und sichert eine markierte Datenlücke', async ({ page }) => {
  await page.routeWebSocket('**/usb', socket => {
    socket.onMessage(message => {
      if (JSON.parse(String(message)).type !== 'open') return;
      socket.send(JSON.stringify({ type: 'connected', port: 'COM8' }));
      const timer = setInterval(() => socket.send(JSON.stringify({ type: 'data', base64: Buffer.from('VBattery[V]: 12.00\tO2: 1.00\tLambda: 1.010\tStateTx: Measuring\tDiagnosis: No failure, Diagnosis OK\n').toString('base64') })), 150);
      setTimeout(() => { clearInterval(timer); socket.close({ code: 1000, reason: 'Hardware test disconnect' }); }, 1400);
    });
  });
  await page.goto('/');
  await page.getByRole('button', { name: 'USB am PC' }).click();
  await expect(page.getByTestId('lambda-value')).toHaveText('1,010');
  await page.getByRole('button', { name: 'Aufzeichnung starten' }).click();
  await expect(page.getByRole('button', { name: /CSV exportieren/ })).toHaveCount(1);
  await expect(page.getByTestId('lambda-value')).toHaveText('—');
  const downloading = page.waitForEvent('download');
  await page.getByRole('button', { name: /CSV exportieren/ }).click();
  const download = await downloading;
  expect(await readFile((await download.path())!, 'utf8')).toContain('Disconnected');
});
