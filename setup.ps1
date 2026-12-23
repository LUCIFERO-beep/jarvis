<#
.SYNOPSIS
  J.A.R.V.I.S recommended setup for Windows 10/11.

.DESCRIPTION
  Installs everything recommended to run J.A.R.V.I.S on this PC:
    1. Node.js 22.5+ (runtime, required)            - winget: OpenJS.NodeJS.LTS
    2. npm dependencies (Electron overlay + WebGL)  - npm install
    3. Ollama + local model qwen2.5:1.5b            - winget: Ollama.Ollama, ollama pull
    4. uv / uvx + Python 3.12 (MCP tool servers)    - winget: astral-sh.uv, Python.Python.3.12
    5. KiCad (PCB design feature)                   - winget: KiCad.KiCad
    6. Desktop shortcut "J.A.R.V.I.S" -> JARVIS.exe
  Safe to re-run: already-installed items are skipped.

.PARAMETER Minimal
  Only Node.js, npm dependencies and the desktop shortcut (skip Ollama, uv/Python, KiCad).
.PARAMETER NoKiCad
  Skip KiCad (keeps Ollama, uv/Python).
.PARAMETER Model
  Ollama model to pull. Default: qwen2.5:1.5b.
.PARAMETER DryRun
  Print what would be installed; change nothing.
.PARAMETER NoShortcut
  Do not create the desktop shortcut.
.PARAMETER NoLaunch
  Do not start J.A.R.V.I.S when setup finishes.

.EXAMPLE
  .\SETUP.cmd
  Installs all recommended components and starts J.A.R.V.I.S.

.EXAMPLE
  powershell -ExecutionPolicy Bypass -File .\setup.ps1 -Minimal
  Only Node.js + npm dependencies + shortcut.
#>
param(
  [switch]$Minimal,
  [switch]$NoKiCad,
  [string]$Model = 'qwen2.5:1.5b',
  [switch]$DryRun,
  [switch]$NoShortcut,
  [switch]$NoLaunch
)

$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $MyInvocation.MyCommand.Path
$script:results = New-Object System.Collections.Generic.List[object]

function Say([string]$msg, [string]$color = 'Gray') { Write-Host $msg -ForegroundColor $color }
function Step([string]$msg) { Write-Host ''; Write-Host ("== " + $msg) -ForegroundColor Cyan }
function Good([string]$msg) { Write-Host ("   [ok]   " + $msg) -ForegroundColor Green }
function Info([string]$msg) { Write-Host ("   [info] " + $msg) -ForegroundColor Gray }
function Warn([string]$msg) { Write-Host ("   [warn] " + $msg) -ForegroundColor Yellow }
function Skip([string]$msg) { Write-Host ("   [skip] " + $msg) -ForegroundColor DarkGray }

function Add-Result([string]$name, [string]$status, [string]$note = '') {
  $script:results.Add([pscustomobject]@{ Component = $name; Status = $status; Note = $note })
}

function Refresh-Path {
  $machine = [Environment]::GetEnvironmentVariable('Path', 'Machine')
  $user = [Environment]::GetEnvironmentVariable('Path', 'User')
  $env:Path = ($machine, $user | Where-Object { $_ }) -join ';'
}

function Have([string]$name) {
  return [bool](Get-Command $name -ErrorAction SilentlyContinue)
}

function Get-WingetPath {
  $c = Get-Command winget -ErrorAction SilentlyContinue
  if ($c) { return $c.Source }
  return $null
}

function Winget-Install([string]$id, [string]$display) {
  $wg = Get-WingetPath
  if (-not $wg) {
    Warn ("winget is not available; install " + $display + " manually.")
    return $false
  }
  if ($DryRun) {
    Info ("would run: winget install --id " + $id + " -e --silent --accept-package-agreements --accept-source-agreements")
    return $true
  }
  Info ("installing " + $display + " (" + $id + ") via winget - this can take a few minutes...")
  & $wg install --id $id -e --silent --accept-package-agreements --accept-source-agreements
  $code = $LASTEXITCODE
  Refresh-Path
  if ($code -eq 0 -or $code -eq -1978335189 -or $code -eq -1978335212) { return $true }  # 0 or already installed / no update
  Warn ("winget exit code " + $code + " for " + $id)
  return $false
}

function Test-NodeVersion([string]$ver) {
  if (-not $ver) { return $false }
  if ($ver -match '^v?(\d+)\.(\d+)\.(\d+)') {
    $maj = [int]$Matches[1]; $min = [int]$Matches[2]
    if ($maj -gt 22) { return $true }
    if ($maj -eq 22 -and $min -ge 5) { return $true }
  }
  return $false
}

function Get-NodeVersion {
  $cmd = Get-Command node -ErrorAction SilentlyContinue
  if (-not $cmd) { return $null }
  try { return (& $cmd.Source --version).Trim() } catch { return $null }
}

function Test-Port([int]$port) {
  try {
    $c = New-Object System.Net.Sockets.TcpClient
    $iar = $c.BeginConnect('127.0.0.1', $port, $null, $null)
    $ok = $iar.AsyncWaitHandle.WaitOne(350, $false)
    if ($ok) { $c.EndConnect($iar) }
    $c.Close()
    return $ok
  } catch { return $false }
}

function Find-Ollama {
  $cmd = Get-Command ollama -ErrorAction SilentlyContinue
  if ($cmd) { return $cmd.Source }
  $guess = Join-Path $env:LOCALAPPDATA 'Programs\Ollama\ollama.exe'
  if (Test-Path $guess) { return $guess }
  return $null
}

Say ''
Say '  +------------------------------------------------------------+' 'Cyan'
Say '  |        J.A.R.V.I.S - recommended Windows setup            |' 'Cyan'
Say '  +------------------------------------------------------------+' 'Cyan'
Say ("  Source folder : " + $root) 'DarkGray'
if ($Minimal) { Say '  Profile       : Minimal (Node + Electron + shortcut only)' 'DarkGray' }
else { Say '  Profile       : Recommended (Node, Electron, Ollama + model, uv/Python, KiCad)' 'DarkGray' }
if ($DryRun) { Say '  Mode          : DRY RUN (nothing will be changed)' 'Yellow' }

# --- 1. Node.js --------------------------------------------------------------
Step '1/6  Node.js 22.5+ (runtime)'
$nodeVer = Get-NodeVersion
if (Test-NodeVersion $nodeVer) {
  Good ("Node.js " + $nodeVer + " is already installed")
  Add-Result 'Node.js' 'ok' $nodeVer
} else {
  if ($nodeVer) { Info ("found Node.js " + $nodeVer + ", need 22.5 or newer") } else { Info 'Node.js not found' }
  [void](Winget-Install 'OpenJS.NodeJS.LTS' 'Node.js LTS')
  $nodeVer = Get-NodeVersion
  if (Test-NodeVersion $nodeVer) {
    Good ("Node.js " + $nodeVer + " installed")
    Add-Result 'Node.js' 'installed' $nodeVer
  } elseif ($DryRun) {
    Info 'would install Node.js LTS'
    Add-Result 'Node.js' 'would install' 'OpenJS.NodeJS.LTS'
  } else {
    Warn 'Node.js 22.5+ is still not available. Install it from https://nodejs.org (LTS) and run SETUP.cmd again.'
    Add-Result 'Node.js' 'failed' 'install from https://nodejs.org'
    Write-Host ''
    Write-Host 'Setup cannot continue without Node.js 22.5+.' -ForegroundColor Red
    exit 1
  }
}

# --- 2. npm dependencies -----------------------------------------------------
Step '2/6  npm dependencies (Electron overlay for the transparent HUD)'
$pkg = Join-Path $root 'package.json'
$electronDir = Join-Path $root 'node_modules\electron'
if (-not (Test-Path $pkg)) {
  Warn 'package.json not found next to setup.ps1 - run SETUP.cmd from the extracted JARVIS folder.'
  Add-Result 'npm dependencies' 'failed' 'package.json missing'
} elseif (Test-Path $electronDir) {
  Good 'node_modules already present (Electron overlay installed)'
  Add-Result 'npm dependencies' 'ok' 'already installed'
} elseif ($DryRun) {
  Info 'would run: npm install --no-audit --no-fund'
  Add-Result 'npm dependencies' 'would install' 'npm install'
} else {
  Info 'running npm install (downloads Electron, ~120 MB)...'
  Push-Location $root
  $prevEap = $ErrorActionPreference
  $ErrorActionPreference = 'Continue'
  try {
    & npm install --no-audit --no-fund 2>&1 | ForEach-Object { Write-Host $_ }
    if ($LASTEXITCODE -eq 0 -and (Test-Path $electronDir)) {
      Good 'npm dependencies installed'
      Add-Result 'npm dependencies' 'installed' 'Electron overlay ready'
    } else {
      Warn 'npm install did not finish cleanly. Run "npm install" in the JARVIS folder and retry.'
      Add-Result 'npm dependencies' 'failed' 'run npm install'
    }
  } finally { Pop-Location; $ErrorActionPreference = $prevEap }
}

# --- 3. Ollama + model -------------------------------------------------------
Step '3/6  Ollama + local model (free, no API key, runs on the GPU)'
if ($Minimal) {
  Skip 'Ollama skipped (Minimal profile)'
  Add-Result 'Ollama' 'skipped' 'Minimal'
} else {
  $ollama = Find-Ollama
  if (-not $ollama) {
    [void](Winget-Install 'Ollama.Ollama' 'Ollama')
    $ollama = Find-Ollama
  }
  if (-not $ollama -and -not $DryRun) {
    Warn 'winget did not provide Ollama; trying the official installer download...'
    try {
      $tmp = Join-Path $env:TEMP 'OllamaSetup.exe'
      Invoke-WebRequest -Uri 'https://ollama.com/download/OllamaSetup.exe' -OutFile $tmp -UseBasicParsing
      Start-Process -FilePath $tmp -ArgumentList '/VERYSILENT','/NORESTART' -Wait
      $ollama = Find-Ollama
    } catch { Warn ("Ollama installer fallback failed: " + $_.Exception.Message) }
  }
  if ($ollama) {
    Good ("Ollama found: " + $ollama)
    if ($DryRun) {
      Info 'would make sure "ollama serve" is running on 127.0.0.1:11434'
      Info ("would run: ollama pull " + $Model)
      Add-Result 'Ollama' 'ok' 'server + model would be prepared'
      Add-Result ('Model ' + $Model) 'would pull' 'ollama pull'
    } else {
      if (-not (Test-Port 11434)) {
        Info 'starting Ollama service in the background...'
        Start-Process -FilePath $ollama -ArgumentList 'serve' -WindowStyle Hidden
        for ($i = 0; $i -lt 30 -and -not (Test-Port 11434); $i++) { Start-Sleep -Milliseconds 500 }
      }
      if (Test-Port 11434) {
        Good 'Ollama is listening on http://127.0.0.1:11434'
        Add-Result 'Ollama' 'ok' 'service running'
      } else {
        Warn 'Ollama service is not answering yet; it may still be starting. Model pull will try anyway.'
        Add-Result 'Ollama' 'warning' 'service not confirmed'
      }
      Info ("pulling model " + $Model + " (~1 GB, one time)...")
      $prevEap = $ErrorActionPreference
      $ErrorActionPreference = 'Continue'
      & $ollama pull $Model 2>&1 | ForEach-Object { Write-Host $_ }
      $ErrorActionPreference = $prevEap
      if ($LASTEXITCODE -eq 0) {
        Good ("model " + $Model + " ready")
        Add-Result ('Model ' + $Model) 'ok' 'pulled'
      } else {
        Warn ("ollama pull " + $Model + " failed; run it manually later.")
        Add-Result ('Model ' + $Model) 'failed' 'run: ollama pull ' + $Model
      }
    }
  } else {
    Warn 'Ollama not installed (optional for cloud providers, needed for free local chat/voice).'
    Add-Result 'Ollama' 'failed' 'install from https://ollama.com'
  }
}

# --- 4. uv + Python ----------------------------------------------------------
Step '4/6  uv / uvx + Python 3.12 (MCP tool servers such as KiCad MCP)'
if ($Minimal) {
  Skip 'uv/Python skipped (Minimal profile)'
  Add-Result 'uv / Python' 'skipped' 'Minimal'
} else {
  if (Have 'uvx') {
    Good 'uv/uvx is already installed'
    Add-Result 'uv / uvx' 'ok' 'already installed'
  } else {
    [void](Winget-Install 'astral-sh.uv' 'uv (uvx)')
    if (Have 'uvx') { Good 'uv/uvx installed'; Add-Result 'uv / uvx' 'installed' '' }
    elseif ($DryRun) { Info 'would install uv/uvx'; Add-Result 'uv / uvx' 'would install' 'astral-sh.uv' }
    else { Warn 'uvx not found after install - open a new terminal or install from https://docs.astral.sh/uv/'; Add-Result 'uv / uvx' 'failed' 'install from https://docs.astral.sh/uv/' }
  }
  if (Have 'python') {
    Good 'Python is already installed'
    Add-Result 'Python' 'ok' ''
  } else {
    [void](Winget-Install 'Python.Python.3.12' 'Python 3.12')
    if (Have 'python') { Good 'Python 3.12 installed'; Add-Result 'Python' 'installed' '' }
    elseif ($DryRun) { Info 'would install Python 3.12'; Add-Result 'Python' 'would install' 'Python.Python.3.12' }
    else { Warn 'Python not found after install.'; Add-Result 'Python' 'failed' 'install from https://www.python.org/downloads/' }
  }
}

# --- 5. KiCad ----------------------------------------------------------------
Step '5/6  KiCad (PCB design feature via KiCad MCP)'
if ($Minimal -or $NoKiCad) {
  Skip ('KiCad skipped (' + $(if ($Minimal) { 'Minimal profile' } else { '-NoKiCad' }) + ')')
  Add-Result 'KiCad' 'skipped' ''
} else {
  $kicad = Get-ChildItem 'C:\Program Files\KiCad' -ErrorAction SilentlyContinue | Select-Object -First 1
  if ($kicad -or (Have 'kicad-cli')) {
    Good 'KiCad is already installed'
    Add-Result 'KiCad' 'ok' 'already installed'
  } else {
    [void](Winget-Install 'KiCad.KiCad' 'KiCad')
    $kicad = Get-ChildItem 'C:\Program Files\KiCad' -ErrorAction SilentlyContinue | Select-Object -First 1
    if ($kicad -or (Have 'kicad-cli')) { Good 'KiCad installed'; Add-Result 'KiCad' 'installed' '' }
    elseif ($DryRun) { Info 'would install KiCad'; Add-Result 'KiCad' 'would install' 'KiCad.KiCad' }
    else { Warn 'KiCad not found after install - install from https://www.kicad.org/download/ (optional, only for PCB design).'; Add-Result 'KiCad' 'failed' 'optional; install from https://www.kicad.org/download/' }
  }
}

# --- 6. Desktop shortcut -----------------------------------------------------
Step '6/6  Desktop shortcut'
$launcher = Join-Path $root 'JARVIS.exe'
if (-not (Test-Path $launcher)) { $launcher = Join-Path $root 'Start JARVIS.cmd' }
if ($NoShortcut) {
  Skip 'Desktop shortcut skipped (-NoShortcut)'
  Add-Result 'Desktop shortcut' 'skipped' ''
} elseif ($DryRun) {
  Info ("would create Desktop shortcut 'J.A.R.V.I.S.lnk' -> " + $launcher)
  Add-Result 'Desktop shortcut' 'would create' ''
} else {
  try {
    $desktop = [Environment]::GetFolderPath('Desktop')
    $lnk = Join-Path $desktop 'J.A.R.V.I.S.lnk'
    $shell = New-Object -ComObject WScript.Shell
    $sc = $shell.CreateShortcut($lnk)
    $sc.TargetPath = $launcher
    $sc.WorkingDirectory = $root
    $sc.Description = 'J.A.R.V.I.S - AI operating assistant'
    $sc.Save()
    Good ("Desktop shortcut created: " + $lnk)
    Add-Result 'Desktop shortcut' 'created' $lnk
  } catch {
    Warn ("Could not create the shortcut: " + $_.Exception.Message)
    Add-Result 'Desktop shortcut' 'failed' ''
  }
}

# --- Summary -----------------------------------------------------------------
Write-Host ''
Write-Host '  ---------------- Setup summary ----------------' -ForegroundColor Cyan
$script:results | Format-Table -AutoSize Component, Status, Note | Out-String | Write-Host
if ($DryRun) {
  Write-Host '  DRY RUN finished - nothing was changed.' -ForegroundColor Yellow
  exit 0
}
Write-Host '  Next steps:' -ForegroundColor Cyan
Write-Host '   1. J.A.R.V.I.S opens automatically; otherwise double-click "J.A.R.V.I.S" on the Desktop or JARVIS.exe.'
Write-Host '   2. Open Providers -> Add provider -> pick a Type (e.g. Google AI Studio (Gemini), key from https://aistudio.google.com/apikey)'
Write-Host '      or use the local Ollama provider + model installed above. Press Add Provider -> Test -> Use.'
Write-Host '   3. Voice turns use Ollama automatically; hotkeys: Ctrl+Alt+J talk, Ctrl+Alt+Shift+H minimize, Ctrl+Alt+Shift+X hide.'
Write-Host ''
if (-not $NoLaunch) {
  $exe = Join-Path $root 'JARVIS.exe'
  if (Test-Path $exe) {
    Info 'starting J.A.R.V.I.S...'
    Start-Process -FilePath $exe
  } else {
    $cmd = Join-Path $root 'Start JARVIS.cmd'
    if (Test-Path $cmd) { Start-Process -FilePath $cmd }
  }
}
Write-Host 'Setup complete.' -ForegroundColor Green
exit 0
