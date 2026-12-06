import { describe, expect, it } from 'vitest';
import { parseVcdsCsv } from '../src/core/vcds';

const classicHeader = [
  'VCDS CSV Testdaten',
  ['Marker', 'Group A:', "'003'", '', '', '', 'Group B:', "'031'", ''].join(','),
  ['', '', 'Drehzahl', 'Luftmasse', 'Drossel', 'Zündwinkel', '', 'Lambda Soll', 'Lambda Ist'].join(','),
  ['', 'TIME', '', '', '', '', 'TIME', '', ''].join(','),
  ['', 'STAMP', '/min', 'g/s', '%', '°BTDC', 'STAMP', '', ''].join(','),
].join('\r\n') + '\r\n';
const classicRow = (a = '1.00', b = '1.12') => ['', a, '1000', '8.1', '20', '4.0', b, '1.00', '0.98'].join(',') + '\r\n';
const advancedHeader = 'Marker,TIME,Loc. IDE00021,TIME,Loc. IDE00191,\n,STAMP,Engine speed,STAMP,Pressure,\n,,/min,,bar,\n';

describe('parseVcdsCsv', () => {
  it('keeps classic measuring-block clocks separate and assigns stable group/field IDs', () => {
    const parsed = parseVcdsCsv(classicHeader + classicRow() + classicRow('2.00', '2.12'), 10000);
    expect(parsed.channels).toHaveLength(6);
    expect(parsed.channels[0]).toEqual({ id: 'mwb-003-f1', label: 'Drehzahl', unit: '/min', timeColumn: 1 });
    expect(parsed.channels[4]).toEqual({ id: 'mwb-031-f1', label: 'Lambda Soll', unit: '', timeColumn: 6 });
    expect(parsed.samples.map(sample => sample.timestamp)).toEqual([11000, 11120, 12000, 12120]);
    expect(parsed.samples[0].values).toEqual({ 'mwb-003-f1': 1000, 'mwb-003-f2': 8.1, 'mwb-003-f3': 20, 'mwb-003-f4': 4 });
    expect(parsed.samples[1].values).toEqual({ 'mwb-031-f1': 1, 'mwb-031-f2': 0.98 });
    expect(parsed.segmentCount).toBe(1);
    expect(parsed.warnings).toEqual([]);
    expect(parsed.headerText).toBe(classicHeader);
  });

  it('reads advanced IDE channels, semicolon CSV, decimal commas and escaped quotes', () => {
    const input = 'Marker;ZEIT;Loc. IDE00021;ZEIT;Loc. IDE00191;\n;STAMP;Drehzahl;STAMP;"Druck; ""Ist""";\n;;/min;;bar;\n;0,25;900;0,32;1,05;\n';
    const parsed = parseVcdsCsv(input);
    expect(parsed.channels.map(channel => channel.id)).toEqual(['ide00021-f1', 'ide00191-f1']);
    expect(parsed.channels[1].label).toBe('Druck; "Ist"');
    expect(parsed.samples).toEqual([
      { timestamp: 250, elapsedMs: 250, values: { 'ide00021-f1': 900 }, segment: 0 },
      { timestamp: 320, elapsedMs: 320, values: { 'ide00191-f1': 1.05 }, segment: 0 },
    ]);
  });

  it('recognizes classic group labels placed before their TIME columns', () => {
    const shifted = classicHeader.replace(
      ['Marker', 'Group A:', "'003'", '', '', '', 'Group B:', "'031'", ''].join(','),
      ['Group A:', "'003'", '', '', '', 'Group B:', "'031'", '', ''].join(','),
    );
    const parsed = parseVcdsCsv(shifted + classicRow());
    expect(parsed.channels[0].id).toBe('mwb-003-f1');
    expect(parsed.channels[4].id).toBe('mwb-031-f1');
    expect(parsed.samples).toHaveLength(2);
  });

  it('handles tabs and multiline quoted field labels as complete CSV records', () => {
    const parsed = parseVcdsCsv('Marker\tTIME\tLoc. IDE00191\r\n\tSTAMP\t"Druck\nIst"\r\n\t\tbar\r\n\t0.5\t1.2\r\n');
    expect(parsed.channels[0].label).toBe('Druck Ist');
    expect(parsed.samples[0].values).toEqual({ 'ide00191-f1': 1.2 });
  });

  it('accepts quoted decimal commas in comma CSV without partial numeric coercion', () => {
    const header = 'Marker,TIME,Loc. IDE00191\n,STAMP,Pressure\n,,bar\n';
    const parsed = parseVcdsCsv(header + ',0.10,"1,23"\n,0.20,12rpm\n,0.30,N/A\n,0.40,1.2e2\n');
    expect(parsed.samples.map(sample => sample.values['ide00191-f1'])).toEqual([1.23, null, null, 120]);
  });

  it('does not guess a timestamp mapping for unrelated CSV', () => {
    const parsed = parseVcdsCsv('Date,RPM,Lambda\n2026-12-06,900,1.01\n');
    expect(parsed.channels).toEqual([]);
    expect(parsed.samples).toEqual([]);
    expect(parsed.segmentCount).toBe(0);
    expect(parsed.warnings.join(' ')).toContain('Kein eindeutiger');
  });

  it('accepts an explicit TIME column without a leading marker column', () => {
    const parsed = parseVcdsCsv('TIME,Engine speed,Pressure\nSTAMP,rpm,bar\n0.1,900,1.2\n');
    expect(parsed.channels[0]).toMatchObject({ label: 'Engine speed', timeColumn: 0 });
    expect(parsed.samples[0]).toMatchObject({ elapsedMs: 100, values: { 'group-1-f1': 900, 'group-1-f2': 1.2 } });
  });

  it('marks a reset once per row, retaining original elapsed times and stable timestamp order', () => {
    const parsed = parseVcdsCsv(classicHeader + classicRow('10', '10.12') + classicRow('0.1', '0.2'), 50000);
    expect(parsed.segmentCount).toBe(2);
    expect(parsed.samples.map(sample => [sample.elapsedMs, sample.segment])).toEqual([[100, 1], [200, 1], [10000, 0], [10120, 0]]);
    expect(parsed.samples[0].timestamp).toBe(50100);
    expect(parsed.warnings.join(' ')).toContain('zurückgesetzt');
  });

  it('treats a repeated appended header as a new segment and retains the channel IDs', () => {
    const parsed = parseVcdsCsv(classicHeader + classicRow() + classicHeader + classicRow('2', '2.12'));
    expect(parsed.segmentCount).toBe(2);
    expect(parsed.channels).toHaveLength(6);
    expect(parsed.samples.map(sample => sample.segment)).toEqual([0, 0, 1, 1]);
    expect(parsed.headerText).toBe(classicHeader);
  });

  it('withholds incomplete tail records and supports incremental parsing using headerText', () => {
    const first = parseVcdsCsv(advancedHeader + ',0.1,1000,0.2,1.1,\n,0.3,12');
    expect(first.samples).toHaveLength(2);
    expect(first.warnings.join(' ')).toContain('zurückgehalten');
    expect(first.headerText).toBe(advancedHeader);
    const chunk = ',0.3,1200,0.4,1.2,\n';
    const incremental = parseVcdsCsv(first.headerText + chunk);
    const full = parseVcdsCsv(advancedHeader + ',0.1,1000,0.2,1.1,\n' + chunk);
    expect(incremental.channels).toEqual(full.channels);
    expect(incremental.samples).toEqual(full.samples.slice(-2));
  });

  it('withholds an unterminated quoted tail and skips malformed column counts', () => {
    const parsed = parseVcdsCsv(advancedHeader + ',0.1,900,0.2,1,23\n,0.3,950\n,0.4,"unfinished\n');
    expect(parsed.samples).toEqual([]);
    expect(parsed.warnings.join(' ')).toContain('Spaltenzahl');
    expect(parsed.warnings.join(' ')).toContain('zurückgehalten');
  });

  it('does not turn appended metadata dates into readings', () => {
    const parsed = parseVcdsCsv(advancedHeader + ',1.0,1000,1.1,1.2,\nSunday,06,December,2026\nVCDS Version,26.9\n');
    expect(parsed.samples).toHaveLength(2);
  });

  it('does not misread a nonnumeric TIME status value as a new header', () => {
    const parsed = parseVcdsCsv(advancedHeader + ',0.1,900,0.2,TIME,\n,0.3,950,0.4,1.1,\n');
    expect(parsed.samples).toHaveLength(4);
    expect(parsed.segmentCount).toBe(1);
    expect(parsed.samples[1].values).toEqual({ 'ide00191-f1': null });
  });

  it('distinguishes repeated labels and duplicate IDE fields without overwriting values', () => {
    const parsed = parseVcdsCsv('Marker,TIME,Loc. IDE00021,TIME,Loc. IDE00021\n,STAMP,Actual,STAMP,Actual\n,,rpm,,rpm\n,0.1,900,0.2,950\n');
    expect(parsed.channels.map(channel => channel.id)).toEqual(['ide00021-f1', 'ide00021-f1-t3']);
    expect(parsed.samples[0].values).toEqual({ 'ide00021-f1': 900 });
    expect(parsed.samples[1].values).toEqual({ 'ide00021-f1-t3': 950 });
  });

  it('limits channels and rejects oversized input without unbounded parsing', () => {
    const header = ['Marker', ...Array.from({ length: 65 }, (_, index) => ['TIME', `Loc. IDE${String(index).padStart(5, '0')}`]).flat()].join(',');
    const labels = ['', ...Array.from({ length: 65 }, () => ['STAMP', 'Value']).flat()].join(',');
    const units = ['', ...Array.from({ length: 65 }, () => ['', '%']).flat()].join(',');
    const row = ['', ...Array.from({ length: 65 }, (_, index) => [(index / 100).toFixed(2), '1']).flat()].join(',');
    const parsed = parseVcdsCsv([header, labels, units, row, ''].join('\n'));
    expect(parsed.channels).toHaveLength(64);
    expect(parsed.samples).toHaveLength(64);
    expect(parsed.warnings.join(' ')).toContain('Kanallimit');
    expect(parseVcdsCsv(' '.repeat(10 * 1024 * 1024 + 1)).warnings.join(' ')).toContain('10 MiB');
  });

  it('limits logical CSV records and validates the epoch anchor', () => {
    const parsed = parseVcdsCsv(advancedHeader + '\n'.repeat(250001));
    expect(parsed.warnings.join(' ')).toContain('Zeilenlimit');
    expect(() => parseVcdsCsv('', NaN)).toThrow(RangeError);
  });
});
