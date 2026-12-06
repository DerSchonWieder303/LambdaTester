import { useEffect, useRef, useState } from 'react';
import { parseVcdsCsv, type VcdsChannel, type VcdsSample } from '../core/vcds';
import '../vcds.css';

export interface VcdsPanelProps {
  recording: boolean;
  onSamples: (samples: VcdsSample[], channels: VcdsChannel[]) => void;
}

interface PreviewValue { value: number | null; elapsedMs: number; observedAt: number }
interface LogState {
  connected: boolean;
  fileName: string;
  encoding: string;
  carry: string;
  header: string;
  seenData: boolean;
  channels: VcdsChannel[];
  previousTimes: Map<number, number>;
  latestElapsed: number | null;
  preview: Map<string, PreviewValue>;
  anchor: number | null;
  lastReadAt: number;
  lastValueAt: number;
  fileUpdatedAt: number;
  blocked: boolean;
  error: string;
  warnings: string[];
  count: number;
}
interface LogView extends Pick<LogState, 'connected' | 'fileName' | 'encoding' | 'channels' | 'latestElapsed'
  | 'anchor' | 'lastReadAt' | 'lastValueAt' | 'fileUpdatedAt' | 'blocked' | 'error' | 'warnings' | 'count'> {
  preview: Map<string, PreviewValue>;
}

const MAX_RECORD = 1024 * 1024;
const MAX_HEADER = 256 * 1024;
const STALE_MS = 3000;
const newHeader = /(?:^|[,;\t])\s*"?(?:TIME|STAMP|TIMESTAMP|TIME\s*STAMP|ZEIT|ZEIT\s*STAMP|ZEITSTEMPEL|ZEIT\s*MARKE)"?\s*(?=[,;\t]|\r?$)/im;
const rpmChannel = (channel: VcdsChannel) => /drehzahl|engine\s*speed|rpm/i.test(`${channel.label} ${channel.unit}`)
  || /^(?:1\/min|\/min)$/i.test(channel.unit);
const explain = (error: unknown) => error instanceof Error ? error.message : String(error);
const ageLabel = (age: number) => age < 1000 ? 'unter 1 s' : `${Math.floor(Math.max(0, age) / 1000)} s`;

export function createVcdsLogState(): LogState {
  return { connected: false, fileName: '', encoding: '', carry: '', header: '', seenData: false,
    channels: [], previousTimes: new Map(), latestElapsed: null, preview: new Map(), anchor: null,
    lastReadAt: 0, lastValueAt: 0, fileUpdatedAt: 0, blocked: false, error: '', warnings: [], count: 0 };
}
function snapshot(log: LogState): LogView {
  return { connected: log.connected, fileName: log.fileName, encoding: log.encoding, channels: [...log.channels],
    latestElapsed: log.latestElapsed, anchor: log.anchor, lastReadAt: log.lastReadAt, lastValueAt: log.lastValueAt,
    fileUpdatedAt: log.fileUpdatedAt, blocked: log.blocked, error: log.error, warnings: [...log.warnings],
    count: log.count, preview: new Map(log.preview) };
}

/** Hold the last CSV record, including quoted newlines, until its terminator arrives. */
export function completeVcdsRecords(text: string): { complete: string; carry: string } {
  let quoted = false, boundary = 0;
  for (let index = 0; index < text.length; index += 1) {
    if (text[index] === '"') {
      if (quoted && text[index + 1] === '"') index += 1;
      else quoted = !quoted;
    } else if (!quoted && (text[index] === '\n' || text[index] === '\r')) {
      if (text[index] === '\r' && text[index + 1] === '\n') index += 1;
      boundary = index + 1;
    }
  }
  return { complete: text.slice(0, boundary), carry: text.slice(boundary) };
}

function invalidate(log: LogState, message: string) {
  log.anchor = null;
  log.blocked = true;
  log.error = message;
}

/** Mutate only this bounded tail state; never retain or reparse the complete log. */
export function appendVcdsChunk(log: LogState, event: Extract<VcdsWireEvent, { type: 'chunk' }>): VcdsSample[] {
  const receivedAt = Date.now();
  log.connected = true;
  log.fileName = event.fileName;
  log.encoding = event.encoding;
  log.lastReadAt = receivedAt;
  log.fileUpdatedAt = Number.isFinite(event.updatedAt) && event.updatedAt > 0 ? Math.min(receivedAt, event.updatedAt) : receivedAt;
  if (log.blocked) return [];
  const records = completeVcdsRecords(log.carry + event.text);
  log.carry = records.carry;
  if (log.carry.length > MAX_RECORD) {
    log.carry = '';
    invalidate(log, 'Eine CSV-Zeile ist zu lang oder nicht abgeschlossen. Bitte ein neues VCDS-Log auswählen.');
    return [];
  }
  if (!records.complete) return [];
  const parsed = parseVcdsCsv(log.header + records.complete);
  const anchorBeforeChunk = log.anchor;
  const headerBeforeData = log.seenData && newHeader.test(parsed.headerText.slice(log.header.length));
  let invalidMessage = parsed.segmentCount > 1 || parsed.trailingHeaderAfterData || headerBeforeData
    ? 'Ein neuer VCDS-Kopfbereich oder zurückgesetzte Zeitwerte wurden erkannt. Bitte ein neues Log auswählen und synchronisieren.' : '';
  // Segment 0 is the valid prefix before an in-chunk reset. The parser sorts by
  // elapsed time, so filtering by segment must happen before considering clocks.
  const candidates = headerBeforeData ? [] : parsed.samples.filter(sample => !sample.segment);
  const accepted: VcdsSample[] = [];
  // One TIME group can lag another. Compare each clock only with its own last value.
  const channelMap = new Map(log.channels.map(channel => [channel.id, channel]));
  for (const channel of parsed.channels) channelMap.set(channel.id, channel);
  const previousTimes = new Map(log.previousTimes);
  for (const sample of candidates) {
    const groups = new Set(Object.keys(sample.values).map(id => channelMap.get(id)?.timeColumn).filter((value): value is number => value !== undefined));
    if ([...groups].some(group => {
      const previous = previousTimes.get(group);
      return previous !== undefined && sample.elapsedMs < previous;
    })) {
      invalidMessage = 'Die VCDS-Zeit wurde zurückgesetzt. Der Zeitabgleich ist ungültig. Bitte ein neues Log auswählen und synchronisieren.';
      break;
    }
    for (const group of groups) previousTimes.set(group, sample.elapsedMs);
    accepted.push(sample);
  }
  log.channels = [...channelMap.values()];
  log.warnings = parsed.warnings;
  if (!log.seenData) {
    log.header = parsed.headerText;
    if (log.header.length > MAX_HEADER) {
      log.header = '';
      invalidate(log, 'Kein eindeutiger VCDS-Kopfbereich innerhalb von 256 KiB erkannt. Bitte die VCDS-CSV-Datei prüfen.');
      return [];
    }
  }
  if (!accepted.length) {
    if (invalidMessage) invalidate(log, invalidMessage);
    return [];
  }
  log.seenData = true;
  log.previousTimes = previousTimes;
  let latestElapsed = log.latestElapsed ?? 0;
  for (const sample of accepted) latestElapsed = Math.max(latestElapsed, sample.elapsedMs);
  log.latestElapsed = latestElapsed;
  log.lastValueAt = receivedAt;
  log.count += accepted.length;
  for (const sample of accepted) {
    for (const [id, value] of Object.entries(sample.values)) {
      if (value === null && !log.preview.has(id)) continue;
      // These timestamps belong to the channel itself, never a later TIME group.
      log.preview.set(id, { value, elapsedMs: sample.elapsedMs,
        observedAt: Math.min(receivedAt, log.fileUpdatedAt) - Math.max(0, latestElapsed - sample.elapsedMs) });
    }
  }
  const mapped = anchorBeforeChunk === null ? [] : accepted.map(sample => ({ ...sample, timestamp: anchorBeforeChunk + sample.elapsedMs }));
  if (invalidMessage) invalidate(log, invalidMessage);
  return mapped;
}

export default function VcdsPanel({ recording, onSamples }: VcdsPanelProps) {
  const log = useRef<LogState>(createVcdsLogState());
  const callback = useRef(onSamples); callback.current = onSamples;
  const recordingRef = useRef(recording); recordingRef.current = recording;
  const pendingChoice = useRef<{ observed: boolean } | null>(null);
  const busyRef = useRef(false);
  const [view, setView] = useState<LogView>(() => snapshot(log.current));
  const [busy, setBusy] = useState(false);
  const [offset, setOffset] = useState('0');
  const [now, setNow] = useState(Date.now());
  const desktop = typeof window === 'undefined' ? undefined : window.lambdaDesktop;

  useEffect(() => {
    const api = window.lambdaDesktop;
    if (!api?.chooseVcdsLog || !api.onVcdsData) return;
    const unsubscribe = api.onVcdsData(event => {
      if (event.type !== 'stopped' && pendingChoice.current && !pendingChoice.current.observed) {
        pendingChoice.current.observed = true;
        log.current = createVcdsLogState();
      }
      const current = log.current;
      if (event.type === 'chunk') {
        try {
          const samples = appendVcdsChunk(current, event);
          // Keep this synchronous: flushVcdsLog must deliver samples before its acknowledgement.
          if (samples.length) callback.current(samples, [...current.channels]);
        } catch (error) {
          invalidate(current, `VCDS-Daten konnten nicht verarbeitet werden: ${explain(error)}`);
        }
      } else if (event.type === 'error') {
        current.connected = false;
        invalidate(current, event.message);
      } else {
        current.connected = false;
        current.anchor = null;
      }
      setView(snapshot(current));
    });
    const timer = window.setInterval(() => setNow(Date.now()), 500);
    return () => { unsubscribe(); window.clearInterval(timer); };
  }, []);

  if (!desktop?.chooseVcdsLog) return null;

  const valueAge = view.lastValueAt ? now - Math.min(view.lastValueAt, view.fileUpdatedAt || view.lastValueAt) : Infinity;
  const stale = valueAge > STALE_MS;
  const ready = view.connected && view.anchor !== null && !view.blocked;
  const offsetSeconds = Number(offset);
  const offsetValid = offset.trim() !== '' && Number.isFinite(offsetSeconds) && offsetSeconds >= -120 && offsetSeconds <= 120;
  const previewChannels = view.channels.filter(channel => view.preview.has(channel.id))
    .sort((a, b) => Number(rpmChannel(b)) - Number(rpmChannel(a))).slice(0, 6);
  const status = view.blocked ? 'Neues Log erforderlich' : !view.connected ? 'Nicht verbunden'
    : stale ? (view.latestElapsed === null ? 'Warte auf Messwerte' : 'Keine aktuellen Werte')
      : ready ? 'Zeit abgeglichen' : 'Zeitabgleich erforderlich';

  async function chooseLog() {
    if (busyRef.current || recordingRef.current || !desktop) return;
    busyRef.current = true; setBusy(true);
    const choice = { observed: false };
    try {
      // The old reader must not deliver chunks while the native file dialog is open.
      // Otherwise its next append could be mistaken for the newly selected file.
      if (log.current.connected) await desktop.stopVcdsLog();
      pendingChoice.current = choice;
      const result = await desktop.chooseVcdsLog();
      if (!result.cancelled && !choice.observed) {
        log.current = createVcdsLogState();
        log.current.connected = true;
        log.current.fileName = result.fileName ?? '';
      }
      setView(snapshot(log.current));
    } catch (error) {
      log.current.connected = false;
      invalidate(log.current, `Die VCDS-Datei konnte nicht geöffnet werden: ${explain(error)}`);
      setView(snapshot(log.current));
    } finally {
      if (pendingChoice.current === choice) pendingChoice.current = null;
      busyRef.current = false; setBusy(false);
    }
  }

  async function stopLog() {
    if (busyRef.current || recordingRef.current || !desktop) return;
    busyRef.current = true; setBusy(true);
    try { await desktop.stopVcdsLog(); }
    catch (error) {
      log.current.connected = false;
      invalidate(log.current, `Der VCDS-Dateizugriff konnte nicht beendet werden: ${explain(error)}`);
      setView(snapshot(log.current));
    } finally { busyRef.current = false; setBusy(false); }
  }

  function synchronize() {
    const current = log.current;
    const fresh = current.lastValueAt && Date.now() - Math.min(current.lastValueAt, current.fileUpdatedAt || current.lastValueAt) <= STALE_MS;
    if (recordingRef.current || busyRef.current || !current.connected || current.blocked || current.latestElapsed === null || !fresh || !offsetValid) return;
    current.anchor = Date.now() - current.latestElapsed + offsetSeconds * 1000;
    setView(snapshot(current));
  }

  return <section className="panel vcds-panel" aria-labelledby="vcds-title">
    <div className="vcds-heading"><div><span className="vcds-eyebrow">WINDOWS · CSV-LOG FOLGEN</span>
      <h2 id="vcds-title">VCDS parallel aufnehmen</h2></div>
      <span className={`vcds-status ${ready && !stale ? 'is-ready' : ''} ${view.blocked || (view.connected && stale) ? 'is-warning' : ''}`} role="status">{status}</span></div>
    <p className="vcds-intro">In VCDS die gewünschten Messwertblöcke oder erweiterten Messwerte wählen und die CSV-Aufzeichnung starten.
      Hier dieselbe Datei auswählen, die Zeit synchronisieren und danach die Lambda-Aufzeichnung starten.</p>
    <div className="vcds-file-row"><div className="vcds-file"><span>VCDS-Logdatei</span>
      <strong title={view.fileName || undefined}>{view.fileName || 'Noch keine Datei ausgewählt'}</strong>
      {view.fileName && <small>{view.encoding ? `${view.encoding.toUpperCase()} · ` : ''}{view.count.toLocaleString('de-DE')} Messwertgruppen gelesen</small>}</div>
      <div className="vcds-file-actions"><button type="button" className="secondary" disabled={recording || busy} onClick={() => void chooseLog()}>
        {busy ? 'Bitte warten …' : 'Datei auswählen'}</button>
        <button type="button" className="secondary" disabled={recording || busy || !view.connected} onClick={() => void stopLog()}>Verbindung beenden</button></div></div>
    <div className="vcds-sync-row"><label className="vcds-offset" htmlFor="vcds-offset">Manueller Versatz
      <span><input id="vcds-offset" type="number" min="-120" max="120" step="0.1" value={offset} disabled={recording || busy}
        aria-describedby="vcds-offset-note" aria-invalid={!offsetValid} onChange={event => {
          setOffset(event.target.value); log.current.anchor = null; setView(snapshot(log.current));
        }}/><span>Sekunden</span></span></label>
      <button type="button" className="primary" disabled={recording || busy || !view.connected || view.blocked || view.latestElapsed === null || stale || !offsetValid}
        onClick={synchronize}>Zeit synchronisieren</button>
      <p id="vcds-offset-note">−120 bis +120 s · Positiv verschiebt VCDS-Werte nach hinten.
        {ready && ' Zeitabgleich gesetzt; neue Werte werden mit der Lambda-Aufnahme gespeichert.'}</p></div>
    {recording && <p className={`vcds-recording-note ${!ready ? 'is-warning' : ''}`} role="status">{ready
      ? 'VCDS läuft parallel zur Aufnahme. Zeitabgleich und Dateiauswahl sind bis zum Aufnahmeende gesperrt.'
      : 'Die Lambda-Aufnahme läuft ohne synchronisierte VCDS-Daten. Für den Zeitabgleich zuerst die Aufnahme beenden.'}</p>}
    {view.error && <p className="vcds-message" role="alert">{view.error}</p>}
    {!view.error && view.warnings.length > 0 && <div className="vcds-parser-notes" role="status">{view.warnings.slice(0, 3).map(warning => <p key={warning}>{warning}</p>)}</div>}
    {previewChannels.length > 0 && <div className="vcds-values">{previewChannels.map(channel => {
      const reading = view.preview.get(channel.id)!;
      const age = Math.max(0, now - reading.observedAt);
      const old = age > STALE_MS || !view.connected || view.blocked;
      return <div key={channel.id} className={`vcds-value ${rpmChannel(channel) ? 'is-rpm' : ''} ${old ? 'is-stale' : ''}`}>
        <span title={channel.label}>{channel.label}</span>
        <strong>{reading.value === null ? '—' : reading.value.toLocaleString('de-DE', { maximumFractionDigits: rpmChannel(channel) ? 0 : 3 })}
          <small>{channel.unit}</small></strong>
        <em>{old ? 'Veraltet · ' : ''}vor {ageLabel(age)} · VCDS {(reading.elapsedMs / 1000).toLocaleString('de-DE', { maximumFractionDigits: 2 })} s</em>
      </div>;
    })}</div>}
    <div className="vcds-footer"><span className={view.connected && stale ? 'is-warning' : ''}>
      {view.lastReadAt ? `Zuletzt gelesen vor ${ageLabel(Math.max(0, now - view.lastReadAt))}` : 'Warte auf die erste CSV-Zeile'}
      {view.connected && stale && (view.lastValueAt ? ` · Keine neuen Messwerte seit ${ageLabel(valueAge)}` : ' · VCDS-Logging starten')}
      {view.channels.length > 6 && ` · Vorschau: bis zu 6 von ${view.channels.length} Kanälen`}</span>
      <p>VCDS schreibt ggf. verzögert; der Zeitabgleich ist eine Näherung. Versatz prüfen.</p></div>
  </section>;
}
