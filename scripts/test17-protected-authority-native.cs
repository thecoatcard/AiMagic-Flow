using System;
using System.ComponentModel;
using System.IO;
using System.Runtime.InteropServices;
using System.Security.Principal;

// Narrow native Windows operations. No entrypoint, no automatic execution.
public static class Test17AuthorityNative {
 [StructLayout(LayoutKind.Sequential)] private struct SA { public int Length; public IntPtr Security; [MarshalAs(UnmanagedType.Bool)] public bool Inherit; }
 [StructLayout(LayoutKind.Sequential)] private struct Mapping { public uint Read,Write,Execute,All; }
 [StructLayout(LayoutKind.Sequential)] private struct FT { public uint Low,High; }
 [StructLayout(LayoutKind.Sequential)] private struct FileInfo { public uint Attributes; public FT Creation,Access,Write; public uint Volume,SizeHigh,SizeLow,Links,IndexHigh,IndexLow; }
 [DllImport("kernel32.dll",SetLastError=true)] private static extern bool GetFileInformationByHandle(IntPtr file,out FileInfo info);
 [DllImport("kernel32.dll",CharSet=CharSet.Unicode,SetLastError=true)] private static extern uint GetFileAttributesW(string path);
 [DllImport("advapi32.dll",CharSet=CharSet.Unicode,SetLastError=true)] private static extern bool ConvertStringSecurityDescriptorToSecurityDescriptorW(string text,uint version,out IntPtr sd,IntPtr size);
 [DllImport("kernel32.dll",SetLastError=true)] private static extern IntPtr LocalFree(IntPtr h);
 [DllImport("kernel32.dll",SetLastError=true)] private static extern bool CloseHandle(IntPtr h);
 [DllImport("kernel32.dll")] private static extern IntPtr GetCurrentProcess();
 [DllImport("kernel32.dll",CharSet=CharSet.Unicode,SetLastError=true)] private static extern bool CreateDirectoryW(string p,ref SA s);
 [DllImport("kernel32.dll",CharSet=CharSet.Unicode,SetLastError=true)] private static extern IntPtr CreateFileW(string p,uint access,uint share,IntPtr security,uint disposition,uint flags,IntPtr template);
 [DllImport("kernel32.dll",CharSet=CharSet.Unicode,SetLastError=true,EntryPoint="CreateFileW")] private static extern IntPtr CreateFileSec(string p,uint access,uint share,ref SA security,uint disposition,uint flags,IntPtr template);
 [DllImport("advapi32.dll",CharSet=CharSet.Unicode)] private static extern int RegCreateKeyExW(IntPtr parent,string sub,uint reserved,string cls,uint options,uint sam,ref SA security,out IntPtr key,out uint disposition);
 [DllImport("advapi32.dll",CharSet=CharSet.Unicode)] private static extern int RegOpenKeyExW(IntPtr parent,string sub,uint options,uint sam,out IntPtr key);
 [DllImport("advapi32.dll")] private static extern int RegCloseKey(IntPtr key);
 [DllImport("advapi32.dll",CharSet=CharSet.Unicode)] private static extern uint GetNamedSecurityInfoW(string name,uint kind,uint info,out IntPtr owner,out IntPtr group,out IntPtr dacl,out IntPtr sacl,out IntPtr sd);
 [DllImport("advapi32.dll",SetLastError=true)] private static extern bool OpenProcessToken(IntPtr process,uint access,out IntPtr token);
 [DllImport("advapi32.dll",SetLastError=true)] private static extern bool GetTokenInformation(IntPtr token,int kind,IntPtr value,int size,out int length);
 [DllImport("advapi32.dll",SetLastError=true)] private static extern bool DuplicateToken(IntPtr token,int level,out IntPtr duplicate);
 [DllImport("advapi32.dll",SetLastError=true)] private static extern bool AccessCheck(IntPtr sd,IntPtr token,uint desired,ref Mapping mapping,IntPtr privileges,ref uint privilegeSize,out uint granted,out bool allowed);
 private static IntPtr HKLM = new IntPtr(unchecked((int)0x80000002));
 private static IntPtr Invalid = new IntPtr(-1);
 private static void Win(bool ok){if(!ok)throw new Win32Exception(Marshal.GetLastWin32Error());}
 private static SA Security(string s){IntPtr p;Win(ConvertStringSecurityDescriptorToSecurityDescriptorW(s,1,out p,IntPtr.Zero));SA x=new SA();x.Length=Marshal.SizeOf(typeof(SA));x.Security=p;x.Inherit=false;return x;}
 public static void AssertOrdinaryPath(string p){
  if(!Path.IsPathRooted(p)||Path.GetFullPath(p)!=p)throw new InvalidOperationException("Noncanonical path");
  string at=Path.GetPathRoot(p);
  foreach(string piece in p.Substring(at.Length).Split(new char[]{'\\'},StringSplitOptions.RemoveEmptyEntries)){at=Path.Combine(at,piece);uint f=GetFileAttributesW(at);if(f==0xffffffff||(f&0x400)!=0)throw new InvalidOperationException("Missing or reparse path");}
 }
 public static void AssertEmptyOrdinaryFile(string p){
  AssertOrdinaryPath(p);
  IntPtr h=CreateFileW(p,0x80,7,IntPtr.Zero,3,0x00200000,IntPtr.Zero);
  WinStage(h!=Invalid,"empty-file-open");
  try{FileInfo f;WinStage(GetFileInformationByHandle(h,out f),"empty-file-info");if((f.Attributes&0x410)!=0||f.SizeHigh!=0||f.SizeLow!=0||f.Links!=1)throw new InvalidOperationException("Test17 expected ordinary single-link empty file");}finally{CloseHandle(h);}
 }
 public static void NewDirectory(string p,string s){
  SA a=Security(s);try{Win(CreateDirectoryW(p,ref a));}finally{LocalFree(a.Security);}
 }
 public static void NewEmptyFile(string p,string s){
  SA a=Security(s);try{IntPtr f=CreateFileSec(p,0xc0000000,0,ref a,1,0x80,IntPtr.Zero);Win(f!=Invalid);CloseHandle(f);}finally{LocalFree(a.Security);}
 }
 public static void NewRegistryKey(string sub,string s){
  SA a=Security(s);try{IntPtr key;uint disposition;int rc=RegCreateKeyExW(HKLM,sub,0,null,0,0x000f013f,ref a,out key,out disposition);if(rc!=0)throw new Win32Exception(rc);try{if(disposition!=1)throw new InvalidOperationException("Existing registry collision");}finally{RegCloseKey(key);}}finally{LocalFree(a.Security);}
 }
 private static void WinStage(bool ok,string stage){if(!ok){int code=Marshal.GetLastWin32Error();throw new Win32Exception(code,"Test17 ACL "+stage+" Win32 "+code);}}
 public static bool StandardAllowed(string name,bool registry,bool linked,string sid,uint desired){
  IntPtr token=IntPtr.Zero,limited=IntPtr.Zero,duplicate=IntPtr.Zero,mem=IntPtr.Zero,sidMem=IntPtr.Zero,sd=IntPtr.Zero,priv=IntPtr.Zero;
  try{
   WinStage(OpenProcessToken(GetCurrentProcess(),0x000a,out token),"open-token");
   mem=Marshal.AllocHGlobal(IntPtr.Size);int length;
   if(linked){WinStage(GetTokenInformation(token,19,mem,IntPtr.Size,out length),"linked-token");limited=Marshal.ReadIntPtr(mem);}else limited=token;
   // Read TOKEN_USER directly: an identification-level linked token need
   // not support WindowsIdentity's internal impersonation duplication.
   bool queried=GetTokenInformation(limited,1,IntPtr.Zero,0,out length);
   if(queried||Marshal.GetLastWin32Error()!=122||length<=IntPtr.Size||length>65536)throw new InvalidOperationException("Test17 ACL token-user size invalid");
   sidMem=Marshal.AllocHGlobal(length);
   WinStage(GetTokenInformation(limited,1,sidMem,length,out length),"token-user");
   if(new SecurityIdentifier(Marshal.ReadIntPtr(sidMem)).Value!=sid)throw new InvalidOperationException("Linked owner mismatch");
   WinStage(GetTokenInformation(limited,20,mem,4,out length),"token-elevation");if(Marshal.ReadInt32(mem)!=0)throw new InvalidOperationException("Expected ordinary owner token");
   WinStage(GetTokenInformation(limited,8,mem,4,out length),"token-type");int type=Marshal.ReadInt32(mem);
   IntPtr checkToken=IntPtr.Zero;
   if(type==2){
    WinStage(GetTokenInformation(limited,9,mem,4,out length),"token-level");int level=Marshal.ReadInt32(mem);
    if(level<1||level>3)throw new InvalidOperationException("Test17 ACL linked identification level invalid");
    if(level==1)checkToken=limited;
   }else if(type!=1)throw new InvalidOperationException("Test17 ACL token type invalid");
   // AccessCheck needs identification, not impersonating the owner for
   // filesystem operations. Never request a higher level than required.
   if(checkToken==IntPtr.Zero){WinStage(DuplicateToken(limited,1,out duplicate),"duplicate-identification");checkToken=duplicate;}
   IntPtr o,g,d,a;uint rc=GetNamedSecurityInfoW(name,registry?4u:1u,7,out o,out g,out d,out a,out sd);if(rc!=0)throw new Win32Exception((int)rc,"Test17 ACL read-descriptor Win32 "+rc);
   Mapping m=new Mapping();m.Read=registry?0x20019u:0x120089u;m.Write=registry?0x20006u:0x120116u;m.Execute=registry?0x20019u:0x1200a0u;m.All=registry?0xf003fu:0x1f01ffu;
   uint bytes=4096,granted;bool yes;priv=Marshal.AllocHGlobal((int)bytes);WinStage(AccessCheck(sd,checkToken,desired,ref m,priv,ref bytes,out granted,out yes),"access-check");return yes&&(granted&desired)==desired;
  }finally{if(priv!=IntPtr.Zero)Marshal.FreeHGlobal(priv);if(sd!=IntPtr.Zero)LocalFree(sd);if(duplicate!=IntPtr.Zero)CloseHandle(duplicate);if(linked&&limited!=IntPtr.Zero)CloseHandle(limited);if(token!=IntPtr.Zero)CloseHandle(token);if(sidMem!=IntPtr.Zero)Marshal.FreeHGlobal(sidMem);if(mem!=IntPtr.Zero)Marshal.FreeHGlobal(mem);}
 }
 // OPEN_EXISTING only, no writes or truncation. Standard token status probe.
 public static bool ProbeFile(string p,uint desired){
  IntPtr h=CreateFileW(p,desired,7,IntPtr.Zero,3,0x02200000,IntPtr.Zero);
  if(h==Invalid){int error=Marshal.GetLastWin32Error();if(error!=5)throw new Win32Exception(error);return false;}
  CloseHandle(h);return true;
 }
 public static bool ProbeRegistry(string sub,uint access){
  IntPtr h;int rc=RegOpenKeyExW(HKLM,sub,0,access|0x100,out h);if(rc==5)return false;if(rc!=0)throw new Win32Exception(rc);RegCloseKey(h);return true;
 }
}
