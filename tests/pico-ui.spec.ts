import { expect, test } from '@playwright/test';
import { mkdir, readFile } from 'node:fs/promises';

test('Pico-Zünddrehzahl und Akku werden live, im Archivcursor und in der CSV erhalten', async ({ page }) => {
  const timers: ReturnType<typeof setInterval>[] = [];
  let state = 'Measuring';
  try {
    await page.routeWebSocket('**/usb', socket => {
      socket.onMessage(message => {
        if (JSON.parse(String(message)).type !== 'open') return;
        socket.send(JSON.stringify({ type: 'connected', port: 'COM8' }));
        timers.push(setInterval(() => socket.send(JSON.stringify({ type: 'data', base64: Buffer.from(
          `VBattery[V]: 12.02 O2: ----- Lambda: 0.980 StateTx: ${state} Diagnosis: No failure, Diagnosis OK RPM: 3200 Pack[V]: 11.50\r\n`,
        ).toString('base64') })), 150));
      });
    });
    await page.setViewportSize({ width: 390, height: 1000 });
    await page.goto('/');
    await page.getByRole('button', { name: 'USB am PC', exact: true }).click();
    await expect(page.getByTestId('lambda-value')).toHaveText('0,980');
    await expect(page.getByTestId('pickup-rpm')).toHaveText('3.200 1/min');
    await expect(page.getByTestId('battery-pack')).toHaveText('11,50 V');
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    await page.getByRole('button', { name: 'Aufzeichnung starten' }).click();
    await expect.poll(async () => Number((await page.locator('.recorder p').innerText()).match(/^\d+/)?.[0] ?? 0)).toBeGreaterThanOrEqual(3);
    state = 'Heating';
    await expect(page.getByTestId('lambda-value')).toHaveText('—');
    await expect(page.getByTestId('pickup-rpm')).toHaveText('3.200 1/min');
    await page.getByRole('button', { name: 'Aufzeichnung stoppen' }).click();
    const downloading = page.waitForEvent('download');
    await page.getByRole('button', { name: /CSV exportieren/ }).click();
    const csv = await readFile((await (await downloading).path())!, 'utf8');
    expect(csv).toContain(';rpm;battery_pack_v\r\n');
    expect(csv).toContain(';3200;11,5\r\n');
    expect(csv).toContain('"Heating"');
    await page.reload();
    await page.getByRole('button', { name: 'Aufnahme prüfen', exact: true }).click();
    const dialog = page.getByRole('dialog', { name: 'Aufnahme prüfen' });
    await expect(dialog.locator('.review-device-values').getByText('3.200 1/min', { exact: true })).toBeVisible();
    await expect(dialog.locator('.review-device-values').getByText('11,50 V', { exact: true })).toBeVisible();
    expect(await dialog.evaluate(element => element.scrollWidth <= element.clientWidth)).toBe(true);
    await mkdir('artifacts/pico', { recursive: true });
    await dialog.locator('.review-device-values').scrollIntoViewIfNeeded();
    await page.screenshot({ path: 'artifacts/pico/rpm-recording-review.png' });
    await dialog.getByRole('button', { name: 'Aufnahmeprüfung schließen' }).click();
  } finally { timers.forEach(clearInterval); }
});
