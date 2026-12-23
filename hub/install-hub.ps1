<#
  Install the First Step of Income control hub on the local PC (run as your user).

  - pip installs fastapi / uvicorn / websockets;
  - creates the admin key (%LOCALAPPDATA%\FirstStepOfIncome\hub-admin.key) on first serve;
  - registers logon task FSOI-Hub: python -m fsoi.hub serve --host <BindHost> --port <Port>.
  Bind to 127.0.0.1 (default) for local use only, or to this PC's Tailscale IP so VPS agents reach it.
  Open the UI: http://127.0.0.1:<Port>/  (from another device: add ?key=<admin key>).
#>
param(
    [string]$RepoDir = (Split-Path $PSScriptRoot -Parent),
    [string]$Python = (Join-Path $env:LOCALAPPDATA 'Programs\Python\Python312\pythonw.exe'),
    [string]$BindHost = '127.0.0.1',
    [int]$Port = 8790
)
$ErrorActionPreference = 'Stop'
$py = $Python -replace 'pythonw\.exe$', 'python.exe'
if (-not (Test-Path $py)) { throw "python not found: $py" }
& $py -m pip install --quiet --upgrade -r (Join-Path $RepoDir 'requirements.txt')
if ($LASTEXITCODE -ne 0) { throw 'pip install failed' }
'requirements installed'

$user = "$env:USERDOMAIN\$env:USERNAME"
$a = New-ScheduledTaskAction -Execute $Python -Argument "-m fsoi.hub serve --host $BindHost --port $Port" -WorkingDirectory $RepoDir
$t = New-ScheduledTaskTrigger -AtLogOn -User $user
$s = New-ScheduledTaskSettingsSet -MultipleInstances IgnoreNew -ExecutionTimeLimit ([TimeSpan]::Zero) `
    -RestartCount 3 -RestartInterval (New-TimeSpan -Minutes 1) -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries
$p = New-ScheduledTaskPrincipal -UserId $user -LogonType Interactive -RunLevel Limited
Register-ScheduledTask -TaskName 'FSOI-Hub' -Action $a -Trigger $t -Principal $p -Settings $s -Force | Out-Null
"FSOI-Hub: at logon, http://${BindHost}:$Port/"
'Register a device:  python -m fsoi.hub add-device vps-1   (prints its token once)'
