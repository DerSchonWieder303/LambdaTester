export interface VcdsChannel { id: string; label: string; unit: string; timeColumn: number }
export interface VcdsSample {
  timestamp: number;
  elapsedMs: number;
  values: Record<string, number | null>;
  segment?: number;
}
export interface VcdsHeader { channels: VcdsChannel[]; timeColumns: number[]; delimiter: string }
export interface VcdsResult {
  channels: VcdsChannel[];
  samples: VcdsSample[];
  warnings: string[];
  segmentCount: number;
  headerText: string;
  trailingHeaderAfterData: boolean;
}

const MAX_CHANNELS = 64;
const MAX_RECORDS = 250_000;
const MAX_EVENTS = 250_000;
const MAX_TEXT = 10 * 1024 * 1024;
const MAX_COLUMNS = 256;
const MAX_FIELD = 16_384;
const timeLabel = /^(?:TIME|STAMP|TIMESTAMP|TIME\s*STAMP|ZEIT|ZEIT\s*STAMP|ZEITSTEMPEL|ZEIT\s*MARKE)$/i;
const identifier = /\b((?:IDE|ENG|MAS)\d+(?:[-_.][A-Z0-9]+)*)\b/i;
const numberText = /^[+-]?(?:\d+(?:[.,]\d+)?|[.,]\d+)(?:e[+-]?\d+)?$/i;
const units = new Set(['/min', '1/min', 'rpm', '%', 'v', 'a', 'w', 'kw', 'nm', '°c', '°f', '°',
  '°btdc', '°atdc', 'bar', 'mbar', 'hpa', 'kpa', 'pa', 'g', 'kg', 'mg', 'm', 'mm', 'km',
  'km/h', 'mph', 'm/s', 'g/s', 'kg/h', 'mg/str', 'mg/stroke', 'mg/hub', 'ms', 's', 'l/h', 'l/min']);
const clean = (value: string | undefined) => (value ?? '').trim().replace(/\s+/g, ' ');
const isTime = (value: string) => timeLabel.test(clean(value));
const isUnit = (value: string) => units.has(clean(value).toLowerCase())
  || (/^[^\s]{1,20}$/.test(clean(value)) && /[/°µμ²³]/.test(value));

interface CsvRecord { cells: string[]; start: number; end: number; invalid: boolean; incomplete?: boolean }
interface Field { channel: VcdsChannel; column: number }
interface Layout { fields: Field[]; timeColumns: number[]; width: number }

/** CSV records are complete only after CR/LF outside quoted fields. */
function* records(text: string, delimiter: string): Generator<CsvRecord> {
  let cells: string[] = [], field = '', quoted = false, afterQuote = false, invalid = false, start = 0;
  const append = (character: string) => { if (field.length < MAX_FIELD) field += character; else invalid = true; };
  const finishField = () => {
    if (cells.length < MAX_COLUMNS) cells.push(field); else invalid = true;
    field = ''; afterQuote = false;
  };
  for (let index = 0; index < text.length; index += 1) {
    const character = text[index];
    if (character === '\0') invalid = true;
    if (quoted) {
      if (character === '"') {
        if (text[index + 1] === '"') { append('"'); index += 1; }
        else { quoted = false; afterQuote = true; }
      } else append(character);
      continue;
    }
    if (character === delimiter) { finishField(); continue; }
    if (character === '\n' || character === '\r') {
      finishField();
      if (character === '\r' && text[index + 1] === '\n') index += 1;
      yield { cells, start, end: index + 1, invalid };
      cells = []; field = ''; afterQuote = false; invalid = false; start = index + 1;
    } else if (character === '"' && !afterQuote && !field.trim()) {
      field = ''; quoted = true;
    } else if (afterQuote) {
      if (!/\s/.test(character)) invalid = true;
    } else {
      if (character === '"') invalid = true;
      append(character);
    }
  }
  if (text.slice(start).trim()) yield { cells: [], start, end: text.length, invalid, incomplete: true };
}

function delimiterFor(text: string): string {
  let best = ',', bestScore = -1;
  const prefix = text.slice(0, 131_072);
  for (const delimiter of [',', ';', '\t']) {
    let score = 0, count = 0;
    for (const row of records(prefix, delimiter)) {
      if (++count > 100 || row.incomplete) break;
      if (!row.invalid) score = Math.max(score, row.cells.filter(isTime).length * 100 + (row.cells.some(isTime) ? row.cells.length : 0));
    }
    if (score > bestScore) { best = delimiter; bestScore = score; }
  }
  return best;
}

function numeric(value: string | undefined): number | null {
  const normalized = clean(value);
  if (!numberText.test(normalized)) return null;
  const number = Number(normalized.replace(',', '.'));
  return Number.isFinite(number) ? number : null;
}

function elapsed(value: string | undefined): number | null {
  const seconds = numeric(value);
  if (seconds === null || seconds < 0 || !Number.isSafeInteger(Math.round(seconds * 1000))) return null;
  return Math.round(seconds * 1000);
}

function timeColumns(rows: CsvRecord[]): number[] {
  const found = new Set<number>();
  for (const row of rows) row.cells.forEach((value, column) => { if (isTime(value)) found.add(column); });
  return [...found].sort((a, b) => a - b);
}

function looksLikeData(row: CsvRecord, times: number[]): boolean {
  // The leading marker is empty or numeric. Dates, ECU descriptions and metadata
  // must not be interpreted as readings just because one cell contains a number.
  return times.length > 0 && row.cells.slice(0, times[0]).every(value => !clean(value) || /^\d+$/.test(clean(value)))
    && times.some(column => elapsed(row.cells[column]) !== null);
}

function headerLayout(rows: CsvRecord[], firstData?: CsvRecord): Layout {
  const times = timeColumns(rows);
  const structural = rows.filter(row => {
    const first = clean(row.cells[0]);
    return (!first || isTime(first) || /^(?:Marker|Markierung|MARKE)$/i.test(first))
      && !row.cells.some(value => /\b(?:Group|Gruppe)\s*[A-Z]\s*:/i.test(value));
  });
  let width = 0;
  for (const row of structural) row.cells.forEach((value, column) => {
    if (clean(value) && !/^'?(?:\d{3}|[GF]\d+)'?$/i.test(clean(value))) width = Math.max(width, column + 1);
  });
  const fields: Field[] = [];
  const used = new Set<string>();
  times.forEach((timeColumn, groupIndex) => {
    const limit = times[groupIndex + 1] ?? width;
    // Older MWB exports place "Group A:" one column before its TIME stamp.
    const groupStart = Math.max(0, timeColumn - 1);
    const groupRows = rows.filter(row => row.cells.slice(groupStart, limit).some(value => /\b(?:Group|Gruppe)\s*[A-Z]\s*:/i.test(value)));
    const groupCells = groupRows.flatMap(row => row.cells.slice(groupStart, limit));
    const blockCode = groupCells.map(clean).map(value => /^'?(\d{3})'?$/.exec(value)?.[1]).find(Boolean);
    const groupLetter = groupCells.map(value => /\b(?:Group|Gruppe)\s*([A-Z])\s*:/i.exec(value)?.[1]).find(Boolean);
    for (let column = timeColumn + 1; column < limit; column += 1) {
      const candidates = rows.filter(row => {
        const first = clean(row.cells[0]);
        return (!first || isTime(first) || /^(?:Marker|Markierung|MARKE)$/i.test(first))
          && !row.cells.some(value => /\b(?:Group|Gruppe)\s*[A-Z]\s*:/i.test(value));
      }).map(row => clean(row.cells[column])).filter(Boolean);
      const code = candidates.map(value => identifier.exec(value)?.[1]).find(Boolean);
      const unit = [...candidates].reverse().find(isUnit) ?? '';
      const labels = [...new Set(candidates.filter(value => !isTime(value) && !isUnit(value)
        && !identifier.test(value) && !/^'?(?:\d{3}|[GF]\d+)'?$/i.test(value)))];
      // Entirely blank spacer columns are not synthetic measurements.
      if (!labels.length && !unit && !code && numeric(firstData?.cells[column]) === null) continue;
      const prefix = code?.toLowerCase() ?? (blockCode ? `mwb-${blockCode}` : groupLetter ? `group-${groupLetter.toLowerCase()}` : `group-${groupIndex + 1}`);
      const base = `${prefix}-f${column - timeColumn}`;
      const id = used.has(base) ? `${base}-t${timeColumn}` : base;
      used.add(id);
      fields.push({ column, channel: { id, label: labels.join(' / ').slice(0, 200) || `Feld ${column - timeColumn}`,
        unit, timeColumn } });
    }
  });
  return { fields, timeColumns: times, width };
}

/**
 * Read-only VCDS CSV import. TIME columns are separate event clocks, never one
 * row-wide timestamp. On a reset, original elapsed times are retained and segment
 * increments. Values from another TIME group are never carried forward.
 * headerText is the complete original prefix preceding the first data record;
 * callers may parse headerText + newly completed records for incremental tails.
 */
export function parseVcdsCsv(text: string, anchorEpochMs = 0): VcdsResult {
  if (!Number.isFinite(anchorEpochMs)) throw new RangeError('VCDS anchorEpochMs must be finite');
  const result: VcdsResult = { channels: [], samples: [], warnings: [], segmentCount: 0, headerText: '', trailingHeaderAfterData: false };
  const warn = (message: string) => { if (!result.warnings.includes(message) && result.warnings.length < 16) result.warnings.push(message); };
  if (text.length > MAX_TEXT) { warn('VCDS-Text überschreitet das Limit von 10 MiB.'); return result; }
  const source = text.replace(/^\uFEFF/, '');
  const delimiter = delimiterFor(source);
  let context: CsvRecord[] = [], pending: CsvRecord[] | null = null, layout: Layout | null = null;
  let segment = 0, seenData = false, firstDataStart: number | null = null, completeEnd = 0, count = 0;
  const previousTimes = new Map<number, number>();
  const channelMap = new Map<string, VcdsChannel>();
  function register(next: Layout): Layout {
    next.fields = next.fields.filter(field => {
      if (channelMap.has(field.channel.id)) return true;
      if (channelMap.size >= MAX_CHANNELS) { warn('VCDS-Kanallimit von 64 erreicht; weitere Kanäle ausgelassen.'); return false; }
      channelMap.set(field.channel.id, field.channel);
      return true;
    });
    next.timeColumns = next.timeColumns.filter(column => next.fields.some(field => field.channel.timeColumn === column));
    return next;
  }
  for (const row of records(source, delimiter)) {
    if (row.incomplete) { warn('Letzte CSV-Zeile ist noch nicht abgeschlossen und wird bis zum Zeilenende zurückgehalten.'); break; }
    completeEnd = row.end;
    if (++count > MAX_RECORDS) { warn('VCDS-Zeilenlimit von 250000 erreicht.'); break; }
    if (row.invalid) { warn('Ungültige CSV-Zeile mit fehlerhaften Anführungszeichen oder überlangen Feldern ausgelassen.'); continue; }
    if (!row.cells.some(value => clean(value))) continue;
    const expectedClocks = pending ? timeColumns(pending) : layout?.timeColumns ?? [];
    if (row.cells.some(isTime) && !looksLikeData(row, expectedClocks)) {
      pending = pending ? [...pending, row] : [...context, row];
      context = [];
      if (pending.length > 40) { warn('VCDS-Kopfbereich ist zu lang oder uneindeutig.'); pending = null; }
      continue;
    }
    if (pending) {
      if (looksLikeData(row, timeColumns(pending))) {
        const next = register(headerLayout(pending, row));
        if (seenData) { segment += 1; warn('Neuer VCDS-Kopfbereich: separates Segment erkannt, Zeitwerte werden nicht automatisch verschoben.'); }
        previousTimes.clear(); layout = next; pending = null;
      } else {
        pending.push(row);
        if (pending.length > 40) { warn('VCDS-Kopfbereich ist zu lang oder uneindeutig.'); pending = null; }
        continue;
      }
    }
    if (!layout || !looksLikeData(row, layout.timeColumns)) {
      context.push(row); if (context.length > 10) context.shift();
      if (layout) warn('Zeilen ohne eindeutigen VCDS-Zeitstempel ausgelassen.');
      continue;
    }
    if (row.cells.length < layout.width || row.cells.slice(layout.width).some(value => clean(value))) {
      warn('CSV-Spaltenzahl passt nicht zum VCDS-Kopfbereich; Zeile ausgelassen.'); continue;
    }
    if (firstDataStart === null) firstDataStart = row.start;
    const clocks = layout.timeColumns.map(column => ({ column, ms: elapsed(row.cells[column]) }));
    if (clocks.some(clock => clock.ms !== null && previousTimes.has(clock.column) && clock.ms < previousTimes.get(clock.column)!)) {
      segment += 1; previousTimes.clear();
      warn('VCDS-Zeitstempel wurden zurückgesetzt: separates Segment erkannt, keine automatische zeitliche Verkettung.');
    }
    for (const { column, ms } of clocks) {
      if (ms === null) { warn('Messwertgruppe ohne gültigen Zeitstempel ausgelassen.'); continue; }
      const values: Record<string, number | null> = {};
      for (const field of layout.fields.filter(field => field.channel.timeColumn === column)) values[field.channel.id] = numeric(row.cells[field.column]);
      const timestamp = anchorEpochMs + ms;
      if (!Number.isFinite(timestamp) || !Number.isSafeInteger(Math.round(timestamp))) { warn('Zeitstempel außerhalb des unterstützten Bereichs ausgelassen.'); continue; }
      result.samples.push({ timestamp, elapsedMs: ms, values, segment });
      previousTimes.set(column, ms); seenData = true;
      if (result.samples.length >= MAX_EVENTS) break;
    }
    context = [];
    if (result.samples.length >= MAX_EVENTS) { warn('VCDS-Ereignislimit von 250000 erreicht.'); break; }
  }
  if (pending) {
    register(headerLayout(pending));
    // A repeated header can be the last complete record in a streamed chunk.
    // Tell tail readers before the next chunk's first new-segment data arrives.
    result.trailingHeaderAfterData = seenData;
  }
  result.channels = [...channelMap.values()];
  result.headerText = source.slice(0, firstDataStart ?? completeEnd);
  result.segmentCount = seenData ? segment + 1 : 0;
  result.samples.sort((a, b) => a.timestamp - b.timestamp);
  if (!result.channels.length) warn('Kein eindeutiger VCDS-TIME/ZEIT-STAMP-Kopf mit Messkanälen erkannt.');
  return result;
}
