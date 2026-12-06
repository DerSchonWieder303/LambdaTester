import { describe, expect, it } from 'vitest';
import { appendVcdsChunk, completeVcdsRecords, createVcdsLogState } from '../src/components/VcdsPanel';
import { parseVcdsCsv } from '../src/core/vcds';

const header = 'Marker,TIME,Loc. IDE00021,TIME,Loc. IDE00191,\r\n,STAMP,Engine speed,STAMP,Pressure,\r\n,,/min,,bar,\r\n';
const row = (a: string, b: string, rpm = 900) => `,${a},${rpm},${b},1.2,\r\n`;
const append = (log: ReturnType<typeof createVcdsLogState>, text: string) => appendVcdsChunk(log,
  { type: 'chunk', text, fileName: 'live.csv', encoding: 'utf-8', updatedAt: Date.now() });

describe('VCDS streaming and reset data preservation', () => {
  it('returns the original mapped prefix before an in-chunk time reset and invalidates the anchor', () => {
    const log = createVcdsLogState();
    expect(append(log, header + row('10', '10.1'))).toEqual([]);
    log.anchor = 100000;
    const samples = append(log, row('11', '11.1', 1100) + row('0.1', '0.2', 700));
    expect(samples.map(sample => sample.timestamp)).toEqual([111000, 111100]);
    expect(samples.map(sample => sample.segment)).toEqual([0, 0]);
    expect(samples[0].values).toEqual({ 'ide00021-f1': 1100 });
    expect(log.count).toBe(4);
    expect(log.blocked).toBe(true);
    expect(log.anchor).toBeNull();
    expect(append(log, row('1', '1.1'))).toEqual([]);
  });

  it('preserves the valid prefix before a repeated header and discards the next segment', () => {
    const log = createVcdsLogState();
    append(log, header + row('1', '1.1'));
    log.anchor = 100000;
    const samples = append(log, row('2', '2.1') + header + row('3', '3.1'));
    expect(samples.map(sample => sample.timestamp)).toEqual([102000, 102100]);
    expect(log.blocked).toBe(true);
    expect(log.anchor).toBeNull();
  });

  it('detects an appended header at the end of one chunk before its data arrives in another', () => {
    const parsed = parseVcdsCsv(header + row('1', '1.1') + header);
    expect(parsed.segmentCount).toBe(1);
    expect(parsed.trailingHeaderAfterData).toBe(true);
    const log = createVcdsLogState();
    append(log, header + row('1', '1.1'));
    log.anchor = 100000;
    const samples = append(log, row('2', '2.1') + header);
    expect(samples.map(sample => sample.timestamp)).toEqual([102000, 102100]);
    expect(log.blocked).toBe(true);
    expect(log.anchor).toBeNull();
    expect(append(log, row('3', '3.1'))).toEqual([]);
  });

  it('rejects a header beginning the next chunk and cross-chunk clock resets without retiming', () => {
    const repeated = createVcdsLogState();
    append(repeated, header + row('10', '10.1'));
    repeated.anchor = 100000;
    expect(append(repeated, header + row('11', '11.1'))).toEqual([]);
    expect(repeated.blocked).toBe(true);
    const reset = createVcdsLogState();
    append(reset, header + row('10', '10.1'));
    reset.anchor = 100000;
    expect(append(reset, row('0.1', '0.2'))).toEqual([]);
    expect(reset.blocked).toBe(true);
    expect(reset.anchor).toBeNull();
  });

  it('keeps independent TIME groups sparse and holds quoted or partial records until complete', () => {
    const log = createVcdsLogState();
    const multiline = header.replace('Engine speed', '"Engine\nspeed"');
    append(log, multiline.slice(0, 70));
    append(log, multiline.slice(70) + row('1', '0.9'));
    expect(log.blocked).toBe(false);
    expect(log.header).toBe(multiline);
    log.anchor = 100000;
    expect(append(log, ',1.2,10')).toEqual([]);
    const samples = append(log, '00,1.1,1.2,\r\n');
    expect(samples.map(sample => Object.keys(sample.values))).toEqual([['ide00191-f1'], ['ide00021-f1']]);
    expect(samples.map(sample => sample.timestamp)).toEqual([101100, 101200]);
    expect(log.blocked).toBe(false);
    expect(log.header).toBe(multiline);
    expect(log.carry).toBe('');
    expect(completeVcdsRecords('a,"b\nc",d\r\n1,"2""3')).toEqual({ complete: 'a,"b\nc",d\r\n', carry: '1,"2""3' });
  });
});
