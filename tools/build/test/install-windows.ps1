# Copyright (c) 2026 Kisub Kim. All Rights Reserved.
# Install scenario for the Windows package (ROADMAP Phase 8): install -> --version ->
# doctor -> chat (mock) -> "bb" conflict -> uninstall, in a temporary folder and
# a temporary profile. The user PATH is not changed (-NoPath).
# Usage: powershell -File install-windows.ps1 <Blackbear-x.y.z-win-x64.zip>

param([Parameter(Mandatory = $true)][string]$Zip)
$ErrorActionPreference = 'Stop'
# Blackbear prints UTF-8; read it as such (Windows PowerShell 5.1 defaults to the ANSI code page).
[Console]::OutputEncoding = [Text.Encoding]::UTF8
function Fail($m) { Write-Host "FAIL: $m" -ForegroundColor Red; exit 1 }

$work = Join-Path ([IO.Path]::GetTempPath()) ("bb-install-" + [Guid]::NewGuid().ToString('N').Substring(0, 8))
New-Item -ItemType Directory $work | Out-Null
try {
  $env:USERPROFILE = Join-Path $work 'profile'
  $env:BLACKBEAR_HOME = Join-Path $env:USERPROFILE '.blackbear'
  New-Item -ItemType Directory $env:USERPROFILE | Out-Null
  $userPathBefore = [Environment]::GetEnvironmentVariable('Path', 'User')

  Expand-Archive -LiteralPath $Zip -DestinationPath $work
  $pkg = Get-ChildItem -Directory $work | Where-Object { $_.Name -like 'Blackbear-*' } | Select-Object -First 1
  $inst = Join-Path $work 'apps\Blackbear'
  $otherBb = @(Get-Command bb -All -ErrorAction SilentlyContinue)
  # The app list entry under a name of its own: a real Blackbear entry is never touched.
  $appKeyName = 'Blackbear-test-' + [Guid]::NewGuid().ToString('N').Substring(0, 8)
  $appKey = 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Uninstall\' + $appKeyName

  # 1. Install
  & powershell -NoProfile -ExecutionPolicy Bypass -File (Join-Path $pkg.FullName 'install.ps1') -Dir $inst -NoPath -AppKeyName $appKeyName | Out-Null
  if (-not (Test-Path (Join-Path $inst 'blackbear.mjs'))) { Fail 'program not installed' }
  if (Test-Path (Join-Path $env:USERPROFILE '.blackbear\config.json')) { Fail 'install created config.json' }
  if (-not (Test-Path (Join-Path $inst 'sbom.cdx.json'))) { Fail 'SBOM not installed' }
  if ($otherBb.Count -eq 0 -and -not (Test-Path (Join-Path $inst 'bb.cmd'))) { Fail 'bb not registered without a conflict' }
  $entry = Get-ItemProperty -Path $appKey -ErrorAction SilentlyContinue
  if (-not $entry -or $entry.DisplayName -ne 'Blackbear' -or $entry.InstallLocation -ne $inst) { Fail 'no app list entry' }
  if (-not "$($entry.UninstallString)".Contains('uninstall.cmd')) { Fail "app list uninstall: $($entry.UninstallString)" }
  Write-Host 'ok install'

  # 2. Run
  $version = & (Join-Path $inst 'blackbear.cmd') --version
  if ($version -notmatch '^\d+\.\d+\.\d+$') { Fail "version: $version" }
  Write-Host "ok version $version"
  $doctor = (& (Join-Path $inst 'blackbear.cmd') doctor 2>&1) -join "`n"
  if ($doctor -notmatch '관리자 정책') { Fail 'doctor output' }
  Write-Host 'ok doctor'
  # The session line goes to stderr; Windows PowerShell would turn it into an error.
  $ErrorActionPreference = 'Continue'
  $answer = (& (Join-Path $inst 'blackbear.cmd') ask --mock --ephemeral '설치 확인' 2>$null) -join ''
  $ErrorActionPreference = 'Stop'
  if ($answer -ne '(mock) 입력하신 내용: 설치 확인') { Fail "mock chat: $answer" }
  Write-Host 'ok chat'

  # 3. Another "bb" on PATH: reinstalling leaves bb unregistered.
  $other = Join-Path $work 'other'
  New-Item -ItemType Directory $other | Out-Null
  Set-Content -Encoding ascii (Join-Path $other 'bb.cmd') '@echo babashka'
  $env:Path = "$other;$env:Path"
  $log = (& powershell -NoProfile -ExecutionPolicy Bypass -File (Join-Path $pkg.FullName 'install.ps1') -Dir $inst -NoPath -AppKeyName $appKeyName) -join "`n"
  if (Test-Path (Join-Path $inst 'bb.cmd')) { Fail 'bb registered despite another bb' }
  if ($log -notmatch '이미 다른 bb 명령이 있어') { Fail 'no conflict notice' }
  Write-Host 'ok bb conflict'

  # 4. Uninstall (the folder itself goes a moment later), user data stays, user PATH unchanged.
  New-Item -ItemType Directory -Force (Join-Path $env:USERPROFILE '.blackbear') | Out-Null
  Set-Content -Encoding ascii (Join-Path $env:USERPROFILE '.blackbear\config.json') '{}'
  & powershell -NoProfile -ExecutionPolicy Bypass -File (Join-Path $inst 'uninstall.ps1') -Dir $inst | Out-Null
  Start-Sleep -Seconds 4
  if (Test-Path (Join-Path $inst 'blackbear.mjs')) { Fail 'program left' }
  if (-not (Test-Path (Join-Path $env:USERPROFILE '.blackbear\config.json'))) { Fail 'user data removed' }
  if ([Environment]::GetEnvironmentVariable('Path', 'User') -ne $userPathBefore) { Fail 'user PATH changed' }
  if (Test-Path -Path $appKey) { Fail 'app list entry left' }
  Write-Host 'ok uninstall'
  Write-Host 'PASS' -ForegroundColor Green
} finally {
  if ($appKey) { Remove-Item -Path $appKey -Recurse -Force -ErrorAction SilentlyContinue }
  Set-Location ([IO.Path]::GetTempPath())
  Remove-Item -Recurse -Force $work -ErrorAction SilentlyContinue
}
