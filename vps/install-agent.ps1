<#
  Install / update the First Step of Income agent on a Windows VPS (run as the desktop user).

  - pip installs the agent requirements into the user's Python;
  - writes %LOCALAPPDATA%\FirstStepOfIncome\agent.toml from a template if it does not exist yet
    (device id, hub URL, enabled persons, the four capture projects, [llm]); the device token is
    NOT written here — paste it yourself or set env FSOI_DEVICE_TOKEN;
  - creates <home>\people\ for the per-person facts files (local only, never in the repo);
  - registers FSOI-Chrome / FSOI-Agent via install-runtime.ps1 unless -NoTasks.
#>
param(
    [string]$RepoDir = (Split-Path $PSScriptRoot -Parent),
    [string]$Python = (Join-Path $env:LOCALAPPDATA 'Programs\Python\Python312\python.exe'),
    [string]$DeviceId = 'vps-1',
    [string]$HubUrl = '',
    [string[]]$Persons = @(),
    [switch]$NoTasks
)
$ErrorActionPreference = 'Stop'
if (-not (Test-Path $Python)) { throw "python not found: $Python" }
& $Python -m pip install --quiet --upgrade -r (Join-Path $RepoDir 'requirements.txt')
if ($LASTEXITCODE -ne 0) { throw 'pip install failed' }
'requirements installed'

$home2 = Join-Path $env:LOCALAPPDATA 'FirstStepOfIncome'
New-Item -ItemType Directory -Force (Join-Path $home2 'people') | Out-Null
$toml = Join-Path $home2 'agent.toml'
if (Test-Path $toml) {
    "agent.toml exists - left unchanged ($toml)"
} else {
    $p = ($Persons | ForEach-Object { '"' + $_ + '"' }) -join ', '
    $caps = foreach ($t in 'ai', 'de', 'fs', 'sf') {
        $d = "C:\brightstar-$t-job-capture"
        if (Test-Path $d) { "[[capture]]`nname = `"$t`"`ndir = '$d'`n" }
    }
    @"
# First Step of Income agent. Local only - never commit (holds the device token).
[agent]
device_id = "$DeviceId"
hub_url = "$HubUrl"            # ws://<hub tailscale ip>:8790/ws/agent ; empty = standalone
token = ""                     # from: python -m fsoi.hub add-device $DeviceId  (or env FSOI_DEVICE_TOKEN)
enabled_persons = [$p]         # bot person ids this device may read / drive
poll_seconds = 15
orchestrator_default = "observe"   # off | observe | drive
auto_load_extension = true

[llm]
provider = "follow-bot"        # follow-bot | openai | anthropic | codex | none  (keys only from env)

$($caps -join "`n")
"@ | Set-Content -Path $toml -Encoding utf8
    "agent.toml written: $toml (add the token)"
}
if (-not $NoTasks) { & (Join-Path $PSScriptRoot 'install-runtime.ps1') -RepoDir $RepoDir }
