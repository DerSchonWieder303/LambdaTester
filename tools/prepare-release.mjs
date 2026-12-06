/** Prepare reviewed release files locally. This command never publishes or uploads. */
import { createReadStream } from 'node:fs';
import { copyFile, lstat, mkdir, open, readFile, realpath, writeFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const repository = 'DerSchonWieder303/LambdaTester';
const versionPattern = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/;
const json = value => JSON.stringify(value, null, 2) + '\n';
const usage = `Prepare Lambda Pro release files without network, Git or signing.

Usage:
  node tools/prepare-release.mjs --version 1.1.0 --build 2 \\
    --windows "path/to/setup.exe" --portable "path/to/portable.exe" \\
    --android "path/to/app.apk" --ios "path/to/app.ipa"

Options:
  --version VERSION          Must match release.config.json (default: central config).
  --build INTEGER            Must match release.config.json (default: central config).
  --windows FILE             Required Windows x64 setup EXE.
  --portable FILE            Required Windows x64 portable EXE.
  --android FILE             Required Android APK.
  --ios FILE                 Required iPhone IPA.
  --published-at ISO         Proposed UTC release time; defaults to preparation time.
                             Set this explicitly for repeatable public JSON output.
  --artifact-manifest FILE   Optional JSON {artifacts:{windows,portable,android,ios}}.
                             Each entry must state version and build; sha256/bytes
                             may also be supplied and must match the input file.
  --source FILE              Existing AltStore source (default: altstore/source.json).
  --help                     Show this help without opening release artifacts.

Output: output/publication/release-VERSION/
  latest.json, source.json, release-notes.txt, local-report.json,
  assets/ containing ONLY the four explicitly supplied, renamed release files.

EXE PE headers / APK-IPA ZIP headers, byte counts and SHA256 are checked.
Bundle versions, archive contents, signatures and installability are NOT inspected.
An optional artifact manifest checks supplied metadata, not internal bundle contents.
The original AltStore source is never changed. Publish all four assets and verify
their public downloads BEFORE updating the live latest.json and AltStore source.
`;

function parseArguments(argv) {
  const known = new Set(['version', 'build', 'windows', 'portable', 'android', 'ios',
    'published-at', 'artifact-manifest', 'source']);
  const options = {};
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === '--help' || arg === '-h') { options.help = true; continue; }
    const match = /^--([a-z-]+)(?:=(.*))?$/.exec(arg);
    if (!match || !known.has(match[1])) throw new Error(`Unknown option: ${arg}`);
    const key = match[1];
    if (Object.hasOwn(options, key)) throw new Error(`Duplicate option: --${key}`);
    const value = match[2] ?? argv[++index];
    if (!value || value.startsWith('--') || value.includes('\0')) throw new Error(`Missing value for --${key}`);
    options[key] = value;
  }
  return options;
}

async function readJson(filename) {
  return JSON.parse((await readFile(filename, 'utf8')).replace(/^\uFEFF/, ''));
}

async function digest(filename) {
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(filename)) hash.update(chunk);
  return hash.digest('hex');
}

async function inspectArtifact(kind, suppliedPath, expectedExtension, assetName) {
  if (!suppliedPath) throw new Error(`Required artifact is missing: --${kind}`);
  const filename = path.resolve(suppliedPath);
  if (path.extname(filename).toLowerCase() !== expectedExtension) throw new Error(`--${kind} must be a ${expectedExtension} file`);
  const info = await lstat(filename);
  if (!info.isFile() || info.isSymbolicLink() || info.size === 0) throw new Error(`--${kind} must be a non-empty regular file`);
  if (!Number.isSafeInteger(info.size)) throw new Error(`--${kind} file size cannot be represented safely`);
  const handle = await open(filename, 'r');
  try {
    const header = Buffer.alloc(64);
    const { bytesRead } = await handle.read(header, 0, header.length, 0);
    if (expectedExtension === '.exe') {
      if (bytesRead < 64 || header.toString('ascii', 0, 2) !== 'MZ') throw new Error(`--${kind} has no EXE header`);
      const offset = header.readUInt32LE(0x3c);
      if (offset > info.size - 4) throw new Error(`--${kind} has an invalid PE header offset`);
      const signature = Buffer.alloc(4);
      await handle.read(signature, 0, 4, offset);
      if (!signature.equals(Buffer.from([0x50, 0x45, 0, 0]))) throw new Error(`--${kind} has no PE signature`);
    } else if (bytesRead < 4 || !header.subarray(0, 4).equals(Buffer.from([0x50, 0x4b, 3, 4]))) {
      throw new Error(`--${kind} has no ZIP local-file header`);
    }
  } finally { await handle.close(); }
  return { kind, filename, assetName, bytes: info.size, sha256: await digest(filename),
    headerCheck: expectedExtension === '.exe' ? 'MZ and PE signatures' : 'ZIP local-file header only' };
}

function checkSuppliedMetadata(manifest, artifact, version, build) {
  if (!manifest) return;
  const item = manifest.artifacts?.[artifact.kind];
  if (!item || item.version !== version || String(item.build) !== String(build)) {
    throw new Error(`Artifact manifest version/build mismatch: ${artifact.kind}`);
  }
  if (item.sha256 !== undefined && String(item.sha256).toLowerCase() !== artifact.sha256) {
    throw new Error(`Artifact manifest SHA256 mismatch: ${artifact.kind}`);
  }
  if (item.bytes !== undefined && item.bytes !== artifact.bytes) throw new Error(`Artifact manifest size mismatch: ${artifact.kind}`);
}

async function main() {
  const options = parseArguments(process.argv.slice(2));
  if (options.help) { process.stdout.write(usage); return; }
  const config = await readJson(path.join(root, 'release.config.json'));
  if (config.schemaVersion !== 1 || config.repository !== repository) throw new Error('Unsupported or unexpected release configuration');
  const version = options.version ?? config.version;
  const buildValue = options.build ?? config.build;
  const build = Number(buildValue);
  if (!versionPattern.test(version) || version !== config.version) throw new Error('Version must be a stable x.y.z version matching release.config.json');
  if (!/^\d+$/.test(String(buildValue)) || !Number.isSafeInteger(build) || build < 1 || build !== config.build) {
    throw new Error('Build must be a positive integer matching release.config.json');
  }
  if (!/^\d+\.\d+(?:\.\d+)?$/.test(config.minimumIOSVersion) || typeof config.releaseNotes !== 'string' || !config.releaseNotes.trim()) {
    throw new Error('Minimum iOS version or release notes are missing from release.config.json');
  }
  const timestamp = options['published-at'] ?? new Date().toISOString();
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?Z$/.test(timestamp) || Number.isNaN(Date.parse(timestamp))) {
    throw new Error('--published-at must be an ISO timestamp in UTC (ending in Z)');
  }
  const publishedAt = new Date(timestamp).toISOString();
  if (publishedAt.slice(0, 19) !== timestamp.slice(0, 19)) throw new Error('--published-at contains an invalid date or time');
  const notes = config.releaseNotes.trim();
  const tag = `v${version}`;
  const baseUrl = `https://github.com/${repository}/releases/download/${tag}/`;
  const definitions = [
    ['windows', '.exe', `LambdaPro-${version}-Setup-x64.exe`],
    ['portable', '.exe', `LambdaPro-${version}-Portable-x64.exe`],
    ['android', '.apk', `LambdaPro-Android-${version}.apk`],
    ['ios', '.ipa', `LambdaPro-iOS-${version}.ipa`],
  ];
  const artifacts = [];
  // Validate every input before creating or replacing any prepared release file.
  for (const [kind, extension, assetName] of definitions) {
    artifacts.push(await inspectArtifact(kind, options[kind], extension, assetName));
  }
  const suppliedMetadata = options['artifact-manifest'] ? await readJson(path.resolve(options['artifact-manifest'])) : null;
  for (const artifact of artifacts) checkSuppliedMetadata(suppliedMetadata, artifact, version, build);
  const byKind = Object.fromEntries(artifacts.map(artifact => [artifact.kind, artifact]));
  const platformEntry = artifact => ({ version, build, downloadUrl: baseUrl + artifact.assetName,
    releaseNotes: notes, publishedAt, sha256: artifact.sha256, bytes: artifact.bytes });
  const latest = { schemaVersion: 1, sourceUrl: 'https://raw.githubusercontent.com/DerSchonWieder303/LambdaTester/main/altstore/source.json', platforms: {
    windows: { ...platformEntry(byKind.windows), portable: platformEntry(byKind.portable) },
    android: platformEntry(byKind.android), ios: platformEntry(byKind.ios),
  } };

  const source = await readJson(options.source ? path.resolve(options.source) : path.join(root, 'altstore/source.json'));
  const app = source.apps?.find(item => item.bundleIdentifier === config.bundleIdentifier);
  if (!app || !Array.isArray(app.versions) || !app.versions.some(item => item.version === '1.0.0') || !app.appPermissions?.privacy) {
    throw new Error('Existing Lambda Pro AltStore source, 1.0.0 history or privacy declarations are missing');
  }
  const previousPrivacy = JSON.stringify(app.appPermissions);
  app.versions = [{ version, buildVersion: String(build), date: publishedAt.slice(0, 10),
    localizedDescription: notes, downloadURL: latest.platforms.ios.downloadUrl,
    size: byKind.ios.bytes, minOSVersion: config.minimumIOSVersion, sha256: byKind.ios.sha256 },
  ...app.versions.filter(item => !(item.version === version && String(item.buildVersion) === String(build)))];
  if (JSON.stringify(app.appPermissions) !== previousPrivacy) throw new Error('AltStore permissions changed unexpectedly');

  const destination = path.join(root, 'output/publication', `release-${version}`);
  const assetsDirectory = path.join(destination, 'assets');
  await mkdir(assetsDirectory, { recursive: true });
  const resolvedRoot = await realpath(root);
  const resolvedDestination = await realpath(destination);
  const resolvedAssets = await realpath(assetsDirectory);
  if (!resolvedDestination.startsWith(resolvedRoot + path.sep) || !resolvedAssets.startsWith(resolvedDestination + path.sep)) {
    throw new Error('Prepared release directory must stay inside the project');
  }
  async function writePreparedFile(name, content) {
    const target = path.join(destination, name);
    let existing;
    try { existing = await lstat(target); } catch (error) { if (error.code !== 'ENOENT') throw error; }
    if (existing && (!existing.isFile() || existing.isSymbolicLink())) throw new Error(`Unsafe existing output path: ${name}`);
    await writeFile(target, content, { encoding: 'utf8', flag: 'w' });
  }
  for (const artifact of artifacts) {
    const staged = path.join(assetsDirectory, artifact.assetName);
    let existing;
    try { existing = await lstat(staged); } catch (error) { if (error.code !== 'ENOENT') throw error; }
    if (existing && (!existing.isFile() || existing.isSymbolicLink())) throw new Error(`Unsafe existing output path: ${artifact.assetName}`);
    if (artifact.filename !== staged) await copyFile(artifact.filename, staged);
    if ((await lstat(staged)).size !== artifact.bytes || await digest(staged) !== artifact.sha256) {
      throw new Error(`Artifact changed while preparing the release: ${artifact.kind}`);
    }
  }
  const outputs = { 'latest.json': json(latest), 'source.json': json(source),
    'release-notes.txt': `Lambda Pro ${version} (Build ${build})\n${publishedAt}\n\n${notes}\n\nWindows/Android: herunterladbare App-Pakete.\niOS: AltStore Classic; persönliches Apple-Signing bleibt erforderlich.\n` };
  for (const [name, content] of Object.entries(outputs)) await writePreparedFile(name, content);
  const report = {
    schemaVersion: 1, status: 'prepared-not-published', version, build, tag,
    repository, proposedPublishedAt: publishedAt, preparedAt: new Date().toISOString(),
    artifacts: artifacts.map(({ filename, ...artifact }) => ({ ...artifact, originalName: path.basename(filename) })),
    generatedFiles: Object.fromEntries(Object.entries(outputs).map(([name, content]) => [name, {
      bytes: Buffer.byteLength(content), sha256: createHash('sha256').update(content).digest('hex'),
    }])),
    checks: { allFourInputsPresent: true, stagedCopiesMatch: true, previousAltStore100Retained: true,
      privacyDeclarationsPreserved: true, suppliedVersionMetadataMatched: Boolean(suppliedMetadata),
      internalBundleVersionsInspected: false, archiveContentsInspected: false, signaturesVerified: false,
      networkRequests: 0, liveSourceModified: false, uploadsPerformed: 0 },
    publicationOrder: ['Upload all four versioned assets to the GitHub release',
      'Verify every public download, byte count and SHA256',
      'Only then update the live updates/latest.json and altstore/source.json'],
    warning: 'local-report.json is a preparation report, not evidence of publication, signing, installability or an internal bundle-version check.',
  };
  await writePreparedFile('local-report.json', json(report));
  console.log(json({ status: report.status, version, build, directory: path.relative(root, destination),
    assets: artifacts.map(item => item.assetName), versionMetadata: suppliedMetadata ? 'supplied metadata matched' : 'not inspected',
    liveSourceModified: false, uploadsPerformed: 0 }));
}

main().catch(error => { console.error(`Release preparation failed: ${error.message}`); process.exitCode = 1; });
