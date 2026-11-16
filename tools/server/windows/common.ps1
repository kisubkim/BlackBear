# 서버 스크립트가 함께 쓰는 부분: 설정 읽기, Node.js 찾기, 서버 실행 인자.
$ErrorActionPreference = 'Stop'
$KitDir = Split-Path -Parent $PSScriptRoot
. (Join-Path $PSScriptRoot 'settings.ps1')

function Find-Node {
  if ($BB_NODE -and (Test-Path -LiteralPath $BB_NODE)) { return $BB_NODE }
  $onPath = Get-Command node.exe -ErrorAction SilentlyContinue
  if ($onPath) { return $onPath.Source }
  foreach ($dir in @((Join-Path $env:ProgramFiles 'Blackbear'), (Join-Path $env:LOCALAPPDATA 'Programs\Blackbear'))) {
    $candidate = Join-Path $dir 'node\node.exe'
    if (Test-Path -LiteralPath $candidate) { return $candidate }
  }
  throw 'Node.js를 찾지 못했습니다. 흑곰을 설치하거나(node.exe가 함께 들어 있음) settings.ps1의 $BB_NODE에 node.exe 경로를 적으세요.'
}

function Ensure-Folders {
  foreach ($dir in @($BB_ROOT, (Join-Path $BB_ROOT 'mirror'), (Join-Path $BB_ROOT 'policy'))) {
    if (-not (Test-Path -LiteralPath $dir)) { New-Item -ItemType Directory -Force -Path $dir | Out-Null }
  }
  if ($BB_LOG) {
    $logDir = Split-Path -Parent $BB_LOG
    if ($logDir -and -not (Test-Path -LiteralPath $logDir)) { New-Item -ItemType Directory -Force -Path $logDir | Out-Null }
  }
}

# serve.mjs 인자. HTTPS 파일이 지정됐으면 있는지 먼저 확인합니다.
function Server-Arguments {
  $serve = Join-Path $KitDir 'serve.mjs'
  $list = @($serve, '--root', $BB_ROOT, '--port', "$BB_PORT", '--host', $BB_HOST, '--prefix', $BB_PREFIX)
  if ($BB_LOG) { $list += @('--log', $BB_LOG) }
  if ($BB_PFX) {
    if (-not (Test-Path -LiteralPath $BB_PFX)) { throw "PFX 파일이 없습니다: $BB_PFX" }
    $list += @('--pfx', $BB_PFX, '--passphrase-env', $BB_PFX_PASSWORD_ENV)
  } elseif ($BB_CERT -or $BB_KEY) {
    foreach ($f in @($BB_CERT, $BB_KEY)) { if (-not (Test-Path -LiteralPath $f)) { throw "인증서 파일이 없습니다: $f" } }
    $list += @('--cert', $BB_CERT, '--key', $BB_KEY)
  }
  return $list
}

# 다른 스크립트에 따옴표를 붙여 넘길 때 씁니다(예약 작업 인자).
function Quote-Arguments([string[]]$list) {
  ($list | ForEach-Object { if ($_ -match '[\s"]') { '"' + ($_ -replace '"', '\"') + '"' } else { $_ } }) -join ' '
}
