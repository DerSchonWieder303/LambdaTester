export const UPDATE_MANIFEST_URL = 'https://raw.githubusercontent.com/DerSchonWieder303/LambdaTester/main/updates/latest.json';
export const ALTSTORE_SOURCE_URL = 'https://raw.githubusercontent.com/DerSchonWieder303/LambdaTester/main/altstore/source.json';
export const CLASSIC_UPDATE_URL = `altstore-classic://source?url=${encodeURIComponent(ALTSTORE_SOURCE_URL)}`;
export const UPDATE_TIMEOUT_MS = 8000;
const MAX_MANIFEST_BYTES = 65536;

export type UpdatePlatform = 'windows' | 'android' | 'ios';
export interface InstalledVersion { version: string; build: number }
export interface UpdateRelease extends InstalledVersion {
  downloadUrl: string;
  releaseNotes: string;
  publishedAt: string;
  sha256: string;
  bytes: number;
  portable?: UpdateRelease;
}
export interface UpdateManifest {
  schemaVersion: 1;
  platforms: Partial<Record<UpdatePlatform, UpdateRelease>>;
  sourceUrl: typeof ALTSTORE_SOURCE_URL;
}
export type UpdateErrorCode = 'invalid' | 'network' | 'timeout' | 'aborted';
export class UpdateCheckError extends Error {
  constructor(public readonly code: UpdateErrorCode) {
    super({ invalid: 'Die Updateinformationen sind ungültig.', network: 'Die Update-Prüfung ist momentan nicht erreichbar.',
      timeout: 'Die Update-Prüfung hat zu lange gedauert.', aborted: 'Die Update-Prüfung wurde abgebrochen.' }[code]);
    this.name = 'UpdateCheckError';
  }
}

interface Version { numbers: number[]; prerelease: string[] }
function versionParts(value: unknown): Version | null {
  if (typeof value !== 'string' || value.length > 128) return null;
  const match = /^v?(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-([0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*))?(?:\+[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?$/.exec(value);
  if (!match || match[0] !== value) return null;
  const numbers = match.slice(1, 4).map(Number);
  const prerelease = match[4]?.split('.') ?? [];
  if (!numbers.every(Number.isSafeInteger) || prerelease.some(part => /^\d+$/.test(part)
    && (part.length > 1 && part.startsWith('0') || !Number.isSafeInteger(Number(part))))) return null;
  return { numbers, prerelease };
}

/** SemVer precedence; a leading v is accepted, build metadata has no precedence. */
export function compareVersions(left: string, right: string): number {
  const a = versionParts(left), b = versionParts(right);
  if (!a || !b) throw new UpdateCheckError('invalid');
  for (let index = 0; index < 3; index++) {
    if (a.numbers[index] !== b.numbers[index]) return Math.sign(a.numbers[index] - b.numbers[index]);
  }
  if (!a.prerelease.length || !b.prerelease.length) return a.prerelease.length === b.prerelease.length ? 0 : a.prerelease.length ? -1 : 1;
  for (let index = 0; index < Math.max(a.prerelease.length, b.prerelease.length); index++) {
    const x = a.prerelease[index], y = b.prerelease[index];
    if (x === y) continue;
    if (x === undefined || y === undefined) return x === undefined ? -1 : 1;
    const xn = /^\d+$/.test(x), yn = /^\d+$/.test(y);
    if (xn && yn) return Math.sign(Number(x) - Number(y));
    if (xn !== yn) return xn ? -1 : 1;
    return x < y ? -1 : 1;
  }
  return 0;
}

function validBuild(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 1;
}

export function isNewerRelease(candidate: InstalledVersion, installed: InstalledVersion): boolean {
  const remote = versionParts(candidate.version), local = versionParts(installed.version);
  if (!remote || !local || !validBuild(candidate.build) || !validBuild(installed.build)) return false;
  // The public manifest must never move a stable installation onto a preview build.
  if (remote.prerelease.length && !local.prerelease.length) return false;
  const order = compareVersions(candidate.version, installed.version);
  return order > 0 || order === 0 && candidate.build > installed.build;
}

export function isClassicUpdateUrl(value: unknown): value is string {
  if (typeof value !== 'string' || value.length > 2048 || /[\u0000-\u0020\u007f]/.test(value)) return false;
  try {
    const url = new URL(value);
    return url.protocol === 'altstore-classic:' && url.host === 'source' && url.pathname === ''
      && !url.username && !url.password && !url.hash
      && [...url.searchParams].length === 1 && url.searchParams.get('url') === ALTSTORE_SOURCE_URL;
  } catch { return false; }
}

export function isReleaseDownloadUrl(value: unknown, platform: UpdatePlatform): value is string {
  if (platform === 'ios' && isClassicUpdateUrl(value)) return true;
  if (typeof value !== 'string' || value.length > 2048 || /[\u0000-\u0020\u007f]/.test(value)) return false;
  try {
    const url = new URL(value);
    const extension = { windows: 'exe', android: 'apk', ios: 'ipa' }[platform];
    const pathname = new RegExp(`^/DerSchonWieder303/LambdaTester/releases/download/[A-Za-z0-9._-]+/[A-Za-z0-9._+-]+\\.${extension}$`);
    // Reject normalised traversal, escapes and backslashes as well as other hosts.
    return url.protocol === 'https:' && url.hostname === 'github.com' && !url.port
      && !url.username && !url.password && !url.search && !url.hash && !value.includes('\\')
      && !/%(?:2e|2f|5c)/i.test(value) && !value.includes('/../') && !value.includes('/./')
      && pathname.test(url.pathname);
  } catch { return false; }
}

function object(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}
function invalid(): never { throw new UpdateCheckError('invalid'); }
function release(value: unknown, platform: UpdatePlatform, allowPortable = true): UpdateRelease {
  if (!object(value) || !versionParts(value.version) || !validBuild(value.build)
    || !isReleaseDownloadUrl(value.downloadUrl, platform)
    || typeof value.releaseNotes !== 'string' || value.releaseNotes.length > 8000
    || typeof value.sha256 !== 'string' || value.sha256.length !== 64 || !/^[a-f0-9]{64}$/i.test(value.sha256)
    || typeof value.bytes !== 'number' || !Number.isSafeInteger(value.bytes) || value.bytes <= 0
    || typeof value.publishedAt !== 'string' || value.publishedAt.trim() !== value.publishedAt
    || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?Z$/.test(value.publishedAt)) return invalid();
  const date = new Date(value.publishedAt);
  if (!Number.isFinite(date.getTime()) || date.toISOString().slice(0, 19) !== value.publishedAt.slice(0, 19)) return invalid();
  const parsed: UpdateRelease = { version: value.version as string, build: value.build, downloadUrl: value.downloadUrl,
    releaseNotes: value.releaseNotes, publishedAt: value.publishedAt, sha256: value.sha256.toLowerCase(), bytes: value.bytes };
  if (platform === 'windows' && allowPortable && value.portable !== undefined) {
    parsed.portable = release(value.portable, 'windows', false);
    if (parsed.portable.version !== parsed.version || parsed.portable.build !== parsed.build) return invalid();
  }
  return parsed;
}

export function parseUpdateManifest(value: unknown): UpdateManifest {
  if (!object(value) || value.schemaVersion !== 1 || !object(value.platforms) || value.sourceUrl !== ALTSTORE_SOURCE_URL) return invalid();
  const platforms: UpdateManifest['platforms'] = {};
  for (const platform of ['windows', 'android', 'ios'] as const) {
    if (Object.prototype.hasOwnProperty.call(value.platforms, platform)) platforms[platform] = release(value.platforms[platform], platform);
  }
  return { schemaVersion: 1, platforms, sourceUrl: ALTSTORE_SOURCE_URL };
}

/** iOS always opens Classic and the known source, rather than a remote deep link. */
export function getUpdateLink(platform: UpdatePlatform, candidate: UpdateRelease, portable = false): string {
  if (platform === 'windows' && portable && candidate.portable) candidate = candidate.portable;
  if (!isReleaseDownloadUrl(candidate.downloadUrl, platform)) return invalid();
  return platform === 'ios' ? CLASSIC_UPDATE_URL : candidate.downloadUrl;
}

async function responseText(response: Response): Promise<string> {
  const length = Number(response.headers.get('content-length'));
  if (Number.isFinite(length) && length > MAX_MANIFEST_BYTES) {
    void response.body?.cancel().catch(() => undefined);
    return invalid();
  }
  if (!response.body?.getReader) {
    const text = await response.text();
    if (new TextEncoder().encode(text).length > MAX_MANIFEST_BYTES) return invalid();
    return text;
  }
  const reader = response.body.getReader();
  const decoder = new TextDecoder('utf-8', { fatal: true });
  let bytes = 0, text = '';
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      bytes += value.byteLength;
      if (bytes > MAX_MANIFEST_BYTES) { void reader.cancel().catch(() => undefined); return invalid(); }
      text += decoder.decode(value, { stream: true });
    }
    return text + decoder.decode();
  } finally { reader.releaseLock(); }
}

export async function fetchUpdateManifest(options: { signal?: AbortSignal; fetcher?: typeof fetch } = {}): Promise<UpdateManifest> {
  if (options.signal?.aborted) throw new UpdateCheckError('aborted');
  const controller = new AbortController();
  let timedOut = false;
  const externalAbort = () => controller.abort();
  options.signal?.addEventListener('abort', externalAbort, { once: true });
  const timer = setTimeout(() => { timedOut = true; controller.abort(); }, UPDATE_TIMEOUT_MS);
  let rejectAbort: (() => void) | undefined;
  const cancelled = new Promise<never>((_resolve, reject) => {
    rejectAbort = () => reject(new UpdateCheckError(timedOut ? 'timeout' : 'aborted'));
    controller.signal.addEventListener('abort', rejectAbort, { once: true });
  });
  try {
    const fetcher = options.fetcher ?? globalThis.fetch.bind(globalThis);
    const request = (async () => {
      const response = await fetcher(UPDATE_MANIFEST_URL, { signal: controller.signal, credentials: 'omit',
        cache: 'no-store', redirect: 'error', referrerPolicy: 'no-referrer', headers: { Accept: 'application/json' } });
      if (!response.ok) throw new UpdateCheckError('network');
      let value: unknown;
      try { value = JSON.parse((await responseText(response)).replace(/^\uFEFF/, '')); }
      catch (error) { if (error instanceof UpdateCheckError) throw error; return invalid(); }
      return parseUpdateManifest(value);
    })();
    return await Promise.race([request, cancelled]);
  } catch (error) {
    if (error instanceof UpdateCheckError) throw error;
    if (controller.signal.aborted) throw new UpdateCheckError(timedOut ? 'timeout' : 'aborted');
    throw new UpdateCheckError('network');
  } finally {
    clearTimeout(timer);
    options.signal?.removeEventListener('abort', externalAbort);
    if (rejectAbort) controller.signal.removeEventListener('abort', rejectAbort);
    controller.abort();
  }
}
