param(
    [ValidateSet('Prepare', 'Build')][string]$Mode = 'Build',
    [switch]$Offline,
    [switch]$SkipWebBuild,
    [switch]$AcceptAndroidSdkLicense,
    [string]$JavaHome = 'C:\Program Files\Java\jdk-21'
)

# Project-local SDK/cache only. License acceptance requires the explicit opt-in switch.
# The switch applies only to android-sdk-license for the pinned packages below.
# This script never installs onto a device.
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
$projectRoot = Split-Path -Parent $PSScriptRoot
$sdkRoot = Join-Path $PSScriptRoot 'android-sdk'
$downloadRoot = Join-Path $PSScriptRoot 'android-downloads'
$artifactRoot = Join-Path $projectRoot 'artifacts\mobile'
New-Item -ItemType Directory -Force -Path $downloadRoot, $artifactRoot, $sdkRoot | Out-Null
$logFile = Join-Path $artifactRoot ('android-' + $Mode.ToLowerInvariant() + '-' + (Get-Date -Format 'yyyyMMdd-HHmmss') + '.log')
Start-Transcript -LiteralPath $logFile | Out-Null

function Invoke-Checked([string]$Executable, [string[]]$Arguments) {
    # Route native output through the host so Start-Transcript records Gradle and signature checks.
    & $Executable @Arguments 2>&1 | Out-Host
    if ($LASTEXITCODE -ne 0) { throw "$Executable failed with exit code $LASTEXITCODE" }
}

# Versioned archives and SHA-1 checksums from Google's repository2-1.xml (2026-12-05).
# SHA-256 is additionally recorded locally for auditing. No unverified mirror downloads.
$packages = @(
    @{ name = 'command-line-tools-24.0'; archive = 'commandlinetools-win-17093898_latest.zip'; sha1 = '967ec3b35648fec8bb5720e2745b04073767a1ce' },
    @{ name = 'platform-35-r2'; archive = 'platform-35_r02.zip'; sha1 = '0bb560a90a7a2cbd0dd8348224d518b638fe7949' },
    @{ name = 'build-tools-35.0.0'; archive = 'build-tools_r35_windows.zip'; sha1 = 'af059bb67cf7786f45ee0db85e2d24985df1b4b6' },
    @{ name = 'build-tools-34.0.0-library-default'; archive = 'build-tools_r34-windows.zip'; sha1 = '62cfde1b6fcc3ad12a4d2ba1b537e752768bfd47' },
    @{ name = 'platform-tools-37.0.3'; archive = 'platform-tools_r37.0.3-win.zip'; sha1 = '7fea85bc18d0480bc81d3603952d666f49496e5a' }
)

try {
    if (!(Test-Path -LiteralPath (Join-Path $JavaHome 'bin\javac.exe'))) { throw 'JDK 21 is required. Pass -JavaHome with its directory.' }
    $env:JAVA_HOME = $JavaHome
    $env:ANDROID_HOME = $sdkRoot
    $env:ANDROID_SDK_ROOT = $sdkRoot
    $env:ANDROID_USER_HOME = Join-Path $PSScriptRoot 'android-user-home'
    $env:GRADLE_USER_HOME = Join-Path $PSScriptRoot 'gradle-cache'
    New-Item -ItemType Directory -Force -Path $env:ANDROID_USER_HOME, $env:GRADLE_USER_HOME | Out-Null
    Invoke-Checked (Join-Path $JavaHome 'bin\java.exe') @('-version')
    $hashes = @()
    foreach ($package in $packages) {
        $archivePath = Join-Path $downloadRoot $package.archive
        $downloadUrl = 'https://dl.google.com/android/repository/' + $package.archive
        if (!(Test-Path -LiteralPath $archivePath)) {
            if ($Offline) { throw "Offline archive missing: $archivePath" }
            Write-Output "Downloading $($package.name) from Google"
            Invoke-WebRequest -Uri $downloadUrl -OutFile $archivePath
        }
        $actualSha1 = (Get-FileHash -LiteralPath $archivePath -Algorithm SHA1).Hash.ToLowerInvariant()
        if ($actualSha1 -ne $package.sha1) { throw "Official checksum mismatch: $archivePath. File preserved for inspection." }
        $hashes += [pscustomobject]@{ name = $package.name; url = $downloadUrl; official_sha1 = $actualSha1; local_sha256 = (Get-FileHash -LiteralPath $archivePath -Algorithm SHA256).Hash.ToLowerInvariant(); license = 'android-sdk-license' }
    }
    $hashes | ConvertTo-Json -Depth 3 | Set-Content -LiteralPath (Join-Path $artifactRoot 'android-download-hashes.json') -Encoding utf8

    $commandTools = Join-Path $sdkRoot 'cmdline-tools\24.0'
    if (!(Test-Path -LiteralPath (Join-Path $commandTools 'bin\sdkmanager.bat'))) {
        $stage = Join-Path $downloadRoot 'command-line-tools-24.0-unpacked'
        if (!(Test-Path -LiteralPath (Join-Path $stage 'cmdline-tools\bin\sdkmanager.bat'))) {
            Expand-Archive -LiteralPath (Join-Path $downloadRoot $packages[0].archive) -DestinationPath $stage
        }
        New-Item -ItemType Directory -Force -Path (Split-Path -Parent $commandTools) | Out-Null
        Copy-Item -LiteralPath (Join-Path $stage 'cmdline-tools') -Destination $commandTools -Recurse
    }
    if ($Mode -eq 'Prepare' -and !$AcceptAndroidSdkLicense) {
        Write-Output 'Archives verified. This run does not accept or change SDK licenses.'
        Write-Output 'Required: Android Software Development Kit License Agreement (android-sdk-license).'
        Write-Output 'Review: https://developer.android.com/studio/terms'
        Write-Output 'After explicitly agreeing, re-run this script with -Mode Prepare -AcceptAndroidSdkLicense.'
        return
    }

    # Command-line Tools 24 delegates SDK management to the official Android CLI.
    # Use its documented slash paths directly; disable CLI usage metrics.
    $required = @('platforms/android-35', 'build-tools/35.0.0', 'build-tools/34.0.0', 'platform-tools')
    $androidCli = Join-Path $commandTools 'bin\android.exe'
    if ($AcceptAndroidSdkLicense -and !(Test-Path -LiteralPath (Join-Path $sdkRoot 'licenses\android-sdk-license'))) {
        if ($Offline) { throw 'SDK license acceptance and initial installation require an online run.' }
        Write-Output 'Explicitly accepting android-sdk-license for the requested SDK packages only.'
        # All selected packages reference android-sdk-license in Google repository metadata.
        Invoke-Checked $androidCli (@('--no-metrics', "--sdk=$sdkRoot", 'sdk', 'install') + $required)
    }
    if (!(Test-Path -LiteralPath (Join-Path $sdkRoot 'licenses\android-sdk-license'))) {
        throw 'SDK license has not been accepted. Review https://developer.android.com/studio/terms and explicitly opt in with -AcceptAndroidSdkLicense after agreeing.'
    }
    # Install only missing packages. There is no global --licenses or yes-pipe.
    if (!(Test-Path -LiteralPath (Join-Path $sdkRoot 'platforms\android-35\android.jar')) -or !(Test-Path -LiteralPath (Join-Path $sdkRoot 'build-tools\35.0.0\aapt2.exe')) -or !(Test-Path -LiteralPath (Join-Path $sdkRoot 'build-tools\34.0.0\aapt2.exe')) -or !(Test-Path -LiteralPath (Join-Path $sdkRoot 'platform-tools\adb.exe'))) {
        if ($Offline) { throw 'The SDK packages must be installed once online before an offline build.' }
        Invoke-Checked $androidCli (@('--no-metrics', "--sdk=$sdkRoot", 'sdk', 'install') + $required)
    }
    foreach ($requiredPath in @('platforms\android-35\android.jar', 'build-tools\35.0.0\aapt2.exe', 'build-tools\34.0.0\aapt2.exe', 'platform-tools\adb.exe')) {
        if (!(Test-Path -LiteralPath (Join-Path $sdkRoot $requiredPath))) { throw "SDK package installation incomplete: $requiredPath" }
    }
    # local.properties is machine-specific and ignored by Git. Never modifies an existing external SDK.
    ('sdk.dir=' + $sdkRoot.Replace('\', '/')) | Set-Content -LiteralPath (Join-Path $projectRoot 'android\local.properties') -Encoding ascii
    if ($Mode -eq 'Prepare') { Write-Output 'Android SDK prepared; no app compilation or device installation performed.'; return }
    Push-Location $projectRoot
    try {
        if (!$SkipWebBuild) {
            Invoke-Checked 'npm.cmd' @('run', 'build')
            Invoke-Checked (Join-Path $projectRoot 'node_modules\.bin\cap.cmd') @('sync', 'android')
        }
        Push-Location (Join-Path $projectRoot 'android')
        try {
            $gradleArguments = @('--no-daemon', '--no-watch-fs', '--max-workers=2', '--console=plain', ':app:assembleDebug')
            if ($Offline) { $gradleArguments += '--offline' }
            Invoke-Checked '.\gradlew.bat' $gradleArguments
        } finally { Pop-Location }
        $apk = Join-Path $projectRoot 'android\app\build\outputs\apk\debug\app-debug.apk'
        $releaseVersion=(Get-Content -Raw (Join-Path $projectRoot 'package.json') | ConvertFrom-Json).version
        $gradleConfig=Get-Content -Raw (Join-Path $projectRoot 'android\app\build.gradle')
        $releaseBuild=[regex]::Match($gradleConfig,'versionCode\s+(\d+)').Groups[1].Value
        if(-not $releaseVersion -or -not $releaseBuild){throw 'App-Version fehlt'}
        $outputApk = Join-Path $artifactRoot ('LambdaPro-'+$releaseVersion+'-debug.apk')
        Copy-Item -LiteralPath $apk -Destination $outputApk -Force
        Invoke-Checked (Join-Path $sdkRoot 'build-tools\35.0.0\apksigner.bat') @('verify', '--verbose', '--print-certs', $outputApk)
        $badging = & (Join-Path $sdkRoot 'build-tools\35.0.0\aapt2.exe') dump badging $outputApk 2>&1
        if ($LASTEXITCODE -ne 0) { throw 'APK manifest inspection failed.' }
        $badging | Set-Content -LiteralPath (Join-Path $artifactRoot 'android-apk-manifest.txt') -Encoding utf8
        foreach ($expected in @("package: name='de.famweisenbach.lambdapro'", "versionCode='$releaseBuild'", "versionName='$releaseVersion'", "sdkVersion:'23'", "targetSdkVersion:'35'", "uses-permission: name='android.permission.BLUETOOTH_SCAN'", "uses-permission: name='android.permission.BLUETOOTH_CONNECT'")) {
            if (-not ($badging | Select-String -SimpleMatch $expected)) { throw "APK manifest check missing: $expected" }
        }
        $apkHash = (Get-FileHash -LiteralPath $outputApk -Algorithm SHA256).Hash.ToLowerInvariant()
        $apkHash | Set-Content -LiteralPath ($outputApk + '.sha256') -Encoding ascii
        [pscustomobject]@{
            built_utc = [DateTime]::UtcNow.ToString('o'); artifact = $outputApk; bytes = (Get-Item -LiteralPath $outputApk).Length
            sha256 = $apkHash; signature_verified = $true; signing = 'Android debug certificate'
            application_id = 'de.famweisenbach.lambdapro'; version = $releaseVersion; build=[int]$releaseBuild; min_sdk = 23; target_sdk = 35
            build_tools = '35.0.0'; library_build_tools = '34.0.0'; gradle = '8.11.1'; android_gradle_plugin = '8.7.2'; offline = [bool]$Offline
        } | ConvertTo-Json -Depth 3 | Set-Content -LiteralPath (Join-Path $artifactRoot 'android-build-result.json') -Encoding utf8
        Write-Output "Installable debug APK: $outputApk"
    } finally { Pop-Location }
} finally { Stop-Transcript | Out-Null }
