'use strict';

const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('lambdaDesktop', {
  distribution: process.argv.includes('--lambda-portable') ? 'portable' : 'setup',
  chooseVcdsLog() { return ipcRenderer.invoke('lambda:vcds-choose'); },
  stopVcdsLog() { return ipcRenderer.invoke('lambda:vcds-stop'); },
  flushVcdsLog() { return ipcRenderer.invoke('lambda:vcds-flush'); },
  onVcdsData(listener) {
    if (typeof listener !== 'function') throw new TypeError('A VCDS listener is required.');
    const handler = (_event, value) => {
      if (value && ['chunk', 'error', 'stopped'].includes(value.type)) listener(value);
    };
    ipcRenderer.on('lambda:vcds-data', handler);
    return () => ipcRenderer.removeListener('lambda:vcds-data', handler);
  },
  onBeforeClose(listener) {
    if (typeof listener !== 'function') throw new TypeError('A close listener is required.');
    let active = true;
    let pending;
    const handler = (_event, token) => {
      if (!active || typeof token !== 'string' || token.length > 128 || pending) return;
      pending = token;
      void (async () => {
        try { await listener(); }
        catch (error) { console.error('Unable to complete app cleanup:', error); }
        finally {
          try { ipcRenderer.send('lambda:desktop-close-ready', token); } catch {}
        }
      })();
    };
    ipcRenderer.on('lambda:desktop-before-close', handler);
    return () => {
      if (!active) return;
      active = false;
      ipcRenderer.removeListener('lambda:desktop-before-close', handler);
    };
  },
});
