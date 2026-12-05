import { BleClient } from '@capacitor-community/bluetooth-le';

export const DEFAULT_SERVICE = '0000ffe0-0000-1000-8000-00805f9b34fb';
export const DEFAULT_CHARACTERISTIC = '0000ffe1-0000-1000-8000-00805f9b34fb';
export interface Transport { close(): Promise<void>; name: string }
export type Sink = (bytes: Uint8Array) => void;
export type Lost = (message: string) => void;
export function normalizeUuid(value: string) {
  const clean = value.trim().toLowerCase();
  if (/^[0-9a-f]{4}$/.test(clean)) return `0000${clean}-0000-1000-8000-00805f9b34fb`;
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(clean)) throw new Error('Ungültige Bluetooth-UUID');
  return clean;
}
export async function openBle(serviceValue: string, characteristicValue: string, sink: Sink, lost: Lost): Promise<Transport> {
  const service = normalizeUuid(serviceValue);
  const characteristic = normalizeUuid(characteristicValue);
  await BleClient.initialize({ androidNeverForLocation: true });
  const device = await BleClient.requestDevice({ optionalServices: [service] });
  let closed = false;
  let opened = false;
  let cleanup: Promise<void> | undefined;
  try {
    await BleClient.connect(device.deviceId, () => {
      if (closed) return;
      closed = true;
      if (opened) lost('Bluetooth-Verbindung unterbrochen');
    });
    if (closed) throw new Error('Bluetooth-Verbindung während des Verbindens unterbrochen');
    await BleClient.startNotifications(device.deviceId, service, characteristic, value => {
      if (!closed) sink(new Uint8Array(value.buffer, value.byteOffset, value.byteLength).slice());
    });
    if (closed) throw new Error('Bluetooth-Verbindung während des Verbindens unterbrochen');
    opened = true;
  } catch (error) {
    closed = true;
    await BleClient.disconnect(device.deviceId).catch(() => undefined);
    throw error;
  }
  return {
    name: `Bluetooth · ${device.name ?? 'HM-10'}`,
    close() {
      closed = true;
      return cleanup ??= (async () => {
        try { await BleClient.stopNotifications(device.deviceId, service, characteristic); }
        finally { await BleClient.disconnect(device.deviceId); }
      })();
    }
  };
}
export async function usbPorts(): Promise<{ path: string; name: string }[]> {
  const response = await fetch('/api/ports');
  if (!response.ok) throw new Error('USB-Dienst nicht verfügbar. App mit Start-LambdaPro.cmd starten.');
  return (await response.json()).ports;
}
export function openUsb(port: string, sink: Sink, lost: Lost): Promise<Transport> {
  return new Promise((resolve, reject) => {
    const socket = new WebSocket(`${location.protocol === 'https:' ? 'wss:' : 'ws:'}//${location.host}/usb`);
    let closed = false;
    let ready = false;
    const fail = (message: string) => {
      if (closed) return;
      closed = true; clearTimeout(timer);
      if (ready) lost(message); else reject(new Error(message));
      socket.close();
    };
    const timer = setTimeout(() => fail('USB-Verbindung hat nicht geantwortet'), 15000);
    socket.onopen = () => {
      if (closed) return;
      try { socket.send(JSON.stringify({ type: 'open', port })); }
      catch { fail('USB-Dienst nicht erreichbar'); }
    };
    socket.onmessage = event => {
      if (closed) return;
      try {
      if (typeof event.data !== 'string') throw new Error('Ungültige USB-Nachricht');
      const message = JSON.parse(event.data);
      if (!message || typeof message.type !== 'string') throw new Error('Ungültige USB-Nachricht');
      if (message.type === 'connected' && !ready) {
        ready = true; clearTimeout(timer);
        resolve({ name: `USB · ${port}`, async close() {
          if (closed) return;
          closed = true;
          try { if (socket.readyState === WebSocket.OPEN) socket.send(JSON.stringify({ type: 'close' })); }
          finally { socket.close(); }
        } });
      } else if (message.type === 'data' && ready) {
        if (typeof message.base64 !== 'string') throw new Error('Ungültige USB-Nachricht');
        sink(Uint8Array.from(atob(message.base64), c => c.charCodeAt(0)));
      } else if (message.type === 'error') {
        fail(typeof message.message === 'string' ? message.message : 'USB-Dienst meldet einen Fehler');
      } else if (message.type === 'disconnected') {
        fail('USB-Verbindung geschlossen');
      }
      } catch { fail('Ungültige Nachricht vom USB-Dienst'); }
    };
    socket.onerror = () => fail('USB-Dienst nicht erreichbar');
    socket.onclose = () => {
      clearTimeout(timer);
      if (closed) return;
      closed = true;
      if (!ready) reject(new Error('USB-Dienst hat die Verbindung geschlossen'));
      else lost('USB-Verbindung unterbrochen');
    };
  });
}
export function openDemo(sink: Sink): Transport {
  const started = Date.now();
  let closed = false;
  const timer = setInterval(() => {
    if (closed) return;
    const time = (Date.now() - started) / 1000;
    const lambda = (0.99 + 0.13 * Math.sin(time / 4) + 0.025 * Math.sin(time * 2)).toFixed(3);
    sink(new TextEncoder().encode(`\tVBattery[V]: 12.60\t\tO2: 1.20\t  Lambda: ${lambda}\t\tStateTx: Measuring\tDiagnosis: No failure, Diagnosis OK\n\r`));
  }, 333);
  return { name: 'Demo · simulierte Werte', async close() { closed = true; clearInterval(timer); } };
}
