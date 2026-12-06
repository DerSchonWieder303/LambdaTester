/** Package a minimal self-contained desktop app; never copy logs, SDKs or recordings. */
import { cp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
if (process.platform !== 'win32') throw new Error('This build command targets a local Windows x64 build.');
const [major, minor] = process.versions.node.split('.').map(Number);
if (major < 22 || major === 22 && minor < 12) throw new Error('Use Node 22.12 or newer for the Windows build.');
const outputRoot = path.join(root, 'output');
const stage = path.join(outputRoot, 'windows-app');
// Only this fixed generated staging directory may be replaced.
if (path.dirname(stage) !== outputRoot || path.basename(stage) !== 'windows-app') throw new Error('Unexpected staging path');
await rm(stage, { recursive: true, force: true });
await mkdir(stage, { recursive: true });
const pkg = JSON.parse(await readFile(path.join(root, 'package.json'), 'utf8'));
for (const name of ['desktop', 'dist', 'server']) {
  await cp(path.join(root, name), path.join(stage, name), { recursive: true });
}
await mkdir(path.join(stage, 'resources'), { recursive: true });
await cp(path.join(root, 'resources/icon.ico'), path.join(stage, 'resources/icon.ico'));
await mkdir(path.join(stage, 'node_modules'), { recursive: true });
await cp(path.join(root, 'node_modules/ws'), path.join(stage, 'node_modules/ws'), { recursive: true });
await writeFile(path.join(stage, 'package.json'), JSON.stringify({
  name: 'lambda-pro-desktop', productName: 'Lambda Pro', version: pkg.version,
  description: 'Bluetooth- und USB-Anzeige mit lokalem Datenlogger für dein Lambda-Shield.',
  author: 'DerSchonWieder303', main: 'desktop/main.cjs',
  dependencies: { ws: pkg.dependencies.ws },
}, null, 2) + '\n');
function build(args) {
  const result = spawnSync(process.execPath, [path.join(root, 'node_modules/electron-builder/cli.js'),
    '--config', 'desktop/electron-builder.cjs', '--win', ...args, '--x64', '--publish', 'never',
  ], { cwd: root, stdio: 'inherit', env: { ...process.env, CSC_IDENTITY_AUTO_DISCOVERY: 'false' }, windowsHide: true });
  if (result.error) throw result.error;
  if (result.status !== 0) process.exit(result.status ?? 1);
}
// Reuse the same verified app/archive for both wrappers instead of recompressing it.
build(['nsis']);
build(['portable', '--prepackaged', path.join(root, 'artifacts/windows/win-unpacked')]);
