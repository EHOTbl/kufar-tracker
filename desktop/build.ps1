# Сборка десктопных приложений Kufar Дом Трекер и Kufar Участки Трекер (Windows)
# Использует встроенный в Windows компилятор C# (.NET Framework 4) — ничего скачивать не нужно.
# Результат: KufarTracker.exe и KufarUchastki.exe в корне проекта (+ runtime\node.exe для автономной работы).
#
# Запуск:  powershell -NoProfile -ExecutionPolicy Bypass -File desktop\build.ps1
#          (или npm run build:desktop)
# Только один профиль: -Profile house или -Profile land
param(
  [switch]$NoRuntime,
  [switch]$SkipIcon,
  [ValidateSet('all', 'house', 'land')]
  [string]$Profile = 'all'
)
$ErrorActionPreference = 'Stop'

$root = Split-Path -Parent $PSScriptRoot
$csc = $null
foreach ($candidate in @(
    (Join-Path $env:WINDIR 'Microsoft.NET\Framework64\v4.0.30319\csc.exe'),
    (Join-Path $env:WINDIR 'Microsoft.NET\Framework\v4.0.30319\csc.exe')
  )) {
  if (Test-Path $candidate) { $csc = $candidate; break }
}
if (-not $csc) { throw 'Не найден csc.exe (.NET Framework 4). Установите .NET Framework 4.x.' }

# 1. Иконки
$profilesToBuild = @()
if ($Profile -eq 'all' -or $Profile -eq 'house') { $profilesToBuild += 'house' }
if ($Profile -eq 'all' -or $Profile -eq 'land') { $profilesToBuild += 'land' }

foreach ($p in $profilesToBuild) {
  if ($p -eq 'land') {
    $ico = Join-Path $PSScriptRoot 'app-land.ico'
    if (-not $SkipIcon -or -not (Test-Path $ico)) {
      & powershell -NoProfile -ExecutionPolicy Bypass -File (Join-Path $PSScriptRoot 'make-icon.ps1') -Variant land
      if ($LASTEXITCODE -ne 0) { throw 'Не удалось собрать иконку участков' }
    }
  } else {
    $ico = Join-Path $PSScriptRoot 'app.ico'
    if (-not $SkipIcon -or -not (Test-Path $ico)) {
      & powershell -NoProfile -ExecutionPolicy Bypass -File (Join-Path $PSScriptRoot 'make-icon.ps1')
      if ($LASTEXITCODE -ne 0) { throw 'Не удалось собрать иконку домов' }
    }
  }
}

# 2. Встроенный Node.js (чтобы приложение работало даже без установленного Node)
if (-not $NoRuntime) {
  $runtimeDir = Join-Path $root 'runtime'
  $runtimeNode = Join-Path $runtimeDir 'node.exe'
  if (-not (Test-Path $runtimeNode)) {
    $sysNode = $null
    $cmd = Get-Command node -ErrorAction SilentlyContinue
    if ($cmd) { $sysNode = $cmd.Source }
    if ($sysNode) {
      New-Item -ItemType Directory -Force -Path $runtimeDir | Out-Null
      Copy-Item -LiteralPath $sysNode -Destination $runtimeNode -Force
      Write-Host ("Node.js скопирован в runtime\node.exe ({0:N1} МБ)" -f ((Get-Item $runtimeNode).Length / 1MB))
    } else {
      Write-Warning 'node.exe не найден — приложение будет использовать установленный в системе Node.js'
    }
  }
}

# 3. Компиляция лаунчеров
Push-Location $root
try {
  foreach ($p in $profilesToBuild) {
    if ($p -eq 'land') {
      $outName = 'KufarUchastki.exe'
      $ico = Join-Path $PSScriptRoot 'app-land.ico'
      $compilerArgs = @(
        '/nologo',
        '/target:winexe',
        '/platform:anycpu',
        '/optimize+',
        '/codepage:65001',
        '/define:LAND',
        ('/win32icon:' + $ico),
        ('/win32manifest:' + (Join-Path $PSScriptRoot 'app.manifest')),
        '/r:System.dll',
        '/r:System.Drawing.dll',
        '/r:System.Windows.Forms.dll',
        '/r:Microsoft.VisualBasic.dll',
        ('/out:' + $outName),
        'desktop\KufarTracker.cs'
      )
    } else {
      $outName = 'KufarTracker.exe'
      $ico = Join-Path $PSScriptRoot 'app.ico'
      $compilerArgs = @(
        '/nologo',
        '/target:winexe',
        '/platform:anycpu',
        '/optimize+',
        '/codepage:65001',
        ('/win32icon:' + $ico),
        ('/win32manifest:' + (Join-Path $PSScriptRoot 'app.manifest')),
        '/r:System.dll',
        '/r:System.Drawing.dll',
        '/r:System.Windows.Forms.dll',
        '/r:Microsoft.VisualBasic.dll',
        ('/out:' + $outName),
        'desktop\KufarTracker.cs'
      )
    }
    & $csc @compilerArgs
    if ($LASTEXITCODE -ne 0) { throw "Ошибка компиляции $outName (код $LASTEXITCODE)" }
    $out = Join-Path $root $outName
    Write-Host ("Готово: {0} ({1:N0} КБ)" -f $out, ((Get-Item $out).Length / 1KB))
  }
} finally {
  Pop-Location
}
