# 자동 실행을 멈추고 예약 작업을 지웁니다(관리자 권한). 내줄 폴더와 로그는 지우지 않습니다.
. (Join-Path $PSScriptRoot 'common.ps1')
try {
  $task = Get-ScheduledTask -TaskName $BB_TASK_NAME -ErrorAction SilentlyContinue
  if (-not $task) { Write-Host "예약 작업 '$BB_TASK_NAME' 이 없습니다."; exit 0 }
  Stop-ScheduledTask -TaskName $BB_TASK_NAME -ErrorAction SilentlyContinue
  Unregister-ScheduledTask -TaskName $BB_TASK_NAME -Confirm:$false
  Get-NetFirewallRule -DisplayName "$BB_TASK_NAME ($BB_PORT)" -ErrorAction SilentlyContinue | Remove-NetFirewallRule
  Write-Host "예약 작업 '$BB_TASK_NAME' 을 지웠습니다."
} catch {
  Write-Host $_.Exception.Message -ForegroundColor Red
  exit 1
}
