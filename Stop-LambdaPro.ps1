$ErrorActionPreference = 'Stop'
try { $health = Invoke-RestMethod 'http://127.0.0.1:4173/api/health' -TimeoutSec 2 }
catch { Write-Output 'Lambda Pro ist bereits beendet.'; exit 0 }
if ($health.service -ne 'lambda-pro') { throw 'Port 4173 gehört zu einem anderen Dienst.' }
$listener = Get-NetTCPConnection -LocalAddress '127.0.0.1' -LocalPort 4173 -State Listen | Select-Object -First 1
$serverProcess = Get-CimInstance Win32_Process -Filter "ProcessId=$($listener.OwningProcess)"
if ($serverProcess.Name -ne 'node.exe' -or $serverProcess.CommandLine -notmatch 'server[/\\]server\.mjs') { throw 'Serverprozess konnte nicht eindeutig zugeordnet werden.' }
Stop-Process -Id $serverProcess.ProcessId
Write-Output 'Lambda Pro beendet. Ein offener USB-Empfang wird geschlossen.'
