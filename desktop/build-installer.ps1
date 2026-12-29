# Builds the single-file installer KufarTrackerSetup.exe (Windows, .NET Framework 4 csc.exe).
# Payload: KufarTracker.exe, KufarUchastki.exe, runtime\node.exe, src, public, package.json, README.md
# (no data/ or data-land/ databases are included; the installer is built with desktop\Setup.cs).
#
# Usage: powershell -NoProfile -ExecutionPolicy Bypass -File desktop\build-installer.ps1
#        (or npm run build:installer)
# Options:
#   -SkipBuild     reuse existing KufarTracker.exe / KufarUchastki.exe / runtime\node.exe
#   -SkipRuntime   do not copy runtime\node.exe when rebuilding launchers (it must already exist)
#   -Output <path> output exe path (default: <root>\KufarTrackerSetup.exe)
param(
  [switch]$SkipBuild,
  [switch]$SkipRuntime,
  [string]$Output = ''
)
$ErrorActionPreference = 'Stop'

$root = Split-Path -Parent $PSScriptRoot
Push-Location $root
$stage = $null
try {
  if (-not $SkipBuild) {
    $buildArgs = @('-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', (Join-Path $PSScriptRoot 'build.ps1'), '-Profile', 'all')
    if ($SkipRuntime) { $buildArgs += '-NoRuntime' }
    & powershell @buildArgs
    if ($LASTEXITCODE -ne 0) { throw "Launcher build failed (exit code $LASTEXITCODE)" }
  }

  $required = @(
    'KufarTracker.exe', 'KufarUchastki.exe', 'runtime\node.exe',
    'src\cli.js', 'src\server.js', 'public\index.html', 'public\app.js',
    'package.json', 'README.md', 'desktop\Setup.cs', 'desktop\app.ico', 'desktop\app.manifest'
  )
  foreach ($rel in $required) {
    $full = Join-Path $root $rel
    if (-not (Test-Path -LiteralPath $full)) { throw "Missing required file: $rel" }
  }

  $csc = $null
  foreach ($candidate in @(
      (Join-Path $env:WINDIR 'Microsoft.NET\Framework64\v4.0.30319\csc.exe'),
      (Join-Path $env:WINDIR 'Microsoft.NET\Framework\v4.0.30319\csc.exe')
    )) {
    if (Test-Path $candidate) { $csc = $candidate; break }
  }
  if (-not $csc) { throw 'csc.exe (.NET Framework 4) not found.' }

  # Stage the payload (only runtime files; never personal databases/logs)
  $stage = Join-Path $env:TEMP ('kufar-setup-stage-' + [guid]::NewGuid().ToString('N'))
  $runtimeStage = Join-Path $stage 'runtime'
  New-Item -ItemType Directory -Force -Path $runtimeStage | Out-Null
  Copy-Item -LiteralPath (Join-Path $root 'KufarTracker.exe') -Destination $stage -Force
  Copy-Item -LiteralPath (Join-Path $root 'KufarUchastki.exe') -Destination $stage -Force
  Copy-Item -LiteralPath (Join-Path $root 'package.json') -Destination $stage -Force
  Copy-Item -LiteralPath (Join-Path $root 'README.md') -Destination $stage -Force
  Copy-Item -LiteralPath (Join-Path $root 'runtime\node.exe') -Destination $runtimeStage -Force
  Copy-Item -LiteralPath (Join-Path $root 'src') -Destination $stage -Recurse -Force
  Copy-Item -LiteralPath (Join-Path $root 'public') -Destination $stage -Recurse -Force

  $zip = Join-Path $env:TEMP ('kufar-payload-' + [guid]::NewGuid().ToString('N') + '.zip')
  Add-Type -AssemblyName System.IO.Compression.FileSystem
  [System.IO.Compression.ZipFile]::CreateFromDirectory(
    $stage, $zip, [System.IO.Compression.CompressionLevel]::Optimal, $false)

  if (-not $Output) { $Output = Join-Path $root 'KufarTrackerSetup.exe' }
  elseif (-not [System.IO.Path]::IsPathRooted($Output)) { $Output = Join-Path $root $Output }
  $outDir = Split-Path -Parent $Output
  if ($outDir -and -not (Test-Path -LiteralPath $outDir)) { New-Item -ItemType Directory -Force -Path $outDir | Out-Null }

  $compilerArgs = @(
    '/nologo',
    '/target:winexe',
    '/platform:anycpu',
    '/optimize+',
    '/codepage:65001',
    ('/win32icon:' + (Join-Path $PSScriptRoot 'app.ico')),
    ('/win32manifest:' + (Join-Path $PSScriptRoot 'app.manifest')),
    '/r:System.dll',
    '/r:System.Drawing.dll',
    '/r:System.Windows.Forms.dll',
    '/r:System.IO.Compression.dll',
    '/r:System.IO.Compression.FileSystem.dll',
    ('/resource:' + $zip + ',payload.zip'),
    ('/out:' + $Output),
    'desktop\Setup.cs'
  )
  & $csc @compilerArgs
  if ($LASTEXITCODE -ne 0) { throw "Installer compilation failed (exit code $LASTEXITCODE)" }

  $info = Get-Item -LiteralPath $Output
  Write-Host ("Built installer: {0} ({1:N1} MB)" -f $info.FullName, ($info.Length / 1MB))
} finally {
  if ($stage -and (Test-Path -LiteralPath $stage)) { Remove-Item -LiteralPath $stage -Recurse -Force -ErrorAction SilentlyContinue }
  if ($zip -and (Test-Path -LiteralPath $zip)) { Remove-Item -LiteralPath $zip -Force -ErrorAction SilentlyContinue }
  Pop-Location
}
