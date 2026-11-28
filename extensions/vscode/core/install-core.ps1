# Copyright (c) 2026 Kisub Kim. All Rights Reserved.
# Installs the Blackbear CLI shipped in the VS Code extension (ADR 0041): unpacks
# the release zip next to this script into a temporary folder and runs its own
# install.ps1 (per user, PATH, app list). ASCII only: Windows PowerShell 5 reads
# a script without a BOM in the ANSI code page.
#   exit 3  Blackbear is running from the install folder (nothing was changed)

param(
  [Parameter(Mandatory = $true)][string]$Archive,
  [Parameter(Mandatory = $true)][string]$Dir,
  [switch]$NoPath,
  [switch]$NoAppEntry
)

$ErrorActionPreference = 'Stop'
$busy = @(Get-Process node -ErrorAction SilentlyContinue | Where-Object {
  $_.Path -and $_.Path.StartsWith($Dir.TrimEnd('\') + '\', [StringComparison]::OrdinalIgnoreCase) })
if ($busy.Count -gt 0) { Write-Output "BUSY $($busy.Count)"; exit 3 }

$work = Join-Path ([IO.Path]::GetTempPath()) ('bb-core-' + [Guid]::NewGuid().ToString('N').Substring(0, 8))
$code = 1
try {
  Expand-Archive -LiteralPath $Archive -DestinationPath $work
  $pkg = Get-ChildItem -Directory $work | Select-Object -First 1
  $installArgs = @('-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', (Join-Path $pkg.FullName 'install.ps1'), '-Dir', $Dir)
  if ($NoPath) { $installArgs += '-NoPath' }
  if ($NoAppEntry) { $installArgs += '-NoAppEntry' }
  & powershell @installArgs
  $code = $LASTEXITCODE
} finally {
  Set-Location ([IO.Path]::GetTempPath())
  Remove-Item -Recurse -Force -LiteralPath $work -ErrorAction SilentlyContinue
}
exit $code
