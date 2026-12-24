<#
  Install / update the First Step of Income agent on a Windows VPS (run as the desktop user).
  Thin wrapper around `python -m fsoi setup` (see README "Setup"):
  - pip installs the requirements;
  - clones the bid-bot and the capture bots from GitHub if missing (existing folders are used as they are);
  - writes %LOCALAPPDATA%\FirstStepOfIncome\agent.toml (or adds bot_path / missing [[capture]] blocks);
    the device token is NOT written - paste it yourself or set env FSOI_DEVICE_TOKEN;
  - registers the FSOI-* tasks via install-runtime.ps1 unless -NoTasks;
  - checks Chrome.
#>
param(
    [string]$RepoDir = (Split-Path $PSScriptRoot -Parent),
    [string]$Python = (Join-Path $env:LOCALAPPDATA 'Programs\Python\Python312\python.exe'),
    [string]$DeviceId = 'vps-1',
    [string]$HubUrl = '',
    [string[]]$Persons = @(),
    [string]$ChromeProfile = 'Profile 4',
    [switch]$Update,
    [switch]$ConsoleFallback,
    [switch]$NoTasks,
    [switch]$Check
)
$ErrorActionPreference = 'Stop'
if (-not (Test-Path $Python)) { throw "python not found: $Python" }
$a = @('-m', 'fsoi', 'setup', '--device-id', $DeviceId, '--chrome-profile', $ChromeProfile)
if ($HubUrl) { $a += @('--hub-url', $HubUrl) }
foreach ($p in $Persons) { $a += @('--person', $p) }
if ($Update) { $a += '--update' }
if ($ConsoleFallback) { $a += '--console-fallback' }
if ($NoTasks) { $a += '--no-tasks' }
if ($Check) { $a += '--check' }
Push-Location $RepoDir
try { & $Python @a; exit $LASTEXITCODE } finally { Pop-Location }
