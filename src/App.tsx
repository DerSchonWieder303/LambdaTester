import { useEffect, useRef, useState } from 'react';
import { Capacitor } from '@capacitor/core';
import { App as NativeApp } from '@capacitor/app';
import { Directory, Encoding, Filesystem } from '@capacitor/filesystem';
import { Share } from '@capacitor/share';
import { TelemetryParser, exportCsv, statistics, type Sample } from './core/telemetry';
import { DEFAULT_CHARACTERISTIC, DEFAULT_SERVICE, openBle, openDemo, openUsb, usbPorts, type Transport } from './transports';
import { finishSession, listSessions, readSamples, readVcdsSamples, saveSample, saveSession, saveVcdsSamples, type Session } from './storage';
import LiveDisplay, { DisplayModeTabs, readDisplayMode, type DisplayMode } from './components/LiveDisplay';
import RecordingReview from './components/RecordingReview';
import UpdatePanel from './components/UpdatePanel';
import VcdsPanel from './components/VcdsPanel';
import type { VcdsChannel, VcdsSample } from './core/vcds';
import { exportCombinedCsv } from './core/combined-csv';
import { APP_VERSION } from './version';
import './views.css';
import './device-telemetry.css';

const number = (value: number | null | undefined, digits = 2) => value == null ? '—' : value.toLocaleString('de-DE', { minimumFractionDigits: digits, maximumFractionDigits: digits });
const time = (ms: number) => `${Math.floor(ms / 60000).toString().padStart(2, '0')}:${Math.floor(ms / 1000 % 60).toString().padStart(2, '0')}`;
const explain = (error: unknown) => error instanceof Error ? error.message : String(error);
const readSetting = (key: string) => { try { return localStorage.getItem(key); } catch { return null; } };
interface RecordingRun { session: Session; queue: Promise<Session>; stopped: boolean; failed: boolean; finished?: Promise<void> }

function Chart({ samples, now }: { samples: Sample[]; now: number }) {
  const recent = samples.filter(sample => sample.timestamp >= now - 60000);
  const values = recent.filter(s => s.valid && s.lambda != null).map(s => s.lambda!);
  const low = Math.min(0.7, ...values) - 0.05;
  const high = Math.max(1.3, ...values) + 0.05;
  const y = (v: number) => 164 - (v - low) / (high - low) * 144;
  let path = ''; let previous = 0;
  for (const sample of recent) {
    if (!sample.valid || sample.lambda == null) { previous = 0; continue; }
    const x = 48 + (sample.timestamp - (now - 60000)) / 60000 * 720;
    path += `${!previous || sample.timestamp - previous > 3000 ? 'M' : 'L'}${x.toFixed(1)},${y(sample.lambda).toFixed(1)} `;
    previous = sample.timestamp;
  }
  return <svg className="chart" viewBox="0 0 800 200" role="img" aria-label="Lambda-Verlauf der letzten 60 Sekunden">
    {[low, 1, high].map((v, i) => <g key={i}><line x1="48" x2="768" y1={y(v)} y2={y(v)} className={v === 1 ? 'reference' : 'grid-line'} /><text x="3" y={y(v) + 4}>{number(v)}</text></g>)}
    <path d={path} fill="none" className="signal" />
    <text x="48" y="193">−60 s</text><text x="740" y="193">Jetzt</text>
  </svg>;
}

export default function App() {
  const parser = useRef(new TelemetryParser());
  const transport = useRef<Transport | null>(null);
  const recording = useRef<RecordingRun | null>(null);
  const starting = useRef(false);
  const startGeneration = useRef(0);
  const connectionGeneration = useRef(0);
  const busyRef = useRef(false);
  const desktopClosing = useRef(false);
  const inFlight = useRef(new Set<Promise<void>>());
  const finishing = useRef(new Set<Promise<void>>());
  const latestRef = useRef<Sample | null>(null);
  const lastArrival = useRef(0);
  const gap = useRef(false);
  const [now, setNow] = useState(Date.now());
  const [latest, setLatest] = useState<Sample | null>(null);
  const [points, setPoints] = useState<Sample[]>([]);
  const [displayMode, setDisplayMode] = useState<DisplayMode>(readDisplayMode);
  const [connection, setConnection] = useState('Nicht verbunden');
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  const [active, setActive] = useState<Session | null>(null);
  const [recordingBusy, setRecordingBusy] = useState(false);
  const [sessions, setSessions] = useState<Session[]>([]);
  const [reviewSession, setReviewSession] = useState<Session | null>(null);
  const [rejected, setRejected] = useState(0);
  const [ports, setPorts] = useState<{ path: string; name: string }[]>([]);
  const [port, setPort] = useState('COM8');
  const [stoich, setStoich] = useState(() => {
    const stored = Number(readSetting('lambda-stoich'));
    return stored >= 5 && stored <= 25 ? stored : 14.7;
  });
  const [service, setService] = useState(readSetting('lambda-service') || DEFAULT_SERVICE);
  const [characteristic, setCharacteristic] = useState(readSetting('lambda-characteristic') || DEFAULT_CHARACTERISTIC);
  const native = Capacitor.isNativePlatform();
  const connected = connection !== 'Nicht verbunden';
  const stale = !latest || now - latest.timestamp > 3000;
  const ready = connected && !stale && !!latest?.valid;
  const demo = connection.startsWith('Demo');

  const refresh = () => listSessions().then(setSessions).catch(error => setMessage(`Messspeicher: ${explain(error)}`));
  function beginOperation() {
    let complete!: () => void;
    const task = new Promise<void>(resolve => { complete = resolve; });
    inFlight.current.add(task);
    return () => { inFlight.current.delete(task); complete(); };
  }
  useEffect(() => { void refresh(); }, []);
  useEffect(() => { try { localStorage.setItem('lambda-display-mode', displayMode); } catch { /* Display preference is optional. */ } }, [displayMode]);
  useEffect(() => { try { localStorage.setItem('lambda-stoich', String(stoich)); } catch (error) { setMessage(`Einstellungen konnten nicht gespeichert werden: ${explain(error)}`); } }, [stoich]);
  useEffect(() => { try { localStorage.setItem('lambda-service', service); localStorage.setItem('lambda-characteristic', characteristic); } catch (error) { setMessage(`Einstellungen konnten nicht gespeichert werden: ${explain(error)}`); } }, [service, characteristic]);

  function persist(sample: Sample) {
    const run = recording.current;
    if (!run || run.stopped) return;
    run.queue = run.queue.then(() => saveSample(run.session.id, sample)).then(updated => {
      run.session = updated;
      if (recording.current === run) setActive({ ...updated });
      return updated;
    });
    // Keep the rejection on this run's queue: already queued writes must not continue after a failure.
    void run.queue.catch(error => {
      if (run.failed) return;
      run.failed = true;
      setMessage(`Aufzeichnung angehalten: ${explain(error)}. Bereits gespeicherte Daten bleiben im Messspeicher.`);
      void finishRun(run, 'Speicherfehler').catch(finalError => setMessage(`Messspeicher: ${explain(finalError)}. Gespeicherte Messwerte bleiben verfügbar.`));
    });
  }
  function persistVcds(samples: VcdsSample[], channels: VcdsChannel[]) {
    const run = recording.current;
    if (!run || run.stopped) return;
    const relevant = samples.filter(sample => sample.timestamp >= run.session.startedAt);
    if (!relevant.length) return;
    run.queue = run.queue.then(() => saveVcdsSamples(run.session.id, relevant, channels)).then(updated => {
      run.session = updated;
      if (recording.current === run) setActive({ ...updated });
      return updated;
    });
    void run.queue.catch(error => {
      if (run.failed) return;
      run.failed = true;
      setMessage(`VCDS-Aufzeichnung angehalten: ${explain(error)}`);
      void finishRun(run, 'Speicherfehler').catch(finalError => setMessage(explain(finalError)));
    });
  }
  function finishRun(run: RecordingRun, reason: string): Promise<void> {
    if (run.finished) return run.finished;
    run.stopped = true;
    if (recording.current === run) { recording.current = null; setActive(null); }
    const endedAt = Date.now();
    run.finished = (async () => {
      try { await run.queue; } catch { run.failed = true; }
      run.session = await finishSession(run.session.id, endedAt, run.failed ? 'Speicherfehler' : reason);
      await refresh();
    })();
    const finished = run.finished;
    finishing.current.add(finished);
    void finished.then(() => finishing.current.delete(finished), () => finishing.current.delete(finished));
    return run.finished;
  }
  async function stopRecording(reason = 'Beendet') {
    startGeneration.current++;
    if (recording.current && window.lambdaDesktop?.flushVcdsLog) {
      try { await window.lambdaDesktop.flushVcdsLog(); }
      catch { /* Lambda samples can still be saved if the optional log reader stopped. */ }
    }
    const run = recording.current;
    if (run) await finishRun(run, reason);
  }
  const stopRef = useRef(stopRecording); stopRef.current = stopRecording;
  useEffect(() => window.lambdaDesktop?.onBeforeClose(async () => {
    desktopClosing.current = true;
    startGeneration.current++;
    connectionGeneration.current++;
    const stopped = stopRef.current('App geschlossen');
    await Promise.allSettled([stopped, ...inFlight.current, ...finishing.current]);
    const closing = transport.current;
    transport.current = null;
    try { await closing?.close(); }
    finally { await Promise.allSettled([...finishing.current]); }
  }), []);
  useEffect(() => {
    const timer = setInterval(() => {
      const date = Date.now(); setNow(date);
      if (recording.current && lastArrival.current && date - lastArrival.current > 3000 && !gap.current) {
        gap.current = true;
        persist({ timestamp: date, battery: null, oxygen: null, lambda: null, state: 'Stale', diagnosis: 'Seit mehr als 3 Sekunden keine Daten', valid: false, raw: '' });
      }
    }, 250);
    let disposed = false;
    const pauseRecording = () => {
      if (recording.current || starting.current) {
        void stopRef.current('App in den Hintergrund gewechselt').catch(error => setMessage(explain(error)));
      }
    };
    const visibility = () => { if (document.visibilityState === 'hidden') pauseRecording(); };
    const nativeListener = Capacitor.isNativePlatform()
      ? NativeApp.addListener('appStateChange', ({ isActive }) => { if (!disposed && !isActive) pauseRecording(); })
      : null;
    void nativeListener?.catch(error => { if (!disposed) setMessage(`App-Zustand konnte nicht überwacht werden: ${explain(error)}`); });
    document.addEventListener('visibilitychange', visibility);
    return () => {
      disposed = true; clearInterval(timer); document.removeEventListener('visibilitychange', visibility);
      if (nativeListener) void nativeListener.then(listener => listener.remove()).catch(() => undefined);
    };
  }, []);

  function receive(bytes: Uint8Array) {
    const received = parser.current.push(bytes);
    setRejected(parser.current.rejectedLines);
    if (!received.length) return;
    lastArrival.current = Date.now(); gap.current = false;
    latestRef.current = received[received.length - 1];
    setLatest(latestRef.current);
    setPoints(old => [...old, ...received].slice(-600));
    received.forEach(persist);
  }
  async function lost(messageText: string) {
    setMessage(messageText);
    if (recording.current) persist({ timestamp: Date.now(), battery: null, oxygen: null, lambda: null, state: 'Disconnected', diagnosis: messageText, valid: false, raw: '' });
    connectionGeneration.current++;
    transport.current = null; latestRef.current = null; setLatest(null); setConnection('Nicht verbunden');
    await stopRecording('Verbindung unterbrochen');
  }
  async function connect(kind: 'usb' | 'ble' | 'demo') {
    if (desktopClosing.current || busyRef.current || transport.current) return;
    const complete = beginOperation();
    busyRef.current = true;
    const generation = ++connectionGeneration.current;
    setBusy(true); setMessage(''); parser.current.reset(); setRejected(0); latestRef.current = null; setLatest(null); setPoints([]);
    try {
      const onData = (bytes: Uint8Array) => { if (connectionGeneration.current === generation) receive(bytes); };
      const onLost = (text: string) => { if (connectionGeneration.current === generation) void lost(text).catch(error => setMessage(explain(error))); };
      const opened = kind === 'usb' ? await openUsb(port, onData, onLost)
        : kind === 'ble' ? await openBle(service, characteristic, onData, onLost) : openDemo(onData);
      if (connectionGeneration.current !== generation) { await opened.close(); return; }
      transport.current = opened;
      setConnection(opened.name);
      lastArrival.current = Date.now();
    } catch (error) { setMessage(explain(error)); }
    finally { busyRef.current = false; setBusy(false); complete(); }
  }
  async function disconnect() {
    if (desktopClosing.current || busyRef.current) return;
    const complete = beginOperation();
    busyRef.current = true; setBusy(true);
    const closing = transport.current;
    transport.current = null; connectionGeneration.current++;
    latestRef.current = null; setLatest(null); setConnection('Nicht verbunden');
    let failure: unknown;
    try {
      await stopRecording('Verbindung getrennt');
    } catch (error) { failure = error; }
    finally {
      try { await closing?.close(); } catch (error) { failure ??= error; }
      busyRef.current = false; setBusy(false);
      complete();
    }
    if (failure) setMessage(explain(failure));
  }
  async function startRecording() {
    const source = transport.current;
    const canRecord = () => !!latestRef.current?.valid && Date.now() - latestRef.current.timestamp <= 3000 && document.visibilityState !== 'hidden';
    if (desktopClosing.current || starting.current || busyRef.current || !source || recording.current || !canRecord()) return;
    const complete = beginOperation();
    starting.current = true; setRecordingBusy(true);
    const generation = connectionGeneration.current;
    const attempt = ++startGeneration.current;
    try {
      const session: Session = { id: crypto.randomUUID(), startedAt: Date.now(), endedAt: null, source: source.name, stoich, count: 0, validCount: 0, min: null, max: null, average: null, reason: 'Offen' };
      await saveSession(session);
      if (attempt !== startGeneration.current || generation !== connectionGeneration.current || source !== transport.current || !canRecord()) {
        await finishSession(session.id, Date.now(), 'Start abgebrochen');
        await refresh(); return;
      }
      recording.current = { session, queue: Promise.resolve(session), stopped: false, failed: false };
      setActive({ ...session });
    } catch (error) { setMessage(`Aufzeichnung konnte nicht starten: ${explain(error)}`); }
    finally { starting.current = false; setRecordingBusy(false); complete(); }
  }
  async function download(session: Session) {
    try {
      const samples = await readSamples(session.id);
      const vcds = await readVcdsSamples(session.id);
      const content = vcds.length && session.vcdsChannels?.length
        ? exportCombinedCsv(samples, vcds, session.vcdsChannels, session)
        : exportCsv(samples, session.stoich, session.startedAt, session.source);
      const filename = `LambdaPro_${session.source.startsWith('Demo') ? 'DEMO_' : ''}${new Date(session.startedAt).toISOString().replace(/[:.]/g, '-')}.csv`;
      if (native) {
        const file = await Filesystem.writeFile({ path: filename, data: content, directory: Directory.Cache, encoding: Encoding.UTF8 });
        await Share.share({ title: 'Lambda-Messung', url: file.uri });
      } else {
        const url = URL.createObjectURL(new Blob([content], { type: 'text/csv;charset=utf-8' }));
        const link = document.createElement('a'); link.href = url; link.download = filename; link.click();
        setTimeout(() => URL.revokeObjectURL(url), 10000);
      }
    } catch (error) { setMessage(`Export: ${explain(error)}`); }
  }
  const summary = active ? { count: active.validCount, min: active.min, max: active.max, average: active.average } : statistics(points.filter(sample => sample.timestamp >= now - 60000));
  const stateLabel = !connected ? 'Verbinde dein Shield' : stale ? 'Warte auf aktuelle Daten' : ready ? 'Messbetrieb' : latest?.state ?? 'Warte auf Daten';
  const shownStoich = active?.stoich ?? stoich;

  return <main>
    <header><a className="brand" href="#"><span className="brand-symbol">λ</span><span>Lambda <b>Pro</b><small>CONTROLDuino · 01S01V00</small></span></a><span className={`connection ${ready ? 'good' : ''}`}><i />{connection}</span></header>
    <section className="intro"><div><div className="eyebrow">DEIN GEMISCH. IM BLICK.</div><h1>Jeder Messwert zählt.</h1><p>Live messen, lokal aufzeichnen und als CSV mitnehmen.</p></div><div className={`state-pill ${ready ? 'good' : ''}`}>{active ? <><span className="record-dot"/> REC {time(now - active.startedAt)}</> : stateLabel}</div></section>
    {demo && <div className="notice demo-banner">DEMO · Simulierte Messwerte. Aufzeichnungen werden als Demo gekennzeichnet.</div>}
    {message && <div className="notice" role="alert">{message}<button className="dismiss" onClick={() => setMessage('')} aria-label="Hinweis schließen">×</button></div>}
    <UpdatePanel recording={!!active || recordingBusy}/>
    <DisplayModeTabs value={displayMode} onChange={setDisplayMode}/>
    <div className="dashboard">
      <LiveDisplay mode={displayMode} latest={latest} ready={ready} stateLabel={stateLabel} diagnosis={latest && !stale ? latest.diagnosis : 'Gültige Messwerte erscheinen nach dem Start der Sonde.'} stoich={shownStoich} demo={demo} chart={<Chart samples={points} now={now}/>}/>
      <section className="panel controls"><div className="panel-top"><span>VERBINDUNG</span><span>01</span></div>{connected ? <><div className="device"><span className="device-icon">⌁</span><strong>{demo ? 'Demomodus' : 'Lambda-Shield'}<small>{connection}</small></strong></div><button className="secondary" disabled={busy} onClick={() => void disconnect()}>Verbindung trennen</button></> : <><button className="primary" disabled={busy} onClick={() => void connect('ble')}>{busy ? 'Verbinde …' : 'Bluetooth verbinden'}</button>{!native && <><div className="usb-row"><input aria-label="USB-Anschluss" value={port} list="ports" onChange={event => setPort(event.target.value)} /><datalist id="ports">{ports.map(p => <option key={p.path} value={p.path}>{p.name}</option>)}</datalist><button className="secondary" disabled={busy} onClick={() => void connect('usb')}>USB am PC</button><button className="icon-button" aria-label="USB-Anschlüsse suchen" onClick={() => void usbPorts().then(found => { setPorts(found); const uno = found.find(p => /uno/i.test(p.name)); if (uno) setPort(uno.path); }).catch(error => setMessage(explain(error)))}>↻</button></div></>}<button className="text-button" disabled={busy} onClick={() => void connect('demo')}>Demo ausprobieren →</button></>}
      <hr/><label className="field-label" htmlFor="stoich">AFR-Faktor <span>λ × Faktor = AFR</span></label><div className="factor"><input id="stoich" type="number" min="5" max="25" step="0.01" disabled={!!active} value={stoich} onChange={event => { const value = Number(event.target.value); if (value >= 5 && value <= 25) setStoich(value); }} /><span>14,70 · Benzin</span></div><details><summary>Bluetooth-Einstellungen</summary><label>Service-UUID<input value={service} disabled={connected || busy} onChange={event => setService(event.target.value)} /></label><label>Notify-UUID<input value={characteristic} disabled={connected || busy} onChange={event => setCharacteristic(event.target.value)} /></label><p>HM-10-Vorgabe FFE0 / FFE1. Die App empfängt die Textausgabe deiner LCD-Firmware.</p></details></section>
      <section className={`panel plot ${displayMode === 'chart' ? 'chart-summary-only' : ''}`}><div className="panel-top"><span>{displayMode === 'chart' ? 'MESSSTATISTIK' : 'LAMBDA-VERLAUF'}</span><span>Letzte 60 Sekunden</span></div>{displayMode !== 'chart' && <Chart samples={points} now={now}/>}<div className="stats"><div><span>Minimum</span><strong>{number(summary.min, 3)}</strong></div><div><span>Durchschnitt</span><strong>{number(summary.average, 3)}</strong></div><div><span>Maximum</span><strong>{number(summary.max, 3)}</strong></div><div><span>Gültige Werte{active ? ' · Aufnahme' : ' · Verlauf'}</span><strong>{summary.count}</strong></div></div></section>
      <section className="panel recorder"><div className="panel-top"><span>DATENLOGGER</span><span>02</span></div><span className={`rec-icon ${active ? 'recording' : ''}`}>●</span><h2>{active ? 'Aufzeichnung läuft' : 'Bereit, wenn du es bist.'}</h2><p>{active ? `${active.count} Datensätze · ${time(now - active.startedAt)} · lokal gespeichert` : 'Messwerte und Fehlerzustände bleiben lokal auf diesem Gerät.'}</p><button className={active ? 'stop-button' : 'primary'} disabled={recordingBusy || (!active && !ready)} onClick={() => active ? void stopRecording().catch(error => setMessage(explain(error))) : void startRecording()}>{recordingBusy ? 'Aufzeichnung startet …' : active ? 'Aufzeichnung stoppen' : 'Aufzeichnung starten'}</button><small>App während der Aufnahme im Vordergrund lassen.</small></section>
    </div>
    {latest && ('rpm' in latest || 'batteryPack' in latest) && <section className="panel device-telemetry" aria-label="Pico-Messwerte">
      <div><span>DREHZAHL · ZÜNDSIGNAL</span><strong data-testid="pickup-rpm">{stale ? '—' : number(latest.rpm, 0)} <small>1/min</small></strong><p>Impulse pro Umdrehung am Gerät einstellen.</p></div>
      <div><span>AKKU · 3S</span><strong data-testid="battery-pack">{stale ? '—' : number(latest.batteryPack)} <small>V</small></strong><p>Akkuspannung getrennt von der Sondenversorgung.</p></div>
    </section>}
    <VcdsPanel recording={!!active || recordingBusy} onSamples={persistVcds}/>
    <section className="panel history"><div className="panel-top"><span>DEINE MESSUNGEN</span><span>{sessions.length} gespeichert</span></div>{sessions.length === 0 ? <div className="empty"><span>↳</span><p>Hier beginnt dein Messarchiv.<small>Starte eine Aufzeichnung, um deine erste Messung zu sichern.</small></p></div> : sessions.map(session => <div className="session" key={session.id}><div className="session-symbol">λ</div><div className="session-name"><strong>{new Date(session.startedAt).toLocaleString('de-DE')}</strong><small>{session.source} · AFR-Faktor {number(session.stoich)}{!session.endedAt ? ' · Unvollständig, gespeicherte Werte verfügbar' : ` · ${time(session.endedAt - session.startedAt)}`}{session.vcdsCount ? ` · ${session.vcdsCount} VCDS-Zeilen` : ''}</small></div><span className="session-count">{session.count} Werte</span><button className="secondary" onClick={() => setReviewSession(session)}>Aufnahme prüfen</button><button className="secondary" onClick={() => void download(session)}>CSV exportieren ↗</button></div>)}</section>
    <RecordingReview session={reviewSession} onClose={() => setReviewSession(null)}/>
    <footer><span>Lambda Pro <b>{APP_VERSION}</b> · Deine Messungen bleiben auf deinem Gerät.</span><span>{rejected ? `${rejected} unlesbare Zeilen verworfen` : 'Display und Sondenregelung arbeiten eigenständig.'}</span></footer>
  </main>;
}
