import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { once } from 'node:events';
import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { WebSocket } from 'ws';
import { createServer } from '../server/server.mjs';

async function fixture(t) {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'lambda-pro-server-'));
  const dist = path.join(directory, 'dist');
  await mkdir(dist);
  await writeFile(path.join(dist, 'index.html'), '<!doctype html><title>Lambda Pro Test</title>');
  await writeFile(path.join(directory, 'secret.txt'), 'outside-dist');
  const server = createServer({ port: 0, distDir: dist });
  await once(server, 'listening');
  const address = server.address();
  t.after(async () => {
    await new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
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

async function connect(url) {
  const client = new WebSocket(url, { origin: 'http://127.0.0.1:4173' });
  await once(client, 'open');
  return client;
}

function exchange(client, message) {
  const response = once(client, 'message');
  client.send(message);
  return response.then(([data]) => JSON.parse(data.toString()));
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
