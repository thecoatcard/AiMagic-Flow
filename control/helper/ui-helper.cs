// Desktop control helper (plan phase 6). One JSON object per line on stdin, one per line on stdout.
// Every request has an "id". Every reply echoes it: { id, ok, ... } or { id, ok:false, error, detail? }.
// Compiled with the .NET Framework 4 csc (C# 5 only). Never logs text, values or key input.
//
// Ops: hello, list_windows, attach, activate, observe, input, cancel, shutdown.
// Rules: window scoped capture only. Before EVERY input the helper re-verifies window, process, bounds,
// DPI, monitor, dialog state, elevation and foreground, and refuses on any mismatch.
using System;
using System.Collections.Concurrent;
using System.Collections.Generic;
using System.Diagnostics;
using System.Drawing;
using System.Drawing.Imaging;
using System.IO;
using System.Runtime.InteropServices;
using System.Security.Cryptography;
using System.Text;
using System.Threading;
using System.Web.Script.Serialization;
using System.Windows.Automation;

public static class UiHelper
{
    const int GW_OWNER = 4;
    const uint GA_ROOT = 2, GA_ROOTOWNER = 3;
    const int SW_RESTORE = 9;
    const uint PW_RENDERFULLCONTENT = 2;
    const uint INPUT_MOUSE = 0, INPUT_KEYBOARD = 1;
    const uint KEYEVENTF_KEYUP = 2, KEYEVENTF_UNICODE = 4;
    const uint MOUSEEVENTF_LEFTDOWN = 2, MOUSEEVENTF_LEFTUP = 4, MOUSEEVENTF_WHEEL = 0x800, MOUSEEVENTF_HWHEEL = 0x1000;
    const int MAX_TEXT = 2000;
    const int MAX_CONTROLS = 120;
    const int MAX_NODES = 600;
    const int MAX_IMAGE_WIDTH = 1280;

    [StructLayout(LayoutKind.Sequential)] struct RECT { public int Left, Top, Right, Bottom; }
    [StructLayout(LayoutKind.Sequential)] struct POINT { public int X, Y; }
    [StructLayout(LayoutKind.Sequential)] struct MOUSEINPUT { public int dx, dy; public uint mouseData, dwFlags, time; public IntPtr dwExtraInfo; }
    [StructLayout(LayoutKind.Sequential)] struct KEYBDINPUT { public ushort wVk, wScan; public uint dwFlags, time; public IntPtr dwExtraInfo; }
    [StructLayout(LayoutKind.Explicit)] struct InputUnion { [FieldOffset(0)] public MOUSEINPUT mi; [FieldOffset(0)] public KEYBDINPUT ki; }
    [StructLayout(LayoutKind.Sequential)] struct INPUT { public uint type; public InputUnion U; }
    [StructLayout(LayoutKind.Sequential)] struct MONITORINFO { public int cbSize; public RECT rcMonitor, rcWork; public uint dwFlags; }
    delegate bool EnumWindowsProc(IntPtr h, IntPtr l);
    delegate bool MonitorEnumProc(IntPtr hMon, IntPtr hdc, ref RECT r, IntPtr l);

    [DllImport("user32.dll")] static extern bool EnumWindows(EnumWindowsProc p, IntPtr l);
    [DllImport("user32.dll")] static extern bool IsWindow(IntPtr h);
    [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr h);
    [DllImport("user32.dll")] static extern bool IsWindowEnabled(IntPtr h);
    [DllImport("user32.dll")] static extern bool IsIconic(IntPtr h);
    [DllImport("user32.dll")] static extern bool GetWindowRect(IntPtr h, out RECT r);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetWindowText(IntPtr h, StringBuilder sb, int n);
    [DllImport("user32.dll")] static extern int GetWindowTextLength(IntPtr h);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetClassName(IntPtr h, StringBuilder sb, int n);
    [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr h, out uint pid);
    [DllImport("user32.dll")] static extern IntPtr GetForegroundWindow();
    [DllImport("user32.dll")] static extern bool SetForegroundWindow(IntPtr h);
    [DllImport("user32.dll")] static extern bool ShowWindow(IntPtr h, int cmd);
    [DllImport("user32.dll")] static extern IntPtr GetWindow(IntPtr h, int cmd);
    [DllImport("user32.dll")] static extern IntPtr GetAncestor(IntPtr h, uint flags);
    [DllImport("user32.dll")] static extern IntPtr WindowFromPoint(POINT p);
    [DllImport("user32.dll")] static extern bool SetCursorPos(int x, int y);
    [DllImport("user32.dll", SetLastError = true)] static extern uint SendInput(uint n, INPUT[] inputs, int size);
    [DllImport("user32.dll")] static extern bool PrintWindow(IntPtr h, IntPtr hdc, uint flags);
    [DllImport("user32.dll")] static extern bool GetWindowDisplayAffinity(IntPtr h, out uint a);
    [DllImport("user32.dll")] static extern int GetWindowLong(IntPtr h, int idx);
    [DllImport("user32.dll")] static extern IntPtr MonitorFromWindow(IntPtr h, uint flags);
    [DllImport("user32.dll")] static extern bool GetMonitorInfo(IntPtr m, ref MONITORINFO info);
    [DllImport("user32.dll")] static extern bool EnumDisplayMonitors(IntPtr hdc, IntPtr clip, MonitorEnumProc p, IntPtr l);
    [DllImport("user32.dll")] static extern uint GetDpiForWindow(IntPtr h);
    [DllImport("user32.dll")] static extern bool SetProcessDPIAware();
    [DllImport("user32.dll")] static extern IntPtr SetProcessDpiAwarenessContext(IntPtr ctx);
    [DllImport("user32.dll")] static extern bool SetWindowPos(IntPtr h, IntPtr after, int x, int y, int cx, int cy, uint flags);
    [DllImport("user32.dll")] static extern void SwitchToThisWindow(IntPtr h, bool altTab);
    [DllImport("user32.dll")] static extern bool AttachThreadInput(uint a, uint b, bool attach);
    [DllImport("shcore.dll")] static extern int GetDpiForMonitor(IntPtr m, int type, out uint x, out uint y);
    [DllImport("dwmapi.dll")] static extern int DwmGetWindowAttribute(IntPtr h, int attr, out int v, int size);
    [DllImport("kernel32.dll")] static extern uint GetCurrentThreadId();
    [DllImport("kernel32.dll")] static extern IntPtr OpenProcess(uint access, bool inherit, uint pid);
    [DllImport("kernel32.dll")] static extern bool CloseHandle(IntPtr h);
    [DllImport("kernel32.dll", CharSet = CharSet.Unicode)] static extern bool QueryFullProcessImageName(IntPtr h, uint flags, StringBuilder sb, ref uint size);
    [DllImport("advapi32.dll", SetLastError = true)] static extern bool OpenProcessToken(IntPtr p, uint access, out IntPtr token);
    [DllImport("advapi32.dll", SetLastError = true)] static extern bool GetTokenInformation(IntPtr token, int cls, out int info, int len, out int ret);

    static readonly JavaScriptSerializer Json = new JavaScriptSerializer { MaxJsonLength = int.MaxValue, RecursionLimit = 64 };
    static TextWriter Out;
    static readonly object OutLock = new object();
    static long CancelUpTo = 0;
    static long CurrentSeq = 0;
    static Dictionary<string, AutomationElement> Refs = new Dictionary<string, AutomationElement>();

    sealed class Req { public long Seq; public Dictionary<string, object> Body; }

    public static void Main()
    {
        try { SetProcessDpiAwarenessContext(new IntPtr(-4)); } catch { try { SetProcessDPIAware(); } catch { } }
        Out = new StreamWriter(Console.OpenStandardOutput(), new UTF8Encoding(false)) { AutoFlush = true, NewLine = "\n" };
        var input = new StreamReader(Console.OpenStandardInput(), new UTF8Encoding(false));
        var queue = new BlockingCollection<Req>();
        var worker = new Thread(() => Work(queue)) { IsBackground = true };
        worker.Start();
        long seq = 0;
        string line;
        while ((line = input.ReadLine()) != null)
        {
            line = line.Trim();
            if (line.Length == 0) continue;
            Dictionary<string, object> body;
            try { body = Json.Deserialize<Dictionary<string, object>>(line); }
            catch { Write(Fail(null, "bad_json", null)); continue; }
            string op = Str(body, "op");
            if (op == "cancel")
            {
                // Handled on the reader thread so it works while input is being typed.
                Interlocked.Exchange(ref CancelUpTo, Interlocked.Read(ref seq));
                Write(Ok(body, null));
                continue;
            }
            seq++;
            queue.Add(new Req { Seq = seq, Body = body });
            if (op == "shutdown") break;
        }
        queue.CompleteAdding();
        worker.Join(1500);
    }

    static void Work(BlockingCollection<Req> queue)
    {
        foreach (var r in queue.GetConsumingEnumerable())
        {
            Dictionary<string, object> res;
            try
            {
                Interlocked.Exchange(ref CurrentSeq, r.Seq);
                if (r.Seq <= Interlocked.Read(ref CancelUpTo) && Str(r.Body, "op") == "input") res = Fail(r.Body, "cancelled", null);
                else res = Handle(r.Body);
            }
            catch (Exception ex) { res = Fail(r.Body, "internal", ex.GetType().Name); }
            Write(res);
            if (Str(r.Body, "op") == "shutdown") { Environment.Exit(0); }
        }
    }

    static bool Cancelled() { return Interlocked.Read(ref CurrentSeq) <= Interlocked.Read(ref CancelUpTo); }

    static void Write(Dictionary<string, object> d)
    {
        lock (OutLock) { Out.WriteLine(Json.Serialize(d)); }
    }

    static Dictionary<string, object> Ok(Dictionary<string, object> req, Dictionary<string, object> extra)
    {
        var d = extra ?? new Dictionary<string, object>();
        d["id"] = req == null ? null : Get(req, "id");
        d["ok"] = true;
        return d;
    }

    static Dictionary<string, object> Fail(Dictionary<string, object> req, string error, string detail)
    {
        var d = new Dictionary<string, object>();
        d["id"] = req == null ? null : Get(req, "id");
        d["ok"] = false;
        d["error"] = error;
        if (detail != null) d["detail"] = detail;
        return d;
    }

    static object Get(Dictionary<string, object> d, string k) { object v; return d != null && d.TryGetValue(k, out v) ? v : null; }
    static string Str(Dictionary<string, object> d, string k) { object v = Get(d, k); return v == null ? "" : Convert.ToString(v); }
    static Dictionary<string, object> Obj(Dictionary<string, object> d, string k) { return Get(d, k) as Dictionary<string, object>; }
    static double Num(Dictionary<string, object> d, string k, double dflt)
    {
        object v = Get(d, k);
        if (v == null) return dflt;
        try { return Convert.ToDouble(v, System.Globalization.CultureInfo.InvariantCulture); } catch { return dflt; }
    }

    static Dictionary<string, object> Handle(Dictionary<string, object> req)
    {
        string op = Str(req, "op");
        switch (op)
        {
            case "hello": return OpHello(req);
            case "list_windows": return OpListWindows(req);
            case "attach": return OpAttach(req);
            case "activate": return OpActivate(req);
            case "observe": return OpObserve(req);
            case "input": return OpInput(req);
            case "shutdown": return Ok(req, null);
            default: return Fail(req, "unknown_op", null);
        }
    }

    // ---------- window facts ----------

    static IntPtr ParseHwnd(Dictionary<string, object> req)
    {
        long v;
        return long.TryParse(Str(req, "hwnd"), out v) ? new IntPtr(v) : IntPtr.Zero;
    }

    static string TextOf(IntPtr h)
    {
        int n = GetWindowTextLength(h);
        if (n <= 0) return "";
        var sb = new StringBuilder(n + 1);
        GetWindowText(h, sb, sb.Capacity);
        return sb.ToString();
    }

    static string ClassOf(IntPtr h)
    {
        var sb = new StringBuilder(256);
        GetClassName(h, sb, sb.Capacity);
        return sb.ToString();
    }

    static uint PidOf(IntPtr h) { uint pid; GetWindowThreadProcessId(h, out pid); return pid; }

    static string PathOf(uint pid)
    {
        IntPtr p = OpenProcess(0x1000, false, pid);
        if (p == IntPtr.Zero) return "";
        try
        {
            var sb = new StringBuilder(1024);
            uint size = (uint)sb.Capacity;
            return QueryFullProcessImageName(p, 0, sb, ref size) ? sb.ToString() : "";
        }
        finally { CloseHandle(p); }
    }

    // True when elevated, or when the process cannot be inspected (treated as higher integrity).
    static bool IsElevatedPid(uint pid)
    {
        IntPtr p = OpenProcess(0x1000, false, pid);
        if (p == IntPtr.Zero) return true;
        try
        {
            IntPtr tok;
            if (!OpenProcessToken(p, 8, out tok)) return true;
            try
            {
                int elevated, ret;
                if (!GetTokenInformation(tok, 20, out elevated, 4, out ret)) return true;
                return elevated != 0;
            }
            finally { CloseHandle(tok); }
        }
        finally { CloseHandle(p); }
    }

    static string StartOf(uint pid)
    {
        try { return Process.GetProcessById((int)pid).StartTime.ToFileTimeUtc().ToString(); } catch { return ""; }
    }

    static int DpiOf(IntPtr h)
    {
        try { uint d = GetDpiForWindow(h); return d == 0 ? 96 : (int)d; } catch { return 96; }
    }

    static Dictionary<string, object> RectObj(int l, int t, int r, int b)
    {
        var d = new Dictionary<string, object>();
        d["x"] = l; d["y"] = t; d["width"] = r - l; d["height"] = b - t;
        return d;
    }

    static Dictionary<string, object> MonitorOf(IntPtr h)
    {
        IntPtr m = MonitorFromWindow(h, 2);
        var d = new Dictionary<string, object>();
        d["id"] = m.ToInt64().ToString();
        var mi = new MONITORINFO(); mi.cbSize = Marshal.SizeOf(typeof(MONITORINFO));
        if (m != IntPtr.Zero && GetMonitorInfo(m, ref mi)) d["bounds"] = RectObj(mi.rcMonitor.Left, mi.rcMonitor.Top, mi.rcMonitor.Right, mi.rcMonitor.Bottom);
        uint dx = 96, dy = 96;
        try { GetDpiForMonitor(m, 0, out dx, out dy); } catch { }
        d["dpi"] = (int)dx;
        return d;
    }

    static List<object> AllMonitors()
    {
        var list = new List<object>();
        EnumDisplayMonitors(IntPtr.Zero, IntPtr.Zero, delegate (IntPtr m, IntPtr hdc, ref RECT r, IntPtr l)
        {
            var d = new Dictionary<string, object>();
            d["id"] = m.ToInt64().ToString();
            d["bounds"] = RectObj(r.Left, r.Top, r.Right, r.Bottom);
            uint dx = 96, dy = 96;
            try { GetDpiForMonitor(m, 0, out dx, out dy); } catch { }
            d["dpi"] = (int)dx;
            list.Add(d);
            return true;
        }, IntPtr.Zero);
        return list;
    }

    static bool IsCloaked(IntPtr h)
    {
        try { int v; return DwmGetWindowAttribute(h, 14, out v, 4) == 0 && v != 0; } catch { return false; }
    }

    static Dictionary<string, object> Describe(IntPtr h)
    {
        RECT r; GetWindowRect(h, out r);
        uint pid = PidOf(h);
        var d = new Dictionary<string, object>();
        d["hwnd"] = h.ToInt64().ToString();
        d["title"] = TextOf(h);
        d["pid"] = (int)pid;
        d["process"] = Path.GetFileName(PathOf(pid));
        d["bounds"] = RectObj(r.Left, r.Top, r.Right, r.Bottom);
        d["dpi"] = DpiOf(h);
        d["monitor"] = MonitorOf(h);
        d["minimized"] = IsIconic(h);
        d["elevated"] = IsElevatedPid(pid);
        return d;
    }

    // ---------- ops ----------

    static Dictionary<string, object> OpHello(Dictionary<string, object> req)
    {
        var d = new Dictionary<string, object>();
        d["version"] = 1;
        d["pid"] = Process.GetCurrentProcess().Id;
        d["elevated"] = IsElevatedPid((uint)Process.GetCurrentProcess().Id);
        return Ok(req, d);
    }

    static Dictionary<string, object> OpListWindows(Dictionary<string, object> req)
    {
        uint exclude = (uint)Num(req, "excludePid", 0);
        var list = new List<object>();
        EnumWindows(delegate (IntPtr h, IntPtr l)
        {
            if (!IsWindowVisible(h) || IsCloaked(h)) return true;
            if (GetWindow(h, GW_OWNER) != IntPtr.Zero) return true;
            if ((GetWindowLong(h, -20) & 0x80) != 0) return true; // tool window
            if (GetWindowTextLength(h) <= 0) return true;
            if (exclude != 0 && PidOf(h) == exclude) return true;
            RECT r; GetWindowRect(h, out r);
            if (r.Right - r.Left < 80 || r.Bottom - r.Top < 60) return true;
            list.Add(Describe(h));
            return list.Count < 60;
        }, IntPtr.Zero);
        var d = new Dictionary<string, object>();
        d["windows"] = list;
        return Ok(req, d);
    }

    static Dictionary<string, object> OpAttach(Dictionary<string, object> req)
    {
        IntPtr h = ParseHwnd(req);
        if (h == IntPtr.Zero || !IsWindow(h)) return Fail(req, "lost", null);
        var d = Describe(h);
        if ((bool)d["elevated"] && !IsElevatedPid((uint)Process.GetCurrentProcess().Id)) return Fail(req, "elevated", null);
        d["start"] = StartOf((uint)(int)d["pid"]);
        d["path"] = PathOf((uint)(int)d["pid"]);
        return Ok(req, d);
    }

    static Dictionary<string, object> OpActivate(Dictionary<string, object> req)
    {
        IntPtr h = ParseHwnd(req);
        if (h == IntPtr.Zero || !IsWindow(h)) return Fail(req, "lost", null);
        if (IsIconic(h)) ShowWindow(h, SW_RESTORE);
        PullOnScreen(h);
        IntPtr fg = GetForegroundWindow();
        uint me = GetCurrentThreadId();
        uint fgThread = fg == IntPtr.Zero ? 0 : GetWindowThreadProcessId(fg, out _unused);
        bool attached = false;
        if (fgThread != 0 && fgThread != me) attached = AttachThreadInput(me, fgThread, true);
        // Windows blocks background processes from taking focus. A bare Alt tap lifts that block.
        SendKey(0x12, 0, KEYEVENTF_KEYUP);
        if (!SetForegroundWindow(h)) SwitchToThisWindow(h, true);
        if (attached) AttachThreadInput(me, fgThread, false);
        Thread.Sleep(150);
        var d = new Dictionary<string, object>();
        d["foreground"] = GetForegroundWindow() == h;
        return Ok(req, d);
    }
    static uint _unused;

    // A window that is mostly off every monitor cannot be seen or verified. Move it onto the nearest one.
    // Only runs from "activate", which the user triggers by picking or resuming.
    static void PullOnScreen(IntPtr h)
    {
        RECT r; if (!GetWindowRect(h, out r)) return;
        IntPtr m = MonitorFromWindow(h, 2);
        var mi = new MONITORINFO(); mi.cbSize = Marshal.SizeOf(typeof(MONITORINFO));
        if (m == IntPtr.Zero || !GetMonitorInfo(m, ref mi)) return;
        long w = r.Right - r.Left, ht = r.Bottom - r.Top;
        long ix = Math.Max(0, Math.Min(r.Right, mi.rcWork.Right) - Math.Max(r.Left, mi.rcWork.Left));
        long iy = Math.Max(0, Math.Min(r.Bottom, mi.rcWork.Bottom) - Math.Max(r.Top, mi.rcWork.Top));
        if (w <= 0 || ht <= 0 || ix * iy * 2 >= w * ht) return;
        int nw = (int)Math.Min(w, mi.rcWork.Right - mi.rcWork.Left - 80);
        int nh = (int)Math.Min(ht, mi.rcWork.Bottom - mi.rcWork.Top - 80);
        SetWindowPos(h, IntPtr.Zero, mi.rcWork.Left + 40, mi.rcWork.Top + 40, nw, nh, 0x0004 | 0x0010);
    }

    // Visible windows owned by the target, for example a Save As dialog.
    static List<IntPtr> OwnedWindows(IntPtr main)
    {
        var list = new List<IntPtr>();
        EnumWindows(delegate (IntPtr h, IntPtr l)
        {
            if (h == main || !IsWindowVisible(h)) return true;
            if (GetAncestor(h, GA_ROOTOWNER) == main) list.Add(h);
            return true;
        }, IntPtr.Zero);
        return list;
    }

    static IntPtr ActiveWindow(IntPtr main, List<IntPtr> owned)
    {
        foreach (var w in owned)
            if (ClassOf(w) == "#32770" && GetWindow(w, GW_OWNER) == main) return w;
        return main;
    }

    // Returns null when safe, else an error code. Runs before every input.
    static string VerifyBeforeInput(IntPtr main, Dictionary<string, object> expect, out IntPtr active, out string detail)
    {
        active = main; detail = null;
        if (main == IntPtr.Zero || !IsWindow(main)) return "lost";
        uint pid = PidOf(main);
        if ((int)pid != (int)Num(expect, "pid", -1)) { detail = "pid"; return "target_changed"; }
        string path = PathOf(pid);
        if (!string.Equals(path, Str(expect, "path"), StringComparison.OrdinalIgnoreCase)) { detail = "process"; return "target_changed"; }
        string start = StartOf(pid);
        if (Str(expect, "start").Length > 0 && start != Str(expect, "start")) { detail = "process_start"; return "target_changed"; }
        if (IsElevatedPid(pid) && !IsElevatedPid((uint)Process.GetCurrentProcess().Id)) return "elevated";
        if (IsIconic(main)) { detail = "minimized"; return "target_changed"; }
        RECT r; GetWindowRect(main, out r);
        var eb = Obj(expect, "bounds");
        if (eb == null || r.Left != (int)Num(eb, "x", -99999) || r.Top != (int)Num(eb, "y", -99999)
            || (r.Right - r.Left) != (int)Num(eb, "width", -1) || (r.Bottom - r.Top) != (int)Num(eb, "height", -1)) { detail = "bounds"; return "target_changed"; }
        if (DpiOf(main) != (int)Num(expect, "dpi", -1)) { detail = "dpi"; return "target_changed"; }
        var mon = MonitorOf(main);
        if (Convert.ToString(mon["id"]) != Str(expect, "monitor")) { detail = "monitor"; return "target_changed"; }
        var owned = OwnedWindows(main);
        active = ActiveWindow(main, owned);
        if (active.ToInt64().ToString() != Str(expect, "active")) { detail = "dialog"; return "target_changed"; }
        if (active == main && !IsWindowEnabled(main)) { detail = "unexpected_dialog"; return "target_changed"; }
        IntPtr fg = GetForegroundWindow();
        if (fg != active && fg != main && GetAncestor(fg, GA_ROOTOWNER) != main) { detail = "focus"; return "target_changed"; }
        return null;
    }

    // ---------- observe ----------

    static Dictionary<string, object> OpObserve(Dictionary<string, object> req)
    {
        IntPtr main = ParseHwnd(req);
        if (main == IntPtr.Zero || !IsWindow(main)) return Fail(req, "lost", null);
        var d = Describe(main);
        d["monitors"] = AllMonitors();
        var owned = OwnedWindows(main);
        IntPtr active = ActiveWindow(main, owned);
        d["active"] = active.ToInt64().ToString();
        var dialogs = new List<object>();
        foreach (var w in owned) { var di = new Dictionary<string, object>(); di["hwnd"] = w.ToInt64().ToString(); di["title"] = TextOf(w); di["class"] = ClassOf(w); dialogs.Add(di); }
        d["dialogs"] = dialogs;
        d["blocked"] = active == main && !IsWindowEnabled(main);
        IntPtr fg = GetForegroundWindow();
        d["foreground"] = fg == active || fg == main || GetAncestor(fg, GA_ROOTOWNER) == main;
        bool elevated = (bool)d["elevated"];
        if (elevated && !IsElevatedPid((uint)Process.GetCurrentProcess().Id)) { d["controls"] = new List<object>(); return Ok(req, d); }

        d["controls"] = ReadControls(active);

        if (Convert.ToBoolean(Get(req, "image")) && !IsIconic(main))
        {
            string err;
            string img = CaptureWindow(main, out err);
            if (img != null) d["image"] = img; else d["imageError"] = err;
        }
        return Ok(req, d);
    }

    static string RoleOf(ControlType t)
    {
        string n = t.ProgrammaticName;
        int i = n.LastIndexOf('.');
        return (i >= 0 ? n.Substring(i + 1) : n).ToLowerInvariant();
    }

    static bool Prop(AutomationElement e, AutomationProperty p)
    {
        try { object v = e.GetCachedPropertyValue(p); return v is bool && (bool)v; } catch { return false; }
    }

    static string Clip(string s, int n) { return s == null ? "" : (s.Length > n ? s.Substring(0, n) : s); }

    static string HashOf(string s)
    {
        using (var sha = SHA1.Create()) return BitConverter.ToString(sha.ComputeHash(Encoding.UTF8.GetBytes(s ?? ""))).Replace("-", "").Substring(0, 16).ToLowerInvariant();
    }

    static List<object> ReadControls(IntPtr active)
    {
        var result = new List<object>();
        var refs = new Dictionary<string, AutomationElement>();
        AutomationElement root;
        try { root = AutomationElement.FromHandle(active); } catch { Refs = refs; return result; }

        var cr = new CacheRequest();
        cr.Add(AutomationElement.NameProperty);
        cr.Add(AutomationElement.ControlTypeProperty);
        cr.Add(AutomationElement.BoundingRectangleProperty);
        cr.Add(AutomationElement.IsEnabledProperty);
        cr.Add(AutomationElement.IsOffscreenProperty);
        cr.Add(AutomationElement.IsPasswordProperty);
        cr.Add(AutomationElement.IsKeyboardFocusableProperty);
        cr.Add(AutomationElement.IsInvokePatternAvailableProperty);
        cr.Add(AutomationElement.IsValuePatternAvailableProperty);
        cr.Add(AutomationElement.IsTogglePatternAvailableProperty);
        cr.Add(AutomationElement.IsSelectionItemPatternAvailableProperty);
        cr.Add(AutomationElement.IsExpandCollapsePatternAvailableProperty);
        cr.Add(AutomationElement.IsScrollPatternAvailableProperty);
        cr.Add(AutomationElement.IsTextPatternAvailableProperty);
        cr.TreeFilter = Automation.ControlViewCondition;

        var sw = Stopwatch.StartNew();
        int nodes = 0, n = 0;
        var stack = new Stack<KeyValuePair<AutomationElement, int>>();
        using (cr.Activate())
        {
            var walker = TreeWalker.ControlViewWalker;
            var kids = new List<AutomationElement>();
            AutomationElement c;
            try { c = walker.GetFirstChild(root, cr); } catch { c = null; }
            while (c != null) { kids.Add(c); try { c = walker.GetNextSibling(c, cr); } catch { c = null; } }
            for (int i = kids.Count - 1; i >= 0; i--) stack.Push(new KeyValuePair<AutomationElement, int>(kids[i], 1));

            while (stack.Count > 0 && nodes < MAX_NODES && sw.ElapsedMilliseconds < 2500 && n < MAX_CONTROLS)
            {
                var kv = stack.Pop();
                var el = kv.Key; int depth = kv.Value;
                nodes++;
                try
                {
                    bool offscreen = Prop(el, AutomationElement.IsOffscreenProperty);
                    if (offscreen) continue;
                    string role = RoleOf((ControlType)el.GetCachedPropertyValue(AutomationElement.ControlTypeProperty));
                    string name = Clip(Convert.ToString(el.GetCachedPropertyValue(AutomationElement.NameProperty)), 160);
                    var br = (System.Windows.Rect)el.GetCachedPropertyValue(AutomationElement.BoundingRectangleProperty);
                    bool password = Prop(el, AutomationElement.IsPasswordProperty);
                    var actions = new List<object>();
                    if (Prop(el, AutomationElement.IsInvokePatternAvailableProperty)) actions.Add("invoke");
                    if (Prop(el, AutomationElement.IsTogglePatternAvailableProperty)) actions.Add("toggle");
                    if (Prop(el, AutomationElement.IsSelectionItemPatternAvailableProperty)) actions.Add("select");
                    if (Prop(el, AutomationElement.IsExpandCollapsePatternAvailableProperty)) actions.Add("expand");
                    if (Prop(el, AutomationElement.IsValuePatternAvailableProperty)) actions.Add("value");
                    if (Prop(el, AutomationElement.IsScrollPatternAvailableProperty)) actions.Add("scroll");
                    if (Prop(el, AutomationElement.IsTextPatternAvailableProperty)) actions.Add("text");
                    if (Prop(el, AutomationElement.IsKeyboardFocusableProperty)) actions.Add("focus");
                    bool interesting = actions.Count > 0 || (name.Length > 0 && (role == "text" || role == "listitem" || role == "image"));
                    if (interesting && !br.IsEmpty && br.Width > 0 && br.Height > 0)
                    {
                        string rf = "e" + (n + 1);
                        refs[rf] = el;
                        n++;
                        var d = new Dictionary<string, object>();
                        d["ref"] = rf;
                        d["role"] = password ? "password" : role;
                        d["name"] = name;
                        d["enabled"] = Prop(el, AutomationElement.IsEnabledProperty);
                        d["bounds"] = RectObj((int)br.Left, (int)br.Top, (int)(br.Left + br.Width), (int)(br.Top + br.Height));
                        d["actions"] = actions;
                        if (!password && (role == "edit" || role == "document" || role == "combobox" || role == "slider" || role == "spinner") && n < 40)
                        {
                            string v = ReadValue(el);
                            if (v != null) { d["value"] = Clip(v, 300); d["vh"] = HashOf(v); d["vlen"] = v.Length; }
                        }
                        result.Add(d);
                    }
                    if (depth < 14)
                    {
                        var ch = new List<AutomationElement>();
                        AutomationElement k;
                        try { k = walker.GetFirstChild(el, cr); } catch { k = null; }
                        while (k != null && ch.Count < 200) { ch.Add(k); try { k = walker.GetNextSibling(k, cr); } catch { k = null; } }
                        for (int i = ch.Count - 1; i >= 0; i--) stack.Push(new KeyValuePair<AutomationElement, int>(ch[i], depth + 1));
                    }
                }
                catch { }
            }
        }
        Refs = refs;
        return result;
    }

    static string ReadValue(AutomationElement el)
    {
        try
        {
            object p;
            if (el.TryGetCurrentPattern(ValuePattern.Pattern, out p)) return ((ValuePattern)p).Current.Value ?? "";
            if (el.TryGetCurrentPattern(TextPattern.Pattern, out p)) return ((TextPattern)p).DocumentRange.GetText(100000) ?? "";
        }
        catch { }
        return null;
    }

    // ---------- window capture (never the whole display) ----------

    static string CaptureWindow(IntPtr h, out string error)
    {
        error = null;
        uint aff;
        if (GetWindowDisplayAffinity(h, out aff) && aff != 0) { error = "capture_blocked"; return null; }
        RECT r; GetWindowRect(h, out r);
        int w = r.Right - r.Left, ht = r.Bottom - r.Top;
        if (w <= 0 || ht <= 0) { error = "zero_bounds"; return null; }
        try
        {
            using (var bmp = new Bitmap(w, ht, PixelFormat.Format32bppArgb))
            {
                using (var g = Graphics.FromImage(bmp))
                {
                    IntPtr hdc = g.GetHdc();
                    bool ok;
                    try { ok = PrintWindow(h, hdc, PW_RENDERFULLCONTENT); } finally { g.ReleaseHdc(hdc); }
                    if (!ok) { error = "capture_failed"; return null; }
                }
                if (IsBlank(bmp)) { error = "capture_blocked"; return null; }
                Bitmap outBmp = bmp;
                Bitmap scaled = null;
                if (w > MAX_IMAGE_WIDTH)
                {
                    int nh = (int)((double)ht * MAX_IMAGE_WIDTH / w);
                    scaled = new Bitmap(MAX_IMAGE_WIDTH, Math.Max(1, nh));
                    using (var g2 = Graphics.FromImage(scaled)) { g2.DrawImage(bmp, 0, 0, scaled.Width, scaled.Height); }
                    outBmp = scaled;
                }
                try
                {
                    using (var ms = new MemoryStream()) { outBmp.Save(ms, ImageFormat.Png); return Convert.ToBase64String(ms.ToArray()); }
                }
                finally { if (scaled != null) scaled.Dispose(); }
            }
        }
        catch { error = "capture_failed"; return null; }
    }

    // A window that is protected or cloaked often returns a uniform black or transparent frame.
    static bool IsBlank(Bitmap bmp)
    {
        int stepX = Math.Max(1, bmp.Width / 24), stepY = Math.Max(1, bmp.Height / 24);
        Color first = bmp.GetPixel(0, 0);
        for (int y = 0; y < bmp.Height; y += stepY)
            for (int x = 0; x < bmp.Width; x += stepX)
            {
                Color c = bmp.GetPixel(x, y);
                if (c.ToArgb() != first.ToArgb()) return false;
            }
        return first.R < 8 && first.G < 8 && first.B < 8 || first.A == 0;
    }

    // ---------- input ----------

    static Dictionary<string, object> OpInput(Dictionary<string, object> req)
    {
        IntPtr main = ParseHwnd(req);
        var expect = Obj(req, "expect");
        var action = Obj(req, "action");
        if (expect == null || action == null) return Fail(req, "bad_request", null);
        IntPtr active; string detail;
        string bad = VerifyBeforeInput(main, expect, out active, out detail);
        if (bad != null) return Fail(req, bad, detail);
        if (Cancelled()) return Fail(req, "cancelled", null);

        string kind = Str(action, "kind");
        string rf = Str(action, "ref");
        AutomationElement el = null;
        if (rf.Length > 0)
        {
            if (!Refs.TryGetValue(rf, out el)) return Fail(req, "stale_ref", null);
            string bad2 = CheckElement(el, main);
            if (bad2 != null) return Fail(req, bad2, null);
        }
        var d = new Dictionary<string, object>();
        switch (kind)
        {
            case "click": return DoClick(req, main, active, el, d);
            case "type": return DoType(req, main, active, el, Str(action, "text"), false, d);
            case "fill": return DoType(req, main, active, el, Str(action, "text"), true, d);
            case "key": return DoKey(req, main, active, Str(action, "keys"), d);
            case "scroll": return DoScroll(req, main, active, el, Num(action, "dx", 0), Num(action, "dy", 0), d);
            default: return Fail(req, "unsupported", kind);
        }
    }

    static string CheckElement(AutomationElement el, IntPtr main)
    {
        try
        {
            if (el.Current.IsOffscreen) return "stale_ref";
            if (!el.Current.IsEnabled) return "disabled";
            var b = el.Current.BoundingRectangle;
            RECT r; GetWindowRect(main, out r);
            double cx = b.Left + b.Width / 2, cy = b.Top + b.Height / 2;
            if (b.IsEmpty || cx < r.Left || cx > r.Right || cy < r.Top || cy > r.Bottom) return "outside_window";
            return null;
        }
        catch { return "stale_ref"; }
    }

    static bool ForegroundOk(IntPtr main, IntPtr active)
    {
        IntPtr fg = GetForegroundWindow();
        return fg == active || fg == main || GetAncestor(fg, GA_ROOTOWNER) == main;
    }

    static Dictionary<string, object> DoClick(Dictionary<string, object> req, IntPtr main, IntPtr active, AutomationElement el, Dictionary<string, object> d)
    {
        if (el == null) return Fail(req, "no_target", null);
        try
        {
            object p;
            if (el.TryGetCurrentPattern(InvokePattern.Pattern, out p)) { ((InvokePattern)p).Invoke(); d["via"] = "invoke"; return Ok(req, d); }
            if (el.TryGetCurrentPattern(SelectionItemPattern.Pattern, out p)) { ((SelectionItemPattern)p).Select(); d["via"] = "select"; return Ok(req, d); }
            if (el.TryGetCurrentPattern(TogglePattern.Pattern, out p)) { ((TogglePattern)p).Toggle(); d["via"] = "toggle"; return Ok(req, d); }
            if (el.TryGetCurrentPattern(ExpandCollapsePattern.Pattern, out p))
            {
                var ec = (ExpandCollapsePattern)p;
                if (ec.Current.ExpandCollapseState == ExpandCollapseState.Collapsed) ec.Expand(); else ec.Collapse();
                d["via"] = "expand"; return Ok(req, d);
            }
        }
        catch (Exception ex) { return Fail(req, "action_failed", ex.GetType().Name); }

        // Fallback: validated pointer click at the control center.
        var b = el.Current.BoundingRectangle;
        int x = (int)(b.Left + b.Width / 2), y = (int)(b.Top + b.Height / 2);
        string occ = CheckPoint(main, active, x, y);
        if (occ != null) return Fail(req, occ, null);
        if (!ForegroundOk(main, active)) return Fail(req, "target_changed", "focus");
        SetCursorPos(x, y);
        SendMouse(MOUSEEVENTF_LEFTDOWN, 0);
        SendMouse(MOUSEEVENTF_LEFTUP, 0);
        d["via"] = "pointer";
        return Ok(req, d);
    }

    // The point must be inside the target window and the window under it must belong to the target.
    static string CheckPoint(IntPtr main, IntPtr active, int x, int y)
    {
        RECT r; GetWindowRect(main, out r);
        if (x < r.Left || x >= r.Right || y < r.Top || y >= r.Bottom) return "outside_window";
        var pt = new POINT(); pt.X = x; pt.Y = y;
        IntPtr under = GetAncestor(WindowFromPoint(pt), GA_ROOT);
        if (under != main && under != active && GetAncestor(under, GA_ROOTOWNER) != main) return "occluded";
        return null;
    }

    static void SendMouse(uint flags, int data)
    {
        var inp = new INPUT[1];
        inp[0].type = INPUT_MOUSE;
        inp[0].U.mi.dwFlags = flags;
        inp[0].U.mi.mouseData = (uint)data;
        SendInput(1, inp, Marshal.SizeOf(typeof(INPUT)));
    }

    static void SendKey(ushort vk, ushort scan, uint flags)
    {
        var inp = new INPUT[1];
        inp[0].type = INPUT_KEYBOARD;
        inp[0].U.ki.wVk = vk;
        inp[0].U.ki.wScan = scan;
        inp[0].U.ki.dwFlags = flags;
        SendInput(1, inp, Marshal.SizeOf(typeof(INPUT)));
    }

    static Dictionary<string, object> DoType(Dictionary<string, object> req, IntPtr main, IntPtr active, AutomationElement el, string text, bool replace, Dictionary<string, object> d)
    {
        if (text.Length > MAX_TEXT) return Fail(req, "text_too_long", null);
        if (el != null)
        {
            try { if (el.Current.IsPassword) return Fail(req, "sensitive", null); } catch { }
            if (replace)
            {
                try
                {
                    object p;
                    if (el.TryGetCurrentPattern(ValuePattern.Pattern, out p) && !((ValuePattern)p).Current.IsReadOnly)
                    {
                        ((ValuePattern)p).SetValue(text);
                        d["via"] = "value";
                        return Ok(req, d);
                    }
                }
                catch { }
            }
            try { el.SetFocus(); } catch { return Fail(req, "focus_failed", null); }
            Thread.Sleep(60);
        }
        if (!ForegroundOk(main, active)) return Fail(req, "target_changed", "focus");
        if (replace) { Chord(new ushort[] { 0x11 }, 0x41); Thread.Sleep(30); }
        int typed = 0;
        foreach (char ch in text)
        {
            if (Cancelled()) { d["typed"] = typed; return Fail2(req, "cancelled", d); }
            if (typed % 16 == 0 && typed > 0 && !ForegroundOk(main, active)) { d["typed"] = typed; return Fail2(req, "target_changed", d); }
            if (ch == '\n') { SendKey(0x0D, 0, 0); SendKey(0x0D, 0, KEYEVENTF_KEYUP); }
            else if (ch == '\r') { }
            else { SendKey(0, ch, KEYEVENTF_UNICODE); SendKey(0, ch, KEYEVENTF_UNICODE | KEYEVENTF_KEYUP); }
            typed++;
            if (typed % 32 == 0) Thread.Sleep(5);
        }
        d["typed"] = typed;
        d["via"] = "keys";
        return Ok(req, d);
    }

    static Dictionary<string, object> Fail2(Dictionary<string, object> req, string error, Dictionary<string, object> extra)
    {
        extra["id"] = Get(req, "id"); extra["ok"] = false; extra["error"] = error;
        return extra;
    }

    static void Chord(ushort[] mods, ushort vk)
    {
        foreach (var m in mods) SendKey(m, 0, 0);
        SendKey(vk, 0, 0); SendKey(vk, 0, KEYEVENTF_KEYUP);
        for (int i = mods.Length - 1; i >= 0; i--) SendKey(mods[i], 0, KEYEVENTF_KEYUP);
    }

    static ushort NamedKey(string k)
    {
        switch (k.ToLowerInvariant())
        {
            case "enter": return 0x0D;
            case "tab": return 0x09;
            case "escape": return 0x1B;
            case "backspace": return 0x08;
            case "delete": return 0x2E;
            case "space": return 0x20;
            case "arrowup": return 0x26;
            case "arrowdown": return 0x28;
            case "arrowleft": return 0x25;
            case "arrowright": return 0x27;
            case "pageup": return 0x21;
            case "pagedown": return 0x22;
            case "home": return 0x24;
            case "end": return 0x23;
        }
        if (k.Length == 1)
        {
            char c = char.ToUpperInvariant(k[0]);
            if ((c >= 'A' && c <= 'Z') || (c >= '0' && c <= '9')) return (ushort)c;
        }
        return 0;
    }

    static Dictionary<string, object> DoKey(Dictionary<string, object> req, IntPtr main, IntPtr active, string keys, Dictionary<string, object> d)
    {
        var parts = keys.Split('+');
        var mods = new List<ushort>();
        for (int i = 0; i < parts.Length - 1; i++)
        {
            string m = parts[i].ToLowerInvariant();
            if (m == "ctrl") mods.Add(0x11); else if (m == "shift") mods.Add(0x10); else if (m == "alt") mods.Add(0x12);
            else return Fail(req, "bad_key", null);
        }
        ushort vk = NamedKey(parts[parts.Length - 1]);
        if (vk == 0) return Fail(req, "bad_key", null);
        // Window-closing and quit chords are never sent, even if a caller forgets to filter them.
        string low = keys.ToLowerInvariant();
        if (low == "alt+f4" || low == "ctrl+w" || low == "ctrl+q" || low == "ctrl+shift+q" || low == "ctrl+shift+w") return Fail(req, "blocked_key", null);
        if (!ForegroundOk(main, active)) return Fail(req, "target_changed", "focus");
        Chord(mods.ToArray(), vk);
        d["via"] = "keys";
        return Ok(req, d);
    }

    static Dictionary<string, object> DoScroll(Dictionary<string, object> req, IntPtr main, IntPtr active, AutomationElement el, double dx, double dy, Dictionary<string, object> d)
    {
        if (el != null)
        {
            try
            {
                object p;
                if (el.TryGetCurrentPattern(ScrollPattern.Pattern, out p))
                {
                    var sp = (ScrollPattern)p;
                    var h = dx > 0 ? ScrollAmount.LargeIncrement : dx < 0 ? ScrollAmount.LargeDecrement : ScrollAmount.NoAmount;
                    var v = dy > 0 ? ScrollAmount.LargeIncrement : dy < 0 ? ScrollAmount.LargeDecrement : ScrollAmount.NoAmount;
                    sp.Scroll(sp.Current.HorizontallyScrollable ? h : ScrollAmount.NoAmount, sp.Current.VerticallyScrollable ? v : ScrollAmount.NoAmount);
                    d["via"] = "pattern";
                    return Ok(req, d);
                }
            }
            catch (Exception ex) { return Fail(req, "action_failed", ex.GetType().Name); }
        }
        RECT r; GetWindowRect(main, out r);
        int x = (r.Left + r.Right) / 2, y = (r.Top + r.Bottom) / 2;
        if (el != null) { var b = el.Current.BoundingRectangle; x = (int)(b.Left + b.Width / 2); y = (int)(b.Top + b.Height / 2); }
        string occ = CheckPoint(main, active, x, y);
        if (occ != null) return Fail(req, occ, null);
        if (!ForegroundOk(main, active)) return Fail(req, "target_changed", "focus");
        SetCursorPos(x, y);
        if (dy != 0) SendMouse(MOUSEEVENTF_WHEEL, -Math.Sign(dy) * 120 * Math.Max(1, (int)Math.Min(10, Math.Abs(dy) / 100)));
        if (dx != 0) SendMouse(MOUSEEVENTF_HWHEEL, Math.Sign(dx) * 120 * Math.Max(1, (int)Math.Min(10, Math.Abs(dx) / 100)));
        d["via"] = "wheel";
        return Ok(req, d);
    }
}
