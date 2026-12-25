using System;
using System.ComponentModel;
using System.IO;
using System.Runtime.InteropServices;
using System.Security.Principal;

// Narrow native Windows operations. No entrypoint, no automatic execution.
public static class Test17AuthorityNative {
 [StructLayout(LayoutKind.Sequential)] private struct SA { public int Length; public IntPtr Security; [MarshalAs(UnmanagedType.Bool)] public bool Inherit; }
 [StructLayout(LayoutKind.Sequential)] private struct Mapping { public uint Read,Write,Execute,All; }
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
 public static void NewDirectory(string p,string s){
  SA a=Security(s);try{Win(CreateDirectoryW(p,ref a));}finally{LocalFree(a.Security);}
 }
 public static void NewEmptyFile(string p,string s){
  SA a=Security(s);try{IntPtr f=CreateFileSec(p,0xc0000000,0,ref a,1,0x80,IntPtr.Zero);Win(f!=Invalid);CloseHandle(f);}finally{LocalFree(a.Security);}
 }
 public static void NewRegistryKey(string sub,string s){
  SA a=Security(s);try{IntPtr key;uint disposition;int rc=RegCreateKeyExW(HKLM,sub,0,null,0,0x000f013f,ref a,out key,out disposition);if(rc!=0)throw new Win32Exception(rc);try{if(disposition!=1)throw new InvalidOperationException("Existing registry collision");}finally{RegCloseKey(key);}}finally{LocalFree(a.Security);}
 }
 public static bool StandardAllowed(string name,bool registry,bool linked,string sid,uint desired){
  IntPtr token=IntPtr.Zero,limited=IntPtr.Zero,duplicate=IntPtr.Zero,mem=IntPtr.Zero,sd=IntPtr.Zero,priv=IntPtr.Zero;
  try{
   Win(OpenProcessToken(GetCurrentProcess(),0x000a,out token));
   mem=Marshal.AllocHGlobal(IntPtr.Size);int length;
   if(linked){Win(GetTokenInformation(token,19,mem,IntPtr.Size,out length));limited=Marshal.ReadIntPtr(mem);}else limited=token;
   using(WindowsIdentity id=new WindowsIdentity(limited)){if(id.User.Value!=sid)throw new InvalidOperationException("Linked owner mismatch");}
   Win(GetTokenInformation(limited,20,mem,4,out length));if(Marshal.ReadInt32(mem)!=0)throw new InvalidOperationException("Expected ordinary owner token");
   Win(DuplicateToken(limited,2,out duplicate));
   IntPtr o,g,d,a;uint rc=GetNamedSecurityInfoW(name,registry?4u:1u,7,out o,out g,out d,out a,out sd);if(rc!=0)throw new Win32Exception((int)rc);
   Mapping m=new Mapping();m.Read=registry?0x20019u:0x120089u;m.Write=registry?0x20006u:0x120116u;m.Execute=registry?0x20019u:0x1200a0u;m.All=registry?0xf003fu:0x1f01ffu;
   uint bytes=4096,granted;bool yes;priv=Marshal.AllocHGlobal((int)bytes);Win(AccessCheck(sd,duplicate,desired,ref m,priv,ref bytes,out granted,out yes));return yes&&(granted&desired)==desired;
  }finally{if(priv!=IntPtr.Zero)Marshal.FreeHGlobal(priv);if(sd!=IntPtr.Zero)LocalFree(sd);if(duplicate!=IntPtr.Zero)CloseHandle(duplicate);if(linked&&limited!=IntPtr.Zero)CloseHandle(limited);if(token!=IntPtr.Zero)CloseHandle(token);if(mem!=IntPtr.Zero)Marshal.FreeHGlobal(mem);}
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
