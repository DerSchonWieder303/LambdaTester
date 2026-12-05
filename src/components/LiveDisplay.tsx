import type { KeyboardEvent, ReactNode } from 'react';
import type { Sample } from '../core/telemetry';

export const DISPLAY_MODES = [
  { id: 'digital', label: 'Digital' },
  { id: 'gauge', label: 'Rundinstrument' },
  { id: 'chart', label: 'Diagramm' },
  { id: 'compact', label: 'Kompakt' },
] as const;
export type DisplayMode = typeof DISPLAY_MODES[number]['id'];

export function readDisplayMode(): DisplayMode {
  try {
    const stored = localStorage.getItem('lambda-display-mode');
    if (DISPLAY_MODES.some(mode => mode.id === stored)) return stored as DisplayMode;
  } catch { /* The display also works with unavailable browser storage. */ }
  return 'digital';
}

export function DisplayModeTabs({ value, onChange }: { value: DisplayMode; onChange: (mode: DisplayMode) => void }) {
  const navigate = (event: KeyboardEvent<HTMLButtonElement>, index: number) => {
    let next: number;
    if (event.key === 'ArrowRight') next = (index + 1) % DISPLAY_MODES.length;
    else if (event.key === 'ArrowLeft') next = (index + DISPLAY_MODES.length - 1) % DISPLAY_MODES.length;
    else if (event.key === 'Home') next = 0;
    else if (event.key === 'End') next = DISPLAY_MODES.length - 1;
    else return;
    event.preventDefault();
    onChange(DISPLAY_MODES[next].id);
    document.getElementById(`display-tab-${DISPLAY_MODES[next].id}`)?.focus();
  };
  return <div className="display-toolbar"><span>DEINE ANSICHT</span><div className="display-tabs" role="tablist" aria-label="Messwertdarstellung">
    {DISPLAY_MODES.map((mode, index) => <button key={mode.id} id={`display-tab-${mode.id}`} role="tab" type="button" aria-selected={value === mode.id} aria-controls="live-display" tabIndex={value === mode.id ? 0 : -1} onClick={() => onChange(mode.id)} onKeyDown={event => navigate(event, index)}>{mode.label}</button>)}
  </div></div>;
}

interface Props {
  mode: DisplayMode;
  latest: Sample | null;
  ready: boolean;
  stateLabel: string;
  diagnosis: string;
  stoich: number;
  demo: boolean;
  chart: ReactNode;
}

const number = (value: number | null | undefined, digits = 2) => value == null ? '—' : value.toLocaleString('de-DE', { minimumFractionDigits: digits, maximumFractionDigits: digits });

function Gauge({ value }: { value: number | null }) {
  // The range expands for lean readings, instead of pinning every value above 1.4 to the end stop.
  const high = [1.4, 2, 3, 5, 10, 20, 50, 100].find(bound => (value ?? 1) <= bound) ?? Math.ceil(value ?? 100);
  const low = value !== null && value < 0.6 ? Math.max(0, Math.floor(value * 10) / 10) : 0.6;
  const angle = (measurement: number) => 150 + Math.max(0, Math.min(1, (measurement - low) / (high - low))) * 240;
  const point = (degrees: number, radius: number) => ({ x: 180 + Math.cos(degrees * Math.PI / 180) * radius, y: 145 + Math.sin(degrees * Math.PI / 180) * radius });
  const start = point(150, 110); const end = point(390, 110);
  const needle = value === null ? null : point(angle(value), 91);
  const reference = point(angle(1), 110);
  return <svg className="lambda-gauge" viewBox="0 0 360 245" role="img" aria-label={`Lambda-Rundinstrument, Skala ${number(low, 1)} bis ${number(high, 1)}${value === null ? ', keine aktuelle Freigabe' : `, Wert ${number(value, 3)}`}`}>
    <path d={`M${start.x},${start.y} A110,110 0 1 1 ${end.x},${end.y}`} className="gauge-track"/>
    {Array.from({ length: 9 }, (_, index) => {
      const degrees = 150 + index * 30;
      const outer = point(degrees, 110); const inner = point(degrees, index % 2 ? 103 : 99);
      const label = point(degrees, 132);
      return <g key={index}><line x1={inner.x} y1={inner.y} x2={outer.x} y2={outer.y} className="gauge-tick"/>{index % 2 === 0 && <text x={label.x} y={label.y + 4} textAnchor="middle">{number(low + (high - low) * index / 8, 1)}</text>}</g>;
    })}
    {low <= 1 && high >= 1 && <circle cx={reference.x} cy={reference.y} r="4" className="gauge-reference"/>}
    <text className="gauge-label" x="180" y="94" textAnchor="middle">LAMBDA λ</text>
    {needle && <g data-testid="gauge-needle"><line x1="180" y1="145" x2={needle.x} y2={needle.y} className="gauge-needle"/><circle cx="180" cy="145" r="9" className="gauge-hub"/><circle cx="180" cy="145" r="3" className="gauge-center"/></g>}
    <text x="180" y="231" textAnchor="middle" className="gauge-scale">Skala {number(low, 1)}–{number(high, 1)} · Referenzpunkt λ 1,00</text>
  </svg>;
}

function Status({ ready, stateLabel, diagnosis }: Pick<Props, 'ready' | 'stateLabel' | 'diagnosis'>) {
  return <><div className="status-line"><i className={ready ? 'good-dot' : 'waiting-dot'}/>{stateLabel}</div><p className="diagnosis">{diagnosis}</p></>;
}

export default function LiveDisplay({ mode, latest, ready, stateLabel, diagnosis, stoich, demo, chart }: Props) {
  const lambda = ready ? latest?.lambda : null;
  const afr = lambda == null ? null : lambda * stoich;
  const oxygen = ready ? latest?.oxygen : null;
  const battery = ready ? latest?.battery : null;
  const tag = <span className={`tag ${ready ? 'good' : ''}`}>{ready ? demo ? 'DEMO' : 'LIVE' : 'KEINE FREIGABE'}</span>;
  const value = <div className={`lambda-value ${ready ? '' : 'muted'}`} data-testid="lambda-value">{number(lambda, 3)}</div>;
  const metrics = <>
    <div className="metric"><div><span>AFR</span><small>Luft / Kraftstoff</small></div><strong>{number(afr)}</strong></div>
    <div className="metric"><div><span>Sauerstoff</span><small>O₂-Anzeige der Firmware</small></div><strong>{number(oxygen)} <em>%</em></strong></div>
    <div className="metric"><div><span>Versorgung</span><small>Spannungsanzeige der Firmware</small></div><strong>{number(battery)} <em>V</em></strong></div>
  </>;

  if (mode === 'digital') return <>
    <section className="panel meter" id="live-display" role="tabpanel" aria-labelledby="display-tab-digital" data-display-mode="digital"><div className="panel-top"><span>LAMBDA</span>{tag}</div>{value}<div className="meter-label">Luftverhältnis λ</div><div className="range"><span>Fett</span><i/><span>Mager</span></div><Status ready={ready} stateLabel={stateLabel} diagnosis={diagnosis}/></section>
    <section className="panel measurements"><div className="panel-top"><span>MESSWERTE</span><span>Aktuell</span></div>{metrics}</section>
  </>;

  if (mode === 'gauge') return <section className="panel live-wide gauge-view" id="live-display" role="tabpanel" aria-labelledby="display-tab-gauge" data-display-mode="gauge">
    <div className="panel-top"><span>RUNDINSTRUMENT</span>{tag}</div>
    <div className="gauge-layout"><div className="gauge-instrument"><Gauge value={lambda ?? null}/>{value}<div className="meter-label">Luftverhältnis λ</div></div><div className="gauge-metrics">{metrics}</div></div>
    <Status ready={ready} stateLabel={stateLabel} diagnosis={diagnosis}/>
  </section>;

  if (mode === 'chart') return <section className="panel live-wide chart-view" id="live-display" role="tabpanel" aria-labelledby="display-tab-chart" data-display-mode="chart">
    <div className="panel-top"><span>LAMBDA · LIVE-VERLAUF</span>{tag}</div><div className="chart-reading">{value}<span>λ aktuell<small>Letzte 60 Sekunden · Lücken bleiben sichtbar</small></span></div>
    <div className="primary-chart">{chart}</div><div className="chart-metrics">{metrics}</div><Status ready={ready} stateLabel={stateLabel} diagnosis={diagnosis}/>
  </section>;

  return <section className="panel live-wide compact-view" id="live-display" role="tabpanel" aria-labelledby="display-tab-compact" data-display-mode="compact">
    <div className="panel-top"><span>KOMPAKT · ALLE WERTE</span>{tag}</div>
    <div className="compact-readings"><div className="compact-lambda"><span>λ LAMBDA</span>{value}</div><div><span>AFR</span><strong>{number(afr)}</strong></div><div><span>O₂ <em>%</em></span><strong>{number(oxygen)}</strong></div><div><span>VERSORGUNG <em>V</em></span><strong>{number(battery)}</strong></div></div>
    <div className="compact-context">AFR-Faktor {number(stoich)}<span>λ × Faktor = AFR</span></div><Status ready={ready} stateLabel={stateLabel} diagnosis={diagnosis}/>
  </section>;
}
