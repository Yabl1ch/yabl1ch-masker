$ErrorActionPreference = 'Stop'

$Root = Split-Path -Parent $PSScriptRoot
$ManifestPath = Join-Path $Root 'manifest.json'
$Manifest = Get-Content -Raw -Encoding UTF8 $ManifestPath | ConvertFrom-Json
$Version = $Manifest.version

$DistDir = Join-Path $Root 'dist'
$ZipPath = Join-Path $DistDir "yabl1ch-masker-v$Version.zip"

New-Item -ItemType Directory -Force -Path $DistDir | Out-Null
if (Test-Path $ZipPath) {
  Remove-Item -Force $ZipPath
}

$FilesToPack = @(
  'manifest.json',
  'LICENSE',
  'icons/icon16.png',
  'icons/icon48.png',
  'icons/icon128.png',
  'src/background.js',
  'src/content.css',
  'src/content.js',
  'src/detectors.js',
  'src/popup.css',
  'src/popup.html',
  'src/popup.js'
)

Add-Type -AssemblyName System.IO.Compression
Add-Type -AssemblyName System.IO.Compression.FileSystem

$Archive = [System.IO.Compression.ZipFile]::Open($ZipPath, [System.IO.Compression.ZipArchiveMode]::Create)
try {
  foreach ($rel in $FilesToPack) {
    $srcPath = Join-Path $Root ($rel -replace '/', '\')
    if (-not (Test-Path $srcPath)) {
      throw "Required extension file missing: $rel"
    }
    [System.IO.Compression.ZipFileExtensions]::CreateEntryFromFile(
      $Archive,
      $srcPath,
      $rel,
      [System.IO.Compression.CompressionLevel]::Optimal
    ) | Out-Null
  }
} finally {
  $Archive.Dispose()
}

$SizeKb = [Math]::Round((Get-Item $ZipPath).Length / 1KB, 2)
Write-Host "Built clean cross-platform archive: $ZipPath ($SizeKb KB)"
