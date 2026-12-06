import { describe, expect, it } from 'vitest';
import { exportCombinedCsv } from '../src/core/combined-csv';
import type { Sample } from '../src/core/telemetry';
import type { Session } from '../src/storage';

const session: Session = { id: 'synthetic', startedAt: 10000, endedAt: 20000, source: 'Demo', stoich: 14.7,
  count: 2, validCount: 2, min: 1, max: 1, average: 1, reason: 'Beendet' };
const sample = (timestamp: number, valid = true): Sample => ({ timestamp, lambda: 1, battery: 12, oxygen: 2,
  valid, state: valid ? 'Measuring' : 'Error', diagnosis: valid ? 'OK' : 'Fault', raw: '' });
const rpm = [{ id: 'rpm', label: 'Drehzahl', unit: '/min', timeColumn: 1 }];
describe('combined recording export', () => {
  it('keeps every event, including duplicate lambda timestamps and independent VCDS events', () => {
    const csv = exportCombinedCsv([sample(10000), sample(10000), sample(11000)], [
      { timestamp: 10000, elapsedMs: 0, values: { rpm: 900 } },
      { timestamp: 10500, elapsedMs: 500, values: { rpm: 1200 } },
    ], rpm, session);
    const lines = csv.trim().split('\r\n');
    expect(lines).toHaveLength(6);
    expect(lines[1]).toContain(';"VCDS";0;900;0');
    expect(lines[2]).toContain(';"Lambda";;900;0');
    expect(lines[5]).toContain(';"Lambda";;1200;500');
    expect(csv.startsWith('\uFEFF')).toBe(true);
  });
  it('does not fill earlier rows with future VCDS data or keep expired channels', () => {
    const lines = exportCombinedCsv([sample(10000), sample(15001)], [
      { timestamp: 11000, elapsedMs: 1000, values: { rpm: 1300 } },
    ], rpm, session).trim().split('\r\n');
    expect(lines[1].endsWith(';"Lambda";;;')).toBe(true);
    expect(lines[3].endsWith(';"Lambda";;;')).toBe(true);
  });
  it('uses the saved fuel factor and blanks lambda/AFR after a fault', () => {
    const lines = exportCombinedCsv([sample(10000), sample(11000, false)], [
      { timestamp: 11500, elapsedMs: 1500, values: { rpm: 800 } },
    ], rpm, { ...session, stoich: 9.8 }).trim().split('\r\n');
    expect(lines[1]).toContain(';1;9,8;');
    expect(lines[3]).toContain(';;;2;12;"Error";"Fault";false;');
  });
  it('escapes spreadsheet formula characters in channel names', () => {
    const csv = exportCombinedCsv([], [], [{ ...rpm[0], id: '=danger', label: 'x"y' }], session);
    expect(csv).toContain('"\'=danger: x""y [/min]"');
  });
});
