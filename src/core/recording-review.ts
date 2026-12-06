import type { Sample } from './telemetry';

export interface ReviewPoint {
  readonly sample: Sample;
  readonly sourceIndex: number;
  readonly timestamp: number | null;
  readonly index: number;
}
export interface ReviewTimeline {
  readonly points: readonly ReviewPoint[];
  readonly timedCount: number;
  readonly start: number;
  readonly end: number;
  readonly duration: number;
  readonly missingTimestamps: number;
}
export interface ReviewPlot {
  readonly segments: readonly (readonly ReviewPoint[])[];
  readonly gaps: readonly { start: number; end: number }[];
  readonly low: number;
  readonly high: number;
  readonly validCount: number;
  readonly drawnCount: number;
}

const usableTime = (value: number | null | undefined): value is number => typeof value === 'number' && Number.isFinite(value) && Math.abs(value) <= 8.64e15;
export const drawableSample = (sample: Sample) => sample.valid && sample.lambda !== null && Number.isFinite(sample.lambda) && sample.lambda > 0;

/** Index a copy; preserve original samples and their original positions, including untimed records. */
export function indexRecording(samples: readonly Sample[], startedAt: number, endedAt: number | null): ReviewTimeline {
  const mapped = samples.map((sample, sourceIndex) => ({ sample, sourceIndex, timestamp: usableTime(sample.timestamp) ? sample.timestamp : null }));
  let ordered = true;
  for (let i = 1; i < mapped.length; i++) {
    const before = mapped[i - 1].timestamp; const after = mapped[i].timestamp;
    if ((before === null && after !== null) || (before !== null && after !== null && before > after)) { ordered = false; break; }
  }
  if (!ordered) mapped.sort((a, b) => a.timestamp === null ? b.timestamp === null ? a.sourceIndex - b.sourceIndex : 1 : b.timestamp === null ? -1 : a.timestamp - b.timestamp || a.sourceIndex - b.sourceIndex);
  const points: ReviewPoint[] = mapped.map((point, index) => ({ ...point, index }));
  let timedCount = points.length;
  while (timedCount && points[timedCount - 1].timestamp === null) timedCount--;
  const first = timedCount ? points[0].timestamp! : null;
  const last = timedCount ? points[timedCount - 1].timestamp! : null;
  const start = first === null ? usableTime(startedAt) ? startedAt : 0 : usableTime(startedAt) ? Math.min(first, startedAt) : first;
  const end = Math.max(start, last ?? start, usableTime(endedAt) ? endedAt : start);
  return { points, timedCount, start, end, duration: end - start, missingTimestamps: points.length - timedCount };
}

export function clampSampleIndex(value: number, count: number): number {
  if (!Number.isFinite(count) || count < 1) return -1;
  return Number.isNaN(value) ? 0 : Math.max(0, Math.min(Math.trunc(count) - 1, Math.round(value)));
}

/** Nearest real timestamp, preferring the earlier point on ties; duplicate times remain keyboard-accessible. */
export function nearestSampleIndex(timeline: ReviewTimeline, timestamp: number): number {
  const { points, timedCount } = timeline;
  if (!timedCount || Number.isNaN(timestamp)) return -1;
  const lowerBound = (target: number) => {
    let low = 0; let high = timedCount;
    while (low < high) { const mid = Math.floor((low + high) / 2); if (points[mid].timestamp! < target) low = mid + 1; else high = mid; }
    return low;
  };
  const right = lowerBound(timestamp);
  const selected = right === 0 ? 0 : right >= timedCount ? timedCount - 1
    : timestamp - points[right - 1].timestamp! <= points[right].timestamp! - timestamp ? right - 1 : right;
  return lowerBound(points[selected].timestamp!);
}

export function timelinePosition(timestamp: number, timeline: Pick<ReviewTimeline, 'start' | 'duration'>): number {
  if (!Number.isFinite(timestamp)) return 0.5;
  return timeline.duration <= 0 ? 0.5 : Math.max(0, Math.min(1, (timestamp - timeline.start) / timeline.duration));
}

/** Min/max envelope per horizontal bucket. Mixed invalid buckets become gaps, never connecting over missing data. */
export function buildReviewPlot(timeline: ReviewTimeline, requestedBins = 600, gapMs = 3000): ReviewPlot {
  const bins = Math.max(1, Math.min(2048, Number.isFinite(requestedBins) ? Math.floor(requestedBins) : 600));
  const threshold = Number.isFinite(gapMs) && gapMs >= 0 ? gapMs : 3000;
  type Bucket = { first?: ReviewPoint; last?: ReviewPoint; min?: ReviewPoint; max?: ReviewPoint; blocked: boolean; breakBefore: boolean };
  const buckets: Bucket[] = Array.from({ length: bins }, () => ({ blocked: false, breakBefore: false }));
  const gaps = new Int32Array(bins + 1);
  const bucketIndex = (time: number) => Math.min(bins - 1, Math.floor(timelinePosition(time, timeline) * bins));
  const shade = (start: number, end: number) => { const a = bucketIndex(start); const b = bucketIndex(end); gaps[Math.min(a, b)]++; gaps[Math.max(a, b) + 1]--; };
  let previous: ReviewPoint | null = null; let previousBucket = -1;
  let min = Infinity; let max = -Infinity; let validCount = 0;
  for (let i = 0; i < timeline.timedCount; i++) {
    const point = timeline.points[i]; const time = point.timestamp!;
    const index = bucketIndex(time); const bucket = buckets[index];
    const interrupted = previous !== null && (time - previous.timestamp! > threshold || point.sourceIndex !== previous.sourceIndex + 1);
    if (interrupted) {
      shade(previous!.timestamp!, time);
      if (previousBucket === index) bucket.blocked = true;
      else bucket.breakBefore = true;
    }
    if (!drawableSample(point.sample)) {
      bucket.blocked = true; shade(time, time);
    } else {
      const value = point.sample.lambda!;
      validCount++; min = Math.min(min, value); max = Math.max(max, value);
      bucket.first ??= point; bucket.last = point;
      if (!bucket.min || value < bucket.min.sample.lambda!) bucket.min = point;
      if (!bucket.max || value > bucket.max.sample.lambda!) bucket.max = point;
    }
    previous = point; previousBucket = index;
  }
  const segments: ReviewPoint[][] = []; let segment: ReviewPoint[] = [];
  const finish = () => { if (segment.length) { segments.push(segment); segment = []; } };
  for (const bucket of buckets) {
    if (bucket.blocked) { finish(); continue; }
    if (!bucket.first) continue;
    if (bucket.breakBefore) finish();
    const candidates = [...new Map([bucket.first, bucket.min!, bucket.max!, bucket.last!].map(point => [point.index, point])).values()].sort((a, b) => a.index - b.index);
    segment.push(...candidates);
  }
  finish();
  const ranges: { start: number; end: number }[] = [];
  let open = -1; let level = 0;
  for (let i = 0; i <= bins; i++) {
    if (i < bins) level += gaps[i];
    if (i < bins && level > 0 && open < 0) open = i;
    if ((i === bins || level <= 0) && open >= 0) {
      ranges.push({ start: open / bins, end: i / bins }); open = -1;
    }
  }
  const padding = validCount ? Math.max((max - min) * 0.1, min === max ? Math.abs(min) * 0.05 : 0, 0.01) : 0;
  const low = validCount ? Math.max(0, min - padding) : 0.7;
  const high = validCount ? Math.min(Number.MAX_VALUE, max + padding) : 1.3;
  return { segments, gaps: ranges, low, high: high > low ? high : low + 0.01, validCount, drawnCount: segments.reduce((count, run) => count + run.length, 0) };
}

export function formatReviewTime(milliseconds: number): string {
  if (!Number.isFinite(milliseconds)) return '—';
  const sign = milliseconds < 0 ? '−' : '';
  const value = Math.round(Math.abs(milliseconds));
  const hours = Math.floor(value / 3600000);
  const minutes = Math.floor(value / 60000) % 60;
  const seconds = Math.floor(value / 1000) % 60;
  return `${sign}${hours ? `${hours.toString().padStart(2, '0')}:` : ''}${minutes.toString().padStart(2, '0')}:${seconds.toString().padStart(2, '0')},${(value % 1000).toString().padStart(3, '0')}`;
}

export interface AuxiliarySample { timestamp: number; values: Record<string, number | null>; segment?: number }
interface AuxiliaryPoint { timestamp: number; value: number | null; segment?: number }
export interface AuxiliaryIndex {
  readonly channels: ReadonlyMap<string, readonly AuxiliaryPoint[]>;
  readonly segments: readonly { timestamp: number; segment?: number }[];
}

/** Index sparse VCDS groups separately for each channel; never fill a channel with a future value. */
export function indexAuxiliaryChannels(samples: readonly AuxiliarySample[], channelIds: readonly string[]): AuxiliaryIndex {
  const channels = new Map<string, AuxiliaryPoint[]>(channelIds.map(id => [id, []]));
  const ordered = samples.filter(sample => usableTime(sample.timestamp)).map((sample, index) => ({ sample, index }));
  ordered.sort((a, b) => a.sample.timestamp - b.sample.timestamp || a.index - b.index);
  const segments: { timestamp: number; segment?: number }[] = [];
  for (const { sample } of ordered) {
    segments.push({ timestamp: sample.timestamp, segment: sample.segment });
    for (const [id, value] of Object.entries(sample.values)) {
      const channel = channels.get(id);
      if (channel) channel.push({ timestamp: sample.timestamp, value: typeof value === 'number' && Number.isFinite(value) ? value : null, segment: sample.segment });
    }
  }
  return { channels, segments };
}

export function auxiliaryAtCursor(index: AuxiliaryIndex, channelId: string, timestamp: number | null, maxAgeMs = 3000): { value: number | null; timestamp: number | null; ageMs: number | null } {
  const empty = { value: null, timestamp: null, ageMs: null };
  if (timestamp === null || !usableTime(timestamp)) return empty;
  const channel = index.channels.get(channelId);
  if (!channel?.length) return empty;
  const lastAt = <T extends { timestamp: number }>(points: readonly T[]): T | null => {
    let low = 0; let high = points.length;
    while (low < high) { const mid = Math.floor((low + high) / 2); if (points[mid].timestamp <= timestamp) low = mid + 1; else high = mid; }
    return low ? points[low - 1] : null;
  };
  const point = lastAt(channel);
  if (!point) return empty;
  const ageMs = timestamp - point.timestamp;
  const currentSegment = lastAt(index.segments)?.segment;
  const crossSegment = currentSegment !== undefined && point.segment !== undefined && currentSegment !== point.segment;
  const allowedAge = Number.isFinite(maxAgeMs) && maxAgeMs >= 0 ? maxAgeMs : 3000;
  return { value: ageMs > allowedAge || crossSegment ? null : point.value, timestamp: point.timestamp, ageMs };
}
