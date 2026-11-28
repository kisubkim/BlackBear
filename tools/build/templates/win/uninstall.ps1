# Copyright (c) 2026 Kisub Kim. All Rights Reserved.
# Removes Blackbear installed by install.ps1. User data in %USERPROFILE%\.blackbear is kept.

param(
  [string]$Dir = $PSScriptRoot
)

$ErrorActionPreference = 'Stop'
if (-not (Test-Path (Join-Path $Dir 'blackbear.mjs'))) {
  Write-Host "오류: $Dir 는 Blackbear 설치 폴더가 아닙니다." -ForegroundColor Red
  exit 1
}

# Open Blackbear windows hold its files: say so instead of half removing it.
$running = @(Get-Process node -ErrorAction SilentlyContinue | Where-Object {
  $_.Path -and $_.Path.StartsWith($Dir.TrimEnd('\') + '\', [StringComparison]::OrdinalIgnoreCase) })
if ($running.Count -gt 0) {
  Write-Host "흑곰 창 $($running.Count)개가 열려 있습니다. 모두 닫고 다시 제거하세요." -ForegroundColor Red
  exit 1
}

# The Windows app list entry install.ps1 made (ADR 0040): the one for this folder.
Get-ChildItem 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Uninstall' -ErrorAction SilentlyContinue |
  Where-Object {
    $e = Get-ItemProperty -LiteralPath $_.PSPath -ErrorAction SilentlyContinue
    $e.DisplayName -eq 'Blackbear' -and
      "$($e.InstallLocation)".TrimEnd('\').Equals($Dir.TrimEnd('\'), [StringComparison]::OrdinalIgnoreCase)
  } |
  Remove-Item -Recurse -Force

$userPath = [Environment]::GetEnvironmentVariable('Path', 'User')
$parts = @(($userPath -split ';') | Where-Object { $_ -ne '' })
# Only rewritten when Blackbear is in it (installed without -NoPath).
if ($parts -contains $Dir) {
  [Environment]::SetEnvironmentVariable('Path', (($parts | Where-Object { $_ -ne $Dir }) -join ';'), 'User')
}

Set-Location $env:TEMP
# uninstall.cmd is still running from this folder: remove everything else now and
# the folder itself once the batch file has finished.
Get-ChildItem -Force $Dir | Where-Object { $_.Name -ne 'uninstall.cmd' } | Remove-Item -Recurse -Force
Start-Process -WindowStyle Hidden -FilePath 'cmd.exe' -ArgumentList @(
  '/c', "ping -n 3 127.0.0.1 >nul & rmdir /s /q `"$Dir`"")
Write-Host "Blackbear를 제거했습니다: $Dir"
Write-Host "설정·세션·로그($env:USERPROFILE\.blackbear)는 남겨 두었습니다. 필요 없으면 직접 지우세요."
