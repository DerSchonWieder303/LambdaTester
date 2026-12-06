import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { readFile, realpath, stat } from 'node:fs/promises';
import childProcess from 'node:child_process';
import { WebSocket, WebSocketServer } from 'ws';

const directory = path.dirname(fileURLToPath(import.meta.url));
const defaultOrigins = ['http://127.0.0.1:4173', 'http://localhost:4173'];
const portPattern = /^COM[1-9][0-9]{0,3}$/i;
const mimeTypes = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8', '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml', '.png': 'image/png', '.ico': 'image/x-icon',
  '.webmanifest': 'application/manifest+json', '.woff2': 'font/woff2',
};

function sendJson(response, status, value) {
  response.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  response.end(JSON.stringify(value));
}

function sendSocket(socket, message) {
  if (socket.readyState === WebSocket.OPEN) socket.send(JSON.stringify(message));
}

function originAllowlist(additionalOrigins) {
  if (!Array.isArray(additionalOrigins)) throw new TypeError('allowedOrigins must be an array of loopback origins');
  const result = new Set(defaultOrigins);
  for (const origin of additionalOrigins) {
    let url;
    try { url = new URL(origin); } catch { throw new Error('Invalid loopback origin'); }
    if (typeof origin !== 'string' || !['http:', 'https:'].includes(url.protocol)
      || !['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname)
      || url.origin !== origin || url.username || url.password) throw new Error('Invalid loopback origin');
    result.add(origin);
  }
  return result;
}

function powerShellCandidates(executable) {
  if (executable !== undefined) {
    if (typeof executable !== 'string' || !executable.trim() || executable.includes('\0')) {
      throw new TypeError('powershellExecutable must be a non-empty executable name or path');
    }
    return [executable];
  }
  // Use the Windows-supplied executable even when its directory is absent from PATH.
  const fallback = process.platform === 'win32'
    ? path.join(process.env.SystemRoot || process.env.WINDIR || 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe')
    : 'powershell.exe';
  return ['pwsh.exe', fallback];
}

async function listPorts(executables) {
  const command = "$ErrorActionPreference='Stop'; [Console]::OutputEncoding=[System.Text.UTF8Encoding]::new($false); $ports = @(Get-CimInstance Win32_SerialPort | ForEach-Object { @{path=$_.DeviceID; name=$_.Name} }); ConvertTo-Json -InputObject $ports -Compress";
  let stdout;
  for (let index = 0; index < executables.length; index += 1) {
    try {
      stdout = await new Promise((resolve, reject) => {
        childProcess.execFile(executables[index], ['-NoProfile', '-NonInteractive', '-Command', command], {
          windowsHide: true, timeout: 8000, maxBuffer: 65536, encoding: 'utf8',
        }, (error, output) => error ? reject(error) : resolve(output));
      });
      break;
    } catch (error) {
      if (error.code !== 'ENOENT' || index === executables.length - 1) throw error;
    }
  }
  const result = JSON.parse(stdout.replace(/^\uFEFF/, '').trim() || '[]');
  if (!Array.isArray(result)) throw new Error('Invalid serial port enumeration');
  return result.filter(item => portPattern.test(item.path) && typeof item.name === 'string')
    .map(item => ({ path: item.path.toUpperCase(), name: item.name }));
}

async function serveStatic(request, response, distDirectory) {
  let pathname;
  try { pathname = decodeURIComponent((request.url || '/').split('?')[0]); }
  catch { sendJson(response, 400, { error: 'Invalid URL' }); return; }
  // Inspect the unnormalised path: URL() would silently remove literal ../ segments.
  if (pathname.includes('\0') || pathname.includes('\\') || pathname.split('/').includes('..')) {
    sendJson(response, 403, { error: 'Forbidden path' }); return;
  }
  if (request.method !== 'GET' && request.method !== 'HEAD') {
    response.setHeader('Allow', 'GET, HEAD');
    sendJson(response, 405, { error: 'Method not allowed' }); return;
  }
  try {
    const root = await realpath(distDirectory);
    const relative = pathname.replace(/^\/+/, '') || 'index.html';
    let target = path.resolve(root, relative);
    if (target !== root && !target.startsWith(root + path.sep)) {
      sendJson(response, 403, { error: 'Forbidden path' }); return;
    }
    try { if ((await stat(target)).isDirectory()) target = path.join(target, 'index.html'); }
    catch (error) {
      // Client-side routes use the SPA entry point; missing assets stay 404.
      if (error.code === 'ENOENT' && !path.extname(relative)) target = path.join(root, 'index.html');
      else throw error;
    }
    target = await realpath(target);
    if (target !== root && !target.startsWith(root + path.sep)) {
      sendJson(response, 403, { error: 'Forbidden path' }); return;
    }
    const data = await readFile(target);
    response.writeHead(200, {
      'Content-Type': mimeTypes[path.extname(target)] || 'application/octet-stream',
      'Content-Length': data.length, 'Cache-Control': 'no-cache', 'X-Content-Type-Options': 'nosniff',
    });
    response.end(request.method === 'HEAD' ? undefined : data);
  } catch (error) {
    sendJson(response, error.code === 'ENOENT' || error.code === 'ENOTDIR' ? 404 : 500,
      { error: error.code === 'ENOENT' || error.code === 'ENOTDIR' ? 'File not found. Build the app first.' : 'Unable to read app files' });
  }
}

/** Start the local app/USB bridge and return its native HTTP server. */
export function createServer({
  port = 4173, host = '127.0.0.1', distDir = path.resolve(directory, '../dist'),
  allowedOrigins = [], workerPath = path.join(directory, 'serial-worker.ps1'), powershellExecutable,
} = {}) {
  if (!['127.0.0.1', 'localhost', '::1'].includes(host)) throw new Error('USB bridge must bind to a loopback address');
  const origins = originAllowlist(allowedOrigins);
  const executables = powerShellCandidates(powershellExecutable);
  if (typeof workerPath !== 'string' || !workerPath.trim() || workerPath.includes('\0')) throw new TypeError('workerPath must be a non-empty path');
  const resolvedWorkerPath = path.resolve(workerPath);
  let active = null;
  let shuttingDown = false;
  const sockets = new WebSocketServer({ noServer: true, maxPayload: 4096 });
  const server = http.createServer(async (request, response) => {
    let pathname;
    try { pathname = new URL(request.url, 'http://127.0.0.1').pathname; }
    catch { sendJson(response, 400, { error: 'Invalid URL' }); return; }
    if (pathname === '/api/health') {
      if (request.method !== 'GET') { sendJson(response, 405, { error: 'Method not allowed' }); return; }
      sendJson(response, 200, { ok: true, service: 'lambda-pro', version: '1.0.0' }); return;
    }
    if (pathname === '/api/ports') {
      if (request.method !== 'GET') { sendJson(response, 405, { error: 'Method not allowed' }); return; }
      try { sendJson(response, 200, { ports: await listPorts(executables) }); }
      catch { sendJson(response, 503, { error: 'Serielle Anschlüsse konnten nicht ermittelt werden.' }); }
      return;
    }
    if (pathname.startsWith('/api/')) { sendJson(response, 404, { error: 'Unknown API route' }); return; }
    await serveStatic(request, response, distDir);
  });

  function finish(session) {
    if (session.finished) return;
    session.finished = true;
    clearTimeout(session.killTimer);
    if (active === session) active = null;
    if (!session.disconnected) sendSocket(session.socket, { type: 'disconnected' });
    session.resolveStopped();
  }

  function stopWorker(session) {
    if (!session || session.finished) return Promise.resolve();
    if (session.stopping) return session.stopped;
    session.stopping = true;
    // The worker checks this asynchronous stdin line between bounded reads.
    try { session.child?.stdin?.end('stop\n'); } catch { /* An already-exited worker is handled by close. */ }
    session.killTimer = setTimeout(() => { if (!session.finished) session.child.kill(); }, 1500);
    session.killTimer.unref();
    return session.stopped;
  }

  function openWorker(socket, selectedPort) {
    if (active) { sendSocket(socket, { type: 'error', message: 'Der USB-Anschluss wird bereits verwendet.' }); return; }
    const session = { socket, child: null, pending: '', stderr: '', stopping: false, finished: false, disconnected: false };
    session.stopped = new Promise(resolve => { session.resolveStopped = resolve; });
    active = session;
    startWorker(session, selectedPort, 0);
  }

  function startWorker(session, selectedPort, candidateIndex) {
    const socket = session.socket;
    let child;
    try {
      // Process-local policy for this bundled script; no machine/user policy is modified.
      child = childProcess.spawn(executables[candidateIndex], ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', resolvedWorkerPath,
        '-Port', selectedPort, '-Baud', '9600'], { windowsHide: true, shell: false, stdio: ['pipe', 'pipe', 'pipe'] });
    } catch {
      sendSocket(socket, { type: 'error', message: 'PowerShell-USB-Dienst konnte nicht gestartet werden.' });
      finish(session);
      return;
    }
    session.child = child;
    child.stdin.on('error', () => {});
    child.stdout.setEncoding('utf8');
    child.stderr.setEncoding('utf8');
    child.stderr.on('data', chunk => { session.stderr = (session.stderr + chunk).slice(-4096); });
    child.stdout.on('data', chunk => {
      if (session.child !== child || session.finished) return;
      session.pending += chunk;
      let end;
      while ((end = session.pending.indexOf('\n')) !== -1) {
        const line = session.pending.slice(0, end).replace(/\r$/, '').replace(/^\uFEFF/, '');
        session.pending = session.pending.slice(end + 1);
        if (!line) continue;
        if (line.length > 16384) { sendSocket(socket, { type: 'error', message: 'Ungültige USB-Ausgabe.' }); void stopWorker(session); return; }
        let event;
        try { event = JSON.parse(line); } catch { sendSocket(socket, { type: 'error', message: 'Ungültige USB-Ausgabe.' }); void stopWorker(session); return; }
        if (!['connected', 'data', 'error', 'disconnected'].includes(event.type)) continue;
        if (event.type === 'disconnected') session.disconnected = true;
        if (!session.stopping || event.type === 'disconnected' || event.type === 'error') sendSocket(socket, event);
      }
      if (session.pending.length > 16384) {
        session.pending = '';
        sendSocket(socket, { type: 'error', message: 'USB-Ausgabe überschreitet das Limit.' });
        void stopWorker(session);
      }
    });
    child.on('error', error => {
      if (session.child !== child || session.finished) return;
      if (!session.stopping && error.code === 'ENOENT' && candidateIndex < executables.length - 1) {
        startWorker(session, selectedPort, candidateIndex + 1);
        return;
      }
      if (!session.stopping) sendSocket(socket, { type: 'error', message: 'PowerShell-USB-Dienst konnte nicht gestartet werden.' });
      finish(session);
    });
    child.on('close', code => {
      if (session.child !== child || session.finished) return;
      if (code && !session.stopping && !session.disconnected) sendSocket(socket, { type: 'error', message: 'USB-Dienst wurde beendet.' });
      finish(session);
    });
  }

  server.on('upgrade', (request, socket, head) => {
    if (shuttingDown || request.url !== '/usb' || !origins.has(request.headers.origin)) {
      socket.end('HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n'); return;
    }
    sockets.handleUpgrade(request, socket, head, client => sockets.emit('connection', client, request));
  });

  sockets.on('connection', socket => {
    socket.on('error', () => {});
    socket.on('message', (data, isBinary) => {
      let message;
      try {
        if (isBinary) throw new Error();
        message = JSON.parse(data.toString('utf8'));
        if (!message || typeof message !== 'object' || Array.isArray(message)) throw new Error();
      } catch { sendSocket(socket, { type: 'error', message: 'Ungültige Nachricht.' }); return; }
      if (message.type === 'open') {
        if (typeof message.port !== 'string' || !portPattern.test(message.port)) {
          sendSocket(socket, { type: 'error', message: 'Ungültiger COM-Anschluss.' }); return;
        }
        if (shuttingDown) { sendSocket(socket, { type: 'error', message: 'Dienst wird beendet.' }); return; }
        openWorker(socket, message.port.toUpperCase());
      } else if (message.type === 'close') {
        if (active?.socket === socket) void stopWorker(active);
        else sendSocket(socket, { type: 'disconnected' });
      } else sendSocket(socket, { type: 'error', message: 'Unbekannter Nachrichtentyp.' });
    });
    socket.on('close', () => { if (active?.socket === socket) void stopWorker(active); });
  });

  const closeHttp = server.close.bind(server);
  server.close = function close(callback) {
    if (shuttingDown) { closeHttp(callback); return server; }
    shuttingDown = true;
    const stopped = stopWorker(active);
    for (const socket of sockets.clients) socket.terminate();
    sockets.close();
    closeHttp(error => { void stopped.finally(() => callback?.(error)); });
    return server;
  };
  server.listen(port, host);
  return server;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const server = createServer({});
  server.once('listening', () => console.log('Lambda Pro: http://127.0.0.1:4173'));
  server.once('error', error => { console.error(`Lambda Pro konnte nicht starten: ${error.message}`); process.exitCode = 1; });
  const shutdown = () => server.close(() => { process.exitCode = 0; });
  process.once('SIGINT', shutdown);
  process.once('SIGTERM', shutdown);
}
