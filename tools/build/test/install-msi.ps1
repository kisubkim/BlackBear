# Copyright (c) 2026 Kisub Kim. All Rights Reserved.
# MSI scenario (ADR 0014). Run in an ADMINISTRATOR PowerShell on a test PC or VM:
#   powershell -ExecutionPolicy Bypass -File install-msi.ps1 <Blackbear-x.y.z-x64.msi>
# Installs silently with a test policy, checks the program, PATH, "bb", the policy
# folder rights ("managed"), then uninstalls. The policy folder is kept by design;
# this script removes the test policy at the end.

param([Parameter(Mandatory = $true)][string]$Msi)
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [Text.Encoding]::UTF8
function Fail($m) { Write-Host "FAIL: $m" -ForegroundColor Red; exit 1 }

$principal = New-Object Security.Principal.WindowsPrincipal([Security.Principal.WindowsIdentity]::GetCurrent())
if (-not $principal.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)) { Fail '관리자 권한으로 실행하세요' }
$policyDir = Join-Path $env:ProgramData 'Blackbear'
if (Test-Path (Join-Path $policyDir 'policy.json')) { Fail "이미 정책이 있습니다: $policyDir (테스트 PC에서 실행하세요)" }

$src = Join-Path ([IO.Path]::GetTempPath()) ('bb-msi-policy-' + [Guid]::NewGuid().ToString('N').Substring(0, 6))
New-Item -ItemType Directory $src | Out-Null
Set-Content -Encoding ascii (Join-Path $src 'policy.json') '{"schemaVersion":3,"modelProfiles":{"*":{}}}'
$app = Join-Path $env:ProgramFiles 'Blackbear'

# 1. Install
$p = Start-Process msiexec.exe -ArgumentList @('/i', $Msi, '/qn', "POLICYDIR=$src\") -Wait -PassThru
if ($p.ExitCode -ne 0) { Fail "msiexec /i exit $($p.ExitCode)" }
if (-not (Test-Path (Join-Path $app 'blackbear.mjs'))) { Fail 'program not installed' }
$machinePath = [Environment]::GetEnvironmentVariable('Path', 'Machine')
if (($machinePath -split ';') -notcontains "$app\") { Fail 'system PATH missing Blackbear' }
if (-not (Test-Path (Join-Path $policyDir 'policy.json'))) { Fail 'policy not copied' }
Write-Host 'ok install'

# 2. Run as installed; the policy must be "managed".
$doctor = (& (Join-Path $app 'blackbear.cmd') doctor 2>&1) -join "`n"
if ($doctor -notmatch '정책 위치 권한\s+관리형') { Write-Host $doctor; Fail 'policy not managed' }
$v = & (Join-Path $app 'bb\bb.cmd') --version
if ($v -notmatch '^\d+\.\d+\.\d+$') { Fail "bb: $v" }
Write-Host 'ok doctor (managed policy), bb'

# 3. Uninstall: program and PATH entries go, the policy folder stays.
$p = Start-Process msiexec.exe -ArgumentList @('/x', $Msi, '/qn') -Wait -PassThru
if ($p.ExitCode -ne 0) { Fail "msiexec /x exit $($p.ExitCode)" }
if (Test-Path (Join-Path $app 'blackbear.mjs')) { Fail 'program left' }
$machinePath = [Environment]::GetEnvironmentVariable('Path', 'Machine')
if (($machinePath -split ';') -contains "$app\") { Fail 'PATH entry left' }
if (-not (Test-Path (Join-Path $policyDir 'policy.json'))) { Fail 'policy removed on uninstall' }
Write-Host 'ok uninstall (policy kept)'

Remove-Item -Force (Join-Path $policyDir 'policy.json')
Remove-Item -Recurse -Force $src
Write-Host 'PASS' -ForegroundColor Green
