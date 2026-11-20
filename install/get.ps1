# Copyright (c) 2026 Kisub Kim. All Rights Reserved.
# One-line installer for Windows (per user, no administrator rights):
#   irm https://raw.githubusercontent.com/kisubkim/BlackBear/main/install/get.ps1 | iex
#   irm https://files.corp.local/blackbear/get.ps1 | iex   (company mirror, see "npm run mirror")
# Downloads the release zip, checks it against SHA256SUMS.txt, and runs its install.ps1.
# On a PC with the PC-wide (MSI) installation, which always runs before a per-user
# copy, it upgrades that installation with the MSI instead (administrator approval).
#
# Settings (environment variables, all optional):
#   BLACKBEAR_VERSION        e.g. 0.3.0 (default: newest release)
#   BLACKBEAR_DOWNLOAD_BASE  company mirror: a folder URL holding the release files,
#                            SHA256SUMS.txt and latest.txt (the newest version number).
#                            A copy made by "npm run mirror" already points at its mirror.
#   BLACKBEAR_INSTALL_DIR    install folder (default %LOCALAPPDATA%\Programs\Blackbear)
#   BLACKBEAR_NO_PATH=1      do not change the user PATH
#   BLACKBEAR_POLICY_BASE    policy server folder URL holding the signed policy.json and
#                            policy-signing.json. A copy made by the server kit's
#                            make-mirror already points at it. The policy applies to every
#                            user of the PC, so installing it asks for administrator approval.
#   BLACKBEAR_NO_POLICY=1    install the program only
#   BLACKBEAR_POLICY_ONLY=1  install the policy only (an administrator setting up a PC)

$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
[Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12

$repo = 'kisubkim/BlackBear'
$mirror = ''
$policyBase = ''

# Version of the Blackbear installed in $Dir, or '' when it cannot be read.
function Get-InstalledVersion([string]$Dir) {
  # Windows PowerShell turns a native command's stderr into errors; 'Stop' would throw.
  $ErrorActionPreference = 'Continue'
  try {
    $out = & (Join-Path $Dir 'node\node.exe') (Join-Path $Dir 'blackbear.mjs') --version 2>$null | Select-Object -First 1
    if ("$out".Trim() -match '^\d+\.\d+\.\d+$') { return "$out".Trim() }
  } catch {}
  return ''
}

# Upgrades the PC-wide (MSI) installation in $Dir to $version with the MSI from
# the same download folder, checked against SHA256SUMS.txt. Needs administrator
# approval. Returns $true when $Dir now runs $version (or a newer one).
function Update-MachineInstall([string]$Dir, [string]$Work, [string]$Sums) {
  $current = Get-InstalledVersion $Dir
  if ($current -and ([version]$current -ge [version]$version)) {
    Write-Host "이 PC에는 PC 전체 설치(MSI) Blackbear $current 이 있습니다($Dir). 새로 설치할 것이 없습니다."
    return $true
  }
  Write-Host "이 PC에는 PC 전체 설치(MSI) Blackbear $(if ($current) { $current } else { '(버전 모름)' }) 이 있습니다($Dir)."
  Write-Host "PC 전체 설치가 사용자 설치보다 먼저 실행되므로, MSI로 $version 을 설치합니다."
  $msiName = "Blackbear-$version-x64.msi"
  $msi = Join-Path $Work $msiName
  $line = Get-Content $Sums | Where-Object { $_ -match "  $([regex]::Escape($msiName))$" } | Select-Object -First 1
  if (-not $line) {
    Write-Host "내려받을 곳에 $msiName 이 없습니다(SHA256SUMS.txt)." -ForegroundColor Yellow
    return $false
  }
  try {
    Invoke-WebRequest "$base/$msiName" -OutFile $msi -UseBasicParsing
  } catch {
    Write-Host "$msiName 을 받지 못했습니다: $($_.Exception.Message)" -ForegroundColor Yellow
    return $false
  }
  if ($line.Split(' ')[0] -ne (Get-FileHash -Algorithm SHA256 $msi).Hash.ToLower()) {
    throw "체크섬이 맞지 않습니다($msiName). 내려받은 파일을 쓰지 않았습니다."
  }
  $msiArgs = "/i `"$msi`" /qb /norestart"
  $principal = New-Object Security.Principal.WindowsPrincipal([Security.Principal.WindowsIdentity]::GetCurrent())
  try {
    if ($principal.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)) {
      $p = Start-Process msiexec -ArgumentList $msiArgs -Wait -PassThru
    } else {
      Write-Host 'PC 전체 설치를 바꾸려면 관리자 승인이 필요합니다. Windows 승인 창에서 "예"를 누르세요.'
      $p = Start-Process msiexec -ArgumentList $msiArgs -Verb RunAs -Wait -PassThru
    }
  } catch {
    Write-Host '관리자 승인을 받지 못했습니다.' -ForegroundColor Yellow
    return $false
  }
  # 3010: installed, a restart is needed to finish.
  if ($p.ExitCode -ne 0 -and $p.ExitCode -ne 3010) {
    Write-Host "MSI 설치가 실패했습니다(msiexec exit $($p.ExitCode))." -ForegroundColor Yellow
    return $false
  }
  $now = Get-InstalledVersion $Dir
  if ($now -ne $version) {
    Write-Host "MSI 설치 뒤에도 버전이 $now 입니다." -ForegroundColor Yellow
    return $false
  }
  Write-Host "PC 전체 설치(MSI)를 Blackbear $version 으로 올렸습니다." -ForegroundColor Green
  return $true
}

# Downloads the company policy and installs it for all users with the package's
# install-policy.ps1 (C:\ProgramData\Blackbear, writable by administrators only).
# Blackbear checks the signature itself on every start; this only makes sure the
# files are a signed policy and its public keys. Returns $true when installed.
function Install-CompanyPolicy([string]$Pkg, [string]$Work) {
  $pbase = $env:BLACKBEAR_POLICY_BASE
  if (-not $pbase) { $pbase = $policyBase }
  if (-not $pbase -or $env:BLACKBEAR_NO_POLICY -eq '1') { return $false }
  $pbase = $pbase.TrimEnd('/')
  $installed = Join-Path $env:ProgramData 'Blackbear\policy.json'
  if ((Test-Path -LiteralPath $installed) -and $env:BLACKBEAR_POLICY_ONLY -ne '1') {
    Write-Host "회사 정책이 이미 있습니다($installed). 흑곰이 정책 서버에서 새 정책을 받아 쓰므로 그대로 둡니다."
    return $true
  }
  if ($pbase.StartsWith('http://')) { Write-Host '주의: 정책 서버가 http입니다. 사내 운영은 https를 쓰세요.' -ForegroundColor Yellow }
  $files = @{}
  foreach ($name in 'policy.json', 'policy-signing.json') {
    $file = Join-Path $Work $name
    try {
      # Like Blackbear itself: redirects are not followed.
      $r = Invoke-WebRequest "$pbase/$name" -OutFile $file -PassThru -UseBasicParsing -MaximumRedirection 0
      if ($r.StatusCode -ne 200) { throw "HTTP $($r.StatusCode)" }
    } catch {
      Write-Host "정책 서버에서 $name 을 받지 못했습니다($pbase/$name): $($_.Exception.Message)" -ForegroundColor Yellow
      return $false
    }
    $files[$name] = $file
  }
  try {
    $policy = Get-Content -Raw -Encoding UTF8 $files['policy.json'] | ConvertFrom-Json
    $signing = Get-Content -Raw -Encoding UTF8 $files['policy-signing.json'] | ConvertFrom-Json
  } catch {
    Write-Host '정책 서버의 파일이 JSON이 아닙니다.' -ForegroundColor Yellow
    return $false
  }
  if (-not ($policy.protected -is [string] -and $policy.payload -is [string] -and $policy.signature -is [string])) {
    Write-Host '정책 서버의 policy.json이 서명된 정책이 아닙니다. 설치하지 않았습니다.' -ForegroundColor Yellow
    return $false
  }
  if (@($signing.keys).Count -lt 1) {
    Write-Host '정책 서버의 policy-signing.json에 공개 키가 없습니다. 설치하지 않았습니다.' -ForegroundColor Yellow
    return $false
  }
  # Optional (ADR 0027): the users' starting config.json, plain. Next to policy.json,
  # install-policy.ps1 places it too.
  $config = Join-Path $Work 'config.json'
  try {
    $r = Invoke-WebRequest "$pbase/config.json" -OutFile $config -PassThru -UseBasicParsing -MaximumRedirection 0
    if ($r.StatusCode -ne 200) { throw "HTTP $($r.StatusCode)" }
    Get-Content -Raw -Encoding UTF8 $config | ConvertFrom-Json | Out-Null
    Write-Host '정책 서버의 사용자 기본 설정(config.json)도 함께 설치합니다.'
  } catch {
    Remove-Item -Force -ErrorAction SilentlyContinue $config
  }
  # Optional (ADR 0029): the company skills, one zip. Blackbear checks its contents itself.
  $skills = Join-Path $Work 'skills.zip'
  try {
    $r = Invoke-WebRequest "$pbase/skills.zip" -OutFile $skills -PassThru -UseBasicParsing -MaximumRedirection 0
    if ($r.StatusCode -ne 200) { throw "HTTP $($r.StatusCode)" }
    $head = [IO.File]::ReadAllBytes($skills)
    if ($head.Length -lt 4 -or $head[0] -ne 0x50 -or $head[1] -ne 0x4B) { throw 'zip 아님' }
    Write-Host '정책 서버의 회사 스킬(skills.zip)도 함께 설치합니다.'
  } catch {
    Remove-Item -Force -ErrorAction SilentlyContinue $skills
  }

  $script = Join-Path $Pkg 'install-policy.ps1'
  $principal = New-Object Security.Principal.WindowsPrincipal([Security.Principal.WindowsIdentity]::GetCurrent())
  if ($principal.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)) {
    & powershell -NoProfile -ExecutionPolicy Bypass -File $script $files['policy.json'] $files['policy-signing.json'] | Out-Host
    return ($LASTEXITCODE -eq 0)
  }
  Write-Host '회사 정책은 이 PC의 모든 사용자에게 적용되어 관리자 승인이 필요합니다. Windows 승인 창에서 "예"를 누르세요.'
  $quoted = @('-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', $script, $files['policy.json'], $files['policy-signing.json']) |
    ForEach-Object { '"' + $_ + '"' }
  try {
    $p = Start-Process powershell -Verb RunAs -Wait -PassThru -WindowStyle Hidden -ArgumentList ($quoted -join ' ')
    if ($p.ExitCode -eq 0) { Write-Host "회사 정책을 설치했습니다: $(Split-Path $installed)"; return $true }
    Write-Host "정책 설치가 실패했습니다(exit $($p.ExitCode))." -ForegroundColor Yellow
  } catch {
    Write-Host '관리자 승인을 받지 못했습니다.' -ForegroundColor Yellow
  }
  return $false
}
$base = $env:BLACKBEAR_DOWNLOAD_BASE
if (-not $base) { $base = $mirror }
$version = $env:BLACKBEAR_VERSION
if (-not $version) {
  if ($base) {
    $version = (Invoke-RestMethod "$($base.TrimEnd('/'))/latest.txt").Trim()
  } else {
    # Releases may be marked pre-release, which /releases/latest skips.
    $releases = Invoke-RestMethod "https://api.github.com/repos/$repo/releases?per_page=1" -Headers @{ 'User-Agent' = 'blackbear-installer' }
    $version = ($releases | Select-Object -First 1).tag_name.TrimStart('v')
  }
}
if ($version -notmatch '^\d+\.\d+\.\d+$') { throw "버전 형식이 올바르지 않습니다: $version" }
if (-not $base) { $base = "https://github.com/$repo/releases/download/v$version" }
$base = $base.TrimEnd('/')

$name = "Blackbear-$version-win-x64.zip"
$work = Join-Path ([IO.Path]::GetTempPath()) ('blackbear-get-' + [Guid]::NewGuid().ToString('N').Substring(0, 8))
New-Item -ItemType Directory $work | Out-Null
try {
  Write-Host "Blackbear $version 내려받는 중: $base/$name"
  Invoke-WebRequest "$base/$name" -OutFile (Join-Path $work $name) -UseBasicParsing
  Invoke-WebRequest "$base/SHA256SUMS.txt" -OutFile (Join-Path $work 'SHA256SUMS.txt') -UseBasicParsing

  $expected = (Get-Content (Join-Path $work 'SHA256SUMS.txt') | Where-Object { $_ -match "  $([regex]::Escape($name))$" } | Select-Object -First 1)
  if (-not $expected) { throw "SHA256SUMS.txt에 $name 이 없습니다" }
  $actual = (Get-FileHash -Algorithm SHA256 (Join-Path $work $name)).Hash.ToLower()
  if ($expected.Split(' ')[0] -ne $actual) { throw '체크섬이 맞지 않습니다. 내려받은 파일을 쓰지 않았습니다.' }
  Write-Host '체크섬 확인'

  Expand-Archive -LiteralPath (Join-Path $work $name) -DestinationPath $work
  $pkg = Join-Path $work "Blackbear-$version-win-x64"
  $policyOnly = $env:BLACKBEAR_POLICY_ONLY -eq '1'
  $hasPolicyServer = [bool]($env:BLACKBEAR_POLICY_BASE -or $policyBase) -and $env:BLACKBEAR_NO_POLICY -ne '1'
  if ($policyOnly -and -not $hasPolicyServer) { throw '정책 서버 주소가 없습니다(BLACKBEAR_POLICY_BASE).' }
  # The policy first, so the program's install message sees it.
  $policyOk = $true
  if ($hasPolicyServer) { $policyOk = Install-CompanyPolicy -Pkg $pkg -Work $work }
  if ($policyOnly) {
    if (-not $policyOk) { throw '정책을 설치하지 못했습니다.' }
    return
  }
  $retry = if ($mirror -or $env:BLACKBEAR_DOWNLOAD_BASE) { "$base/get.ps1" } else { "https://raw.githubusercontent.com/$repo/main/install/get.ps1" }
  # A PC-wide (MSI) installation sits in the system PATH, which Windows puts
  # before the user PATH: a per-user copy would never run. Upgrade it instead.
  $machineDir = Join-Path $env:ProgramFiles 'Blackbear'
  if (-not $env:BLACKBEAR_INSTALL_DIR -and (Test-Path -LiteralPath (Join-Path $machineDir 'blackbear.mjs'))) {
    if (-not (Update-MachineInstall -Dir $machineDir -Work $work -Sums (Join-Path $work 'SHA256SUMS.txt'))) {
      Write-Host ''
      Write-Host "PC 전체 설치(MSI)가 있는 PC는 사용자 설치를 해도 MSI 쪽이 먼저 실행되므로, 사용자 설치는 하지 않았습니다." -ForegroundColor Yellow
      Write-Host "관리자에게 요청하세요. 관리자 PowerShell에서: irm $retry | iex  (또는 새 MSI를 배포)" -ForegroundColor Yellow
      throw "PC 전체 설치(MSI)를 $version 으로 올리지 못했습니다."
    }
    # A per-user copy next to it never runs (system PATH first); remove it so
    # "which one am I running" has one answer. Its uninstaller keeps user data.
    $userCopy = Join-Path $env:LOCALAPPDATA 'Programs\Blackbear'
    if ((Test-Path -LiteralPath (Join-Path $userCopy 'blackbear.mjs')) -and (Test-Path -LiteralPath (Join-Path $userCopy 'uninstall.ps1'))) {
      Write-Host "쓰이지 않는 사용자 설치를 지웁니다: $userCopy (설정·세션·로그는 남김)"
      & powershell -NoProfile -ExecutionPolicy Bypass -File (Join-Path $userCopy 'uninstall.ps1') | Out-Host
      if ($LASTEXITCODE -ne 0) { Write-Host "사용자 설치를 지우지 못했습니다. 흑곰을 모두 닫고 $userCopy\uninstall.cmd 를 실행하세요." -ForegroundColor Yellow }
    }
  } else {
    $installArgs = @('-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', (Join-Path $pkg 'install.ps1'))
    if ($env:BLACKBEAR_INSTALL_DIR) { $installArgs += @('-Dir', $env:BLACKBEAR_INSTALL_DIR) }
    if ($env:BLACKBEAR_NO_PATH -eq '1') { $installArgs += '-NoPath' }
    & powershell @installArgs
    if ($LASTEXITCODE -ne 0) { throw "설치 실패 (exit $LASTEXITCODE)" }
  }
  if (-not $policyOk) {
    Write-Host ''
    Write-Host '프로그램은 설치했지만 회사 정책은 아직 없습니다. 정책이 없으면 흑곰은 모든 기능을 막는 기본 거부로 동작합니다.' -ForegroundColor Yellow
    Write-Host "관리자에게 요청하세요. 관리자 PowerShell에서: `$env:BLACKBEAR_POLICY_ONLY='1'; irm $retry | iex" -ForegroundColor Yellow
  }
} finally {
  Set-Location ([IO.Path]::GetTempPath())
  Remove-Item -Recurse -Force $work -ErrorAction SilentlyContinue
}
