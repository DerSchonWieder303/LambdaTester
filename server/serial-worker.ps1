param(
    [Parameter(Mandatory = $true)]
    [ValidatePattern('^COM[1-9][0-9]{0,3}$')]
    [string] $Port,
    [ValidateSet(9600)]
    [int] $Baud = 9600
)

$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false)
$serial = $null
$inputReader = $null
$failed = $false

function Send-Event([hashtable] $Event) {
    [Console]::Out.WriteLine(($Event | ConvertTo-Json -Compress -Depth 3))
    [Console]::Out.Flush()
}

try {
    $serial = [System.IO.Ports.SerialPort]::new($Port, $Baud, [System.IO.Ports.Parity]::None, 8, [System.IO.Ports.StopBits]::One)
    $serial.DtrEnable = $false
    $serial.RtsEnable = $false
    $serial.Handshake = [System.IO.Ports.Handshake]::None
    $serial.ReadTimeout = 200
    $serial.Open()
    Send-Event @{type = 'connected'; port = $Port}
    # Console.In is a synchronized reader whose ReadLineAsync can block the caller.
    # A dedicated StreamReader keeps the serial receive loop independent of stdin.
    $inputReader = [System.IO.StreamReader]::new([Console]::OpenStandardInput())
    $stopTask = $inputReader.ReadLineAsync()
    $buffer = [byte[]]::new(2048)
    while (-not $stopTask.IsCompleted) {
        try {
            $count = $serial.Read($buffer, 0, $buffer.Length)
            if ($count -gt 0) {
                Send-Event @{type = 'data'; base64 = [Convert]::ToBase64String($buffer, 0, $count)}
            }
        } catch [System.TimeoutException] {
            # Bounded reads allow stdin shutdown without serial writes or reset.
        }
    }
} catch {
    $failed = $true
    Send-Event @{type = 'error'; message = "USB-Verbindung zu ${Port} fehlgeschlagen: $($_.Exception.Message)"}
} finally {
    if ($null -ne $serial) {
        try { if ($serial.IsOpen) { $serial.Close() } } catch { }
        $serial.Dispose()
    }
    if ($null -ne $inputReader) { $inputReader.Dispose() }
    Send-Event @{type = 'disconnected'}
}

if ($failed) { exit 1 }
