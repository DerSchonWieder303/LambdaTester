import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import childProcess from 'node:child_process';
import { EventEmitter, once } from 'node:events';
import { PassThrough, Writable } from 'node:stream';
import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { WebSocket } from 'ws';
import { createServer } from '../server/server.mjs';

async function fixture(t, options = {}) {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'lambda-pro-server-'));
  const dist = path.join(directory, 'dist');
  await mkdir(dist);
  await writeFile(path.join(dist, 'index.html'), '<!doctype html><title>Lambda Pro Test</title>');
  await writeFile(path.join(directory, 'secret.txt'), 'outside-dist');
  const server = createServer({ port: 0, distDir: dist, ...options });
  await once(server, 'listening');
  const address = server.address();
  t.after(async () => {
    if (server.listening) await new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
    await rm(directory, { recursive: true, force: true });
  });
  return { server, url: `http://127.0.0.1:${address.port}`, ws: `ws://127.0.0.1:${address.port}/usb` };
}

function requestRaw(url, requestPath) {
  return new Promise((resolve, reject) => {
    const request = http.get({ hostname: '127.0.0.1', port: new URL(url).port, path: requestPath }, response => {
      const chunks = [];
      response.on('data', chunk => chunks.push(chunk));
      response.on('end', () => resolve({ status: response.statusCode, body: Buffer.concat(chunks).toString() }));
    });
    request.on('error', reject);
  });
}

async function connect(url, origin = 'http://127.0.0.1:4173') {
  const client = new WebSocket(url, { origin });
  await once(client, 'open');
  return client;
}

function exchange(client, message) {
  const response = once(client, 'message');
  client.send(message);
  return response.then(([data]) => JSON.parse(data.toString()));
}

// Test child processes only exchange JSON; they never execute PowerShell or touch COM.
function fakeWorker() {
  const child = new EventEmitter();
  child.stdout = new PassThrough();
  child.stderr = new PassThrough();
  child.input = '';
  child.killCount = 0;
  child.stdin = new Writable({
    write(chunk, encoding, callback) { child.input += chunk.toString(); callback(); },
    final(callback) {
      queueMicrotask(() => {
        child.stdout.write(JSON.stringify({ type: 'disconnected' }) + '\n');
        child.emit('close', 0);
      });
      callback();
    },
  });
  child.kill = () => { child.killCount += 1; child.emit('close', 0); };
  return child;
}

function failMissing(child) {
  queueMicrotask(() => {
    child.emit('error', Object.assign(new Error('Executable not found'), { code: 'ENOENT' }));
    child.emit('close', -2);
  });
}

function ready(child) {
  queueMicrotask(() => child.stdout.write(JSON.stringify({ type: 'connected', port: 'COM8' }) + '\n'));
}

test('health endpoint and compiled app are served', async t => {
  const app = await fixture(t);
  const health = await fetch(app.url + '/api/health');
  assert.equal(health.status, 200);
  assert.deepEqual(await health.json(), { ok: true, service: 'lambda-pro', version: '1.0.0' });
  const index = await fetch(app.url + '/');
  assert.equal(index.status, 200);
  assert.match(await index.text(), /Lambda Pro Test/);
  assert.match(index.headers.get('content-type'), /text\/html/);
  assert.equal((await fetch(app.url + '/missing.js')).status, 404);
});

test('static serving rejects raw and encoded directory traversal', async t => {
  const app = await fixture(t);
  for (const traversal of ['/../secret.txt', '/%2e%2e/secret.txt', '/%2e%2e%5csecret.txt', '/%00index.html']) {
    const response = await requestRaw(app.url, traversal);
    assert.equal(response.status, 403, traversal);
    assert.doesNotMatch(response.body, /outside-dist/);
  }
});

test('USB WebSocket rejects missing and foreign origins', async t => {
  const app = await fixture(t);
  for (const origin of [undefined, 'http://malicious.example', 'http://127.0.0.1:9999']) {
    const client = new WebSocket(app.ws, origin ? { origin } : {});
    client.on('error', () => {});
    const [request, response] = await once(client, 'unexpected-response');
    assert.equal(response.statusCode, 403);
    response.resume();
    client.terminate();
  }
});

test('USB protocol rejects malformed commands and COM injection without opening hardware', async t => {
  const app = await fixture(t);
  const client = await connect(app.ws);
  t.after(() => client.terminate());
  for (const invalid of ['{', 'null', '[]', JSON.stringify({ type: 'other' }),
    JSON.stringify({ type: 'open', port: 'COM8; calc.exe' }),
    JSON.stringify({ type: 'open', port: '../COM8' }),
    JSON.stringify({ type: 'open', port: 'COM0' }),
    JSON.stringify({ type: 'open', port: 8 })]) {
    const response = await exchange(client, invalid);
    assert.equal(response.type, 'error');
    assert.equal(typeof response.message, 'string');
  }
  assert.deepEqual(await exchange(client, JSON.stringify({ type: 'close' })), { type: 'disconnected' });
});

test('USB payload limit closes oversized messages', async t => {
  const app = await fixture(t);
  const client = await connect(app.ws);
  client.on('error', () => {});
  const closed = once(client, 'close');
  client.send('x'.repeat(4097));
  const [code] = await closed;
  assert.equal(code, 1009);
});

test('bridge refuses non-loopback binding', () => {
  assert.throws(() => createServer({ port: 0, host: '0.0.0.0' }), /loopback/);
});

test('desktop origin is opt-in and keeps the existing browser origins', async t => {
  const app = await fixture(t, { allowedOrigins: ['http://127.0.0.1:4174'] });
  for (const origin of ['http://127.0.0.1:4174', 'http://127.0.0.1:4173', 'http://localhost:4173']) {
    const client = await connect(app.ws, origin);
    assert.deepEqual(await exchange(client, JSON.stringify({ type: 'close' })), { type: 'disconnected' });
    client.terminate();
  }
  for (const origin of ['http://127.0.0.1:4175', 'http://localhost:4174']) {
    const client = new WebSocket(app.ws, { origin });
    client.on('error', () => {});
    const [, response] = await once(client, 'unexpected-response');
    assert.equal(response.statusCode, 403);
    response.resume();
    client.terminate();
  }
});

test('desktop origin configuration cannot whitelist remote, wildcard or path origins', () => {
  for (const origin of ['*', 'null', 'file:///', 'http://attacker.example', 'http://localhost.evil:4174',
    'http://user:password@localhost:4174', 'http://127.0.0.1:4174/path', 'http://127.0.0.1:4174/']) {
    assert.throws(() => createServer({ port: 0, allowedOrigins: [origin] }), /loopback origin/);
  }
  assert.throws(() => createServer({ port: 0, allowedOrigins: '*' }), /allowedOrigins/);
  assert.throws(() => createServer({ port: 0, workerPath: '' }), /workerPath/);
  assert.throws(() => createServer({ port: 0, powershellExecutable: '' }), /powershellExecutable/);
});

test('unpacked worker and configured executable preserve exclusivity and graceful shutdown', async t => {
  const children = [];
  const calls = [];
  t.mock.method(childProcess, 'spawn', (executable, args, options) => {
    calls.push({ executable, args, options });
    const child = fakeWorker();
    children.push(child);
    ready(child);
    return child;
  });
  const workerPath = path.resolve('test resources/app.asar.unpacked/server/serial-worker.ps1');
  const executable = path.resolve('test resources/PowerShell/powershell.exe');
  const app = await fixture(t, { workerPath, powershellExecutable: executable });
  const client = await connect(app.ws);
  const second = await connect(app.ws);
  t.after(() => { client.terminate(); second.terminate(); });
  assert.equal((await exchange(client, JSON.stringify({ type: 'open', port: 'com8' }))).type, 'connected');
  assert.equal(calls[0].executable, executable);
  assert.equal(calls[0].args[calls[0].args.indexOf('-File') + 1], workerPath);
  assert.equal(calls[0].args[calls[0].args.indexOf('-Port') + 1], 'COM8');
  assert.equal(calls[0].options.shell, false);
  assert.equal(calls[0].options.windowsHide, true);
  assert.equal((await exchange(second, JSON.stringify({ type: 'open', port: 'COM8' }))).type, 'error');
  assert.equal(calls.length, 1);
  await new Promise((resolve, reject) => app.server.close(error => error ? reject(error) : resolve()));
  assert.equal(children[0].input, 'stop\n');
  assert.equal(children[0].killCount, 0);
});

test('missing pwsh falls back to Windows PowerShell without releasing the active port', async t => {
  const calls = [];
  const children = [];
  t.mock.method(childProcess, 'spawn', executable => {
    calls.push(executable);
    const child = fakeWorker();
    children.push(child);
    if (calls.length === 1) failMissing(child);
    else ready(child);
    return child;
  });
  const app = await fixture(t);
  const client = await connect(app.ws);
  t.after(() => client.terminate());
  assert.equal((await exchange(client, JSON.stringify({ type: 'open', port: 'COM8' }))).type, 'connected');
  assert.equal(calls[0], 'pwsh.exe');
  assert.equal(path.basename(calls[1]), 'powershell.exe');
  assert.equal(calls.length, 2);
  assert.deepEqual(await exchange(client, JSON.stringify({ type: 'close' })), { type: 'disconnected' });
  assert.equal(children[1].input, 'stop\n');
});

test('an explicit missing executable reports failure and cleans up without implicit fallback', async t => {
  const calls = [];
  t.mock.method(childProcess, 'spawn', executable => {
    calls.push(executable);
    const child = fakeWorker();
    if (calls.length === 1) failMissing(child);
    else ready(child);
    return child;
  });
  const app = await fixture(t, { powershellExecutable: 'explicit-test-powershell.exe' });
  const client = await connect(app.ws);
  t.after(() => client.terminate());
  assert.equal((await exchange(client, JSON.stringify({ type: 'open', port: 'COM8' }))).type, 'error');
  assert.deepEqual(calls, ['explicit-test-powershell.exe']);
  assert.equal((await exchange(client, JSON.stringify({ type: 'open', port: 'COM8' }))).type, 'connected');
  assert.deepEqual(calls, ['explicit-test-powershell.exe', 'explicit-test-powershell.exe']);
});

test('port enumeration uses the same missing-pwsh fallback and UTF-8 output', async t => {
  const calls = [];
  t.mock.method(childProcess, 'execFile', (executable, args, options, callback) => {
    calls.push({ executable, args, options });
    queueMicrotask(() => {
      if (calls.length === 1) callback(Object.assign(new Error('Missing pwsh'), { code: 'ENOENT' }));
      else callback(null, JSON.stringify([{ path: 'com8', name: 'Test-USB-Gerät' }]));
    });
  });
  const app = await fixture(t);
  const response = await fetch(app.url + '/api/ports');
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { ports: [{ path: 'COM8', name: 'Test-USB-Gerät' }] });
  assert.equal(calls[0].executable, 'pwsh.exe');
  assert.equal(path.basename(calls[1].executable), 'powershell.exe');
  assert.equal(calls[1].options.windowsHide, true);
  assert.equal(calls[1].options.encoding, 'utf8');
  assert.ok(calls[1].args.at(-1).includes('OutputEncoding'));
});

test('configured port enumeration executable does not retry permission failures', async t => {
  const calls = [];
  t.mock.method(childProcess, 'execFile', (executable, args, options, callback) => {
    calls.push(executable);
    queueMicrotask(() => callback(Object.assign(new Error('Denied'), { code: 'EACCES' })));
  });
  const app = await fixture(t, { powershellExecutable: 'configured-powershell.exe' });
  const response = await fetch(app.url + '/api/ports');
  assert.equal(response.status, 503);
  assert.deepEqual(calls, ['configured-powershell.exe']);
});
