# 흑곰 운영 서버(미러·정책)를 이 창에서 띄웁니다. 끝내려면 Ctrl+C.
# 설정: settings.ps1 · 부팅 시 자동 실행: install-autostart.cmd · IIS로 운영: setup-iis.cmd
. (Join-Path $PSScriptRoot 'common.ps1')
try {
  $node = Find-Node
  Ensure-Folders
  $list = Server-Arguments
  Write-Host "Node.js: $node"
  Write-Host "미러:      $BB_PUBLIC_URL/mirror/"
  Write-Host "정책 서버: $BB_PUBLIC_URL/policy/policy.json"
  & $node @list
  exit $LASTEXITCODE
} catch {
  Write-Host $_.Exception.Message -ForegroundColor Red
  exit 1
}
