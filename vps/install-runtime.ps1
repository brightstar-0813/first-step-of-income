<#
  Keep a Windows VPS working with no RDP session. Run once as the desktop user (elevated when you
  pass -ConsoleFallback). `python -m fsoi setup` runs this for you.

  - power: display never turns off, no sleep; screen saver off (a locked / blanked desktop
    throttles Chrome);
  - FSOI-AllowRemoteDebugging: at logon and every 5 min (single instance), clicks "Allow" on Chrome's
    "Allow remote debugging?" prompt so the agent can attach (allow-remote-debugging.ps1 -Watch);
  - FSOI-SessionWatch: at logon and every 5 min, logs RDP disconnects; with -ConsoleFallback it moves a
    disconnected session to the console (tscon) so Chrome keeps drawing. -ConsoleFallback is YOUR
    decision: it runs the task elevated and creates the opt-in file allow-console-fallback;
  - FSOI-Chrome: at logon, start Chrome with anti-throttle flags (if not running);
  - FSOI-Agent: at logon, the First Step of Income agent (single instance);
  - FSOI-LiveStart: every 5 min, starts the agent and the hub in the live session if they are not running
    (start-live.ps1).
  Older BidBot* watcher tasks (if any) are left as they are; they share the mutex with the FSOI ones,
  so only one watcher of each kind runs.
  Auto-logon after reboot is separate: set-autologon.ps1 (you enter the password yourself).
#>
param(
    [string]$RepoDir = (Split-Path $PSScriptRoot -Parent),
    [string]$Python = (Join-Path $env:LOCALAPPDATA 'Programs\Python\Python312\pythonw.exe'),
    [string]$ChromeProfile = 'Profile 4',
    [switch]$ConsoleFallback,
    [switch]$NoChrome
)
$ErrorActionPreference = 'Stop'
$user = "$env:USERDOMAIN\$env:USERNAME"
$home2 = Join-Path $env:LOCALAPPDATA 'FirstStepOfIncome'
New-Item -ItemType Directory -Force $home2 | Out-Null

# power / screen
powercfg /change monitor-timeout-ac 0 | Out-Null
powercfg /change standby-timeout-ac 0 | Out-Null
Set-ItemProperty 'HKCU:\Control Panel\Desktop' -Name ScreenSaveActive -Value '0'
'power: display + sleep never; screen saver off'

function New-Repeat { New-ScheduledTaskTrigger -Once -At (Get-Date).AddMinutes(1) -RepetitionInterval (New-TimeSpan -Minutes 5) }
$logon = New-ScheduledTaskTrigger -AtLogOn -User $user
$settings = New-ScheduledTaskSettingsSet -MultipleInstances IgnoreNew -ExecutionTimeLimit ([TimeSpan]::Zero) `
    -RestartCount 3 -RestartInterval (New-TimeSpan -Minutes 1) -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -StartWhenAvailable
$limited = New-ScheduledTaskPrincipal -UserId $user -LogonType Interactive -RunLevel Limited
$ps = "$env:WINDIR\System32\WindowsPowerShell\v1.0\powershell.exe"
function PsArgs([string]$script, [string]$extra = '') {
    ("-NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File `"{0}`" {1}" -f (Join-Path $PSScriptRoot $script), $extra).Trim()
}

# Allow remote debugging
$a = New-ScheduledTaskAction -Execute $ps -Argument (PsArgs 'allow-remote-debugging.ps1' '-Watch')
Register-ScheduledTask -TaskName 'FSOI-AllowRemoteDebugging' -Action $a -Trigger @($logon, (New-Repeat)) -Principal $limited -Settings $settings `
    -Description 'First Step of Income: clicks Allow on Chrome''s "Allow remote debugging?" prompt' -Force | Out-Null
Start-ScheduledTask -TaskName 'FSOI-AllowRemoteDebugging'
'FSOI-AllowRemoteDebugging: logon + every 5 min'

# session keeper
$extra = ''
$principal = $limited
if ($ConsoleFallback) {
    $extra = '-ConsoleFallback'
    $principal = New-ScheduledTaskPrincipal -UserId $user -LogonType Interactive -RunLevel Highest
    New-Item -ItemType File -Force (Join-Path $home2 'allow-console-fallback') | Out-Null
}
$a = New-ScheduledTaskAction -Execute $ps -Argument (PsArgs 'session-watch.ps1' $extra)
Register-ScheduledTask -TaskName 'FSOI-SessionWatch' -Action $a -Trigger @($logon, (New-Repeat)) -Principal $principal -Settings $settings `
    -Description 'First Step of Income: logs RDP disconnects (optional console fallback)' -Force | Out-Null
Start-ScheduledTask -TaskName 'FSOI-SessionWatch'
"FSOI-SessionWatch: logon + every 5 min (console fallback $(if ($ConsoleFallback) { 'ON' } else { 'off' }))"

# Chrome
if (-not $NoChrome) {
    $a = New-ScheduledTaskAction -Execute $ps -Argument (PsArgs 'start-chrome.ps1' ("-ProfileDir `"{0}`"" -f $ChromeProfile))
    Register-ScheduledTask -TaskName 'FSOI-Chrome' -Action $a -Trigger $logon -Principal $limited -Settings $settings -Force | Out-Null
    "FSOI-Chrome: at logon ($ChromeProfile)"
}

# agent
if (-not (Test-Path $Python)) { throw "pythonw not found: $Python" }
$a = New-ScheduledTaskAction -Execute $Python -Argument '-m fsoi.agent --log-file' -WorkingDirectory $RepoDir
Register-ScheduledTask -TaskName 'FSOI-Agent' -Action $a -Trigger $logon -Principal $limited -Settings $settings -Force | Out-Null
'FSOI-Agent: at logon'
& (Join-Path $PSScriptRoot 'start-live.ps1') -Install

foreach ($old in 'BidBotAllowRemoteDebugging', 'BidBotSessionWatch') {
    if (Get-ScheduledTask -TaskName $old -ErrorAction SilentlyContinue) { "note: older task $old kept (shares the mutex; only one watcher runs)" }
}
