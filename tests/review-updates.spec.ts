import { test, expect, type Locator, type Page } from '@playwright/test';
import { mkdir } from 'node:fs/promises';
import type { Sample } from '../src/core/telemetry';
import type { Session } from '../src/storage';
import type { VcdsSample } from '../src/core/vcds';

const manifestUrl = 'https://raw.githubusercontent.com/DerSchonWieder303/LambdaTester/main/updates/latest.json';
const sourceUrl = 'https://raw.githubusercontent.com/DerSchonWieder303/LambdaTester/main/altstore/source.json';
const downloadUrl = 'https://github.com/DerSchonWieder303/LambdaTester/releases/download/v1.2.0/LambdaPro-Setup-1.2.0.exe';
const manifest = {
  schemaVersion: 1,
  sourceUrl,
  platforms: {
    windows: {
      version: '1.2.0', build: 3, downloadUrl,
      releaseNotes: 'Timeline und Update-Prüfung für gespeicherte Messungen.',
      publishedAt: '2026-12-05T12:00:00Z', sha256: 'a'.repeat(64), bytes: 42 * 1048576,
    },
  },
};
const startedAt = Date.parse('2026-12-05T12:00:00Z');
const archiveA = 'Prüfstand Archiv A';
const archiveB = 'Prüfstand Archiv B';

test.beforeAll(async () => { await mkdir('artifacts/updates-review', { recursive: true }); });

test.beforeEach(async ({ page }) => {
  // The marker enables Windows updates; omitting chooseVcdsLog keeps the live VCDS panel hidden.
  await page.addInitScript(() => {
    Object.defineProperty(window, 'lambdaDesktop', {
      value: { distribution: 'setup', onBeforeClose: () => () => undefined }, configurable: true,
    });
  });
  await page.route(manifestUrl, route => route.fulfill({ json: manifest }));
});

async function seedArchive(page: Page) {
  const sample = (elapsed: number, lambda: number, valid = true): Sample => ({
    timestamp: startedAt + elapsed, lambda, valid, battery: 12.34, oxygen: 2.5,
    state: valid ? 'Measuring' : 'Heating', diagnosis: valid ? 'No failure, Diagnosis OK' : 'Sensor heizt',
    raw: `archive:${elapsed}`,
  });
  const samplesA = [sample(0, 0.9), sample(500, 1), sample(1000, 1.1, false),
    sample(1500, 1.2), sample(6500, 0.8), sample(7000, 1.1),
    { ...sample(7500, 1.3), timestamp: Number.NaN }];
  const samplesB = [sample(60000, 1.05), sample(60500, 1.1)];
  const vcds: VcdsSample[] = [
    { timestamp: startedAt + 250, elapsedMs: 250, values: { rpm: 1800 } },
    { timestamp: startedAt + 1250, elapsedMs: 1250, values: { load: 42 } },
    { timestamp: startedAt + 6750, elapsedMs: 6750, values: { rpm: 9000 } },
  ];
  const sessions: Session[] = [
    {
      id: 'review-a', startedAt, endedAt: startedAt + 7000, source: archiveA, stoich: 9.8,
      count: samplesA.length, validCount: 6, min: 0.8, max: 1.3, average: 1.05, reason: 'Beendet',
      vcdsCount: vcds.length,
      vcdsChannels: [
        { id: 'rpm', label: 'Engine speed', unit: '1/min', timeColumn: 0 },
        { id: 'load', label: 'Motorlast', unit: '%', timeColumn: 2 },
      ],
    },
    {
      id: 'review-b', startedAt: startedAt + 60000, endedAt: startedAt + 60500,
      source: archiveB, stoich: 14.7, count: samplesB.length, validCount: 2,
      min: 1.05, max: 1.1, average: 1.075, reason: 'Beendet',
    },
  ];
  await page.goto('/');
  await page.evaluate(async ({ sessions, samplesA, samplesB, vcds }) => {
    await new Promise<void>((resolve, reject) => {
      const request = indexedDB.open('lambda-pro', 1);
      request.onupgradeneeded = () => {
        request.result.createObjectStore('sessions', { keyPath: 'id' });
        request.result.createObjectStore('samples', { autoIncrement: true }).createIndex('session', 'session');
      };
      request.onerror = () => reject(request.error);
      request.onsuccess = () => {
        const connection = request.result;
        const tx = connection.transaction(['sessions', 'samples'], 'readwrite');
        const sessionStore = tx.objectStore('sessions');
        const sampleStore = tx.objectStore('samples');
        sessionStore.clear(); sampleStore.clear();
        for (const session of sessions) sessionStore.put(session);
        for (const sample of samplesA) sampleStore.add({ session: 'review-a', sample });
        for (const sample of samplesB) sampleStore.add({ session: 'review-b', sample });
        for (const row of vcds) sampleStore.add({ session: 'review-a', vcds: row });
        tx.oncomplete = () => { connection.close(); resolve(); };
        tx.onerror = () => { connection.close(); reject(tx.error); };
        tx.onabort = () => { connection.close(); reject(tx.error); };
      };
    });
  }, { sessions, samplesA, samplesB, vcds });
  await page.reload();
  await expect(page.locator('.session')).toHaveCount(2);
}

function reviewButton(page: Page, source: string) {
  return page.locator('.session').filter({ hasText: source }).getByRole('button', { name: 'Aufnahme prüfen', exact: true });
}

async function openReview(page: Page, source = archiveA) {
  await reviewButton(page, source).click();
  const dialog = page.getByRole('dialog', { name: 'Aufnahme prüfen', exact: true });
  await expect(dialog.getByRole('slider', { name: 'Cursor in der Aufnahme' })).toBeVisible();
  return dialog;
}

function channel(dialog: Locator, label: string) {
  return dialog.locator('.review-vcds-grid > div').filter({ has: dialog.page().getByText(label, { exact: true }) });
}

test('Archivcursor zeigt Originalpunkte, Aufnahme-AFR, ungültige Bereiche und nur vergangene aktuelle VCDS-Werte', async ({ page }) => {
  const errors: string[] = []; page.on('pageerror', error => errors.push(error.message));
  await seedArchive(page);
  await expect(page.locator('#stoich')).toHaveValue('14.7');
  const dialog = await openReview(page);
  const slider = dialog.getByRole('slider', { name: 'Cursor in der Aufnahme' });
  const chart = dialog.getByTestId('recording-review-chart');
  const lambda = dialog.getByTestId('recording-review-lambda');
  const afr = dialog.getByTestId('recording-review-values').locator('> div').nth(1);
  const rpm = channel(dialog, 'Drehzahl'); const load = channel(dialog, 'Motorlast');
  await expect(dialog.getByText(`${archiveA} · AFR-Faktor 9,80`, { exact: true })).toBeVisible();
  await expect(dialog.getByText('7 Messpunkte', { exact: true })).toBeVisible();
  await expect(dialog.getByText('00:07,000 Gesamtdauer', { exact: true })).toBeVisible();
  await expect(slider).toHaveValue('0');
  await expect(lambda).toHaveText('0,900');
  await expect(afr.locator('strong')).toHaveText('8,82');
  await expect(rpm.locator('strong')).toHaveText('— 1/min');
  await expect(load.locator('strong')).toHaveText('— %');
  await expect(chart.locator('.review-gap')).toHaveCount(2);
  await expect(chart.locator('.review-line')).toHaveCount(2);

  await chart.focus();
  await chart.press('ArrowRight');
  await expect(slider).toHaveValue('1');
  await expect(slider).toHaveAttribute('aria-valuetext', 'Messpunkt 2 von 7, 00:00,500');
  await expect(lambda).toHaveText('1,000');
  await expect(rpm.locator('strong')).toHaveText('1.800 1/min');
  await expect(rpm.getByText('Messpunkt 250 ms vor dem Cursor', { exact: true })).toBeVisible();
  await expect(load.locator('strong')).toHaveText('— %');

  await chart.press('ArrowUp');
  await expect(slider).toHaveValue('2');
  await expect(lambda).toHaveText('—');
  await expect(afr.locator('strong')).toHaveText('—');
  await expect(dialog.getByText('Keine Messfreigabe', { exact: true })).toBeVisible();
  await expect(dialog.getByText('Heating', { exact: true })).toBeVisible();
  await expect(dialog.getByText('Sensor heizt', { exact: true })).toBeVisible();
  await expect(chart.locator('.review-cursor-dot')).toHaveCount(0);

  // A real pointer gesture selects the original point at 1.5 s, across the invalid region.
  const bounds = await chart.boundingBox();
  const viewWidth = Number((await chart.getAttribute('viewBox'))!.split(' ')[2]);
  const pointerX = (50 + 1500 / 7000 * (viewWidth - 68)) / viewWidth * bounds!.width;
  await chart.click({ position: { x: pointerX, y: bounds!.height / 2 } });
  await expect(slider).toHaveValue('3');
  await expect(lambda).toHaveText('1,200');
  await expect(afr.locator('strong')).toHaveText('11,76');
  await expect(rpm.locator('strong')).toHaveText('1.800 1/min');
  await expect(load.locator('strong')).toHaveText('42,00 %');
  await page.screenshot({ path: 'artifacts/updates-review/desktop-review.png' });

  // The range control reaches untimed data too; no curve cursor or VCDS value is invented.
  await slider.press('End');
  await expect(slider).toHaveValue('6');
  await expect(lambda).toHaveText('1,300');
  await expect(dialog.locator('.review-navigation')).toContainText('Zeitstempel unbekannt');
  await expect(chart.getByTestId('recording-review-cursor')).toHaveCount(0);
  await expect(rpm.locator('strong')).toHaveText('— 1/min');
  await expect(load.locator('strong')).toHaveText('— %');
  await expect(dialog.getByRole('button', { name: 'Nächster Messpunkt' })).toBeDisabled();
  await slider.press('ArrowLeft');
  await expect(slider).toHaveValue('5');
  await expect(rpm.locator('strong')).toHaveText('9.000 1/min');
  await expect(load.locator('strong')).toHaveText('— %');
  await slider.press('ArrowLeft');
  await expect(slider).toHaveValue('4');
  await expect(lambda).toHaveText('0,800');
  // 1800 rpm / 42% are stale here, and the 9000 rpm row lies 250 ms in the future.
  await expect(rpm.locator('strong')).toHaveText('— 1/min');
  await expect(load.locator('strong')).toHaveText('— %');
  await chart.focus(); await chart.press('Home'); await chart.press('ArrowLeft');
  await expect(slider).toHaveValue('0');
  await expect(dialog.getByRole('button', { name: 'Vorheriger Messpunkt' })).toBeDisabled();
  expect(errors).toEqual([]);
});

test('Dialog hält den Fokus, Escape stellt ihn wieder her und Sessionwechsel setzt den Cursor zurück', async ({ page }) => {
  await seedArchive(page);
  const opener = reviewButton(page, archiveA);
  const dialog = await openReview(page);
  const close = dialog.getByRole('button', { name: 'Aufnahmeprüfung schließen' });
  await expect(close).toBeFocused();
  await page.keyboard.press('Shift+Tab');
  await expect(dialog.getByRole('button', { name: 'Nächster Messpunkt' })).toBeFocused();
  await page.keyboard.press('Tab');
  await expect(close).toBeFocused();
  await dialog.getByTestId('recording-review-chart').focus();
  await page.keyboard.press('End');
  await expect(dialog.getByRole('slider')).toHaveValue('6');
  await page.keyboard.press('Escape');
  await expect(dialog).toHaveCount(0);
  await expect(opener).toBeFocused();
  expect(await page.evaluate(() => document.body.style.overflow)).not.toBe('hidden');

  const second = await openReview(page, archiveB);
  await expect(second.getByText(`${archiveB} · AFR-Faktor 14,70`, { exact: true })).toBeVisible();
  await expect(second.getByRole('slider')).toHaveValue('0');
  await expect(second.getByText('2 Messpunkte', { exact: true })).toBeVisible();
  await expect(second.getByTestId('recording-review-lambda')).toHaveText('1,050');
  await expect(second.getByTestId('recording-review-values').locator('> div').nth(1).locator('strong')).toHaveText('15,44');
  await expect(second.getByRole('heading', { name: 'VCDS am Cursor' })).toHaveCount(0);
  await expect(second.getByText('Sensor heizt', { exact: true })).toHaveCount(0);
  await second.getByRole('button', { name: 'Aufnahmeprüfung schließen' }).click();
  await expect(reviewButton(page, archiveB)).toBeFocused();
  const reopened = await openReview(page);
  await expect(reopened.getByRole('slider')).toHaveValue('0');
  await expect(reopened.getByTestId('recording-review-lambda')).toHaveText('0,900');
});

test('Archivprüfung und Windows-Updates passen bei 390 Pixeln ohne horizontalen Überlauf', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await seedArchive(page);
  await expect(page.getByRole('link', { name: 'Update herunterladen' })).toHaveAttribute('href', downloadUrl);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await page.locator('.updates-panel').scrollIntoViewIfNeeded();
  await page.screenshot({ path: 'artifacts/updates-review/mobile-updates.png' });
  const dialog = await openReview(page);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  expect(await dialog.evaluate(element => element.scrollWidth <= element.clientWidth)).toBe(true);
  const chartBounds = await dialog.getByTestId('recording-review-chart').boundingBox();
  expect(chartBounds!.x).toBeGreaterThanOrEqual(0);
  expect(chartBounds!.x + chartBounds!.width).toBeLessThanOrEqual(390);
  await page.screenshot({ path: 'artifacts/updates-review/mobile-review.png' });
  await dialog.getByRole('slider').press('End');
  await expect(dialog.getByTestId('recording-review-lambda')).toHaveText('1,300');
  await dialog.locator('.review-vcds').scrollIntoViewIfNeeded();
  await expect(channel(dialog, 'Drehzahl').locator('strong')).toHaveText('— 1/min');
  expect(await dialog.evaluate(element => element.scrollWidth <= element.clientWidth)).toBe(true);
  await page.screenshot({ path: 'artifacts/updates-review/mobile-review-values.png' });
  await page.keyboard.press('Escape');
  await expect(reviewButton(page, archiveA)).toBeFocused();
});

test('Windows-Update hat einen sichtbaren Link, sperrt ihn während der Aufnahme und gibt ihn nach Stop wieder frei', async ({ page }) => {
  const downloads: string[] = []; const popups: Page[] = []; const externalRequests: string[] = [];
  page.on('download', download => downloads.push(download.suggestedFilename()));
  page.on('popup', popup => { popups.push(popup); void popup.close(); });
  await page.route('https://github.com/DerSchonWieder303/LambdaTester/releases/download/**', route => {
    externalRequests.push(route.request().url()); return route.abort();
  });
  await page.goto('/');
  const panel = page.locator('.updates-panel');
  const link = panel.getByRole('link', { name: 'Update herunterladen' });
  await expect(panel.getByText('Eine neue Version ist verfügbar.', { exact: true })).toBeVisible();
  await expect(panel.getByText('Version 1.2.0', { exact: false })).toBeVisible();
  await expect(link).toBeVisible();
  await expect(link).toHaveAttribute('href', downloadUrl);
  await expect(link).toHaveAttribute('target', '_blank');
  await expect(link).toHaveAttribute('rel', 'noopener noreferrer');
  await expect(page.getByRole('heading', { name: /VCDS/ })).toHaveCount(0);
  await page.getByRole('button', { name: 'Demo ausprobieren' }).click();
  await expect(page.getByTestId('lambda-value')).not.toHaveText('—');
  await page.getByRole('button', { name: 'Aufzeichnung starten' }).click();
  await expect(page.getByText('Aufzeichnung läuft', { exact: true })).toBeVisible();
  await expect(link).toHaveCount(0);
  const blockedDownload = panel.getByRole('button', { name: 'Update herunterladen' });
  await expect(blockedDownload).toHaveAttribute('aria-disabled', 'true');
  // aria-disabled intentionally retains a click handler that explains the recording guard.
  await blockedDownload.click({ force: true });
  await expect(panel.getByText('Stoppe zuerst die Aufzeichnung, bevor du das Update öffnest.', { exact: true })).toBeVisible();
  await page.screenshot({ path: 'artifacts/updates-review/desktop-updates-recording.png' });
  await page.getByRole('button', { name: 'Aufzeichnung stoppen' }).click();
  await expect(link).toBeVisible();
  await expect(link).toHaveAttribute('href', downloadUrl);
  await expect(blockedDownload).toHaveCount(0);
  expect(downloads).toEqual([]); expect(popups).toEqual([]); expect(externalRequests).toEqual([]);
});

test('Offline bleibt die automatische Prüfung still und eine manuelle Prüfung erklärt den Fehler', async ({ page }) => {
  let checks = 0;
  await page.route(manifestUrl, route => { checks++; return route.abort('internetdisconnected'); });
  await page.goto('/');
  const panel = page.locator('.updates-panel');
  const check = panel.getByRole('button', { name: 'Nach Updates suchen' });
  await expect.poll(() => checks).toBeGreaterThanOrEqual(1);
  await expect(check).toBeEnabled();
  await expect(panel.getByRole('status')).toHaveText('Du kannst jederzeit nach einer neuen Version suchen.');
  await expect(panel.getByText('Die Update-Prüfung ist momentan nicht erreichbar.', { exact: true })).toHaveCount(0);
  await expect(panel.getByRole('link', { name: 'Update herunterladen' })).toHaveCount(0);
  const automaticChecks = checks;
  await check.click();
  await expect.poll(() => checks).toBeGreaterThan(automaticChecks);
  await expect(panel.getByRole('status')).toHaveText('Die Update-Prüfung ist momentan nicht erreichbar.');
  await expect(check).toBeEnabled();
  await expect(panel.getByRole('link', { name: 'Update herunterladen' })).toHaveCount(0);
});
