# Copyright (c) 2026 Kisub Kim. All Rights Reserved.
# Deploys the admin policy for all users of this PC (ADR 0012). Run as administrator.
#   install-policy.ps1 <policy.json> [policy-signing.json]
#   - Creates C:\ProgramData\Blackbear (or -Dir) owned by Administrators.
#   - Removes inherited rules: Administrators and SYSTEM full control, Users read only.
#     (The default %ProgramData% rules would let any user create or change files.)
#   - Copies the policy (and the public key file for signed policies).
#   - Copies config.json next to <policy.json> (or -Config), if any: the users' starting
#     config, copied to a user's own config on first run (ADR 0027). Plain, unsigned.
# Blackbear then reports the policy as "managed" (blackbear doctor).

param(
  [Parameter(Mandatory = $true, Position = 0)][string]$Policy,
  [Parameter(Position = 1)][string]$Signing,
  [string]$Config,
  [string]$Dir = (Join-Path $env:ProgramData 'Blackbear')
)

$ErrorActionPreference = 'Stop'
$principal = New-Object Security.Principal.WindowsPrincipal([Security.Principal.WindowsIdentity]::GetCurrent())
if (-not $principal.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)) {
  Write-Host '오류: 관리자 권한으로 실행하세요(관리자 PowerShell 또는 install-policy.cmd를 관리자 권한으로).' -ForegroundColor Red
  exit 1
}
if (-not (Test-Path -LiteralPath $Policy -PathType Leaf)) {
  Write-Host "오류: 정책 파일이 없습니다: $Policy" -ForegroundColor Red
  exit 1
}
if ($Signing -and -not (Test-Path -LiteralPath $Signing -PathType Leaf)) {
  Write-Host "오류: 공개 키 파일이 없습니다: $Signing" -ForegroundColor Red
  exit 1
}
if ($Config) {
  if (-not (Test-Path -LiteralPath $Config -PathType Leaf)) {
    Write-Host "오류: 기본 설정 파일이 없습니다: $Config" -ForegroundColor Red
    exit 1
  }
} else {
  $nextTo = Join-Path (Split-Path -Parent (Resolve-Path -LiteralPath $Policy)) 'config.json'
  if (Test-Path -LiteralPath $nextTo -PathType Leaf) { $Config = $nextTo }
}

New-Item -ItemType Directory -Force $Dir | Out-Null
# SIDs, not names: names differ by Windows language.
$admins = '*S-1-5-32-544'
$system = '*S-1-5-18'
$users = '*S-1-5-32-545'
& icacls $Dir /setowner $admins /T /C | Out-Null
& icacls $Dir /inheritance:r /grant:r "${admins}:(OI)(CI)F" "${system}:(OI)(CI)F" "${users}:(OI)(CI)RX" | Out-Null
if ($LASTEXITCODE -ne 0) { Write-Host '오류: 폴더 권한을 설정하지 못했습니다.' -ForegroundColor Red; exit 1 }

Copy-Item -Force -LiteralPath $Policy (Join-Path $Dir 'policy.json')
if ($Signing) { Copy-Item -Force -LiteralPath $Signing (Join-Path $Dir 'policy-signing.json') }
$skillsZip = Join-Path (Split-Path -Parent (Resolve-Path -LiteralPath $Policy)) 'skills.zip'
if (Test-Path -LiteralPath $skillsZip -PathType Leaf) {
  Copy-Item -Force -LiteralPath $skillsZip (Join-Path $Dir 'skills.zip')
  Write-Host '회사 스킬(skills.zip)도 두었습니다.'
}
if ($Config) {
  Copy-Item -Force -LiteralPath $Config (Join-Path $Dir 'config.json')
  Write-Host '사용자 기본 설정(config.json)도 두었습니다. 처음 실행하는 사용자의 설정으로 복사됩니다.'
}
# Files copied in get the folder's rules; make sure nothing else is left on them.
Get-ChildItem -LiteralPath $Dir -File | ForEach-Object {
  & icacls $_.FullName /setowner $admins /C | Out-Null
  & icacls $_.FullName /reset /C | Out-Null
}

Write-Host "정책을 배포했습니다: $Dir" -ForegroundColor Green
Write-Host '  권한: Administrators·SYSTEM 모든 권한, Users 읽기만'
Write-Host '  확인: 일반 사용자 터미널에서 blackbear doctor -> "정책 위치 권한 [OK] 관리형"'
