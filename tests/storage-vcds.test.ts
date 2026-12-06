import 'fake-indexeddb/auto';
import { describe, expect, it } from 'vitest';
import { finishSession, listSessions, readSamples, readVcdsSamples, saveSample, saveSession, saveVcdsSamples, type Session } from '../src/storage';

const make = (id: string): Session => ({ id, startedAt: 1000, endedAt: null, source: 'USB · Test', stoich: 14.7,
  count: 0, validCount: 0, min: null, max: null, average: null, reason: 'Offen' });
describe('VCDS recording storage compatibility', () => {
  it('retains existing lambda samples and keeps the independent VCDS stream separate', async () => {
    const id = 'vcds-separated';
    await saveSession(make(id));
    const sample = { timestamp: 1000, battery: 12, oxygen: 1, lambda: 1, state: 'Measuring', diagnosis: 'OK', valid: true, raw: '' };
    await saveSample(id, sample);
    await saveVcdsSamples(id, [{ timestamp: 1100, elapsedMs: 100, values: { rpm: 900 } }], [{ id: 'rpm', label: 'Drehzahl', unit: '/min', timeColumn: 1 }]);
    expect(await readSamples(id)).toEqual([sample]);
    expect(await readVcdsSamples(id)).toHaveLength(1);
    const stored = (await listSessions()).find(s => s.id === id)!;
    expect(stored.count).toBe(1); expect(stored.validCount).toBe(1); expect(stored.vcdsCount).toBe(1);
    expect(stored.vcdsChannels?.[0].id).toBe('rpm');
  });
  it('rejects additions after finalization and preserves the previously saved rows', async () => {
    const id = 'vcds-finished';
    await saveSession(make(id));
    await finishSession(id, 2000, 'Beendet');
    await expect(saveVcdsSamples(id, [{ timestamp: 1100, elapsedMs: 100, values: { rpm: 1000 } }], [])).rejects.toThrow();
    expect(await readVcdsSamples(id)).toEqual([]);
  });
});
