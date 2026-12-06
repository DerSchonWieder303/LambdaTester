import type { Sample } from './telemetry';
import type { VcdsChannel, VcdsSample } from './vcds';
import type { Session } from '../storage';

const text = (value: string) => `"${(/^[=+\-@\t\r]/.test(value) ? "'" + value : value).replace(/"/g, '""')}"`;
const number = (value: number | null | undefined) => typeof value === 'number' && Number.isFinite(value)
  ? String(value).replace('.', ',') : '';

/** Preserve every event from both streams; never use future or stale channel values. */
export function exportCombinedCsv(lambda: Sample[], vcds: VcdsSample[], channels: VcdsChannel[], session: Session): string {
  const extended = lambda.some(sample => 'rpm' in sample || 'batteryPack' in sample);
  const events = [
    ...lambda.filter(s => Number.isFinite(s.timestamp)).map(sample => ({ timestamp: sample.timestamp, sample, vcds: undefined as VcdsSample | undefined })),
    ...vcds.filter(s => Number.isFinite(s.timestamp)).map(sample => ({ timestamp: sample.timestamp, sample: undefined as Sample | undefined, vcds: sample })),
  ].sort((a, b) => a.timestamp - b.timestamp || Number(Boolean(b.vcds)) - Number(Boolean(a.vcds)));
  const rows = [[
    'timestamp_utc', 'elapsed_ms', 'lambda', 'afr', 'oxygen_pct', 'battery_v', 'state', 'diagnosis',
    'valid', 'source', 'afr_factor', 'event_source', 'vcds_elapsed_ms',
    ...channels.flatMap(channel => [`${channel.id}: ${channel.label}${channel.unit ? ` [${channel.unit}]` : ''}`, `${channel.id}_age_ms`]),
    ...(extended ? ['pickup_rpm', 'battery_pack_v'] : []),
  ].map(text).join(';')];
  let latest: Sample | undefined;
  const values = new Map<string, { value: number | null; timestamp: number }>();
  for (const event of events) {
    if (event.sample) latest = event.sample;
    if (event.vcds) for (const [id, value] of Object.entries(event.vcds.values)) {
      values.set(id, { value, timestamp: event.timestamp });
    }
    const freshLambda = latest && event.timestamp - latest.timestamp <= 3000 ? latest : undefined;
    const valid = Boolean(freshLambda?.valid && freshLambda.lambda !== null && Number.isFinite(freshLambda.lambda) && freshLambda.lambda > 0);
    const value = valid ? freshLambda!.lambda : null;
    rows.push([
      text(new Date(event.timestamp).toISOString()), number(Math.max(0, event.timestamp - session.startedAt)),
      number(value), number(value === null ? null : value * session.stoich),
      number(freshLambda?.oxygen), number(freshLambda?.battery),
      text(freshLambda?.state ?? 'Keine aktuellen Lambda-Daten'), text(freshLambda?.diagnosis ?? ''),
      valid ? 'true' : 'false', text(session.source), number(session.stoich),
      text(event.vcds ? 'VCDS' : 'Lambda'), number(event.vcds?.elapsedMs),
      ...channels.flatMap(channel => {
        const found = values.get(channel.id);
        const fresh = found && event.timestamp - found.timestamp <= 3000;
        return [number(fresh ? found.value : null), number(fresh ? event.timestamp - found.timestamp : null)];
      }),
      ...(extended ? [number(freshLambda?.rpm), number(freshLambda?.batteryPack)] : []),
    ].join(';'));
  }
  return `\uFEFF${rows.join('\r\n')}\r\n`;
}
