# Copy the parts of the data pack the app needs from the network share into .\data
# (Docker Desktop cannot see mapped network drives such as Z:).
# Copies: 11_synthetic_records, 14_app_data, and PNG images only (no GeoTIFFs).
# Usage:  powershell -ExecutionPolicy Bypass -File scripts\sync_data.ps1 [-Source "Z:\Data for hackathon"]
param([string]$Source = "Z:\Data for hackathon")

$Dest = Join-Path $PSScriptRoot "..\data"
New-Item -ItemType Directory -Force -Path $Dest | Out-Null
if (-not (Test-Path $Source)) { Write-Error "Source not found: $Source. Map \\172.25.10.198\meg-nxt\Raj as Z: first."; exit 1 }

function Sync($sub, $filter) {
  $src = Join-Path $Source $sub
  if (-not (Test-Path $src)) { Write-Host "  (skip ${sub}: not on the share yet)"; return }
  robocopy $src (Join-Path $Dest $sub) $filter /S /XO /NFL /NDL /NJH /NP /R:1 /W:1 | Out-Null
  if ($LASTEXITCODE -ge 8) { Write-Error "robocopy failed for ${sub} ($LASTEXITCODE)"; exit 1 }
  Write-Host "  synced $sub"
}

Write-Host "Syncing from $Source"
Sync "11_synthetic_records" "*.*"
Sync "14_app_data"          "*.*"
Sync "05_sentinel2"         "*.png"
Sync "06_sentinel1_sar"     "*.png"
Sync "09_derived_products"  "*.png"
# Scene names (with cloud cover, e.g. S2_2024-07-16_cc83.tif) so the app can show cloud % without the tifs.
Get-ChildItem (Join-Path $Source "05_sentinel2") -Directory | ForEach-Object {
  $out = Join-Path $Dest ("05_sentinel2\" + $_.Name)
  New-Item -ItemType Directory -Force -Path $out | Out-Null
  (Get-ChildItem $_.FullName -Filter *.tif).Name | Set-Content -Encoding UTF8 (Join-Path $out "scenes.txt")
}
Write-Host "  wrote scene lists"
Write-Host "Done. Then run scripts\reset_demo.ps1 (or 'docker compose up' on first start)."
exit 0
