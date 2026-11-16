# 흑곰 운영 서버를 부팅할 때 자동으로 띄웁니다(예약 작업, 관리자 권한 필요).
#   install-autostart.cmd [-OpenFirewall] [-User <계정>]
# 기본 계정은 'NT AUTHORITY\LOCAL SERVICE'(권한이 낮은 서비스 계정)입니다. 이 계정이
# BB_ROOT를 읽고 BB_LOG 폴더에 쓸 수 있게 권한을 줍니다. 서버가 죽으면 1분 뒤 다시 띄웁니다.
param([switch]$OpenFirewall, [string]$User = 'NT AUTHORITY\LOCAL SERVICE')
. (Join-Path $PSScriptRoot 'common.ps1')
try {
  $admin = ([Security.Principal.WindowsPrincipal][Security.Principal.WindowsIdentity]::GetCurrent()).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)
  if (-not $admin) { throw '관리자 권한으로 실행하세요(관리자 명령 프롬프트·PowerShell).' }
  $node = Find-Node
  Ensure-Folders
  $list = Server-Arguments

  # 서비스 계정 권한: 내줄 폴더는 읽기, 로그 폴더는 쓰기, 서버 키트는 읽기·실행
  icacls $BB_ROOT /grant "${User}:(OI)(CI)RX" /Q | Out-Null
  icacls $KitDir /grant "${User}:(OI)(CI)RX" /Q | Out-Null
  if ($BB_LOG) { icacls (Split-Path -Parent $BB_LOG) /grant "${User}:(OI)(CI)M" /Q | Out-Null }
  foreach ($f in @($BB_KEY, $BB_PFX, $BB_CERT)) { if ($f) { icacls $f /grant "${User}:R" /Q | Out-Null } }
  if ($BB_PFX -and -not [Environment]::GetEnvironmentVariable($BB_PFX_PASSWORD_ENV, 'Machine')) {
    Write-Host "주의: PFX 암호 환경 변수 $BB_PFX_PASSWORD_ENV 가 시스템 환경 변수에 없습니다. 암호가 없는 PFX가 아니면 서버가 시작하지 못합니다." -ForegroundColor Yellow
  }

  $action = New-ScheduledTaskAction -Execute $node -Argument (Quote-Arguments $list) -WorkingDirectory $KitDir
  $trigger = New-ScheduledTaskTrigger -AtStartup
  $settings = New-ScheduledTaskSettingsSet -RestartCount 999 -RestartInterval (New-TimeSpan -Minutes 1) `
    -ExecutionTimeLimit ([TimeSpan]::Zero) -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -StartWhenAvailable
  $principal = New-ScheduledTaskPrincipal -UserId $User -LogonType ServiceAccount -RunLevel Limited
  Register-ScheduledTask -TaskName $BB_TASK_NAME -Action $action -Trigger $trigger -Settings $settings -Principal $principal -Force | Out-Null
  Start-ScheduledTask -TaskName $BB_TASK_NAME

  if ($OpenFirewall) {
    $rule = "$BB_TASK_NAME ($BB_PORT)"
    if (-not (Get-NetFirewallRule -DisplayName $rule -ErrorAction SilentlyContinue)) {
      New-NetFirewallRule -DisplayName $rule -Direction Inbound -Protocol TCP -LocalPort $BB_PORT -Action Allow | Out-Null
    }
    Write-Host "방화벽: TCP $BB_PORT 받기 허용"
  }
  Start-Sleep -Seconds 2
  $state = (Get-ScheduledTask -TaskName $BB_TASK_NAME).State
  Write-Host "예약 작업 '$BB_TASK_NAME' 등록, 지금 상태: $state (계정 $User)"
  Write-Host "확인: check-server.cmd   로그: $BB_LOG   멈추기: uninstall-autostart.cmd"
} catch {
  Write-Host $_.Exception.Message -ForegroundColor Red
  exit 1
}
