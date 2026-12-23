<#
  Turn Windows auto-logon on (or off) for this VPS, so that after a reboot the desktop session —
  and with it Chrome, the bot and the agent — comes back without anyone opening RDP.

  YOU run this yourself in an elevated PowerShell; it asks for the password in the console (hidden input) and checks it before storing it.
  The password is stored the way Sysinternals Autologon does it: as the LSA secret
  "DefaultPassword" (encrypted, readable only by SYSTEM) — never in the registry in plain text,
  never in a file, never printed. Claude / scripts never see it.

  Trade-off: after a reboot the console session is logged on and unlocked on the VPS console
  (provider's web console / hypervisor). Change the password → run this again.

    .\set-autologon.ps1            # enable (prompts for the password)
    .\set-autologon.ps1 -Disable   # disable and wipe the stored secret
#>
param([switch]$Disable, [string]$UserName = $env:USERNAME, [string]$Domain = $env:COMPUTERNAME)

$ErrorActionPreference = 'Stop'
if (-not ([Security.Principal.WindowsPrincipal][Security.Principal.WindowsIdentity]::GetCurrent()).IsInRole(
        [Security.Principal.WindowsBuiltInRole]::Administrator)) { throw 'Run from an elevated PowerShell.' }

Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
public static class FsoiLsa {
  [StructLayout(LayoutKind.Sequential)] struct LSA_UNICODE_STRING { public ushort Length; public ushort MaximumLength; public IntPtr Buffer; }
  [StructLayout(LayoutKind.Sequential)] struct LSA_OBJECT_ATTRIBUTES { public int Length; public IntPtr RootDirectory; public IntPtr ObjectName; public uint Attributes; public IntPtr SecurityDescriptor; public IntPtr SecurityQualityOfService; }
  [DllImport("advapi32.dll")] static extern uint LsaOpenPolicy(IntPtr system, ref LSA_OBJECT_ATTRIBUTES attrs, uint access, out IntPtr handle);
  [DllImport("advapi32.dll")] static extern uint LsaStorePrivateData(IntPtr handle, ref LSA_UNICODE_STRING key, IntPtr data);
  [DllImport("advapi32.dll")] static extern uint LsaClose(IntPtr handle);
  [DllImport("advapi32.dll")] static extern int LsaNtStatusToWinError(uint status);
  static LSA_UNICODE_STRING Str(string s, out IntPtr mem) {
    mem = Marshal.StringToHGlobalUni(s);
    return new LSA_UNICODE_STRING { Buffer = mem, Length = (ushort)(s.Length * 2), MaximumLength = (ushort)((s.Length + 1) * 2) };
  }
  // value == null deletes the secret
  public static void Store(string name, IntPtr valuePtr, int valueChars) {
    var attrs = new LSA_OBJECT_ATTRIBUTES { Length = Marshal.SizeOf(typeof(LSA_OBJECT_ATTRIBUTES)) };
    IntPtr policy; uint st = LsaOpenPolicy(IntPtr.Zero, ref attrs, 0x00000020 /*POLICY_CREATE_SECRET*/, out policy);
    if (st != 0) throw new System.ComponentModel.Win32Exception(LsaNtStatusToWinError(st));
    IntPtr keyMem; var key = Str(name, out keyMem);
    IntPtr dataPtr = IntPtr.Zero;
    try {
      if (valuePtr != IntPtr.Zero) {
        var data = new LSA_UNICODE_STRING { Buffer = valuePtr, Length = (ushort)(valueChars * 2), MaximumLength = (ushort)(valueChars * 2) };
        dataPtr = Marshal.AllocHGlobal(Marshal.SizeOf(typeof(LSA_UNICODE_STRING)));
        Marshal.StructureToPtr(data, dataPtr, false);
      }
      st = LsaStorePrivateData(policy, ref key, dataPtr);
      if (st != 0) throw new System.ComponentModel.Win32Exception(LsaNtStatusToWinError(st));
    } finally {
      if (dataPtr != IntPtr.Zero) Marshal.FreeHGlobal(dataPtr);
      Marshal.FreeHGlobal(keyMem); LsaClose(policy);
    }
  }
}
'@

$wl = 'HKLM:\SOFTWARE\Microsoft\Windows NT\CurrentVersion\Winlogon'
Remove-ItemProperty -Path $wl -Name DefaultPassword -ErrorAction SilentlyContinue   # never keep a plain-text copy

if ($Disable) {
    Set-ItemProperty -Path $wl -Name AutoAdminLogon -Value '0'
    try { [FsoiLsa]::Store('DefaultPassword', [IntPtr]::Zero, 0) } catch { }
    'Auto-logon disabled; stored secret removed.'
    return
}

# Console prompt (hidden input). Get-Credential's dialog does not show in some terminals and then
# returns nothing at once.
"Auto-logon for $Domain\$UserName"
$pw = Read-Host -AsSecureString 'Windows password (hidden; Enter on empty = cancel)'
if (-not $pw -or $pw.Length -eq 0) { 'Cancelled.'; return }
$cred = New-Object System.Management.Automation.PSCredential("$Domain\$UserName", $pw)

# Check the password before storing it, so a typo can't leave a broken auto-logon.
Add-Type -AssemblyName System.DirectoryServices.AccountManagement
$ctxType = [System.DirectoryServices.AccountManagement.ContextType]::Machine
if ($Domain -ne $env:COMPUTERNAME) { $ctxType = [System.DirectoryServices.AccountManagement.ContextType]::Domain }
$ctx = New-Object System.DirectoryServices.AccountManagement.PrincipalContext($ctxType, $Domain)
try {
    $ok = $ctx.ValidateCredentials($UserName, $cred.GetNetworkCredential().Password)
} finally { $ctx.Dispose() }
if (-not $ok) { 'Wrong password - nothing changed. Run again.'; return }

$bstr = [Runtime.InteropServices.Marshal]::SecureStringToBSTR($cred.Password)
try {
    [FsoiLsa]::Store('DefaultPassword', $bstr, $cred.Password.Length)
} finally {
    [Runtime.InteropServices.Marshal]::ZeroFreeBSTR($bstr)
}
$user = $cred.UserName; if ($user -match '\\') { $Domain, $user = $user -split '\\', 2 }
Set-ItemProperty -Path $wl -Name AutoAdminLogon -Value '1'
Set-ItemProperty -Path $wl -Name DefaultUserName -Value $user
Set-ItemProperty -Path $wl -Name DefaultDomainName -Value $Domain
Remove-ItemProperty -Path $wl -Name AutoLogonCount -ErrorAction SilentlyContinue
"Auto-logon enabled for $Domain\$user. It takes effect at the next reboot."
