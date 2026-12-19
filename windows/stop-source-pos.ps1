$ErrorActionPreference = 'Stop'
$projectRoot = Split-Path $PSScriptRoot -Parent
$baseUrl = 'http://127.0.0.1:3000'

try {
    $health = Invoke-RestMethod -Uri "$baseUrl/api/local/health" -TimeoutSec 3
} catch {
    Write-Host 'Oraforge POS is not running.'
    exit 0
}
if ($health.app -ne 'oraforge-pos' -or $health.storage -ne 'sqlite') {
    throw 'Port 3000 is not serving the local SQLite POS. No process was stopped.'
}

$process = Get-CimInstance Win32_Process -Filter "ProcessId = $($health.pid)" -ErrorAction SilentlyContinue
$commandLine = if ($process) { [string]$process.CommandLine } else { '' }
$expectedServer = Join-Path $projectRoot 'capacitor\dev-server.js'
if (-not ($commandLine -and $commandLine.IndexOf($expectedServer, [StringComparison]::OrdinalIgnoreCase) -ge 0)) {
    throw 'The POS server belongs to another folder. No process was stopped.'
}

Invoke-RestMethod -Uri "$baseUrl/api/local/stop" -Method Post -Headers @{ 'X-POS-Instance' = $health.instance } -TimeoutSec 5 | Out-Null
Write-Host 'Oraforge POS server stopped.'
