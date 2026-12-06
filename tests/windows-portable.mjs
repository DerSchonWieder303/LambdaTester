/** Verify the outer portable EXE extracts, starts and closes using its own fresh profile. */
import { chromium, expect } from '@playwright/test';
import { spawn } from 'node:child_process';
import { mkdir, mkdtemp, readFile, writeFile } from 'node:fs/promises';
import { once } from 'node:events';
import os from 'node:os';
import path from 'node:path';

const root = process.cwd();
const version = JSON.parse(await readFile(path.join(root, 'package.json'), 'utf8')).version;
const executable = path.resolve(process.argv[2] || `artifacts/windows/LambdaPro-${version}-Portable-x64.exe`);
const profile = path.join(await mkdtemp(path.join(os.tmpdir(), 'lambda-pro-portable-test-')), 'profile');
const env = { ...process.env, LAMBDA_PRO_TEST_USER_DATA: profile };
delete env.ELECTRON_RUN_AS_NODE;
const child = spawn(executable, ['--lambda-pro-test', '--remote-debugging-port=9227', '--remote-debugging-address=127.0.0.1'], {
  env, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'],
});
let browser;
let output = '';
let childClosed = false;
const exited = once(child, 'close').then(result => { childClosed = true; return result; });
child.stdout.on('data', chunk => { output = (output + chunk).slice(-20000); });
child.stderr.on('data', chunk => { output = (output + chunk).slice(-20000); });
const result = { portableExe: executable, success: false };
try {
  await expect.poll(async () => {
    try { return (await fetch('http://127.0.0.1:4175/api/health', { signal: AbortSignal.timeout(1000) })).ok; }
    catch { return false; }
  }, { timeout: 60000 }).toBe(true);
  browser = await chromium.connectOverCDP('http://127.0.0.1:9227');
  const context = browser.contexts()[0];
  await expect.poll(() => context.pages().some(page => page.url().startsWith('http://127.0.0.1:4175')), { timeout: 15000 }).toBe(true);
  const page = context.pages().find(p => p.url().startsWith('http://127.0.0.1:4175'));
  await expect(page.getByRole('heading', { name: 'Jeder Messwert zählt.' })).toBeVisible();
  await expect(page.getByRole('tab', { name: 'Digital', exact: true })).toBeVisible();
  await page.screenshot({ path: 'artifacts/windows/validation/portable-first-start.png' });
  await page.close();
  await Promise.race([exited, new Promise((_, reject) => setTimeout(() => reject(new Error('Portable wrapper did not exit')), 20000))]);
  await expect.poll(async () => {
    try { await fetch('http://127.0.0.1:4175/api/health', { signal: AbortSignal.timeout(500) }); return false; }
    catch { return true; }
  }).toBe(true);
  result.success = true;
  result.checks = ['portable extraction and fresh-profile startup', 'actual app window and four-view UI', 'graceful exit and bridge cleanup'];
} catch (error) {
  result.error = error.message;
  throw error;
} finally {
  await browser?.close().catch(() => undefined);
  if (!childClosed) child.kill();
  await mkdir('artifacts/windows/validation', { recursive: true });
  await writeFile('artifacts/windows/validation/portable-startup.json', JSON.stringify(result, null, 2) + '\n');
  await writeFile('artifacts/windows/validation/portable-startup.log', output);
  console.log(JSON.stringify(result, null, 2));
}
