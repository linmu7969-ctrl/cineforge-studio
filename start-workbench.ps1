param([switch]$NoBrowser)
$ErrorActionPreference = 'Stop'
$appRoot = $PSScriptRoot

# Load optional local .env without overwriting existing environment variables
$envFile = Join-Path $appRoot '.env'
if (Test-Path -LiteralPath $envFile) {
    foreach ($rawLine in Get-Content -LiteralPath $envFile -Encoding UTF8) {
        $line = $rawLine.Trim()
        if (-not $line -or $line.StartsWith('#')) { continue }
        $eq = $line.IndexOf('=')
        if ($eq -lt 1) { continue }
        $key = $line.Substring(0, $eq).Trim()
        $val = $line.Substring($eq + 1).Trim()
        if (($val.StartsWith('"') -and $val.EndsWith('"')) -or ($val.StartsWith("'") -and $val.EndsWith("'"))) {
            $val = $val.Substring(1, $val.Length - 2)
        }
        if (-not [Environment]::GetEnvironmentVariable($key) -and $val -ne '') {
            [Environment]::SetEnvironmentVariable($key, $val, 'Process')
        }
    }
}

$dataRoot = if ($env:TUNSENG_DATA_DIR) { $env:TUNSENG_DATA_DIR } else { Join-Path $appRoot 'data' }
$nodeExe = (Get-Command node.exe -ErrorAction Stop).Source
$npmCmd = (Get-Command npm.cmd -ErrorAction Stop).Source
$blenderPort = if ($env:TUNSENG_BLENDER_PORT) { [int]$env:TUNSENG_BLENDER_PORT } else { 9876 }
$httpPort = if ($env:TUNSENG_PORT) { [int]$env:TUNSENG_PORT } else { 7869 }
New-Item -ItemType Directory -Path $dataRoot -Force | Out-Null

# Auto-install dependencies and build frontend bundles on first run
$needsInstall = (-not (Test-Path -LiteralPath (Join-Path $appRoot 'node_modules'))) -or
                (-not (Test-Path -LiteralPath (Join-Path $appRoot 'cineforge-studio\node_modules'))) -or
                (-not (Test-Path -LiteralPath (Join-Path $appRoot 'cineforge-canvas\node_modules')))
$needsBuild = (-not (Test-Path -LiteralPath (Join-Path $appRoot 'dist\index.html'))) -or
              (-not (Test-Path -LiteralPath (Join-Path $appRoot 'cineforge-studio\dist\index.html'))) -or
              (-not (Test-Path -LiteralPath (Join-Path $appRoot 'cineforge-canvas\dist\index.html')))

if ($needsInstall) {
    Write-Output 'First-time setup: installing dependencies and building frontend bundles...'
    Push-Location $appRoot
    try {
        & $npmCmd run setup
        if ($LASTEXITCODE -ne 0) { throw 'npm run setup failed.' }
    } finally {
        Pop-Location
    }
} elseif ($needsBuild) {
    Write-Output 'Building missing frontend bundles...'
    Push-Location $appRoot
    try {
        & $npmCmd run build:all
        if ($LASTEXITCODE -ne 0) { throw 'npm run build:all failed.' }
    } finally {
        Pop-Location
    }
}

function Resolve-BlenderExe {
    if ($env:TUNSENG_BLENDER_EXE -and (Test-Path -LiteralPath $env:TUNSENG_BLENDER_EXE)) {
        return $env:TUNSENG_BLENDER_EXE
    }
    $cmd = Get-Command blender.exe -ErrorAction SilentlyContinue
    if ($cmd -and (Test-Path -LiteralPath $cmd.Source)) {
        return $cmd.Source
    }
    $pf = if ($env:ProgramFiles) { $env:ProgramFiles } else { 'C:\Program Files' }
    $bfRoot = Join-Path $pf 'Blender Foundation'
    if (Test-Path -LiteralPath $bfRoot) {
        $candidates = Get-ChildItem -LiteralPath $bfRoot -Directory -Filter 'Blender*' -ErrorAction SilentlyContinue | Sort-Object Name -Descending
        foreach ($dir in $candidates) {
            $candidate = Join-Path $dir.FullName 'blender.exe'
            if (Test-Path -LiteralPath $candidate) { return $candidate }
        }
    }
    return $null
}

function Get-Listener([int]$port) {
    Get-NetTCPConnection -LocalPort $port -State Listen -ErrorAction SilentlyContinue | Select-Object -First 1
}
function Get-OwnedListener([int]$port, [string]$markerName, [string]$executable) {
    $listener = Get-Listener $port
    if (-not $listener) { return $null }
    $markerPath = Join-Path $dataRoot $markerName
    if (-not (Test-Path -LiteralPath $markerPath)) { throw "Port $port is occupied by an unmanaged process. No existing application was changed." }
    $marker = Get-Content -LiteralPath $markerPath -Raw | ConvertFrom-Json
    $owned = Get-Process -Id $listener.OwningProcess -ErrorAction Stop
    if ($owned.Id -ne $marker.processId -or $owned.Path -ne $executable -or [string]$owned.StartTime.ToUniversalTime().Ticks -ne [string]$marker.startTicks) {
        throw "Port $port belongs to a different process. No existing application was changed."
    }
    return $owned
}
function Save-Owner($owned, [string]$name) {
    @{ processId = $owned.Id; startTicks = [string]$owned.StartTime.ToUniversalTime().Ticks } | ConvertTo-Json | Set-Content -LiteralPath (Join-Path $dataRoot $name) -Encoding UTF8
}
function Wait-ForListener([int]$port, [int]$expectedId) {
    for ($attempt = 0; $attempt -lt 100; $attempt++) {
        $listener = Get-Listener $port
        if ($listener) {
            if ($listener.OwningProcess -ne $expectedId) { throw "Port $port was occupied by a different process during startup." }
            return
        }
        if (-not (Get-Process -Id $expectedId -ErrorAction SilentlyContinue)) { throw "Startup failed. Check the logs in $dataRoot." }
        Start-Sleep -Milliseconds 200
    }
    throw "Port $port did not become ready. Check the logs in $dataRoot."
}

$networkConfig = Join-Path $dataRoot 'gpt-network\config.yaml'
if (Test-Path -LiteralPath $networkConfig) {
    $networkCmd = Get-Command verge-mihomo.exe, mihomo.exe -ErrorAction SilentlyContinue | Select-Object -First 1
    $networkExe = if ($env:TUNSENG_MIHOMO_EXE) { $env:TUNSENG_MIHOMO_EXE } elseif ($networkCmd) { $networkCmd.Source } else { $null }
    if ($networkExe -and (Test-Path -LiteralPath $networkExe)) {
        $networkProcess = Get-OwnedListener 17897 'gpt-network-owner.json' $networkExe
        if (-not $networkProcess) {
            $networkFolder = Split-Path -Parent $networkConfig
            $networkProcess = Start-Process -FilePath $networkExe -ArgumentList @('-d', ('"' + $networkFolder + '"'), '-f', ('"' + $networkConfig + '"')) -WindowStyle Hidden -PassThru -RedirectStandardOutput (Join-Path $dataRoot 'gpt-network.log') -RedirectStandardError (Join-Path $dataRoot 'gpt-network-error.log')
            Save-Owner $networkProcess 'gpt-network-owner.json'
            Wait-ForListener 17897 $networkProcess.Id
        }
        $env:TUNSENG_GPT_PROXY = 'http://127.0.0.1:17897'
    } else {
        Write-Output 'Note: Local network helper executable not found; skipping optional gpt-network proxy.'
    }
}

$blenderExe = Resolve-BlenderExe
if ($blenderExe) {
    $env:TUNSENG_BLENDER_EXE = $blenderExe
    $env:BLENDERMCP_NO_UPDATE_CHECK = '1'
    $env:TUNSENG_BLENDER_PORT = [string]$blenderPort
    $blenderProcess = Get-OwnedListener $blenderPort 'blender-owner.json' $blenderExe
    if (-not $blenderProcess) {
        $startupScript = Join-Path $appRoot 'blender\launch.py'
        $blenderProcess = Start-Process -FilePath $blenderExe -ArgumentList @('--python', ('"' + $startupScript + '"')) -WindowStyle Hidden -PassThru -RedirectStandardOutput (Join-Path $dataRoot 'blender.log') -RedirectStandardError (Join-Path $dataRoot 'blender-error.log')
        Save-Owner $blenderProcess 'blender-owner.json'
        Wait-ForListener $blenderPort $blenderProcess.Id
    }
} else {
    Write-Output 'Note: Blender not detected (optional 3D whitebox module skipped). Starting CineForge Studio & Infinite Canvas...'
}

$httpProcess = Get-OwnedListener $httpPort 'server-owner.json' $nodeExe
if (-not $httpProcess) {
    $httpProcess = Start-Process -FilePath $nodeExe -ArgumentList @('--env-file-if-exists=.env', 'server/http.mjs') -WorkingDirectory $appRoot -WindowStyle Hidden -PassThru -RedirectStandardOutput (Join-Path $dataRoot 'server.log') -RedirectStandardError (Join-Path $dataRoot 'server-error.log')
    Save-Owner $httpProcess 'server-owner.json'
    Wait-ForListener $httpPort $httpProcess.Id
}
$address = "http://127.0.0.1:$httpPort/"
Write-Output "Workbench ready: $address"
if (-not $NoBrowser) { Start-Process $address }
