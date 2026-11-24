# Copyright (c) 2026 Kisub Kim. All Rights Reserved.
# Blackbear installer for Windows (per user, no administrator rights).
#   - Copies the program to %LOCALAPPDATA%\Programs\Blackbear (or -Dir).
#   - Adds that folder to the user PATH.
#   - Registers the short command "bb" only when no other "bb" exists.
#   - Leaves the user config alone: the first run starts from the admin's config.json
#     next to the policy, or with the "/server add" guide (ADR 0027, 0031).
# User data in %USERPROFILE%\.blackbear (settings, sessions, logs) is never removed.

param(
  [string]$Dir = (Join-Path $env:LOCALAPPDATA 'Programs\Blackbear'),
  # Leave the user PATH alone (managed deployments, install tests).
  [switch]$NoPath
)

$ErrorActionPreference = 'Stop'
$src = $PSScriptRoot
$marker = 'blackbear.mjs'

Write-Host "Blackbear 설치 위치: $Dir"

# Only a previous Blackbear installation (or an empty folder) is replaced.
# A folder the MSI installed stays the MSI's (ADR 0032): it updates with the next MSI.
if (Test-Path (Join-Path $Dir 'installed-by-msi.txt')) {
  Write-Host "오류: $Dir 는 MSI로 설치된 흑곰입니다. 새 MSI로 업데이트하거나, 제거한 뒤 이 설치를 실행하세요." -ForegroundColor Red
  exit 1
}
if (Test-Path $Dir) {
  $hasMarker = Test-Path (Join-Path $Dir $marker)
  $isEmpty = -not (Get-ChildItem -Force $Dir | Select-Object -First 1)
  if (-not $hasMarker -and -not $isEmpty) {
    Write-Host "오류: $Dir 에 Blackbear가 아닌 파일이 있어 설치하지 않았습니다. -Dir 로 다른 폴더를 지정하세요." -ForegroundColor Red
    exit 1
  }
  Get-ChildItem -Force $Dir | Remove-Item -Recurse -Force
} else {
  New-Item -ItemType Directory -Force $Dir | Out-Null
}

$items = @('blackbear.mjs', 'blackbear.cmd', 'bb.cmd', 'node', 'examples', 'docs', 'assets', 'COPYRIGHT',
  'THIRD_PARTY_NOTICES.txt', 'sbom.cdx.json', 'uninstall.ps1', 'uninstall.cmd', 'README-설치.txt')
foreach ($item in $items) {
  Copy-Item -Recurse -Force (Join-Path $src $item) $Dir
}
# Files from a downloaded zip carry the "from the internet" mark; scripts would then be blocked.
Get-ChildItem -Recurse -File $Dir | Unblock-File

# User PATH
$userPath = [Environment]::GetEnvironmentVariable('Path', 'User')
$parts = @(($userPath -split ';') | Where-Object { $_ -ne '' })
if (-not $NoPath -and $parts -notcontains $Dir) {
  [Environment]::SetEnvironmentVariable('Path', (($parts + $Dir) -join ';'), 'User')
  Write-Host "사용자 PATH에 추가했습니다: $Dir"
}

# "bb" only when it does not shadow or get shadowed by another command (e.g. babashka).
$others = @(Get-Command bb -All -ErrorAction SilentlyContinue |
  Where-Object { $_.Source -and -not $_.Source.StartsWith($Dir, [StringComparison]::OrdinalIgnoreCase) })
if ($others.Count -gt 0) {
  Remove-Item -Force (Join-Path $Dir 'bb.cmd')
  Write-Host "이미 다른 bb 명령이 있어($($others[0].Source)) bb는 등록하지 않았습니다. blackbear 로 실행하세요." -ForegroundColor Yellow
}

# Settings: not created here. The first run copies the company config.json
# next to the policy, or starts with the "/server add" guide (ADR 0031).
$config = Join-Path $env:USERPROFILE '.blackbear\config.json'
if (Test-Path $config) {
  Write-Host "기존 설정 파일을 그대로 둡니다: $config"
} else {
  Write-Host '설정 파일은 처음 실행할 때 만들어집니다(회사 기본 설정이 있으면 그것으로, 없으면 /server add 안내).'
}

# A PC-wide (MSI) installation is in the system PATH, which comes before the user PATH.
$machineDir = Join-Path $env:ProgramFiles 'Blackbear'
if ((Test-Path -LiteralPath (Join-Path $machineDir $marker)) -and
  -not $machineDir.TrimEnd('\').Equals($Dir.TrimEnd('\'), [StringComparison]::OrdinalIgnoreCase)) {
  Write-Host ''
  Write-Host "주의: 이 PC에는 PC 전체 설치(MSI)가 있습니다($machineDir)." -ForegroundColor Yellow
  Write-Host '  blackbear 명령은 그쪽이 먼저 실행되어 이 사용자 설치는 쓰이지 않습니다.' -ForegroundColor Yellow
  Write-Host '  새 버전은 MSI로 설치하거나(관리자), MSI를 제거한 뒤 이 설치를 쓰세요.' -ForegroundColor Yellow
}

Write-Host ''
Write-Host '설치 완료. 새 터미널을 열고 다음을 실행하세요:' -ForegroundColor Green
Write-Host '  blackbear doctor     점검(정책, 설정, 서버 연결)'
Write-Host '  blackbear            대화 시작'
if (-not (Test-Path -LiteralPath (Join-Path $env:ProgramData 'Blackbear\policy.json'))) {
  Write-Host ''
  Write-Host '관리자 정책이 없으면 모든 서버가 거부됩니다(기본 거부). 받은 정책 파일을 다음 중 하나로 적용하세요:'
  Write-Host '  - 관리자 권한으로 install-policy.cmd <policy.json> [policy-signing.json] (정식, 폴더 권한까지 설정)'
  Write-Host '  - setx BLACKBEAR_ADMIN_POLICY "<정책 파일 경로>" (시스템 정책이 없을 때만, 시험용)'
}
