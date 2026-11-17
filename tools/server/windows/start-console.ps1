# 운영 콘솔을 이 창에서 띄웁니다. 끝내려면 Ctrl+C.
#   공개 화면: 지금 배포 중인 정책, 미러 파일, 사용 통계
#   관리자 화면(로그인): 정책·config.json 만들기, 서명해서 올리기
# 설정: settings.ps1 (BB_CONSOLE_*) · 계정 만들기: add-console-user.cmd · 자동 실행: install-autostart.cmd -Console
. (Join-Path $PSScriptRoot 'common.ps1')
try {
  $node = Find-Node
  Ensure-Folders
  if (-not (Test-Path -LiteralPath $BB_CONSOLE_DATA)) { New-Item -ItemType Directory -Force -Path $BB_CONSOLE_DATA | Out-Null }
  $list = Console-Arguments
  & $node @list
  exit $LASTEXITCODE
} catch {
  Write-Host $_.Exception.Message -ForegroundColor Red
  exit 1
}
