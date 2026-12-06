/** Keep all shipped platform versions aligned before building an update. */
import { readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const args = process.argv.slice(2);
const get = key => { const i = args.indexOf(key); return i >= 0 ? args[i + 1] : undefined; };
if (args.includes('--help')) {
  console.log('node tools/set-version.mjs [--version 1.1.0 --build 2] [--check]\nDefaults: release.config.json. Build must increase for a new release.');
  process.exit(0);
}
const config = JSON.parse(await readFile(path.join(root, 'release.config.json'), 'utf8'));
const version = get('--version') ?? config.version;
const build = Number(get('--build') ?? config.build);
if (!/^\d+\.\d+\.\d+$/.test(version) || !Number.isSafeInteger(build) || build < 1 || build > 2100000000) {
  throw new Error('Expected stable x.y.z version and a positive Android-compatible build number.');
}
const packageFile = JSON.parse(await readFile(path.join(root, 'package.json'), 'utf8'));
const old = packageFile.version.split('.').map(Number);
const next = version.split('.').map(Number);
const difference = next.findIndex((value, i) => value !== old[i]);
if (difference >= 0 && next[difference] < old[difference]) throw new Error('Refusing to lower the version.');
const files = new Map();
packageFile.version = version;
files.set('package.json', JSON.stringify(packageFile, null, 2) + '\n');
const lock = JSON.parse(await readFile(path.join(root, 'package-lock.json'), 'utf8'));
lock.version = version; if (lock.packages?.['']) lock.packages[''].version = version;
files.set('package-lock.json', JSON.stringify(lock, null, 2) + '\n');
const android = await readFile(path.join(root, 'android/app/build.gradle'), 'utf8');
const currentBuild = Number(android.match(/\bversionCode\s+(\d+)/)?.[1]);
if (!currentBuild || build < currentBuild || version !== (android.match(/\bversionName\s+"([^"]+)"/)?.[1]) && build <= currentBuild) {
  throw new Error('A new version must have a higher build number; downgrades are not allowed.');
}
files.set('android/app/build.gradle', android.replace(/\bversionCode\s+\d+/, `versionCode ${build}`)
  .replace(/\bversionName\s+"[^"]+"/, `versionName "${version}"`));
const ios = await readFile(path.join(root, 'ios/App/App.xcodeproj/project.pbxproj'), 'utf8');
files.set('ios/App/App.xcodeproj/project.pbxproj', ios.replace(/CURRENT_PROJECT_VERSION = \d+;/g, `CURRENT_PROJECT_VERSION = ${build};`)
  .replace(/MARKETING_VERSION = [^;]+;/g, `MARKETING_VERSION = ${version};`));
files.set('src/version.ts', `export const APP_VERSION = '${version}';\nexport const APP_BUILD = ${build};\n`);
for (const [relative, content] of files) {
  if (args.includes('--check')) {
    if ((await readFile(path.join(root, relative), 'utf8')).replaceAll('\r\n', '\n') !== content.replaceAll('\r\n', '\n')) throw new Error(`Version not synchronized: ${relative}`);
  } else await writeFile(path.join(root, relative), content);
}
console.log(JSON.stringify({ version, build, checked: args.includes('--check'), files: [...files.keys()] }));
