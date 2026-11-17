# 자동 실행을 멈추고 예약 작업을 지웁니다(관리자 권한). 내줄 폴더, 로그, 콘솔 계정은 지우지 않습니다.
#   uninstall-autostart.cmd            미러·정책 서버
#   uninstall-autostart.cmd -Console   운영 콘솔
param([switch]$Console)
. (Join-Path $PSScriptRoot 'common.ps1')
try {
  $taskName = if ($Console) { $BB_CONSOLE_TASK_NAME } else { $BB_TASK_NAME }
  $port = if ($Console) { $BB_CONSOLE_PORT } else { $BB_PORT }
  $task = Get-ScheduledTask -TaskName $taskName -ErrorAction SilentlyContinue
  if (-not $task) { Write-Host "예약 작업 '$taskName' 이 없습니다."; exit 0 }
  Stop-ScheduledTask -TaskName $taskName -ErrorAction SilentlyContinue
  Unregister-ScheduledTask -TaskName $taskName -Confirm:$false
  Get-NetFirewallRule -DisplayName "$taskName ($port)" -ErrorAction SilentlyContinue | Remove-NetFirewallRule
  Write-Host "예약 작업 '$taskName' 을 지웠습니다."
} catch {
  Write-Host $_.Exception.Message -ForegroundColor Red
  exit 1
}
