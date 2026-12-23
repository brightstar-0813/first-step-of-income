<#
  Phase 2 — keep a Windows VPS working with no RDP session. Run once, elevated, as the desktop user.

  - power: display never turns off, no sleep; screen saver off (a locked / blanked desktop
    throttles Chrome);
  - BidBotSessionWatch (apply-control): adds a 5-minute repeat trigger so the RDP-disconnect
    keeper (tscon -> console) is restarted if it ever stops; it is single-instance by mutex;
  - FSOI-Chrome: at logon, start Chrome with anti-throttle flags + the bot window (if not running);
  - FSOI-Agent: at logon and every 5 min (single instance), the First Step of Income agent.
  Auto-logon after reboot is separate: set-autologon.ps1 (you enter the password yourself).
#>
param(
    [string]$RepoDir = (Split-Path $PSScriptRoot -Parent),
    [string]$Python = (Join-Path $env:LOCALAPPDATA 'Programs\Python\Python312\pythonw.exe'),
    [string]$ChromeProfile = 'Profile 4',
    [string]$SessionWatchTask = 'BidBotSessionWatch'
)
$ErrorActionPreference = 'Stop'
$user = "$env:USERDOMAIN\$env:USERNAME"

# power / screen
powercfg /change monitor-timeout-ac 0 | Out-Null
powercfg /change standby-timeout-ac 0 | Out-Null
Set-ItemProperty 'HKCU:\Control Panel\Desktop' -Name ScreenSaveActive -Value '0'
'power: display + sleep never; screen saver off'

function New-Repeat { New-ScheduledTaskTrigger -Once -At (Get-Date).AddMinutes(1) -RepetitionInterval (New-TimeSpan -Minutes 5) }
$logon = New-ScheduledTaskTrigger -AtLogOn -User $user
$settings = New-ScheduledTaskSettingsSet -MultipleInstances IgnoreNew -ExecutionTimeLimit ([TimeSpan]::Zero) `
    -RestartCount 3 -RestartInterval (New-TimeSpan -Minutes 1) -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -StartWhenAvailable

# session keeper
if (Get-ScheduledTask -TaskName $SessionWatchTask -ErrorAction SilentlyContinue) {
    Set-ScheduledTask -TaskName $SessionWatchTask -Trigger @($logon, (New-Repeat)) -Settings $settings | Out-Null
    "${SessionWatchTask}: logon + every 5 min"
} else {
    "WARNING: $SessionWatchTask not found - install it with apply-control scripts\install-session-watch.ps1 -ConsoleFallback"
}

# Chrome
$ps = "$env:WINDIR\System32\WindowsPowerShell\v1.0\powershell.exe"
$a = New-ScheduledTaskAction -Execute $ps -Argument ("-NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File `"{0}`" -ProfileDir `"{1}`"" -f (Join-Path $PSScriptRoot 'start-chrome.ps1'), $ChromeProfile)
$p = New-ScheduledTaskPrincipal -UserId $user -LogonType Interactive -RunLevel Limited
Register-ScheduledTask -TaskName 'FSOI-Chrome' -Action $a -Trigger $logon -Principal $p -Settings $settings -Force | Out-Null
"FSOI-Chrome: at logon ($ChromeProfile)"

# agent
if (-not (Test-Path $Python)) { throw "pythonw not found: $Python" }
$a = New-ScheduledTaskAction -Execute $Python -Argument '-m fsoi.agent --log-file' -WorkingDirectory $RepoDir
Register-ScheduledTask -TaskName 'FSOI-Agent' -Action $a -Trigger @($logon, (New-Repeat)) -Principal $p -Settings $settings -Force | Out-Null
'FSOI-Agent: logon + every 5 min'
