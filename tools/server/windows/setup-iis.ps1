# IIS로 흑곰 미러·정책 서버를 운영하도록 설정합니다(관리자 권한).
#   setup-iis.cmd [-Site 'Default Web Site'] [-App blackbear]
#                 [-CertThumbprint <인증서 지문> [-HttpsPort 443] [-HostName files.corp.local]]
#                 [-RequireHttps] [-SkipFeatures]
#
# 하는 일
#  1. IIS와 필요한 기능(정적 파일, 요청 필터링, 로그, 관리 스크립트)을 켭니다.
#  2. 사이트 아래에 가상 디렉터리 /<App> 를 BB_ROOT 로 만듭니다(mirror, policy 폴더 포함).
#  3. web.config 를 BB_ROOT 에 둡니다: 목록 없음, GET/HEAD만, 키 파일 거부, MIME 형식, 캐시 규칙.
#  4. -CertThumbprint 를 주면 HTTPS 바인딩을 만들고 그 인증서(로컬 컴퓨터\개인)를 붙입니다.
#     -RequireHttps 는 /<App> 에 http 접속을 막습니다(다른 사이트 내용은 그대로).
param(
  [string]$Site = 'Default Web Site',
  [string]$App = 'blackbear',
  [string]$CertThumbprint = '',
  [int]$HttpsPort = 443,
  [string]$HostName = '',
  [switch]$RequireHttps,
  [switch]$SkipFeatures
)
. (Join-Path $PSScriptRoot 'common.ps1')
try {
  $admin = ([Security.Principal.WindowsPrincipal][Security.Principal.WindowsIdentity]::GetCurrent()).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)
  if (-not $admin) { throw '관리자 권한으로 실행하세요(관리자 명령 프롬프트·PowerShell).' }
  if ($App -notmatch '^[A-Za-z0-9._-]+$') { throw "-App 에는 영문·숫자·._- 만 씁니다: $App" }

  if (-not $SkipFeatures) {
    Write-Host '1) IIS 기능 켜기 (이미 켜져 있으면 건너뜀)'
    if (Get-Command Install-WindowsFeature -ErrorAction SilentlyContinue) {
      # Windows Server
      Install-WindowsFeature Web-Server, Web-Static-Content, Web-Filtering, Web-Http-Logging, Web-Mgmt-Console, Web-Scripting-Tools | Out-Null
    } else {
      # Windows 10/11
      $features = 'IIS-WebServerRole', 'IIS-WebServer', 'IIS-CommonHttpFeatures', 'IIS-StaticContent', 'IIS-RequestFiltering', 'IIS-HttpLogging', 'IIS-ManagementConsole', 'IIS-ManagementScriptingTools'
      foreach ($f in $features) {
        if ((Get-WindowsOptionalFeature -Online -FeatureName $f).State -ne 'Enabled') {
          Enable-WindowsOptionalFeature -Online -FeatureName $f -All -NoRestart | Out-Null
        }
      }
    }
  }
  Import-Module WebAdministration
  if (-not (Get-Website -Name $Site)) { throw "IIS 사이트가 없습니다: $Site (-Site 로 지정)" }

  Write-Host "2) 가상 디렉터리 /$App -> $BB_ROOT"
  Ensure-Folders
  Copy-Item -LiteralPath (Join-Path $PSScriptRoot 'web.config') -Destination (Join-Path $BB_ROOT 'web.config') -Force
  icacls $BB_ROOT /grant 'IIS_IUSRS:(OI)(CI)RX' /Q | Out-Null
  $vdir = Get-WebVirtualDirectory -Site $Site -Name $App
  if ($vdir) {
    Set-ItemProperty "IIS:\Sites\$Site\$App" -Name physicalPath -Value $BB_ROOT
  } else {
    New-WebVirtualDirectory -Site $Site -Name $App -PhysicalPath $BB_ROOT | Out-Null
  }

  $scheme = 'http'
  $port = (Get-WebBinding -Name $Site -Protocol http | Select-Object -First 1).bindingInformation -replace '^[^:]*:(\d+):.*$', '$1'
  if ($CertThumbprint) {
    Write-Host "3) HTTPS 바인딩 (포트 $HttpsPort$(if ($HostName) { ", 호스트 $HostName" }))"
    $thumb = ($CertThumbprint -replace '\s', '').ToUpperInvariant()
    $cert = Get-Item "Cert:\LocalMachine\My\$thumb" -ErrorAction SilentlyContinue
    if (-not $cert) { throw "인증서가 로컬 컴퓨터\개인 저장소에 없습니다: $thumb" }
    if (-not $cert.HasPrivateKey) { throw '인증서에 개인 키가 없습니다. 개인 키가 포함된 PFX로 가져오세요.' }
    $sni = if ($HostName) { 1 } else { 0 }
    $binding = Get-WebBinding -Name $Site -Protocol https -Port $HttpsPort -HostHeader $HostName
    if (-not $binding) {
      New-WebBinding -Name $Site -Protocol https -Port $HttpsPort -HostHeader $HostName -SslFlags $sni
      $binding = Get-WebBinding -Name $Site -Protocol https -Port $HttpsPort -HostHeader $HostName
    }
    $binding.AddSslCertificate($thumb, 'My')
    $scheme = 'https'
    $port = $HttpsPort
  }
  if ($RequireHttps) {
    if ($scheme -ne 'https' -and -not (Get-WebBinding -Name $Site -Protocol https)) {
      throw '-RequireHttps 는 HTTPS 바인딩이 있어야 합니다(-CertThumbprint 로 만들기).'
    }
    Set-WebConfigurationProperty -PSPath 'MACHINE/WEBROOT/APPHOST' -Location "$Site/$App" -Filter 'system.webServer/security/access' -Name sslFlags -Value 'Ssl'
    Write-Host "   /$App 은 https로만 열립니다."
  }

  $hostPart = if ($HostName) { $HostName } else { [Net.Dns]::GetHostEntry('').HostName }
  $portPart = if (($scheme -eq 'https' -and "$port" -eq '443') -or ($scheme -eq 'http' -and "$port" -eq '80')) { '' } else { ":$port" }
  $public = "${scheme}://$hostPart$portPart/$App"
  Write-Host ''
  Write-Host '완료. PC가 쓸 주소:'
  Write-Host "  미러:      $public/mirror/"
  Write-Host "  정책 서버: $public/policy/policy.json"
  Write-Host "settings.ps1 의 `$BB_PUBLIC_URL 을 '$public' 로 바꾸고 make-mirror, check-server 를 실행하세요."
} catch {
  Write-Host $_.Exception.Message -ForegroundColor Red
  exit 1
}
