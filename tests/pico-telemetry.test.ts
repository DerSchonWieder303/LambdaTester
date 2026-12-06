import { describe, expect, it } from 'vitest';
import { TelemetryParser, exportCsv } from '../src/core/telemetry';
import { exportCombinedCsv } from '../src/core/combined-csv';
import type { Session } from '../src/storage';

const base = 'VBattery[V]: 12.02 O2: ----- Lambda: 0.980 StateTx: Measuring Diagnosis: No failure, Diagnosis OK';
const pico = (rpm = '3200', pack = '9.95') => `${base} RPM: ${rpm} Pack[V]: ${pack}\r\n`;
describe('Pico telemetry with ignition pickup', () => {
  it('reassembles BLE fragments and keeps pack voltage independent of the sensor rail', () => {
    const parser = new TelemetryParser();
    const bytes = new TextEncoder().encode(pico());
    const samples = [];
    for (let i = 0; i < bytes.length; i += 20) samples.push(...parser.push(bytes.slice(i, i + 20), 10000));
    expect(samples).toHaveLength(1);
    expect(samples[0]).toMatchObject({ valid: true, lambda: 0.98, battery: 12.02,
      batteryPack: 9.95, oxygen: null, rpm: 3200, timestamp: 10000 });
    expect(samples[0].diagnosis).toBe('No failure, Diagnosis OK');
    expect(parser.rejectedLines).toBe(0);
  });
  it('keeps independently measured RPM while lambda is invalid during warmup', () => {
    const sample = new TelemetryParser().push(pico().replace('Measuring', 'Heating'), 10000)[0];
    expect(sample.valid).toBe(false);
    expect(sample.rpm).toBe(3200);
    expect(exportCsv([sample], 14.7, 10000)).toContain(';;;');
    expect(exportCsv([sample], 14.7, 10000)).toContain(';3200;9,95\r\n');
  });
  it('supports zero RPM and explicit missing values without inventing oxygen', () => {
    expect(new TelemetryParser().push(pico('0'))[0].rpm).toBe(0);
    expect(new TelemetryParser().push(pico('-----', '-----'))[0]).toMatchObject({ rpm: null, batteryPack: null, oxygen: null });
  });
  it.each([pico('-1'), pico('50001'), pico('NaN'), pico('3200', '16'),
    `${base} RPM: 1200\n`, `${base} Pack[V]: 11.5\n`, `${base} RPM: 1200 Pack[V]: 11.5 junk\n`])('rejects malformed or out-of-range extensions', line => {
    const parser = new TelemetryParser();
    expect(parser.push(line)).toEqual([]);
    expect(parser.rejectedLines).toBe(1);
  });
  it('preserves the original UNO sample and CSV format', () => {
    const [sample] = new TelemetryParser().push(base + '\n', 10000);
    expect(sample).not.toHaveProperty('rpm');
    expect(sample).not.toHaveProperty('batteryPack');
    expect(exportCsv([sample], 14.7, 10000).split('\r\n')[0]).toBe('\uFEFFtimestamp_utc;elapsed_ms;lambda;afr;oxygen_pct;battery_v;state;diagnosis;valid;source;afr_factor');
  });
  it('exports the pickup as a separate source column alongside VCDS and expires it with the original sample', () => {
    const samples = new TelemetryParser().push(pico(), 10000);
    const session: Session = { id: 'pico', startedAt: 10000, endedAt: 14000, source: 'Pico', stoich: 14.7,
      count: 1, validCount: 1, min: 0.98, max: 0.98, average: 0.98, reason: 'Beendet' };
    const csv = exportCombinedCsv(samples, [{ timestamp: 14000, elapsedMs: 4000, values: { rpm: 800 } }],
      [{ id: 'rpm', label: 'VCDS Drehzahl', unit: '/min', timeColumn: 1 }], session);
    const lines = csv.trim().split('\r\n');
    expect(lines[0]).toContain('"pickup_rpm";"battery_pack_v"');
    expect(lines[1]).toMatch(/;3200;9,95$/);
    expect(lines[2]).toMatch(/;800;0;;$/);
  });
});
