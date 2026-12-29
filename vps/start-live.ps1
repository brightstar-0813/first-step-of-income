<#
  Start the FSOI programs in the Windows session that is really in use.

  Why: after a broken logoff an account can have two sessions, the live one and a dead one (state "Down").
  Task Scheduler then starts "run only when logged on" tasks in the dead one, where every program that needs a
  desktop ends at once (Python: "DLL load failed while importing _ctypes").

  What it does: finds the newest session of this user that has a desktop (explorer.exe) and starts each task in
  -Tasks that is not running there (Task Scheduler's own RunEx with a session id). Missing and disabled tasks are
  left alone, so disabling a task still keeps it off.

    powershell -NoProfile -ExecutionPolicy Bypass -File vps\start-live.ps1 [-Tasks FSOI-Agent]
    ... -Install    registers FSOI-LiveStart (every 5 min and at startup, no desktop needed) and takes the 5-minute
                    trigger off FSOI-Agent, which it replaces. Nothing running is stopped.
#>
param(
    [string]$Tasks = 'FSOI-Hub,FSOI-Agent',
    [switch]$Install
)
$ErrorActionPreference = 'Stop'

if ($Install) {
    $ps = "$env:WINDIR\System32\WindowsPowerShell\v1.0\powershell.exe"
    $a = New-ScheduledTaskAction -Execute $ps -Argument "-NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File `"$PSCommandPath`""
    $every = New-ScheduledTaskTrigger -Once -At (Get-Date).AddMinutes(1) -RepetitionInterval (New-TimeSpan -Minutes 5)
    $s = New-ScheduledTaskSettingsSet -MultipleInstances IgnoreNew -ExecutionTimeLimit (New-TimeSpan -Minutes 3) `
        -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -StartWhenAvailable
    # S4U: runs as this user outside every desktop session, no password stored
    $p = New-ScheduledTaskPrincipal -UserId "$env:USERDOMAIN\$env:USERNAME" -LogonType S4U -RunLevel Limited
    Register-ScheduledTask -TaskName 'FSOI-LiveStart' -Action $a -Trigger @((New-ScheduledTaskTrigger -AtStartup), $every) -Principal $p -Settings $s `
        -Description 'First Step of Income: keeps the hub and the agent running in the live Windows session' -Force | Out-Null
    'FSOI-LiveStart: startup + every 5 min'
    $agent = Get-ScheduledTask -TaskName 'FSOI-Agent' -ErrorAction SilentlyContinue
    if ($agent) {
        $keep = @($agent.Triggers | Where-Object { $_.CimClass.CimClassName -ne 'MSFT_TaskTimeTrigger' })
        if ($keep.Count -and $keep.Count -lt @($agent.Triggers).Count) {
            Set-ScheduledTask -TaskName 'FSOI-Agent' -Trigger $keep | Out-Null
            'FSOI-Agent: its 5-minute trigger is replaced by FSOI-LiveStart'
        }
    }
    exit 0
}

$me = [Security.Principal.WindowsIdentity]::GetCurrent().User.Value
$desk = Get-CimInstance Win32_Process -Filter "Name='explorer.exe'" | Where-Object {
    (Invoke-CimMethod -InputObject $_ -MethodName GetOwnerSid -ErrorAction SilentlyContinue).Sid -eq $me
} | Sort-Object CreationDate -Descending | Select-Object -First 1
if (-not $desk) { 'no live session: nobody is logged on'; exit 2 }
$session = [int]$desk.SessionId

$svc = New-Object -ComObject Schedule.Service
$svc.Connect()
$root = $svc.GetFolder('\')
$bad = 0
foreach ($name in ($Tasks -split ',' | ForEach-Object { $_.Trim() } | Where-Object { $_ })) {
    try { $t = $root.GetTask($name) } catch { "${name}: not registered"; continue }
    if (-not $t.Enabled) { "${name}: disabled, left off"; continue }
    if ($t.State -eq 4) { "${name}: already running"; continue }
    try { $null = $t.RunEx($null, 4, $session, $null); "${name}: started in session $session" }      # 4 = TASK_RUN_USE_SESSION_ID
    catch { "${name}: $($_.Exception.Message)"; $bad = 1 }
}
exit $bad
