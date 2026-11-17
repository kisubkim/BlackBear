# 운영 콘솔의 관리자 계정을 만들거나 암호를 바꿉니다. 지우기·목록은 -Remove, -List.
#   add-console-user.cmd <이름>            암호를 두 번 묻습니다(12자 이상)
#   add-console-user.cmd <이름> -Remove
#   add-console-user.cmd -List
# 계정은 BB_CONSOLE_DATA\users.json 에 scrypt 해시로만 저장됩니다. 콘솔을 다시 시작하지 않아도 됩니다.
param([Parameter(Position = 0)][string]$Name = '', [switch]$Remove, [switch]$List)
. (Join-Path $PSScriptRoot 'common.ps1')
try {
  $node = Find-Node
  $script = Join-Path $KitDir 'console\console.mjs'
  if ($List) { & $node $script user list --data $BB_CONSOLE_DATA; exit $LASTEXITCODE }
  if (-not $Name) { throw '계정 이름을 주세요: add-console-user.cmd <이름>' }
  if ($Remove) { & $node $script user remove $Name --data $BB_CONSOLE_DATA; exit $LASTEXITCODE }
  $first = Read-Host -AsSecureString '암호(12자 이상)'
  $second = Read-Host -AsSecureString '암호 다시'
  $plain = { param($s) [Runtime.InteropServices.Marshal]::PtrToStringBSTR([Runtime.InteropServices.Marshal]::SecureStringToBSTR($s)) }
  $password = & $plain $first
  if ($password -ne (& $plain $second)) { throw '두 암호가 다릅니다.' }
  # Passed to node in its environment only, for this one command.
  $env:BB_CONSOLE_PASSWORD = $password
  try {
    & $node $script user add $Name --data $BB_CONSOLE_DATA
  } finally {
    Remove-Item Env:BB_CONSOLE_PASSWORD -ErrorAction SilentlyContinue
    $password = $null
  }
  exit $LASTEXITCODE
} catch {
  Write-Host $_.Exception.Message -ForegroundColor Red
  exit 1
}
