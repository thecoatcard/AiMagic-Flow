using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Runtime.InteropServices;
using System.Text;
using System.Windows.Forms;

public class TypingHook : Form
{
    private const int WH_KEYBOARD_LL = 13;
    private const int WM_KEYDOWN = 0x0100;
    private const int WM_KEYUP = 0x0101;
    private const int WM_SYSKEYDOWN = 0x0104;
    private const int WM_SYSKEYUP = 0x0105;

    private const uint LLKHF_INJECTED = 0x00000010;
    private static readonly IntPtr MAGIC_EXTRA_INFO = new IntPtr(0x41494D47); // "AIMG"

    private const uint INPUT_KEYBOARD = 1;
    private const uint KEYEVENTF_EXTENDEDKEY = 0x0001;
    private const uint KEYEVENTF_KEYUP = 0x0002;
    private const uint KEYEVENTF_UNICODE = 0x0004;
    private const uint WDA_EXCLUDEFROMCAPTURE = 0x00000011;

    private const ushort VK_BACK = 0x08;
    private const ushort VK_TAB = 0x09;
    private const ushort VK_RETURN = 0x0D;
    private const ushort VK_SHIFT = 0x10;
    private const ushort VK_CONTROL = 0x11;
    private const ushort VK_MENU = 0x12;
    private const ushort VK_SPACE = 0x20;
    private const ushort VK_HOME = 0x24;
    private const ushort VK_LWIN = 0x5B;
    private const ushort VK_RWIN = 0x5C;

    // Matches NON_TRIGGER_KEYS + Tab from the extension's content.js
    private static readonly HashSet<uint> NON_TRIGGER_VKS = new HashSet<uint>
    {
        0x10, 0xA0, 0xA1, // Shift, LShift, RShift
        0x11, 0xA2, 0xA3, // Control, LCtrl, RCtrl
        0x12, 0xA4, 0xA5, // Alt, LAlt, RAlt
        0x5B, 0x5C, 0x5D, // LWin, RWin, ContextMenu
        0x14, 0x90, 0x91, // CapsLock, NumLock, ScrollLock
        0x25, 0x26, 0x27, 0x28, // Arrow keys
        0x24, 0x23, 0x21, 0x22, // Home, End, PageUp, PageDown
        0x1B, 0x2D, 0x2E, // Escape, Insert, Delete
        0x2C, 0x13,       // PrintScreen, Pause
        0x5F,             // Sleep
        0x09,             // Tab
        0x70, 0x71, 0x72, 0x73, 0x74, 0x75, 0x76, 0x77, 0x78, 0x79, 0x7A, 0x7B, // F1-F12
        // Browser & Media keys (0xA6 - 0xB7)
        0xA6, 0xA7, 0xA8, 0xA9, 0xAA, 0xAB, 0xAC,
        0xAD, 0xAE, 0xAF, 0xB0, 0xB1, 0xB2, 0xB3, 0xB4, 0xB5, 0xB6, 0xB7
    };

    [StructLayout(LayoutKind.Sequential)]
    private struct KBDLLHOOKSTRUCT
    {
        public uint vkCode;
        public uint scanCode;
        public uint flags;
        public uint time;
        public IntPtr dwExtraInfo;
    }

    [StructLayout(LayoutKind.Sequential)]
    private struct INPUT
    {
        public uint type;
        public InputUnion U;
    }

    [StructLayout(LayoutKind.Explicit)]
    private struct InputUnion
    {
        [FieldOffset(0)] public MOUSEINPUT mi;
        [FieldOffset(0)] public KEYBDINPUT ki;
        [FieldOffset(0)] public HARDWAREINPUT hi;
    }

    [StructLayout(LayoutKind.Sequential)]
    private struct MOUSEINPUT
    {
        public int dx;
        public int dy;
        public uint mouseData;
        public uint dwFlags;
        public uint time;
        public IntPtr dwExtraInfo;
    }

    [StructLayout(LayoutKind.Sequential)]
    private struct KEYBDINPUT
    {
        public ushort wVk;
        public ushort wScan;
        public uint dwFlags;
        public uint time;
        public IntPtr dwExtraInfo;
    }

    [StructLayout(LayoutKind.Sequential)]
    private struct HARDWAREINPUT
    {
        public uint uMsg;
        public ushort wParamL;
        public ushort wParamH;
    }

    private delegate IntPtr LowLevelKeyboardProc(int nCode, IntPtr wParam, IntPtr lParam);

    [DllImport("user32.dll", CharSet = CharSet.Auto, SetLastError = true)]
    private static extern IntPtr SetWindowsHookEx(int idHook, LowLevelKeyboardProc lpfn, IntPtr hMod, uint dwThreadId);

    [DllImport("user32.dll", CharSet = CharSet.Auto, SetLastError = true)]
    [return: MarshalAs(UnmanagedType.Bool)]
    private static extern bool UnhookWindowsHookEx(IntPtr hhk);

    [DllImport("user32.dll", CharSet = CharSet.Auto, SetLastError = true)]
    private static extern IntPtr CallNextHookEx(IntPtr hhk, int nCode, IntPtr wParam, IntPtr lParam);

    [DllImport("kernel32.dll", CharSet = CharSet.Auto, SetLastError = true)]
    private static extern IntPtr GetModuleHandle(string lpModuleName);

    [DllImport("user32.dll")]
    private static extern short GetAsyncKeyState(int vKey);

    [DllImport("user32.dll", SetLastError = true)]
    private static extern uint SendInput(uint nInputs, INPUT[] pInputs, int cbSize);

    [DllImport("user32.dll", SetLastError = true)]
    [return: MarshalAs(UnmanagedType.Bool)]
    private static extern bool SetWindowDisplayAffinity(IntPtr hWnd, uint dwAffinity);

    private readonly string _text;
    private int _index = 0;
    private IntPtr _hookId = IntPtr.Zero;
    private readonly LowLevelKeyboardProc _proc;
    private readonly HashSet<uint> _swallowedKeys = new HashSet<uint>();
    private bool _finished = false;
    private Timer _clearIndentTimer = null;
    private bool _pendingClearIndent = false;

    public TypingHook(string text)
    {
        _text = text;
        _proc = HookCallback;
        ShowInTaskbar = false;
        WindowState = FormWindowState.Minimized;
        FormBorderStyle = FormBorderStyle.None;
        Opacity = 0;
        Size = new System.Drawing.Size(0, 0);
    }

    protected override CreateParams CreateParams
    {
        get
        {
            CreateParams cp = base.CreateParams;
            cp.ExStyle |= 0x80; // WS_EX_TOOLWINDOW
            return cp;
        }
    }

    protected override void OnLoad(EventArgs e)
    {
        base.OnLoad(e);
        SetWindowDisplayAffinity(Handle, WDA_EXCLUDEFROMCAPTURE);
        Visible = false;
        using (Process curProcess = Process.GetCurrentProcess())
        using (ProcessModule curModule = curProcess.MainModule)
        {
            _hookId = SetWindowsHookEx(WH_KEYBOARD_LL, _proc, GetModuleHandle(curModule.ModuleName), 0);
        }
        if (_hookId == IntPtr.Zero)
        {
            Console.Error.WriteLine("HOOK_FAILED");
            Application.Exit();
            return;
        }
        Console.Out.WriteLine("READY");
        Console.Out.Flush();
    }

    protected override void OnFormClosed(FormClosedEventArgs e)
    {
        if (_clearIndentTimer != null)
        {
            _clearIndentTimer.Stop();
            _clearIndentTimer.Dispose();
            _clearIndentTimer = null;
        }
        if (_hookId != IntPtr.Zero)
        {
            UnhookWindowsHookEx(_hookId);
            _hookId = IntPtr.Zero;
        }
        base.OnFormClosed(e);
    }

    private static bool IsModifierHeld()
    {
        return (GetAsyncKeyState(VK_CONTROL) & 0x8000) != 0 ||
               (GetAsyncKeyState(VK_MENU) & 0x8000) != 0 ||
               (GetAsyncKeyState(VK_LWIN) & 0x8000) != 0 ||
               (GetAsyncKeyState(VK_RWIN) & 0x8000) != 0;
    }

    private IntPtr HookCallback(int nCode, IntPtr wParam, IntPtr lParam)
    {
        if (nCode >= 0 && !_finished)
        {
            KBDLLHOOKSTRUCT kb = (KBDLLHOOKSTRUCT)Marshal.PtrToStructure(lParam, typeof(KBDLLHOOKSTRUCT));

            // Let our own injected keystrokes pass through untouched
            if ((kb.flags & LLKHF_INJECTED) != 0 || kb.dwExtraInfo == MAGIC_EXTRA_INFO)
            {
                return CallNextHookEx(_hookId, nCode, wParam, lParam);
            }

            int msg = wParam.ToInt32();
            bool isDown = (msg == WM_KEYDOWN || msg == WM_SYSKEYDOWN);
            bool isUp = (msg == WM_KEYUP || msg == WM_SYSKEYUP);

            if (isUp && _swallowedKeys.Remove(kb.vkCode))
            {
                return (IntPtr)1;
            }

            if (isDown)
            {
                // Allow modifier-combo shortcuts (Ctrl+C, Ctrl+V, Alt+T, etc.) to pass through
                if (IsModifierHeld())
                {
                    return CallNextHookEx(_hookId, nCode, wParam, lParam);
                }

                // Ignore non-character keys, Tab, and Backspace (Backspace deletes natively without advancing)
                if (NON_TRIGGER_VKS.Contains(kb.vkCode) || kb.vkCode == VK_BACK)
                {
                    return CallNextHookEx(_hookId, nCode, wParam, lParam);
                }

                // Swallow this keypress and type the next character asynchronously on the message loop
                _swallowedKeys.Add(kb.vkCode);
                if (!IsDisposed && !Disposing && IsHandleCreated)
                {
                    BeginInvoke((Action)TypeNextChar);
                }
                return (IntPtr)1;
            }
        }
        return CallNextHookEx(_hookId, nCode, wParam, lParam);
    }

    private void TypeNextChar()
    {
        if (_finished || _index >= _text.Length) return;

        // If a newline cleanup is still pending, flush it BEFORE typing the next character
        // so fast typing never gets eaten by a delayed Shift+Home+Backspace.
        FlushPendingClearAutoIndent();

        char ch = _text[_index++];
        if (ch == '\n')
        {
            SendVirtualKey(VK_RETURN);
            ScheduleClearAutoIndent();
        }
        else if (ch == '\t')
        {
            SendVirtualKey(VK_TAB);
        }
        else if (char.IsHighSurrogate(ch) && _index < _text.Length && char.IsLowSurrogate(_text[_index]))
        {
            char low = _text[_index++];
            SendUnicodePair(ch, low);
        }
        else
        {
            SendUnicodeChar(ch);
        }

        if (_index >= _text.Length)
        {
            _finished = true;
            Console.Out.WriteLine("DONE");
            Console.Out.Flush();
            Close();
        }
    }

    private void ScheduleClearAutoIndent()
    {
        _pendingClearIndent = true;
        if (_clearIndentTimer != null)
        {
            _clearIndentTimer.Stop();
            _clearIndentTimer.Dispose();
        }
        _clearIndentTimer = new Timer { Interval = 20 };
        _clearIndentTimer.Tick += (s, e) => FlushPendingClearAutoIndent();
        _clearIndentTimer.Start();
    }

    private void FlushPendingClearAutoIndent()
    {
        if (_clearIndentTimer != null)
        {
            _clearIndentTimer.Stop();
            _clearIndentTimer.Dispose();
            _clearIndentTimer = null;
        }
        if (_pendingClearIndent)
        {
            _pendingClearIndent = false;
            ClearAutoIndent();
        }
    }

    private static void ClearAutoIndent()
    {
        // Shift+Home selects any auto-indent before the cursor; Space + Backspace removes it
        // without deleting the newline when the line has no auto-indent.
        INPUT[] inputs = new INPUT[8];
        inputs[0] = new INPUT { type = INPUT_KEYBOARD, U = new InputUnion { ki = new KEYBDINPUT { wVk = VK_SHIFT, dwExtraInfo = MAGIC_EXTRA_INFO } } };
        inputs[1] = new INPUT { type = INPUT_KEYBOARD, U = new InputUnion { ki = new KEYBDINPUT { wVk = VK_HOME, dwFlags = KEYEVENTF_EXTENDEDKEY, dwExtraInfo = MAGIC_EXTRA_INFO } } };
        inputs[2] = new INPUT { type = INPUT_KEYBOARD, U = new InputUnion { ki = new KEYBDINPUT { wVk = VK_HOME, dwFlags = KEYEVENTF_EXTENDEDKEY | KEYEVENTF_KEYUP, dwExtraInfo = MAGIC_EXTRA_INFO } } };
        inputs[3] = new INPUT { type = INPUT_KEYBOARD, U = new InputUnion { ki = new KEYBDINPUT { wVk = VK_SHIFT, dwFlags = KEYEVENTF_KEYUP, dwExtraInfo = MAGIC_EXTRA_INFO } } };
        inputs[4] = new INPUT { type = INPUT_KEYBOARD, U = new InputUnion { ki = new KEYBDINPUT { wVk = VK_SPACE, dwExtraInfo = MAGIC_EXTRA_INFO } } };
        inputs[5] = new INPUT { type = INPUT_KEYBOARD, U = new InputUnion { ki = new KEYBDINPUT { wVk = VK_SPACE, dwFlags = KEYEVENTF_KEYUP, dwExtraInfo = MAGIC_EXTRA_INFO } } };
        inputs[6] = new INPUT { type = INPUT_KEYBOARD, U = new InputUnion { ki = new KEYBDINPUT { wVk = VK_BACK, dwExtraInfo = MAGIC_EXTRA_INFO } } };
        inputs[7] = new INPUT { type = INPUT_KEYBOARD, U = new InputUnion { ki = new KEYBDINPUT { wVk = VK_BACK, dwFlags = KEYEVENTF_KEYUP, dwExtraInfo = MAGIC_EXTRA_INFO } } };
        SendInput(8, inputs, Marshal.SizeOf(typeof(INPUT)));
    }

    private static void SendVirtualKey(ushort vk)
    {
        INPUT[] inputs = new INPUT[2];
        inputs[0] = new INPUT
        {
            type = INPUT_KEYBOARD,
            U = new InputUnion
            {
                ki = new KEYBDINPUT { wVk = vk, wScan = 0, dwFlags = 0, time = 0, dwExtraInfo = MAGIC_EXTRA_INFO }
            }
        };
        inputs[1] = new INPUT
        {
            type = INPUT_KEYBOARD,
            U = new InputUnion
            {
                ki = new KEYBDINPUT { wVk = vk, wScan = 0, dwFlags = KEYEVENTF_KEYUP, time = 0, dwExtraInfo = MAGIC_EXTRA_INFO }
            }
        };
        SendInput(2, inputs, Marshal.SizeOf(typeof(INPUT)));
    }

    private static void SendUnicodeChar(char ch)
    {
        INPUT[] inputs = new INPUT[2];
        inputs[0] = new INPUT
        {
            type = INPUT_KEYBOARD,
            U = new InputUnion
            {
                ki = new KEYBDINPUT { wVk = 0, wScan = ch, dwFlags = KEYEVENTF_UNICODE, time = 0, dwExtraInfo = MAGIC_EXTRA_INFO }
            }
        };
        inputs[1] = new INPUT
        {
            type = INPUT_KEYBOARD,
            U = new InputUnion
            {
                ki = new KEYBDINPUT { wVk = 0, wScan = ch, dwFlags = KEYEVENTF_UNICODE | KEYEVENTF_KEYUP, time = 0, dwExtraInfo = MAGIC_EXTRA_INFO }
            }
        };
        SendInput(2, inputs, Marshal.SizeOf(typeof(INPUT)));
    }

    private static void SendUnicodePair(char high, char low)
    {
        INPUT[] inputs = new INPUT[4];
        inputs[0] = new INPUT { type = INPUT_KEYBOARD, U = new InputUnion { ki = new KEYBDINPUT { wVk = 0, wScan = high, dwFlags = KEYEVENTF_UNICODE, dwExtraInfo = MAGIC_EXTRA_INFO } } };
        inputs[1] = new INPUT { type = INPUT_KEYBOARD, U = new InputUnion { ki = new KEYBDINPUT { wVk = 0, wScan = high, dwFlags = KEYEVENTF_UNICODE | KEYEVENTF_KEYUP, dwExtraInfo = MAGIC_EXTRA_INFO } } };
        inputs[2] = new INPUT { type = INPUT_KEYBOARD, U = new InputUnion { ki = new KEYBDINPUT { wVk = 0, wScan = low, dwFlags = KEYEVENTF_UNICODE, dwExtraInfo = MAGIC_EXTRA_INFO } } };
        inputs[3] = new INPUT { type = INPUT_KEYBOARD, U = new InputUnion { ki = new KEYBDINPUT { wVk = 0, wScan = low, dwFlags = KEYEVENTF_UNICODE | KEYEVENTF_KEYUP, dwExtraInfo = MAGIC_EXTRA_INFO } } };
        SendInput(4, inputs, Marshal.SizeOf(typeof(INPUT)));
    }

    public static void RunFromBase64(string b64)
    {
        if (string.IsNullOrEmpty(b64)) return;
        string text = Encoding.UTF8.GetString(Convert.FromBase64String(b64));
        if (string.IsNullOrEmpty(text)) return;

        Application.EnableVisualStyles();
        Application.Run(new TypingHook(text));
    }

    [STAThread]
    static void Main()
    {
        Console.InputEncoding = Encoding.UTF8;
        RunFromBase64(Console.In.ReadLine());
    }
}
