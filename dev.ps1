# dev.ps1 - open the viewer locally.
#
# GitHub Pages takes roughly 20 seconds per request from this network, which makes every
# change painful to check. Everything here is static files, so a local server serves the
# exact same page, just fast.
#
#   .\dev.ps1                start and open the browser
#   .\dev.ps1 -Port 8130     use another port
#   .\dev.ps1 -NoOpen        start only
#
# NOTE: keep this file pure ASCII. Windows PowerShell 5.1 reads .ps1 files using the
# system codepage, so non-ASCII characters here get mangled on a non-UTF8 console.
param(
  [int]$Port = 8123,
  [switch]$NoOpen
)

$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $MyInvocation.MyCommand.Path
$server = Join-Path $root 'tools/serve.mjs'

if (-not (Test-Path $server)) {
  Write-Error 'tools/serve.mjs not found. Run this from the project folder.'
  exit 1
}

$url = 'http://127.0.0.1:' + $Port + '/'

# Reuse a server that is already up instead of failing to bind the port.
$alive = $false
try {
  $probe = Invoke-WebRequest $url -UseBasicParsing -TimeoutSec 2
  if ($probe.StatusCode -eq 200) { $alive = $true }
} catch { $alive = $false }

if ($alive) {
  Write-Host ('Server already running at ' + $url) -ForegroundColor Yellow
} else {
  Write-Host ('Starting local server on port ' + $Port + '...') -ForegroundColor Cyan
  $errLog = Join-Path $env:TEMP 'relativity-serve.err.log'
  if (Test-Path $errLog) { Remove-Item $errLog -Force -ErrorAction SilentlyContinue }

  # Relative script path on purpose.
  # Start-Process joins -ArgumentList into one command line, and this project lives under
  # "F:\deepseek harness work\..." -- the space split the path into two arguments and node
  # tried to load "F:\deepseek". Running with -WorkingDirectory $root and a bare relative
  # path sidesteps quoting entirely.
  #
  # No -RedirectStandardOutput here: in Windows PowerShell 5.1, combining redirection with
  # -WindowStyle Hidden silently fails to launch the child. Only stderr is captured, which
  # is what we actually need if node refuses to start.
  $proc = Start-Process -FilePath 'node' -ArgumentList @('tools/serve.mjs', $Port) -WorkingDirectory $root -WindowStyle Hidden -PassThru -RedirectStandardError $errLog

  for ($i = 0; $i -lt 60; $i++) {
    Start-Sleep -Milliseconds 250
    if ($proc.HasExited) {
      Write-Host 'The server exited immediately. Log follows:' -ForegroundColor Red
      if (Test-Path $errLog) { Get-Content $errLog | Select-Object -First 20 }
      exit 1
    }
    try {
      $r = Invoke-WebRequest $url -UseBasicParsing -TimeoutSec 2
      if ($r.StatusCode -eq 200) { $alive = $true; break }
    } catch { }
  }

  if (-not $alive) {
    Write-Host 'Server did not answer within 15 seconds.' -ForegroundColor Red
    if (Test-Path $errLog) { Get-Content $errLog | Select-Object -First 20 }
    exit 1
  }
}

Write-Host ''
Write-Host '  Relativity Viewer is running at:' -ForegroundColor Green
Write-Host ('  ' + $url) -ForegroundColor White
Write-Host ''
Write-Host '  WASD walk, Shift sprint, drag or click to look around.' -ForegroundColor DarkGray
Write-Host '  For the relativistic effect: c = 300 m/s, speed preset = aeroplane, then hold W.' -ForegroundColor DarkGray
Write-Host ''
Write-Host '  Stop the server with: Get-Process node | Stop-Process' -ForegroundColor DarkGray
Write-Host ''

if (-not $NoOpen) { Start-Process $url }
