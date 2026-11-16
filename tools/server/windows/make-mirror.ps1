# 릴리스 파일(GitHub 릴리스에서 받은 msi·zip·tar.gz·vsix·SHA256SUMS.txt)로 미러를 채웁니다.
#   make-mirror.cmd <릴리스 파일 폴더> [버전]
# 결과: <BB_ROOT>\mirror (체크섬 확인 후 복사, latest.txt를 이 버전으로)
param([Parameter(Mandatory = $true)][string]$Release, [string]$Version = '')
. (Join-Path $PSScriptRoot 'common.ps1')
try {
  $node = Find-Node
  Ensure-Folders
  $list = @((Join-Path $KitDir 'make-mirror.mjs'), '--release', $Release, '--url', "$BB_PUBLIC_URL/mirror", '--out', (Join-Path $BB_ROOT 'mirror'))
  if ($Version) { $list += @('--version', $Version) }
  & $node @list
  exit $LASTEXITCODE
} catch {
  Write-Host $_.Exception.Message -ForegroundColor Red
  exit 1
}
