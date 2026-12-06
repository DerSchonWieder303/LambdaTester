import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, writeFile, appendFile, readFile } from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const { VcdsLogReader, registerVcds } = require('../desktop/vcds.cjs');

test('selected CSV is followed read-only and new appended bytes are delivered exactly once', async t => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'lambda-vcds-watch-'));
  const filename = path.join(directory, 'synthetic.csv');
  const first = 'Marker,TIME,Engine speed\r\n,STAMP,/min\r\n,0.0,850\r\n';
  await writeFile(filename, first);
  const events = [];
  const reader = new VcdsLogReader(event => events.push(event));
  t.after(() => reader.stop(false));
  await reader.start(filename);
  await appendFile(filename, ',0.5,1200\r\n');
  await reader.flush();
  await reader.flush();
  assert.equal(events.filter(e => e.type === 'chunk').map(e => e.text).join(''), first + ',0.5,1200\r\n');
  assert.equal(await readFile(filename, 'utf8'), first + ',0.5,1200\r\n');
  assert(events.every(e => !('path' in e)));
});

test('truncation is reported instead of silently shifting the recording clock', async t => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'lambda-vcds-reset-'));
  const filename = path.join(directory, 'synthetic.csv');
  await writeFile(filename, 'Marker,TIME,Drehzahl\n,0,800\n');
  const events = []; const reader = new VcdsLogReader(event => events.push(event));
  t.after(() => reader.stop(false));
  await reader.start(filename);
  await writeFile(filename, 'x'); await reader.flush();
  assert(events.some(e => e.type === 'error'));
  assert.equal(reader.state, null);
});

test('file selection IPC rejects an untrusted sender before showing a dialog', async () => {
  const handlers = new Map(); let dialogs = 0;
  registerVcds({ ipcMain: { handle: (name, fn) => handlers.set(name, fn) },
    dialog: { showOpenDialog: () => { dialogs++; } }, getWindow: () => null, isAppContents: () => false });
  await assert.rejects(handlers.get('lambda:vcds-choose')({ sender: {} }), /Nicht erlaubt/);
  assert.equal(dialogs, 0);
});
