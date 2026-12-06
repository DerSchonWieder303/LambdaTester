import type { Sample } from './core/telemetry';
import type { VcdsChannel, VcdsSample } from './core/vcds';

export interface Session {
  id: string; startedAt: number; endedAt: number | null; source: string;
  stoich: number; count: number; validCount: number; min: number | null;
  max: number | null; average: number | null; reason: string;
  vcdsChannels?: VcdsChannel[]; vcdsCount?: number;
}
let database: Promise<IDBDatabase> | undefined;
function db() {
  if (database) return database;
  const opening = new Promise<IDBDatabase>((resolve, reject) => {
    const request = indexedDB.open('lambda-pro', 1);
    let blocked = false;
    request.onupgradeneeded = () => {
      request.result.createObjectStore('sessions', { keyPath: 'id' });
      const samples = request.result.createObjectStore('samples', { autoIncrement: true });
      samples.createIndex('session', 'session');
    };
    request.onsuccess = () => {
      const connection = request.result;
      if (blocked) { connection.close(); return; }
      connection.onversionchange = () => { connection.close(); if (database === opening) database = undefined; };
      connection.onclose = () => { if (database === opening) database = undefined; };
      resolve(connection);
    };
    request.onerror = () => reject(request.error ?? new Error('Messspeicher konnte nicht geöffnet werden'));
    request.onblocked = () => { blocked = true; reject(new Error('Messspeicher blockiert. Andere Lambda-Pro-Fenster schließen.')); };
  });
  database = opening;
  void opening.catch(() => { if (database === opening) database = undefined; });
  return opening;
}
async function transaction<T>(stores: string[], mode: IDBTransactionMode, operation: (tx: IDBTransaction, done: (value: T) => void, abort: (error: unknown) => void) => void): Promise<T> {
  const connection = await db();
  return new Promise<T>((resolve, reject) => {
    const tx = connection.transaction(stores, mode);
    let result: T;
    let failure: unknown;
    tx.oncomplete = () => resolve(result);
    tx.onerror = () => reject(failure ?? tx.error ?? new Error('Speichern fehlgeschlagen'));
    tx.onabort = () => reject(failure ?? tx.error ?? new Error('Speichern abgebrochen'));
    const abort = (error: unknown) => { failure = error; tx.abort(); };
    try { operation(tx, value => { result = value; }, abort); }
    catch (error) { abort(error); }
  });
}
export const saveSession = (session: Session) => transaction<void>(['sessions'], 'readwrite', tx => { tx.objectStore('sessions').put(session); });

/** Commits each sample and its session metadata together, including during an unfinished recording. */
export function saveSample(id: string, sample: Sample): Promise<Session> {
  return transaction<Session>(['sessions', 'samples'], 'readwrite', (tx, done, abort) => {
    const sessions = tx.objectStore('sessions');
    const request = sessions.get(id);
    request.onsuccess = () => {
      try {
      const current = request.result as Session | undefined;
      if (!current || current.endedAt !== null) { abort(new Error('Aufzeichnung fehlt oder ist bereits beendet')); return; }
      const updated = { ...current, count: current.count + 1 };
      if (sample.valid && sample.lambda !== null && Number.isFinite(sample.lambda) && sample.lambda > 0) {
        updated.validCount++;
        updated.min = Math.min(current.min ?? sample.lambda, sample.lambda);
        updated.max = Math.max(current.max ?? sample.lambda, sample.lambda);
        updated.average = (current.average ?? 0) + (sample.lambda - (current.average ?? 0)) / updated.validCount;
      }
      tx.objectStore('samples').add({ session: id, sample });
      sessions.put(updated);
      done(updated);
      } catch (error) { abort(error); }
    };
  });
}

/** Finalizes the committed metadata, without replacing it with potentially stale UI counts. */
export function finishSession(id: string, endedAt: number, reason: string): Promise<Session> {
  return transaction<Session>(['sessions'], 'readwrite', (tx, done, abort) => {
    const store = tx.objectStore('sessions');
    const request = store.get(id);
    request.onsuccess = () => {
      try {
      const current = request.result as Session | undefined;
      if (!current) { abort(new Error('Aufzeichnung fehlt')); return; }
      const updated = current.endedAt === null ? { ...current, endedAt, reason } : current;
      store.put(updated); done(updated);
      } catch (error) { abort(error); }
    };
  });
}
export const listSessions = () => transaction<Session[]>(['sessions'], 'readonly', (tx, done) => {
  const request = tx.objectStore('sessions').getAll();
  request.onsuccess = () => done((request.result as Session[]).sort((a, b) => b.startedAt - a.startedAt));
});
export const readSamples = (id: string) => transaction<Sample[]>(['samples'], 'readonly', (tx, done) => {
  const request = tx.objectStore('samples').index('session').getAll(id);
  request.onsuccess = () => done(request.result.filter(row => row.sample).map(row => row.sample));
});

/** Additional VCDS rows use the existing indexed store, leaving old records intact. */
export function saveVcdsSamples(id: string, samples: VcdsSample[], channels: VcdsChannel[]): Promise<Session> {
  return transaction<Session>(['sessions', 'samples'], 'readwrite', (tx, done, abort) => {
    const sessions = tx.objectStore('sessions');
    const request = sessions.get(id);
    request.onsuccess = () => {
      try {
        const current = request.result as Session | undefined;
        if (!current || current.endedAt !== null) { abort(new Error('Aufzeichnung fehlt oder ist bereits beendet')); return; }
        if (samples.some(sample => !Number.isFinite(sample.timestamp) || !Number.isFinite(sample.elapsedMs))) {
          abort(new Error('Ungültiger VCDS-Zeitstempel')); return;
        }
        const known = new Map((current.vcdsChannels ?? []).map(channel => [channel.id, channel]));
        channels.forEach(channel => known.set(channel.id, channel));
        const updated = { ...current, vcdsChannels: [...known.values()], vcdsCount: (current.vcdsCount ?? 0) + samples.length };
        for (const vcds of samples) tx.objectStore('samples').add({ session: id, vcds });
        sessions.put(updated); done(updated);
      } catch (error) { abort(error); }
    };
  });
}
export const readVcdsSamples = (id: string) => transaction<VcdsSample[]>(['samples'], 'readonly', (tx, done) => {
  const request = tx.objectStore('samples').index('session').getAll(id);
  request.onsuccess = () => done(request.result.filter(row => row.vcds).map(row => row.vcds)
    .sort((a, b) => a.timestamp - b.timestamp));
});
