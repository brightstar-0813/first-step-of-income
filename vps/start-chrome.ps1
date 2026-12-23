<#
  Logon task: make sure the user's Chrome runs, with the bot window of the given profile open.
  If Chrome is not running it is started with the anti-throttling flags, so bot windows and the
  ChatGPT tab keep working while nobody watches the screen. A Chrome that is already running is
  never restarted (the user's tabs and an active batch stay untouched) — only logged.
#>
param(
    [string]$ProfileDir = 'Profile 4',
    [string]$ExtensionId = 'jkhoiaahamddiojkmhhpnnjnkdjiiigj',
    [int]$DelaySec = 20
)
$chrome = 'C:\Program Files\Google\Chrome\Application\chrome.exe'
$log = Join-Path $env:LOCALAPPDATA 'FirstStepOfIncome\runtime.log'
New-Item -ItemType Directory -Force (Split-Path $log) | Out-Null
function Log([string]$t) { Add-Content -LiteralPath $log -Value ("{0}  chrome: {1}" -f (Get-Date -Format 'yyyy-MM-dd HH:mm:ss'), $t) -Encoding utf8 }

$flags = @('--disable-background-timer-throttling', '--disable-renderer-backgrounding',
           '--disable-backgrounding-occluded-windows')
Start-Sleep -Seconds $DelaySec
$main = Get-CimInstance Win32_Process -Filter "Name='chrome.exe'" | Where-Object { $_.CommandLine -notmatch '--type=' } | Select-Object -First 1
$url = "chrome-extension://$ExtensionId/popup.html?ctx=window"
if ($main) {
    $has = ($flags | Where-Object { $main.CommandLine -notmatch [regex]::Escape($_) }).Count -eq 0
    Log ("already running (pid {0}, anti-throttle flags {1})" -f $main.ProcessId, $(if ($has) { 'on' } else { 'MISSING - restart Chrome via this script when the batch is idle' }))
} else {
    Start-Process $chrome -ArgumentList ($flags + @("--profile-directory=`"$ProfileDir`"", $url))
    Log "started with flags, profile $ProfileDir"
}
