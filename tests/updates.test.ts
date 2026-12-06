import { afterEach, describe, expect, it, vi } from 'vitest';
import { ALTSTORE_SOURCE_URL, CLASSIC_UPDATE_URL, UPDATE_MANIFEST_URL, UPDATE_TIMEOUT_MS,
  compareVersions, fetchUpdateManifest, getUpdateLink, isClassicUpdateUrl, isNewerRelease,
  isReleaseDownloadUrl, parseUpdateManifest } from '../src/core/updates';

const release = (extension = 'exe') => ({ version: 'v1.1.0', build: 2,
  downloadUrl: `https://github.com/DerSchonWieder303/LambdaTester/releases/download/v1.1.0/LambdaPro-1.1.0.${extension}`,
  releaseNotes: 'Verbesserungen für deine Aufzeichnungen.', publishedAt: '2026-12-06T00:00:00.000Z',
  sha256: 'A'.repeat(64), bytes: 12000000 });
const manifest = () => ({ schemaVersion: 1, platforms: { windows: release(), android: release('apk'), ios: release('ipa') }, sourceUrl: ALTSTORE_SOURCE_URL });

afterEach(() => vi.useRealTimers());

describe('update version precedence', () => {
  it.each([
    ['v1.1.0', '1.1.0', 0], ['1.10.0', '1.9.9', 1], ['2.0.0', '10.0.0', -1],
    ['1.1.0-rc.2', '1.1.0-rc.10', -1], ['1.1.0', '1.1.0-rc.99', 1],
    ['1.1.0+build.8', '1.1.0+build.1', 0], ['1.0.0-alpha', '1.0.0-alpha.1', -1],
  ])('compares %s with %s', (left, right, expected) => expect(compareVersions(left, right)).toBe(expected));
  it('accepts a higher build but never downgrades a version for a higher build', () => {
    expect(isNewerRelease({ version: 'v1.1.0', build: 3 }, { version: '1.1.0', build: 2 })).toBe(true);
    expect(isNewerRelease({ version: '1.0.9', build: 999 }, { version: '1.1.0', build: 2 })).toBe(false);
    expect(isNewerRelease({ version: '1.1.0', build: 2 }, { version: '1.1.0', build: 2 })).toBe(false);
    expect(isNewerRelease({ version: '1.1.0', build: 1 }, { version: '1.1.0', build: 2 })).toBe(false);
  });
  it('does not move stable users to any prerelease, while allowing a preview to become stable', () => {
    expect(isNewerRelease({ version: '2.0.0-beta.1', build: 999 }, { version: '1.1.0', build: 2 })).toBe(false);
    expect(isNewerRelease({ version: '1.1.0-rc.1', build: 999 }, { version: '1.1.0', build: 2 })).toBe(false);
    expect(isNewerRelease({ version: '1.1.0', build: 2 }, { version: '1.1.0-rc.1', build: 9 })).toBe(true);
  });
  it.each(['1.1', '01.1.0', '1.1.0-01', ' 1.1.0', '1.1.0\n', '1.1.0<script>', '999999999999999999.0.0'])('rejects malformed version %s', value => {
    expect(() => compareVersions(value, '1.1.0')).toThrow();
    expect(isNewerRelease({ version: value, build: 5 }, { version: '1.1.0', build: 2 })).toBe(false);
  });
});

describe('manifest and destination validation', () => {
  it('uses the matching portable artifact and rejects mismatched portable build metadata', () => {
    const data = manifest();
    const portable = { ...release(), downloadUrl: 'https://github.com/DerSchonWieder303/LambdaTester/releases/download/v1.1.0/LambdaPro-1.1.0-Portable-x64.exe' };
    Object.assign(data.platforms.windows, { portable });
    const parsed = parseUpdateManifest(data);
    expect(getUpdateLink('windows', parsed.platforms.windows!, true)).toBe(portable.downloadUrl);
    portable.build = 999;
    expect(() => parseUpdateManifest(data)).toThrow();
  });
  it('reads the real three-platform shape and normalizes its checksum', () => {
    const parsed = parseUpdateManifest(manifest());
    expect(parsed.platforms.windows?.sha256).toBe('a'.repeat(64));
    expect(getUpdateLink('windows', parsed.platforms.windows!)).toBe(release().downloadUrl);
    expect(getUpdateLink('ios', parsed.platforms.ios!)).toBe(CLASSIC_UPDATE_URL);
  });
  it('allows unpublished platforms without offering a made-up download', () => {
    expect(parseUpdateManifest({ schemaVersion: 1, platforms: {}, sourceUrl: ALTSTORE_SOURCE_URL }).platforms.ios).toBeUndefined();
    expect(() => parseUpdateManifest({ ...manifest(), platforms: { ios: null } })).toThrow();
  });
  it.each([
    ['schemaVersion', 2], ['sourceUrl', 'https://example.com/source.json'], ['platforms', []],
  ])('rejects invalid manifest field %s', (key, value) => expect(() => parseUpdateManifest({ ...manifest(), [key]: value })).toThrow());
  it.each([
    ['sha256', 'a'.repeat(63)], ['sha256', 'z'.repeat(64)], ['sha256', ' a'.repeat(32)], ['sha256', 'a'.repeat(64) + '\n'],
    ['bytes', 0], ['bytes', -1], ['bytes', Infinity], ['bytes', NaN], ['bytes', '123'], ['bytes', Number.MAX_SAFE_INTEGER + 1],
    ['build', 0], ['build', 1.5], ['build', '2'], ['version', 'next'], ['releaseNotes', {}],
    ['publishedAt', '2026-02-31T00:00:00Z'], ['publishedAt', 'yesterday'], ['downloadUrl', 'https://example.com/update.exe'],
  ])('rejects invalid release field %s=%s', (key, value) => expect(() => parseUpdateManifest({ ...manifest(), platforms: { windows: { ...release(), [key]: value } } })).toThrow());
  it.each([
    'https://github.com.evil.example/DerSchonWieder303/LambdaTester/releases/download/v1/a.exe',
    'https://github.com/another/LambdaTester/releases/download/v1/a.exe',
    'https://github.com/DerSchonWieder303/LambdaTester/releases/latest',
    'https://user:pass@github.com/DerSchonWieder303/LambdaTester/releases/download/v1/a.exe',
    'https://github.com:123/DerSchonWieder303/LambdaTester/releases/download/v1/a.exe',
    'http://github.com/DerSchonWieder303/LambdaTester/releases/download/v1/a.exe',
    'https://github.com/DerSchonWieder303/LambdaTester/releases/download/v1/a.exe?redirect=https://evil.example',
    'https://github.com/DerSchonWieder303/LambdaTester/releases/download/v1/a.exe#fragment',
    'https://github.com/DerSchonWieder303/LambdaTester/releases/download/v1/../v1/a.exe',
    'https://github.com/DerSchonWieder303/LambdaTester/releases/download/v1/%2e%2e/v1/a.exe',
    'https://git\nhub.com/DerSchonWieder303/LambdaTester/releases/download/v1/a.exe',
    'javascript:alert(1)', 'file:///C:/update.exe',
  ])('never permits an untrusted download %s', url => expect(isReleaseDownloadUrl(url, 'windows')).toBe(false));
  it('limits file types to their platform and Classic to exactly our source', () => {
    expect(isReleaseDownloadUrl(release('apk').downloadUrl, 'windows')).toBe(false);
    expect(isReleaseDownloadUrl(CLASSIC_UPDATE_URL, 'ios')).toBe(true);
    expect(isReleaseDownloadUrl(CLASSIC_UPDATE_URL, 'android')).toBe(false);
    expect(isClassicUpdateUrl(`altstore://source?url=${encodeURIComponent(ALTSTORE_SOURCE_URL)}`)).toBe(false);
    expect(isClassicUpdateUrl('altstore-classic://source?url=https%3A%2F%2Fevil.example')).toBe(false);
    expect(isClassicUpdateUrl(CLASSIC_UPDATE_URL + '&url=https://evil.example')).toBe(false);
    expect(isClassicUpdateUrl(CLASSIC_UPDATE_URL + '#extra')).toBe(false);
    expect(() => getUpdateLink('windows', { ...release(), downloadUrl: 'https://evil.example/a.exe' })).toThrow();
  });
});

describe('bounded, private manifest checks', () => {
  it('requests only the fixed manifest without credentials or referrer', async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(new Response(JSON.stringify(manifest())));
    await expect(fetchUpdateManifest({ fetcher })).resolves.toMatchObject({ schemaVersion: 1 });
    expect(fetcher).toHaveBeenCalledOnce();
    expect(fetcher.mock.calls[0][0]).toBe(UPDATE_MANIFEST_URL);
    expect(fetcher.mock.calls[0][1]).toMatchObject({ credentials: 'omit', redirect: 'error', referrerPolicy: 'no-referrer', cache: 'no-store' });
    expect(fetcher.mock.calls[0][1]).not.toHaveProperty('body');
    expect(fetcher.mock.calls[0][1]?.signal?.aborted).toBe(true);
  });
  it('times out at eight seconds even if a transport ignores abort', async () => {
    vi.useFakeTimers();
    const fetcher = vi.fn<typeof fetch>().mockImplementation(() => new Promise(() => {}));
    const result = fetchUpdateManifest({ fetcher });
    const rejected = expect(result).rejects.toMatchObject({ code: 'timeout' });
    await vi.advanceTimersByTimeAsync(UPDATE_TIMEOUT_MS);
    await rejected;
    expect((fetcher.mock.calls[0][1]?.signal as AbortSignal).aborted).toBe(true);
    expect(vi.getTimerCount()).toBe(0);
  });
  it('honors cancellation and never starts a previously aborted request', async () => {
    const controller = new AbortController();
    const fetcher = vi.fn<typeof fetch>().mockImplementation(() => new Promise(() => {}));
    const pending = fetchUpdateManifest({ fetcher, signal: controller.signal });
    const rejected = expect(pending).rejects.toMatchObject({ code: 'aborted' });
    controller.abort(); await rejected;
    await expect(fetchUpdateManifest({ fetcher, signal: controller.signal })).rejects.toMatchObject({ code: 'aborted' });
    expect(fetcher).toHaveBeenCalledOnce();
  });
  it.each([new Response('not json'), new Response('{}'), new Response('', { status: 503 }), new Response('x'.repeat(65537))])('rejects unusable responses', async response => {
    await expect(fetchUpdateManifest({ fetcher: vi.fn<typeof fetch>().mockResolvedValue(response) })).rejects.toThrow();
  });
  it('accepts UTF-8 notes and a BOM, but rejects an oversized advertised body', async () => {
    await expect(fetchUpdateManifest({ fetcher: vi.fn<typeof fetch>().mockResolvedValue(new Response('\uFEFF' + JSON.stringify(manifest()))) })).resolves.toMatchObject({ platforms: { windows: { releaseNotes: release().releaseNotes } } });
    await expect(fetchUpdateManifest({ fetcher: vi.fn<typeof fetch>().mockResolvedValue(new Response('{}', { headers: { 'content-length': '9999999' } })) })).rejects.toMatchObject({ code: 'invalid' });
  });
  it('reports an offline failure without leaking its raw error', async () => {
    await expect(fetchUpdateManifest({ fetcher: vi.fn<typeof fetch>().mockRejectedValue(new Error('secret details')) })).rejects.toMatchObject({ code: 'network' });
  });
});
