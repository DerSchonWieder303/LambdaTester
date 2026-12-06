'use strict';

(() => {
  const chooser = window.bluetoothChooser;
  const list = document.getElementById('device-list');
  const empty = document.getElementById('empty-state');
  const status = document.getElementById('status-text');
  const dot = document.getElementById('scan-dot');
  const cancel = document.getElementById('cancel');
  const rows = new Map();
  let pendingDevice = null;
  let cancelled = false;
  let lastDevicesFingerprint = '';
  let unsubscribe = () => {};

  function displayName(device) {
    const name = typeof device.deviceName === 'string' ? device.deviceName.trim() : '';
    // Some Bluetooth implementations use the device address as the fallback name.
    const address = /^(?:[0-9a-f]{2}[:-]){5}[0-9a-f]{2}$/i.test(name) || /^[0-9a-f]{12}$/i.test(name);
    return name && name !== device.deviceId && !address ? name : 'Unbekanntes Gerät';
  }

  function setPending(id) {
    pendingDevice = id;
    for (const row of rows.values()) row.button.disabled = id !== null || cancelled;
  }

  function choose(id) {
    if (cancelled || pendingDevice !== null || !rows.has(id)) return;
    setPending(id);
    status.textContent = 'Gerät wird ausgewählt …';
    dot.classList.add('stopped');
    try { chooser.choose(id); }
    catch {
      setPending(null);
      status.textContent = 'Auswahl fehlgeschlagen. Bitte erneut versuchen.';
      dot.classList.remove('stopped');
    }
  }

  function close() {
    if (cancelled) return;
    cancelled = true;
    setPending(null);
    cancel.disabled = true;
    status.textContent = 'Bluetooth-Auswahl wird geschlossen …';
    dot.classList.add('stopped');
    if (chooser && typeof chooser.cancel === 'function') chooser.cancel();
    else window.close();
  }

  function render(input) {
    if (cancelled) return;
    const devices = Array.isArray(input) ? input.filter(device => device && typeof device.deviceId === 'string' && device.deviceId.length > 0) : [];
    const fingerprint = JSON.stringify(devices.map(device => [device.deviceId, typeof device.deviceName === 'string' ? device.deviceName : '']));
    if (fingerprint === lastDevicesFingerprint) return;
    lastDevicesFingerprint = fingerprint;
    const seen = new Set();
    const focused = [...rows.entries()].find(([, row]) => row.button === document.activeElement)?.[0];
    for (const device of devices) {
      const id = device.deviceId;
      if (seen.has(id)) continue;
      seen.add(id);
      const name = displayName(device);
      let row = rows.get(id);
      if (!row) {
        const element = document.createElement('li'); element.className = 'device';
        const symbol = document.createElement('span'); symbol.className = 'device-symbol'; symbol.textContent = '⌁'; symbol.setAttribute('aria-hidden', 'true');
        const label = document.createElement('div'); label.className = 'device-name';
        const title = document.createElement('span');
        const detail = document.createElement('small'); detail.textContent = 'Bluetooth-Gerät';
        label.append(title, detail);
        const button = document.createElement('button'); button.className = 'choose'; button.type = 'button'; button.textContent = 'Wählen';
        button.addEventListener('click', () => choose(id));
        element.append(symbol, label, button);
        row = { element, title, button }; rows.set(id, row);
      }
      row.title.textContent = name;
      row.button.setAttribute('aria-label', `${name} wählen`);
      row.button.disabled = pendingDevice !== null;
      list.append(row.element);
    }
    for (const [id, row] of rows) {
      if (!seen.has(id)) { row.element.remove(); rows.delete(id); }
    }
    if (pendingDevice !== null && !seen.has(pendingDevice)) {
      setPending(null); dot.classList.remove('stopped');
    }
    empty.hidden = rows.size > 0;
    if (pendingDevice === null) status.textContent = rows.size === 0 ? 'Suche nach Geräten …' : `${rows.size} ${rows.size === 1 ? 'Gerät gefunden' : 'Geräte gefunden'} · Suche läuft weiter`;
    if (focused && rows.has(focused)) rows.get(focused).button.focus({ preventScroll: true });
  }

  cancel.addEventListener('click', close);
  document.addEventListener('keydown', event => { if (event.key === 'Escape') { event.preventDefault(); close(); } });
  window.addEventListener('beforeunload', () => unsubscribe(), { once: true });
  if (chooser && typeof chooser.onDevices === 'function' && typeof chooser.choose === 'function' && typeof chooser.cancel === 'function') {
    unsubscribe = chooser.onDevices(render);
  } else {
    dot.classList.add('stopped');
    status.textContent = 'Bluetooth-Auswahl ist nicht verfügbar.';
    document.getElementById('empty-title').textContent = 'Fenster erneut öffnen';
    document.getElementById('empty-description').textContent = 'Schließe dieses Fenster und starte die Bluetooth-Verbindung erneut.';
  }
})();
