import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { IDBFactory, IDBObjectStore as FakeObjectStore } from 'fake-indexeddb';
import type { Sample } from '../src/core/telemetry';
import type { Session } from '../src/storage';

const ble = vi.hoisted(() => ({
  initialize: vi.fn(), requestDevice: vi.fn(), connect: vi.fn(), startNotifications: vi.fn(),
  stopNotifications: vi.fn(), disconnect: vi.fn(),
}));
vi.mock('@capacitor-community/bluetooth-le', () => ({ BleClient: ble }));
import { openBle, openUsb } from '../src/transports';

class Socket {
  static OPEN = 1;
  static instances: Socket[] = [];
  readyState = 0;
  onopen: (() => void) | null = null;
  onclose: (() => void) | null = null;
  onerror: (() => void) | null = null;
  onmessage: ((event: { data: unknown }) => void) | null = null;
  send = vi.fn();
  close = vi.fn(() => { this.readyState = 3; this.onclose?.(); });
  constructor(_url: string) { Socket.instances.push(this); }
  open() { this.readyState = 1; this.onopen?.(); }
  message(value: unknown) { this.onmessage?.({ data: JSON.stringify(value) }); }
}

describe('transport lifetime races', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    Object.values(ble).forEach(mock => mock.mockReset().mockResolvedValue(undefined));
    ble.requestDevice.mockResolvedValue({ deviceId: 'shield', name: 'HM-10' });
    Socket.instances = [];
    vi.stubGlobal('WebSocket', Socket);
    vi.stubGlobal('location', { protocol: 'http:', host: 'localhost:5173' });
  });
  afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });

  it('rejects BLE disconnection during connect without returning a connected transport', async () => {
    ble.connect.mockImplementation(async (_id: string, disconnected: () => void) => disconnected());
    const lost = vi.fn();
    await expect(openBle('ffe0', 'ffe1', vi.fn(), lost)).rejects.toThrow('während des Verbindens');
    expect(ble.startNotifications).not.toHaveBeenCalled();
    expect(ble.disconnect).toHaveBeenCalledOnce();
    expect(lost).not.toHaveBeenCalled();
  });

  it('rejects BLE disconnection while subscribing to notifications', async () => {
    let disconnected = () => {};
    ble.connect.mockImplementation(async (_id: string, callback: () => void) => { disconnected = callback; });
    ble.startNotifications.mockImplementation(async () => disconnected());
    await expect(openBle('ffe0', 'ffe1', vi.fn(), vi.fn())).rejects.toThrow('während des Verbindens');
    expect(ble.disconnect).toHaveBeenCalledOnce();
  });

  it('suppresses late BLE notifications and makes close idempotent', async () => {
    let notify = (_value: DataView) => {};
    let disconnected = () => {};
    ble.connect.mockImplementation(async (_id: string, callback: () => void) => { disconnected = callback; });
    ble.startNotifications.mockImplementation(async (_id: string, _service: string, _characteristic: string, callback: (v: DataView) => void) => { notify = callback; });
    const sink = vi.fn(); const lost = vi.fn();
    const connection = await openBle('ffe0', 'ffe1', sink, lost);
    const buffer = new Uint8Array([0, 65, 66, 0]);
    notify(new DataView(buffer.buffer, 1, 2));
    expect(sink.mock.calls[0][0]).toEqual(new Uint8Array([65, 66]));
    buffer[1] = 90;
    expect(sink.mock.calls[0][0][0]).toBe(65);
    await Promise.all([connection.close(), connection.close()]);
    notify(new DataView(buffer.buffer)); disconnected();
    expect(sink).toHaveBeenCalledOnce();
    expect(lost).not.toHaveBeenCalled();
    expect(ble.stopNotifications).toHaveBeenCalledOnce();
    expect(ble.disconnect).toHaveBeenCalledOnce();
  });

  it('reports an unexpected BLE disconnect once and drops subsequent data', async () => {
    let notify = (_value: DataView) => {}; let disconnected = () => {};
    ble.connect.mockImplementation(async (_id: string, callback: () => void) => { disconnected = callback; });
    ble.startNotifications.mockImplementation(async (_id: string, _service: string, _characteristic: string, callback: (v: DataView) => void) => { notify = callback; });
    const lost = vi.fn(); const sink = vi.fn();
    await openBle('ffe0', 'ffe1', sink, lost);
    disconnected(); disconnected(); notify(new DataView(new ArrayBuffer(1)));
    expect(lost).toHaveBeenCalledOnce(); expect(sink).not.toHaveBeenCalled();
  });

  it('does not allow a late USB connected event to revive a timed-out connection', async () => {
    const sink = vi.fn(); const lost = vi.fn();
    const pending = openUsb('COM8', sink, lost);
    const rejected = expect(pending).rejects.toThrow('nicht geantwortet');
    await vi.advanceTimersByTimeAsync(15001);
    await rejected;
    Socket.instances[0].message({ type: 'connected' });
    Socket.instances[0].message({ type: 'data', base64: 'QQ==' });
    expect(sink).not.toHaveBeenCalled(); expect(lost).not.toHaveBeenCalled();
  });

  it('reports malformed USB messages instead of throwing from the event callback', async () => {
    const lost = vi.fn(); const sink = vi.fn();
    const pending = openUsb('COM8', sink, lost);
    const socket = Socket.instances[0]; socket.open(); socket.message({ type: 'connected' });
    await pending;
    expect(() => socket.onmessage?.({ data: '{' })).not.toThrow();
    socket.message({ type: 'data', base64: 'QQ==' });
    expect(lost).toHaveBeenCalledOnce(); expect(sink).not.toHaveBeenCalled();
  });

  it('closes USB even if its final send fails and ignores queued data after close', async () => {
    const sink = vi.fn(); const lost = vi.fn();
    const pending = openUsb('COM8', sink, lost);
    const socket = Socket.instances[0]; socket.open(); socket.message({ type: 'connected' });
    const connection = await pending;
    socket.send.mockImplementation(() => { throw new Error('socket gone'); });
    await expect(connection.close()).rejects.toThrow('socket gone');
    socket.message({ type: 'data', base64: 'QQ==' });
    expect(socket.close).toHaveBeenCalledOnce();
    expect(sink).not.toHaveBeenCalled(); expect(lost).not.toHaveBeenCalled();
  });
});

const initialSession = (): Session => ({
  id: 'recording', startedAt: 1000, endedAt: null, source: 'Demo · simulierte Werte', stoich: 14.7,
  count: 0, validCount: 0, min: null, max: null, average: null, reason: 'Offen',
});
const measurement = (lambda = 1, valid = true): Sample => ({
  timestamp: 2000, battery: 12.5, oxygen: 1, lambda, state: 'Measuring',
  diagnosis: 'No failure, Diagnosis OK', valid, raw: '',
});

describe('atomic recording storage', () => {
  let storage: typeof import('../src/storage');
  beforeEach(async () => {
    vi.resetModules(); vi.stubGlobal('indexedDB', new IDBFactory());
    storage = await import('../src/storage');
    await storage.saveSession(initialSession());
  });
  afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); });

  it('recovers committed counts and statistics after a reload without a normal Stop', async () => {
    await storage.saveSample('recording', measurement(0.8));
    await storage.saveSample('recording', measurement(1.2));
    await storage.saveSample('recording', measurement(9, false));
    vi.resetModules();
    const reloaded = await import('../src/storage');
    const [session] = await reloaded.listSessions();
    expect(session).toMatchObject({ endedAt: null, count: 3, validCount: 2, min: 0.8, max: 1.2, average: 1 });
    expect(await reloaded.readSamples('recording')).toHaveLength(3);
  });

  it('serializes competing writes without losing metadata increments', async () => {
    await Promise.all([storage.saveSample('recording', measurement(0.8)), storage.saveSample('recording', measurement(1)), storage.saveSample('recording', measurement(1.2))]);
    expect((await storage.listSessions())[0]).toMatchObject({ count: 3, validCount: 3, average: 1 });
  });

  it('rolls back both the sample and metadata when the session update fails', async () => {
    await storage.saveSample('recording', measurement());
    const original = FakeObjectStore.prototype.put;
    const put = vi.spyOn(FakeObjectStore.prototype, 'put').mockImplementation(function (value, key) {
      if (this.name === 'sessions') throw new DOMException('Quota exhausted', 'QuotaExceededError');
      return key === undefined ? original.call(this, value) : original.call(this, value, key);
    });
    await expect(storage.saveSample('recording', measurement(1.5))).rejects.toThrow('Quota exhausted');
    put.mockRestore();
    expect(await storage.readSamples('recording')).toHaveLength(1);
    expect((await storage.listSessions())[0]).toMatchObject({ count: 1, validCount: 1, min: 1, max: 1 });
  });

  it('finalizes the committed count once and rejects samples after Stop', async () => {
    await storage.saveSample('recording', measurement());
    expect(await storage.finishSession('recording', 3000, 'Beendet')).toMatchObject({ count: 1, endedAt: 3000, reason: 'Beendet' });
    expect(await storage.finishSession('recording', 4000, 'Später')).toMatchObject({ endedAt: 3000, reason: 'Beendet' });
    await expect(storage.saveSample('recording', measurement())).rejects.toThrow('bereits beendet');
    expect(await storage.readSamples('recording')).toHaveLength(1);
  });

  it('keeps writes to different recordings isolated when the old recording stops', async () => {
    await storage.saveSession({ ...initialSession(), id: 'new' });
    await Promise.all([storage.finishSession('recording', 3000, 'Beendet'), storage.saveSample('new', measurement())]);
    const sessions = await storage.listSessions();
    expect(sessions.find(s => s.id === 'new')).toMatchObject({ count: 1, endedAt: null });
    expect(sessions.find(s => s.id === 'recording')).toMatchObject({ count: 0, endedAt: 3000 });
  });
});
