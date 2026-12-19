param([switch]$NoBrowser)
$ErrorActionPreference = 'Stop'
$projectRoot = Split-Path $PSScriptRoot -Parent
$dataRoot = Join-Path $env:LOCALAPPDATA 'OraforgePOS'
$baseUrl = 'http://localhost:3000'
$healthUrl = 'http://127.0.0.1:3000'
$owned = $false
$mutex = New-Object Threading.Mutex($false, 'Local\OraforgePOS-Source-Launch')

function Read-LocalHealth {
    try {
        $health = Invoke-RestMethod -Uri "$healthUrl/api/local/health" -TimeoutSec 3
        if ($health.app -eq 'oraforge-pos' -and $health.storage -eq 'sqlite') { return $health }
    } catch {}
    return $null
}

function Test-LocalPort {
    $socket = New-Object Net.Sockets.TcpClient
    try { $socket.Connect('127.0.0.1', 3000); return $true }
    catch { return $false }
    finally { $socket.Dispose() }
}

try {
    try { $owned = $mutex.WaitOne(10000) }
    catch [Threading.AbandonedMutexException] { $owned = $true }
    if (-not $owned) { throw 'Another Oraforge POS launch is starting. Please try again shortly.' }

    foreach ($relative in @('capacitor\dev-server.js', 'capacitor\etims-windows.js', 'capacitor\sqlite-store.js', 'capacitor\www\sqlite-bridge.js', 'capacitor\www\sqlite-desktop.js', 'windows\ensure-node.ps1')) {
        if (-not (Test-Path -LiteralPath (Join-Path $projectRoot $relative))) {
            throw 'POS server files or the browser SQLite bridge are missing. Keep the complete POS folder together.'
        }
    }

    New-Item -ItemType Directory -Path $dataRoot -Force | Out-Null
    $logRoot = Join-Path $dataRoot 'logs'
    New-Item -ItemType Directory -Path $logRoot -Force | Out-Null
    New-Item -ItemType Directory -Path (Join-Path $dataRoot 'backups') -Force | Out-Null
    $nodeHelper = Join-Path $PSScriptRoot 'ensure-node.ps1'
    if (-not (Test-Path -LiteralPath $nodeHelper)) { throw 'The portable Node runtime helper is missing from the Windows folder.' }
    $nodeExe = [string](& $nodeHelper -DataRoot $dataRoot | Select-Object -Last 1)
    if (-not $nodeExe -or -not (Test-Path -LiteralPath $nodeExe)) { throw 'Could not prepare the local Node runtime.' }
    & $nodeExe -e "require('node:sqlite')" 2>$null
    if ($LASTEXITCODE -ne 0) { throw 'The prepared Node runtime does not provide SQLite.' }

    # Preserve the existing profile for any browser-side data not yet imported.
    # Launch a normal Edge/Chrome browser tab, never an --app window.
    $browserKind = 'edge'
    $launcherConfig = Join-Path $dataRoot 'launcher.json'
    if (Test-Path -LiteralPath $launcherConfig) {
        $saved = Get-Content -LiteralPath $launcherConfig -Raw | ConvertFrom-Json
        if ($saved.Browser -notin @('edge', 'chrome')) { throw 'Saved POS browser settings are invalid. Keep the existing Oraforge data folder.' }
        $browserKind = $saved.Browser
    }

    $browserFile = if ($browserKind -eq 'chrome') { 'chrome.exe' } else { 'msedge.exe' }
    $browserSubdirectory = if ($browserKind -eq 'chrome') { 'Google\Chrome\Application\chrome.exe' } else { 'Microsoft\Edge\Application\msedge.exe' }
    $browser = @()
    if (-not $NoBrowser) {
        $browserPaths = @()
        foreach ($registryRoot in @('HKCU:', 'HKLM:')) {
            $key = "$registryRoot\Software\Microsoft\Windows\CurrentVersion\App Paths\$browserFile"
            if (Test-Path -LiteralPath $key) {
                $value = (Get-ItemProperty -LiteralPath $key).'(default)'
                if ($value) { $browserPaths += $value.Trim('"') }
            }
        }
        $programFilesX86 = (Get-Item -Path 'Env:ProgramFiles(x86)' -ErrorAction SilentlyContinue).Value
        foreach ($directory in @($env:ProgramFiles, $programFilesX86, $env:LOCALAPPDATA)) {
            if ($directory) { $browserPaths += Join-Path $directory $browserSubdirectory }
        }
        $browser = @($browserPaths | Where-Object { Test-Path -LiteralPath $_ } | Select-Object -First 1)
        if ($browser.Count -ne 1) { throw "Install $browserKind to open the POS portal. The launcher will not switch browser profiles automatically." }
    }

    $health = Read-LocalHealth
    if ($health) {
        $existingProcess = Get-CimInstance Win32_Process -Filter "ProcessId = $($health.pid)" -ErrorAction SilentlyContinue
        $commandLine = if ($existingProcess) { [string]$existingProcess.CommandLine } else { '' }
        $expectedServer = Join-Path $projectRoot 'capacitor\dev-server.js'
        if (-not ($commandLine -and $commandLine.IndexOf($expectedServer, [StringComparison]::OrdinalIgnoreCase) -ge 0)) {
            throw 'Port 3000 is serving another Oraforge POS copy. Close that server before launching this copy; no process was stopped.'
        }
    } else {
        if (Test-LocalPort) { throw 'Port 3000 is already in use by another application. Close it before starting Oraforge POS; no other process was stopped.' }

        $env:POS_DESKTOP = '1'
        $env:PORT = '3000'
        $env:POS_PORT = '3000'
        $env:POS_DATA_DIR = $dataRoot
        $env:POS_BACKUP_DIR = Join-Path $dataRoot 'backups'
        $env:POS_BUILD = 'windows-local-browser'
        $env:POS_INSTANCE = [guid]::NewGuid().ToString('N')

        $logName = 'source-' + [guid]::NewGuid().ToString('N')
        $serverPath = Join-Path $projectRoot 'capacitor\dev-server.js'
        $process = Start-Process -FilePath $nodeExe -ArgumentList ('"' + $serverPath + '"') -WorkingDirectory (Join-Path $projectRoot 'capacitor') -WindowStyle Hidden -RedirectStandardOutput (Join-Path $logRoot ($logName + '.log')) -RedirectStandardError (Join-Path $logRoot ($logName + '.error.log')) -PassThru

        $deadline = [DateTime]::UtcNow.AddSeconds(25)
        do {
            $health = Read-LocalHealth
            if ($health) { break }
            $process.Refresh()
            if ($process.HasExited) { throw "The POS server stopped during startup. Check logs in $logRoot." }
            Start-Sleep -Milliseconds 250
        } while ([DateTime]::UtcNow -lt $deadline)
        if (-not $health) { throw "The POS server did not become ready. Check logs in $logRoot." }
    }

    if ($NoBrowser) {
        [pscustomobject]@{ PosReady = $true; Storage = 'sqlite'; Browser = $browserKind; Url = "$baseUrl/pos" }
    } else {
        $browserProfilePath = Join-Path $dataRoot ('browser-' + $browserKind)
        Start-Process -FilePath $browser[0] -ArgumentList @('--user-data-dir="' + $browserProfilePath + '"', '--no-first-run', '--no-default-browser-check', "$baseUrl/pos") | Out-Null
        Write-Host "Oraforge POS is running at $baseUrl/pos"
    }
} catch {
    [Console]::Error.WriteLine($_.Exception.Message)
    exit 1
} finally {
    if ($owned) { $mutex.ReleaseMutex() }
    $mutex.Dispose()
}
