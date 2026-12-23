<#
.SYNOPSIS
  One-command J.A.R.V.I.S installer (downloads a release, then runs its setup.ps1).

.DESCRIPTION
  Downloads jarvis-<version>-setup.zip from the GitHub releases of LUCIFERO-beep/jarvis,
  extracts it into %LOCALAPPDATA%\Programs\JARVIS\<version>, then runs setup.ps1 which
  installs all recommended components (Node.js 22.5+, Electron overlay, Ollama + qwen2.5:1.5b,
  uv/Python, KiCad) and creates a Desktop shortcut.

  Run directly:
    powershell -ExecutionPolicy Bypass -File .\install.ps1 -Version 1.9.0
  or one-liner (defaults to the latest release):
    irm https://raw.githubusercontent.com/LUCIFERO-beep/jarvis/main/install.ps1 | iex
  Options via environment: $env:JARVIS_VERSION='1.9.0'; $env:JARVIS_DIR='D:\Apps\JARVIS'; $env:JARVIS_MINIMAL='1'
#>
param(
  [string]$Version = $env:JARVIS_VERSION,
  [string]$Dir = $env:JARVIS_DIR,
  [switch]$Minimal,
  [switch]$NoKiCad,
  [switch]$DryRun,
  [switch]$NoLaunch
)

$ErrorActionPreference = 'Stop'
$repo = 'LUCIFERO-beep/jarvis'
if (-not $Version) { $Version = 'latest' }
$Version = $Version.TrimStart('v')
if ($env:JARVIS_MINIMAL -eq '1') { $Minimal = $true }
if (-not $Dir) { $Dir = Join-Path $env:LOCALAPPDATA 'Programs\JARVIS' }

Write-Host ("J.A.R.V.I.S installer - requested version: " + $Version) -ForegroundColor Cyan

if ($Version -eq 'latest') {
  try {
    $rel = Invoke-RestMethod -Uri ("https://api.github.com/repos/" + $repo + "/releases/latest") -Headers @{ 'User-Agent' = 'jarvis-installer'; 'Accept' = 'application/vnd.github+json' }
    $Version = ([string]$rel.tag_name).TrimStart('v')
  } catch {
    $Version = '1.9.6'
    Write-Host ("Could not query the latest release (" + $_.Exception.Message + "); using v" + $Version) -ForegroundColor Yellow
  }
}
$assetName = "jarvis-" + $Version + "-setup.zip"
$url = "https://github.com/" + $repo + "/releases/download/v" + $Version + "/" + $assetName
$target = Join-Path $Dir ("jarvis-" + $Version)

Write-Host ("Downloading " + $assetName + " ...") -ForegroundColor Gray
Write-Host ("  " + $url) -ForegroundColor DarkGray
if ($DryRun) {
  Write-Host ("would download to " + $target + " and run setup.ps1") -ForegroundColor Yellow
  exit 0
}
New-Item -ItemType Directory -Force -Path $Dir | Out-Null
$zip = Join-Path $Dir $assetName
try {
  [Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12
  Invoke-WebRequest -Uri $url -OutFile $zip -UseBasicParsing
} catch {
  Write-Host ("Download failed: " + $_.Exception.Message) -ForegroundColor Red
  Write-Host "Check the version exists at https://github.com/$repo/releases - available setup zips: 1.8.0, 1.8.1, 1.9.0, 1.9.1, 1.9.2, 1.9.3, 1.9.4, 1.9.5, 1.9.6" -ForegroundColor Yellow
  exit 1
}
if (Test-Path $target) { Remove-Item -Recurse -Force $target }
Write-Host ("Extracting to " + $target + " ...") -ForegroundColor Gray
Expand-Archive -Path $zip -DestinationPath $Dir -Force
if (-not (Test-Path (Join-Path $target 'setup.ps1'))) {
  # zip root may be the folder itself without wrapper
  $found = Get-ChildItem -Path $Dir -Recurse -Filter setup.ps1 -ErrorAction SilentlyContinue | Where-Object { $_.FullName -notmatch '\\jarvis-\d' -or $_.FullName -match [regex]::Escape('jarvis-' + $Version) } | Select-Object -First 1
  if ($found) { $target = Split-Path -Parent $found.FullName } else { $target = Join-Path $Dir ("jarvis-" + $Version); if (Test-Path (Join-Path $target 'jarvis-' + $Version)) { $target = Join-Path $target ('jarvis-' + $Version) } }
}
$setup = Join-Path $target 'setup.ps1'
if (-not (Test-Path $setup)) {
  Write-Host ("setup.ps1 not found in " + $target) -ForegroundColor Red
  exit 1
}
$argsList = @('-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', $setup)
if ($Minimal) { $argsList += '-Minimal' }
if ($NoKiCad) { $argsList += '-NoKiCad' }
if ($NoLaunch) { $argsList += '-NoLaunch' }
& powershell @argsList
exit $LASTEXITCODE
