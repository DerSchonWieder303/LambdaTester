/** Actual Electron integration: an owned CSV tail, recording, native export and timeline. */
import { _electron as electron, expect } from '@playwright/test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { appendFile, mkdir, mkdtemp, readFile, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

const root = process.cwd();
const require = createRequire(import.meta.url);
const output = path.join(root, 'artifacts/windows/validation');
await mkdir(output, { recursive: true });
const temporary = await mkdtemp(path.join(os.tmpdir(), 'lambda-pro-features-'));
const profile = path.join(temporary, 'isolated-profile');
const sourcePath = path.join(temporary, 'owned-vcds-test.csv');
const executablePath = process.argv[2] ? path.resolve(process.argv[2]) : require('electron');
const packaged = Boolean(process.argv[2]);
const env = { ...process.env, LAMBDA_PRO_TEST_USER_DATA: profile };
delete env.ELECTRON_RUN_AS_NODE;
const errors = [];
const report = { packaged, executablePath, checks: [], hardware: 'not requested', sourcePath, profile };
const header = [
  'VCDS CSV Integrationstest',
  "Marker,Group A:,'003',,,,Group B:,'031',",
  ',,Drehzahl,Luftmasse,Drossel,Zündwinkel,,Lambda Soll,Lambda Ist',
  ',TIME,,,,,TIME,,',
  ',STAMP,/min,g/s,%,°BTDC,STAMP,,',
].join('\r\n') + '\r\n';
const row = (seconds, rpm, air, lambda) =>
  ['', seconds.toFixed(2), rpm, air, 20, 4, (seconds + 0.05).toFixed(2), '1.00', lambda].join(',') + '\r\n';
let expectedSource = Buffer.from('\uFEFF' + header + row(0, 800, '3.2', '1.01'), 'utf8');
await writeFile(sourcePath, expectedSource);
async function appendOwnedRow(text) {
  const bytes = Buffer.from(text, 'utf8');
  await appendFile(sourcePath, bytes);
  expectedSource = Buffer.concat([expectedSource, bytes]);
}

// Read the actual browser database without importing or replacing production storage code.
async function snapshot(page) {
  return page.evaluate(() => new Promise((resolve, reject) => {
    const request = indexedDB.open('lambda-pro', 1);
    request.onerror = () => reject(new Error('Cannot open recording database'));
    request.onsuccess = () => {
      const database = request.result;
      const transaction = database.transaction(['sessions', 'samples'], 'readonly');
      let sessions = []; let rows = [];
      const sessionRequest = transaction.objectStore('sessions').getAll();
      const rowRequest = transaction.objectStore('samples').getAll();
      sessionRequest.onsuccess = () => { sessions = sessionRequest.result; };
      rowRequest.onsuccess = () => { rows = rowRequest.result; };
      transaction.onerror = () => { database.close(); reject(transaction.error); };
      transaction.onabort = () => { database.close(); reject(transaction.error); };
      transaction.oncomplete = () => { database.close(); resolve({ sessions, rows }); };
    };
  }));
}

// The exporter quotes text and uses semicolons; parse that format rather than splitting quoted fields.
function parseCsv(text) {
  const records = []; let record = []; let field = ''; let quoted = false;
  for (let index = text.charCodeAt(0) === 0xfeff ? 1 : 0; index < text.length; index++) {
    const char = text[index];
    if (char === '"') {
      if (quoted && text[index + 1] === '"') { field += '"'; index++; }
      else quoted = !quoted;
    } else if (char === ';' && !quoted) { record.push(field); field = ''; }
    else if ((char === '\r' || char === '\n') && !quoted) {
      if (char === '\r' && text[index + 1] === '\n') index++;
      record.push(field); if (record.some(value => value.length)) records.push(record);
      record = []; field = '';
    } else field += char;
  }
  assert.equal(quoted, false, 'export has balanced CSV quoting');
  if (field || record.length) { record.push(field); records.push(record); }
  return records;
}

let application;
let applicationProcess;
let page;
try {
  application = await electron.launch({
    executablePath, args: [...(packaged ? [] : [root]), '--lambda-pro-test'], env, timeout: 45000,
  });
  applicationProcess = application.process();
  page = await application.firstWindow();
  page.on('pageerror', error => errors.push(error.message));
  await expect(page.getByRole('heading', { name: 'Jeder Messwert zählt.' })).toBeVisible({ timeout: 30000 });
  await application.evaluate(({ dialog }, filename) => {
    // The test authorizes only this generated fixture, never a user's log or a real file chooser.
    globalThis.__featureDialogCalls = [];
    dialog.showOpenDialog = async (_window, options) => {
      globalThis.__featureDialogCalls.push(options);
      return { canceled: false, filePaths: [filename] };
    };
  }, sourcePath);
  await page.evaluate(() => {
    window.__featureVcdsChunks = [];
    window.__featureStopClickedAt = null;
    window.lambdaDesktop.onVcdsData(event => {
      if (event.type === 'chunk') window.__featureVcdsChunks.push({ at: Date.now(), text: event.text });
    });
    document.addEventListener('click', event => {
      if (event.target instanceof Element && event.target.closest('button')?.textContent?.trim() === 'Aufzeichnung stoppen') {
        window.__featureStopClickedAt = Date.now();
      }
    }, true);
  });
  // Keep the generated fixture current even if desktop startup takes several seconds.
  await writeFile(sourcePath, expectedSource);
  await page.getByRole('button', { name: 'Datei auswählen', exact: true }).click();
  await expect(page.getByText('owned-vcds-test.csv', { exact: true })).toBeVisible();
  await expect.poll(() => page.evaluate(() => window.__featureVcdsChunks.length), { intervals: [20, 50, 100] }).toBeGreaterThan(0);
  assert.equal(await application.evaluate(() => globalThis.__featureDialogCalls.length), 1);
  report.checks.push('native CSV selection reads only the generated temporary file');

  const syncBefore = await page.evaluate(() => Date.now());
  await page.getByRole('button', { name: 'Zeit synchronisieren', exact: true }).click();
  const syncAfter = await page.evaluate(() => Date.now());
  await expect(page.getByText('Zeit abgeglichen', { exact: true })).toBeVisible();
  report.synchronization = { before: syncBefore, after: syncAfter, initialLastElapsedMs: 50 };
  await page.getByRole('button', { name: 'Demo ausprobieren' }).click();
  await expect(page.getByTestId('lambda-value')).not.toHaveText('—');
  await page.getByRole('button', { name: 'Aufzeichnung starten' }).click();
  await expect(page.getByRole('heading', { name: 'Aufzeichnung läuft' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Zeit synchronisieren', exact: true })).toBeDisabled();
  await expect(page.getByRole('button', { name: 'Datei auswählen', exact: true })).toBeDisabled();
  await expect.poll(async () => (await snapshot(page)).sessions.length).toBe(1);
  const sessionId = (await snapshot(page)).sessions[0].id;

  // Use real elapsed seconds. All new VCDS times lie after the recording start.
  await expect.poll(() => page.evaluate(() => Date.now()), { intervals: [50, 100] }).toBeGreaterThanOrEqual(syncAfter + 1100);
  await appendOwnedRow(row(1, 1200, '5.1', '0.99'));
  await expect.poll(async () => (await snapshot(page)).rows.filter(record => record.vcds).length,
    { timeout: 10000, intervals: [20, 30, 50] }).toBe(2);
  await expect.poll(() => page.evaluate(() => Date.now()), { intervals: [50, 100] }).toBeGreaterThanOrEqual(syncAfter + 3200);
  await appendOwnedRow(row(2, 1800, '7.4', '0.98'));
  await expect.poll(async () => (await snapshot(page)).rows.filter(record => record.vcds).length,
    { timeout: 10000, intervals: [20, 30, 50] }).toBe(4);
  report.checks.push('the running CSV tail persists appended RPM and MWB events alongside live Demo lambda');

  // The preceding append has just been polled. Stop immediately after this append,
  // before the next 500 ms poll, and observe that the final chunk arrives after the click.
  await appendOwnedRow(row(3, 2300, '9.7', '0.97'));
  await page.getByRole('button', { name: 'Aufzeichnung stoppen', exact: true }).click();
  await expect(page.getByRole('button', { name: /CSV exportieren/ })).toHaveCount(1);
  const stored = await snapshot(page);
  const session = stored.sessions.find(value => value.id === sessionId);
  const lambda = stored.rows.filter(record => record.session === sessionId && record.sample).map(record => record.sample);
  const vcds = stored.rows.filter(record => record.session === sessionId && record.vcds).map(record => record.vcds);
  assert(session.endedAt !== null, 'stop finalizes the real session');
  assert.equal(session.reason, 'Beendet');
  assert(lambda.length >= 8, 'real Demo transport recorded several lambda samples');
  assert.equal(session.count, lambda.length);
  assert.equal(session.vcdsCount, 6, 'all three appended rows retain both independent TIME groups');
  assert.equal(vcds.length, 6);
  assert.equal(session.vcdsChannels.length, 6);
  assert(vcds.every(sample => sample.timestamp >= session.startedAt), 'pre-recording VCDS data is excluded');
  assert(vcds.every(sample => sample.timestamp <= session.endedAt), 'appended VCDS timestamps are not in the future');
  assert.deepEqual(vcds.map(sample => sample.elapsedMs).sort((a, b) => a - b), [1000, 1050, 2000, 2050, 3000, 3050]);
  const anchors = [...new Set(vcds.map(sample => sample.timestamp - sample.elapsedMs))];
  assert.equal(anchors.length, 1, 'every tail row uses the same explicit synchronization anchor');
  assert(anchors[0] >= syncBefore - 100 && anchors[0] <= syncAfter + 100,
    'synchronization anchors the selected log clock to the actual synchronization time');
  assert.equal(vcds.find(sample => sample.elapsedMs === 3000).values['mwb-003-f1'], 2300);
  assert.equal(vcds.find(sample => sample.elapsedMs === 3050).values['mwb-031-f2'], 0.97);
  const finalDelivery = await page.evaluate(() => ({
    stopClickedAt: window.__featureStopClickedAt,
    finalChunk: window.__featureVcdsChunks.find(chunk => chunk.text.includes(',2300,')),
  }));
  assert(finalDelivery.stopClickedAt !== null && finalDelivery.finalChunk, 'observed the stop click and final native chunk');
  assert(finalDelivery.finalChunk.at >= finalDelivery.stopClickedAt, 'final unread CSV append is drained by stop, after the stop click');
  report.finalFlush = { stopClickedAt: finalDelivery.stopClickedAt, finalChunkAt: finalDelivery.finalChunk.at };
  report.session = { ...session, lambdaRows: lambda.length, vcdsRows: vcds.length, synchronizationAnchor: anchors[0] };
  report.checks.push('immediate stop drains the last unread CSV append before finishing the IndexedDB session');

  const csvPath = path.join(output, 'features-combined.csv');
  await application.evaluate(({ BrowserWindow }, filename) => {
    const window = BrowserWindow.getAllWindows().find(value => value.webContents.getURL().startsWith('http://127.0.0.1:4175'));
    window.__featureDownload = null;
    window.webContents.session.once('will-download', (_event, item) => {
      item.setSavePath(filename);
      item.once('done', (_doneEvent, state) => { window.__featureDownload = state; });
    });
  }, csvPath);
  await page.getByRole('button', { name: /CSV exportieren/ }).click();
  await expect.poll(() => application.evaluate(({ BrowserWindow }) =>
    BrowserWindow.getAllWindows().find(value => value.webContents.getURL().startsWith('http://127.0.0.1:4175')).__featureDownload)).toBe('completed');
  const exported = await readFile(csvPath, 'utf8');
  assert(exported.startsWith('\uFEFF'), 'native export retains its UTF-8 BOM');
  const [columns, ...records] = parseCsv(exported);
  const eventColumn = columns.indexOf('event_source');
  const timeColumn = columns.indexOf('timestamp_utc');
  const rpmColumn = columns.findIndex(value => value.startsWith('mwb-003-f1:'));
  const mwbColumn = columns.findIndex(value => value.startsWith('mwb-031-f2:'));
  assert(eventColumn >= 0 && rpmColumn >= 0 && mwbColumn >= 0, 'mixed export includes source, RPM and MWB columns');
  assert(records.every(record => record.length === columns.length), 'all exported records have the header width');
  assert.equal(records.length, lambda.length + vcds.length, 'combined CSV preserves each original event');
  assert.equal(records.filter(record => record[eventColumn] === 'Lambda').length, lambda.length);
  assert.equal(records.filter(record => record[eventColumn] === 'VCDS').length, vcds.length);
  assert(records.some(record => record[rpmColumn] === '2300'));
  assert(records.some(record => record[mwbColumn] === '0,97'));
  const times = records.map(record => Date.parse(record[timeColumn]));
  assert(times.every((value, index) => Number.isFinite(value) && (!index || value >= times[index - 1])), 'combined export is chronologically ordered');
  assert(exported.includes('Demo'), 'mixed recording preserves its Demo attribution');
  report.csv = { path: csvPath, columns: columns.length, events: records.length, lambdaEvents: lambda.length, vcdsEvents: vcds.length };
  report.checks.push('native CSV download includes chronologically ordered Lambda and all VCDS events');

  await page.getByRole('button', { name: 'Aufnahme prüfen', exact: true }).click();
  const review = page.getByRole('dialog', { name: 'Aufnahme prüfen' });
  await expect(review.getByTestId('recording-review-chart')).toBeVisible();
  await expect(review.getByRole('heading', { name: 'VCDS am Cursor' })).toBeVisible();
  await expect(review.locator('.review-vcds-grid > div')).toHaveCount(6);
  const firstCursor = await review.getByRole('slider', { name: 'Cursor in der Aufnahme' }).getAttribute('aria-valuetext');
  await review.getByTestId('recording-review-chart').focus();
  await page.keyboard.press('End');
  await expect(review.getByRole('slider', { name: 'Cursor in der Aufnahme' })).not.toHaveAttribute('aria-valuetext', firstCursor);
  await expect(review.locator('.review-vcds-grid > div').filter({ has: page.getByText('Drehzahl', { exact: true }) }).locator('strong')).toContainText('2.300');
  await expect(review.locator('.review-vcds-grid > div').filter({ has: page.getByText('Lambda Ist', { exact: true }) }).locator('strong')).toContainText('0,97');
  await expect(review.getByTestId('recording-review-lambda')).not.toHaveText('—');
  await page.screenshot({ path: path.join(output, 'features-timeline.png') });
  await review.getByRole('button', { name: 'Aufnahmeprüfung schließen' }).click();
  report.checks.push('archive timeline cursor displays the recorded RPM and MWB cards with the matching lambda point');
  assert.deepEqual(await readFile(sourcePath), expectedSource, 'the app never modifies the selected CSV; only test-owned appends exist');
  report.sourceBytes = expectedSource.length;
  report.checks.push('selected CSV remains byte-for-byte unchanged apart from test-owned appends');
  assert.deepEqual(errors, []);
  report.rendererErrors = errors;
  report.success = true;
} catch (error) {
  report.success = false;
  report.error = error.stack ?? error.message;
  if (page && !page.isClosed()) await page.screenshot({ path: path.join(output, 'features-failure.png') }).catch(() => undefined);
  throw error;
} finally {
  try { if (application) await application.close(); }
  catch (error) { report.closeError = error.message; report.success = false; }
  report.rendererErrors = [...errors];
  if (errors.length) report.success = false;
  report.applicationExitCode = applicationProcess?.exitCode ?? null;
  if (report.applicationExitCode !== null && report.applicationExitCode !== 0) report.success = false;
  try {
    const finalSource = await readFile(sourcePath);
    report.sourceUnchangedExceptOwnAppends = finalSource.equals(expectedSource);
    if (!report.sourceUnchangedExceptOwnAppends) report.success = false;
  } catch (error) { report.sourceVerificationError = error.message; report.success = false; }
  await writeFile(path.join(output, 'features.json'), JSON.stringify(report, null, 2) + '\n');
  console.log(JSON.stringify(report, null, 2));
  if (!report.success && !report.error) throw new Error('Desktop feature verification failed during teardown; see artifacts/windows/validation/features.json');
}
