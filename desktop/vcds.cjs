const fs = require('node:fs/promises');
const path = require('node:path');

const MAX_FILE = 128 * 1024 * 1024;
const CHUNK = 128 * 1024;

/** Read the one user-selected log. No diagnostic interface or vehicle writes. */
class VcdsLogReader {
  constructor(send) { this.send = send; this.state = null; }
  stop(notify = true) {
    const state = this.state;
    this.state = null;
    if (state) clearTimeout(state.timer);
    if (notify) this.send({ type: 'stopped' });
  }
  async start(filename) {
    this.stop(false);
    if (path.extname(filename).toLowerCase() !== '.csv') throw new Error('Bitte eine VCDS-CSV-Datei auswählen.');
    const info = await fs.stat(filename);
    if (!info.isFile() || info.size > MAX_FILE) throw new Error('Die Logdatei ist keine Datei oder größer als 128 MB.');
    this.state = { filename, identity: `${info.dev}:${info.ino}`, position: 0, decoder: null, reading: null, timer: null };
    await this.poll();
  }
  async poll() {
    const state = this.state;
    if (!state) return;
    if (state.reading) return state.reading;
    clearTimeout(state.timer);
    state.reading = this.read(state).catch(() => {
      if (this.state !== state) return;
      this.send({ type: 'error', message: 'Die VCDS-Logdatei konnte nicht weiter gelesen werden. Bitte Dateizugriff prüfen.' });
      this.stop(false);
    }).finally(() => {
      state.reading = null;
      if (this.state === state) state.timer = setTimeout(() => { void this.poll(); }, 500);
    });
    return state.reading;
  }
  async read(state) {
    const info = await fs.stat(state.filename);
    if (this.state !== state) return;
    if (!info.isFile() || `${info.dev}:${info.ino}` !== state.identity || info.size > MAX_FILE || info.size < state.position) {
      this.send({ type: 'error', message: 'Die VCDS-Logdatei wurde ersetzt, geleert oder ist zu groß. Bitte neu auswählen und synchronisieren.' });
      this.stop(false); return;
    }
    // Drain the currently visible bytes. New writes are picked up by the next poll.
    while (state.position < info.size && this.state === state) {
      const handle = await fs.open(state.filename, 'r');
      let data;
      try {
        const buffer = Buffer.alloc(Math.min(CHUNK, info.size - state.position));
        const { bytesRead } = await handle.read(buffer, 0, buffer.length, state.position);
        if (!bytesRead) break;
        data = buffer.subarray(0, bytesRead);
      } finally { await handle.close(); }
      if (this.state !== state) return;
      if (!state.decoder) {
        let encoding = 'utf-8';
        if (data[0] === 0xff && data[1] === 0xfe) encoding = 'utf-16le';
        else if (data[0] === 0xfe && data[1] === 0xff) encoding = 'utf-16be';
        else {
          try { new TextDecoder('utf-8', { fatal: true }).decode(data, { stream: true }); }
          catch { encoding = 'windows-1252'; }
        }
        state.decoder = new TextDecoder(encoding);
        state.encoding = encoding;
      }
      state.position += data.length;
      const text = state.decoder.decode(data, { stream: true });
      this.send({ type: 'chunk', text, fileName: path.basename(state.filename), encoding: state.encoding, updatedAt: info.mtimeMs });
    }
  }
  async flush() { await this.poll(); await this.poll(); }
}

function registerVcds({ ipcMain, dialog, getWindow, isAppContents }) {
  const reader = new VcdsLogReader(event => {
    const window = getWindow();
    if (window && !window.isDestroyed()) window.webContents.send('lambda:vcds-data', event);
  });
  const requireSender = event => {
    const window = getWindow();
    if (!isAppContents(event.sender) || event.senderFrame !== window?.webContents.mainFrame) {
      throw new Error('Nicht erlaubter Dateizugriff');
    }
  };
  ipcMain.handle('lambda:vcds-choose', async event => {
    requireSender(event);
    const result = await dialog.showOpenDialog(getWindow(), {
      title: 'VCDS-Logdatei auswählen', filters: [{ name: 'VCDS-Messwerte', extensions: ['csv'] }],
      properties: ['openFile'],
    });
    if (result.canceled || result.filePaths.length !== 1) return { cancelled: true };
    await reader.start(result.filePaths[0]);
    return { fileName: path.basename(result.filePaths[0]) };
  });
  ipcMain.handle('lambda:vcds-stop', async event => { requireSender(event); await reader.flush(); reader.stop(); });
  ipcMain.handle('lambda:vcds-flush', async event => { requireSender(event); await reader.flush(); });
  return reader;
}
module.exports = { VcdsLogReader, registerVcds };
