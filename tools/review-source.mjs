/** Prepare a source-only publication inventory without opening credential stores. */
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdir, readFile, lstat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const excluded = new Set(['.git', 'node_modules', 'dist', 'artifacts', 'output', '.app-profile',
  'logs', '.ble-venv', '__pycache__', '.gradle', 'build', 'Pods', 'test-results',
  'playwright-report', 'android-sdk', 'android-downloads', 'android-user-home', 'gradle-cache']);
const prohibitedName = /(?:^|\/)(?:\.env(?:\..*)?|\.gitcredentials|id_rsa|id_ed25519|local\.properties|[^/]*\.(?:p12|pfx|pem|key|mobileprovision|keystore|jks|csv|tsv|log|sqlite|db|hex|bin|ipa|apk|aab|zip))$/i;
const textFile = /(?:\.(?:json|ts|tsx|mjs|cjs|js|py|ps1|cmd|sh|xml|plist|xcprivacy|gradle|properties|txt|yml|yaml|html|css|md|swift|pbxproj|xcscheme)|\.(?:gitignore|gitattributes)|\/gradlew|\/Podfile)$/i;
const secretPatterns = [
  ['private-key', /-----BEGIN (?:RSA |EC |OPENSSH |ENCRYPTED )?PRIVATE KEY-----/],
  ['github-token', /\b(?:ghp_|github_pat_)[A-Za-z0-9_]{20,}\b/],
  ['aws-access-key', /\bAKIA[0-9A-Z]{16}\b/],
  ['api-key', /\bsk-(?:proj-|svcacct-)?[A-Za-z0-9_-]{32,}\b/],
];

const candidates = [...new Set(execFileSync('git', ['ls-files', '--cached', '--others', '--exclude-standard', '-z'],
  { cwd: root, encoding: 'utf8' }).split('\0').filter(Boolean))].sort();
const files = [];
const rejected = [];
for (const relative of candidates) {
  const normal = relative.replaceAll('\\', '/');
  if (normal.split('/').some(part => excluded.has(part)) || prohibitedName.test(normal)) {
    rejected.push({ path: normal, reason: 'Excluded data, cache, signing material or binary output' }); continue;
  }
  const absolute = path.resolve(root, normal);
  if (!absolute.startsWith(root + path.sep)) { rejected.push({ path: normal, reason: 'Outside project' }); continue; }
  let info;
  try { info = await lstat(absolute); } catch (error) { if (error.code === 'ENOENT') continue; throw error; }
  if (!info.isFile() || info.isSymbolicLink()) { rejected.push({ path: normal, reason: 'Not a regular source file' }); continue; }
  if (info.size > 20 * 1024 * 1024) { rejected.push({ path: normal, reason: 'Unexpected file over 20 MiB' }); continue; }
  const bytes = await readFile(absolute);
  if (textFile.test(normal)) {
    const text = bytes.toString('utf8');
    const findings = secretPatterns.filter(([, pattern]) => pattern.test(text)).map(([reason]) => reason);
    if (findings.length) { rejected.push({ path: normal, reason: findings.join(', ') }); continue; }
  }
  files.push({ path: normal, bytes: info.size, sha256: createHash('sha256').update(bytes).digest('hex') });
}
const report = {
  generatedAt: new Date().toISOString(), project: 'Lambda Pro',
  scope: 'Working source files; SDKs, caches, captures, signing material and build outputs excluded',
  files, rejected, fileCount: files.length, totalBytes: files.reduce((total, item) => total + item.bytes, 0),
  note: 'Pattern scan is a focused publication check, not a proof that every possible secret is absent.',
};
const destination = path.join(root, 'output/publication/source-snapshot.json');
await mkdir(path.dirname(destination), { recursive: true });
await writeFile(destination, JSON.stringify(report, null, 2) + '\n');
console.log(JSON.stringify({ fileCount: report.fileCount, totalBytes: report.totalBytes,
  rejectedCount: rejected.length, report: path.relative(root, destination) }));
if (rejected.length) {
  // Never print matching contents or tokens.
  for (const item of rejected) console.error(`${item.path}: ${item.reason}`);
  process.exitCode = 1;
} else if (process.argv.includes('--stage')) {
  execFileSync('git', ['add', '--pathspec-from-file=-', '--pathspec-file-nul'],
    { cwd: root, input: files.map(item => item.path + '\0').join(''), encoding: 'utf8', stdio: ['pipe', 'pipe', 'pipe'] });
  console.log('Reviewed source paths staged; no commit or upload performed.');
}
