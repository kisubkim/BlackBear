# 정책 파일과 서명 키로 배포할 정책을 한 번에 만듭니다(docs/POLICY_DEPLOYMENT.md). 관리 PC에서 실행합니다.
#   prepare-policy.cmd <policy.json> <키 폴더> [-Version N] [-Expires YYYY-MM-DD | -Days N] [-Kid 키ID] [-Out 폴더] [-Config config.json] [-Mirror URL|none] [-Skills 폴더] [-MirrorFolder 폴더] [-Publish]
# 결과: <policy.json 폴더>\deploy\policy.json (검사·서명), policy-signing.json (공개 키 + 정책 서버 주소)
#   - 정책 서버 주소는 settings.ps1 의 BB_PUBLIC_URL/policy/policy.json (-Url 로 바꿈)
#   - 버전은 이전 배포·정책 서버보다 1 큰 값(-Version 으로 지정)
#   - -Publish: 이 PC가 정책 서버이면 바로 <BB_ROOT>\policy 에 올림
param(
  [Parameter(Mandatory = $true, Position = 0)][string]$Policy,
  [Parameter(Mandatory = $true, Position = 1)][string]$Keys,
  [int]$Version = 0,
  [string]$Expires = '',
  [int]$Days = 0,
  [string]$Kid = '',
  [string]$Out = '',
  [string]$Url = '',
  [string]$Config = '',
  [string]$Mirror = '',
  [string]$Skills = '',
  [string]$MirrorFolder = '',
  [int]$RefreshMinutes = 0,
  [switch]$Publish
)
. (Join-Path $PSScriptRoot 'common.ps1')
try {
  $node = Find-Node
  if (-not $Url) { $Url = "$BB_PUBLIC_URL/policy/policy.json" }
  $list = @((Join-Path $KitDir 'prepare-policy.mjs'), $Policy, '--keys', $Keys, '--url', $Url)
  if ($Version -gt 0) { $list += @('--version', $Version) }
  if ($Expires) { $list += @('--expires', $Expires) }
  if ($Days -gt 0) { $list += @('--days', $Days) }
  if ($Kid) { $list += @('--kid', $Kid) }
  if ($Out) { $list += @('--out', $Out) }
  if ($Config) { $list += @('--config', $Config) }
  if ($Mirror) { $list += @('--mirror', $Mirror) }
  if ($Skills) { $list += @('--skills', $Skills) }
  # A mirror folder this PC can reach (e.g. a share): its release list is signed in place.
  if ($MirrorFolder) { $list += @('--mirror-folder', $MirrorFolder) }
  if ($RefreshMinutes -gt 0) { $list += @('--refresh-minutes', $RefreshMinutes) }
  if ($Publish) {
    Ensure-Folders
    $list += @('--publish', (Join-Path $BB_ROOT 'policy'))
    # Automatic updates (ADR 0028): sign this server's mirror release list with the same key.
    if ($Mirror -ne 'none') { $list += @('--mirror-folder', (Join-Path $BB_ROOT 'mirror')) }
  }
  & $node --use-system-ca @list
  exit $LASTEXITCODE
} catch {
  Write-Host $_.Exception.Message -ForegroundColor Red
  exit 1
}
