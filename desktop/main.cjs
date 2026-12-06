const { app, BrowserWindow, dialog, ipcMain, Menu, session, shell } = require('electron');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { once } = require('node:events');
const { mkdirSync } = require('node:fs');
const { randomUUID } = require('node:crypto');
const { registerVcds } = require('./vcds.cjs');

app.setName('Lambda Pro');
app.enableSandbox();
const testing = process.argv.includes('--lambda-pro-test');
const port = testing ? 4175 : 4174;
const origin = `http://127.0.0.1:${port}`;
const profilePath = testing && process.env.LAMBDA_PRO_TEST_USER_DATA
  ? path.resolve(process.env.LAMBDA_PRO_TEST_USER_DATA) : path.join(app.getPath('appData'), 'Lambda Pro');
mkdirSync(profilePath, { recursive: true });
app.setPath('userData', profilePath);
app.setPath('sessionData', profilePath);
const locked = app.requestSingleInstanceLock();
let mainWindow;
let chooserWindow;
let bridge;
let quitting = false;
let selection;
let devices = new Map();
let selectionTimer;
let closePromise;
let pendingClose;
let vcdsReader;

function prepareRendererClose() {
  if (!isAppContents(mainWindow?.webContents)) return Promise.resolve();
  return new Promise(resolve => {
    const token = randomUUID();
    const complete = () => {
      if (pendingClose?.token !== token) return;
      clearTimeout(pendingClose.timer);
      pendingClose = undefined;
      resolve();
    };
    const timer = setTimeout(complete, 6000);
    pendingClose = { token, timer, complete };
    try { mainWindow.webContents.send('lambda:desktop-before-close', token); }
    catch { complete(); }
  });
}

function closeBridge() {
  if (!bridge) return Promise.resolve();
  return new Promise(resolve => {
    const server = bridge;
    const complete = () => { clearTimeout(timer); bridge = undefined; resolve(); };
    const timer = setTimeout(complete, 2500);
    try { server.close(complete); } catch { complete(); }
  });
}

function requestClose() {
  if (closePromise) return closePromise;
  const timer = setTimeout(() => app.exit(0), 10000);
  timer.unref();
  closePromise = (async () => {
    // Cancel an unfinished chooser so its request cannot keep renderer cleanup waiting.
    finishSelection();
    await prepareRendererClose();
    vcdsReader?.stop(false);
    await closeBridge();
    quitting = true;
    if (mainWindow && !mainWindow.isDestroyed()) mainWindow.destroy();
    app.quit();
  })().catch(() => app.exit(1));
  return closePromise;
}

ipcMain.on('lambda:desktop-close-ready', (event, token) => {
  if (pendingClose && token === pendingClose.token && isAppContents(event.sender)
      && event.senderFrame === mainWindow.webContents.mainFrame) pendingClose.complete();
});

function isAppURL(value) {
  try { return new URL(value).origin === origin; } catch { return false; }
}
function isAppContents(contents) {
  return contents && mainWindow && !mainWindow.isDestroyed()
    && contents.id === mainWindow.webContents.id && isAppURL(contents.getURL());
}
function finishSelection(id = '') {
  const callback = selection;
  selection = undefined;
  clearTimeout(selectionTimer);
  devices.clear();
  if (chooserWindow && !chooserWindow.isDestroyed()) chooserWindow.destroy();
  chooserWindow = undefined;
  callback?.(id);
}
function publishDevices() {
  if (chooserWindow && !chooserWindow.isDestroyed()) {
    chooserWindow.webContents.send('lambda:bluetooth-devices', [...devices.values()]);
  }
}
function chooseBluetooth(event, list, callback) {
  event.preventDefault();
  selection = callback;
  for (const device of list) devices.set(device.deviceId, {
    deviceId: device.deviceId, deviceName: device.deviceName || 'Unbekanntes Gerät',
  });
  if (!chooserWindow || chooserWindow.isDestroyed()) {
    chooserWindow = new BrowserWindow({
      width: 540, height: 560, minWidth: 420, minHeight: 420, parent: mainWindow,
      modal: true, show: false, title: 'Bluetooth-Gerät auswählen',
      backgroundColor: '#101619', autoHideMenuBar: true,
      icon: path.join(app.getAppPath(), 'resources/icon.ico'),
      webPreferences: {
        preload: path.join(__dirname, 'bluetooth-preload.cjs'),
        contextIsolation: true, nodeIntegration: false, sandbox: true,
      },
    });
    chooserWindow.removeMenu();
    chooserWindow.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
    chooserWindow.webContents.on('will-navigate', e => e.preventDefault());
    chooserWindow.webContents.on('did-finish-load', publishDevices);
    chooserWindow.once('ready-to-show', () => chooserWindow?.show());
    chooserWindow.on('closed', () => { chooserWindow = undefined; if (selection) finishSelection(); });
    void chooserWindow.loadFile(path.join(__dirname, 'bluetooth.html'));
    selectionTimer = setTimeout(() => finishSelection(), 120000);
  } else publishDevices();
}

ipcMain.on('lambda:bluetooth-select', (event, deviceId) => {
  if (chooserWindow && event.sender.id === chooserWindow.webContents.id
      && typeof deviceId === 'string' && devices.has(deviceId)) finishSelection(deviceId);
});
ipcMain.on('lambda:bluetooth-cancel', event => {
  if (chooserWindow && event.sender.id === chooserWindow.webContents.id) finishSelection();
});

async function configureSession(ses) {
  const permitted = new Set(['clipboard-sanitized-write', 'loopback-network', 'local-network-access']);
  ses.setPermissionCheckHandler((contents, permission, requestingOrigin) =>
    Boolean(isAppContents(contents) && isAppURL(requestingOrigin) && permitted.has(permission)));
  ses.setPermissionRequestHandler((contents, permission, callback, details) => {
    callback(Boolean(isAppContents(contents) && details.isMainFrame !== false
      && isAppURL(details.requestingUrl || contents.getURL()) && permitted.has(permission)));
  });
  ses.setDevicePermissionHandler(() => false);
  ses.setBluetoothPairingHandler(async (details, callback) => {
    try {
      if (!mainWindow || mainWindow.isDestroyed()) { callback({ confirmed: false }); return; }
      if (!['confirm', 'confirmPin'].includes(details.pairingKind)) {
        await dialog.showMessageBox(mainWindow, {
          type: 'info', title: 'Bluetooth-Kopplung', buttons: ['OK'],
          message: 'Dieses Gerät verlangt eine PIN-Eingabe.',
          detail: 'Kopple es zuerst in den Windows-Bluetooth-Einstellungen und verbinde es danach erneut in Lambda Pro.',
        });
        callback({ confirmed: false }); return;
      }
      const { response } = await dialog.showMessageBox(mainWindow, {
        type: 'question', title: 'Bluetooth-Kopplung', buttons: ['Koppeln', 'Abbrechen'],
        defaultId: 1, cancelId: 1, message: 'Bluetooth-Gerät koppeln?',
        detail: details.pin ? `Bestätige nur, wenn auf dem Gerät derselbe Code angezeigt wird: ${details.pin}`
          : 'Bestätige die Kopplung mit dem gerade ausgewählten Gerät.',
      });
      callback({ confirmed: response === 0 });
    } catch { callback({ confirmed: false }); }
  });
  ses.webRequest.onHeadersReceived({ urls: [`${origin}/*`] }, (details, callback) => {
    callback({ responseHeaders: {
      ...details.responseHeaders,
      'Content-Security-Policy': [
        `default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; connect-src 'self' ws://127.0.0.1:${port} https://raw.githubusercontent.com; object-src 'none'; base-uri 'self'; frame-ancestors 'none'`,
      ],
    } });
  });
  ses.on('will-download', (event, item) => {
    item.setSaveDialogOptions({
      title: 'Datei speichern', defaultPath: path.join(app.getPath('downloads'), path.basename(item.getFilename())),
    });
  });
}

async function start() {
  await app.whenReady();
  app.setAppUserModelId('de.famweisenbach.lambdapro.desktop');
  const root = app.getAppPath();
  const { createServer } = await import(pathToFileURL(path.join(root, 'server/server.mjs')).href);
  const workerPath = app.isPackaged
    ? path.join(process.resourcesPath, 'app.asar.unpacked/server/serial-worker.ps1')
    : path.join(root, 'server/serial-worker.ps1');
  bridge = createServer({ port, distDir: path.join(root, 'dist'), allowedOrigins: [origin], workerPath });
  await once(bridge, 'listening');
  const ses = session.fromPartition(testing ? 'persist:lambda-pro-test' : 'persist:lambda-pro');
  await configureSession(ses);
  mainWindow = new BrowserWindow({
    width: 1280, height: 880, minWidth: 900, minHeight: 650, show: false,
    title: 'Lambda Pro', backgroundColor: '#101619', icon: path.join(root, 'resources/icon.ico'),
    webPreferences: {
      session: ses, preload: path.join(__dirname, 'app-preload.cjs'),
      additionalArguments: [process.env.PORTABLE_EXECUTABLE_FILE ? '--lambda-portable' : '--lambda-setup'],
      contextIsolation: true, nodeIntegration: false, sandbox: true,
    },
  });
  mainWindow.on('close', event => {
    if (quitting) return;
    event.preventDefault();
    void requestClose();
  });
  mainWindow.webContents.on('select-bluetooth-device', chooseBluetooth);
  vcdsReader = registerVcds({ ipcMain, dialog, getWindow: () => mainWindow, isAppContents });
  mainWindow.webContents.on('will-navigate', (event, url) => { if (!isAppURL(url)) event.preventDefault(); });
  mainWindow.webContents.on('will-attach-webview', event => event.preventDefault());
  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    try { if (new URL(url).protocol === 'https:') void shell.openExternal(url); } catch {}
    return { action: 'deny' };
  });
  mainWindow.once('ready-to-show', () => mainWindow.show());
  mainWindow.on('closed', () => { finishSelection(); mainWindow = undefined; });
  Menu.setApplicationMenu(Menu.buildFromTemplate([
    { label: 'Datei', submenu: [{ label: 'Beenden', role: 'quit' }] },
    { label: 'Ansicht', submenu: [
      { label: 'Vergrößern', role: 'zoomIn' }, { label: 'Verkleinern', role: 'zoomOut' },
      { label: 'Originalgröße', role: 'resetZoom' }, { type: 'separator' }, { label: 'Vollbild', role: 'togglefullscreen' },
    ] },
    { label: 'Hilfe', submenu: [{ label: 'Über Lambda Pro', click: () => dialog.showMessageBox(mainWindow, {
      type: 'info', title: 'Lambda Pro', message: `Lambda Pro ${app.getVersion()}`,
      detail: 'Bluetooth- und USB-Anzeige mit lokalem Datenlogger für dein Lambda-Shield.',
    }) }] },
  ]));
  await mainWindow.loadURL(origin);
}

if (!locked) app.quit();
else {
  app.on('second-instance', () => {
    if (mainWindow) { if (mainWindow.isMinimized()) mainWindow.restore(); mainWindow.show(); mainWindow.focus(); }
  });
  app.on('window-all-closed', () => app.quit());
  app.on('before-quit', event => {
    if (quitting || !bridge) return;
    event.preventDefault();
    void requestClose();
  });
  start().catch(error => {
    dialog.showErrorBox('Lambda Pro konnte nicht starten', error.code === 'EADDRINUSE'
      ? 'Der lokale App-Anschluss ist belegt. Beende eine bereits laufende Lambda-Pro-Instanz und starte die App erneut.'
      : `Die Anwendung konnte nicht geöffnet werden.\n${error.message}`);
    app.exit(1);
  });
}
