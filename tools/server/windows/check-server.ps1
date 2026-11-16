# 운영 중인 미러와 정책 서버를 흑곰과 같은 방식으로 점검합니다.
#   check-server.cmd [-Hash] [-Url <주소, 기본 BB_PUBLIC_URL>]
# 사내 CA로 발급한 HTTPS도 이 PC의 인증서 저장소로 확인합니다(--use-system-ca).
param([switch]$Hash, [string]$Url = '')
. (Join-Path $PSScriptRoot 'common.ps1')
try {
  $node = Find-Node
  $base = if ($Url) { $Url.TrimEnd('/') } else { $BB_PUBLIC_URL }
  $check = Join-Path $KitDir 'check-server.mjs'
  Write-Host "== 미러: $base/mirror"
  $mirrorArgs = @('--use-system-ca', $check, 'mirror', "$base/mirror")
  if ($Hash) { $mirrorArgs += '--hash' }
  & $node @mirrorArgs
  $mirrorCode = $LASTEXITCODE
  Write-Host ''
  Write-Host "== 정책 서버: $base/policy/policy.json"
  & $node --use-system-ca $check policy "$base/policy/policy.json"
  $policyCode = $LASTEXITCODE
  if ($mirrorCode -ne 0 -or $policyCode -ne 0) { exit 1 }
} catch {
  Write-Host $_.Exception.Message -ForegroundColor Red
  exit 1
}
