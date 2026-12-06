const path = require('node:path');
const root = path.resolve(__dirname, '..');
module.exports = {
  appId: 'de.famweisenbach.lambdapro.desktop', productName: 'Lambda Pro',
  executableName: 'Lambda Pro',
  directories: { app: path.join(root, 'output/windows-app'), output: path.join(root, 'artifacts/windows') },
  files: ['desktop/**/*', 'dist/**/*', 'server/**/*', 'resources/icon.ico', 'package.json', 'node_modules/ws/**/*'],
  asar: true, asarUnpack: ['server/serial-worker.ps1'],
  npmRebuild: false, forceCodeSigning: false,
  win: {
    target: [{ target: 'nsis', arch: ['x64'] }, { target: 'portable', arch: ['x64'] }],
    icon: path.join(root, 'resources/icon.ico'),
    signAndEditExecutable: true,
  },
  nsis: {
    artifactName: 'LambdaPro-${version}-Setup-${arch}.${ext}',
    oneClick: false, perMachine: false, allowElevation: false,
    allowToChangeInstallationDirectory: true, createDesktopShortcut: true, createStartMenuShortcut: true,
    shortcutName: 'Lambda Pro', deleteAppDataOnUninstall: false, runAfterFinish: false,
    installerLanguages: ['de_DE'], language: '1031',
  },
  portable: { artifactName: 'LambdaPro-${version}-Portable-${arch}.${ext}', requestExecutionLevel: 'user' },
};
