import { describe, expect, it } from 'vitest';
import type { Sample } from '../src/core/telemetry';
import { auxiliaryAtCursor, buildReviewPlot, clampSampleIndex, formatReviewTime, indexAuxiliaryChannels, indexRecording, nearestSampleIndex, timelinePosition } from '../src/core/recording-review';

const sample = (timestamp: number, lambda: number | null = 1, valid = true): Sample => ({ timestamp, lambda, valid, battery: 12.1, oxygen: 1.2, state: valid ? 'Measuring' : 'Error', diagnosis: valid ? 'No failure, Diagnosis OK' : 'Failure, Low battery', raw: '' });

describe('recording cursor', () => {
  it('handles empty, single and zero-duration recordings', () => {
    const empty = indexRecording([], 1000, null);
    expect(nearestSampleIndex(empty, 1000)).toBe(-1);
    expect(clampSampleIndex(3, 0)).toBe(-1);
    expect(buildReviewPlot(empty).validCount).toBe(0);
    const single = indexRecording([sample(1000)], 1000, 1000);
    expect(single.duration).toBe(0);
    expect(nearestSampleIndex(single, -Infinity)).toBe(0);
    expect(nearestSampleIndex(single, Infinity)).toBe(0);
    expect(timelinePosition(1000, single)).toBe(0.5);
    expect(buildReviewPlot(single).segments[0]).toHaveLength(1);
  });

  it('selects original samples without interpolation and chooses the earlier timestamp on ties', () => {
    const source = [sample(1000, 0.8), sample(1300, 1.2), sample(2200, 0.9)];
    const timeline = indexRecording(source, 900, 2400);
    expect(nearestSampleIndex(timeline, 1150)).toBe(0);
    expect(nearestSampleIndex(timeline, 1151)).toBe(1);
    expect(nearestSampleIndex(timeline, 2190)).toBe(2);
    expect(timeline.points[1].sample).toBe(source[1]);
    expect(source.map(point => point.timestamp)).toEqual([1000, 1300, 2200]);
    expect(timeline.start).toBe(900); expect(timeline.end).toBe(2400);
  });

  it('sorts a copy after a clock change, keeps duplicate and missing timestamps accessible', () => {
    const source = [sample(2000), sample(NaN), sample(1000), sample(2000), sample(Infinity)];
    const timeline = indexRecording(source, 1500, 900);
    expect(timeline.points.map(point => point.sourceIndex)).toEqual([2, 0, 3, 1, 4]);
    expect(timeline.timedCount).toBe(3); expect(timeline.missingTimestamps).toBe(2);
    expect(nearestSampleIndex(timeline, 2000)).toBe(1);
    expect(nearestSampleIndex(timeline, 9999)).toBe(1);
    expect(nearestSampleIndex(timeline, NaN)).toBe(-1);
    expect(source[0].timestamp).toBe(2000);
    expect(clampSampleIndex(99, 5)).toBe(4);
    expect(clampSampleIndex(NaN, 5)).toBe(0);
  });
});

describe('recording plot', () => {
  it('breaks at missing intervals above 3 seconds but keeps a 3-second interval connected', () => {
    const timeline = indexRecording([sample(0), sample(3000), sample(6001)], 0, 6001);
    const plot = buildReviewPlot(timeline, 100);
    expect(plot.segments.map(run => run.map(point => point.sourceIndex))).toEqual([[0, 1], [2]]);
    expect(plot.gaps.length).toBeGreaterThan(0);
  });

  it('never draws across invalid values, even when valid and invalid samples share a reduced bucket', () => {
    const source = [sample(0, 0.9), sample(100, null, false), sample(200, 1.1), sample(900, 1.2)];
    const fine = buildReviewPlot(indexRecording(source, 0, 900), 100);
    expect(fine.segments.map(run => run.map(point => point.sourceIndex))).toEqual([[0], [2, 3]]);
    const reduced = buildReviewPlot(indexRecording(source, 0, 900), 2);
    expect(reduced.segments.flat().map(point => point.sourceIndex)).toEqual([3]);
    expect(reduced.gaps.length).toBeGreaterThan(0);
  });

  it('keeps spikes and original cursor precision while bounding the drawing for a long recording', () => {
    const source = Array.from({ length: 100000 }, (_, i) => sample(i * 250, i === 45678 ? 5 : 1 + (i % 7) / 100));
    const timeline = indexRecording(source, 0, 25000000);
    const plot = buildReviewPlot(timeline, 320);
    expect(plot.drawnCount).toBeLessThanOrEqual(1280);
    expect(plot.validCount).toBe(100000);
    expect(plot.segments.flat().some(point => point.sourceIndex === 45678)).toBe(true);
    expect(nearestSampleIndex(timeline, 45679 * 250)).toBe(45679);
    expect(plot.high).toBeGreaterThan(5);
  });

  it('handles an all-invalid recording and nonfinite numbers without NaN drawing bounds', () => {
    const timeline = indexRecording([sample(1000, null, false), sample(1100, NaN), sample(1200, Infinity)], 1000, 1400);
    const plot = buildReviewPlot(timeline, NaN);
    expect(plot.segments).toEqual([]);
    expect(plot.gaps.length).toBeGreaterThan(0);
    expect(plot.validCount).toBe(0);
    expect([plot.low, plot.high].every(Number.isFinite)).toBe(true);
    expect(indexRecording([sample(NaN)], NaN, null).missingTimestamps).toBe(1);
  });

  it('does not connect over a record with an unknown timestamp', () => {
    const plot = buildReviewPlot(indexRecording([sample(1000), sample(NaN), sample(1200)], 1000, 1200), 100);
    expect(plot.segments.map(run => run.map(point => point.sourceIndex))).toEqual([[0], [2]]);
  });
});

it('formats cursor offsets with milliseconds, hours and negative offsets', () => {
  expect(formatReviewTime(0)).toBe('00:00,000');
  expect(formatReviewTime(12543)).toBe('00:12,543');
  expect(formatReviewTime(3600000 + 62543)).toBe('01:01:02,543');
  expect(formatReviewTime(-12)).toBe('−00:00,012');
  expect(formatReviewTime(NaN)).toBe('—');
});

describe('sparse VCDS values at a Lambda cursor', () => {
  it('uses the last past value for each channel independently and never previews future values', () => {
    const source = [
      { timestamp: 1000, values: { rpm: 850 } },
      { timestamp: 1100, values: { temperature: 90 } },
      { timestamp: 2000, values: { rpm: 1800 } },
    ];
    const index = indexAuxiliaryChannels(source, ['rpm', 'temperature']);
    expect(auxiliaryAtCursor(index, 'rpm', 900).value).toBeNull();
    expect(auxiliaryAtCursor(index, 'rpm', 1500)).toEqual({ value: 850, timestamp: 1000, ageMs: 500 });
    expect(auxiliaryAtCursor(index, 'temperature', 1500).value).toBe(90);
    expect(auxiliaryAtCursor(index, 'rpm', 2000).value).toBe(1800);
    expect(source[0].values.rpm).toBe(850);
  });

  it('expires values after 3 seconds, respects explicit invalid values and resets across segments', () => {
    const index = indexAuxiliaryChannels([
      { timestamp: 1000, values: { rpm: 800, temperature: 90 }, segment: 0 },
      { timestamp: 2000, values: { rpm: null }, segment: 0 },
      { timestamp: 2100, values: { rpm: 900 }, segment: 1 },
    ], ['rpm', 'temperature']);
    expect(auxiliaryAtCursor(index, 'rpm', 2050).value).toBeNull();
    expect(auxiliaryAtCursor(index, 'temperature', 2100).value).toBeNull();
    expect(auxiliaryAtCursor(index, 'rpm', 5100).value).toBe(900);
    expect(auxiliaryAtCursor(index, 'rpm', 5101).value).toBeNull();
    expect(auxiliaryAtCursor(index, 'rpm', null).value).toBeNull();
    expect(auxiliaryAtCursor(index, 'unknown', 2200).value).toBeNull();
  });
});
