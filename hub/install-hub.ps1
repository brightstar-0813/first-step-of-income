<#
  Install the First Step of Income control hub on the local PC (run as your user).

  - pip installs fastapi / uvicorn / websockets;
  - creates the admin key (%LOCALAPPDATA%\FirstStepOfIncome\hub-admin.key) on first serve;
  - registers logon task FSOI-Hub: python -m fsoi.hub serve --host <BindHost> --port <Port>.
  Bind to 127.0.0.1 (default) for local use only, or to this PC's Tailscale IP so VPS agents reach it.
  Open the UI: http://127.0.0.1:<Port>/  (from another device: add ?key=<admin key>).

  Hub on the VPS itself, reached by a public URL (no install on your PC):
    .\hub\install-hub.ps1 -RequireKey -Funnel
  -RequireKey: the admin key is needed for every request, also from this machine (a proxy makes outside
  requests look local). -Funnel: Tailscale Funnel publishes the hub at https://<machine>.<tailnet>.ts.net:<FunnelPort>/.
#>
param(
    [string]$RepoDir = (Split-Path $PSScriptRoot -Parent),
    [string]$Python = (Join-Path $env:LOCALAPPDATA 'Programs\Python\Python312\pythonw.exe'),
    [string]$BindHost = '127.0.0.1',
    [int]$Port = 8790,
    [switch]$RequireKey,
    [switch]$Funnel,
    [ValidateSet(443, 8443, 10000)][int]$FunnelPort = 8443
)
$ErrorActionPreference = 'Stop'
$py = $Python -replace 'pythonw\.exe$', 'python.exe'
if (-not (Test-Path $py)) { throw "python not found: $py" }
& $py -m pip install --quiet --upgrade -r (Join-Path $RepoDir 'requirements.txt')
if ($LASTEXITCODE -ne 0) { throw 'pip install failed' }
'requirements installed'

$user = "$env:USERDOMAIN\$env:USERNAME"
$a = New-ScheduledTaskAction -Execute $Python -Argument ("-m fsoi.hub serve --host $BindHost --port $Port" + $(if ($RequireKey -or $Funnel) { ' --require-key' } else { '' })) -WorkingDirectory $RepoDir
$t = New-ScheduledTaskTrigger -AtLogOn -User $user
$s = New-ScheduledTaskSettingsSet -MultipleInstances IgnoreNew -ExecutionTimeLimit ([TimeSpan]::Zero) `
    -RestartCount 3 -RestartInterval (New-TimeSpan -Minutes 1) -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries
$p = New-ScheduledTaskPrincipal -UserId $user -LogonType Interactive -RunLevel Limited
Register-ScheduledTask -TaskName 'FSOI-Hub' -Action $a -Trigger $t -Principal $p -Settings $s -Force | Out-Null
"FSOI-Hub: at logon, http://${BindHost}:$Port/"
'Register a device:  python -m fsoi.hub add-device vps-1   (prints its token once)'

if ($Funnel) {
    $ts = 'C:\Program Files\Tailscale\tailscale.exe'
    if (-not (Test-Path $ts)) { throw 'Tailscale not installed' }
    & $ts funnel --bg --https=$FunnelPort "http://127.0.0.1:$Port" | Out-Host
    $dns = ((& $ts status --json | Out-String | ConvertFrom-Json).Self.DNSName).TrimEnd('.')
    "Public URL: https://${dns}:$FunnelPort/?key=<admin key in $env:LOCALAPPDATA\FirstStepOfIncome\hub-admin.key>"
}
