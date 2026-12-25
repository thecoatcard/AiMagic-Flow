# This reviewed loader is passed as exact in-memory bytes to the signed
# system Windows PowerShell via normal owner UAC. No elevated -File invocation.
param([Parameter(Mandatory=$true)][string]$OwnerSid,[Parameter(Mandatory=$true)][string]$SourceDir)
Set-StrictMode -Version Latest
$ErrorActionPreference='Stop'
$PSModuleAutoLoadingPreference='None'
$SystemPS='C:\Windows\System32\WindowsPowerShell\v1.0\powershell.exe'
$ScriptSha='5F139A063CDA2E48829163D11054B2BDD58D97428E74562FAB20B07B4CCDC060'
$PowerShellSha='95CE2ACBC6CD9D7F4A22759D39A8D40FC2A53CEEECF068EF856849F0D2076961'
$PowerShellCert='E984867EEB6C36DF23AC5D84AF2C0CF8553D7E6BD5AF63F8CCB02DE97841F07A'
if(-not [Environment]::Is64BitProcess -or [Diagnostics.Process]::GetCurrentProcess().MainModule.FileName -ine $SystemPS -or $PSVersionTable.PSVersion.Major -ne 5){throw 'Exact trusted system Windows PowerShell required'}
if($OwnerSid -cnotmatch '^S-1-(?:[0-9]+-)+[0-9]+$' -or [Security.Principal.WindowsIdentity]::GetCurrent().User.Value -cne $OwnerSid){throw 'Exact owner Windows SID required'}
$principal=[Security.Principal.WindowsPrincipal]::new([Security.Principal.WindowsIdentity]::GetCurrent())
if(-not $principal.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)){throw 'Manual owner UAC approval required'}
# Scrub inherited variables before module loading or compilation.
$environment=[Environment]::GetEnvironmentVariables('Process')
foreach($name in @($environment.Keys)){[Environment]::SetEnvironmentVariable([string]$name,$null,'Process')}
[Environment]::SetEnvironmentVariable('SystemRoot','C:\Windows','Process')
[Environment]::SetEnvironmentVariable('WINDIR','C:\Windows','Process')
[Environment]::SetEnvironmentVariable('SystemDrive','C:','Process')
[Environment]::SetEnvironmentVariable('COMSPEC','C:\Windows\System32\cmd.exe','Process')
[Environment]::SetEnvironmentVariable('PATH','C:\Windows\System32;C:\Windows','Process')
[Environment]::SetEnvironmentVariable('PATHEXT','.EXE;.COM','Process')
[Environment]::SetEnvironmentVariable('ProgramFiles','C:\Program Files','Process')
[Environment]::SetEnvironmentVariable('ProgramData','C:\ProgramData','Process')
[Environment]::SetEnvironmentVariable('PSModulePath','C:\Windows\System32\WindowsPowerShell\v1.0\Modules','Process')
[Environment]::CurrentDirectory='C:\Windows\System32'
function Sha([byte[]]$Bytes){$h=[Security.Cryptography.SHA256]::Create();try{return ([BitConverter]::ToString($h.ComputeHash($Bytes))).Replace('-','')}finally{$h.Dispose()}}
if((Sha ([IO.File]::ReadAllBytes($SystemPS))) -cne $PowerShellSha){throw 'System PowerShell bytes differ'}
$scriptPath=[IO.Path]::Combine($SourceDir,'test17-protected-authority.ps1')
if(([IO.FileInfo]::new($scriptPath)).Length -gt 65536){throw 'Reviewed bootstrap size invalid'}
$bytes=[IO.File]::ReadAllBytes($scriptPath)
if($bytes.Length -gt 65536 -or (Sha $bytes) -cne $ScriptSha){throw 'Exact reviewed bootstrap hash mismatch'}
$source=([Text.UTF8Encoding]::new($false,$true)).GetString($bytes).TrimStart([char]0xFEFF)
# The system module paths are absolute; no user module resolution.
foreach($name in @('Microsoft.PowerShell.Management','Microsoft.PowerShell.Utility','Microsoft.PowerShell.Security')){
 Import-Module -Name ('C:\Windows\System32\WindowsPowerShell\v1.0\Modules\'+$name+'\'+$name+'.psd1') -ErrorAction Stop
}
Set-Location -LiteralPath 'C:\Windows\System32'
$sig=Get-AuthenticodeSignature -LiteralPath $SystemPS
if($sig.Status -ne 'Valid' -or $null -eq $sig.SignerCertificate -or (Sha $sig.SignerCertificate.RawData) -cne $PowerShellCert){throw 'System PowerShell publisher differs'}
if([Environment]::GetFolderPath('ProgramFiles') -cne 'C:\Program Files' -or ([IO.File]::GetAttributes('C:\Program Files') -band [IO.FileAttributes]::ReparsePoint)){throw 'Protected temporary parent differs'}
$parentAcl=Get-Acl -LiteralPath 'C:\Program Files'
if($parentAcl.GetOwner([Security.Principal.SecurityIdentifier]).Value -cne 'S-1-5-80-956008885-3418522649-1831038044-1853292631-2271478464' -or -not $parentAcl.AreAccessRulesProtected -or (Sha ([Text.Encoding]::UTF8.GetBytes($parentAcl.Sddl))) -cne '76DF4D7BFFD291B13D653FDDA9EC51E51B101B1E2964D023F2F2CE023557724B'){throw 'Protected temporary parent ACL differs'}
# Atomic initial protected DACL. No ordinary-owner writable compiler TEMP.
$temp='C:\Program Files\AiMagicFlow-Test17-Bootstrap-'+[Guid]::NewGuid().ToString('N')
if([IO.Directory]::Exists($temp) -or [IO.File]::Exists($temp)){throw 'Unexpected bootstrap temp collision'}
$security=[Security.AccessControl.DirectorySecurity]::new()
$security.SetOwner([Security.Principal.SecurityIdentifier]::new('S-1-5-32-544'))
$security.SetAccessRuleProtection($true,$false)
foreach($sid in @('S-1-5-18','S-1-5-32-544')){
 $security.AddAccessRule([Security.AccessControl.FileSystemAccessRule]::new([Security.Principal.SecurityIdentifier]::new($sid),[Security.AccessControl.FileSystemRights]::FullControl,[Security.AccessControl.InheritanceFlags]'ContainerInherit,ObjectInherit',[Security.AccessControl.PropagationFlags]::None,[Security.AccessControl.AccessControlType]::Allow))
}
$null=[IO.Directory]::CreateDirectory($temp,$security)
try{
 $acl=Get-Acl -LiteralPath $temp
 $rules=@($acl.GetAccessRules($true,$true,[Security.Principal.SecurityIdentifier]))
 if($acl.GetOwner([Security.Principal.SecurityIdentifier]).Value -cne 'S-1-5-32-544' -or -not $acl.AreAccessRulesProtected -or $rules.Count -ne 2 -or ([IO.File]::GetAttributes($temp) -band [IO.FileAttributes]::ReparsePoint)){throw 'Protected bootstrap temp ACL mismatch'}
 foreach($sid in @('S-1-5-18','S-1-5-32-544')){$m=@($rules|Where-Object {$_.IdentityReference.Value -ceq $sid});if($m.Count -ne 1 -or $m[0].IsInherited -or $m[0].AccessControlType -ne 'Allow' -or $m[0].FileSystemRights -ne [Security.AccessControl.FileSystemRights]::FullControl){throw 'Protected bootstrap temp rule mismatch'}}
 [Environment]::SetEnvironmentVariable('TEMP',$temp,'Process')
 [Environment]::SetEnvironmentVariable('TMP',$temp,'Process')
 # Same exact checked script bytes, not a second read or -File.
 & ([ScriptBlock]::Create($source)) -Mode ResumeEmpty -OwnerSid $OwnerSid -SourceDir $SourceDir
}finally{
 [Environment]::SetEnvironmentVariable('TEMP',$null,'Process')
 [Environment]::SetEnvironmentVariable('TMP',$null,'Process')
 # Never recursively remove compiler files or any unexpected contents.
 if($temp -cmatch '^C:\\Program Files\\AiMagicFlow-Test17-Bootstrap-[0-9a-f]{32}$' -and [IO.Directory]::Exists($temp) -and -not ([IO.File]::GetAttributes($temp) -band [IO.FileAttributes]::ReparsePoint)){
  if([IO.Directory]::GetFileSystemEntries($temp).Length -eq 0){[IO.Directory]::Delete($temp,$false)}else{Write-Warning 'Protected Test17 bootstrap temp has retained compiler files; no recursive cleanup performed.'}
 }
}
