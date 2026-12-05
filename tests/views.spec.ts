import { test, expect } from '@playwright/test';
import { mkdir } from 'node:fs/promises';

const modes = [
  ['Digital', 'digital'], ['Rundinstrument', 'gauge'], ['Diagramm', 'chart'], ['Kompakt', 'compact'],
] as const;

test('Ansicht wechseln erhält die laufende Aufnahme und speichert die Auswahl', async ({ page }) => {
  const errors: string[] = []; page.on('pageerror', error => errors.push(error.message));
  await page.goto('/');
  await page.getByRole('button', { name: 'Demo ausprobieren' }).click();
  await expect(page.getByTestId('lambda-value')).not.toHaveText('—');
  await page.getByRole('button', { name: 'Aufzeichnung starten' }).click();
  for (const [label, mode] of modes) {
    await page.getByRole('tab', { name: label, exact: true }).click();
    await expect(page.getByRole('tab', { name: label, exact: true })).toHaveAttribute('aria-selected', 'true');
    await expect(page.getByRole('tabpanel')).toHaveAttribute('data-display-mode', mode);
    await expect(page.getByTestId('lambda-value')).not.toHaveText('—');
    await expect(page.getByText('Aufzeichnung läuft')).toBeVisible();
  }
  await page.waitForTimeout(700);
  await page.getByRole('button', { name: 'Aufzeichnung stoppen' }).click();
  await expect(page.getByRole('button', { name: /CSV exportieren/ })).toHaveCount(1);
  await expect(page.locator('.session-count')).not.toHaveText('0 Werte');
  await page.reload();
  await expect(page.getByRole('tab', { name: 'Kompakt', exact: true })).toHaveAttribute('aria-selected', 'true');
  await expect(page.getByTestId('lambda-value')).toHaveText('—');
  expect(errors).toEqual([]);
});

test('Rundinstrument passt die beschriftete Skala an; veraltete Werte verschwinden in jeder Ansicht', async ({ page }) => {
  await page.routeWebSocket('**/usb', socket => {
    socket.onMessage(message => {
      if (JSON.parse(String(message)).type !== 'open') return;
      socket.send(JSON.stringify({ type: 'connected', port: 'COM8' }));
      socket.send(JSON.stringify({ type: 'data', base64: Buffer.from('VBattery[V]: 12.12\tO2: 12.20\tLambda: 2.500\tStateTx: Measuring\tDiagnosis: No failure, Diagnosis OK\n').toString('base64') }));
    });
  });
  await page.goto('/');
  await page.getByRole('tab', { name: 'Rundinstrument', exact: true }).click();
  await page.getByRole('button', { name: 'USB am PC' }).click();
  await expect(page.getByTestId('lambda-value')).toHaveText('2,500');
  await expect(page.getByRole('img', { name: /Lambda-Rundinstrument, Skala 0,6 bis 3,0/ })).toBeVisible();
  await expect(page.getByTestId('gauge-needle')).toBeVisible();
  await expect(page.getByTestId('lambda-value')).toHaveText('—', { timeout: 6000 });
  await expect(page.getByTestId('gauge-needle')).toHaveCount(0);
  for (const [label] of modes) {
    await page.getByRole('tab', { name: label, exact: true }).click();
    await expect(page.getByTestId('lambda-value')).toHaveText('—');
    await expect(page.getByRole('button', { name: 'Aufzeichnung starten' })).toBeDisabled();
  }
});

test('Vier mobile Darstellungen ohne Überlauf und mit eindeutiger Demokennzeichnung', async ({ page }) => {
  await mkdir('artifacts/views', { recursive: true });
  await page.setViewportSize({ width: 390, height: 1100 });
  await page.goto('/');
  await page.getByRole('button', { name: 'Demo ausprobieren' }).click();
  await expect(page.getByTestId('lambda-value')).not.toHaveText('—');
  const filenames = ['digital', 'rundinstrument', 'diagramm', 'kompakt'];
  for (const [index, [label, mode]] of modes.entries()) {
    await page.getByRole('tab', { name: label, exact: true }).click();
    await expect(page.getByRole('tabpanel')).toHaveAttribute('data-display-mode', mode);
    await expect(page.getByRole('tabpanel').getByText('DEMO', { exact: true })).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
    await page.screenshot({ path: `artifacts/views/${filenames[index]}.png` });
  }
});

test('Ansichtstabs lassen sich per Tastatur wechseln', async ({ page }) => {
  await page.goto('/');
  await page.getByRole('tab', { name: 'Digital', exact: true }).focus();
  await page.keyboard.press('ArrowRight');
  await expect(page.getByRole('tab', { name: 'Rundinstrument', exact: true })).toBeFocused();
  await expect(page.getByRole('tabpanel')).toHaveAttribute('data-display-mode', 'gauge');
  await page.keyboard.press('End');
  await expect(page.getByRole('tab', { name: 'Kompakt', exact: true })).toBeFocused();
  await expect(page.getByRole('tabpanel')).toHaveAttribute('data-display-mode', 'compact');
});
