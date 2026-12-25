# Explicit owner-local Test17 trust provisioning, never packaging or activation.
# Independently verify exact script bytes before the owner manually approves UAC.
[CmdletBinding()]
param(
 [Parameter(Mandatory=$true)][ValidateSet('Inspect','Provision','ResumeEmpty','VerifyEmptyPartial','VerifyDisabled','CleanupDisabled')][string]$Mode,
 [Parameter(Mandatory=$true)][ValidatePattern('^S-1-(?:[0-9]+-)+[0-9]+$')][string]$OwnerSid,
 [Parameter(Mandatory=$true)][string]$SourceDir,
 [string]$CleanupConfirmation=''
)
Set-StrictMode -Version Latest
$ErrorActionPreference='Stop'
$TrustRoot='C:\ProgramData\AiMagicFlow-Test17-Trust'
$PrivateRoot=$TrustRoot+'\private'
$InstallRoot='C:\Program Files\AiMagic Flow Test17'
$RegistrySubkey='SOFTWARE\AiMagicFlow-Test17-OwnerPreview'
$RegistryNative='MACHINE\'+$RegistrySubkey
$RegistryPath='HKLM:\'+$RegistrySubkey
$Guid='d8a9cb3f-75ee-4d4a-a53a-7c1e625d8a17'
$AppId='com.aimagicflow.desktop.test17'
$ProfileNamespace='AiMagicFlow-Test17'
$Node='C:\Program Files\nodejs\node.exe'
$NodeSha='BA4E6D110E8C1592A1ECD390F6B05F3DA124B13871A5BE62B341A07A853C6C32'
$NodeCertSha='5C6F2342B18CA97D20DCA08A4E62DE9503C386CA370F7B425CE6B0373317D683'
$NativeSha='8170C9EDFE84AAA3C72D208E1174AD5DC5ED3763D145946F95DA0C173BF47656'
$KeyScriptSha='8CED35348F4262FA29E8E6FFD5FC25A42F4D3797C32C752771409D3B4F9BD8B7'
$AnchorFile=$TrustRoot+'\anchor.json'
$PrivateKeyFile=$PrivateRoot+'\local-signing-key.pkcs8'
$KeyScriptFile=$PrivateRoot+'\key-init.cjs'
$RetainedTemp='C:\Program Files\AiMagicFlow-Test17-Bootstrap-ecd8b37e342a4f8ab2ca3832e433ed97'
if(-not [Environment]::Is64BitProcess -or -not [Environment]::Is64BitOperatingSystem){throw '64-bit Windows authority required'}
$identity=[Security.Principal.WindowsIdentity]::GetCurrent()
if($identity.User.Value -cne $OwnerSid){throw 'Actual Windows SID does not match approved owner'}
$admin=([Security.Principal.WindowsPrincipal]::new($identity)).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)
if(($Mode -in @('Provision','ResumeEmpty','CleanupDisabled')) -ne $admin){throw 'Manual owner elevation required only for explicit administrative mode'}
if($Mode -eq 'CleanupDisabled' -and $CleanupConfirmation -cne 'Remove disabled Test17 trust only'){throw 'Separate explicit cleanup confirmation required'}
if([Environment]::GetFolderPath('CommonApplicationData') -cne 'C:\ProgramData' -or [Environment]::GetFolderPath('ProgramFiles') -cne 'C:\Program Files'){throw 'System roots differ from reviewed paths'}
$ProfileRoot=Join-Path ([Environment]::GetFolderPath('LocalApplicationData')) $ProfileNamespace
# The reviewed script itself must be run in a no-profile system PowerShell.
$env:PSModulePath=Join-Path $PSHOME 'Modules'
$utf8=[Text.UTF8Encoding]::new($false,$true)
function Sha([byte[]]$Bytes){$h=[Security.Cryptography.SHA256]::Create();try{return ([BitConverter]::ToString($h.ComputeHash($Bytes))).Replace('-','')}finally{$h.Dispose()}}
function Read-ReviewedSource([string]$Name,[string]$Hash){
 $file=Join-Path $SourceDir $Name
 if((Get-Item -LiteralPath $file).Length -gt 65536){throw 'Oversized reviewed source'}
 $bytes=[IO.File]::ReadAllBytes($file)
 if($bytes.Length -gt 65536 -or (Sha $bytes) -cne $Hash){throw 'Reviewed source byte hash mismatch'}
 return ,$bytes
}
$nativeBytes=Read-ReviewedSource 'test17-protected-authority-native.cs' $NativeSha
$keyBytes=Read-ReviewedSource 'test17-protected-authority-key.cjs' $KeyScriptSha
# Compile the already checked in-memory bytes, never execute a repo file.
Add-Type -TypeDefinition ($utf8.GetString($nativeBytes).TrimStart([char]0xFEFF)) -Language CSharp
function Assert-ParentRights {
 foreach($p in @('C:\','C:\ProgramData','C:\Program Files','C:\Program Files\nodejs')){
  [Test17AuthorityNative]::AssertOrdinaryPath($p)
  foreach($mask in @(0x40,0x10000,0x40000,0x80000)){if([Test17AuthorityNative]::StandardAllowed($p,$false,$admin,$OwnerSid,$mask)){throw 'Ordinary owner can replace protected ancestor'}}
 }
 foreach($p in @('C:\Program Files','C:\Program Files\nodejs',$Node)){
  [Test17AuthorityNative]::AssertOrdinaryPath($p)
  foreach($mask in @(2,4,0x10,0x100,0x10000,0x40000,0x80000)){if([Test17AuthorityNative]::StandardAllowed($p,$false,$admin,$OwnerSid,$mask)){throw 'Ordinary owner can alter trusted Node or install parent'}}
 }
 foreach($mask in @(2,4,0x10000,0x40000,0x80000)){if([Test17AuthorityNative]::StandardAllowed('MACHINE\SOFTWARE',$true,$admin,$OwnerSid,$mask)){throw 'Ordinary owner can alter registry ancestor'}}
}
function Assert-NoInstall {
 foreach($p in @($InstallRoot,$ProfileRoot)){if(Test-Path -LiteralPath $p){throw 'Existing dedicated app/profile path; no overwrite'}}
 foreach($h in @('HKLM:\SOFTWARE\Microsoft\Windows\CurrentVersion\Uninstall','HKCU:\SOFTWARE\Microsoft\Windows\CurrentVersion\Uninstall','HKLM:\SOFTWARE\WOW6432Node\Microsoft\Windows\CurrentVersion\Uninstall','HKCU:\SOFTWARE\WOW6432Node\Microsoft\Windows\CurrentVersion\Uninstall')){
  foreach($n in @($Guid,('{'+$Guid+'}'))){if(Test-Path -LiteralPath (Join-Path $h $n)){throw 'Existing Test17 uninstall GUID collision'}}
 }
}
function Assert-NewScope {
 Assert-NoInstall
 if(Test-Path -LiteralPath $TrustRoot){throw 'Existing dedicated trust path collision'}
 $base=[Microsoft.Win32.RegistryKey]::OpenBaseKey([Microsoft.Win32.RegistryHive]::LocalMachine,[Microsoft.Win32.RegistryView]::Registry64)
 try{$existing=$base.OpenSubKey($RegistrySubkey);if($null -ne $existing){$existing.Dispose();throw 'Existing dedicated registry collision'}}finally{$base.Dispose()}
}
function Assert-Node {
 [Test17AuthorityNative]::AssertOrdinaryPath($Node)
 if((Get-FileHash -LiteralPath $Node -Algorithm SHA256).Hash -cne $NodeSha){throw 'Trusted Node bytes differ'}
 $sig=Get-AuthenticodeSignature -LiteralPath $Node
 if($sig.Status -ne 'Valid' -or $null -eq $sig.SignerCertificate -or (Sha $sig.SignerCertificate.RawData) -cne $NodeCertSha){throw 'Trusted Node publisher differs'}
}
function Assert-ProtectedAcl([string]$p,[bool]$private,[bool]$registry=$false){
 $acl=if($registry){
  # Registry provider Get-Acl cannot resolve this exact existing key on
  # Windows PowerShell 5. Explicit Registry64 query is the authority.
  $rk=Registry-Open $false
  try{if($PSVersionTable.PSVersion.Major -le 5){$rk.GetAccessControl([Security.AccessControl.AccessControlSections]'Owner,Group,Access')}else{[Microsoft.Win32.RegistryAclExtensions]::GetAccessControl($rk,[Security.AccessControl.AccessControlSections]'Owner,Group,Access')}}finally{$rk.Dispose()}
 }else{Get-Acl -LiteralPath $p}
 $owner=$acl.GetOwner([Security.Principal.SecurityIdentifier]).Value
 if(-not $acl.AreAccessRulesProtected -or $owner -notin @('S-1-5-18','S-1-5-32-544')){throw 'Authority ACL owner/protection mismatch'}
 $rules=@($acl.GetAccessRules($true,$true,[Security.Principal.SecurityIdentifier]))
 $wanted=if($private){@('S-1-5-18','S-1-5-32-544')}else{@('S-1-5-18','S-1-5-32-544',$OwnerSid)}
 if($rules.Count -ne $wanted.Count){throw 'Unexpected authority ACL entries'}
 foreach($sid in $wanted){
  $match=@($rules|Where-Object {$_.IdentityReference.Value -ceq $sid})
  if($match.Count -ne 1 -or $match[0].AccessControlType -ne 'Allow' -or $match[0].IsInherited){throw 'Unexpected authority ACL rule'}
  $rule=$match[0];$want=if($registry){if($sid -eq $OwnerSid){0x20019}else{0xf003f}}else{if($sid -eq $OwnerSid){0x1200A9}else{0x1F01FF}}
  $rights=if($registry){[int]$rule.RegistryRights}else{[int]$rule.FileSystemRights}
  if($rights -ne $want){throw 'Authority ACL rights mismatch'}
  $expectedInheritance=if($registry){[Security.AccessControl.InheritanceFlags]::ContainerInherit}elseif((Get-Item -LiteralPath $p -Force).PSIsContainer){[Security.AccessControl.InheritanceFlags]::ContainerInherit -bor [Security.AccessControl.InheritanceFlags]::ObjectInherit}else{[Security.AccessControl.InheritanceFlags]::None}
  if($rule.InheritanceFlags -ne $expectedInheritance -or $rule.PropagationFlags -ne [Security.AccessControl.PropagationFlags]::None){throw 'Authority ACL inheritance mismatch'}
 }
}
function Assert-LimitedDenied([string]$p,[bool]$registry,[bool]$private){
 $masks=if($registry){@(2,4,0x10000,0x40000,0x80000)}else{@(2,4,0x10,0x40,0x100,0x10000,0x40000,0x80000)}
 foreach($mask in $masks){if([Test17AuthorityNative]::StandardAllowed($p,$registry,$true,$OwnerSid,$mask)){throw 'Limited owner has authority mutation rights'}}
 $read=if($registry){0x20019}else{1}
 $canRead=[Test17AuthorityNative]::StandardAllowed($p,$registry,$true,$OwnerSid,$read)
 if($canRead -eq $private){throw 'Limited owner private/public readability mismatch'}
}
function Registry-Open([bool]$write){
 $base=[Microsoft.Win32.RegistryKey]::OpenBaseKey([Microsoft.Win32.RegistryHive]::LocalMachine,[Microsoft.Win32.RegistryView]::Registry64)
 try{$key=$base.OpenSubKey($RegistrySubkey,$write);if($null -eq $key){throw 'Dedicated registry state missing'};return $key}finally{$base.Dispose()}
}
function Read-DisabledState {
 $key=Registry-Open $false
 try{
  $expected=@('Version','AppId','Guid','OwnerSid','AnchorFingerprint','EpochFloor','State','InstallRoot','ProfileNamespace')
  if(@($key.GetValueNames()).Count -ne $expected.Count -or @($key.GetSubKeyNames()).Count -ne 0){throw 'Unexpected registry authority state'}
  foreach($n in $expected){if($key.GetValueNames() -cnotcontains $n){throw 'Incomplete authority registry state'}}
  if($key.GetValueKind('Version') -ne [Microsoft.Win32.RegistryValueKind]::DWord -or $key.GetValueKind('EpochFloor') -ne [Microsoft.Win32.RegistryValueKind]::QWord){throw 'Authority state type mismatch'}
  foreach($n in @('AppId','Guid','OwnerSid','AnchorFingerprint','State','InstallRoot','ProfileNamespace')){if($key.GetValueKind($n) -ne [Microsoft.Win32.RegistryValueKind]::String){throw 'Authority state type mismatch'}}
  if($key.GetValue('Version') -ne 1 -or $key.GetValue('EpochFloor') -ne 0 -or $key.GetValue('State') -cne 'disabled' -or $key.GetValue('OwnerSid') -cne $OwnerSid -or $key.GetValue('AppId') -cne $AppId -or $key.GetValue('Guid') -cne $Guid -or $key.GetValue('InstallRoot') -cne $InstallRoot -or $key.GetValue('ProfileNamespace') -cne $ProfileNamespace){throw 'Authority not exact disabled state'}
  return [string]$key.GetValue('AnchorFingerprint')
 }finally{$key.Dispose()}
}
function Read-Anchor([string]$fingerprint){
 [Test17AuthorityNative]::AssertOrdinaryPath($AnchorFile)
 if((Get-Item -LiteralPath $AnchorFile).Length -gt 4096){throw 'Anchor size invalid'}
 $raw=[IO.File]::ReadAllText($AnchorFile,$utf8);$anchor=$raw|ConvertFrom-Json
 $keys=@('v','purpose','ownerSid','appId','guid','publicKeySpki','fingerprint')
 if(@($anchor.PSObject.Properties.Name).Count -ne $keys.Count){throw 'Unexpected anchor fields'}
 foreach($k in $keys){if($anchor.PSObject.Properties.Name -cnotcontains $k){throw 'Missing anchor field'}}
 if($anchor.v -ne 1 -or $anchor.purpose -cne 'owner-local-unsigned' -or $anchor.ownerSid -cne $OwnerSid -or $anchor.appId -cne $AppId -or $anchor.guid -cne $Guid -or $anchor.fingerprint -cne $fingerprint -or $fingerprint -cnotmatch '^[a-f0-9]{64}$' -or $anchor.publicKeySpki -cnotmatch '^[A-Za-z0-9_-]{59}$'){throw 'Anchor scope mismatch'}
 $s=[string]$anchor.publicKeySpki;$der=[Convert]::FromBase64String($s.Replace('-','+').Replace('_','/')+'=')
 $round=[Convert]::ToBase64String($der).TrimEnd('=').Replace('+','-').Replace('/','_')
 if($der.Length -ne 44 -or $round -cne $s -or ([BitConverter]::ToString($der,0,12)).Replace('-','') -cne '302A300506032B6570032100' -or (Sha $der).ToLowerInvariant() -cne $fingerprint){throw 'Anchor SPKI mismatch'}
}
function Assert-NewOrDisabledAcl {
 foreach($p in @($TrustRoot,$PrivateRoot,$AnchorFile,$PrivateKeyFile,$KeyScriptFile)){[Test17AuthorityNative]::AssertOrdinaryPath($p)}
 Assert-ProtectedAcl $TrustRoot $false;Assert-ProtectedAcl $PrivateRoot $true;Assert-ProtectedAcl $AnchorFile $false;Assert-ProtectedAcl $PrivateKeyFile $true;Assert-ProtectedAcl $KeyScriptFile $true;Assert-ProtectedAcl $RegistryPath $false $true
 foreach($p in @($TrustRoot,$AnchorFile)){Assert-LimitedDenied $p $false $false}
 foreach($p in @($PrivateRoot,$PrivateKeyFile,$KeyScriptFile)){Assert-LimitedDenied $p $false $true}
 Assert-LimitedDenied $RegistryNative $true $false
}
function Assert-EmptyRegistry {
 $key=Registry-Open $false
 try{if($key.GetValueNames().Count -ne 0 -or $key.GetSubKeyNames().Count -ne 0){throw 'Partial registry is not exact empty state'}}finally{$key.Dispose()}
}
function Assert-EmptyPartialAdmin {
 Assert-NoInstall;Assert-NewOrDisabledAcl
 $publicNames=@(Get-ChildItem -LiteralPath $TrustRoot -Force | ForEach-Object {$_.Name})
 $privateNames=@(Get-ChildItem -LiteralPath $PrivateRoot -Force | ForEach-Object {$_.Name})
 if($publicNames.Count -ne 2 -or $publicNames -cnotcontains 'private' -or $publicNames -cnotcontains 'anchor.json' -or $privateNames.Count -ne 2 -or $privateNames -cnotcontains 'local-signing-key.pkcs8' -or $privateNames -cnotcontains 'key-init.cjs'){throw 'Partial directory names differ; no resume'}
 foreach($p in @($AnchorFile,$PrivateKeyFile,$KeyScriptFile)){[Test17AuthorityNative]::AssertEmptyOrdinaryFile($p)}
 Assert-EmptyRegistry
 # Only metadata/ACL of the exact retained earlier compiler directory; no
 # enumeration, content read, mutation or cleanup.
 [Test17AuthorityNative]::AssertOrdinaryPath($RetainedTemp)
 Assert-ProtectedAcl $RetainedTemp $true
 Assert-LimitedDenied $RetainedTemp $false $true
}
function Assert-OrdinaryPartial {
 Assert-NoInstall
 foreach($p in @($TrustRoot,$AnchorFile)){[Test17AuthorityNative]::AssertOrdinaryPath($p)}
 Assert-ProtectedAcl $TrustRoot $false;Assert-ProtectedAcl $AnchorFile $false;Assert-ProtectedAcl $RegistryPath $false $true
 [Test17AuthorityNative]::AssertEmptyOrdinaryFile($AnchorFile)
 Assert-EmptyRegistry
 foreach($p in @($TrustRoot,$AnchorFile,$PrivateRoot,$PrivateKeyFile,$KeyScriptFile)){
  foreach($mask in @(2,4,0x10,0x40,0x100,0x10000,0x40000,0x80000)){if([Test17AuthorityNative]::ProbeFile($p,$mask)){throw 'Ordinary owner can mutate protected authority'}}
  if([Test17AuthorityNative]::ProbeFile($p,1) -ne ($p -in @($TrustRoot,$AnchorFile))){throw 'Ordinary owner private/public readability mismatch'}
 }
 foreach($mask in @(2,4,0x10000,0x40000,0x80000)){if([Test17AuthorityNative]::ProbeRegistry($RegistrySubkey,$mask)){throw 'Ordinary owner can mutate protected registry'}}
 if(-not [Test17AuthorityNative]::ProbeRegistry($RegistrySubkey,0x20019)){throw 'Ordinary owner cannot query protected registry'}
}
Assert-ParentRights
Assert-Node
if($Mode -eq 'VerifyEmptyPartial'){
 Assert-OrdinaryPartial
 [PSCustomObject]@{state='partial-empty-visible';registryValueCount=0;publicAnchorBytes=0;verifiedOrdinaryOwner=$true;privateEmptyVerified=$false;installed=$false;productionActivation=$false}|ConvertTo-Json -Compress
 return
}
if($Mode -eq 'Inspect'){
 Assert-NewScope
 Write-Output 'Exact isolated paths and GUID absent; ordinary owner cannot replace protected ancestors; trusted Node verified. No changes.'
 return
}
if($Mode -eq 'VerifyDisabled'){
 Assert-NoInstall
 foreach($p in @($TrustRoot,$AnchorFile)){[Test17AuthorityNative]::AssertOrdinaryPath($p)}
 Assert-ProtectedAcl $TrustRoot $false;Assert-ProtectedAcl $AnchorFile $false;Assert-ProtectedAcl $RegistryPath $false $true
 foreach($p in @($TrustRoot,$AnchorFile,$PrivateRoot,$PrivateKeyFile,$KeyScriptFile)){
  foreach($mask in @(2,4,0x10,0x40,0x100,0x10000,0x40000,0x80000)){if([Test17AuthorityNative]::ProbeFile($p,$mask)){throw 'Ordinary owner can mutate protected authority'}}
  $read=[Test17AuthorityNative]::ProbeFile($p,1)
  if($read -ne ($p -in @($TrustRoot,$AnchorFile))){throw 'Ordinary owner private/public readability mismatch'}
 }
 foreach($mask in @(2,4,0x10000,0x40000,0x80000)){if([Test17AuthorityNative]::ProbeRegistry($RegistrySubkey,$mask)){throw 'Ordinary owner can mutate protected registry'}}
 if(-not [Test17AuthorityNative]::ProbeRegistry($RegistrySubkey,0x20019)){throw 'Ordinary owner cannot query protected registry'}
 $f=Read-DisabledState;Read-Anchor $f
 [PSCustomObject]@{state='disabled';epochFloor=0;anchorFingerprint=$f;verifiedOrdinaryOwner=$true;installed=$false;productionActivation=$false}|ConvertTo-Json -Compress
 return
}
if($Mode -eq 'CleanupDisabled'){
 # Separate future explicit owner approval required; never automatic/recurse.
 Assert-NoInstall;Assert-NewOrDisabledAcl;Read-Anchor (Read-DisabledState)
 if(@(Get-ChildItem -LiteralPath $TrustRoot -Force).Count -ne 2 -or @(Get-ChildItem -LiteralPath $PrivateRoot -Force).Count -ne 2){throw 'Unexpected dedicated contents; cleanup denied'}
 if((Get-FileHash -LiteralPath $KeyScriptFile -Algorithm SHA256).Hash -cne $KeyScriptSha){throw 'Unexpected initializer; cleanup denied'}
 foreach($p in @($PrivateKeyFile,$KeyScriptFile,$AnchorFile)){[IO.File]::Delete($p)}
 [IO.Directory]::Delete($PrivateRoot,$false);[IO.Directory]::Delete($TrustRoot,$false)
 $base=[Microsoft.Win32.RegistryKey]::OpenBaseKey([Microsoft.Win32.RegistryHive]::LocalMachine,[Microsoft.Win32.RegistryView]::Registry64)
 try{$base.DeleteSubKey($RegistrySubkey,$true)}finally{$base.Dispose()}
 Write-Output 'Disabled Test17 trust only removed. Existing app data and Test16 untouched.'
 return
}
# Provision or narrowly resume the exact previously-created empty objects.
# All elevated partial preconditions pass before any write, never overwrite
# nonempty files/registry or mint after uncertain prior key generation.
if($Mode -eq 'ResumeEmpty'){Assert-EmptyPartialAdmin}else{Assert-NewScope}
$adminDir='O:BAG:BAD:P(A;OICI;FA;;;SY)(A;OICI;FA;;;BA)'
$publicDir=$adminDir+"(A;OICI;0x1200A9;;;$OwnerSid)"
$adminFile='O:BAG:BAD:P(A;;FA;;;SY)(A;;FA;;;BA)'
$publicFile=$adminFile+"(A;;0x1200A9;;;$OwnerSid)"
$registryAcl='O:BAG:BAD:P(A;CI;KA;;;SY)(A;CI;KA;;;BA)'+"(A;CI;KR;;;$OwnerSid)"
$stage='exact-preconditions'
try{
 if($Mode -eq 'Provision'){
  $stage='atomic-create'
  [Test17AuthorityNative]::NewDirectory($TrustRoot,$publicDir)
  [Test17AuthorityNative]::NewDirectory($PrivateRoot,$adminDir)
  [Test17AuthorityNative]::NewRegistryKey($RegistrySubkey,$registryAcl)
  [Test17AuthorityNative]::NewEmptyFile($AnchorFile,$publicFile)
  [Test17AuthorityNative]::NewEmptyFile($PrivateKeyFile,$adminFile)
  [Test17AuthorityNative]::NewEmptyFile($KeyScriptFile,$adminFile)
 }
 $stage='protected-empty-precheck'
 Assert-NewOrDisabledAcl;Assert-EmptyRegistry
 foreach($p in @($AnchorFile,$PrivateKeyFile,$KeyScriptFile)){[Test17AuthorityNative]::AssertEmptyOrdinaryFile($p)}
 $stage='protected-initializer-write'
 [IO.File]::WriteAllBytes($KeyScriptFile,$keyBytes)
 $stage='disabled-registry-write'
 $key=Registry-Open $true
 try{
  $key.SetValue('Version',1,[Microsoft.Win32.RegistryValueKind]::DWord)
  $key.SetValue('OwnerSid',$OwnerSid,[Microsoft.Win32.RegistryValueKind]::String)
  $key.SetValue('AppId',$AppId,[Microsoft.Win32.RegistryValueKind]::String)
  $key.SetValue('Guid',$Guid,[Microsoft.Win32.RegistryValueKind]::String)
  $key.SetValue('InstallRoot',$InstallRoot,[Microsoft.Win32.RegistryValueKind]::String)
  $key.SetValue('ProfileNamespace',$ProfileNamespace,[Microsoft.Win32.RegistryValueKind]::String)
  $key.SetValue('EpochFloor',[long]0,[Microsoft.Win32.RegistryValueKind]::QWord)
  $key.SetValue('State','disabled',[Microsoft.Win32.RegistryValueKind]::String)
  $key.Flush()
 }finally{$key.Dispose()}
 $stage='protected-key-initializer'
 Assert-Node
 if((Get-FileHash -LiteralPath $KeyScriptFile -Algorithm SHA256).Hash -cne $KeyScriptSha){throw 'Protected initializer changed'}
 $info=[Diagnostics.ProcessStartInfo]::new();$info.FileName=$Node;$info.Arguments='"'+$KeyScriptFile+'" "'+$OwnerSid+'"';$info.WorkingDirectory=$TrustRoot;$info.UseShellExecute=$false;$info.CreateNoWindow=$true;$info.RedirectStandardOutput=$true;$info.RedirectStandardError=$true
 $info.EnvironmentVariables.Clear();$info.EnvironmentVariables['SystemRoot']='C:\Windows';$info.EnvironmentVariables['WINDIR']='C:\Windows';$info.EnvironmentVariables['TEMP']=$PrivateRoot;$info.EnvironmentVariables['TMP']=$PrivateRoot
 $process=[Diagnostics.Process]::Start($info)
 try{if(-not $process.WaitForExit(15000)){$process.Kill();throw 'Initializer timeout'};$stdout=$process.StandardOutput.ReadToEnd().Trim();$null=$process.StandardError.ReadToEnd();if($process.ExitCode -ne 0 -or $stdout -cnotmatch '^[a-f0-9]{64}$'){throw 'Initializer failed'}}finally{$process.Dispose()}
 $stage='public-anchor-bind'
 $key=Registry-Open $true
 try{$key.SetValue('AnchorFingerprint',$stdout,[Microsoft.Win32.RegistryValueKind]::String);$key.Flush()}finally{$key.Dispose()}
 $stage='disabled-state-verify'
 Assert-NewOrDisabledAcl;Read-Anchor (Read-DisabledState)
 [PSCustomObject]@{state='disabled';epochFloor=0;anchorFingerprint=$stdout;ordinaryVerificationRequired=$true;installed=$false;productionActivation=$false}|ConvertTo-Json -Compress
}catch{throw ('Dedicated trust provisioning stopped at '+$stage+'. No startup grant or production activation created. Do not overwrite partial state; review separately.')}
