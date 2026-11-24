# Copyright (c) 2026 Kisub Kim. All Rights Reserved.
# Run by the per-user MSI (ADR 0032) before it installs, only when a PC-wide
# Blackbear (C:\Program Files\Blackbear, MSI 0.9.3 or older) is on the PC: that
# one is in the system PATH and would keep running instead of the new one.
# Asks, then removes it with administrator approval. The company policy in
# C:\ProgramData\Blackbear and the user settings stay. Always exits 0: the MSI
# checks again afterwards and stops if the old installation is still there.
# tools/build/msi.mjs passes this script to the MSI as an encoded command.

$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Windows.Forms
$entry = Get-ItemProperty 'HKLM:\SOFTWARE\Microsoft\Windows\CurrentVersion\Uninstall\*' -ErrorAction SilentlyContinue |
  Where-Object { $_.DisplayName -eq 'Blackbear' -and $_.PSChildName -match '^\{[0-9A-Fa-f-]+\}$' } |
  Select-Object -First 1
if (-not $entry) { exit 0 }
$text = "이 PC에는 예전 방식의 PC 전체 설치(C:\Program Files\Blackbear)가 있습니다.`n`n" +
  "설치 위치를 하나로 맞추려고 먼저 지웁니다. 회사 정책과 설정은 그대로 남습니다.`n" +
  "다음에 뜨는 Windows 승인 창에서 '예'를 누르세요."
$answer = [Windows.Forms.MessageBox]::Show($text, 'Blackbear 설치', 'OKCancel', 'Information')
if ($answer -ne 'OK') { exit 0 }
try {
  Start-Process msiexec.exe -ArgumentList "/x $($entry.PSChildName) /qb /norestart" -Verb RunAs -Wait | Out-Null
} catch {
  # Approval refused: the MSI's own check stops the install with a message.
}
exit 0
