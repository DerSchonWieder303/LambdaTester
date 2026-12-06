import { useEffect, useId, useMemo, useRef, useState, type KeyboardEvent, type PointerEvent } from 'react';
import { createPortal } from 'react-dom';
import { readSamples, readVcdsSamples, type Session } from '../storage';
import type { Sample } from '../core/telemetry';
import type { VcdsSample } from '../core/vcds';
import { auxiliaryAtCursor, buildReviewPlot, clampSampleIndex, drawableSample, formatReviewTime, indexAuxiliaryChannels, indexRecording, nearestSampleIndex, timelinePosition } from '../core/recording-review';
import '../recording-review.css';

interface Props { session: Session | null; onClose: () => void }
interface Loaded { id: string | null; samples: Sample[]; vcds: VcdsSample[]; loading: boolean; error: string | null; warning: string | null }
const empty: Loaded = { id: null, samples: [], vcds: [], loading: false, error: null, warning: null };
const number = (value: number | null | undefined, digits = 2) => typeof value === 'number' && Number.isFinite(value)
  ? value.toLocaleString('de-DE', { minimumFractionDigits: digits, maximumFractionDigits: digits }) : '—';
const message = (error: unknown) => error instanceof Error ? error.message : String(error);
const rpmChannel = (label: string, unit: string) => /rpm|drehzahl|engine\s*speed|(?:\b1\s*|\/)\s*min\b/i.test(`${label} ${unit}`);

export default function RecordingReview({ session, onClose }: Props) {
  const [loaded, setLoaded] = useState<Loaded>(empty);
  const [cursor, setCursor] = useState(0);
  const [width, setWidth] = useState(760);
  const dialog = useRef<HTMLElement | null>(null);
  const plotBox = useRef<HTMLDivElement | null>(null);
  const closeButton = useRef<HTMLButtonElement | null>(null);
  const closeRef = useRef(onClose); closeRef.current = onClose;
  const titleId = useId(); const helpId = useId();
  const id = session?.id ?? null;
  const hasVcds = !!session?.vcdsChannels?.length;

  useEffect(() => {
    let cancelled = false;
    setCursor(0);
    if (id === null) { setLoaded(empty); return () => { cancelled = true; }; }
    setLoaded({ ...empty, id, loading: true });
    const auxiliary = hasVcds ? readVcdsSamples(id).then(vcds => ({ vcds, warning: null as string | null }))
      .catch(error => ({ vcds: [] as VcdsSample[], warning: `VCDS-Daten konnten nicht geladen werden: ${message(error)}` }))
      : Promise.resolve({ vcds: [] as VcdsSample[], warning: null as string | null });
    void Promise.all([readSamples(id), auxiliary]).then(([samples, vcds]) => {
      if (!cancelled) setLoaded({ id, samples, ...vcds, loading: false, error: null });
    }).catch(error => {
      if (!cancelled) setLoaded({ ...empty, id, error: message(error) });
    });
    return () => { cancelled = true; };
  }, [id, hasVcds]);

  useEffect(() => {
    if (id === null) return;
    const previousFocus = document.activeElement as HTMLElement | null;
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    closeButton.current?.focus();
    const keyboard = (event: globalThis.KeyboardEvent) => {
      if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); closeRef.current(); return; }
      if (event.key !== 'Tab' || !dialog.current) return;
      const focusable = [...dialog.current.querySelectorAll<HTMLElement>('button:not(:disabled),input:not(:disabled),[tabindex="0"]')].filter(element => element.getClientRects().length > 0);
      const first = focusable[0]; const last = focusable[focusable.length - 1];
      if (event.shiftKey && (document.activeElement === first || !dialog.current.contains(document.activeElement))) { event.preventDefault(); last?.focus(); }
      else if (!event.shiftKey && (document.activeElement === last || !dialog.current.contains(document.activeElement))) { event.preventDefault(); first?.focus(); }
    };
    document.addEventListener('keydown', keyboard);
    return () => {
      document.removeEventListener('keydown', keyboard);
      document.body.style.overflow = previousOverflow;
      if (previousFocus?.isConnected) previousFocus.focus({ preventScroll: true });
    };
  }, [id]);

  const loading = id !== null && (loaded.id !== id || loaded.loading);
  const samples = loaded.id === id ? loaded.samples : [];
  const timeline = useMemo(() => indexRecording(samples, session?.startedAt ?? 0, session?.endedAt ?? null), [samples, session?.startedAt, session?.endedAt]);
  const plot = useMemo(() => buildReviewPlot(timeline, Math.max(100, Math.floor(width - 70))), [timeline, width]);
  const auxiliary = useMemo(() => indexAuxiliaryChannels(loaded.id === id ? loaded.vcds : [], session?.vcdsChannels?.map(channel => channel.id) ?? []), [loaded.id, loaded.vcds, id, session?.vcdsChannels]);
  const selectedIndex = clampSampleIndex(cursor, timeline.points.length);
  const point = selectedIndex < 0 ? null : timeline.points[selectedIndex];
  const sample = point?.sample ?? null;
  const valid = !!sample && drawableSample(sample);
  const timestamp = point?.timestamp ?? null;
  const relative = timestamp === null || !session ? null : timestamp - session.startedAt;
  const date = timestamp === null ? null : new Date(timestamp);
  const stamp = date === null ? 'Zeitstempel unbekannt' : date.toLocaleString('de-DE', { year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit', fractionalSecondDigits: 3 });
  const xStart = 50; const xEnd = Math.max(260, width - 18); const yTop = 22; const yBottom = 197;
  const x = (time: number) => xStart + timelinePosition(time, timeline) * (xEnd - xStart);
  const y = (value: number) => yBottom - (value - plot.low) / (plot.high - plot.low) * (yBottom - yTop);
  const cursorX = timestamp === null ? null : x(timestamp);
  const axisOffset = session && Number.isFinite(session.startedAt) ? timeline.start - session.startedAt : 0;

  useEffect(() => {
    const box = plotBox.current;
    if (!box || typeof ResizeObserver === 'undefined') return;
    const resize = () => setWidth(Math.max(280, Math.round(box.getBoundingClientRect().width)));
    resize(); const observer = new ResizeObserver(resize); observer.observe(box);
    return () => observer.disconnect();
  }, [id, loading, timeline.points.length]);

  function move(value: number) { const index = clampSampleIndex(value, timeline.points.length); if (index >= 0) setCursor(index); }
  function pick(event: PointerEvent<SVGSVGElement>) {
    const bounds = event.currentTarget.getBoundingClientRect();
    if (!bounds.width) return;
    const position = Math.max(0, Math.min(1, ((event.clientX - bounds.left) / bounds.width * width - xStart) / (xEnd - xStart)));
    const index = nearestSampleIndex(timeline, timeline.start + position * timeline.duration);
    if (index >= 0) setCursor(index);
  }
  function key(event: KeyboardEvent<SVGSVGElement>) {
    if (event.key === 'ArrowLeft' || event.key === 'ArrowDown') { event.preventDefault(); move(selectedIndex - 1); }
    else if (event.key === 'ArrowRight' || event.key === 'ArrowUp') { event.preventDefault(); move(selectedIndex + 1); }
    else if (event.key === 'Home') { event.preventDefault(); move(0); }
    else if (event.key === 'End') { event.preventDefault(); move(timeline.points.length - 1); }
  }

  if (session === null) return null;
  return createPortal(<div className="recording-review-backdrop" onClick={event => { if (event.target === event.currentTarget) closeRef.current(); }}>
    <section className="recording-review" role="dialog" aria-modal="true" aria-labelledby={titleId} ref={dialog}>
      <div className="review-heading"><div><div className="review-eyebrow">MESSARCHIV</div><h2 id={titleId}>Aufnahme prüfen</h2><p>{session.source} · AFR-Faktor {number(session.stoich)}</p></div><button ref={closeButton} type="button" className="review-close" onClick={onClose} aria-label="Aufnahmeprüfung schließen">×</button></div>
      {loading ? <div className="review-empty" role="status" aria-live="polite">Aufnahme wird geladen …</div> : loaded.error ? <div className="review-error" role="alert">Die Aufnahme konnte nicht geladen werden: {loaded.error}</div> : timeline.points.length === 0 ? <div className="review-empty"><strong>Keine Messpunkte gespeichert</strong><p>Diese Aufnahme enthält keine gespeicherten Lambda-Messpunkte.</p></div> : <>
        {loaded.warning && <div className="review-warning" role="status">{loaded.warning}</div>}
        <div className="review-overview"><span>{timeline.points.length.toLocaleString('de-DE')} Messpunkte</span><span>{formatReviewTime(timeline.duration)} Gesamtdauer</span><span className={valid ? 'review-valid' : 'review-invalid'}>{valid ? 'Gültiger Messpunkt' : 'Keine Messfreigabe'}</span></div>
        <div className="review-chart-box" ref={plotBox}>
          <svg className="review-chart" viewBox={`0 0 ${width} 239`} role="img" tabIndex={timeline.timedCount ? 0 : -1} aria-label="Lambda-Zeitdiagramm der gesamten Aufnahme mit verschiebbarem Cursor" aria-describedby={helpId} data-testid="recording-review-chart" onKeyDown={key}
            onPointerDown={event => { if (event.button !== 0 || !timeline.timedCount) return; event.preventDefault(); event.currentTarget.setPointerCapture(event.pointerId); pick(event); }}
            onPointerMove={event => { if (event.currentTarget.hasPointerCapture(event.pointerId)) pick(event); }}
            onPointerUp={event => { if (event.currentTarget.hasPointerCapture(event.pointerId)) event.currentTarget.releasePointerCapture(event.pointerId); }}
            onPointerCancel={event => { if (event.currentTarget.hasPointerCapture(event.pointerId)) event.currentTarget.releasePointerCapture(event.pointerId); }}>
            <title>Gespeicherte Lambda-Werte. Der Cursor zeigt ausschließlich Originalmesspunkte.</title>
            {plot.gaps.map((gap, i) => <rect key={i} x={xStart + gap.start * (xEnd - xStart)} y={yTop} width={Math.max(2, (gap.end - gap.start) * (xEnd - xStart))} height={yBottom - yTop} className="review-gap"/>)}
            {[plot.low, plot.low + (plot.high - plot.low) / 2, plot.high].map((value, i) => <g key={i}><line x1={xStart} x2={xEnd} y1={y(value)} y2={y(value)} className="review-grid"/><text x="3" y={y(value) + 4}>{number(value, 3)}</text></g>)}
            {plot.low <= 1 && plot.high >= 1 && <line x1={xStart} x2={xEnd} y1={y(1)} y2={y(1)} className="review-reference"/>}
            {plot.segments.map((run, i) => run.length === 1 ? <circle key={i} cx={x(run[0].timestamp!)} cy={y(run[0].sample.lambda!)} r="2.5" className="review-point"/> : <path key={i} d={run.map((value, index) => `${index ? 'L' : 'M'}${x(value.timestamp!).toFixed(2)},${y(value.sample.lambda!).toFixed(2)}`).join(' ')} className="review-line"/>)}
            {cursorX !== null && <g data-testid="recording-review-cursor"><line x1={cursorX} x2={cursorX} y1={yTop - 7} y2={yBottom + 5} className="review-cursor-line"/>{valid && <circle cx={cursorX} cy={y(sample!.lambda!)} r="5" className="review-cursor-dot"/>}<path d={`M${cursorX - 5},${yTop - 9} L${cursorX + 5},${yTop - 9} L${cursorX},${yTop - 3} Z`} className="review-cursor-handle"/></g>}
            <text x={xStart} y="226">{formatReviewTime(axisOffset).replace(/,\d{3}$/, '')}</text><text x={(xStart + xEnd) / 2} y="226" textAnchor="middle">{formatReviewTime(axisOffset + timeline.duration / 2).replace(/,\d{3}$/, '')}</text><text x={xEnd} y="226" textAnchor="end">{formatReviewTime(axisOffset + timeline.duration).replace(/,\d{3}$/, '')}</text>
            {!plot.drawnCount && <text x={(xStart + xEnd) / 2} y="109" textAnchor="middle" className="review-no-values">{!timeline.timedCount ? 'Keine Zeitstempel für die Kurve' : plot.validCount ? 'Messpunkte mit Cursor prüfen' : 'Keine gültigen Lambda-Werte'}</text>}
          </svg>
        </div>
        <div className="review-legend"><span><i className="review-legend-line"/>Lambda</span><span><i className="review-legend-gap"/>Lücken / ungültige Bereiche</span></div>
        <div className="review-cursor-controls"><label htmlFor={`${titleId}-cursor`}>Cursor <strong>{relative === null ? '—' : formatReviewTime(relative)}</strong></label><span>Messpunkt {(selectedIndex + 1).toLocaleString('de-DE')} / {timeline.points.length.toLocaleString('de-DE')}</span></div>
        <input id={`${titleId}-cursor`} className="review-slider" type="range" min="0" max={Math.max(1, timeline.points.length - 1)} step="1" value={Math.max(0, selectedIndex)} disabled={timeline.points.length < 2} onChange={event => move(Number(event.target.value))} aria-label="Cursor in der Aufnahme" aria-valuetext={`Messpunkt ${selectedIndex + 1} von ${timeline.points.length}, ${relative === null ? 'Zeitstempel unbekannt' : formatReviewTime(relative)}`}/>
        <div className="review-navigation"><button type="button" className="secondary" disabled={selectedIndex <= 0} onClick={() => move(selectedIndex - 1)} aria-label="Vorheriger Messpunkt">← Zurück</button><span>{stamp}<small>Gespeicherter Zeitpunkt · lokale Uhrzeit</small></span><button type="button" className="secondary" disabled={selectedIndex >= timeline.points.length - 1} onClick={() => move(selectedIndex + 1)} aria-label="Nächster Messpunkt">Weiter →</button></div>
        <div className="review-values" data-testid="recording-review-values">
          <div className="review-primary-value"><span>LAMBDA λ</span><strong data-testid="recording-review-lambda">{valid ? number(sample?.lambda, 3) : '—'}</strong></div>
          <div><span>AFR</span><strong>{valid && sample?.lambda != null && Number.isFinite(session.stoich) ? number(sample.lambda * session.stoich) : '—'}</strong><small>Faktor {number(session.stoich)} der Aufnahme</small></div>
          <div><span>SAUERSTOFF</span><strong>{number(sample?.oxygen)} <em>%</em></strong><small>Gespeicherte Firmwareanzeige</small></div>
          <div><span>VERSORGUNG</span><strong>{number(sample?.battery)} <em>V</em></strong><small>Gespeicherte Firmwareanzeige</small></div>
        </div>
        <div className="review-diagnostics"><div><span>GÜLTIGKEIT</span><strong className={valid ? 'review-valid' : 'review-invalid'}>{valid ? 'Gültig' : 'Ungültig'}</strong></div><div><span>FIRMWARESTATUS</span><strong>{sample?.state || '—'}</strong></div><div><span>DIAGNOSE</span><strong>{sample?.diagnosis || '—'}</strong></div></div>
        {sample && ('rpm' in sample || 'batteryPack' in sample) && <div className="review-device-values">
          <div><span>DREHZAHL · ZÜNDSIGNAL</span><strong>{number(sample.rpm, 0)} <em>1/min</em></strong><small>Originalwert dieses Messpunkts</small></div>
          <div><span>AKKUSPANNUNG</span><strong>{number(sample.batteryPack)} <em>V</em></strong><small>3S-Akku, getrennt von der Sondenversorgung</small></div>
        </div>}
        {hasVcds && <div className="review-vcds"><div className="review-section-heading"><h3>VCDS am Cursor</h3><span>Nur vergangene Werte, höchstens 3 Sekunden alt</span></div><div className="review-vcds-grid">{session.vcdsChannels!.map(channel => {
          const value = auxiliaryAtCursor(auxiliary, channel.id, timestamp);
          const rpm = rpmChannel(channel.label, channel.unit);
          return <div key={channel.id}><span>{rpm ? 'Drehzahl' : channel.label}</span><strong>{number(value.value, rpm ? 0 : 2)} <em>{channel.unit || (rpm ? '1/min' : '')}</em></strong><small>{value.value === null ? 'Kein aktueller Wert an dieser Stelle' : `Messpunkt ${value.ageMs === null ? '—' : `${value.ageMs.toLocaleString('de-DE')} ms`} vor dem Cursor`}</small></div>;
        })}</div></div>}
        <p className="review-help" id={helpId}>Cursor auf der Kurve ziehen oder den Schieberegler verwenden. Pfeiltasten wechseln genau einen Originalmesspunkt; Pos1 und Ende springen an den Rand. Werte werden nicht interpoliert. Die Kurve wird für lange Aufnahmen verdichtet.</p>
        {timeline.missingTimestamps > 0 && <p className="review-warning">{timeline.missingTimestamps.toLocaleString('de-DE')} Messpunkte ohne verwertbaren Zeitstempel sind über den Schieberegler erreichbar und nicht in der Zeitkurve eingezeichnet.</p>}
      </>}
    </section>
  </div>, document.body);
}
