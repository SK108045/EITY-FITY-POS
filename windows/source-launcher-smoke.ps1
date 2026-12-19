$ErrorActionPreference = 'Stop'
$root = Split-Path $PSScriptRoot -Parent
$launcher = Join-Path $root 'windows\start-source-pos.ps1'
$tokens = $null
$parseErrors = $null
[System.Management.Automation.Language.Parser]::ParseFile($launcher, [ref]$tokens, [ref]$parseErrors) | Out-Null
if ($parseErrors.Count -gt 0) { throw "Launcher PowerShell syntax error: $($parseErrors[0].Message)" }
$source = Get-Content -LiteralPath $launcher -Raw
if ($source -match '--app=') { throw 'Launcher must open a normal browser tab, not browser app mode.' }

$scriptsToParse = @(
    (Join-Path $PSScriptRoot 'start-source-pos.ps1'),
    (Join-Path $PSScriptRoot 'stop-source-pos.ps1'),
    (Join-Path $PSScriptRoot 'ensure-node.ps1')
)
foreach ($scriptPath in $scriptsToParse) {
    $scriptTokens = $null
    $scriptErrors = $null
    [System.Management.Automation.Language.Parser]::ParseFile($scriptPath, [ref]$scriptTokens, [ref]$scriptErrors) | Out-Null
    if ($scriptErrors.Count -gt 0) {
        throw ('PowerShell syntax error in ' + $scriptPath + ': ' + $scriptErrors[0].Message)
    }
}

$health = $null
try {
    $result = & $launcher -NoBrowser
    if (-not $result -or $result.PosReady -ne $true -or $result.Storage -ne 'sqlite') {
        throw 'Source launcher did not report a ready SQLite POS server.'
    }

    $health = Invoke-RestMethod -Uri 'http://127.0.0.1:3000/api/local/health' -TimeoutSec 10
    if ($health.app -ne 'oraforge-pos' -or $health.storage -ne 'sqlite') {
        throw 'Health endpoint did not identify the local SQLite POS server.'
    }

    foreach ($route in @('/pos', '/admin.html', '/sqlite-bridge.js')) {
        $response = Invoke-WebRequest -Uri "http://127.0.0.1:3000$route" -TimeoutSec 10
        if ($response.StatusCode -ne 200) { throw "Failed GET $route" }
    }

    $stats = Invoke-RestMethod -Uri 'http://127.0.0.1:3000/api/local/db/stats' -TimeoutSec 10
    if ($null -eq $stats) { throw 'SQLite database stats endpoint returned no data.' }
    Write-Output 'PASS: Windows BAT source launcher starts the local SQLite server and serves the browser portal.'
}
finally {
    if ($health -and $health.instance) {
        try {
            Invoke-RestMethod -Uri 'http://127.0.0.1:3000/api/local/stop' -Method Post -Headers @{ 'X-POS-Instance' = $health.instance } -TimeoutSec 5 | Out-Null
        } catch { Write-Warning "Could not stop the CI smoke-test server: $_" }
    }
}
