# 시험용 자체 서명 인증서를 만듭니다(관리자 권한). 운영에는 사내 CA가 발급한 인증서를 쓰세요.
#   new-test-cert.cmd [-HostName files.corp.local] [-OutDir C:\BlackbearServer\certs]
# 결과
#  - 로컬 컴퓨터\개인 저장소의 인증서(IIS: setup-iis.cmd -CertThumbprint <지문>)
#  - <OutDir>\server.pfx (흑곰 자체 서버용, 암호는 환경 변수 BB_PFX_PASSWORD)
#  - <OutDir>\server.cer (시험 PC가 믿게 할 공개 인증서: 그 PC의 "신뢰할 수 있는 루트"에 넣기)
param([string]$HostName = '', [string]$OutDir = 'C:\BlackbearServer\certs', [int]$Years = 1)
. (Join-Path $PSScriptRoot 'common.ps1')
try {
  $admin = ([Security.Principal.WindowsPrincipal][Security.Principal.WindowsIdentity]::GetCurrent()).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)
  if (-not $admin) { throw '관리자 권한으로 실행하세요.' }
  if (-not $HostName) { $HostName = [Net.Dns]::GetHostEntry('').HostName }
  $names = @($HostName, $env:COMPUTERNAME, 'localhost') | Select-Object -Unique
  $cert = New-SelfSignedCertificate -DnsName $names -CertStoreLocation 'Cert:\LocalMachine\My' `
    -FriendlyName "Blackbear test ($HostName)" -NotAfter (Get-Date).AddYears($Years) `
    -KeyExportPolicy Exportable -KeyAlgorithm RSA -KeyLength 2048 -HashAlgorithm SHA256
  New-Item -ItemType Directory -Force -Path $OutDir | Out-Null
  $password = [Environment]::GetEnvironmentVariable('BB_PFX_PASSWORD', 'Machine')
  if (-not $password) {
    $bytes = New-Object byte[] 18
    [Security.Cryptography.RandomNumberGenerator]::Create().GetBytes($bytes)
    $password = [Convert]::ToBase64String($bytes)
    [Environment]::SetEnvironmentVariable('BB_PFX_PASSWORD', $password, 'Machine')
    $env:BB_PFX_PASSWORD = $password
    Write-Host 'PFX 암호를 만들어 시스템 환경 변수 BB_PFX_PASSWORD 에 넣었습니다.'
  }
  $secure = ConvertTo-SecureString $password -AsPlainText -Force
  Export-PfxCertificate -Cert $cert -FilePath (Join-Path $OutDir 'server.pfx') -Password $secure | Out-Null
  Export-Certificate -Cert $cert -FilePath (Join-Path $OutDir 'server.cer') | Out-Null
  # 개인 키가 든 PFX는 관리자·SYSTEM만 읽게 합니다.
  icacls (Join-Path $OutDir 'server.pfx') /inheritance:r /grant 'Administrators:F' 'SYSTEM:F' /Q | Out-Null
  Write-Host "인증서 지문: $($cert.Thumbprint)  (이름: $($names -join ', '), 만료 $($cert.NotAfter.ToString('yyyy-MM-dd')))"
  Write-Host "IIS:          setup-iis.cmd -CertThumbprint $($cert.Thumbprint) -HostName $HostName"
  Write-Host "흑곰 자체 서버: settings.ps1 의 `$BB_PFX = '$(Join-Path $OutDir 'server.pfx')'"
  Write-Host "시험 PC: $(Join-Path $OutDir 'server.cer') 를 '신뢰할 수 있는 루트 인증 기관'에 넣어야 접속됩니다."
  Write-Host '주의: 자체 서명 인증서는 시험용입니다. 운영에는 사내 CA 인증서를 쓰세요.' -ForegroundColor Yellow
} catch {
  Write-Host $_.Exception.Message -ForegroundColor Red
  exit 1
}
