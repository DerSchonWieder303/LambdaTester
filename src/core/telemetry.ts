export interface Sample {
  timestamp: number;
  battery: number | null;
  oxygen: number | null;
  lambda: number | null;
  state: string;
  diagnosis: string;
  valid: boolean;
  raw: string;
  /** Pico 2 W extension. Absent for the original UNO diagnostic stream. */
  rpm?: number | null;
  batteryPack?: number | null;
}

const MAX_LINE_LENGTH = 2048;
const NUMBER_OR_MISSING = String.raw`(?:[+-]?\d+(?:\.\d+)?|-{5,})`;
const PICO_EXTENSION = new RegExp(String.raw`^(.*?)[ \t]+RPM:[ \t]*(${NUMBER_OR_MISSING})[ \t]+Pack\[V\]:[ \t]*(${NUMBER_OR_MISSING})[ \t]*$`);
// Matches the installed LCD firmware's diagnostic stream, not PLSE_3's binary protocol.
const TELEMETRY_LINE = new RegExp(
  String.raw`^[ \t]*VBattery\[V\]:[ \t]*(${NUMBER_OR_MISSING})[ \t]+O2:[ \t]*(${NUMBER_OR_MISSING})[ \t]+Lambda:[ \t]*(${NUMBER_OR_MISSING})[ \t]+StateTx:[ \t]*(Measuring|Adjusting|Standby|Drying|Heating|Off|Error(?: state)?)[ \t]+Diagnosis:[ \t]*([^\r\n]+?)[ \t]*$`,
);

function parseValue(value: string): number | null {
  return /^-{5,}$/.test(value) ? null : Number(value);
}

export class TelemetryParser {
  private line = '';
  private discarding = false;
  private rejected = 0;

  get rejectedLines(): number {
    return this.rejected;
  }

  reset(): void {
    this.line = '';
    this.discarding = false;
    this.rejected = 0;
  }

  push(chunk: Uint8Array | string, now?: number): Sample[] {
    const samples: Sample[] = [];
    const timestamp = now ?? Date.now();
    if (!Number.isFinite(timestamp)) throw new RangeError('Timestamp must be finite.');

    for (let index = 0; index < chunk.length; index += 1) {
      const code = typeof chunk === 'string' ? chunk.charCodeAt(index) : chunk[index];
      // CRLF and the firmware's LFCR both work; the second delimiter is an empty line.
      if (code === 10 || code === 13) {
        if (!this.discarding && this.line.trim().length > 0) {
          const sample = this.parseLine(this.line, timestamp);
          if (sample) samples.push(sample);
          else this.rejected += 1;
        }
        this.line = '';
        this.discarding = false;
        continue;
      }
      if (this.discarding) continue;
      if ((code !== 9 && (code < 32 || code > 126)) || this.line.length >= MAX_LINE_LENGTH) {
        this.line = '';
        this.discarding = true;
        this.rejected += 1;
        continue;
      }
      this.line += String.fromCharCode(code);
    }
    return samples;
  }

  private parseLine(raw: string, timestamp: number): Sample | null {
    const extension = PICO_EXTENSION.exec(raw);
    // Never hide malformed extension fields inside the free-form diagnosis.
    if (!extension && /(?:RPM:|Pack\[V\]:)/.test(raw)) return null;
    const rpm = extension ? parseValue(extension[2]) : undefined;
    const batteryPack = extension ? parseValue(extension[3]) : undefined;
    if (rpm !== undefined && rpm !== null && (!Number.isFinite(rpm) || rpm < 0 || rpm > 50000)) return null;
    if (batteryPack !== undefined && batteryPack !== null && (!Number.isFinite(batteryPack) || batteryPack < 0 || batteryPack > 15)) return null;
    const match = TELEMETRY_LINE.exec(extension?.[1] ?? raw);
    if (!match) return null;
    const battery = parseValue(match[1]);
    const oxygen = parseValue(match[2]);
    const lambda = parseValue(match[3]);
    if ([battery, oxygen, lambda].some(value => value !== null && !Number.isFinite(value))) return null;
    const state = match[4];
    const diagnosis = match[5].trim();
    if (!diagnosis) return null;
    const valid = state === 'Measuring'
      && diagnosis === 'No failure, Diagnosis OK'
      && lambda !== null && lambda > 0
      && battery !== null && battery >= 10.8 && battery <= 16.5;
    return { timestamp, battery, oxygen, lambda, state, diagnosis, valid, raw,
      ...(extension ? { rpm, batteryPack } : {}) };
  }
}

function csvText(value: string): string {
  // Quoting alone does not stop spreadsheet formulas. Prefix dangerous text with an apostrophe.
  const safe = /^[\u0000-\u0020]*[=+\-@]/.test(value) || /^[\t\r\n]/.test(value)
    ? `'${value}`
    : value;
  return `"${safe.replace(/"/g, '""')}"`;
}

function csvNumber(value: number | null): string {
  return value !== null && Number.isFinite(value)
    ? Number(value.toFixed(6)).toString().replace('.', ',')
    : '';
}

export function exportCsv(samples: readonly Sample[], stoich: number, startedAt: number, source = ''): string {
  if (!Number.isFinite(stoich) || stoich <= 0) throw new RangeError('Stoichiometric AFR must be positive and finite.');
  if (!Number.isFinite(startedAt)) throw new RangeError('Start time must be finite.');
  const extended = samples.some(sample => 'rpm' in sample || 'batteryPack' in sample);
  const rows = ['timestamp_utc;elapsed_ms;lambda;afr;oxygen_pct;battery_v;state;diagnosis;valid;source;afr_factor'
    + (extended ? ';rpm;battery_pack_v' : '')];
  for (const sample of samples) {
    const date = new Date(sample.timestamp);
    const timestamp = Number.isFinite(date.getTime()) ? date.toISOString() : '';
    const lambda = sample.valid && sample.lambda !== null && Number.isFinite(sample.lambda) && sample.lambda > 0
      ? sample.lambda : null;
    rows.push([
      csvText(timestamp),
      csvNumber(Number.isFinite(sample.timestamp) ? Math.max(0, Math.trunc(sample.timestamp - startedAt)) : null),
      csvNumber(lambda),
      csvNumber(lambda === null ? null : lambda * stoich),
      csvNumber(sample.oxygen),
      csvNumber(sample.battery),
      csvText(sample.state),
      csvText(sample.diagnosis),
      sample.valid ? 'true' : 'false',
      csvText(source),
      csvNumber(stoich),
      ...(extended ? [csvNumber(sample.rpm ?? null), csvNumber(sample.batteryPack ?? null)] : []),
    ].join(';'));
  }
  return `\uFEFF${rows.join('\r\n')}\r\n`;
}

export function statistics(samples: readonly Sample[], _stoich?: number): {
  count: number;
  min: number | null;
  max: number | null;
  average: number | null;
} {
  let count = 0;
  let min = Infinity;
  let max = -Infinity;
  let average = 0;
  for (const sample of samples) {
    const value = sample.lambda;
    if (!sample.valid || value === null || !Number.isFinite(value) || value <= 0) continue;
    count += 1;
    min = Math.min(min, value);
    max = Math.max(max, value);
    average += (value - average) / count;
  }
  return { count, min: count ? min : null, max: count ? max : null, average: count ? average : null };
}
