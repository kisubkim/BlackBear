# 흑곰 운영 서버를 부팅할 때 자동으로 띄웁니다(예약 작업, 관리자 권한 필요).
#   install-autostart.cmd [-OpenFirewall] [-User <계정>]            미러·정책 서버(serve.mjs)
#   install-autostart.cmd -Console [-OpenFirewall] [-User <계정>]   운영 콘솔(console.mjs)
# 기본 계정은 'NT AUTHORITY\LOCAL SERVICE'(권한이 낮은 서비스 계정)입니다. 이 계정에 필요한
# 권한만 줍니다. 서버: BB_ROOT 읽기, 로그 폴더 쓰기. 콘솔: BB_ROOT 읽기, 정책 폴더 쓰기(게시),
# 콘솔 폴더 쓰기, 접속 기록 읽기. 죽으면 1분 뒤 다시 띄웁니다.
param([switch]$OpenFirewall, [switch]$Console, [string]$User = 'NT AUTHORITY\LOCAL SERVICE')
. (Join-Path $PSScriptRoot 'common.ps1')
try {
  $admin = ([Security.Principal.WindowsPrincipal][Security.Principal.WindowsIdentity]::GetCurrent()).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)
  if (-not $admin) { throw '관리자 권한으로 실행하세요(관리자 명령 프롬프트·PowerShell).' }
  $node = Find-Node
  Ensure-Folders
  if ($Console) {
    if (-not (Test-Path -LiteralPath $BB_CONSOLE_DATA)) { New-Item -ItemType Directory -Force -Path $BB_CONSOLE_DATA | Out-Null }
    $list = Console-Arguments
    $taskName = $BB_CONSOLE_TASK_NAME
    $port = $BB_CONSOLE_PORT
  } else {
    $list = Server-Arguments
    $taskName = $BB_TASK_NAME
    $port = $BB_PORT
  }

  # 서비스 계정 권한
  icacls $BB_ROOT /grant "${User}:(OI)(CI)RX" /Q | Out-Null
  icacls $KitDir /grant "${User}:(OI)(CI)RX" /Q | Out-Null
  if ($Console) {
    icacls (Join-Path $BB_ROOT 'policy') /grant "${User}:(OI)(CI)M" /Q | Out-Null
    # The account file: only administrators, SYSTEM and the service account.
    icacls $BB_CONSOLE_DATA /inheritance:r /grant:r '*S-1-5-32-544:(OI)(CI)F' '*S-1-5-18:(OI)(CI)F' "${User}:(OI)(CI)M" /Q | Out-Null
    $logs = @($BB_CONSOLE_LOGS | Where-Object { $_ })
    if ($logs.Count -eq 0 -and $BB_LOG) { $logs = @($BB_LOG) }
    foreach ($l in $logs) {
      $dir = if (Test-Path -LiteralPath $l -PathType Container) { $l } else { Split-Path -Parent $l }
      if ($dir -and (Test-Path -LiteralPath $dir)) { icacls $dir /grant "${User}:(OI)(CI)RX" /Q | Out-Null }
    }
  } elseif ($BB_LOG) {
    icacls (Split-Path -Parent $BB_LOG) /grant "${User}:(OI)(CI)M" /Q | Out-Null
  }
  foreach ($f in @($BB_KEY, $BB_PFX, $BB_CERT)) { if ($f) { icacls $f /grant "${User}:R" /Q | Out-Null } }
  if ($BB_PFX -and -not [Environment]::GetEnvironmentVariable($BB_PFX_PASSWORD_ENV, 'Machine')) {
    Write-Host "주의: PFX 암호 환경 변수 $BB_PFX_PASSWORD_ENV 가 시스템 환경 변수에 없습니다. 암호가 없는 PFX가 아니면 시작하지 못합니다." -ForegroundColor Yellow
  }

  $action = New-ScheduledTaskAction -Execute $node -Argument (Quote-Arguments $list) -WorkingDirectory $KitDir
  $trigger = New-ScheduledTaskTrigger -AtStartup
  $settings = New-ScheduledTaskSettingsSet -RestartCount 999 -RestartInterval (New-TimeSpan -Minutes 1) `
    -ExecutionTimeLimit ([TimeSpan]::Zero) -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -StartWhenAvailable
  $principal = New-ScheduledTaskPrincipal -UserId $User -LogonType ServiceAccount -RunLevel Limited
  Register-ScheduledTask -TaskName $taskName -Action $action -Trigger $trigger -Settings $settings -Principal $principal -Force | Out-Null
  Start-ScheduledTask -TaskName $taskName

  if ($OpenFirewall) {
    $rule = "$taskName ($port)"
    if (-not (Get-NetFirewallRule -DisplayName $rule -ErrorAction SilentlyContinue)) {
      New-NetFirewallRule -DisplayName $rule -Direction Inbound -Protocol TCP -LocalPort $port -Action Allow | Out-Null
    }
    Write-Host "방화벽: TCP $port 받기 허용"
  }
  Start-Sleep -Seconds 2
  $state = (Get-ScheduledTask -TaskName $taskName).State
  Write-Host "예약 작업 '$taskName' 등록, 지금 상태: $state (계정 $User)"
  if ($Console) {
    Write-Host "콘솔: 포트 $port · 계정 만들기: add-console-user.cmd <이름> · 멈추기: uninstall-autostart.cmd -Console"
  } else {
    Write-Host "확인: check-server.cmd   로그: $BB_LOG   멈추기: uninstall-autostart.cmd"
  }
} catch {
  Write-Host $_.Exception.Message -ForegroundColor Red
  exit 1
}
