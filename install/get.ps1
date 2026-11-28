# Copyright (c) 2026 Kisub Kim. All Rights Reserved.
# One-line installer for Windows (per user, no administrator rights):
#   irm https://raw.githubusercontent.com/kisubkim/BlackBear/main/install/get.ps1 | iex
#   irm https://files.corp.local/blackbear/get.ps1 | iex   (company mirror, see "npm run mirror")
# Downloads the release MSI, checks it against SHA256SUMS.txt, and installs it per user
# into %LOCALAPPDATA%\Programs\Blackbear: the same place as a double-clicked MSI (ADR 0032).
# A download folder without the MSI (older mirrors) gets the zip and its install.ps1.
# An older install elsewhere is moved over: a PC-wide (Program Files) one is removed
# first (administrator approval), a per-user zip install is replaced. Settings stay.
#
# Settings (environment variables, all optional):
#   BLACKBEAR_VERSION        e.g. 0.3.0 (default: newest release)
#   BLACKBEAR_DOWNLOAD_BASE  company mirror: a folder URL holding the release files,
#                            SHA256SUMS.txt and latest.txt (the newest version number).
#                            A copy made by "npm run mirror" already points at its mirror.
#   BLACKBEAR_INSTALL_DIR    install folder (default %LOCALAPPDATA%\Programs\Blackbear)
#   BLACKBEAR_NO_PATH=1      do not change the user PATH
#   BLACKBEAR_PACKAGE=zip    install with the zip's install.ps1 instead of the MSI
#   BLACKBEAR_NO_APP_ENTRY=1 zip install: leave the Windows app list alone (tests)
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

# SHA-256 of a file, lower-case hex. Not Get-FileHash: Windows PowerShell started
# from PowerShell 7 inherits its module path and then cannot load that cmdlet.
function Get-Sha256([string]$Path) {
  $sha = [Security.Cryptography.SHA256]::Create()
  $stream = [IO.File]::OpenRead($Path)
  try {
    return ([BitConverter]::ToString($sha.ComputeHash($stream)) -replace '-', '').ToLower()
  } finally {
    $stream.Dispose()
    $sha.Dispose()
  }
}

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

# Downloads $Name from the download folder into $Work and checks it against
# SHA256SUMS.txt. Returns its path, or '' when the folder does not list it.
function Get-CheckedFile([string]$Name, [string]$Work, [string]$Sums) {
  $line = Get-Content $Sums | Where-Object { $_ -match "  $([regex]::Escape($Name))$" } | Select-Object -First 1
  if (-not $line) { return '' }
  $file = Join-Path $Work $Name
  Invoke-WebRequest "$base/$Name" -OutFile $file -UseBasicParsing
  if ($line.Split(' ')[0] -ne (Get-Sha256 $file)) {
    throw "체크섬이 맞지 않습니다($Name). 내려받은 파일을 쓰지 않았습니다."
  }
  return $file
}

# Blackbear windows still running from $Dir (their files cannot be replaced).
function Get-RunningFrom([string]$Dir) {
  return @(Get-Process node -ErrorAction SilentlyContinue | Where-Object {
    $_.Path -and $_.Path.StartsWith($Dir + '\', [StringComparison]::OrdinalIgnoreCase) })
}

# Removes the PC-wide (MSI, Program Files) installation, which would otherwise run
# before the per-user one (system PATH first). Needs administrator approval. The
# company policy in C:\ProgramData\Blackbear stays. Returns $true when it is gone.
function Remove-MachineInstall([string]$Dir) {
  $entry = Get-ItemProperty 'HKLM:\SOFTWARE\Microsoft\Windows\CurrentVersion\Uninstall\*' -ErrorAction SilentlyContinue |
    Where-Object { $_.DisplayName -eq 'Blackbear' -and $_.PSChildName -match '^\{[0-9A-Fa-f-]+\}$' } | Select-Object -First 1
  if (-not $entry) {
    Write-Host "PC 전체 설치($Dir)의 제거 정보를 찾지 못했습니다." -ForegroundColor Yellow
    return $false
  }
  Write-Host "이 PC에는 PC 전체 설치(Program Files) Blackbear가 있습니다($Dir)."
  Write-Host '설치 위치를 사용자 폴더로 하나로 맞추려고 이것을 먼저 제거합니다(회사 정책·설정은 남김).'
  $msiArgs = "/x $($entry.PSChildName) /qb /norestart"
  $principal = New-Object Security.Principal.WindowsPrincipal([Security.Principal.WindowsIdentity]::GetCurrent())
  try {
    if ($principal.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)) {
      $p = Start-Process msiexec -ArgumentList $msiArgs -Wait -PassThru
    } else {
      Write-Host 'PC 전체 설치를 지우려면 관리자 승인이 필요합니다. Windows 승인 창에서 "예"를 누르세요.'
      $p = Start-Process msiexec -ArgumentList $msiArgs -Verb RunAs -Wait -PassThru
    }
  } catch {
    Write-Host '관리자 승인을 받지 못했습니다.' -ForegroundColor Yellow
    return $false
  }
  if (($p.ExitCode -ne 0 -and $p.ExitCode -ne 3010) -or (Test-Path -LiteralPath (Join-Path $Dir 'blackbear.mjs'))) {
    Write-Host "PC 전체 설치를 지우지 못했습니다(msiexec exit $($p.ExitCode))." -ForegroundColor Yellow
    return $false
  }
  Write-Host 'PC 전체 설치를 지웠습니다.'
  return $true
}

# Replaces a per-user zip installation (install.ps1) in $Dir before the MSI goes
# there: its PATH entry and files are removed now; settings in .blackbear stay.
function Remove-ZipInstall([string]$Dir) {
  $userPath = [Environment]::GetEnvironmentVariable('Path', 'User')
  $parts = @(($userPath -split ';') | Where-Object { $_ -ne '' })
  if ($parts -contains $Dir) {
    [Environment]::SetEnvironmentVariable('Path', (($parts | Where-Object { $_ -ne $Dir }) -join ';'), 'User')
  }
  Remove-Item -Recurse -Force -LiteralPath $Dir
  # Its app list entry goes too; the MSI makes its own.
  Remove-Item -Path 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Uninstall\Blackbear' -Recurse -Force -ErrorAction SilentlyContinue
  Write-Host "이전 사용자 설치(zip)를 MSI 설치로 바꿉니다: $Dir"
}

# Installs (or upgrades) the per-user MSI into $Dir. Returns $true when $Dir runs $version.
function Install-UserMsi([string]$Msi, [string]$Dir) {
  $log = Join-Path (Split-Path $Msi) 'msi.log'
  $msiArgs = "/i `"$Msi`" /qb /norestart MSIINSTALLPERUSER=1 ALLUSERS=2 INSTALLFOLDER=`"$Dir`" /l*v `"$log`""
  if ($env:BLACKBEAR_NO_PATH -eq '1') { $msiArgs += ' NOPATH=1' }
  $p = Start-Process msiexec -ArgumentList $msiArgs -Wait -PassThru
  # 3010: installed, Windows wants a restart for something else.
  if ($p.ExitCode -ne 0 -and $p.ExitCode -ne 3010) {
    Write-Host "MSI 설치가 실패했습니다(msiexec exit $($p.ExitCode)). 기록: $log" -ForegroundColor Yellow
    Copy-Item -Force $log (Join-Path ([IO.Path]::GetTempPath()) 'blackbear-msi.log') -ErrorAction SilentlyContinue
    return $false
  }
  $now = Get-InstalledVersion $Dir
  if ($now -ne $version) {
    Write-Host "MSI 설치 뒤에도 버전이 $now 입니다." -ForegroundColor Yellow
    return $false
  }
  Write-Host "Blackbear $version 을 설치했습니다: $Dir" -ForegroundColor Green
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
# "irm ... | iex" runs in the person's own window: wherever it was, it stays there.
$startDir = (Get-Location).ProviderPath
try {
  Write-Host "Blackbear $version 내려받는 중: $base/$name"
  Invoke-WebRequest "$base/$name" -OutFile (Join-Path $work $name) -UseBasicParsing
  Invoke-WebRequest "$base/SHA256SUMS.txt" -OutFile (Join-Path $work 'SHA256SUMS.txt') -UseBasicParsing

  $expected = (Get-Content (Join-Path $work 'SHA256SUMS.txt') | Where-Object { $_ -match "  $([regex]::Escape($name))$" } | Select-Object -First 1)
  if (-not $expected) { throw "SHA256SUMS.txt에 $name 이 없습니다" }
  $actual = Get-Sha256 (Join-Path $work $name)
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
  $userDir = if ($env:BLACKBEAR_INSTALL_DIR) { $env:BLACKBEAR_INSTALL_DIR.TrimEnd('\') } else { Join-Path $env:LOCALAPPDATA 'Programs\Blackbear' }
  $running = Get-RunningFrom $userDir
  if ($running.Count -gt 0) { throw "흑곰 창 $($running.Count)개가 $userDir 에서 실행 중입니다. 모두 닫고 다시 실행하세요." }
  # One place for every install (ADR 0032): a PC-wide (MSI) installation sits in
  # the system PATH, which Windows puts before the user PATH, so it goes first.
  $machineDir = Join-Path $env:ProgramFiles 'Blackbear'
  # A chosen folder (BLACKBEAR_INSTALL_DIR: tests, special setups) leaves it alone.
  if (-not $env:BLACKBEAR_INSTALL_DIR -and (Test-Path -LiteralPath (Join-Path $machineDir 'blackbear.mjs'))) {
    if (-not (Remove-MachineInstall -Dir $machineDir)) {
      Write-Host ''
      Write-Host 'PC 전체 설치가 남아 있으면 사용자 설치를 해도 그쪽이 먼저 실행되므로, 설치하지 않았습니다.' -ForegroundColor Yellow
      Write-Host "관리자 승인을 받을 수 있을 때 다시 실행하세요: irm $retry | iex" -ForegroundColor Yellow
      throw 'PC 전체 설치(Program Files)를 지우지 못했습니다.'
    }
  }
  $msi = if ($env:BLACKBEAR_PACKAGE -eq 'zip') { '' } else { Get-CheckedFile -Name "Blackbear-$version-x64.msi" -Work $work -Sums (Join-Path $work 'SHA256SUMS.txt') }
  if ($msi) {
    $isZipInstall = (Test-Path -LiteralPath (Join-Path $userDir 'uninstall.ps1')) -and -not (Test-Path -LiteralPath (Join-Path $userDir 'installed-by-msi.txt'))
    if ($isZipInstall) {
      # A folder a window stands in cannot be removed: step out of the old install first.
      if ($startDir -and $startDir.StartsWith($userDir, [StringComparison]::OrdinalIgnoreCase)) { Set-Location $HOME }
      Remove-ZipInstall -Dir $userDir
    }
    if (-not (Install-UserMsi -Msi $msi -Dir $userDir)) { throw "설치 실패" }
  } else {
    # Older download folders have no MSI: the zip's own per-user installer.
    $installArgs = @('-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', (Join-Path $pkg 'install.ps1'), '-Dir', $userDir)
    if ($env:BLACKBEAR_NO_PATH -eq '1') { $installArgs += '-NoPath' }
    if ($env:BLACKBEAR_NO_APP_ENTRY -eq '1') { $installArgs += '-NoAppEntry' }
    & powershell @installArgs
    if ($LASTEXITCODE -ne 0) { throw "설치 실패 (exit $LASTEXITCODE)" }
  }
  if (-not $policyOk) {
    Write-Host ''
    Write-Host '프로그램은 설치했지만 회사 정책은 아직 없습니다. 정책이 없으면 흑곰은 모든 기능을 막는 기본 거부로 동작합니다.' -ForegroundColor Yellow
    Write-Host "관리자에게 요청하세요. 관리자 PowerShell에서: `$env:BLACKBEAR_POLICY_ONLY='1'; irm $retry | iex" -ForegroundColor Yellow
    Write-Host '회사 밖에서 혼자 쓰는 PC라면: blackbear personal on (개인 모드, 사용자가 정책을 정하고 책임짐)' -ForegroundColor Yellow
  }
} finally {
  # Back where the person started (before 0.10.2 this left the window in %TEMP%);
  # their home when that folder went away with an old install.
  if ($startDir -and (Test-Path -LiteralPath $startDir)) { Set-Location -LiteralPath $startDir }
  else { Set-Location $HOME }
  Remove-Item -Recurse -Force $work -ErrorAction SilentlyContinue
}
