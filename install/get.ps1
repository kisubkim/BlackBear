# Copyright (c) 2026 Kisub Kim. All Rights Reserved.
# One-line installer for Windows (per user, no administrator rights):
#   irm https://raw.githubusercontent.com/kisubkim/BlackBear/main/install/get.ps1 | iex
#   irm https://files.corp.local/blackbear/get.ps1 | iex   (company mirror, see "npm run mirror")
# Downloads the release zip, checks it against SHA256SUMS.txt, and runs its install.ps1.
#
# Settings (environment variables, all optional):
#   BLACKBEAR_VERSION        e.g. 0.3.0 (default: newest release)
#   BLACKBEAR_DOWNLOAD_BASE  company mirror: a folder URL holding the release files,
#                            SHA256SUMS.txt and latest.txt (the newest version number).
#                            A copy made by "npm run mirror" already points at its mirror.
#   BLACKBEAR_INSTALL_DIR    install folder (default %LOCALAPPDATA%\Programs\Blackbear)
#   BLACKBEAR_NO_PATH=1      do not change the user PATH

$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
[Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12

$repo = 'kisubkim/BlackBear'
$mirror = ''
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
  $installArgs = @('-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', (Join-Path $pkg 'install.ps1'))
  if ($env:BLACKBEAR_INSTALL_DIR) { $installArgs += @('-Dir', $env:BLACKBEAR_INSTALL_DIR) }
  if ($env:BLACKBEAR_NO_PATH -eq '1') { $installArgs += '-NoPath' }
  & powershell @installArgs
  if ($LASTEXITCODE -ne 0) { throw "설치 실패 (exit $LASTEXITCODE)" }
} finally {
  Set-Location ([IO.Path]::GetTempPath())
  Remove-Item -Recurse -Force $work -ErrorAction SilentlyContinue
}
