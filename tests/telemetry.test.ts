import { describe, expect, it, vi } from 'vitest';
import { exportCsv, statistics, TelemetryParser } from '../src/core/telemetry';
import type { Sample } from '../src/core/telemetry';

// Actual diagnostic line from LambdaProDebug/diagnosis-20261205-174200-535.log.
const REAL_ERROR = '\tVBattery[V]: 10.48\t\tO2: -----\t  Lambda: -------\t\tStateTx: Error\tDiagnosis: No failure, Diagnosis OK';
const measuring = (battery = '12.30', lambda = '0.980', diagnosis = 'No failure, Diagnosis OK') =>
  `\tVBattery[V]: ${battery}\t\tO2: 1.25\t  Lambda: ${lambda}\t\tStateTx: Measuring\tDiagnosis: ${diagnosis}`;

function sample(overrides: Partial<Sample> = {}): Sample {
  return {
    timestamp: Date.UTC(2026, 11, 5, 16, 0, 1), battery: 12.3, oxygen: 1.25, lambda: 0.98,
    state: 'Measuring', diagnosis: 'No failure, Diagnosis OK', valid: true, raw: measuring(), ...overrides,
  };
}

describe('TelemetryParser', () => {
  it('reassembles real UART telemetry from 20-byte BLE fragments', () => {
    const parser = new TelemetryParser();
    const bytes = new TextEncoder().encode(`${REAL_ERROR}\n\r${measuring()}\r\n`);
    const result: Sample[] = [];
    for (let index = 0; index < bytes.length; index += 20) result.push(...parser.push(bytes.slice(index, index + 20), 1234));
    expect(result).toHaveLength(2);
    expect(result[0]).toMatchObject({ timestamp: 1234, battery: 10.48, oxygen: null, lambda: null, state: 'Error', valid: false, raw: REAL_ERROR });
    expect(result[1]).toMatchObject({ battery: 12.3, oxygen: 1.25, lambda: 0.98, valid: true });
    expect(parser.rejectedLines).toBe(0);
  });

  it('accepts LF, CRLF and LFCR, multiple messages, and incomplete final messages', () => {
    const parser = new TelemetryParser();
    expect(parser.push(`\n\r${measuring()}\n${measuring()}\r\n${measuring()}\n\r${REAL_ERROR}`, 0)).toHaveLength(3);
    expect(parser.push('\n', 1)[0].timestamp).toBe(1);
  });

  it('uses the receive time and resets both pending data and rejected counts', () => {
    const parser = new TelemetryParser();
    const clock = vi.spyOn(Date, 'now').mockReturnValue(4567);
    expect(parser.push(`${measuring()}\n`)[0].timestamp).toBe(4567);
    clock.mockRestore();
    parser.push('noise\nunfinished');
    expect(parser.rejectedLines).toBe(1);
    parser.reset();
    expect(parser.rejectedLines).toBe(0);
    expect(parser.push(`${measuring()}\n`, 9)).toHaveLength(1);
    expect(() => parser.push('', NaN)).toThrow(RangeError);
  });

  it.each(['\0', '\u001b', '\u007f', 'ä'])('rejects a corrupt line as a whole for %j', corruption => {
    const parser = new TelemetryParser();
    expect(parser.push(`broken${corruption}${measuring()}`)).toEqual([]);
    expect(parser.rejectedLines).toBe(1);
    expect(parser.push(`still broken\n${measuring()}\n`, 4)).toHaveLength(1);
    expect(parser.rejectedLines).toBe(1);
  });

  it('rejects non-ASCII bytes without decoding them into valid text', () => {
    const parser = new TelemetryParser();
    parser.push(new Uint8Array([0xc3, 0xa4]));
    expect(parser.push(`${measuring()}\n${measuring()}\n`)).toHaveLength(1);
    expect(parser.rejectedLines).toBe(1);
  });

  it('bounds pending input and discards an entire overlong line until the next delimiter', () => {
    const parser = new TelemetryParser();
    parser.push('x'.repeat(2048));
    expect(parser.rejectedLines).toBe(0);
    parser.push('x'.repeat(100_000));
    expect(parser.rejectedLines).toBe(1);
    expect(parser.push(`${measuring()}\n${measuring()}\n`)).toHaveLength(1);
    expect(parser.rejectedLines).toBe(1);
  });

  it.each([
    `prefix ${measuring()}`, measuring().replace('12.30', 'NaN'), measuring().replace('0.980', 'Infinity'),
    measuring('9'.repeat(400)), measuring().replace('O2: 1.25', 'O2: 1.25garbage'),
    measuring().replace('Measuring', 'Unknown'), measuring().replace('Diagnosis: No failure, Diagnosis OK', 'Diagnosis: '),
  ])('rejects malformed or nonfinite complete lines', line => {
    const parser = new TelemetryParser();
    expect(parser.push(`${line}\n`)).toEqual([]);
    expect(parser.rejectedLines).toBe(1);
  });

  it.each([
    ['10.8', '1.000', 'No failure, Diagnosis OK', true],
    ['16.5', '1.000', 'No failure, Diagnosis OK', true],
    ['10.79', '1.000', 'No failure, Diagnosis OK', false],
    ['16.51', '1.000', 'No failure, Diagnosis OK', false],
    ['12.3', '0.000', 'No failure, Diagnosis OK', false],
    ['12.3', '-1.000', 'No failure, Diagnosis OK', false],
    ['12.3', '-------', 'No failure, Diagnosis OK', false],
    ['12.3', '1.000', 'Failure, Low battery', false],
    ['12.3', '1.000', 'No failure, Diagnosis OK extra', false],
  ])('validates battery=%s, lambda=%s, diagnosis=%s', (battery, lambda, diagnosis, valid) => {
    expect(new TelemetryParser().push(`${measuring(battery, lambda, diagnosis)}\n`)[0].valid).toBe(valid);
  });

  it('does not classify a non-Measuring state as valid even with numerical values', () => {
    expect(new TelemetryParser().push(`${measuring().replace('Measuring', 'Adjusting')}\n`)[0].valid).toBe(false);
  });
});

describe('CSV export', () => {
  const startedAt = Date.UTC(2026, 11, 5, 16);

  it('produces a BOM, Excel-DE semicolon CSV, UTC time and elapsed milliseconds', () => {
    const csv = exportCsv([sample()], 14.7, startedAt);
    expect(csv.startsWith('\uFEFFtimestamp_utc;elapsed_ms;')).toBe(true);
    expect(csv).toContain('"2026-12-05T16:00:01.000Z";1000;0,98;14,406;1,25;12,3;');
    expect(csv.endsWith('\r\n')).toBe(true);
  });

  it('keeps invalid records but leaves their lambda and AFR fields empty', () => {
    const csv = exportCsv([sample({ valid: false, state: 'Error' })], 14.7, startedAt);
    expect(csv).toContain(';1000;;;1,25;12,3;"Error";');
    expect(csv).toContain(';false;"";14,7\r\n');
  });

  it('escapes text and prevents formula injection, including after whitespace', () => {
    const csv = exportCsv([sample({ state: '+cmd', diagnosis: ' =HYPERLINK("a;b")\nnext' })], 14.7, startedAt);
    expect(csv).toContain('"\'+cmd"');
    expect(csv).toContain('"\' =HYPERLINK(""a;b"")\nnext"');
  });

  it('labels simulated measurements and preserves the AFR factor in the export', () => {
    const csv = exportCsv([sample()], 14.7, startedAt, 'Demo · simulierte Werte');
    expect(csv).toContain(';source;afr_factor\r\n');
    expect(csv).toContain(';"Demo · simulierte Werte";14,7\r\n');
  });

  it('never emits NaN or Infinity as numerical CSV data', () => {
    const csv = exportCsv([sample({ timestamp: NaN, lambda: Infinity, oxygen: NaN, battery: Infinity })], 14.7, startedAt);
    expect(csv).not.toMatch(/NaN|Infinity/);
    expect(() => exportCsv([], 0, startedAt)).toThrow(RangeError);
    expect(() => exportCsv([], Infinity, startedAt)).toThrow(RangeError);
    expect(() => exportCsv([], 14.7, NaN)).toThrow(RangeError);
  });
});

describe('statistics', () => {
  it('uses only valid, finite positive lambda values', () => {
    expect(statistics([
      sample({ lambda: 0.8 }), sample({ lambda: 1.2 }), sample({ lambda: 3, valid: false }),
      sample({ lambda: null }), sample({ lambda: NaN }), sample({ lambda: Infinity }), sample({ lambda: -1 }),
    ])).toEqual({ count: 2, min: 0.8, max: 1.2, average: 1 });
  });

  it('returns null statistics when no valid measurement exists', () => {
    expect(statistics([])).toEqual({ count: 0, min: null, max: null, average: null });
    expect(statistics([sample({ valid: false })])).toEqual({ count: 0, min: null, max: null, average: null });
  });
});
