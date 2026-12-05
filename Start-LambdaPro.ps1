param([switch]$NoBrowser)
$ErrorActionPreference = 'Stop'
$projectRoot = $PSScriptRoot
$url = 'http://127.0.0.1:4173'
if (-not (Test-Path -LiteralPath (Join-Path $projectRoot 'dist\index.html'))) { throw 'App-Build fehlt. Im Projektordner npm ci und npm run build ausführen.' }
function Get-AppHealth {
    try { Invoke-RestMethod -Uri ($url + '/api/health') -TimeoutSec 1 } catch { $null }
}
$health = Get-AppHealth
if ($null -ne $health -and $health.service -ne 'lambda-pro') { throw 'Port 4173 ist durch einen anderen Dienst belegt.' }
if ($null -eq $health) {
    $node = (Get-Command node.exe -ErrorAction Stop).Source
    $logRoot = Join-Path $projectRoot 'logs'
    New-Item -ItemType Directory -Path $logRoot -Force | Out-Null
    $process = Start-Process -FilePath $node -ArgumentList @('server/server.mjs') -WorkingDirectory $projectRoot -WindowStyle Hidden -PassThru -RedirectStandardOutput (Join-Path $logRoot 'server.log') -RedirectStandardError (Join-Path $logRoot 'server-error.log')
    for ($i = 0; $i -lt 30; $i++) {
        Start-Sleep -Milliseconds 250
        $health = Get-AppHealth
        if ($null -ne $health -or $process.HasExited) { break }
    }
    if ($null -eq $health -or $health.service -ne 'lambda-pro') { throw 'Lambda Pro konnte nicht gestartet werden. Details stehen in logs\server-error.log.' }
}
if (-not $NoBrowser) {
    $edge = Join-Path ${env:ProgramFiles(x86)} 'Microsoft\Edge\Application\msedge.exe'
    if (Test-Path -LiteralPath $edge) {
        $profile = Join-Path $projectRoot '.app-profile'
        $browserArguments = @("--app=$url", "--user-data-dir=`"$profile`"")
        Start-Process -FilePath $edge -ArgumentList $browserArguments
    } else { Start-Process $url }
}
Write-Output ('Lambda Pro läuft: ' + $url)
