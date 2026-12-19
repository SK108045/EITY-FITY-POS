param(
    [Parameter(Mandatory = $true)][string]$DataRoot
)
$ErrorActionPreference = 'Stop'
$NodeVersion = 'v24.24.0'
$MinimumVersion = [version]'24.24.0'

$systemNode = Get-Command node.exe -ErrorAction SilentlyContinue
if ($systemNode) {
    $systemVersionText = & $systemNode.Source --version 2>$null
    if ($systemVersionText -match '^v?(\d+\.\d+\.\d+)') {
        $systemVersion = [version]$Matches[1]
        if ($systemVersion -ge $MinimumVersion) {
            & $systemNode.Source -e "require('node:sqlite')" 2>$null
            if ($LASTEXITCODE -eq 0) {
                Write-Output $systemNode.Source
                return
            }
        }
    }
}

$architecture = if ($env:PROCESSOR_ARCHITECTURE -eq 'ARM64') { 'arm64' } else { 'x64' }
if ($architecture -eq 'arm64') {
    $archiveName = "node-$NodeVersion-win-arm64.zip"
    $expectedSha256 = 'e182bd1026a6811c5ef22d8380dcc0bbb78006f752ee911f830f9b418e0da22f'
} else {
    $archiveName = "node-$NodeVersion-win-x64.zip"
    $expectedSha256 = '97cde0e6f2bfc44422cdb37ea507ca06f257b8bd70852ee532d44684e46561fc'
}

$runtimeRoot = Join-Path $DataRoot 'runtime'
$runtimeDirectory = Join-Path $runtimeRoot "node-$NodeVersion-win-$architecture"
$nodePath = Join-Path $runtimeDirectory 'node.exe'
if (Test-Path -LiteralPath $nodePath) {
    & $nodePath --version 2>$null
    if ($LASTEXITCODE -eq 0) {
        & $nodePath -e "require('node:sqlite')" 2>$null
        if ($LASTEXITCODE -eq 0) {
            Write-Output $nodePath
            return
        }
    }
}

New-Item -ItemType Directory -Path $runtimeRoot -Force | Out-Null
$archivePath = Join-Path $runtimeRoot ($archiveName + '.download')
$extractRoot = Join-Path $runtimeRoot ('.node-install-' + [guid]::NewGuid().ToString('N'))
$downloadUrl = "https://nodejs.org/dist/$NodeVersion/$archiveName"
$oldProgress = $ProgressPreference
try {
    $ProgressPreference = 'SilentlyContinue'
    [Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12
    Write-Host "Oraforge POS: downloading the verified Node.js $NodeVersion runtime (first launch only)..."
    Invoke-WebRequest -Uri $downloadUrl -OutFile $archivePath -UseBasicParsing
    $actualSha256 = (Get-FileHash -LiteralPath $archivePath -Algorithm SHA256).Hash.ToLowerInvariant()
    if ($actualSha256 -ne $expectedSha256) {
        throw 'The downloaded Node runtime checksum did not match the official Node.js release checksum.'
    }

    Expand-Archive -LiteralPath $archivePath -DestinationPath $extractRoot -Force
    $extractedRoot = Join-Path $extractRoot "node-$NodeVersion-win-$architecture"
    $extractedNode = Join-Path $extractedRoot 'node.exe'
    if (-not (Test-Path -LiteralPath $extractedNode)) { throw 'The downloaded Node runtime archive did not contain node.exe.' }
    & $extractedNode --version 2>$null
    if ($LASTEXITCODE -ne 0) { throw 'The downloaded Node runtime could not start.' }
    & $extractedNode -e "require('node:sqlite')" 2>$null
    if ($LASTEXITCODE -ne 0) { throw 'The downloaded Node runtime does not provide SQLite.' }

    if (Test-Path -LiteralPath $runtimeDirectory) { Remove-Item -LiteralPath $runtimeDirectory -Recurse -Force }
    Move-Item -LiteralPath $extractedRoot -Destination $runtimeDirectory
    Write-Output $nodePath
}
finally {
    $ProgressPreference = $oldProgress
    Remove-Item -LiteralPath $archivePath -Force -ErrorAction SilentlyContinue
    Remove-Item -LiteralPath $extractRoot -Recurse -Force -ErrorAction SilentlyContinue
}
