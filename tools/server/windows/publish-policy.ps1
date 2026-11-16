# 서명된 정책을 정책 서버 폴더(<BB_ROOT>\policy\policy.json)에 올립니다.
#   publish-policy.cmd <서명된 정책 파일> [<policy-signing.json>] [-Force]
# 서명은 관리 PC에서 blackbear policy sign 으로 합니다. 개인 키는 이 서버에 두지 마세요.
param([Parameter(Mandatory = $true)][string]$Signed, [string]$Signing = '', [switch]$Force)
. (Join-Path $PSScriptRoot 'common.ps1')
try {
  $node = Find-Node
  Ensure-Folders
  $list = @((Join-Path $KitDir 'publish-policy.mjs'), $Signed, (Join-Path $BB_ROOT 'policy'))
  if ($Signing) { $list += @('--signing', $Signing) }
  if ($Force) { $list += '--force' }
  & $node @list
  exit $LASTEXITCODE
} catch {
  Write-Host $_.Exception.Message -ForegroundColor Red
  exit 1
}
