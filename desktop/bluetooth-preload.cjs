'use strict';

const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('bluetoothChooser', {
  onDevices(listener) {
    if (typeof listener !== 'function') throw new TypeError('Ein Geräte-Listener wird benötigt.');
    const handler = (_event, input) => {
      const devices = Array.isArray(input) ? input.filter(device => device
        && typeof device.deviceId === 'string' && device.deviceId.length > 0
        && device.deviceId.length <= 2048).map(device => ({
          deviceId: device.deviceId,
          deviceName: typeof device.deviceName === 'string' ? device.deviceName.slice(0, 512) : '',
        })) : [];
      listener(devices);
    };
    ipcRenderer.on('lambda:bluetooth-devices', handler);
    let active = true;
    return () => {
      if (!active) return;
      active = false;
      ipcRenderer.removeListener('lambda:bluetooth-devices', handler);
    };
  },
  choose(deviceId) {
    if (typeof deviceId !== 'string' || deviceId.length === 0 || deviceId.length > 2048) return;
    ipcRenderer.send('lambda:bluetooth-select', deviceId);
  },
  cancel() {
    ipcRenderer.send('lambda:bluetooth-cancel');
  },
});
