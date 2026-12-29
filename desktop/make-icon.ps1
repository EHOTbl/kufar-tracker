# Генерация иконки приложения
#   house — домик на синем градиенте: desktop\app.ico + public\app.ico
#   land  — дерево на зелёном градиенте: desktop\app-land.ico (для KufarUchastki.exe)
param(
  [ValidateSet('house', 'land')]
  [string]$Variant = 'house'
)
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Drawing

$root = Split-Path -Parent $PSScriptRoot
$outIco = Join-Path $PSScriptRoot ($(if ($Variant -eq 'land') { 'app-land.ico' } else { 'app.ico' }))
$outPublic = Join-Path $root 'public\app.ico'

function New-RoundedRectPath([single]$x, [single]$y, [single]$w, [single]$h, [single]$r) {
  $path = [System.Drawing.Drawing2D.GraphicsPath]::new()
  $d = $r * 2
  $path.AddArc($x, $y, $d, $d, 180, 90)
  $path.AddArc($x + $w - $d, $y, $d, $d, 270, 90)
  $path.AddArc($x + $w - $d, $y + $h - $d, $d, $d, 0, 90)
  $path.AddArc($x, $y + $h - $d, $d, $d, 90, 90)
  $path.CloseFigure()
  return $path
}

function New-IconPng([int]$size) {
  $bmp = [System.Drawing.Bitmap]::new($size, $size, [System.Drawing.Imaging.PixelFormat]::Format32bppArgb)
  $g = [System.Drawing.Graphics]::FromImage($bmp)
  $g.SmoothingMode = [System.Drawing.Drawing2D.SmoothingMode]::AntiAlias
  $g.PixelOffsetMode = [System.Drawing.Drawing2D.PixelOffsetMode]::HighQuality
  $g.InterpolationMode = [System.Drawing.Drawing2D.InterpolationMode]::HighQualityBicubic
  $g.Clear([System.Drawing.Color]::Transparent)

  $s = [single]$size
  $f = [System.Drawing.Color]::FromArgb

  # Фон: скруглённый квадрат с синим (дома) или зелёным (участки) градиентом
  $bgRect = [System.Drawing.RectangleF]::new(0, 0, $s, $s)
  $bgPath = New-RoundedRectPath 0 0 $s $s ($s * 0.22)
  if ($Variant -eq 'land') {
    $grad = [System.Drawing.Drawing2D.LinearGradientBrush]::new(
      $bgRect,
      $f.Invoke(255, 52, 211, 153),
      $f.Invoke(255, 4, 120, 87),
      [single]45
    )
  } else {
    $grad = [System.Drawing.Drawing2D.LinearGradientBrush]::new(
      $bgRect,
      $f.Invoke(255, 79, 142, 247),
      $f.Invoke(255, 29, 78, 216),
      [single]45
    )
  }
  $g.FillPath($grad, $bgPath)
  $grad.Dispose()

  # Мягкий блик сверху
  $hlRect = [System.Drawing.RectangleF]::new($s * -0.25, $s * -0.55, $s * 1.5, $s * 1.1)
  $hlBrush = [System.Drawing.Drawing2D.LinearGradientBrush]::new(
    $hlRect,
    $f.Invoke(55, 255, 255, 255),
    $f.Invoke(0, 255, 255, 255),
    [single]90
  )
  $g.FillEllipse($hlBrush, $hlRect)
  $hlBrush.Dispose()

  # Тень (только на крупных размерах)
  if ($size -ge 48) {
    $shadowBrush = [System.Drawing.SolidBrush]::new($f.Invoke(55, 10, 30, 100))
    $g.FillEllipse($shadowBrush, $s * 0.20, $s * 0.795, $s * 0.60, $s * 0.075)
    $shadowBrush.Dispose()
  }

  $white = [System.Drawing.SolidBrush]::new([System.Drawing.Color]::White)
  $blue = [System.Drawing.SolidBrush]::new($f.Invoke(255, 29, 78, 216))
  $amber = [System.Drawing.SolidBrush]::new($f.Invoke(255, 251, 191, 36))
  $deepGreen = [System.Drawing.SolidBrush]::new($f.Invoke(255, 4, 120, 87))

  if ($Variant -eq 'land') {
    # Земляной участок: холм и дерево с кроной
    $g.FillEllipse($white, $s * 0.17, $s * 0.705, $s * 0.66, $s * 0.17)
    $g.FillRectangle($deepGreen, $s * 0.455, $s * 0.50, $s * 0.09, $s * 0.27)
    $g.FillEllipse($white, $s * 0.29, $s * 0.30, $s * 0.42, $s * 0.36)
    $g.FillEllipse($white, $s * 0.17, $s * 0.43, $s * 0.30, $s * 0.26)
    $g.FillEllipse($white, $s * 0.53, $s * 0.43, $s * 0.30, $s * 0.26)
    # Солнце в правом верхнем углу
    $g.FillEllipse($amber, $s * 0.69, $s * 0.14, $s * 0.16, $s * 0.16)
  } else {
    # Труба (позади крыши)
    $g.FillRectangle($white, $s * 0.64, $s * 0.25, $s * 0.085, $s * 0.16)

    # Крыша
    $roofPts = [System.Drawing.PointF[]]@(
      [System.Drawing.PointF]::new($s * 0.10, $s * 0.525),
      [System.Drawing.PointF]::new($s * 0.50, $s * 0.145),
      [System.Drawing.PointF]::new($s * 0.90, $s * 0.525)
    )
    $roof = [System.Drawing.Drawing2D.GraphicsPath]::new()
    $roof.AddPolygon($roofPts)
    $g.FillPath($white, $roof)
    $roofPen = [System.Drawing.Pen]::new([System.Drawing.Color]::White, [single]($s * 0.055))
    $roofPen.LineJoin = [System.Drawing.Drawing2D.LineJoin]::Round
    $g.DrawPolygon($roofPen, $roofPts)
    $roofPen.Dispose()
    $roof.Dispose()

    # Корпус дома
    $bodyPath = New-RoundedRectPath ($s * 0.245) ($s * 0.50) ($s * 0.51) ($s * 0.325) ($s * 0.035)
    $g.FillPath($white, $bodyPath)
    $bodyPath.Dispose()

    # Окна (янтарные)
    $win = $s * 0.085
    $g.FillRectangle($amber, $s * 0.315, $s * 0.575, $win, $win)
    $g.FillRectangle($amber, $s * 0.600, $s * 0.575, $win, $win)

    # Дверь
    $doorPath = [System.Drawing.Drawing2D.GraphicsPath]::new()
    $dx = $s * 0.435
    $dw = $s * 0.13
    $dTop = $s * 0.635
    $dBottom = $s * 0.825
    $doorPath.AddArc($dx, $dTop, $dw, $dw, 180, 180)
    $doorPath.AddLine($dx + $dw, $dTop + $dw / 2, $dx + $dw, $dBottom)
    $doorPath.AddLine($dx + $dw, $dBottom, $dx, $dBottom)
    $doorPath.CloseFigure()
    $g.FillPath($blue, $doorPath)
    $doorPath.Dispose()
  }

  $white.Dispose(); $blue.Dispose(); $amber.Dispose(); $deepGreen.Dispose()
  $bgPath.Dispose(); $g.Dispose()

  $ms = [System.IO.MemoryStream]::new()
  $bmp.Save($ms, [System.Drawing.Imaging.ImageFormat]::Png)
  $bmp.Dispose()
  # унарная запятая не даёт PowerShell «развернуть» массив байт в список объектов
  return ,$ms.ToArray()
}

$sizes = @(16, 20, 24, 32, 40, 48, 64, 128, 256)
$frames = @()
foreach ($sz in $sizes) {
  $frames += [pscustomobject]@{ Size = $sz; Data = (New-IconPng $sz) }
}

$fs = [System.IO.MemoryStream]::new()
$bw = [System.IO.BinaryWriter]::new($fs)
$bw.Write([UInt16]0)                 # reserved
$bw.Write([UInt16]1)                 # type: icon
$bw.Write([UInt16]$frames.Count)     # count

$offset = 6 + 16 * $frames.Count
foreach ($fr in $frames) {
  $dim = 0
  if ($fr.Size -lt 256) { $dim = $fr.Size }
  $bw.Write([byte]$dim)              # width
  $bw.Write([byte]$dim)              # height
  $bw.Write([byte]0)                 # palette
  $bw.Write([byte]0)                 # reserved
  $bw.Write([UInt16]1)               # planes
  $bw.Write([UInt16]32)              # bpp
  $bw.Write([UInt32]$fr.Data.Length) # size
  $bw.Write([UInt32]$offset)         # offset
  $offset += $fr.Data.Length
}
foreach ($fr in $frames) {
  $bytes = [byte[]]$fr.Data
  $bw.Write($bytes, 0, $bytes.Length)
}
$bw.Flush()

[System.IO.File]::WriteAllBytes($outIco, $fs.ToArray())
if ($Variant -ne 'land') {
  [System.IO.File]::WriteAllBytes($outPublic, $fs.ToArray())
}
$bw.Dispose(); $fs.Dispose()

Write-Host ("Иконка собрана: {0} ({1:N1} КБ, размеры: {2})" -f $outIco, ((Get-Item $outIco).Length / 1KB), ($sizes -join ', '))
