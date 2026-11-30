using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Drawing;
using System.Drawing.Imaging;
using System.IO;
using System.Runtime.InteropServices;
using System.Text;
using System.Web.Script.Serialization;

public static class CaptureBridge
{
    private const uint WDA_NONE = 0x00000000;
    private const uint WDA_MONITOR = 0x00000001;
    private const uint WDA_EXCLUDEFROMCAPTURE = 0x00000011;

    private const uint PW_RENDERFULLCONTENT = 0x00000002;
    private const int DWMWA_CLOAKED = 14;
    private const int SRCCOPY = 0x00CC0020;

    [StructLayout(LayoutKind.Sequential)]
    private struct RECT
    {
        public int Left, Top, Right, Bottom;
    }

    private delegate bool EnumWindowsProc(IntPtr hWnd, IntPtr lParam);

    [DllImport("user32.dll")]
    private static extern bool SetProcessDPIAware();

    [DllImport("user32.dll")]
    private static extern bool EnumWindows(EnumWindowsProc lpEnumFunc, IntPtr lParam);

    [DllImport("user32.dll")]
    private static extern bool IsWindow(IntPtr hWnd);

    [DllImport("user32.dll")]
    private static extern bool IsWindowVisible(IntPtr hWnd);

    [DllImport("user32.dll")]
    private static extern bool IsIconic(IntPtr hWnd);

    [DllImport("user32.dll", CharSet = CharSet.Unicode)]
    private static extern int GetWindowText(IntPtr hWnd, StringBuilder lpString, int nMaxCount);

    [DllImport("user32.dll")]
    private static extern int GetWindowTextLength(IntPtr hWnd);

    [DllImport("user32.dll")]
    private static extern uint GetWindowThreadProcessId(IntPtr hWnd, out uint lpdwProcessId);

    [DllImport("user32.dll")]
    private static extern bool GetWindowRect(IntPtr hWnd, out RECT lpRect);

    [DllImport("user32.dll", SetLastError = true)]
    private static extern bool GetWindowDisplayAffinity(IntPtr hWnd, out uint pdwAffinity);

    [DllImport("user32.dll")]
    private static extern bool PrintWindow(IntPtr hwnd, IntPtr hdcBlt, uint nFlags);

    [DllImport("dwmapi.dll")]
    private static extern int DwmGetWindowAttribute(IntPtr hwnd, int dwAttribute, out int pvAttribute, int cbAttribute);

    [DllImport("gdi32.dll")]
    private static extern bool BitBlt(IntPtr hdcDest, int nXDest, int nYDest, int nWidth, int nHeight, IntPtr hdcSrc, int nXSrc, int nYSrc, int dwRop);

    [DllImport("user32.dll")]
    private static extern IntPtr GetDC(IntPtr hWnd);

    [DllImport("user32.dll")]
    private static extern int ReleaseDC(IntPtr hWnd, IntPtr hDC);

    private static readonly JavaScriptSerializer Json = new JavaScriptSerializer { MaxJsonLength = int.MaxValue };

    [STAThread]
    public static void Main()
    {
        try { SetProcessDPIAware(); } catch { }
        Console.InputEncoding = Encoding.UTF8;
        Console.OutputEncoding = Encoding.UTF8;

        string line;
        while ((line = Console.In.ReadLine()) != null)
        {
            line = line.Trim();
            if (line.Length == 0) continue;

            Dictionary<string, object> req = null;
            string requestId = "";
            try
            {
                req = Json.Deserialize<Dictionary<string, object>>(line);
                if (req != null && req.ContainsKey("requestId") && req["requestId"] != null)
                    requestId = req["requestId"].ToString();

                string op = req != null && req.ContainsKey("operation") && req["operation"] != null
                    ? req["operation"].ToString()
                    : "";

                if (op == "shutdown")
                {
                    WriteResponse(new Dictionary<string, object>
                    {
                        { "requestId", requestId },
                        { "success", true },
                        { "operation", "shutdown" }
                    });
                    break;
                }
                else if (op == "ping")
                {
                    WriteResponse(new Dictionary<string, object>
                    {
                        { "requestId", requestId },
                        { "success", true },
                        { "operation", "ping" },
                        { "pid", Process.GetCurrentProcess().Id }
                    });
                }
                else if (op == "list_windows")
                {
                    WriteResponse(HandleListWindows(requestId));
                }
                else if (op == "diagnose")
                {
                    IntPtr hwnd = ParseHwnd(req);
                    WriteResponse(HandleDiagnose(requestId, hwnd));
                }
                else if (op == "capture")
                {
                    WriteResponse(HandleCapture(requestId, req));
                }
                else
                {
                    WriteError(requestId, "ERR_UNKNOWN_OPERATION", "Unknown operation: " + op);
                }
            }
            catch (Exception ex)
            {
                WriteError(requestId, "ERR_INTERNAL", ex.Message);
            }
        }
    }

    private static void WriteResponse(Dictionary<string, object> resp)
    {
        Console.Out.WriteLine(Json.Serialize(resp));
        Console.Out.Flush();
    }

    private static void WriteError(string requestId, string code, string message)
    {
        WriteResponse(new Dictionary<string, object>
        {
            { "requestId", requestId },
            { "success", false },
            { "errorCode", code },
            { "error", message }
        });
    }

    private static IntPtr ParseHwnd(Dictionary<string, object> req)
    {
        if (req == null || !req.ContainsKey("target")) return IntPtr.Zero;
        var target = req["target"] as Dictionary<string, object>;
        if (target == null) return IntPtr.Zero;
        if (target.ContainsKey("windowHandle") && target["windowHandle"] != null)
        {
            string s = target["windowHandle"].ToString().Trim();
            long val;
            if (s.StartsWith("0x", StringComparison.OrdinalIgnoreCase))
            {
                if (long.TryParse(s.Substring(2), System.Globalization.NumberStyles.HexNumber, null, out val))
                    return new IntPtr(val);
            }
            else if (long.TryParse(s, out val))
            {
                return new IntPtr(val);
            }
        }
        return IntPtr.Zero;
    }

    private static string GetString(Dictionary<string, object> dict, string key, string fallback)
    {
        if (dict != null && dict.ContainsKey(key) && dict[key] != null)
            return dict[key].ToString();
        return fallback;
    }

    private static int GetInt(Dictionary<string, object> dict, string key, int fallback)
    {
        if (dict != null && dict.ContainsKey(key) && dict[key] != null)
        {
            int v;
            if (int.TryParse(dict[key].ToString(), out v)) return v;
        }
        return fallback;
    }

    private static Dictionary<string, object> InspectWindow(IntPtr hwnd)
    {
        var info = new Dictionary<string, object>();
        info["windowHandle"] = hwnd.ToInt64().ToString();

        if (hwnd == IntPtr.Zero || !IsWindow(hwnd))
        {
            info["exists"] = false;
            info["protectionStatus"] = "InvalidWindow";
            return info;
        }

        info["exists"] = true;
        uint pid;
        GetWindowThreadProcessId(hwnd, out pid);
        info["processId"] = (int)pid;

        int len = GetWindowTextLength(hwnd);
        var sb = new StringBuilder(len + 1);
        if (len > 0) GetWindowText(hwnd, sb, sb.Capacity);
        info["title"] = sb.ToString();

        bool visible = IsWindowVisible(hwnd);
        bool minimized = IsIconic(hwnd);
        int cloaked = 0;
        try { DwmGetWindowAttribute(hwnd, DWMWA_CLOAKED, out cloaked, Marshal.SizeOf(typeof(int))); } catch { }

        info["visible"] = visible;
        info["minimized"] = minimized;
        info["cloaked"] = cloaked != 0;

        RECT rect;
        GetWindowRect(hwnd, out rect);
        int w = Math.Max(0, rect.Right - rect.Left);
        int h = Math.Max(0, rect.Bottom - rect.Top);
        info["bounds"] = new Dictionary<string, object>
        {
            { "x", rect.Left },
            { "y", rect.Top },
            { "width", w },
            { "height", h }
        };

        uint affinity = 0;
        bool affinityOk = GetWindowDisplayAffinity(hwnd, out affinity);
        string affinityName = "WDA_UNKNOWN";
        string protectionStatus = "NoRestrictionDetected";

        if (affinityOk)
        {
            if (affinity == WDA_NONE)
            {
                affinityName = "WDA_NONE";
                protectionStatus = "NoRestrictionDetected";
            }
            else if (affinity == WDA_MONITOR)
            {
                affinityName = "WDA_MONITOR";
                protectionStatus = "ProtectedMonitorOnly";
            }
            else if (affinity == WDA_EXCLUDEFROMCAPTURE)
            {
                affinityName = "WDA_EXCLUDEFROMCAPTURE";
                protectionStatus = "ProtectedExcludeFromCapture";
            }
            else
            {
                affinityName = "0x" + affinity.ToString("X");
                protectionStatus = "ProtectedOther";
            }
        }
        else
        {
            int err = Marshal.GetLastWin32Error();
            info["affinityErrorCode"] = err;
        }

        if (minimized && protectionStatus == "NoRestrictionDetected")
            protectionStatus = "MinimizedWindow";
        else if ((!visible || cloaked != 0) && protectionStatus == "NoRestrictionDetected")
            protectionStatus = "InvisibleOrCloaked";
        else if ((w <= 0 || h <= 0) && protectionStatus == "NoRestrictionDetected")
            protectionStatus = "ZeroBounds";

        info["displayAffinity"] = affinityName;
        info["displayAffinityRaw"] = affinity;
        info["protectionStatus"] = protectionStatus;
        return info;
    }

    private static Dictionary<string, object> HandleListWindows(string requestId)
    {
        var list = new List<Dictionary<string, object>>();
        EnumWindows((hwnd, lParam) =>
        {
            if (!IsWindowVisible(hwnd)) return true;
            int len = GetWindowTextLength(hwnd);
            if (len <= 0) return true;
            var info = InspectWindow(hwnd);
            var bounds = info["bounds"] as Dictionary<string, object>;
            int w = Convert.ToInt32(bounds["width"]);
            int h = Convert.ToInt32(bounds["height"]);
            if (w > 40 && h > 40)
            {
                list.Add(info);
            }
            return true;
        }, IntPtr.Zero);

        return new Dictionary<string, object>
        {
            { "requestId", requestId },
            { "success", true },
            { "operation", "list_windows" },
            { "windows", list }
        };
    }

    private static Dictionary<string, object> HandleDiagnose(string requestId, IntPtr hwnd)
    {
        var diag = InspectWindow(hwnd);
        return new Dictionary<string, object>
        {
            { "requestId", requestId },
            { "success", (bool)diag["exists"] },
            { "operation", "diagnose" },
            { "diagnostics", diag }
        };
    }

    private static Dictionary<string, object> HandleCapture(string requestId, Dictionary<string, object> req)
    {
        var sw = Stopwatch.StartNew();
        string provider = GetString(req, "provider", "GdiScreen");
        IntPtr hwnd = ParseHwnd(req);

        Dictionary<string, object> diag = null;
        if (hwnd != IntPtr.Zero)
        {
            diag = InspectWindow(hwnd);
            if (!(bool)diag["exists"])
            {
                return new Dictionary<string, object>
                {
                    { "requestId", requestId },
                    { "success", false },
                    { "provider", provider },
                    { "errorCode", "ERR_INVALID_WINDOW" },
                    { "error", "Target window handle does not exist." },
                    { "diagnostics", diag }
                };
            }
            string pStatus = diag["protectionStatus"].ToString();
            if (pStatus == "ProtectedExcludeFromCapture" || pStatus == "ProtectedMonitorOnly")
            {
                return new Dictionary<string, object>
                {
                    { "requestId", requestId },
                    { "success", false },
                    { "provider", provider },
                    { "errorCode", "ERR_PROTECTED_CONTENT" },
                    { "error", "Window has OS display affinity protection (" + diag["displayAffinity"] + ")." },
                    { "diagnostics", diag }
                };
            }
            if (pStatus == "MinimizedWindow")
            {
                return new Dictionary<string, object>
                {
                    { "requestId", requestId },
                    { "success", false },
                    { "provider", provider },
                    { "errorCode", "ERR_MINIMIZED_WINDOW" },
                    { "error", "Target window is minimized and cannot be captured." },
                    { "diagnostics", diag }
                };
            }
            if (pStatus == "InvisibleOrCloaked" || pStatus == "ZeroBounds")
            {
                return new Dictionary<string, object>
                {
                    { "requestId", requestId },
                    { "success", false },
                    { "provider", provider },
                    { "errorCode", "ERR_INVISIBLE_WINDOW" },
                    { "error", "Target window is invisible, cloaked, or has zero bounds." },
                    { "diagnostics", diag }
                };
            }
        }
        else
        {
            diag = new Dictionary<string, object>
            {
                { "protectionStatus", "NoRestrictionDetected" }
            };
        }

        Bitmap bmp = null;
        try
        {
            if (provider == "PrintWindow" && hwnd != IntPtr.Zero)
            {
                bmp = CaptureWithPrintWindow(hwnd);
            }
            else if (provider == "GdiWindow" && hwnd != IntPtr.Zero)
            {
                var bounds = diag["bounds"] as Dictionary<string, object>;
                int x = Convert.ToInt32(bounds["x"]);
                int y = Convert.ToInt32(bounds["y"]);
                int w = Convert.ToInt32(bounds["width"]);
                int h = Convert.ToInt32(bounds["height"]);
                bmp = CaptureScreenRegion(x, y, w, h);
            }
            else
            {
                var region = req.ContainsKey("region") ? req["region"] as Dictionary<string, object> : null;
                int x = GetInt(region, "x", 0);
                int y = GetInt(region, "y", 0);
                int w = GetInt(region, "width", System.Windows.Forms.SystemInformation.VirtualScreen.Width);
                int h = GetInt(region, "height", System.Windows.Forms.SystemInformation.VirtualScreen.Height);
                if (region == null)
                {
                    x = System.Windows.Forms.SystemInformation.VirtualScreen.X;
                    y = System.Windows.Forms.SystemInformation.VirtualScreen.Y;
                }
                bmp = CaptureScreenRegion(x, y, w, h);
                provider = "GdiScreen";
            }

            if (bmp == null || bmp.Width <= 0 || bmp.Height <= 0)
            {
                return new Dictionary<string, object>
                {
                    { "requestId", requestId },
                    { "success", false },
                    { "provider", provider },
                    { "errorCode", "ERR_CAPTURE_FAILED" },
                    { "error", "Capture provider returned an empty bitmap." },
                    { "diagnostics", diag }
                };
            }

            var metrics = AnalyzeBitmap(bmp);
            string base64;
            using (var ms = new MemoryStream())
            {
                bmp.Save(ms, ImageFormat.Jpeg);
                base64 = Convert.ToBase64String(ms.ToArray());
            }

            sw.Stop();
            diag["durationMs"] = sw.ElapsedMilliseconds;
            diag["width"] = bmp.Width;
            diag["height"] = bmp.Height;
            diag["meanLuminance"] = metrics["meanLuminance"];
            diag["luminanceStdDev"] = metrics["stdDev"];
            diag["isFlatFrame"] = metrics["isFlat"];
            diag["imageValidated"] = !(bool)metrics["isFlat"];

            if ((bool)metrics["isFlat"])
            {
                diag["protectionStatus"] = (double)metrics["meanLuminance"] < 3.0 ? "BlackFrameDetected" : "BlankFrameDetected";
            }

            return new Dictionary<string, object>
            {
                { "requestId", requestId },
                { "success", true },
                { "operation", "capture" },
                { "provider", provider },
                { "mimeType", "image/jpeg" },
                { "imageBase64", base64 },
                { "diagnostics", diag }
            };
        }
        finally
        {
            if (bmp != null) bmp.Dispose();
        }
    }

    private static Bitmap CaptureScreenRegion(int x, int y, int width, int height)
    {
        if (width <= 0 || height <= 0) return null;
        var bmp = new Bitmap(width, height, PixelFormat.Format24bppRgb);
        using (var g = Graphics.FromImage(bmp))
        {
            IntPtr hdcDest = g.GetHdc();
            IntPtr hdcSrc = GetDC(IntPtr.Zero);
            try
            {
                BitBlt(hdcDest, 0, 0, width, height, hdcSrc, x, y, SRCCOPY);
            }
            finally
            {
                ReleaseDC(IntPtr.Zero, hdcSrc);
                g.ReleaseHdc(hdcDest);
            }
        }
        return bmp;
    }

    private static Bitmap CaptureWithPrintWindow(IntPtr hwnd)
    {
        RECT rect;
        if (!GetWindowRect(hwnd, out rect)) return null;
        int w = rect.Right - rect.Left;
        int h = rect.Bottom - rect.Top;
        if (w <= 0 || h <= 0) return null;

        var bmp = new Bitmap(w, h, PixelFormat.Format32bppArgb);
        using (var g = Graphics.FromImage(bmp))
        {
            IntPtr hdc = g.GetHdc();
            try
            {
                bool ok = PrintWindow(hwnd, hdc, PW_RENDERFULLCONTENT);
                if (!ok) ok = PrintWindow(hwnd, hdc, 0);
                if (!ok)
                {
                    bmp.Dispose();
                    return null;
                }
            }
            finally
            {
                g.ReleaseHdc(hdc);
            }
        }
        return bmp;
    }

    private static Dictionary<string, object> AnalyzeBitmap(Bitmap bmp)
    {
        int stepX = Math.Max(1, bmp.Width / 64);
        int stepY = Math.Max(1, bmp.Height / 64);
        double sum = 0;
        double sumSq = 0;
        int count = 0;

        for (int y = 0; y < bmp.Height; y += stepY)
        {
            for (int x = 0; x < bmp.Width; x += stepX)
            {
                Color c = bmp.GetPixel(x, y);
                double lum = 0.2126 * c.R + 0.7152 * c.G + 0.0722 * c.B;
                sum += lum;
                sumSq += lum * lum;
                count++;
            }
        }

        double mean = count > 0 ? sum / count : 0;
        double variance = count > 0 ? Math.Max(0, (sumSq / count) - (mean * mean)) : 0;
        double stdDev = Math.Sqrt(variance);
        bool isFlat = stdDev < 1.2;

        return new Dictionary<string, object>
        {
            { "meanLuminance", Math.Round(mean, 2) },
            { "stdDev", Math.Round(stdDev, 2) },
            { "isFlat", isFlat }
        };
    }
}
