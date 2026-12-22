using System;
using System.Collections;
using System.Collections.Generic;
using System.Diagnostics;
using System.Drawing;
using System.Drawing.Drawing2D;
using System.Drawing.Imaging;
using System.Globalization;
using System.IO;
using System.Runtime.InteropServices;
using System.Text;
using System.Text.RegularExpressions;
using System.Threading;
using System.Windows;
using System.Windows.Automation;
using System.Windows.Forms;
using System.Web.Script.Serialization;

namespace CodewhaleComputerUse {
  internal static class Win32Native {
    public const uint MOUSEEVENTF_MOVE = 0x0001;
    public const uint MOUSEEVENTF_LEFTDOWN = 0x0002;
    public const uint MOUSEEVENTF_LEFTUP = 0x0004;
    public const uint MOUSEEVENTF_RIGHTDOWN = 0x0008;
    public const uint MOUSEEVENTF_RIGHTUP = 0x0010;
    public const uint MOUSEEVENTF_MIDDLEDOWN = 0x0020;
    public const uint MOUSEEVENTF_MIDDLEUP = 0x0040;
    public const uint MOUSEEVENTF_WHEEL = 0x0800;
    public const uint MOUSEEVENTF_HWHEEL = 0x1000;
    public const uint KEYEVENTF_KEYUP = 0x0002;
    public const uint KEYEVENTF_UNICODE = 0x0004;
    public const uint WM_CLOSE = 0x0010;
    public const ushort VK_TAB = 0x09;
    public const ushort VK_RETURN = 0x0D;

    public const int SW_SHOWNORMAL = 1;
    public const int SW_SHOWNOACTIVATE = 4;
    public const int SW_SHOWMINNOACTIVE = 7;
    public const int SW_RESTORE = 9;

    public const uint SWP_NOSIZE = 0x0001;
    public const uint SWP_NOMOVE = 0x0002;
    public const uint SWP_NOZORDER = 0x0004;
    public const uint SWP_ASYNCWINDOWPOS = 0x4000;
    public const uint SWP_NOACTIVATE = 0x0010;

    public const uint PW_RENDERFULLCONTENT = 0x00000002;
    public const int DWMWA_EXTENDED_FRAME_BOUNDS = 9;
    public const int DWMWA_CLOAKED = 14;
    public const int GWL_EXSTYLE = -20;
    public const int WS_EX_TOOLWINDOW = 0x00000080;
    public const uint GA_ROOT = 2;

    public static readonly IntPtr HWND_BOTTOM = new IntPtr(1);
    public static readonly IntPtr DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2 = new IntPtr(-4);

    [StructLayout(LayoutKind.Sequential)]
    public struct POINT {
      public int X;
      public int Y;
    }

    [StructLayout(LayoutKind.Sequential)]
    public struct RECT {
      public int Left;
      public int Top;
      public int Right;
      public int Bottom;
    }

    [StructLayout(LayoutKind.Sequential)]
    public struct MOUSEINPUT {
      public int dx;
      public int dy;
      public uint mouseData;
      public uint dwFlags;
      public uint time;
      public IntPtr dwExtraInfo;
    }

    [StructLayout(LayoutKind.Sequential)]
    public struct KEYBDINPUT {
      public ushort wVk;
      public ushort wScan;
      public uint dwFlags;
      public uint time;
      public IntPtr dwExtraInfo;
    }

    [StructLayout(LayoutKind.Explicit)]
    public struct INPUTUNION {
      [FieldOffset(0)] public MOUSEINPUT mi;
      [FieldOffset(0)] public KEYBDINPUT ki;
    }

    [StructLayout(LayoutKind.Sequential)]
    public struct INPUT {
      public uint type;
      public INPUTUNION u;
    }

    public delegate bool EnumWindowsProc(IntPtr hWnd, IntPtr lParam);

    [DllImport("user32.dll")]
    public static extern bool SetProcessDpiAwarenessContext(IntPtr value);

    [DllImport("user32.dll", EntryPoint = "SystemParametersInfoW", SetLastError = true)]
    private static extern bool ReadSystemSetting(uint action, uint param, out uint value, uint flags);

    public static bool WheelFollowsPointer() {
      uint routing;
      return !ReadSystemSetting(0x201C, 0, out routing, 0) || routing == 2;
    }

    [DllImport("user32.dll")]
    public static extern bool SetProcessDPIAware();

    [DllImport("user32.dll")]
    public static extern IntPtr MonitorFromPoint(POINT pt, uint dwFlags);

    [DllImport("shcore.dll")]
    public static extern int GetDpiForMonitor(IntPtr hmonitor, int dpiType, out uint dpiX, out uint dpiY);

    [DllImport("user32.dll")]
    public static extern bool EnumWindows(EnumWindowsProc lpEnumFunc, IntPtr lParam);

    [DllImport("user32.dll")]
    public static extern bool IsWindow(IntPtr hWnd);

    [DllImport("user32.dll")]
    public static extern bool IsWindowVisible(IntPtr hWnd);

    [DllImport("user32.dll")]
    public static extern bool IsIconic(IntPtr hWnd);

    [DllImport("user32.dll")]
    public static extern bool IsZoomed(IntPtr hWnd);

    [DllImport("user32.dll", CharSet = CharSet.Unicode)]
    public static extern int GetWindowText(IntPtr hWnd, StringBuilder text, int count);

    [DllImport("user32.dll", CharSet = CharSet.Unicode)]
    public static extern int GetWindowTextLength(IntPtr hWnd);

    [DllImport("user32.dll", CharSet = CharSet.Unicode)]
    public static extern int GetClassName(IntPtr hWnd, StringBuilder text, int count);

    [DllImport("user32.dll")]
    public static extern uint GetWindowThreadProcessId(IntPtr hWnd, out uint pid);

    [DllImport("user32.dll")]
    public static extern bool GetWindowRect(IntPtr hWnd, out RECT rect);

    [DllImport("user32.dll")]
    public static extern IntPtr GetForegroundWindow();

    [DllImport("user32.dll")]
    public static extern bool SetForegroundWindow(IntPtr hWnd);

    [DllImport("user32.dll")]
    public static extern bool BringWindowToTop(IntPtr hWnd);

    [DllImport("user32.dll")]
    public static extern bool ShowWindow(IntPtr hWnd, int nCmdShow);

    [DllImport("user32.dll")]
    public static extern bool SetWindowPos(IntPtr hWnd, IntPtr hWndInsertAfter, int X, int Y, int cx, int cy, uint uFlags);

    [DllImport("user32.dll")]
    public static extern int GetWindowLong(IntPtr hWnd, int nIndex);

    [DllImport("user32.dll")]
    public static extern IntPtr WindowFromPoint(POINT point);

    [DllImport("user32.dll")]
    public static extern IntPtr GetAncestor(IntPtr hwnd, uint flags);

    [DllImport("user32.dll")]
    public static extern bool SetCursorPos(int X, int Y);

    [DllImport("user32.dll")]
    public static extern bool GetCursorPos(out POINT lpPoint);

    [DllImport("user32.dll")]
    public static extern void mouse_event(uint dwFlags, int dx, int dy, uint dwData, UIntPtr dwExtraInfo);

    [DllImport("user32.dll", SetLastError = true)]
    public static extern uint SendInput(uint nInputs, INPUT[] pInputs, int cbSize);

    [DllImport("user32.dll")]
    public static extern bool PrintWindow(IntPtr hwnd, IntPtr hdcBlt, uint nFlags);

    [DllImport("user32.dll")]
    public static extern bool PostMessage(IntPtr hWnd, uint msg, IntPtr wParam, IntPtr lParam);

    [DllImport("user32.dll")]
    public static extern bool AttachThreadInput(uint idAttach, uint idAttachTo, bool fAttach);

    [DllImport("kernel32.dll")]
    public static extern uint GetCurrentThreadId();

    [DllImport("dwmapi.dll")]
    public static extern int DwmGetWindowAttribute(IntPtr hwnd, int dwAttribute, out RECT pvAttribute, int cbAttribute);

    [DllImport("dwmapi.dll")]
    public static extern int DwmGetWindowAttribute(IntPtr hwnd, int dwAttribute, out int pvAttribute, int cbAttribute);

    public const int SW_MINIMIZE = 6;
    public const uint WM_NULL = 0x0000;
    public const uint WM_COMMAND = 0x0111;
    public const uint WM_CHAR = 0x0102;
    public const uint WM_INITMENU = 0x0116;
    public const uint WM_INITMENUPOPUP = 0x0117;
    public const uint EM_SETSEL = 0x00B1;
    public const uint EM_REPLACESEL = 0x00C2;
    public const uint SMTO_BLOCK = 0x0001;
    public const uint SMTO_ABORTIFHUNG = 0x0002;
    public const int GWL_STYLE = -16;
    public const int WS_POPUP = unchecked((int)0x80000000);
    public const int WS_CAPTION = 0x00C00000;
    public const int WS_EX_TRANSPARENT = 0x00000020;
    public const int ES_MULTILINE = 0x0004;
    public const int ES_PASSWORD = 0x0020;
    public const int ES_READONLY = 0x0800;
    public const uint GA_ROOTOWNER = 3;
    public const uint GW_HWNDPREV = 3;
    public const uint KEYEVENTF_EXTENDEDKEY = 0x0001;
    public const uint MIIM_STATE = 0x0001;
    public const uint MIIM_ID = 0x0002;
    public const uint MIIM_SUBMENU = 0x0004;
    public const uint MIIM_STRING = 0x0040;
    public const uint MIIM_FTYPE = 0x0100;
    public const uint MFS_DISABLED = 0x0003;
    public static readonly IntPtr HWND_TOP = IntPtr.Zero;

    [StructLayout(LayoutKind.Sequential)]
    public struct GUITHREADINFO {
      public int cbSize;
      public uint flags;
      public IntPtr hwndActive;
      public IntPtr hwndFocus;
      public IntPtr hwndCapture;
      public IntPtr hwndMenuOwner;
      public IntPtr hwndMoveSize;
      public IntPtr hwndCaret;
      public RECT rcCaret;
    }

    [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
    public struct MENUITEMINFO {
      public int cbSize;
      public uint fMask;
      public uint fType;
      public uint fState;
      public uint wID;
      public IntPtr hSubMenu;
      public IntPtr hbmpChecked;
      public IntPtr hbmpUnchecked;
      public IntPtr dwItemData;
      public IntPtr dwTypeData;
      public uint cch;
      public IntPtr hbmpItem;
    }

    [DllImport("user32.dll")]
    public static extern IntPtr SetThreadDpiAwarenessContext(IntPtr value);

    [DllImport("user32.dll")]
    public static extern bool GetGUIThreadInfo(uint idThread, ref GUITHREADINFO info);

    [DllImport("user32.dll")]
    public static extern bool IsHungAppWindow(IntPtr hWnd);

    [DllImport("user32.dll")]
    public static extern bool IsWindowEnabled(IntPtr hWnd);

    [DllImport("user32.dll")]
    public static extern IntPtr GetLastActivePopup(IntPtr hWnd);

    [DllImport("user32.dll")]
    public static extern IntPtr GetWindow(IntPtr hWnd, uint cmd);

    [DllImport("user32.dll")]
    public static extern bool EnumChildWindows(IntPtr hWnd, EnumWindowsProc proc, IntPtr lParam);

    [DllImport("user32.dll", EntryPoint = "SendMessageTimeoutW", SetLastError = true)]
    public static extern IntPtr SendMessageTimeout(IntPtr hWnd, uint msg, IntPtr wParam, IntPtr lParam, uint flags, uint timeout, out IntPtr result);

    [DllImport("user32.dll", EntryPoint = "SendMessageTimeoutW", CharSet = CharSet.Unicode, SetLastError = true)]
    public static extern IntPtr SendMessageTimeoutText(IntPtr hWnd, uint msg, IntPtr wParam, string lParam, uint flags, uint timeout, out IntPtr result);

    [DllImport("user32.dll", CharSet = CharSet.Unicode)]
    public static extern short VkKeyScanEx(char ch, IntPtr layout);

    [DllImport("user32.dll")]
    public static extern uint MapVirtualKeyEx(uint code, uint mapType, IntPtr layout);

    [DllImport("user32.dll")]
    public static extern IntPtr GetKeyboardLayout(uint threadId);

    [DllImport("user32.dll")]
    public static extern short GetKeyState(int vk);

    [DllImport("user32.dll")]
    public static extern IntPtr GetMenu(IntPtr hWnd);

    [DllImport("user32.dll")]
    public static extern int GetMenuItemCount(IntPtr menu);

    [DllImport("user32.dll", EntryPoint = "GetMenuItemInfoW", CharSet = CharSet.Unicode, SetLastError = true)]
    public static extern bool GetMenuItemInfo(IntPtr menu, uint item, bool byPosition, ref MENUITEMINFO info);

    [DllImport("user32.dll", SetLastError = true)]
    public static extern IntPtr OpenInputDesktop(uint flags, bool inherit, uint access);

    [DllImport("user32.dll")]
    public static extern bool CloseDesktop(IntPtr desktop);

    [DllImport("user32.dll", CharSet = CharSet.Unicode)]
    public static extern bool GetUserObjectInformation(IntPtr obj, int index, StringBuilder info, int length, out int needed);

    [DllImport("kernel32.dll", SetLastError = true)]
    public static extern IntPtr OpenProcess(uint access, bool inherit, int pid);

    [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
    private static extern bool QueryFullProcessImageName(IntPtr process, uint flags, StringBuilder path, ref int length);

    public static string ProcessPath(int pid) {
      if (pid <= 0) return null;
      IntPtr process = OpenProcess(0x1000, false, pid);
      if (process == IntPtr.Zero) return null;
      try {
        StringBuilder path = new StringBuilder(1024);
        int length = path.Capacity;
        return QueryFullProcessImageName(process, 0, path, ref length) ? path.ToString() : null;
      } finally {
        CloseHandle(process);
      }
    }

    [DllImport("kernel32.dll")]
    public static extern bool CloseHandle(IntPtr handle);

    [DllImport("advapi32.dll", SetLastError = true)]
    public static extern bool OpenProcessToken(IntPtr process, uint access, out IntPtr token);

    [DllImport("advapi32.dll", SetLastError = true)]
    public static extern bool GetTokenInformation(IntPtr token, int infoClass, IntPtr info, int length, out int needed);

    [DllImport("advapi32.dll")]
    public static extern IntPtr GetSidSubAuthorityCount(IntPtr sid);

    [DllImport("advapi32.dll")]
    public static extern IntPtr GetSidSubAuthority(IntPtr sid, uint index);

    public static int IntegrityLevel(int pid) {
      IntPtr process = OpenProcess(0x1000, false, pid);
      if (process == IntPtr.Zero) return Marshal.GetLastWin32Error() == 5 ? Int32.MaxValue : -1;
      try {
        IntPtr token;
        if (!OpenProcessToken(process, 0x0008, out token)) return Marshal.GetLastWin32Error() == 5 ? Int32.MaxValue : -1;
        try {
          int needed;
          GetTokenInformation(token, 25, IntPtr.Zero, 0, out needed);
          if (needed <= 0) return -1;
          IntPtr buffer = Marshal.AllocHGlobal(needed);
          try {
            if (!GetTokenInformation(token, 25, buffer, needed, out needed)) return -1;
            IntPtr sid = Marshal.ReadIntPtr(buffer);
            int count = Marshal.ReadByte(GetSidSubAuthorityCount(sid));
            return Marshal.ReadInt32(GetSidSubAuthority(sid, (uint)(count - 1)));
          } finally {
            Marshal.FreeHGlobal(buffer);
          }
        } finally {
          CloseHandle(token);
        }
      } finally {
        CloseHandle(process);
      }
    }

    public static bool DesktopAvailable() {
      IntPtr desktop = OpenInputDesktop(0, false, 0x0001);
      if (desktop == IntPtr.Zero) return false;
      try {
        StringBuilder name = new StringBuilder(256);
        int needed;
        if (!GetUserObjectInformation(desktop, 2, name, name.Capacity * 2, out needed)) return true;
        return String.Equals(name.ToString(), "Default", StringComparison.OrdinalIgnoreCase);
      } finally {
        CloseDesktop(desktop);
      }
    }

    public static string ClassOf(IntPtr hwnd) {
      StringBuilder name = new StringBuilder(256);
      GetClassName(hwnd, name, name.Capacity);
      return name.ToString();
    }

    public static string TitleOf(IntPtr hwnd) {
      StringBuilder title = new StringBuilder(512);
      GetWindowText(hwnd, title, title.Capacity);
      return title.ToString();
    }

    public static int PidOf(IntPtr hwnd) {
      uint pid;
      GetWindowThreadProcessId(hwnd, out pid);
      return (int)pid;
    }

    public static bool Responds(IntPtr hwnd, int timeoutMs) {
      if (IsHungAppWindow(hwnd)) return false;
      IntPtr result;
      return SendMessageTimeout(hwnd, WM_NULL, IntPtr.Zero, IntPtr.Zero, SMTO_ABORTIFHUNG, (uint)timeoutMs, out result) != IntPtr.Zero;
    }

    [DllImport("user32.dll")]
    public static extern short GetAsyncKeyState(int vk);

    private static readonly object HeldGate = new object();
    private static readonly HashSet<ushort> HeldKeys = new HashSet<ushort>();
    private static uint heldButtons;

    public static bool IsExtended(ushort vk) {
      return (vk >= 0x21 && vk <= 0x28) || vk == 0x2D || vk == 0x2E || vk == 0x5B || vk == 0x5C || vk == 0x5D || vk == 0x6F || vk == 0x90 || vk == 0xA3 || vk == 0xA5;
    }

    public static void SendMouse(uint flags, uint data) {
      INPUT input = new INPUT();
      input.type = 0;
      input.u.mi.dwFlags = flags;
      input.u.mi.mouseData = data;
      lock (HeldGate) {
        heldButtons |= flags & (MOUSEEVENTF_LEFTDOWN | MOUSEEVENTF_RIGHTDOWN | MOUSEEVENTF_MIDDLEDOWN);
        SendChecked(new INPUT[] { input });
        if ((flags & MOUSEEVENTF_LEFTUP) != 0) heldButtons &= ~MOUSEEVENTF_LEFTDOWN;
        if ((flags & MOUSEEVENTF_RIGHTUP) != 0) heldButtons &= ~MOUSEEVENTF_RIGHTDOWN;
        if ((flags & MOUSEEVENTF_MIDDLEUP) != 0) heldButtons &= ~MOUSEEVENTF_MIDDLEDOWN;
      }
    }

    public static void SendVk(ushort vk, ushort[] mods, IntPtr layout) {
      List<INPUT> down = new List<INPUT>();
      for (int i = 0; i < mods.Length; i++) down.Add(KeyInput(mods[i], (ushort)MapVirtualKeyEx(mods[i], 0, layout), IsExtended(mods[i]) ? KEYEVENTF_EXTENDEDKEY : 0));
      uint flags = IsExtended(vk) ? KEYEVENTF_EXTENDEDKEY : 0;
      ushort scan = (ushort)MapVirtualKeyEx(vk, 0, layout);
      down.Add(KeyInput(vk, scan, flags));
      down.Add(KeyInput(vk, scan, flags | KEYEVENTF_KEYUP));
      for (int i = mods.Length - 1; i >= 0; i--) down.Add(KeyInput(mods[i], (ushort)MapVirtualKeyEx(mods[i], 0, layout), KEYEVENTF_KEYUP | (IsExtended(mods[i]) ? KEYEVENTF_EXTENDEDKEY : 0)));
      try {
        SendChecked(down.ToArray());
      } catch (InputDeliveryException) {
        try { SendChecked(new INPUT[] { KeyInput(vk, scan, flags | KEYEVENTF_KEYUP) }); } catch (InputDeliveryException) { }
        for (int i = 0; i < mods.Length; i++) {
          try { SendChecked(new INPUT[] { KeyInput(mods[i], 0, KEYEVENTF_KEYUP) }); } catch (InputDeliveryException) { }
        }
        throw;
      }
    }

    public static void SendUnicode(string unit) {
      INPUT[] seq = new INPUT[unit.Length * 2];
      for (int i = 0; i < unit.Length; i++) {
        seq[i] = KeyInput(0, unit[i], KEYEVENTF_UNICODE);
        seq[unit.Length + i] = KeyInput(0, unit[i], KEYEVENTF_UNICODE | KEYEVENTF_KEYUP);
      }
      SendChecked(seq);
    }

    public static void LiftLeft() {
      lock (HeldGate) {
        if ((heldButtons & MOUSEEVENTF_LEFTDOWN) != 0) SendMouse(MOUSEEVENTF_LEFTUP, 0);
      }
    }

    public static bool ReleaseEverythingHeld() {
      uint buttons;
      ushort[] keys;
      lock (HeldGate) {
        buttons = heldButtons;
        keys = new ushort[HeldKeys.Count];
        HeldKeys.CopyTo(keys);
      }
      try {
        if ((buttons & MOUSEEVENTF_LEFTDOWN) != 0) SendMouse(MOUSEEVENTF_LEFTUP, 0);
        if ((buttons & MOUSEEVENTF_RIGHTDOWN) != 0) SendMouse(MOUSEEVENTF_RIGHTUP, 0);
        if ((buttons & MOUSEEVENTF_MIDDLEDOWN) != 0) SendMouse(MOUSEEVENTF_MIDDLEUP, 0);
        for (int i = 0; i < keys.Length; i++) SendKey(keys[i], KEYEVENTF_KEYUP | (IsExtended(keys[i]) ? KEYEVENTF_EXTENDEDKEY : 0));
      } catch (InputDeliveryException) { }
      return buttons != 0 || keys.Length > 0;
    }

    public static void InitDpiAwareness() {
      try {
        if (!SetProcessDpiAwarenessContext(DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2)) {
          SetProcessDPIAware();
        }
      } catch {
        try { SetProcessDPIAware(); } catch { }
      }
    }

    public static bool IsCloaked(IntPtr hwnd) {
      int cloaked = 0;
      try {
        if (DwmGetWindowAttribute(hwnd, DWMWA_CLOAKED, out cloaked, Marshal.SizeOf(typeof(int))) == 0) {
          return cloaked != 0;
        }
      } catch { }
      return false;
    }

    public static bool GetVisibleBounds(IntPtr hwnd, out RECT rect) {
      try {
        if (DwmGetWindowAttribute(hwnd, DWMWA_EXTENDED_FRAME_BOUNDS, out rect, Marshal.SizeOf(typeof(RECT))) == 0) {
          if (rect.Right > rect.Left && rect.Bottom > rect.Top) return true;
        }
      } catch { }
      return GetWindowRect(hwnd, out rect) && rect.Right > rect.Left && rect.Bottom > rect.Top;
    }

    public static INPUT KeyInput(ushort vk, ushort scan, uint flags) {
      INPUT input = new INPUT();
      input.type = 1;
      input.u.ki.wVk = vk;
      input.u.ki.wScan = scan;
      input.u.ki.dwFlags = flags;
      input.u.ki.time = 0;
      input.u.ki.dwExtraInfo = IntPtr.Zero;
      return input;
    }

    public sealed class InputDeliveryException : InvalidOperationException {
      public readonly uint Inserted;
      public InputDeliveryException(uint inserted, int expected, int error)
        : base(String.Format(CultureInfo.InvariantCulture, "SendInput inserted {0} of {1} events (Win32 error {2})", inserted, expected, error)) {
        Inserted = inserted;
      }
    }

    public static void SendChecked(INPUT[] inputs) {
      uint sent = SendInput((uint)inputs.Length, inputs, Marshal.SizeOf(typeof(INPUT)));
      if (sent != (uint)inputs.Length) {
        int error = Marshal.GetLastWin32Error();
        throw new InputDeliveryException(sent, inputs.Length, error);
      }
    }

    public static void SendKey(ushort vk, uint flags) {
      lock (HeldGate) {
        if ((flags & KEYEVENTF_KEYUP) == 0) HeldKeys.Add(vk);
        SendChecked(new INPUT[] { KeyInput(vk, 0, flags) });
        if ((flags & KEYEVENTF_KEYUP) != 0) HeldKeys.Remove(vk);
      }
    }
  }

  internal sealed class AgentException : Exception {
    public readonly string Code;
    public AgentException(string code, string message) : base(message) {
      Code = code;
    }
  }

  internal sealed class RequestContext {
    public object Id;
    public string Tool;
    public Dictionary<string, object> Args;
    public DateTime Deadline;
    public volatile bool Cancelled;
    public volatile bool InputStarted;
    public volatile int CharsSent;
    public System.Threading.Timer Watchdog;
    public Func<object> Partial;
    public volatile ForegroundLease Lease;
    public SemaphoreSlim Lane;
    private int replied;
    private int laneHeld;

    public void TakeLane() {
      Interlocked.Exchange(ref laneHeld, 1);
      if (Cancelled) ReleaseLane();
    }

    public void ReleaseLane() {
      if (Interlocked.Exchange(ref laneHeld, 0) == 1) Lane.Release();
    }

    public bool ClaimReply() {
      return Interlocked.Exchange(ref replied, 1) == 0;
    }

    public int RemainingMs {
      get { return (int)Math.Max(0, Math.Min(Int32.MaxValue, (Deadline - DateTime.UtcNow).TotalMilliseconds)); }
    }
  }

  internal sealed class ForegroundLease {
    private static readonly object Gate = new object();
    private static IntPtr parkedPrior = IntPtr.Zero;
    private static IntPtr parkedApp = IntPtr.Zero;
    private static System.Threading.Timer parkedTimer;

    private readonly IntPtr target;
    private readonly bool restore;
    private readonly HashSet<long> popupsBefore;
    private readonly HashSet<long> childrenBefore = new HashSet<long>();
    private static IntPtr openEdit = IntPtr.Zero;
    public bool AwaitEdit;
    public bool AwaitMenu;
    public bool ClosesEdit;
    public bool ClosesMenu;
    private IntPtr prior = IntPtr.Zero;
    private IntPtr above = IntPtr.Zero;
    private Win32Native.POINT cursorBefore;
    private Win32Native.POINT cursorLeft;
    private bool cursorMoved;
    private int released;
    private volatile bool abandoned;
    public bool Taken;
    public bool Restored;
    public bool PointerRestored;
    public string Kept;
    public bool PageMenu;
    private static bool parkedPageMenu;
    public bool PointerUsed { get { return cursorMoved; } }
    public string KeepReason = "menu_open";

    private ForegroundLease(IntPtr target, bool restore) {
      this.target = target;
      this.restore = restore;
      popupsBefore = target == IntPtr.Zero ? new HashSet<long>() : WindowIdentity.OpenPopups(target);
      if (target != IntPtr.Zero && restore) {
        Win32Native.EnumChildWindows(target, delegate(IntPtr child, IntPtr l) { childrenBefore.Add(child.ToInt64()); return true; }, IntPtr.Zero);
      }
      Win32Native.GetCursorPos(out cursorBefore);
    }

    public static ForegroundLease Observe(IntPtr target, bool restore) {
      ForegroundLease lease = new ForegroundLease(target, restore);
      lease.prior = Win32Native.GetForegroundWindow();
      lease.above = target == IntPtr.Zero ? IntPtr.Zero : Win32Native.GetWindow(target, Win32Native.GW_HWNDPREV);
      lease.AdoptParked();
      Program.NoteLease(lease);
      return lease;
    }

    public static ForegroundLease Take(IntPtr target, bool restore) {
      WindowIdentity.AssertUsableForInput(target);
      ForegroundLease lease = Observe(target, restore);
      IntPtr wanted = WindowIdentity.ActiveWindowOf(target);
      IntPtr front = Win32Native.GetForegroundWindow();
      if (front == wanted || (WindowIdentity.BelongsTo(front, target) && WindowIdentity.IsPopupOf(front, target))) return lease;
      Program.CheckLive();
      lease.Taken = true;
      bool shown = WindowIdentity.BringToFront(wanted);
      if (lease.abandoned) {
        lease.GiveBack();
        Program.CheckLive();
      }
      if (!shown) {
        lease.Release();
        throw new AgentException("foreground_refused", "Windows did not let this app come to the front, so no input was sent.");
      }
      return lease;
    }

    private void AdoptParked() {
      lock (Gate) {
        if (parkedPrior == IntPtr.Zero) return;
        if (WindowIdentity.BelongsTo(prior, parkedApp) && Win32Native.IsWindow(parkedPrior)) {
          prior = parkedPrior;
          PageMenu = parkedPageMenu;
        }
        parkedPageMenu = false;
        parkedPrior = IntPtr.Zero;
        parkedApp = IntPtr.Zero;
        if (parkedTimer != null) { parkedTimer.Dispose(); parkedTimer = null; }
      }
    }

    public void PointerAt(int x, int y) {
      cursorMoved = true;
      cursorLeft.X = x;
      cursorLeft.Y = y;
    }

    public void SettleFocus() {
      for (int i = 0; i < 6; i++) {
        IntPtr front = Win32Native.GetForegroundWindow();
        if (front != prior && WindowIdentity.BelongsTo(front, target) && !WindowIdentity.IsPopupOf(prior, target)) { Taken = true; return; }
        Thread.Sleep(20);
      }
    }

    private void GiveBack() {
      if (!restore || target == IntPtr.Zero || prior == IntPtr.Zero || !Win32Native.IsWindow(prior) || WindowIdentity.IsPopupOf(prior, target)) return;
      IntPtr front = Win32Native.GetForegroundWindow();
      if (front != prior && WindowIdentity.BelongsTo(front, target)) Restored = WindowIdentity.BringToFront(prior);
    }

    public void Abandon() {
      abandoned = true;
      if (Interlocked.Exchange(ref released, 1) == 1) return;
      Win32Native.POINT now;
      if (cursorMoved && restore && Win32Native.GetCursorPos(out now) && now.X == cursorLeft.X && now.Y == cursorLeft.Y) PointerRestored = Win32Native.SetCursorPos(cursorBefore.X, cursorBefore.Y);
      GiveBack();
    }

    public void Release() {
      if (Interlocked.Exchange(ref released, 1) == 1) return;
      if (cursorMoved && restore) {
        Win32Native.POINT now;
        if (Win32Native.GetCursorPos(out now) && now.X == cursorLeft.X && now.Y == cursorLeft.Y) {
          PointerRestored = Win32Native.SetCursorPos(cursorBefore.X, cursorBefore.Y);
        }
      }
      if (!restore || target == IntPtr.Zero || prior == IntPtr.Zero || !Win32Native.IsWindow(prior)) return;
      IntPtr front = Win32Native.GetForegroundWindow();
      if (WindowIdentity.IsPopupOf(prior, target)) return;
      if (front == prior || !WindowIdentity.BelongsTo(front, target)) {
        Restored = front == prior;
        return;
      }
      for (int i = 0; i < 12 && (AwaitMenu ? !WindowIdentity.MenuOpen(target, popupsBefore) : ClosesMenu && WindowIdentity.MenuOpen(target, popupsBefore)); i++) Thread.Sleep(30);
      for (int i = 0; i < 10 && ClosesEdit && openEdit != IntPtr.Zero && NewEdit() == openEdit; i++) Thread.Sleep(30);
      bool pageMenu = PageMenu && Program.PageMenuOpen(target);
      if (abandoned) { GiveBack(); return; }
      if (pageMenu || WindowIdentity.MenuOpen(target, popupsBefore)) {
        Kept = KeepReason;
        parkedPageMenu = pageMenu;
        Park();
        return;
      }
      for (int i = 0; i < (AwaitEdit ? 10 : 1); i++) {
        IntPtr edit = NewEdit();
        if (edit != IntPtr.Zero) {
          Kept = "text_edit_open";
          openEdit = edit;
          Park();
          return;
        }
        if (AwaitEdit) Thread.Sleep(30);
      }
      openEdit = IntPtr.Zero;
      Restored = WindowIdentity.BringToFront(prior);
      if (Restored && above != IntPtr.Zero && above != prior && Win32Native.IsWindow(above) && !WindowIdentity.BelongsTo(above, target)) {
        Win32Native.SetWindowPos(target, above, 0, 0, 0, 0, Win32Native.SWP_NOMOVE | Win32Native.SWP_NOSIZE | Win32Native.SWP_NOACTIVATE | Win32Native.SWP_ASYNCWINDOWPOS);
      }
    }

    private IntPtr NewEdit() {
      Win32Native.GUITHREADINFO info = new Win32Native.GUITHREADINFO();
      info.cbSize = Marshal.SizeOf(typeof(Win32Native.GUITHREADINFO));
      uint pid;
      if (!Win32Native.GetGUIThreadInfo(Win32Native.GetWindowThreadProcessId(target, out pid), ref info)) return IntPtr.Zero;
      IntPtr focus = info.hwndFocus;
      if (focus == IntPtr.Zero || Win32Native.GetAncestor(focus, Win32Native.GA_ROOT) != target || !Program.IsEditClass(Win32Native.ClassOf(focus))) return IntPtr.Zero;
      return focus == openEdit || !childrenBefore.Contains(focus.ToInt64()) ? focus : IntPtr.Zero;
    }

    private void Park() {
      lock (Gate) {
        parkedPrior = prior;
        parkedApp = target;
        if (parkedTimer != null) parkedTimer.Dispose();
        parkedTimer = new System.Threading.Timer(delegate(object state) { ReturnParked(); }, null, 30000, Timeout.Infinite);
      }
    }

    public static void ReturnParked() {
      IntPtr back;
      IntPtr app;
      lock (Gate) {
        back = parkedPrior;
        app = parkedApp;
        parkedPrior = IntPtr.Zero;
        parkedApp = IntPtr.Zero;
        if (parkedTimer != null) { parkedTimer.Dispose(); parkedTimer = null; }
      }
      if (back == IntPtr.Zero || !Win32Native.IsWindow(back)) return;
      if (WindowIdentity.BelongsTo(Win32Native.GetForegroundWindow(), app)) WindowIdentity.BringToFront(back);
    }

    public void Describe(Dictionary<string, object> receipt) {
      receipt["pointer_moved"] = cursorMoved;
      if (cursorMoved) receipt["pointer_restored"] = PointerRestored;
      receipt["foreground_taken"] = Taken;
      if (Taken) {
        receipt["foreground_restored"] = Restored;
        if (Kept != null) receipt["foreground_kept"] = Kept;
      }
    }
  }

  internal static class WindowIdentity {
    private static readonly int SelfIntegrity = Win32Native.IntegrityLevel(Process.GetCurrentProcess().Id);

    public static bool IsShellSurface(IntPtr hwnd) {
      string cls = Win32Native.ClassOf(hwnd);
      return cls == "Progman" || cls == "WorkerW" || cls == "Shell_TrayWnd" || cls == "Shell_SecondaryTrayWnd";
    }

    public static bool IsFrameHost(IntPtr hwnd) {
      return Win32Native.ClassOf(hwnd) == "ApplicationFrameWindow";
    }

    public static HashSet<int> PidsOf(IntPtr hwnd) {
      HashSet<int> pids = new HashSet<int>();
      if (!IsFrameHost(hwnd)) {
        pids.Add(Win32Native.PidOf(hwnd));
        return pids;
      }
      int host = Win32Native.PidOf(hwnd);
      Win32Native.EnumChildWindows(hwnd, delegate(IntPtr child, IntPtr l) {
        int pid = Win32Native.PidOf(child);
        if (pid != host) pids.Add(pid);
        return true;
      }, IntPtr.Zero);
      return pids;
    }

    public static bool BelongsTo(IntPtr candidate, IntPtr target) {
      if (candidate == IntPtr.Zero || target == IntPtr.Zero) return false;
      IntPtr a = Win32Native.GetAncestor(candidate, Win32Native.GA_ROOT);
      IntPtr b = Win32Native.GetAncestor(target, Win32Native.GA_ROOT);
      if (a == IntPtr.Zero) a = candidate;
      if (b == IntPtr.Zero) b = target;
      if (a == b) return true;
      if (Win32Native.GetAncestor(a, Win32Native.GA_ROOTOWNER) == Win32Native.GetAncestor(b, Win32Native.GA_ROOTOWNER)) return true;
      if (IsShellSurface(a) || IsShellSurface(b)) return false;
      if (IsFrameHost(a) && IsFrameHost(b)) return false;
      HashSet<int> pids = PidsOf(b);
      return pids.Contains(Win32Native.PidOf(a));
    }

    public static bool IsPopupOf(IntPtr candidate, IntPtr target) {
      if (!BelongsTo(candidate, target)) return false;
      if (candidate == target) return true;
      if (Win32Native.GetAncestor(candidate, Win32Native.GA_ROOTOWNER) == Win32Native.GetAncestor(target, Win32Native.GA_ROOTOWNER)) return true;
      int style = Win32Native.GetWindowLong(candidate, Win32Native.GWL_STYLE);
      return (style & Win32Native.WS_CAPTION) != Win32Native.WS_CAPTION;
    }

    public static HashSet<long> OpenPopups(IntPtr target) {
      HashSet<long> found = new HashSet<long>();
      Win32Native.EnumWindows(delegate(IntPtr h, IntPtr l) {
        if (h == target || !Win32Native.IsWindowVisible(h) || Win32Native.IsCloaked(h)) return true;
        int style = Win32Native.GetWindowLong(h, Win32Native.GWL_STYLE);
        if ((style & Win32Native.WS_POPUP) == 0 || (style & Win32Native.WS_CAPTION) == Win32Native.WS_CAPTION) return true;
        int ex = Win32Native.GetWindowLong(h, Win32Native.GWL_EXSTYLE);
        if ((ex & Win32Native.WS_EX_TRANSPARENT) != 0) return true;
        string cls = Win32Native.ClassOf(h);
        if (cls.IndexOf("tooltip", StringComparison.OrdinalIgnoreCase) >= 0 || cls.IndexOf("Shadow", StringComparison.OrdinalIgnoreCase) >= 0 || cls.IndexOf("IME", StringComparison.Ordinal) >= 0) return true;
        Win32Native.RECT r;
        if (!Win32Native.GetWindowRect(h, out r) || r.Right - r.Left < 12 || r.Bottom - r.Top < 12) return true;
        if (BelongsTo(h, target)) found.Add(h.ToInt64());
        return true;
      }, IntPtr.Zero);
      return found;
    }

    public static bool MenuOpen(IntPtr target, HashSet<long> before) {
      Win32Native.GUITHREADINFO info = new Win32Native.GUITHREADINFO();
      info.cbSize = Marshal.SizeOf(typeof(Win32Native.GUITHREADINFO));
      uint pid;
      if (Win32Native.GetGUIThreadInfo(Win32Native.GetWindowThreadProcessId(target, out pid), ref info) && (info.flags & 0x1C) != 0) return true;
      foreach (long popup in OpenPopups(target)) {
        if (!before.Contains(popup)) return true;
      }
      return false;
    }

    public static IntPtr ActiveWindowOf(IntPtr target) {
      IntPtr popup = Win32Native.GetLastActivePopup(target);
      if (popup != IntPtr.Zero && popup != target && Win32Native.IsWindowVisible(popup) && Win32Native.IsWindowEnabled(popup)
          && (Win32Native.GetWindowLong(popup, Win32Native.GWL_STYLE) & Win32Native.WS_CAPTION) == Win32Native.WS_CAPTION) return popup;
      return target;
    }

    public static bool RunsElevated(int pid) {
      if (pid <= 0 || SelfIntegrity < 0) return false;
      int level = Win32Native.IntegrityLevel(pid);
      return level > SelfIntegrity;
    }

    public static void AssertUsableForInput(IntPtr target) {
      if (!Win32Native.DesktopAvailable()) throw new AgentException("screen_locked", "The screen is locked or showing a secure prompt, so no input was sent. Ask the person to unlock it.");
      if (target == IntPtr.Zero || !Win32Native.IsWindow(target)) throw new AgentException("app_not_found", "The window for this app no longer exists. No input was sent.");
      if (Win32Native.IsIconic(target)) throw new AgentException("window_minimized", "window_minimized: this window is minimized, so it has no place on screen to point at or type into. No input was sent; use element refs, or ask the person to restore it.");
      if (RunsElevated(Win32Native.PidOf(target))) throw new AgentException("elevated_window", "This app runs with administrator rights, and Windows blocks input to it from Computer Use. No input was sent; ask the person to do this step.");
      AssertResponds(target);
    }

    public static void AssertResponds(IntPtr target) {
      if (!Win32Native.Responds(target, 1500)) throw new AgentException("app_not_responding", "This app is not responding, so nothing was sent to it. Other apps still work; try again when it recovers.");
    }

    public static bool BringToFront(IntPtr hwnd) {
      if (hwnd == IntPtr.Zero || !Win32Native.IsWindow(hwnd)) return false;
      if (Win32Native.GetForegroundWindow() == hwnd) return true;
      for (int attempt = 0; attempt < 3; attempt++) {
        if (attempt > 0) {
          Win32Native.INPUT nudge = new Win32Native.INPUT();
          nudge.type = 0;
          Win32Native.SendInput(1, new Win32Native.INPUT[] { nudge }, Marshal.SizeOf(typeof(Win32Native.INPUT)));
        }
        IntPtr front = Win32Native.GetForegroundWindow();
        if (attempt == 2 && front != IntPtr.Zero && Win32Native.Responds(front, 300) && Win32Native.Responds(hwnd, 300)) {
          uint ignored;
          uint self = Win32Native.GetCurrentThreadId();
          uint frontThread = Win32Native.GetWindowThreadProcessId(front, out ignored);
          bool attached = frontThread != 0 && frontThread != self && Win32Native.AttachThreadInput(self, frontThread, true);
          try {
            Win32Native.BringWindowToTop(hwnd);
            Win32Native.SetForegroundWindow(hwnd);
          } finally {
            if (attached) Win32Native.AttachThreadInput(self, frontThread, false);
          }
        } else {
          Win32Native.SetForegroundWindow(hwnd);
        }
        for (int i = 0; i < 12; i++) {
          if (Win32Native.GetForegroundWindow() == hwnd) return true;
          Thread.Sleep(12);
        }
      }
      return false;
    }
  }

  internal sealed class WindowEntry {
    public IntPtr Hwnd;
    public long HwndId;
    public int Pid;
    public string ProcessName;
    public string Title;
    public string ClassName;
    public int X;
    public int Y;
    public int W;
    public int H;
    public bool Minimized;
    public bool Frontmost;
    public bool Capturable;
    public int Index;
  }

  public static class Program {
    private static readonly JavaScriptSerializer Json = CreateSerializer();
    private static readonly int SelfPid = Process.GetCurrentProcess().Id;
    private static readonly HashSet<int> ProtectedPids = LoadProtectedPids();
    private static readonly HashSet<string> ProtectedNames = new HashSet<string>(StringComparer.OrdinalIgnoreCase) {
      "Codewhale Computer Use",
      "win32-agent",
    };
    private static readonly Dictionary<string, string[]> AppAliases = new Dictionary<string, string[]>(StringComparer.OrdinalIgnoreCase) {
      { "calc", new string[] { "Calculator", "CalculatorApp" } },
      { "calculator", new string[] { "Calculator", "CalculatorApp" } },
      { "wt", new string[] { "WindowsTerminal" } },
      { "terminal", new string[] { "WindowsTerminal" } },
      { "windows terminal", new string[] { "WindowsTerminal" } },
      { "mspaint", new string[] { "Paint", "mspaint" } },
      { "paint", new string[] { "Paint", "mspaint" } },
      { "snippingtool", new string[] { "Snipping Tool", "SnippingTool" } },
      { "notepad", new string[] { "Notepad" } },
      { "explorer", new string[] { "File Explorer", "explorer" } },
    };

    private static bool IsUwpHostProcess(string processName) {
      return String.Equals(NormalizeAppName(processName), "ApplicationFrameHost", StringComparison.OrdinalIgnoreCase);
    }

    private static bool MatchesTargetLoosely(WindowEntry win, string target) {
      if (win == null || String.IsNullOrEmpty(target)) return false;
      string[] candidates = ExpandTargetNames(target);
      string normProc = NormalizeAppName(win.ProcessName);
      for (int i = 0; i < candidates.Length; i++) {
        string c = candidates[i];
        if (String.Equals(normProc, c, StringComparison.OrdinalIgnoreCase)
            || String.Equals(win.Title, c, StringComparison.OrdinalIgnoreCase)) {
          return true;
        }
        if (c.Length >= 3) {
          if (!String.IsNullOrEmpty(normProc) && normProc.IndexOf(c, StringComparison.OrdinalIgnoreCase) >= 0) return true;
          if (!String.IsNullOrEmpty(win.Title) && win.Title.IndexOf(c, StringComparison.OrdinalIgnoreCase) >= 0) return true;
        }
      }
      return false;
    }

    private static string[] ExpandTargetNames(string name) {
      string norm = NormalizeAppName(name);
      if (String.IsNullOrEmpty(norm)) return new string[0];
      List<string> names = new List<string> { norm };
      string[] aliases;
      if (AppAliases.TryGetValue(norm, out aliases)) {
        for (int i = 0; i < aliases.Length; i++) names.Add(aliases[i]);
      }
      return names.ToArray();
    }

    private static HashSet<int> LoadProtectedPids() {
      HashSet<int> set = new HashSet<int>();
      set.Add(SelfPid);
      string raw = Environment.GetEnvironmentVariable("CODEWHALE_CU_PROTECTED_PIDS") ?? "";
      string[] parts = raw.Split(',');
      for (int i = 0; i < parts.Length; i++) {
        int pid;
        if (Int32.TryParse(parts[i].Trim(), NumberStyles.Integer, CultureInfo.InvariantCulture, out pid) && pid > 0) {
          set.Add(pid);
        }
      }
      return set;
    }

    private static string QuoteWindowsArg(string value) {
      string escaped = Regex.Replace(value, @"(\\*)" + "\"", "$1$1\\\"");
      escaped = Regex.Replace(escaped, @"(\\+)$", "$1$1");
      return "\"" + escaped + "\"";
    }

    private static JavaScriptSerializer CreateSerializer() {
      JavaScriptSerializer s = new JavaScriptSerializer();
      s.MaxJsonLength = 64 * 1024 * 1024;
      s.RecursionLimit = 256;
      return s;
    }

    private static void RegisterUiaProviders() {
      try {
        System.Reflection.AssemblyName assembly = typeof(AutomationElement).Assembly.GetName();
        assembly.Name = "UIAutomationClientsideProviders";
        try {
          ClientSettings.RegisterClientSideProviderAssembly(assembly);
        } catch (NullReferenceException) {
          ClientSettings.RegisterClientSideProviderAssembly(assembly);
        }
      } catch { }
    }

    private static StreamWriter OutWriter;

    private static readonly object OutLock = new object();
    [ThreadStatic] private static RequestContext Current;
    private static readonly SemaphoreSlim InputLane = new SemaphoreSlim(1, 1);
    private static readonly Dictionary<string, RequestContext> ActiveRequests = new Dictionary<string, RequestContext>();
    private static readonly Dictionary<long, KeyValuePair<int, List<string>>> ObservedTitles = new Dictionary<long, KeyValuePair<int, List<string>>>();
    private static readonly HashSet<string> LaneTools = new HashSet<string>(StringComparer.Ordinal) {
      "open_application", "focus_window", "park_window", "set_window_frame", "set_value", "focus_element", "perform_action",
      "focused_control", "mouse_move", "click", "drag", "mouse_down", "mouse_up", "scroll", "type", "key", "hold_key",
      "invoke_menu", "select_text",
    };
    private static ForegroundLease HeldLease;
    private const int CancelGraceMs = 600;

    [STAThread]
    public static int Main(string[] args) {
      Win32Native.InitDpiAwareness();
      RegisterUiaProviders();
      UTF8Encoding utf8NoBom = new UTF8Encoding(false);
      StreamReader reader = new StreamReader(Console.OpenStandardInput(), utf8NoBom);
      OutWriter = new StreamWriter(Console.OpenStandardOutput(), utf8NoBom);
      OutWriter.AutoFlush = true;

      string line;
      while ((line = reader.ReadLine()) != null) {
        if (String.IsNullOrWhiteSpace(line)) continue;
        object id = null;
        try {
          Dictionary<string, object> req = Json.DeserializeObject(line) as Dictionary<string, object>;
          if (req == null) {
            WriteReply(null, false, null, "bad_payload", "request must be a JSON object", false);
            continue;
          }
          req.TryGetValue("id", out id);
          string tool = GetString(req, "tool");
          Dictionary<string, object> toolArgs = GetDict(req, "args") ?? new Dictionary<string, object>();
          if (String.IsNullOrEmpty(tool)) {
            WriteReply(id, false, null, "bad_args", "missing tool name", false);
            continue;
          }
          if (tool == "shutdown") {
            WriteReply(id, true, new Dictionary<string, object> { { "ok", true } }, null, null, false);
            break;
          }
          if (tool == "cancel") {
            RequestContext victim;
            lock (ActiveRequests) ActiveRequests.TryGetValue(GetString(toolArgs, "id") ?? "", out victim);
            if (victim != null) {
              victim.Cancelled = true;
              try { victim.Watchdog.Change(CancelGraceMs, Timeout.Infinite); } catch (ObjectDisposedException) { }
            }
            continue;
          }
          StartRequest(id, tool, toolArgs, GetInt(req, "timeout_ms", 30000));
        } catch (Exception ex) {
          WriteReply(id, false, null, InferErrorCode(ex.Message), ex.Message, false);
        }
      }
      lock (ActiveRequests) {
        foreach (RequestContext ctx in ActiveRequests.Values) ctx.Cancelled = true;
      }
      Win32Native.ReleaseEverythingHeld();
      lock (ActiveRequests) {
        foreach (RequestContext ctx in ActiveRequests.Values) {
          ForegroundLease lease = ctx.Lease;
          try { if (lease != null) lease.Abandon(); } catch { }
        }
      }
      ForegroundLease stillHeld = HeldLease;
      try { if (stillHeld != null) stillHeld.Abandon(); } catch { }
      ForegroundLease.ReturnParked();
      return 0;
    }

    private static void StartRequest(object id, string tool, Dictionary<string, object> toolArgs, int timeoutMs) {
      RequestContext ctx = new RequestContext();
      ctx.Id = id;
      ctx.Tool = tool;
      ctx.Args = toolArgs;
      ctx.Lane = InputLane;
      ctx.Deadline = DateTime.UtcNow.AddMilliseconds(Math.Max(250, timeoutMs));
      string key = Convert.ToString(id, CultureInfo.InvariantCulture) ?? "";
      lock (ActiveRequests) ActiveRequests[key] = ctx;
      Thread worker = new Thread(delegate() {
        try { RunRequest(ctx); }
        finally {
          lock (ActiveRequests) {
            RequestContext now;
            if (ActiveRequests.TryGetValue(key, out now) && now == ctx) ActiveRequests.Remove(key);
          }
        }
      });
      worker.IsBackground = true;
      worker.SetApartmentState(tool == "read_clipboard" || tool == "write_clipboard" || tool == "list_apps" || tool == "identify_app" || tool == "open_application" ? ApartmentState.STA : ApartmentState.MTA);
      ctx.Watchdog = new System.Threading.Timer(delegate(object state) { ExpireRequest(ctx); }, null, Math.Max(250, timeoutMs), Timeout.Infinite);
      worker.Start();
    }

    private static void ExpireRequest(RequestContext ctx) {
      object partial = null;
      bool cancelled = ctx.Cancelled;
      Func<object> salvage = ctx.Partial;
      if (salvage != null && !cancelled) {
        try { partial = salvage(); } catch { }
      }
      if (!ctx.ClaimReply()) return;
      ctx.Cancelled = true;
      Thread.MemoryBarrier();
      bool mayHaveActed = ctx.InputStarted;
      try { Win32Native.SetThreadDpiAwarenessContext(Win32Native.DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2); } catch { }
      ForegroundLease lease = ctx.Lease;
      try {
        if (lease != null && lease != HeldLease) {
          if (HeldLease == null && Win32Native.ReleaseEverythingHeld()) Thread.Sleep(40);
          lease.Abandon();
        }
      } catch { }
      ctx.ReleaseLane();
      if (partial != null) {
        WriteReply(ctx.Id, true, partial, null, null, false);
        return;
      }
      if (cancelled) {
        WriteReply(ctx.Id, false, null, "cancelled", "computer request cancelled", mayHaveActed);
        return;
      }
      WriteReply(ctx.Id, false, null, "app_not_responding", mayHaveActed
        ? "The app did not finish handling this in time. It may still take effect; observe before anything else and do not repeat it."
        : "The app did not answer in time. Nothing was sent to it; other apps still work.", mayHaveActed);
    }

    private static void RunRequest(RequestContext ctx) {
      Current = ctx;
      try { Win32Native.SetThreadDpiAwarenessContext(Win32Native.DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2); } catch { }
      bool ok = false;
      object result = null;
      string code = null;
      string error = null;
      try {
        if (LaneTools.Contains(ctx.Tool)) {
          if (!InputLane.Wait(Math.Max(0, ctx.RemainingMs - 150))) {
            throw new AgentException("input_busy", "Another action is still in progress on this computer. Nothing was sent for this one.");
          }
          ctx.TakeLane();
        }
        CheckLive();
        result = Dispatch(ctx.Tool, ctx.Args);
        ok = true;
      } catch (AgentException ae) {
        code = ae.Code;
        error = ae.Message;
      } catch (ElementNotEnabledException) {
        code = "element_disabled";
        error = "element_disabled: observed element is disabled";
      } catch (ElementNotAvailableException) {
        code = "element_stale";
        error = "element_stale: observed element no longer exists";
      } catch (Exception ex) {
        code = InferErrorCode(ex.Message);
        error = ex.Message;
      } finally {
        ctx.ReleaseLane();
        if (ctx.Watchdog != null) ctx.Watchdog.Dispose();
      }
      if (!ctx.ClaimReply()) return;
      try {
        WriteReply(ctx.Id, ok, result, code, error, ctx.InputStarted);
      } catch (Exception ex) {
        WriteReply(ctx.Id, false, null, "agent_error", "reply could not be written: " + ex.Message, ctx.InputStarted);
      }
    }

    internal static void NoteLease(ForegroundLease lease) {
      if (Current != null) Current.Lease = lease;
    }

    internal static void CheckLive() {
      if (Current != null && Current.Cancelled) throw new AgentException("cancelled", "computer request cancelled");
    }

    private static void BeginInput() {
      if (Current != null) Current.InputStarted = true;
      Thread.MemoryBarrier();
      CheckLive();
    }

    private static void Aim(ForegroundLease lease, int x, int y, IntPtr hwnd) {
      AssertPointReaches(x, y, hwnd);
      Win32Native.POINT now;
      CheckLive();
      if (!Win32Native.GetCursorPos(out now) || now.X != x || now.Y != y) MovePointer(lease, x, y);
    }

    private static void Pause(int ms) {
      DateTime until = DateTime.UtcNow.AddMilliseconds(ms);
      while (true) {
        CheckLive();
        double left = (until - DateTime.UtcNow).TotalMilliseconds;
        if (left <= 0) return;
        Thread.Sleep((int)Math.Max(1, Math.Min(40, left)));
      }
    }

    private static bool RunBounded(ThreadStart work, int waitMs) {
      Exception failure = null;
      RequestContext ctx = Current;
      ManualResetEvent done = new ManualResetEvent(false);
      Thread helper = new Thread(delegate() {
        Current = ctx;
        try { Win32Native.SetThreadDpiAwarenessContext(Win32Native.DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2); } catch { }
        try { work(); } catch (Exception ex) { failure = ex; } finally { done.Set(); }
      });
      helper.IsBackground = true;
      helper.SetApartmentState(ApartmentState.MTA);
      helper.Start();
      DateTime until = DateTime.UtcNow.AddMilliseconds(waitMs);
      while (!done.WaitOne(25)) {
        CheckLive();
        if (DateTime.UtcNow >= until) return false;
      }
      if (failure is AgentException) throw failure;
      if (failure is ElementNotEnabledException) throw new AgentException("element_disabled", "element_disabled: observed element is disabled");
      if (failure is ElementNotAvailableException) throw new AgentException("element_stale", "element_stale: observed element no longer exists");
      if (failure != null) throw new InvalidOperationException(failure.Message, failure);
      return true;
    }

    private static void AssertNotProtectedHwnd(IntPtr hwnd) {
      if (IsProtectedHwnd(hwnd)) throw new AgentException("protected_application", "The Computer Use controls belong to the user and cannot be operated by this plugin.");
    }

    private static void AssertReachable(IntPtr hwnd) {
      if (!Win32Native.DesktopAvailable()) throw new AgentException("screen_locked", "The screen is locked or showing a secure prompt, so nothing was sent. Ask the person to unlock it.");
      if (hwnd == IntPtr.Zero || !Win32Native.IsWindow(hwnd)) throw new AgentException("app_not_found", "The window for this app no longer exists. Nothing was sent.");
      AssertNotProtectedHwnd(hwnd);
      if (WindowIdentity.RunsElevated(Win32Native.PidOf(hwnd))) throw new AgentException("elevated_window", "This app runs with administrator rights, and Windows blocks Computer Use from operating it. Nothing was sent; ask the person to do this step.");
      WindowIdentity.AssertResponds(hwnd);
    }

    private static IntPtr LeaseWindow(IntPtr hwnd) {
      if (hwnd == IntPtr.Zero) return hwnd;
      int style = Win32Native.GetWindowLong(hwnd, Win32Native.GWL_STYLE);
      if ((style & Win32Native.WS_CAPTION) == Win32Native.WS_CAPTION) return hwnd;
      IntPtr owner = Win32Native.GetAncestor(hwnd, Win32Native.GA_ROOTOWNER);
      return owner != IntPtr.Zero && owner != hwnd && Win32Native.IsWindowVisible(owner) ? owner : hwnd;
    }

    private static IntPtr ResolveInputWindow(Dictionary<string, object> args) {
      Dictionary<string, object> appRef = GetDict(args, "app_ref");
      long? windowId = GetNullableLong(args, "window_id");
      if (!windowId.HasValue && (appRef == null || appRef.Count == 0)) return IntPtr.Zero;
      WindowEntry win = ResolveTargetWindow(args);
      if (win == null) throw new AgentException("app_not_found", "No open window belongs to this app any more. Nothing was sent.");
      AssertNotProtectedPid(win.Pid, win.ProcessName);
      return win.Hwnd;
    }

    private static IntPtr RootAt(int x, int y) {
      Win32Native.POINT pt = new Win32Native.POINT { X = x, Y = y };
      IntPtr raw = Win32Native.WindowFromPoint(pt);
      if (raw == IntPtr.Zero) return IntPtr.Zero;
      IntPtr root = Win32Native.GetAncestor(raw, Win32Native.GA_ROOT);
      return root != IntPtr.Zero ? root : raw;
    }

    private static void AssertPointReaches(int x, int y, IntPtr target) {
      AssertPointNotProtected(x, y);
      if (target == IntPtr.Zero) return;
      IntPtr top = RootAt(x, y);
      if (top == IntPtr.Zero) throw new AgentException("point_off_window", "point_off_window: this point is not on any window. No input was sent.");
      if (WindowIdentity.BelongsTo(top, target)) return;
      string cover = SafeProcessName(Win32Native.PidOf(top)) ?? "another app";
      Win32Native.RECT r;
      bool inside = Win32Native.GetVisibleBounds(target, out r) && x >= r.Left && x < r.Right && y >= r.Top && y < r.Bottom;
      throw new AgentException(inside ? "point_covered" : "point_off_window", inside
        ? "point_covered: " + cover + " covers this point even with the app in front, so a click here would reach " + cover + ". No input was sent."
        : "point_off_window: this point is outside the app's window. No input was sent; take a fresh screenshot.");
    }

    private static bool WantsRestore(Dictionary<string, object> args) {
      return GetBool(args, "restore_focus", false);
    }

    private static bool Same(double a, double b) {
      return Math.Abs(a - b) < 0.01;
    }

    internal static bool IsEditClass(string cls) {
      if (String.IsNullOrEmpty(cls)) return false;
      return cls == "Edit" || cls.StartsWith("RichEdit", StringComparison.OrdinalIgnoreCase)
        || cls.IndexOf(".EDIT.", StringComparison.OrdinalIgnoreCase) >= 0 || cls.IndexOf(".RichEdit", StringComparison.OrdinalIgnoreCase) >= 0;
    }

    private static bool IsRichEdit(string cls) {
      return cls != null && cls.IndexOf("RichEdit", StringComparison.OrdinalIgnoreCase) >= 0;
    }

    private static bool Ask(IntPtr hwnd, uint msg, IntPtr w, IntPtr l, int timeoutMs, out IntPtr result) {
      return Win32Native.SendMessageTimeout(hwnd, msg, w, l, Win32Native.SMTO_ABORTIFHUNG, (uint)timeoutMs, out result) != IntPtr.Zero;
    }

    private static string WindowTextOf(IntPtr hwnd) {
      IntPtr n;
      if (!Ask(hwnd, 0x000E, IntPtr.Zero, IntPtr.Zero, 1500, out n)) return null;
      int length = n.ToInt32();
      if (length < 0 || length > 1000000) return null;
      IntPtr buffer = Marshal.AllocHGlobal((length + 2) * 2);
      try {
        Marshal.WriteInt16(buffer, 0);
        IntPtr got;
        if (!Ask(hwnd, 0x000D, new IntPtr(length + 1), buffer, 2500, out got)) return null;
        return Marshal.PtrToStringUni(buffer, Math.Min(length + 1, Math.Max(0, got.ToInt32())));
      } finally {
        Marshal.FreeHGlobal(buffer);
      }
    }

    private static string FoldNewlines(string s) {
      return s == null ? null : s.Replace("\r\n", "\r").Replace('\n', '\r').Replace('\v', '\r');
    }

    private static bool EditSelection(IntPtr hwnd, out int start, out int end) {
      start = -1;
      end = -1;
      IntPtr packed;
      if (!Ask(hwnd, 0x00B0, IntPtr.Zero, IntPtr.Zero, 1000, out packed)) return false;
      long raw = packed.ToInt64() & 0xFFFFFFFFL;
      if (raw == 0xFFFFFFFFL) return false;
      start = (int)(raw & 0xFFFF);
      end = (int)((raw >> 16) & 0xFFFF);
      return end >= start;
    }

    private static Dictionary<string, object> InsertIntoEdit(IntPtr edit, string text) {
      int style = Win32Native.GetWindowLong(edit, Win32Native.GWL_STYLE);
      if ((style & Win32Native.ES_READONLY) != 0) throw new AgentException("element_read_only", "element_read_only: control is read-only");
      if (!Win32Native.IsWindowEnabled(edit)) throw new AgentException("element_disabled", "element_disabled: observed element is disabled");
      string cls = Win32Native.ClassOf(edit);
      bool rich = IsRichEdit(cls);
      bool secret = (style & Win32Native.ES_PASSWORD) != 0;
      string wanted = text.Replace("\r\n", "\n").Replace('\r', '\n').Replace("\n", "\r\n");
      string before = secret ? null : WindowTextOf(edit);
      int start, end;
      bool placed = EditSelection(edit, out start, out end);
      BeginInput();
      IntPtr ignored;
      bool handled = Win32Native.SendMessageTimeoutText(edit, Win32Native.EM_REPLACESEL, new IntPtr(1), wanted, Win32Native.SMTO_ABORTIFHUNG, 8000, out ignored) != IntPtr.Zero;
      if (Current != null) Current.CharsSent = text.Length;
      Dictionary<string, object> receipt = new Dictionary<string, object> { { "ok", true }, { "chars", text.Length }, { "strategy", "edit-insert" } };
      if (!handled) {
        receipt["verified"] = false;
        receipt["note"] = "The app did not confirm the insertion in time. Read the field before typing again.";
        return receipt;
      }
      string after = secret ? null : WindowTextOf(edit);
      bool verified = false;
      if (before != null && after != null) {
        string source = rich ? FoldNewlines(before) : before;
        if (placed && end <= source.Length && start < 65535 && end < 65535 && source.Length < 65535) {
          verified = String.Equals(FoldNewlines(source.Substring(0, start) + wanted + source.Substring(end)), FoldNewlines(after), StringComparison.Ordinal);
        } else {
          verified = !String.Equals(before, after, StringComparison.Ordinal) && FoldNewlines(after).IndexOf(FoldNewlines(wanted), StringComparison.Ordinal) >= 0;
        }
      }
      receipt["verified"] = verified;
      if (secret) receipt["note"] = "This is a password field, so what it holds was not read back.";
      else if (!verified) receipt["note"] = "The field does not read back exactly as typed. Read it before typing again.";
      return receipt;
    }

    private static string ReadControlText(AutomationElement el, int max) {
      if (el == null) return null;
      try {
        if (el.Current.IsPassword) return null;
        object pat;
        if (el.TryGetCurrentPattern(TextPattern.Pattern, out pat)) return ((TextPattern)pat).DocumentRange.GetText(max);
        if (el.TryGetCurrentPattern(ValuePattern.Pattern, out pat)) return ((ValuePattern)pat).Current.Value ?? "";
      } catch { }
      return null;
    }

    private static AutomationElement FocusedElementOrNull() {
      try { return AutomationElement.FocusedElement; } catch { return null; }
    }

    private static bool FocusIsInside(AutomationElement el) {
      try {
        if (el.Current.HasKeyboardFocus) return true;
        int[] wanted = el.GetRuntimeId();
        AutomationElement cur = FocusedElementOrNull();
        for (int depth = 0; cur != null && depth < 14; depth++) {
          if (IntArraysEqual(cur.GetRuntimeId(), wanted)) return true;
          cur = TreeWalker.RawViewWalker.GetParent(cur);
        }
      } catch { }
      return false;
    }

    private static void FocusForInput(AutomationElement el) {
      if (FocusIsInside(el)) return;
      try { el.SetFocus(); }
      catch (ElementNotAvailableException) { throw; }
      catch (Exception) { }
      for (int i = 0; i < 20; i++) {
        if (FocusIsInside(el)) return;
        Pause(30);
      }
      throw new AgentException("text_focus_unconfirmed", "text_focus_unconfirmed: this control did not take keyboard focus, so nothing was typed. Click it first, or use set_value.");
    }

    private static void WaitForPersonKeys() {
      int[] keys = HeldLease != null ? new int[] { 0x10, 0x11, 0x12, 0x5B, 0x5C } : new int[] { 0x10, 0x11, 0x12, 0x5B, 0x5C, 0x01, 0x02, 0x04 };
      for (int i = 0; i < 60; i++) {
        bool down = false;
        for (int k = 0; k < keys.Length; k++) {
          if ((Win32Native.GetAsyncKeyState(keys[k]) & 0x8000) != 0) down = true;
        }
        if (!down) return;
        Pause(25);
      }
      throw new AgentException("input_busy", "A Shift, Ctrl, Alt or Windows key or a mouse button is being held down, so nothing was sent. Try again when it is released.");
    }

    private static AutomationElement DescendTo(AutomationElement root, int x, int y) {
      AutomationElement cur = root;
      CacheRequest cr = new CacheRequest();
      cr.Add(AutomationElement.BoundingRectangleProperty);
      cr.Add(AutomationElement.IsOffscreenProperty);
      for (int depth = 0; depth < 60; depth++) {
        CheckLive();
        AutomationElementCollection kids;
        using (cr.Activate()) kids = cur.FindAll(TreeScope.Children, Condition.TrueCondition);
        AutomationElement next = null;
        double best = Double.MaxValue;
        for (int i = 0; i < kids.Count; i++) {
          Rect r = kids[i].Cached.BoundingRectangle;
          if (r.IsEmpty || kids[i].Cached.IsOffscreen || !r.Contains(x, y)) continue;
          double area = r.Width * r.Height;
          if (area < best) { best = area; next = kids[i]; }
        }
        if (next == null) return cur;
        cur = next;
      }
      return cur;
    }

    internal static bool PageMenuOpen(IntPtr hwnd) {
      if (!Win32Native.ClassOf(hwnd).StartsWith("Chrome_WidgetWin", StringComparison.Ordinal) || !Win32Native.Responds(hwnd, 300)) return false;
      try {
        AutomationElement menu = AutomationElement.FromHandle(hwnd).FindFirst(TreeScope.Descendants, new AndCondition(
          new PropertyCondition(AutomationElement.ControlTypeProperty, ControlType.Menu), new PropertyCondition(AutomationElement.IsOffscreenProperty, false)));
        return menu != null && !menu.Current.BoundingRectangle.IsEmpty;
      } catch { return false; }
    }

    private static bool IsPressable(string role) {
      return role == "Button" || role == "SplitButton" || role == "Hyperlink" || role == "MenuItem" || role == "CheckBox" || role == "RadioButton" || role == "TabItem";
    }

    private sealed class EffectProbe {
      private readonly IntPtr target;
      private readonly HashSet<long> before;
      private readonly string title;

      public EffectProbe(IntPtr target) {
        this.target = target;
        before = Windows();
        title = Win32Native.TitleOf(target);
      }

      private HashSet<long> Windows() {
        HashSet<long> set = new HashSet<long>();
        Win32Native.EnumWindows(delegate(IntPtr h, IntPtr l) {
          if (Win32Native.IsWindowVisible(h) && !Win32Native.IsCloaked(h) && WindowIdentity.BelongsTo(h, target)) set.Add(h.ToInt64());
          return true;
        }, IntPtr.Zero);
        return set;
      }

      private DateTime silentSince = DateTime.MaxValue;

      public bool Settled() {
        if (Describe() != null) return true;
        if (Win32Native.Responds(target, 100)) silentSince = DateTime.MaxValue;
        else if (silentSince == DateTime.MaxValue) silentSince = DateTime.UtcNow;
        return silentSince != DateTime.MaxValue && (DateTime.UtcNow - silentSince).TotalMilliseconds > 1500;
      }

      public string Describe() {
        if (!Win32Native.IsWindow(target)) return "window_closed";
        foreach (long h in Windows()) {
          if (before.Contains(h)) continue;
          Win32Native.RECT r;
          IntPtr hwnd = new IntPtr(h);
          if ((Win32Native.GetWindowLong(hwnd, Win32Native.GWL_EXSTYLE) & 0x20) != 0 || Win32Native.ClassOf(hwnd) == "tooltips_class32") continue;
          if (!Win32Native.GetWindowRect(hwnd, out r) || r.Right - r.Left < 24 || r.Bottom - r.Top < 12) continue;
          return "window_opened";
        }
        return String.Equals(title, Win32Native.TitleOf(target), StringComparison.Ordinal) ? null : "title_changed";
      }
    }

    private static void SetPoint(Dictionary<string, object> receipt, AutomationElement el) {
      try {
        Dictionary<string, object> pos;
        Dictionary<string, object> sz;
        ReadElementRect(el, out pos, out sz);
        if (pos != null && sz != null) {
          receipt["x"] = (int)pos["x"] + ((int)sz["w"] / 2);
          receipt["y"] = (int)pos["y"] + ((int)sz["h"] / 2);
        }
      } catch { }
    }

    private static string ControlState(AutomationElement el) {
      try {
        StringBuilder sb = new StringBuilder();
        AutomationElement.AutomationElementInformation c = el.Current;
        sb.Append(c.Name).Append('|').Append(c.IsEnabled).Append('|').Append(c.HelpText).Append('|');
        object pat;
        if (el.TryGetCurrentPattern(TogglePattern.Pattern, out pat)) sb.Append(((TogglePattern)pat).Current.ToggleState);
        if (el.TryGetCurrentPattern(ExpandCollapsePattern.Pattern, out pat)) sb.Append(((ExpandCollapsePattern)pat).Current.ExpandCollapseState);
        if (el.TryGetCurrentPattern(SelectionItemPattern.Pattern, out pat)) sb.Append(((SelectionItemPattern)pat).Current.IsSelected);
        return sb.ToString();
      } catch {
        return null;
      }
    }

    private static string InferErrorCode(string message) {
      if (String.IsNullOrEmpty(message)) return "agent_error";
      string[] known = new string[] {
        "element_stale", "element_disabled", "element_read_only",
        "focused_control_unknown", "cursor_move_failed", "input_owner_unknown",
        "protected_application", "app_not_found", "unsupported_selector",
        "bad_args", "screen_locked"
      };
      for (int i = 0; i < known.Length; i++) {
        if (message.IndexOf(known[i], StringComparison.Ordinal) >= 0) return known[i];
      }
      return "agent_error";
    }

    private static void WriteReply(object id, bool ok, object result, string code, string error, bool inputStarted) {
      Dictionary<string, object> reply = new Dictionary<string, object>();
      if (id != null) reply["id"] = id;
      reply["ok"] = ok;
      if (ok) {
        reply["result"] = result;
      } else {
        reply["error"] = error ?? "unknown error";
        if (!String.IsNullOrEmpty(code)) reply["code"] = code;
        reply["input_started"] = inputStarted;
      }
      string serialized = Json.Serialize(reply);
      lock (OutLock) OutWriter.WriteLine(serialized);
    }

    private static object Dispatch(string tool, Dictionary<string, object> args) {
      switch (tool) {
        case "ping":
        case "capabilities":
          return HandleCapabilities();
        case "list_displays":
          return HandleListDisplays();
        case "identify_app":
          return HandleIdentifyApp(args);
        case "list_apps":
          return HandleListApps(args);
        case "list_windows":
          return HandleListWindows(args);
        case "open_application":
          return HandleOpenApplication(args);
        case "window_info":
          return HandleWindowInfo(args);
        case "capture_screen":
          return HandleCaptureScreen(args);
        case "capture_window":
          return HandleCaptureWindow(args);
        case "live_frame":
          return HandleLiveFrame(args);
        case "zoom":
          return HandleZoom(args);
        case "focus_window":
          return HandleFocusWindow(args);
        case "park_window":
          return HandleParkWindow(args);
        case "set_window_frame":
          return HandleSetWindowFrame(args);
        case "kill_app":
          return HandleKillApp(args);
        case "get_app_state":
          return HandleGetAppState(args);
        case "resolve_element":
          return HandleResolveElement(args);
        case "set_value":
          return HandleSetValue(args);
        case "get_value":
          return HandleGetValue(args);
        case "focus_element":
          return HandleFocusElement(args);
        case "perform_action":
          return HandlePerformAction(args);
        case "input_owner":
          return HandleInputOwner(args);
        case "focused_control":
          return HandleFocusedControl(args);
        case "cursor_position":
          return HandleCursorPosition();
        case "read_clipboard":
          return HandleReadClipboard();
        case "write_clipboard":
          return HandleWriteClipboard(args);
        case "mouse_move":
          return HandleMouseMove(args);
        case "click":
          return HandleClick(args);
        case "drag":
          return HandleDrag(args);
        case "mouse_down":
          return HandleMouseDown(args);
        case "mouse_up":
          return HandleMouseUp(args);
        case "scroll":
          return HandleScroll(args);
        case "type":
          return HandleType(args);
        case "key":
          return HandleKey(args);
        case "hold_key":
          return HandleHoldKey(args);
        case "invoke_menu":
          return HandleInvokeMenu(args);
        case "select_text":
          return HandleSelectText(args);
        case "release_input":
          return HandleReleaseInput(args);
        default:
          throw new AgentException("unsupported_tool", "unknown win32-agent tool: " + tool);
      }
    }

    private static Dictionary<string, object> HandleCapabilities() {
      Dictionary<string, object> caps = new Dictionary<string, object>();
      caps["background_capture"] = 1;
      caps["live_frame"] = 1;
      caps["container"] = 1;
      caps["element_identity"] = 1;
      caps["set_window_frame"] = 1;
      caps["kill_app"] = 1;
      caps["focus"] = 1;
      caps["get_value"] = 1;
      caps["resolve_element"] = 1;
      caps["input_owner"] = 1;
      caps["focused_control"] = 1;
      caps["agent_cursor"] = 1;
      caps["dpi_aware"] = 1;
      caps["invoke_menu"] = 1;
      caps["select_text"] = 1;
      caps["semantic_scroll"] = 1;
      caps["foreground_lease"] = 1;
      return new Dictionary<string, object> {
        { "pid", SelfPid },
        { "capabilities", caps }
      };
    }

    private static Dictionary<string, object> HandleListDisplays() {
      Screen[] screens = Screen.AllScreens;
      List<Dictionary<string, object>> list = new List<Dictionary<string, object>>();
      for (int i = 0; i < screens.Length; i++) {
        Screen s = screens[i];
        Rectangle b = s.Bounds;
        double scale = 1.0;
        try {
          Win32Native.POINT pt = new Win32Native.POINT { X = b.X + b.Width / 2, Y = b.Y + b.Height / 2 };
          IntPtr mon = Win32Native.MonitorFromPoint(pt, 2);
          if (mon != IntPtr.Zero) {
            uint dx, dy;
            if (Win32Native.GetDpiForMonitor(mon, 0, out dx, out dy) == 0 && dx > 0) {
              scale = Math.Round(dx / 96.0, 2);
            }
          }
        } catch { }
        Dictionary<string, object> item = new Dictionary<string, object>();
        item["index"] = i + 1;
        item["name"] = s.DeviceName;
        item["primary"] = s.Primary;
        item["x"] = b.X;
        item["y"] = b.Y;
        item["w"] = b.Width;
        item["h"] = b.Height;
        item["scale"] = scale;
        list.Add(item);
      }
      return new Dictionary<string, object> { { "displays", list } };
    }

    private static string SafeProcessName(int pid) {
      if (pid <= 0) return null;
      try {
        using (Process p = Process.GetProcessById(pid)) {
          return p.ProcessName;
        }
      } catch {
        return null;
      }
    }

    private static bool IsProtectedProcess(int pid, string name) {
      if (pid > 0 && ProtectedPids.Contains(pid)) return true;
      if (!String.IsNullOrEmpty(name) && ProtectedNames.Contains(name.Trim())) return true;
      return false;
    }

    private static bool IsProtectedHwnd(IntPtr hwnd) {
      if (hwnd == IntPtr.Zero) return false;
      uint pidU;
      Win32Native.GetWindowThreadProcessId(hwnd, out pidU);
      int pid = (int)pidU;
      return IsProtectedProcess(pid, SafeProcessName(pid));
    }

    private static void AssertNotProtectedPid(int pid, string name) {
      if (IsProtectedProcess(pid, name)) {
        throw new AgentException("protected_application", "The Computer Use controls belong to the user and cannot be operated by this plugin.");
      }
    }

    private static void AssertPointNotProtected(int x, int y) {
      Win32Native.POINT pt = new Win32Native.POINT { X = x, Y = y };
      IntPtr raw = Win32Native.WindowFromPoint(pt);
      if (raw != IntPtr.Zero) {
        IntPtr root = Win32Native.GetAncestor(raw, Win32Native.GA_ROOT);
        if (IsProtectedHwnd(root != IntPtr.Zero ? root : raw)) {
          throw new AgentException("protected_application", "The Computer Use controls belong to the user and cannot be operated by this plugin.");
        }
      }
    }

    private static void AssertForegroundNotProtected() {
      if (IsProtectedHwnd(Win32Native.GetForegroundWindow())) {
        throw new AgentException("protected_application", "The Computer Use controls belong to the user and cannot be operated by this plugin.");
      }
    }

    private static List<WindowEntry> EnumerateWindows(bool includeMinimized) {
      List<WindowEntry> result = new List<WindowEntry>();
      IntPtr fg = Win32Native.GetForegroundWindow();
      Dictionary<int, string> procNames = new Dictionary<int, string>();
      Win32Native.EnumWindows(delegate(IntPtr h, IntPtr l) {
        if (!Win32Native.IsWindowVisible(h)) return true;
        if (Win32Native.IsCloaked(h)) return true;
        int exStyle = Win32Native.GetWindowLong(h, Win32Native.GWL_EXSTYLE);
        if ((exStyle & Win32Native.WS_EX_TOOLWINDOW) != 0) return true;
        int len = Win32Native.GetWindowTextLength(h);
        if (len <= 0) return true;
        StringBuilder sb = new StringBuilder(len + 1);
        Win32Native.GetWindowText(h, sb, sb.Capacity);
        string title = sb.ToString();
        if (String.IsNullOrWhiteSpace(title)) return true;
        bool minimized = Win32Native.IsIconic(h);
        if (minimized && !includeMinimized) return true;
        Win32Native.RECT r;
        bool hasBounds = Win32Native.GetVisibleBounds(h, out r);
        int w = hasBounds ? Math.Max(0, r.Right - r.Left) : 0;
        int hgt = hasBounds ? Math.Max(0, r.Bottom - r.Top) : 0;
        if (!minimized && (w <= 0 || hgt <= 0)) return true;
        uint pidU;
        Win32Native.GetWindowThreadProcessId(h, out pidU);
        int pid = (int)pidU;
        string pname;
        if (!procNames.TryGetValue(pid, out pname)) {
          pname = SafeProcessName(pid) ?? "";
          procNames[pid] = pname;
        }
        if (IsProtectedProcess(pid, pname)) return true;
        StringBuilder cls = new StringBuilder(128);
        Win32Native.GetClassName(h, cls, cls.Capacity);
        if (cls.ToString() == "Ghost") return true;
        WindowEntry entry = new WindowEntry();
        entry.Hwnd = h;
        entry.HwndId = h.ToInt64();
        entry.Pid = pid;
        entry.ProcessName = pname;
        entry.Title = title;
        entry.ClassName = cls.ToString();
        entry.X = hasBounds ? r.Left : 0;
        entry.Y = hasBounds ? r.Top : 0;
        entry.W = w;
        entry.H = hgt;
        entry.Minimized = minimized;
        entry.Frontmost = (h == fg);
        entry.Capturable = !minimized && w > 0 && hgt > 0;
        entry.Index = result.Count;
        result.Add(entry);
        return true;
      }, IntPtr.Zero);
      return result;
    }

    private static string NormalizeAppName(string name) {
      if (String.IsNullOrEmpty(name)) return "";
      string s = name.Trim();
      if (s.EndsWith(".exe", StringComparison.OrdinalIgnoreCase)) {
        s = s.Substring(0, s.Length - 4);
      }
      return s;
    }

    private static bool MatchesAppRef(WindowEntry entry, Dictionary<string, object> appRef) {
      if (appRef == null || appRef.Count == 0) return true;
      int? wantPid = GetNullableInt(appRef, "pid");
      string wantName = GetString(appRef, "name");
      string wantBundle = GetString(appRef, "bundle_id");
      if (wantPid.HasValue && entry.Pid != wantPid.Value) return false;
      if (!String.IsNullOrEmpty(wantName)) {
        string normWant = NormalizeAppName(wantName);
        string normProc = NormalizeAppName(entry.ProcessName);
        bool matchTitle = String.Equals(entry.Title, wantName, StringComparison.OrdinalIgnoreCase);
        bool matchProc = !String.IsNullOrEmpty(normProc) && String.Equals(normProc, normWant, StringComparison.OrdinalIgnoreCase);
        if (!matchTitle && !matchProc) return false;
      }
      if (!String.IsNullOrEmpty(wantBundle)) {
        string normBundle = NormalizeAppName(wantBundle);
        string normProc = NormalizeAppName(entry.ProcessName);
        if (!String.Equals(normProc, normBundle, StringComparison.OrdinalIgnoreCase)) return false;
      }
      return true;
    }

    private static Dictionary<string, object> WindowToDict(WindowEntry w, int index) {
      Dictionary<string, object> d = new Dictionary<string, object>();
      d["index"] = index;
      d["window_id"] = w.HwndId;
      d["hwnd"] = w.HwndId;
      d["pid"] = w.Pid;
      d["name"] = w.ProcessName;
      d["title"] = w.Title;
      d["position"] = new Dictionary<string, object> { { "x", w.X }, { "y", w.Y } };
      d["size"] = new Dictionary<string, object> { { "w", w.W }, { "h", w.H } };
      d["capturable"] = w.Capturable;
      d["minimized"] = w.Minimized;
      d["frontmost"] = w.Frontmost;
      return d;
    }

    private sealed class StartEntry {
      public string Name;
      public string Id;
      public List<string> Programs = new List<string>();
    }

    private static readonly object StartGate = new object();
    private static List<StartEntry> startEntries;
    private static DateTime startEntriesAt;

    private static List<KeyValuePair<string, string>> InstalledApps() {
      List<KeyValuePair<string, string>> apps = new List<KeyValuePair<string, string>>();
      try { ReadStartEntries(false, apps); }
      catch (AgentException ex) { if (ex.Code != StartUnreadable) throw; }
      return apps;
    }

    private static List<StartEntry> StartEntries(string expected) {
      lock (StartGate) {
        double age = startEntries == null ? Double.MaxValue : (DateTime.UtcNow - startEntriesAt).TotalSeconds;
        bool missing = startEntries != null && expected != null && age > 2 && !startEntries.Exists(delegate(StartEntry e) { return IsInstalledAs(e.Name, e.Id, expected); });
        if (age < 0 || age > 60 || missing) {
          startEntries = ReadStartEntries(true, null);
          startEntriesAt = DateTime.UtcNow;
        }
        return startEntries;
      }
    }

    private static List<string> StartNamesOf(string processName) {
      List<string> names = new List<string>();
      if (String.IsNullOrEmpty(processName) || IsUwpHostProcess(processName)) return names;
      string file = processName.EndsWith(".exe", StringComparison.OrdinalIgnoreCase) ? processName : processName + ".exe";
      foreach (StartEntry entry in StartEntries(null)) {
        bool starts = entry.Programs.Exists(delegate(string p) { return p.EndsWith("\\" + file, StringComparison.OrdinalIgnoreCase); });
        if (starts || Array.Exists(new string[] { "\\", "." }, delegate(string before) { return entry.Id.IndexOf(before + file, StringComparison.OrdinalIgnoreCase) >= 0; })) names.Add(entry.Name);
      }
      return names;
    }

    private static bool IsInstalledAs(string name, string id, string asked) {
      return String.Equals(FoldTitle(name), FoldTitle(asked), StringComparison.Ordinal) || String.Equals(id, asked, StringComparison.OrdinalIgnoreCase);
    }

    private static string ShellProperty(object item, string property) {
      try {
        return item.GetType().InvokeMember("ExtendedProperty", System.Reflection.BindingFlags.InvokeMethod, null, item, new object[] { property }, CultureInfo.InvariantCulture) as string;
      } catch { return null; }
    }

    private static List<string> ProgramsOf(object item) {
      List<string> programs = new List<string>();
      string target = ShellProperty(item, "System.Link.TargetParsingPath");
      if (!String.IsNullOrEmpty(target)) programs.Add(target);
      string package = ShellProperty(item, "System.AppUserModel.PackageInstallPath");
      if (!String.IsNullOrEmpty(package)) {
        try {
          foreach (System.Text.RegularExpressions.Match m in System.Text.RegularExpressions.Regex.Matches(File.ReadAllText(Path.Combine(package, "AppxManifest.xml")), "<Application\\s[^>]*?\\bExecutable\\s*=\\s*[\"']([^\"']+)")) programs.Add(Path.Combine(package, m.Groups[1].Value));
        } catch { }
      }
      return programs;
    }

    private const string StartUnreadable = "start_menu_unreadable";

    private static List<StartEntry> ReadStartEntries(bool withPrograms, List<KeyValuePair<string, string>> names) {
      List<StartEntry> apps = new List<StartEntry>();
      object shell = null;
      try {
        Type type = Type.GetTypeFromProgID("Shell.Application");
        if (type == null) throw new InvalidOperationException("The Windows shell is not available.");
        shell = Activator.CreateInstance(type);
        System.Reflection.BindingFlags call = System.Reflection.BindingFlags.InvokeMethod;
        System.Reflection.BindingFlags get = System.Reflection.BindingFlags.GetProperty;
        object folder = type.InvokeMember("NameSpace", call, null, shell, new object[] { "shell:AppsFolder" }, CultureInfo.InvariantCulture);
        if (folder == null) throw new InvalidOperationException("The list of installed apps is not available.");
        object items = folder.GetType().InvokeMember("Items", call, null, folder, null, CultureInfo.InvariantCulture);
        int count = Convert.ToInt32(items.GetType().InvokeMember("Count", get, null, items, null, CultureInfo.InvariantCulture), CultureInfo.InvariantCulture);
        if (count == 0) throw new InvalidOperationException("The list of installed apps is empty.");
        for (int i = 0; i < count && i < 2000; i++) {
          CheckLive();
          object item = items.GetType().InvokeMember("Item", call, null, items, new object[] { i }, CultureInfo.InvariantCulture);
          if (item == null) continue;
          string name = item.GetType().InvokeMember("Name", get, null, item, null, CultureInfo.InvariantCulture) as string;
          string id = item.GetType().InvokeMember("Path", get, null, item, null, CultureInfo.InvariantCulture) as string;
          if (String.IsNullOrEmpty(name) || String.IsNullOrEmpty(id)) continue;
          if (names != null) names.Add(new KeyValuePair<string, string>(name, id));
          StartEntry entry = new StartEntry { Name = name, Id = id };
          if (withPrograms) entry.Programs = ProgramsOf(item);
          apps.Add(entry);
        }
      } catch (AgentException) {
        throw;
      } catch (Exception ex) {
        throw new AgentException(StartUnreadable, "The Start menu could not be read, so this app cannot be checked against blocked apps and nothing was sent. Try again. " + ex.Message);
      } finally {
        if (shell != null) { try { Marshal.ReleaseComObject(shell); } catch { } }
      }
      return apps;
    }

    private static string InstalledAppId(string target) {
      string wanted = FoldTitle(target);
      List<string> ids = new List<string>();
      foreach (KeyValuePair<string, string> app in InstalledApps()) {
        if (!String.Equals(FoldTitle(app.Key), wanted, StringComparison.Ordinal) && !String.Equals(app.Value, target, StringComparison.OrdinalIgnoreCase)) continue;
        if (ProtectedNames.Contains(NormalizeAppName(app.Key))) throw new AgentException("protected_application", "The Computer Use controls belong to the user and cannot be operated by this plugin.");
        if (app.Value.StartsWith("http:", StringComparison.OrdinalIgnoreCase) || app.Value.StartsWith("https:", StringComparison.OrdinalIgnoreCase)) continue;
        if (!ids.Contains(app.Value)) ids.Add(app.Value);
      }
      if (ids.Count > 1) throw new AgentException("ambiguous_application", "More than one installed app is called " + target + ". Nothing was opened; ask the person to open the one they mean.");
      return ids.Count == 1 ? ids[0] : null;
    }

    private static string ProductNameOf(int pid) {
      string path = Win32Native.ProcessPath(pid);
      if (String.IsNullOrEmpty(path)) return null;
      try { return FileVersionInfo.GetVersionInfo(path).FileDescription; } catch { return null; }
    }

    private static List<string> SpellingsOf(int pid, string processName, string hostedTitle, string asked) {
      List<string> names = new List<string>();
      Action<string> add = delegate(string value) {
        string clean = NormalizeAppName(value);
        if (String.IsNullOrEmpty(clean) || IsUwpHostProcess(clean)) return;
        for (int i = 0; i < names.Count; i++) if (String.Equals(names[i], clean, StringComparison.OrdinalIgnoreCase)) return;
        names.Add(clean);
      };
      add(hostedTitle);
      if (!IsUwpHostProcess(processName)) {
        add(processName);
        add(ProductNameOf(pid));
        if (pid > 0) foreach (string started in StartNamesOf(processName)) add(started);
      }
      add(asked);
      foreach (KeyValuePair<string, string[]> alias in AppAliases) {
        bool same = names.Exists(delegate(string n) {
          return String.Equals(n, alias.Key, StringComparison.OrdinalIgnoreCase) || Array.Exists(alias.Value, delegate(string v) { return String.Equals(n, v, StringComparison.OrdinalIgnoreCase); });
        });
        if (!same) continue;
        add(alias.Key);
        for (int i = 0; i < alias.Value.Length; i++) add(alias.Value[i]);
      }
      return names;
    }

    private static List<string> TitlesOf(int pid) {
      List<string> titles = new List<string>();
      if (pid <= 0 || IsUwpHostProcess(SafeProcessName(pid))) return titles;
      Win32Native.EnumWindows(delegate(IntPtr h, IntPtr l) {
        if (Win32Native.PidOf(h) != pid || !Win32Native.IsWindowVisible(h)) return true;
        string title = Win32Native.TitleOf(h);
        if (!String.IsNullOrWhiteSpace(title) && !titles.Contains(title)) titles.Add(title);
        return true;
      }, IntPtr.Zero);
      return titles;
    }

    private static int PidShowing(string asked) {
      int shown = 0;
      if (String.IsNullOrEmpty(asked)) return shown;
      Win32Native.EnumWindows(delegate(IntPtr h, IntPtr l) {
        if (!Win32Native.IsWindowVisible(h) || WindowIdentity.IsFrameHost(h) || !String.Equals(Win32Native.TitleOf(h), asked, StringComparison.OrdinalIgnoreCase)) return true;
        int pid = Win32Native.PidOf(h);
        if (IsUwpHostProcess(SafeProcessName(pid))) return true;
        shown = pid;
        return false;
      }, IntPtr.Zero);
      return shown;
    }

    private static bool IsOnlyATitle(int pid, string asked) {
      if (pid <= 0) return false;
      string own = NormalizeAppName(asked);
      if (SpellingsOf(pid, SafeProcessName(pid), null, null).Exists(delegate(string n) { return String.Equals(n, own, StringComparison.OrdinalIgnoreCase); })) return false;
      return LaunchNames(asked).Count == 0;
    }

    private static List<string> LaunchNames(string asked) {
      List<string> names = new List<string>();
      if (asked.IndexOfAny(Path.GetInvalidFileNameChars()) < 0) {
        string file = asked.EndsWith(".exe", StringComparison.OrdinalIgnoreCase) ? asked : asked + ".exe";
        string path = null;
        foreach (Microsoft.Win32.RegistryKey hive in new Microsoft.Win32.RegistryKey[] { Microsoft.Win32.Registry.CurrentUser, Microsoft.Win32.Registry.LocalMachine }) {
          if (!String.IsNullOrEmpty(path)) break;
          try {
            using (Microsoft.Win32.RegistryKey key = hive.OpenSubKey("Software\\Microsoft\\Windows\\CurrentVersion\\App Paths\\" + file)) {
              if (key != null) path = (key.GetValue("") as string ?? "").Trim('"');
            }
          } catch { }
        }
        foreach (string dir in (Environment.GetEnvironmentVariable("PATH") ?? "").Split(';')) {
          if (!String.IsNullOrEmpty(path)) break;
          try { if (dir.Length > 0 && File.Exists(Path.Combine(dir, file))) path = Path.Combine(dir, file); } catch { }
        }
        if (!String.IsNullOrEmpty(path)) {
          try { names.Add(Path.GetFileNameWithoutExtension(path)); } catch { }
          try { names.Add(FileVersionInfo.GetVersionInfo(path).FileDescription); } catch { }
        }
      }
      List<string> programs = new List<string>();
      foreach (StartEntry app in StartEntries(asked)) {
        if (!IsInstalledAs(app.Name, app.Id, asked)) continue;
        names.Add(app.Name);
        programs.AddRange(app.Programs);
        if (app.Id.EndsWith(".exe", StringComparison.OrdinalIgnoreCase)) names.Add(app.Id.Substring(app.Id.LastIndexOf('\\') + 1));
      }
      foreach (string known in names.ToArray()) names.AddRange(StartNamesOf(NormalizeAppName(known)));
      foreach (string program in programs) {
        try { names.Add(Path.GetFileNameWithoutExtension(program)); } catch { }
        try { names.Add(FileVersionInfo.GetVersionInfo(program).FileDescription); } catch { }
      }
      return names;
    }

    private static Dictionary<string, object> HandleIdentifyApp(Dictionary<string, object> args) {
      Dictionary<string, object> appRef = GetDict(args, "app_ref");
      long? windowId = GetNullableLong(args, "window_id");
      if (windowId.HasValue || GetBool(args, "front", false)) {
        IntPtr asWindow = windowId.HasValue ? new IntPtr(windowId.Value) : Win32Native.GetForegroundWindow();
        if (asWindow == IntPtr.Zero || !Win32Native.IsWindow(asWindow)) return new Dictionary<string, object> { { "found", false } };
        IntPtr root = Win32Native.GetAncestor(asWindow, Win32Native.GA_ROOT);
        if (root != IntPtr.Zero) asWindow = root;
        int shownPid = Win32Native.PidOf(asWindow);
        string shownProcess = SafeProcessName(shownPid);
        List<string> spelled = SpellingsOf(shownPid, shownProcess, WindowIdentity.IsFrameHost(asWindow) ? Win32Native.TitleOf(asWindow) : null, null);
        return new Dictionary<string, object> { { "found", true }, { "name", spelled.Count > 0 ? spelled[0] : shownProcess }, { "pid", shownPid }, { "window_id", asWindow.ToInt64() }, { "aliases", spelled }, { "titles", TitlesOf(shownPid) } };
      }
      if (appRef == null) throw new AgentException("bad_args", "identify_app needs app_ref");
      int? pid = GetNullableInt(appRef, "pid");
      string asked = GetString(appRef, "name") ?? GetString(appRef, "bundle_id");
      WindowEntry win = FindBestWindowFor(pid, asked, null);
      string hostedTitle = null;
      int owner = pid ?? 0;
      if (win != null) {
        owner = win.Pid;
        if (WindowIdentity.IsFrameHost(win.Hwnd)) hostedTitle = win.Title;
      } else if (pid.HasValue) {
        List<WindowEntry> all = EnumerateWindows(true);
        for (int i = 0; i < all.Count && hostedTitle == null; i++) {
          if (WindowIdentity.IsFrameHost(all[i].Hwnd) && WindowIdentity.PidsOf(all[i].Hwnd).Contains(pid.Value)) hostedTitle = all[i].Title;
        }
      }
      string process = owner > 0 ? SafeProcessName(owner) : null;
      List<string> names = SpellingsOf(owner, process, hostedTitle, asked);
      if (owner <= 0 && !String.IsNullOrEmpty(asked)) {
        foreach (string launch in LaunchNames(asked)) {
          foreach (string name in SpellingsOf(0, null, launch, null)) if (!names.Exists(delegate(string n) { return String.Equals(n, name, StringComparison.OrdinalIgnoreCase); })) names.Add(name);
        }
      }
      if (pid.HasValue && String.IsNullOrEmpty(asked) && IsUwpHostProcess(process)) {
        List<WindowEntry> hosted = EnumerateWindows(true);
        for (int i = 0; i < hosted.Count; i++) {
          if (hosted[i].Pid != pid.Value) continue;
          foreach (string name in SpellingsOf(owner, process, hosted[i].Title, null)) if (!names.Contains(name)) names.Add(name);
        }
      }
      Dictionary<string, object> identity = new Dictionary<string, object> { { "name", names.Count > 0 ? names[0] : asked }, { "pid", owner > 0 ? (object)owner : null }, { "aliases", names }, { "titles", TitlesOf(owner) } };
      if (GetBool(args, "titled", false) && !pid.HasValue) {
        int showing = PidShowing(asked);
        identity["only_a_title"] = IsOnlyATitle(showing, asked);
        identity["program"] = SafeProcessName(showing);
      }
      return identity;
    }

    private static Dictionary<string, object> HandleListApps(Dictionary<string, object> args) {
      if (GetBool(args, "installed", false)) {
        List<Dictionary<string, object>> found = new List<Dictionary<string, object>>();
        foreach (KeyValuePair<string, string> app in InstalledApps()) found.Add(new Dictionary<string, object> { { "name", app.Key } });
        return new Dictionary<string, object> { { "apps", found }, { "installed", true } };
      }
      bool includeAll = GetBool(args, "all", false);
      IntPtr fg = Win32Native.GetForegroundWindow();
      uint fgPidU = 0;
      if (fg != IntPtr.Zero) Win32Native.GetWindowThreadProcessId(fg, out fgPidU);
      int fgPid = (int)fgPidU;

      List<WindowEntry> wins = EnumerateWindows(true);
      Dictionary<int, WindowEntry> byPid = new Dictionary<int, WindowEntry>();
      List<WindowEntry> hosted = new List<WindowEntry>();
      Dictionary<int, string> hostedNames = new Dictionary<int, string>();
      for (int i = 0; i < wins.Count; i++) {
        WindowEntry w = wins[i];
        if (WindowIdentity.IsFrameHost(w.Hwnd) && !String.IsNullOrEmpty(w.Title)) {
          hosted.Add(w);
          foreach (int inner in WindowIdentity.PidsOf(w.Hwnd)) hostedNames[inner] = w.Title;
          continue;
        }
        if (!byPid.ContainsKey(w.Pid) || w.Frontmost || (!byPid[w.Pid].Capturable && w.Capturable)) {
          byPid[w.Pid] = w;
        }
      }

      List<Dictionary<string, object>> apps = new List<Dictionary<string, object>>();
      HashSet<int> emitted = new HashSet<int>();
      foreach (KeyValuePair<int, WindowEntry> kv in byPid) {
        WindowEntry w = kv.Value;
        emitted.Add(w.Pid);
        Dictionary<string, object> item = new Dictionary<string, object>();
        item["name"] = String.IsNullOrEmpty(w.ProcessName) ? w.Title : w.ProcessName;
        item["pid"] = w.Pid;
        item["title"] = w.Title;
        item["hwnd"] = w.HwndId;
        item["frontmost"] = (w.Pid == fgPid);
        apps.Add(item);
      }
      for (int i = 0; i < hosted.Count; i++) {
        WindowEntry w = hosted[i];
        emitted.Add(w.Pid);
        apps.Add(new Dictionary<string, object> { { "name", w.Title }, { "pid", w.Pid }, { "title", w.Title }, { "hwnd", w.HwndId }, { "frontmost", w.Hwnd == fg } });
      }

      if (includeAll) {
        Process[] procs = Process.GetProcesses();
        for (int i = 0; i < procs.Length; i++) {
          Process p = procs[i];
          try {
            if (emitted.Contains(p.Id)) continue;
            if (IsProtectedProcess(p.Id, p.ProcessName)) continue;
            string title = "";
            try { title = p.MainWindowTitle ?? ""; } catch { }
            if (String.IsNullOrEmpty(title) && p.SessionId == 0) continue;
            emitted.Add(p.Id);
            Dictionary<string, object> item = new Dictionary<string, object>();
            string shownAs;
            item["name"] = hostedNames.TryGetValue(p.Id, out shownAs) ? shownAs : p.ProcessName;
            item["pid"] = p.Id;
            item["title"] = title;
            item["frontmost"] = (p.Id == fgPid);
            apps.Add(item);
          } catch { } finally {
            p.Dispose();
          }
        }
      }

      return new Dictionary<string, object> { { "apps", apps } };
    }

    private static Dictionary<string, object> HandleListWindows(Dictionary<string, object> args) {
      Dictionary<string, object> appRef = GetDict(args, "app_ref");
      long? wantWindowId = GetNullableLong(args, "window_id");
      List<WindowEntry> all = EnumerateWindows(true);
      List<Dictionary<string, object>> filtered = new List<Dictionary<string, object>>();
      int idx = 0;
      for (int i = 0; i < all.Count; i++) {
        WindowEntry w = all[i];
        if (appRef != null && !MatchesAppRef(w, appRef)) continue;
        if (wantWindowId.HasValue) {
          if (w.HwndId != wantWindowId.Value && idx != wantWindowId.Value) {
            idx++;
            continue;
          }
        }
        filtered.Add(WindowToDict(w, filtered.Count));
        idx++;
      }
      return new Dictionary<string, object> { { "windows", filtered } };
    }

    private static bool ForceForeground(IntPtr hwnd) {
      if (hwnd == IntPtr.Zero || !Win32Native.IsWindow(hwnd)) return false;
      if (Win32Native.IsIconic(hwnd)) Win32Native.ShowWindow(hwnd, Win32Native.SW_RESTORE);
      return WindowIdentity.BringToFront(hwnd);
    }

    private static void KeepWindowInBackground(IntPtr hwnd, IntPtr priorFg) {
      if (hwnd == IntPtr.Zero || !Win32Native.IsWindow(hwnd)) return;
      if (Win32Native.IsIconic(hwnd)) {
        Win32Native.ShowWindow(hwnd, Win32Native.SW_SHOWNOACTIVATE);
      }
      Win32Native.SetWindowPos(hwnd, Win32Native.HWND_BOTTOM, 0, 0, 0, 0,
        Win32Native.SWP_NOMOVE | Win32Native.SWP_NOSIZE | Win32Native.SWP_NOACTIVATE | Win32Native.SWP_ASYNCWINDOWPOS);
      if (priorFg != IntPtr.Zero && priorFg != hwnd && Win32Native.IsWindow(priorFg)) {
        IntPtr nowFg = Win32Native.GetForegroundWindow();
        if (nowFg == hwnd) {
          ForceForeground(priorFg);
        }
      }
    }

    private static WindowEntry FindBestWindowFor(int? pid, string name, long? preferredHwnd) {
      if (IsUwpHostProcess(name)) throw new AgentException("app_not_found", "ApplicationFrameHost only holds the windows of Store apps. Name the app itself, for example Calculator.");
      List<WindowEntry> wins = EnumerateWindows(true);
      if (preferredHwnd.HasValue && preferredHwnd.Value > 0) {
        for (int i = 0; i < wins.Count; i++) {
          if (wins[i].HwndId == preferredHwnd.Value) {
            if (HwndMatchesRef(wins[i].Hwnd, pid, name)) return wins[i];
          }
        }
      }
      WindowEntry fallback = null;
      string[] candidates = ExpandTargetNames(name);
      for (int i = 0; i < wins.Count; i++) {
        WindowEntry w = wins[i];
        bool match = false;
        if (pid.HasValue) {
          match = (w.Pid == pid.Value);
          if (match && candidates.Length > 0 && String.Equals(w.ProcessName, "ApplicationFrameHost", StringComparison.OrdinalIgnoreCase)) {
            match = false;
            for (int c = 0; c < candidates.Length; c++) {
              if (String.Equals(w.Title, candidates[c], StringComparison.OrdinalIgnoreCase)) {
                match = true;
                break;
              }
            }
          }
        } else if (candidates.Length > 0) {
          string normProc = NormalizeAppName(w.ProcessName);
          if (IsUwpHostProcess(normProc)) normProc = "";
          for (int c = 0; c < candidates.Length; c++) {
            if (String.Equals(normProc, candidates[c], StringComparison.OrdinalIgnoreCase)
                || String.Equals(w.Title, candidates[c], StringComparison.OrdinalIgnoreCase)) {
              match = true;
              break;
            }
          }
        }
        if (!match) continue;
        if (w.Capturable) return w;
        if (fallback == null) fallback = w;
      }
      return fallback;
    }

    private static Dictionary<string, object> HandleOpenApplication(Dictionary<string, object> args) {
      string name = GetString(args, "name");
      string bundleId = GetString(args, "bundle_id");
      int? wantPid = GetNullableInt(args, "pid");
      string urlArg = GetString(args, "url");
      bool activate = GetBool(args, "activate", false);
      string target = !String.IsNullOrEmpty(name) ? name : bundleId;

      if (!wantPid.HasValue && String.IsNullOrEmpty(target)) {
        throw new AgentException("bad_args", "open_application needs name, bundle_id or pid");
      }
      if (!String.IsNullOrEmpty(target) && target.IndexOf(':') >= 0) {
        throw new AgentException("bad_args", "open_application needs a plain app or executable name, not a URI scheme");
      }
      if (!String.IsNullOrEmpty(urlArg) && (urlArg.IndexOf('\0') >= 0 || urlArg.IndexOf('\r') >= 0 || urlArg.IndexOf('\n') >= 0)) {
        throw new AgentException("bad_args", "open_application url must not contain control characters");
      }
      if (wantPid.HasValue) {
        AssertNotProtectedPid(wantPid.Value, SafeProcessName(wantPid.Value));
      }

      IntPtr priorFg = Win32Native.GetForegroundWindow();
      uint priorPidU = 0;
      if (priorFg != IntPtr.Zero) Win32Native.GetWindowThreadProcessId(priorFg, out priorPidU);
      string priorName = SafeProcessName((int)priorPidU);
      long priorHwnd = (!IsProtectedProcess((int)priorPidU, priorName) && priorFg != IntPtr.Zero) ? priorFg.ToInt64() : 0;

      WindowEntry existing = FindBestWindowFor(wantPid, target, null);
      bool launched = false;
      int resolvedPid = 0;
      string resolvedName = target;
      WindowEntry win = existing;

      if (existing != null && String.IsNullOrEmpty(urlArg)) {
        if (IsProtectedProcess(existing.Pid, existing.ProcessName)) {
          throw new AgentException("protected_application", "The Computer Use controls belong to the user and cannot be operated by this plugin.");
        }
        resolvedPid = existing.Pid;
        bool isUwpHost = String.Equals(existing.ProcessName, "ApplicationFrameHost", StringComparison.OrdinalIgnoreCase);
        resolvedName = isUwpHost && !String.IsNullOrEmpty(existing.Title)
          ? existing.Title
          : (String.IsNullOrEmpty(existing.ProcessName) ? target : existing.ProcessName);
      } else if (wantPid.HasValue && String.IsNullOrEmpty(target)) {
        string pname = SafeProcessName(wantPid.Value);
        if (String.IsNullOrEmpty(pname)) {
          throw new AgentException("app_not_found", "process pid " + wantPid.Value + " was not found");
        }
        if (IsProtectedProcess(wantPid.Value, pname)) {
          throw new AgentException("protected_application", "The Computer Use controls belong to the user and cannot be operated by this plugin.");
        }
        resolvedPid = wantPid.Value;
        resolvedName = pname;
      } else {
        if (ProtectedNames.Contains(NormalizeAppName(target))) {
          throw new AgentException("protected_application", "The Computer Use controls belong to the user and cannot be operated by this plugin.");
        }
        List<WindowEntry> beforeList = EnumerateWindows(true);
        HashSet<long> beforeHwnds = new HashSet<long>();
        for (int i = 0; i < beforeList.Count; i++) beforeHwnds.Add(beforeList[i].HwndId);

        ProcessStartInfo psi = new ProcessStartInfo();
        psi.FileName = target;
        if (!String.IsNullOrEmpty(urlArg)) {
          psi.Arguments = QuoteWindowsArg(urlArg);
        }
        psi.UseShellExecute = true;
        psi.WindowStyle = activate ? ProcessWindowStyle.Normal : ProcessWindowStyle.Minimized;
        Process started = null;
        BeginInput();
        try {
          try {
            started = Process.Start(psi);
          } catch (Exception ex) {
            System.ComponentModel.Win32Exception failure = ex as System.ComponentModel.Win32Exception;
            string id = failure != null && (failure.NativeErrorCode == 2 || failure.NativeErrorCode == 3) ? InstalledAppId(target) : null;
            if (Current != null) Current.InputStarted = false;
            if (id == null) throw new AgentException("app_not_found", "could not launch " + target + ": " + ex.Message);
            if (!String.IsNullOrEmpty(urlArg)) throw new AgentException("unsupported_action", target + " cannot be opened with an address. Open it first, then go there inside the app. Nothing was opened.");
            psi.FileName = "shell:AppsFolder\\" + id;
            BeginInput();
            try {
              started = Process.Start(psi);
            } catch (Exception second) {
              if (Current != null) Current.InputStarted = false;
              throw new AgentException("app_not_found", "could not launch " + target + ": " + second.Message);
            }
          }
          launched = (existing == null);
          int startedPid = 0;
          if (started != null) {
            try { startedPid = started.Id; } catch { }
          }
          DateTime startedAt = DateTime.UtcNow;
          DateTime deadline = startedAt.AddMilliseconds(6000);
          while (DateTime.UtcNow < deadline) {
            if (startedPid > 0) {
              win = FindBestWindowFor(startedPid, null, null);
            }
            if (win == null) {
              win = FindBestWindowFor(null, target, null);
            }
            if (win == null) {
              bool stubExited = (started == null);
              if (started != null) {
                try { stubExited = started.HasExited; } catch { stubExited = true; }
              }
              if (stubExited && (DateTime.UtcNow - startedAt).TotalMilliseconds >= 400) {
                List<WindowEntry> curWins = EnumerateWindows(true);
                for (int i = 0; i < curWins.Count; i++) {
                  WindowEntry cand = curWins[i];
                  if (beforeHwnds.Contains(cand.HwndId) || !cand.Capturable) continue;
                  if (MatchesTargetLoosely(cand, target)) {
                    win = cand;
                    break;
                  }
                }
              }
            }
            if (win != null) break;
            Pause(120);
          }
          if (win != null) {
            resolvedPid = win.Pid;
            bool isUwpHost = String.Equals(win.ProcessName, "ApplicationFrameHost", StringComparison.OrdinalIgnoreCase);
            resolvedName = isUwpHost && !String.IsNullOrEmpty(win.Title)
              ? win.Title
              : (String.IsNullOrEmpty(win.ProcessName) ? NormalizeAppName(target) : win.ProcessName);
          } else if (startedPid > 0) {
            string pname = SafeProcessName(startedPid);
            resolvedPid = startedPid;
            resolvedName = String.IsNullOrEmpty(pname) ? NormalizeAppName(target) : pname;
          }
        } finally {
          if (started != null) started.Dispose();
        }
      }

      if (win != null) {
        if (activate) {
          ForceForeground(win.Hwnd);
          Thread.Sleep(60);
        } else if (existing == null || !String.IsNullOrEmpty(urlArg)) {
          if (existing == null) KeepWindowInBackground(win.Hwnd, priorFg);
          for (int i = 0; i < 20; i++) {
            Pause(40);
            if (priorFg == IntPtr.Zero || priorFg == win.Hwnd || !WindowIdentity.BelongsTo(Win32Native.GetForegroundWindow(), win.Hwnd)) continue;
            WindowIdentity.BringToFront(priorFg);
            break;
          }
        }
        WindowEntry refreshed = FindBestWindowFor(win.Pid, null, win.HwndId);
        if (refreshed != null) win = refreshed;
        RememberWindow(win.Hwnd, win.Pid, win.Title);
      }

      bool frontmost = win != null && (Win32Native.GetForegroundWindow() == win.Hwnd);
      Dictionary<string, object> resolved = null;
      if (resolvedPid > 0) {
        resolved = new Dictionary<string, object>();
        resolved["name"] = resolvedName;
        resolved["pid"] = resolvedPid;
        resolved["frontmost"] = frontmost;
        if (win != null) resolved["title"] = win.Title;
      }
      Dictionary<string, object> firstWin = null;
      if (win != null) {
        firstWin = new Dictionary<string, object>();
        firstWin["window_id"] = win.HwndId;
        firstWin["hwnd"] = win.HwndId;
        firstWin["title"] = win.Title;
        firstWin["minimized"] = win.Minimized;
        firstWin["position"] = new Dictionary<string, object> { { "x", win.X }, { "y", win.Y } };
        firstWin["size"] = new Dictionary<string, object> { { "w", win.W }, { "h", win.H } };
      }

      Dictionary<string, object> result = new Dictionary<string, object>();
      result["launched"] = launched;
      result["activate"] = activate;
      result["resolved"] = resolved;
      result["first_window"] = firstWin;
      result["prior_hwnd"] = priorHwnd;
      return result;
    }

    private static Dictionary<string, object> HandleWindowInfo(Dictionary<string, object> args) {
      Dictionary<string, object> appRef = GetDict(args, "app_ref");
      long? windowId = GetNullableLong(args, "window_id");
      int? pid = appRef != null ? GetNullableInt(appRef, "pid") : GetNullableInt(args, "pid");
      string name = appRef != null ? GetString(appRef, "name") : GetString(args, "name");

      if (pid.HasValue) {
        string pname = SafeProcessName(pid.Value);
        if (String.IsNullOrEmpty(pname)) {
          return new Dictionary<string, object> { { "found", false }, { "alive", false } };
        }
      }

      WindowEntry win = FindBestWindowFor(pid, name, windowId);
      if (win == null) {
        bool alive = pid.HasValue && !String.IsNullOrEmpty(SafeProcessName(pid.Value));
        return new Dictionary<string, object> { { "found", false }, { "alive", alive } };
      }
      Dictionary<string, object> res = WindowToDict(win, 0);
      res["found"] = true;
      res["alive"] = true;
      res["frame"] = new Dictionary<string, object> {
        { "x", win.X }, { "y", win.Y }, { "w", win.W }, { "h", win.H }
      };
      return res;
    }

    private static Bitmap ScaleBitmapIfNeeded(Bitmap src, int maxDim) {
      int longest = Math.Max(src.Width, src.Height);
      if (maxDim <= 0 || longest <= maxDim) return src;
      double factor = (double)maxDim / (double)longest;
      int sw = Math.Max(1, (int)Math.Round(src.Width * factor));
      int sh = Math.Max(1, (int)Math.Round(src.Height * factor));
      Bitmap scaled = new Bitmap(sw, sh, PixelFormat.Format32bppArgb);
      try {
        using (Graphics g = Graphics.FromImage(scaled)) {
          g.InterpolationMode = InterpolationMode.HighQualityBicubic;
          g.PixelOffsetMode = PixelOffsetMode.HighQuality;
          g.SmoothingMode = SmoothingMode.HighQuality;
          g.DrawImage(src, 0, 0, sw, sh);
        }
        src.Dispose();
        return scaled;
      } catch {
        scaled.Dispose();
        throw;
      }
    }

    private static string HashBitmapFnv1a(Bitmap bmp) {
      Rectangle rect = new Rectangle(0, 0, bmp.Width, bmp.Height);
      BitmapData data = bmp.LockBits(rect, ImageLockMode.ReadOnly, PixelFormat.Format32bppArgb);
      try {
        int totalBytes = Math.Abs(data.Stride) * bmp.Height;
        byte[] buffer = new byte[totalBytes];
        Marshal.Copy(data.Scan0, buffer, 0, totalBytes);
        ulong hash = 14695981039346656037UL;
        const ulong prime = 1099511628211UL;
        int pixelStep = totalBytes > 1048576 ? 16 : 4;
        for (int i = 0; i + 2 < totalBytes; i += pixelStep) {
          hash ^= buffer[i];
          hash *= prime;
          hash ^= buffer[i + 1];
          hash *= prime;
          hash ^= buffer[i + 2];
          hash *= prime;
        }
        hash ^= (ulong)bmp.Width;
        hash *= prime;
        hash ^= (ulong)bmp.Height;
        hash *= prime;
        return hash.ToString("x16", CultureInfo.InvariantCulture);
      } finally {
        bmp.UnlockBits(data);
      }
    }

    private static ImageCodecInfo FindJpegEncoder() {
      ImageCodecInfo[] encoders = ImageCodecInfo.GetImageEncoders();
      for (int i = 0; i < encoders.Length; i++) {
        if (String.Equals(encoders[i].MimeType, "image/jpeg", StringComparison.OrdinalIgnoreCase)) {
          return encoders[i];
        }
      }
      return null;
    }

    private static byte[] EncodeJpeg(Bitmap bmp, long quality) {
      using (MemoryStream ms = new MemoryStream()) {
        ImageCodecInfo codec = FindJpegEncoder();
        if (codec != null) {
          using (EncoderParameters ep = new EncoderParameters(1)) {
            ep.Param[0] = new EncoderParameter(System.Drawing.Imaging.Encoder.Quality, quality);
            bmp.Save(ms, codec, ep);
          }
        } else {
          bmp.Save(ms, ImageFormat.Png);
        }
        return ms.ToArray();
      }
    }

    private static Bitmap CaptureWindowBitmap(IntPtr hwnd, out Win32Native.RECT frameRect) {
      Win32Native.RECT winRect;
      if (!Win32Native.GetWindowRect(hwnd, out winRect) || winRect.Right <= winRect.Left || winRect.Bottom <= winRect.Top) {
        throw new AgentException("capture_failed", "window has no capturable bounds");
      }
      Win32Native.RECT extRect;
      bool hasExt = Win32Native.GetVisibleBounds(hwnd, out extRect);
      if (!hasExt) extRect = winRect;

      int rw = winRect.Right - winRect.Left;
      int rh = winRect.Bottom - winRect.Top;
      Bitmap raw = new Bitmap(rw, rh, PixelFormat.Format32bppArgb);
      bool printed = false;
      try {
        using (Graphics g = Graphics.FromImage(raw)) {
          IntPtr hdc = g.GetHdc();
          try {
            printed = Win32Native.PrintWindow(hwnd, hdc, Win32Native.PW_RENDERFULLCONTENT);
            if (!printed) printed = Win32Native.PrintWindow(hwnd, hdc, 0);
          } finally {
            g.ReleaseHdc(hdc);
          }
        }
        if (!printed) {
          raw.Dispose();
          throw new AgentException("capture_failed", "PrintWindow could not capture the target window");
        }
        int cropX = Math.Max(0, extRect.Left - winRect.Left);
        int cropY = Math.Max(0, extRect.Top - winRect.Top);
        int cropW = Math.Min(rw - cropX, extRect.Right - extRect.Left);
        int cropH = Math.Min(rh - cropY, extRect.Bottom - extRect.Top);
        if (cropW > 0 && cropH > 0 && (cropX > 0 || cropY > 0 || cropW < rw || cropH < rh)) {
          Bitmap cropped = new Bitmap(cropW, cropH, PixelFormat.Format32bppArgb);
          try {
            using (Graphics cg = Graphics.FromImage(cropped)) {
              cg.DrawImage(raw, new Rectangle(0, 0, cropW, cropH), new Rectangle(cropX, cropY, cropW, cropH), GraphicsUnit.Pixel);
            }
            raw.Dispose();
            Win32Native.RECT clamped = new Win32Native.RECT();
            clamped.Left = winRect.Left + cropX;
            clamped.Top = winRect.Top + cropY;
            clamped.Right = clamped.Left + cropW;
            clamped.Bottom = clamped.Top + cropH;
            frameRect = clamped;
            return cropped;
          } catch {
            cropped.Dispose();
            throw;
          }
        }
        frameRect = winRect;
        return raw;
      } catch {
        raw.Dispose();
        throw;
      }
    }

    private static Dictionary<string, object> HandleCaptureScreen(Dictionary<string, object> args) {
      int? display = GetNullableInt(args, "display");
      int[] region = GetIntArray(args, "region");
      int maxDim = GetInt(args, "max_dimension", 0);
      string outPath = GetString(args, "path");
      if (String.IsNullOrEmpty(outPath)) throw new AgentException("bad_args", "capture_screen requires path");

      Rectangle bounds = SystemInformation.VirtualScreen;
      if (display.HasValue) {
        Screen[] screens = Screen.AllScreens;
        if (display.Value < 1 || display.Value > screens.Length) {
          throw new AgentException("bad_args", "display index is out of range");
        }
        bounds = screens[display.Value - 1].Bounds;
      }
      if (region != null) {
        if (region.Length != 4 || region[2] <= 0 || region[3] <= 0) {
          throw new AgentException("bad_args", "region must be integer [x,y,width,height] with positive size");
        }
        Rectangle crop = new Rectangle(region[0], region[1], region[2], region[3]);
        if (!bounds.Contains(crop)) {
          throw new AgentException("bad_args", "region is outside capture bounds");
        }
        bounds = crop;
      }

      Bitmap bmp = new Bitmap(bounds.Width, bounds.Height, PixelFormat.Format32bppArgb);
      try {
        using (Graphics g = Graphics.FromImage(bmp)) {
          g.CopyFromScreen(bounds.X, bounds.Y, 0, 0, bounds.Size);
        }
        bmp = ScaleBitmapIfNeeded(bmp, maxDim);
        string dir = Path.GetDirectoryName(outPath);
        if (!String.IsNullOrEmpty(dir)) Directory.CreateDirectory(dir);
        bmp.Save(outPath, ImageFormat.Png);
        return new Dictionary<string, object> {
          { "x", bounds.X },
          { "y", bounds.Y },
          { "w", bounds.Width },
          { "h", bounds.Height },
          { "pixels", new Dictionary<string, object> { { "w", bmp.Width }, { "h", bmp.Height } } }
        };
      } finally {
        bmp.Dispose();
      }
    }

    private static WindowEntry ResolveTargetWindow(Dictionary<string, object> args) {
      Dictionary<string, object> appRef = GetDict(args, "app_ref");
      long? windowId = GetNullableLong(args, "window_id");
      int? pid = appRef != null ? GetNullableInt(appRef, "pid") : GetNullableInt(args, "pid");
      string name = appRef != null ? GetString(appRef, "name") : GetString(args, "name");

      if (windowId.HasValue && windowId.Value > 0) {
        IntPtr candidate = new IntPtr(windowId.Value);
        if (Win32Native.IsWindow(candidate)) {
          List<WindowEntry> all = EnumerateWindows(true);
          for (int i = 0; i < all.Count; i++) {
            if (all[i].HwndId == windowId.Value && WindowMatchesRef(all[i], appRef)) return all[i];
          }
        }
      }
      return FindBestWindowFor(pid, name, windowId);
    }

    private static Dictionary<string, object> HandleCaptureWindow(Dictionary<string, object> args) {
      string outPath = GetString(args, "path");
      int maxDim = GetInt(args, "max_dimension", 0);
      if (String.IsNullOrEmpty(outPath)) throw new AgentException("bad_args", "capture_window requires path");

      WindowEntry win = ResolveTargetWindow(args);
      if (win == null) throw new AgentException("app_not_found", "target window not found for capture");
      AssertNotProtectedPid(win.Pid, win.ProcessName);
      if (win.Minimized) throw new AgentException("window_minimized", "window_minimized: this window is minimized, and Windows cannot take a picture of a minimized window. It was not restored. Read its controls with get_app_state, or ask the person to restore it.");
      WindowIdentity.AssertResponds(win.Hwnd);

      Win32Native.RECT frame;
      Bitmap bmp = CaptureWindowBitmap(win.Hwnd, out frame);
      try {
        bmp = ScaleBitmapIfNeeded(bmp, maxDim);
        string dir = Path.GetDirectoryName(outPath);
        if (!String.IsNullOrEmpty(dir)) Directory.CreateDirectory(dir);
        bmp.Save(outPath, ImageFormat.Png);
        int fw = frame.Right - frame.Left;
        int fh = frame.Bottom - frame.Top;
        return new Dictionary<string, object> {
          { "x", frame.Left },
          { "y", frame.Top },
          { "w", fw },
          { "h", fh },
          { "pixels", new Dictionary<string, object> { { "w", bmp.Width }, { "h", bmp.Height } } },
          { "window_id", win.HwndId },
          { "pid", win.Pid },
          { "name", win.ProcessName },
          { "title", win.Title },
          { "source", "print_window" }
        };
      } finally {
        bmp.Dispose();
      }
    }

    private static Dictionary<string, object> HandleLiveFrame(Dictionary<string, object> args) {
      int maxDim = GetInt(args, "max_dimension", 960);
      string ifNoneMatch = GetString(args, "if_none_match");
      int? wantPid = GetNullableInt(args, "pid");
      long? wantWid = GetNullableLong(args, "window_id");
      Dictionary<string, object> appRef = GetDict(args, "app_ref");
      if (!wantPid.HasValue && appRef != null) wantPid = GetNullableInt(appRef, "pid");

      if (wantPid.HasValue) {
        AssertNotProtectedPid(wantPid.Value, SafeProcessName(wantPid.Value));
      }
      if (wantPid.HasValue && String.IsNullOrEmpty(SafeProcessName(wantPid.Value))) {
        return new Dictionary<string, object> { { "target_exited", true } };
      }

      WindowEntry win = ResolveTargetWindow(args);
      if (win != null) AssertNotProtectedPid(win.Pid, win.ProcessName);
      if (win == null) {
        if ((wantPid.HasValue && String.IsNullOrEmpty(SafeProcessName(wantPid.Value)))
            || (wantWid.HasValue && wantWid.Value > 0 && !Win32Native.IsWindow(new IntPtr(wantWid.Value)))) {
          return new Dictionary<string, object> { { "target_exited", true } };
        }
        return new Dictionary<string, object> { { "data", null }, { "streaming", false } };
      }
      if (win.Minimized) {
        return new Dictionary<string, object> {
          { "data", null },
          { "minimized", true },
          { "window_id", win.HwndId },
          { "streaming", false }
        };
      }

      Win32Native.RECT frame;
      Bitmap bmp = CaptureWindowBitmap(win.Hwnd, out frame);
      try {
        bmp = ScaleBitmapIfNeeded(bmp, maxDim);
        string hash = HashBitmapFnv1a(bmp);
        Dictionary<string, object> frameDict = new Dictionary<string, object> {
          { "x", frame.Left },
          { "y", frame.Top },
          { "w", frame.Right - frame.Left },
          { "h", frame.Bottom - frame.Top }
        };
        Dictionary<string, object> pixelsDict = new Dictionary<string, object> {
          { "w", bmp.Width },
          { "h", bmp.Height }
        };
        if (!String.IsNullOrEmpty(ifNoneMatch) && String.Equals(ifNoneMatch, hash, StringComparison.Ordinal)) {
          return new Dictionary<string, object> {
            { "unchanged", true },
            { "frame_hash", hash },
            { "window_id", win.HwndId },
            { "frame", frameDict },
            { "pixels", pixelsDict },
            { "parked", false },
            { "virtual_display_id", 0 },
            { "streaming", true },
            { "source", "print_window" }
          };
        }
        byte[] encoded = EncodeJpeg(bmp, 82L);
        return new Dictionary<string, object> {
          { "data", Convert.ToBase64String(encoded) },
          { "mime", "image/jpeg" },
          { "frame_hash", hash },
          { "window_id", win.HwndId },
          { "frame", frameDict },
          { "pixels", pixelsDict },
          { "parked", false },
          { "virtual_display_id", 0 },
          { "streaming", true },
          { "source", "print_window" }
        };
      } finally {
        bmp.Dispose();
      }
    }

    private static Dictionary<string, object> HandleZoom(Dictionary<string, object> args) {
      string src = GetString(args, "source");
      string outPath = GetString(args, "path");
      int[] region = GetIntArray(args, "region");
      if (String.IsNullOrEmpty(src) || String.IsNullOrEmpty(outPath) || region == null || region.Length != 4) {
        throw new AgentException("bad_args", "zoom requires source, path and region [x,y,w,h]");
      }
      using (Image img = Image.FromFile(src)) {
        Rectangle rect = new Rectangle(region[0], region[1], region[2], region[3]);
        using (Bitmap bmp = new Bitmap(rect.Width, rect.Height, PixelFormat.Format32bppArgb)) {
          using (Graphics g = Graphics.FromImage(bmp)) {
            g.DrawImage(img, new Rectangle(0, 0, rect.Width, rect.Height), rect, GraphicsUnit.Pixel);
          }
          string dir = Path.GetDirectoryName(outPath);
          if (!String.IsNullOrEmpty(dir)) Directory.CreateDirectory(dir);
          bmp.Save(outPath, ImageFormat.Png);
        }
      }
      return new Dictionary<string, object> { { "ok", true } };
    }

    private static Dictionary<string, object> HandleFocusWindow(Dictionary<string, object> args) {
      IntPtr priorFg = Win32Native.GetForegroundWindow();
      uint priorPidU = 0;
      if (priorFg != IntPtr.Zero) Win32Native.GetWindowThreadProcessId(priorFg, out priorPidU);
      string priorName = SafeProcessName((int)priorPidU);

      WindowEntry win = ResolveTargetWindow(args);
      if (win == null) throw new AgentException("app_not_found", "target window not found to focus");
      AssertNotProtectedPid(win.Pid, win.ProcessName);

      long priorHwnd = (priorFg != IntPtr.Zero && priorFg != win.Hwnd && !IsProtectedProcess((int)priorPidU, priorName))
        ? priorFg.ToInt64()
        : 0;
      AssertReachable(win.Hwnd);
      BeginInput();
      bool frontmost = ForceForeground(win.Hwnd);
      return new Dictionary<string, object> {
        { "focused", frontmost },
        { "frontmost", frontmost },
        { "window_id", win.HwndId },
        { "pid", win.Pid },
        { "name", win.ProcessName },
        { "title", win.Title },
        { "prior_hwnd", priorHwnd }
      };
    }

    private static Dictionary<string, object> HandleParkWindow(Dictionary<string, object> args) {
      long? restoreHwnd = GetNullableLong(args, "restore_hwnd");
      WindowEntry win = ResolveTargetWindow(args);
      if (win != null) {
        AssertNotProtectedPid(win.Pid, win.ProcessName);
        Win32Native.SetWindowPos(win.Hwnd, Win32Native.HWND_BOTTOM, 0, 0, 0, 0,
          Win32Native.SWP_NOMOVE | Win32Native.SWP_NOSIZE | Win32Native.SWP_NOACTIVATE | Win32Native.SWP_ASYNCWINDOWPOS);
      }
      bool returnedFocus = false;
      Dictionary<string, object> restoredApp = null;
      if (restoreHwnd.HasValue && restoreHwnd.Value > 0) {
        IntPtr prev = new IntPtr(restoreHwnd.Value);
        if (Win32Native.IsWindow(prev) && Win32Native.IsWindowVisible(prev)) {
          returnedFocus = !Win32Native.IsIconic(prev) && ForceForeground(prev);
          uint pidU;
          Win32Native.GetWindowThreadProcessId(prev, out pidU);
          restoredApp = new Dictionary<string, object> {
            { "pid", (int)pidU },
            { "name", SafeProcessName((int)pidU) ?? "" }
          };
        }
      }
      Dictionary<string, object> res = new Dictionary<string, object>();
      res["parked"] = false;
      res["backgrounded"] = true;
      res["returned_focus"] = returnedFocus;
      res["window_id"] = win != null ? win.HwndId : 0;
      if (restoredApp != null) res["restored_app"] = restoredApp;
      return res;
    }

    private static Dictionary<string, object> HandleSetWindowFrame(Dictionary<string, object> args) {
      Dictionary<string, object> frameArg = GetDict(args, "frame");
      if (frameArg == null) throw new AgentException("bad_args", "set_window_frame requires frame");
      int x = GetInt(frameArg, "x", 0);
      int y = GetInt(frameArg, "y", 0);
      int w = GetInt(frameArg, "w", 0);
      int h = GetInt(frameArg, "h", 0);
      if (w <= 0 || h <= 0) throw new AgentException("bad_args", "frame width and height must be positive");

      Dictionary<string, object> appRef = GetDict(args, "app_ref");
      long? windowId = GetNullableLong(args, "window_id");
      WindowEntry win = null;
      List<WindowEntry> all = EnumerateWindows(true);
      List<WindowEntry> matched = new List<WindowEntry>();
      for (int i = 0; i < all.Count; i++) {
        if (appRef == null || MatchesAppRef(all[i], appRef)) matched.Add(all[i]);
      }
      if (windowId.HasValue) {
        for (int i = 0; i < matched.Count; i++) {
          if (matched[i].HwndId == windowId.Value) { win = matched[i]; break; }
        }
        if (win == null && windowId.Value >= 0 && windowId.Value < matched.Count) {
          win = matched[(int)windowId.Value];
        }
      } else if (matched.Count > 0) {
        win = matched[0];
      }
      if (win == null) throw new AgentException("app_not_found", "window not found for set_window_frame");
      AssertNotProtectedPid(win.Pid, win.ProcessName);

      Win32Native.RECT beforeRect;
      Win32Native.GetWindowRect(win.Hwnd, out beforeRect);
      if (Win32Native.IsIconic(win.Hwnd) || Win32Native.IsZoomed(win.Hwnd)) {
        Win32Native.ShowWindow(win.Hwnd, Win32Native.SW_SHOWNOACTIVATE);
      }
      Win32Native.SetWindowPos(win.Hwnd, IntPtr.Zero, x, y, w, h, Win32Native.SWP_NOZORDER | Win32Native.SWP_NOACTIVATE | Win32Native.SWP_ASYNCWINDOWPOS);
      Win32Native.RECT afterRect;
      int aw;
      int ah;
      bool verified;
      DateTime settleBy = DateTime.UtcNow.AddMilliseconds(800);
      while (true) {
        Win32Native.GetWindowRect(win.Hwnd, out afterRect);
        aw = afterRect.Right - afterRect.Left;
        ah = afterRect.Bottom - afterRect.Top;
        verified = Math.Abs(afterRect.Left - x) <= 4 && Math.Abs(afterRect.Top - y) <= 4
          && Math.Abs(aw - w) <= 16 && Math.Abs(ah - h) <= 16;
        if (verified || DateTime.UtcNow >= settleBy) break;
        Pause(20);
      }

      return new Dictionary<string, object> {
        { "before", new Dictionary<string, object> { { "x", beforeRect.Left }, { "y", beforeRect.Top }, { "w", beforeRect.Right - beforeRect.Left }, { "h", beforeRect.Bottom - beforeRect.Top } } },
        { "after", new Dictionary<string, object> { { "x", afterRect.Left }, { "y", afterRect.Top }, { "w", aw }, { "h", ah } } },
        { "verified", verified },
        { "window_id", win.HwndId },
        { "pid", win.Pid }
      };
    }

    private static Dictionary<string, object> CloseUwpWindows(string targetName, bool force) {
      if (String.IsNullOrEmpty(targetName) || IsUwpHostProcess(targetName)) return null;
      string[] candidates = ExpandTargetNames(targetName);
      List<WindowEntry> all = EnumerateWindows(true);
      List<WindowEntry> matches = new List<WindowEntry>();
      for (int i = 0; i < all.Count; i++) {
        WindowEntry w = all[i];
        if (!IsUwpHostProcess(w.ProcessName)) continue;
        for (int c = 0; c < candidates.Length; c++) {
          if (String.Equals(w.Title, candidates[c], StringComparison.OrdinalIgnoreCase)) {
            matches.Add(w);
            break;
          }
        }
      }
      if (matches.Count == 0) return null;
      List<long> closedIds = new List<long>();
      for (int i = 0; i < matches.Count; i++) {
        Win32Native.PostMessage(matches[i].Hwnd, Win32Native.WM_CLOSE, IntPtr.Zero, IntPtr.Zero);
        closedIds.Add(matches[i].HwndId);
      }
      bool allClosed = false;
      for (int wait = 0; wait < 20; wait++) {
        Thread.Sleep(100);
        allClosed = true;
        for (int i = 0; i < matches.Count; i++) {
          if (Win32Native.IsWindow(matches[i].Hwnd) && Win32Native.IsWindowVisible(matches[i].Hwnd)) {
            allClosed = false;
            break;
          }
        }
        if (allClosed) break;
      }
      return new Dictionary<string, object> {
        { "killed", allClosed },
        { "pid", matches[0].Pid },
        { "name", matches[0].Title },
        { "force", force },
        { "uwp_host", true },
        { "window_ids", closedIds }
      };
    }

    private static Dictionary<string, object> HandleKillApp(Dictionary<string, object> args) {
      int? pid = GetNullableInt(args, "pid");
      string name = GetString(args, "name");
      string bundleId = GetString(args, "bundle_id");
      bool force = GetBool(args, "force", false);
      string targetName = NormalizeAppName(!String.IsNullOrEmpty(name) ? name : bundleId);

      List<Process> targets = new List<Process>();
      bool routeByName = false;
      if (pid.HasValue) {
        try {
          Process p = Process.GetProcessById(pid.Value);
          if (IsProtectedProcess(p.Id, p.ProcessName)) {
            p.Dispose();
            throw new AgentException("protected_application", "cannot kill Codewhale Computer Use");
          }
          if (IsUwpHostProcess(p.ProcessName)) {
            p.Dispose();
            if (!String.IsNullOrEmpty(targetName) && !IsUwpHostProcess(targetName)) {
              routeByName = true;
            } else {
              throw new AgentException("protected_application", "cannot kill shared ApplicationFrameHost process by pid; specify the UWP app name instead");
            }
          } else {
            targets.Add(p);
          }
        } catch (ArgumentException) {
          throw new AgentException("app_not_found", "process pid " + pid.Value + " is not running");
        }
      } else {
        routeByName = true;
      }

      if (routeByName) {
        if (String.IsNullOrEmpty(targetName)) {
          throw new AgentException("bad_args", "kill_app needs pid or name");
        }
        if (ProtectedNames.Contains(targetName)) {
          throw new AgentException("protected_application", "cannot kill Codewhale Computer Use");
        }
        if (IsUwpHostProcess(targetName)) {
          throw new AgentException("protected_application", "cannot kill shared ApplicationFrameHost process; specify the UWP app name instead");
        }
        if (!force) {
          Dictionary<string, object> uwpClosed = CloseUwpWindows(targetName, false);
          if (uwpClosed != null) return uwpClosed;
        }
        string[] killNames = ExpandTargetNames(targetName);
        HashSet<int> seenPids = new HashSet<int>();
        for (int n = 0; n < killNames.Length; n++) {
          Process[] byName = Process.GetProcessesByName(killNames[n]);
          for (int i = 0; i < byName.Length; i++) {
            if (IsProtectedProcess(byName[i].Id, byName[i].ProcessName)
                || IsUwpHostProcess(byName[i].ProcessName)
                || !seenPids.Add(byName[i].Id)) {
              byName[i].Dispose();
              continue;
            }
            targets.Add(byName[i]);
          }
        }
        if (targets.Count == 0) {
          Dictionary<string, object> uwpClosed = CloseUwpWindows(targetName, force);
          if (uwpClosed != null) return uwpClosed;
          throw new AgentException("app_not_found", "application \"" + targetName + "\" is not running");
        }
      }

      int killedPid = 0;
      string killedName = targetName;
      bool anyKilled = false;
      try {
        killedPid = targets[0].Id;
        try { killedName = targets[0].ProcessName; } catch { }
        for (int i = 0; i < targets.Count; i++) {
          Process p = targets[i];
          if (!force) {
            try {
              if (p.CloseMainWindow()) {
                if (p.WaitForExit(2000)) {
                  anyKilled = true;
                  continue;
                }
              }
            } catch { }
          }
          bool exited = false;
          try { exited = p.HasExited; } catch { }
          if (force && !exited) {
            p.Kill();
            p.WaitForExit(3000);
            anyKilled = true;
          } else if (exited) {
            anyKilled = true;
          }
        }
      } finally {
        for (int i = 0; i < targets.Count; i++) targets[i].Dispose();
      }

      return new Dictionary<string, object> {
        { "killed", anyKilled },
        { "pid", killedPid },
        { "name", killedName },
        { "force", force }
      };
    }

    private static string CleanRole(AutomationElement el) {
      string prog = el.Current.ControlType.ProgrammaticName ?? "";
      return prog.StartsWith("ControlType.", StringComparison.Ordinal) ? prog.Substring(12) : prog;
    }

    private static void ReadElementRect(AutomationElement el, out Dictionary<string, object> position, out Dictionary<string, object> size) {
      position = null;
      size = null;
      try {
        Rect r = el.Current.BoundingRectangle;
        if (!r.IsEmpty && !Double.IsNaN(r.X) && !Double.IsInfinity(r.X) && !Double.IsNaN(r.Y) && !Double.IsInfinity(r.Y)
            && !Double.IsNaN(r.Width) && !Double.IsInfinity(r.Width) && !Double.IsNaN(r.Height) && !Double.IsInfinity(r.Height)
            && r.X >= Int32.MinValue && r.X <= Int32.MaxValue && r.Y >= Int32.MinValue && r.Y <= Int32.MaxValue
            && r.Width > 0 && r.Width <= Int32.MaxValue && r.Height > 0 && r.Height <= Int32.MaxValue) {
          position = new Dictionary<string, object> { { "x", (int)r.X }, { "y", (int)r.Y } };
          size = new Dictionary<string, object> { { "w", (int)r.Width }, { "h", (int)r.Height } };
        }
      } catch { }
    }

    private sealed class WalkNode {
      public AutomationElement Element;
      public int[] Path;
    }

    private sealed class WalkLimits {
      public int MaxElements;
      public int MaxVisited;
      public int Visited;
      public int Skipped;
      public DateTime Until;
      public string Reason;
      public string Query;
      public string Role;
      public bool Interactive;
      public HashSet<string> Known;
    }

    private static readonly KeyValuePair<string, AutomationProperty>[] PatternFlags = new KeyValuePair<string, AutomationProperty>[] {
      new KeyValuePair<string, AutomationProperty>("Invoke", AutomationElement.IsInvokePatternAvailableProperty),
      new KeyValuePair<string, AutomationProperty>("Toggle", AutomationElement.IsTogglePatternAvailableProperty),
      new KeyValuePair<string, AutomationProperty>("ExpandCollapse", AutomationElement.IsExpandCollapsePatternAvailableProperty),
      new KeyValuePair<string, AutomationProperty>("SelectionItem", AutomationElement.IsSelectionItemPatternAvailableProperty),
      new KeyValuePair<string, AutomationProperty>("Value", AutomationElement.IsValuePatternAvailableProperty),
      new KeyValuePair<string, AutomationProperty>("RangeValue", AutomationElement.IsRangeValuePatternAvailableProperty),
      new KeyValuePair<string, AutomationProperty>("Text", AutomationElement.IsTextPatternAvailableProperty),
      new KeyValuePair<string, AutomationProperty>("Scroll", AutomationElement.IsScrollPatternAvailableProperty),
      new KeyValuePair<string, AutomationProperty>("ScrollItem", AutomationElement.IsScrollItemPatternAvailableProperty),
      new KeyValuePair<string, AutomationProperty>("Window", AutomationElement.IsWindowPatternAvailableProperty),
    };

    private static string[] ReadPatternNames(AutomationElement el) {
      List<string> names = new List<string>();
      for (int i = 0; i < PatternFlags.Length; i++) {
        try { if (Equals(el.GetCurrentPropertyValue(PatternFlags[i].Value), true)) names.Add(PatternFlags[i].Key); } catch (ElementNotAvailableException) { throw; } catch { }
      }
      return names.ToArray();
    }

    private static CacheRequest WalkRequest() {
      CacheRequest cr = new CacheRequest();
      cr.Add(AutomationElement.NameProperty);
      cr.Add(AutomationElement.ControlTypeProperty);
      cr.Add(AutomationElement.IsEnabledProperty);
      cr.Add(AutomationElement.HasKeyboardFocusProperty);
      cr.Add(AutomationElement.BoundingRectangleProperty);
      cr.Add(AutomationElement.IsPasswordProperty);
      cr.Add(AutomationElement.IsOffscreenProperty);
      cr.Add(AutomationElement.HelpTextProperty);
      cr.Add(AutomationElement.AutomationIdProperty);
      cr.Add(AutomationElement.RuntimeIdProperty);
      cr.Add(AutomationElement.NativeWindowHandleProperty);
      for (int i = 0; i < PatternFlags.Length; i++) cr.Add(PatternFlags[i].Value);
      cr.Add(ValuePattern.ValueProperty);
      cr.Add(TogglePattern.ToggleStateProperty);
      cr.Add(SelectionItemPattern.IsSelectedProperty);
      cr.Add(ExpandCollapsePattern.ExpandCollapseStateProperty);
      cr.Add(RangeValuePattern.ValueProperty);
      return cr;
    }

    private static string KeyOf(int[] runtimeId) {
      if (runtimeId == null || runtimeId.Length == 0) return Guid.NewGuid().ToString();
      return String.Join(".", Array.ConvertAll(runtimeId, delegate(int n) { return n.ToString(CultureInfo.InvariantCulture); }));
    }

    private static object Cached(AutomationElement el, AutomationProperty prop) {
      try {
        object v = el.GetCachedPropertyValue(prop, true);
        return v == AutomationElement.NotSupported ? null : v;
      } catch { return null; }
    }

    private static bool WalkTree(AutomationElement start, int[] startPath, int windowIndex, int[] winRuntimeId, WalkLimits limits, List<Dictionary<string, object>> elements) {
      CacheRequest cr = WalkRequest();
      AutomationElement first = start.GetUpdatedCache(cr);
      Stack<WalkNode> stack = new Stack<WalkNode>();
      stack.Push(new WalkNode { Element = first, Path = startPath });
      while (stack.Count > 0) {
        CheckLive();
        WalkNode node = stack.Pop();
        if (elements.Count >= limits.MaxElements || limits.Visited >= limits.MaxVisited) { limits.Reason = "element_limit"; return false; }
        if (DateTime.UtcNow >= limits.Until) { limits.Reason = "time_limit"; return false; }
        AutomationElement cur = node.Element;
        if (limits.Known != null && !limits.Known.Add(KeyOf(Cached(cur, AutomationElement.RuntimeIdProperty) as int[]))) continue;
        limits.Visited++;
        Dictionary<string, object> item = DescribeCached(cur, limits);
        if (item != null) {
          item["windowIndex"] = windowIndex;
          item["path"] = node.Path;
          item["window_runtime_id"] = winRuntimeId;
          lock (elements) {
            item["index"] = elements.Count;
            elements.Add(item);
          }
        }
        AutomationElementCollection kids = null;
        try {
          using (cr.Activate()) kids = cur.FindAll(TreeScope.Children, Condition.TrueCondition);
        } catch (ElementNotAvailableException) {
          continue;
        } catch (Exception) {
          limits.Skipped++;
          continue;
        }
        for (int i = kids.Count - 1; i >= 0; i--) {
          int[] childPath = new int[node.Path.Length + 1];
          Array.Copy(node.Path, childPath, node.Path.Length);
          childPath[node.Path.Length] = i;
          stack.Push(new WalkNode { Element = kids[i], Path = childPath });
        }
      }
      return true;
    }

    private static Dictionary<string, object> DescribeCached(AutomationElement cur, WalkLimits limits) {
      ControlType type = Cached(cur, AutomationElement.ControlTypeProperty) as ControlType;
      string prog = type == null ? "" : type.ProgrammaticName ?? "";
      string role = prog.StartsWith("ControlType.", StringComparison.Ordinal) ? prog.Substring(12) : prog;
      if (role.Length == 0) role = "Custom";
      string label = Cached(cur, AutomationElement.NameProperty) as string ?? "";
      string help = Cached(cur, AutomationElement.HelpTextProperty) as string ?? "";
      string automationId = Cached(cur, AutomationElement.AutomationIdProperty) as string ?? "";
      bool secret = Equals(Cached(cur, AutomationElement.IsPasswordProperty), true);
      bool focused = Equals(Cached(cur, AutomationElement.HasKeyboardFocusProperty), true);
      List<string> actions = new List<string>();
      for (int i = 0; i < PatternFlags.Length; i++) {
        if (Equals(Cached(cur, PatternFlags[i].Value), true)) actions.Add(PatternFlags[i].Key);
      }
      string val = "";
      if (!secret) {
        val = Cached(cur, ValuePattern.ValueProperty) as string ?? "";
        object toggle = Cached(cur, TogglePattern.ToggleStateProperty);
        if (toggle is ToggleState) val = (ToggleState)toggle == ToggleState.On ? "on" : (ToggleState)toggle == ToggleState.Off ? "off" : "mixed";
        object ranged = val.Length == 0 && (role == "Slider" || role == "ProgressBar" || role == "Spinner") ? Cached(cur, RangeValuePattern.ValueProperty) : null;
        if (ranged is double && !Double.IsNaN((double)ranged)) val = ((double)ranged).ToString("0.##", CultureInfo.InvariantCulture);
        if (val.Length > 120) val = val.Substring(0, 119) + "\u2026";
      }
      if (limits.Interactive) {
        bool wrapper = role == "Pane" || role == "Group" || role == "Custom";
        if (wrapper && String.IsNullOrWhiteSpace(label) && String.IsNullOrWhiteSpace(val) && !focused && actions.Count == 0) return null;
      }
      if (!String.IsNullOrEmpty(limits.Role) && !String.Equals(role, limits.Role, StringComparison.OrdinalIgnoreCase)) return null;
      if (!String.IsNullOrEmpty(limits.Query)
          && label.IndexOf(limits.Query, StringComparison.OrdinalIgnoreCase) < 0 && val.IndexOf(limits.Query, StringComparison.OrdinalIgnoreCase) < 0
          && role.IndexOf(limits.Query, StringComparison.OrdinalIgnoreCase) < 0 && help.IndexOf(limits.Query, StringComparison.OrdinalIgnoreCase) < 0) return null;
      Dictionary<string, object> pos = null;
      Dictionary<string, object> sz = null;
      object rectObj = Cached(cur, AutomationElement.BoundingRectangleProperty);
      if (rectObj is Rect) {
        Rect r = (Rect)rectObj;
        if (!r.IsEmpty && r.Width > 0 && r.Height > 0 && Math.Abs(r.X) < 1000000 && Math.Abs(r.Y) < 1000000 && r.Width < 1000000 && r.Height < 1000000) {
          pos = new Dictionary<string, object> { { "x", (int)r.X }, { "y", (int)r.Y } };
          sz = new Dictionary<string, object> { { "w", (int)r.Width }, { "h", (int)r.Height } };
        }
      }
      int[] runtime = Cached(cur, AutomationElement.RuntimeIdProperty) as int[];
      if (runtime == null) {
        try { runtime = cur.GetRuntimeId(); } catch { }
      }
      Dictionary<string, object> item = new Dictionary<string, object>();
      item["runtime_id"] = runtime ?? new int[0];
      item["role"] = role;
      item["label"] = label;
      item["value"] = val;
      item["enabled"] = !Equals(Cached(cur, AutomationElement.IsEnabledProperty), false);
      item["focused"] = focused;
      item["position"] = pos;
      item["size"] = sz;
      item["actions"] = actions.ToArray();
      if (help.Length > 0 && help != label) item["help"] = help.Length > 200 ? help.Substring(0, 199) + "\u2026" : help;
      if (Equals(Cached(cur, SelectionItemPattern.IsSelectedProperty), true)) item["selected"] = true;
      object expansion = Cached(cur, ExpandCollapsePattern.ExpandCollapseStateProperty);
      if (expansion is ExpandCollapseState && (ExpandCollapseState)expansion != ExpandCollapseState.LeafNode) item["expanded"] = (ExpandCollapseState)expansion != ExpandCollapseState.Collapsed;
      if (Equals(Cached(cur, AutomationElement.IsOffscreenProperty), true)) item["offscreen"] = true;
      if (secret) item["secure"] = true;
      if (label.Length == 0 && automationId.Length > 1 && automationId.Length <= 60 && Regex.IsMatch(automationId, "^[A-Za-z][A-Za-z0-9 _.-]*$") && role != "Pane" && role != "Group" && role != "Custom" && role != "Text") item["identifier"] = automationId;
      return item;
    }

    private static bool PageMissing(string cls, List<Dictionary<string, object>> elements) {
      if (!cls.StartsWith("Chrome_WidgetWin", StringComparison.Ordinal)) return false;
      int[] page = null;
      for (int i = 0; i < elements.Count; i++) {
        int[] path = (int[])elements[i]["path"];
        if (page != null && path.Length > page.Length) {
          bool under = true;
          for (int k = 0; k < page.Length && under; k++) under = path[k] == page[k];
          if (under) return false;
        }
        if ((string)elements[i]["role"] == "Document") page = path;
      }
      return true;
    }

    private static Dictionary<string, object> HandleGetAppState(Dictionary<string, object> args) {
      Dictionary<string, object> appRef = GetDict(args, "app_ref");
      long? windowId = GetNullableLong(args, "window_id");
      int[] rootPath = GetIntArray(args, "root_path");
      int[] rootWindow = GetIntArray(args, "root_window_runtime_id");
      string detail = GetString(args, "detail");
      WalkLimits limits = new WalkLimits();
      limits.Interactive = GetBool(args, "interactive", false);
      limits.Query = GetString(args, "query");
      limits.Role = GetString(args, "role");
      bool wide = String.Equals(detail, "full", StringComparison.OrdinalIgnoreCase) || limits.Interactive || (rootPath != null && rootPath.Length > 0);
      limits.MaxElements = Math.Max(50, Math.Min(4000, GetInt(args, "max_elements", wide ? 2500 : 1200)));
      limits.MaxVisited = limits.Interactive || !String.IsNullOrEmpty(limits.Query) || !String.IsNullOrEmpty(limits.Role) ? limits.MaxElements * 4 : limits.MaxElements;
      limits.Until = DateTime.UtcNow.AddMilliseconds(Math.Max(1000, Math.Min(GetInt(args, "time_limit_ms", 9000), Current == null ? 9000 : Current.RemainingMs - 1500)));

      IntPtr hwnd = StateWindow(appRef, windowId);
      if (hwnd != IntPtr.Zero && rootWindow != null && rootWindow.Length == 2 && !WindowIdentity.IsFrameHost(hwnd)) {
        IntPtr held = new IntPtr(rootWindow[1]);
        if (held != hwnd && EnumerateWindows(true).Exists(delegate(WindowEntry w) { return w.Hwnd == held; }) && Win32Native.PidOf(held) == Win32Native.PidOf(hwnd) && !WindowIdentity.OpenPopups(hwnd).Contains(held.ToInt64())) hwnd = held;
      }
      if (hwnd == IntPtr.Zero) {
        return new Dictionary<string, object> { { "found", false }, { "name", null }, { "truncated", false }, { "elements", new List<object>() } };
      }
      AssertNotProtectedHwnd(hwnd);
      int pid = Win32Native.PidOf(hwnd);
      string appName = Win32Native.TitleOf(hwnd);
      RememberWindow(hwnd, pid, appName);
      List<Dictionary<string, object>> elements = new List<Dictionary<string, object>>();
      Dictionary<string, object> result = new Dictionary<string, object> {
        { "found", true }, { "name", appName }, { "pid", pid }, { "hwnd", hwnd.ToInt64() }, { "window_id", hwnd.ToInt64() },
      };
      if (Win32Native.IsIconic(hwnd)) result["minimized"] = true;
      AssertResponds(hwnd);
      if (Current != null) Current.Partial = delegate() {
        List<Dictionary<string, object>> seen;
        lock (elements) seen = new List<Dictionary<string, object>>(elements);
        if (seen.Count == 0) return null;
        Dictionary<string, object> cut = new Dictionary<string, object>(result);
        cut["elements"] = seen;
        cut["truncated"] = true;
        cut["truncated_reason"] = "time_limit";
        cut["note"] = "This app answered too slowly to list everything. This list is incomplete; narrow it with query or root_path.";
        return cut;
      };

      AutomationElement window = AutomationElement.FromHandle(hwnd);
      int[] winRuntimeId = window.GetRuntimeId() ?? new int[0];
      AutomationElement start = window;
      int[] startPath = new int[] { 0 };
      bool complete = true;
      if (rootPath != null && rootPath.Length > 0) {
        if (rootWindow != null && !IntArraysEqual(rootWindow, winRuntimeId)) {
          long wanted = 0;
          foreach (long popup in WindowIdentity.OpenPopups(hwnd)) if (rootWindow.Length == 2 && rootWindow[1] == unchecked((int)popup)) wanted = popup;
          if (wanted == 0) throw new AgentException("element_stale", "element_stale: the window that held this element has closed; look at the app again");
          AssertNotProtectedHwnd(new IntPtr(wanted));
          start = WindowElement(new IntPtr(wanted));
          winRuntimeId = rootWindow;
        }
        for (int p = 1; p < rootPath.Length && start != null; p++) {
          AutomationElementCollection kids = start.FindAll(TreeScope.Children, Condition.TrueCondition);
          start = rootPath[p] >= 0 && rootPath[p] < kids.Count ? kids[rootPath[p]] : null;
        }
        if (start == null) throw new AgentException("element_stale", "element_stale: this part of the window is gone; look at the app again");
        startPath = rootPath;
      }
      complete = WalkTree(start, startPath, 0, winRuntimeId, limits, elements);
      if (start == window && complete && String.IsNullOrEmpty(limits.Query) && String.IsNullOrEmpty(limits.Role)) {
        string cls = Win32Native.ClassOf(hwnd);
        for (int i = 0; i < 6 && PageMissing(cls, elements) && !Win32Native.IsIconic(hwnd) && DateTime.UtcNow.AddMilliseconds(600) < limits.Until; i++) {
          Pause(300);
          lock (elements) elements.Clear();
          limits.Visited = 0;
          complete = WalkTree(window, startPath, 0, winRuntimeId, limits, elements);
        }
        if (PageMissing(cls, elements) && !Win32Native.IsIconic(hwnd)) result["page_missing"] = true;
      }
      if (start == window && complete) {
        HashSet<string> known = new HashSet<string>();
        for (int i = 0; i < elements.Count; i++) known.Add(KeyOf((int[])elements[i]["runtime_id"]));
        limits.Known = known;
        int extra = 1;
        foreach (long popup in WindowIdentity.OpenPopups(hwnd)) {
          if (known.Contains("42." + unchecked((int)popup).ToString(CultureInfo.InvariantCulture)) || !Win32Native.Responds(new IntPtr(popup), 500)) continue;
          AutomationElement open = AutomationElement.FromHandle(new IntPtr(popup));
          int[] popupId = open.GetRuntimeId() ?? new int[0];
          RememberWindow(new IntPtr(popup), Win32Native.PidOf(new IntPtr(popup)), appName);
          complete = WalkTree(open, new int[] { 0 }, extra++, popupId, limits, elements) && complete;
        }
      }
      result["elements"] = elements;
      result["truncated"] = !complete;
      if (!complete) {
        result["truncated_reason"] = limits.Reason;
        result["note"] = limits.Reason == "time_limit"
          ? "This app answered too slowly to list everything. This list is incomplete; narrow it with query or root_path."
          : "This app has more controls than fit in one list. This list is incomplete; narrow it with query or root_path.";
      } else if (limits.Skipped > 0) {
        result["truncated"] = true;
        result["truncated_reason"] = "unreadable_parts";
        result["note"] = limits.Skipped + " part(s) of this window could not be read, so this list is incomplete.";
      } else if (result.ContainsKey("page_missing")) {
        result["note"] = "This list holds the window's own controls but no page content yet. Look again in a moment, or use a screenshot.";
      }
      if (WindowIdentity.RunsElevated(pid)) {
        result["elevated"] = true;
        result["note"] = "This app runs with administrator rights. Windows blocks Computer Use from operating it and may hide its controls.";
      }
      result.Remove("page_missing");
      return result;
    }

    private static void AssertResponds(IntPtr hwnd) {
      WindowIdentity.AssertResponds(hwnd);
    }

    private static IntPtr StateWindow(Dictionary<string, object> appRef, long? windowId) {
      bool named = appRef != null && appRef.Count > 0;
      if (windowId.HasValue && windowId.Value > 65535 && Win32Native.IsWindow(new IntPtr(windowId.Value))) {
        IntPtr direct = new IntPtr(windowId.Value);
        if (!named || HwndMatchesRef(direct, GetNullableInt(appRef, "pid"), GetString(appRef, "name") ?? GetString(appRef, "bundle_id"))) return direct;
      }
      if (!named) {
        IntPtr front = Win32Native.GetForegroundWindow();
        if (front != IntPtr.Zero) return front;
        List<WindowEntry> any = EnumerateWindows(false);
        return any.Count > 0 ? any[0].Hwnd : IntPtr.Zero;
      }
      string name = GetString(appRef, "name") ?? GetString(appRef, "bundle_id");
      int? wantPid = GetNullableInt(appRef, "pid");
      if (wantPid.HasValue) AssertNotProtectedPid(wantPid.Value, SafeProcessName(wantPid.Value));
      if (!wantPid.HasValue && ProtectedNames.Contains(NormalizeAppName(name))) throw new AgentException("protected_application", "The Computer Use controls belong to the user and cannot be operated by this plugin.");
      List<WindowEntry> all = EnumerateWindows(true);
      List<WindowEntry> matches = new List<WindowEntry>();
      for (int i = 0; i < all.Count; i++) if (WindowMatchesRef(all[i], appRef)) matches.Add(all[i]);
      if (!wantPid.HasValue && !String.IsNullOrEmpty(name)) {
        List<WindowEntry> titled = matches.FindAll(delegate(WindowEntry w) { return String.Equals(w.Title, name, StringComparison.OrdinalIgnoreCase); });
        if (titled.Count > 1) throw new AgentException("ambiguous_window", "More than one application window has this exact name");
        if (titled.Count == 1) return titled[0].Hwnd;
      }
      if (matches.Count == 0) return IntPtr.Zero;
      if (windowId.HasValue && windowId.Value >= 0 && windowId.Value < matches.Count) return matches[(int)windowId.Value].Hwnd;
      for (int i = 0; i < matches.Count; i++) if (matches[i].Capturable) return matches[i].Hwnd;
      return matches[0].Hwnd;
    }

    private static AutomationElement SelectUiaWindow(Dictionary<string, object> appRef, long? windowId) {
      IntPtr hwnd = StateWindow(appRef, windowId);
      if (hwnd == IntPtr.Zero) return null;
      AssertNotProtectedHwnd(hwnd);
      return WindowElement(hwnd);
    }

    private static bool IntArraysEqual(int[] a, int[] b) {
      if (a == null || b == null || a.Length != b.Length) return false;
      for (int i = 0; i < a.Length; i++) {
        if (a[i] != b[i]) return false;
      }
      return true;
    }

    private static AutomationElement WindowElement(IntPtr hwnd) {
      WindowIdentity.AssertResponds(hwnd);
      return AutomationElement.FromHandle(hwnd);
    }

    private static void RememberWindow(IntPtr hwnd, int pid, string title) {
      if (hwnd == IntPtr.Zero || pid <= 0) return;
      lock (ObservedTitles) {
        KeyValuePair<int, List<string>> seen;
        if (!ObservedTitles.TryGetValue(hwnd.ToInt64(), out seen) || seen.Key != pid) {
          seen = new KeyValuePair<int, List<string>>(pid, new List<string>());
          if (ObservedTitles.Count > 512) ObservedTitles.Clear();
          ObservedTitles[hwnd.ToInt64()] = seen;
        }
        if (!String.IsNullOrEmpty(title) && !seen.Value.Contains(title)) {
          if (seen.Value.Count >= 16) seen.Value.RemoveAt(0);
          seen.Value.Add(title);
        }
      }
    }

    private static bool WindowAnswersTo(IntPtr hwnd, string name) {
      if (String.IsNullOrEmpty(name)) return true;
      int pid = Win32Native.PidOf(hwnd);
      string proc = NormalizeAppName(SafeProcessName(pid));
      string title = Win32Native.TitleOf(hwnd);
      string[] wanted = ExpandTargetNames(name);
      for (int i = 0; i < wanted.Length; i++) {
        if (proc.Length > 0 && String.Equals(proc, wanted[i], StringComparison.OrdinalIgnoreCase)) return true;
        if (String.Equals(title, wanted[i], StringComparison.OrdinalIgnoreCase)) return true;
      }
      if (String.Equals(title, name, StringComparison.OrdinalIgnoreCase)) return true;
      lock (ObservedTitles) {
        KeyValuePair<int, List<string>> seen;
        return ObservedTitles.TryGetValue(hwnd.ToInt64(), out seen) && seen.Key == pid && seen.Value.Contains(name);
      }
    }

    private static bool WindowMatchesRef(WindowEntry win, Dictionary<string, object> appRef) {
      if (appRef == null) return true;
      string name = GetString(appRef, "name");
      if (String.IsNullOrEmpty(name)) name = GetString(appRef, "bundle_id");
      return HwndMatchesRef(win.Hwnd, GetNullableInt(appRef, "pid"), name);
    }

    private static bool HwndMatchesRef(IntPtr hwnd, int? pid, string name) {
      if (pid.HasValue) {
        if (Win32Native.PidOf(hwnd) != pid.Value) return false;
        if (!WindowIdentity.IsFrameHost(hwnd)) return true;
      }
      return String.IsNullOrEmpty(name) || WindowAnswersTo(hwnd, name);
    }

    private static AutomationElement ResolveElementStrict(Dictionary<string, object> target, bool requireEnabled) {
      IntPtr hwnd;
      return ResolveElementStrict(target, requireEnabled, out hwnd);
    }

    private static AutomationElement ResolveElementStrict(Dictionary<string, object> target, bool requireEnabled, out IntPtr hwnd) {
      hwnd = IntPtr.Zero;
      if (target == null) throw new AgentException("unsupported_selector", "target is required");
      int[] winId = GetIntArray(target, "window_runtime_id");
      int[] elemId = GetIntArray(target, "runtime_id");
      int[] pathArr = GetIntArray(target, "path");
      if (winId == null || winId.Length == 0 || elemId == null || elemId.Length == 0 || pathArr == null || pathArr.Length == 0 || pathArr[0] != 0) {
        throw new AgentException("unsupported_selector", "Windows semantic actions require a fresh observed element with window and element runtime identities");
      }
      if (winId.Length != 2 || winId[0] != 42) throw new AgentException("element_stale", "element_stale: observed window is not a top-level window");
      hwnd = new IntPtr(winId[1]);
      if (!Win32Native.IsWindow(hwnd)) throw new AgentException("element_stale", "element_stale: observed window no longer exists");
      int pid = Win32Native.PidOf(hwnd);
      AssertNotProtectedPid(pid, SafeProcessName(pid));
      Dictionary<string, object> appRef = GetDict(target, "app_ref");
      if (appRef != null) {
        int? refPid = GetNullableInt(appRef, "pid");
        if (refPid.HasValue && pid != refPid.Value) throw new AgentException("element_stale", "element_stale: window process changed");
        if (!WindowAnswersTo(hwnd, GetString(appRef, "name"))) throw new AgentException("element_stale", "element_stale: window identity changed");
      }
      AssertReachable(hwnd);

      AutomationElement window = AutomationElement.FromHandle(hwnd);
      AutomationElement cur = window;
      for (int step = 1; step < pathArr.Length && cur != null; step++) {
        CheckLive();
        AutomationElementCollection kids = cur.FindAll(TreeScope.Children, Condition.TrueCondition);
        int idx = pathArr[step];
        cur = idx >= 0 && idx < kids.Count ? kids[idx] : null;
      }
      if (cur == null || !IntArraysEqual(cur.GetRuntimeId(), elemId)) {
        AutomationElement moved = null;
        bool finished = RunBounded(delegate() {
          moved = window.FindFirst(TreeScope.Descendants, new PropertyCondition(AutomationElement.RuntimeIdProperty, elemId));
        }, 3000);
        if (!finished || moved == null) throw new AgentException("element_stale", "element_stale: observed element was replaced");
        cur = moved;
      }
      string wantRole = GetString(target, "role");
      if (!String.IsNullOrEmpty(wantRole) && !String.Equals(CleanRole(cur), wantRole, StringComparison.Ordinal)) {
        throw new AgentException("element_stale", "element_stale: role changed");
      }
      object wantLabelObj;
      if (pathArr.Length > 1 && target.TryGetValue("label", out wantLabelObj) && wantLabelObj != null) {
        string wantLabel = Convert.ToString(wantLabelObj, CultureInfo.InvariantCulture);
        if (!String.Equals(cur.Current.Name ?? "", wantLabel, StringComparison.Ordinal)) {
          throw new AgentException("element_stale", "element_stale: label changed");
        }
      }
      if (requireEnabled && !cur.Current.IsEnabled) {
        throw new AgentException("element_disabled", "element_disabled: observed element is disabled");
      }
      return cur;
    }

    private static bool RunUntil(ThreadStart work, int waitMs, Func<bool> early) {
      ManualResetEvent done = new ManualResetEvent(false);
      Exception failure = null;
      RequestContext ctx = Current;
      Thread helper = new Thread(delegate() {
        Current = ctx;
        try { Win32Native.SetThreadDpiAwarenessContext(Win32Native.DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2); } catch { }
        try { work(); } catch (Exception ex) { failure = ex; } finally { done.Set(); }
      });
      helper.IsBackground = true;
      helper.SetApartmentState(ApartmentState.MTA);
      helper.Start();
      DateTime until = DateTime.UtcNow.AddMilliseconds(waitMs);
      int ticks = 0;
      while (!done.WaitOne(25)) {
        CheckLive();
        if (++ticks % 6 == 0 && early()) return false;
        if (DateTime.UtcNow >= until) return false;
      }
      if (failure is ElementNotEnabledException) throw new AgentException("element_disabled", "element_disabled: observed element is disabled");
      if (failure is ElementNotAvailableException) return true;
      if (failure != null) throw new AgentException("action_failed", "The app refused this action: " + failure.Message);
      return true;
    }

    private static bool TryPattern(AutomationElement el, string name, out object pat) {
      pat = null;
      AutomationPattern id = name == "Invoke" ? InvokePattern.Pattern
        : name == "Toggle" ? TogglePattern.Pattern
        : name == "SelectionItem" ? SelectionItemPattern.Pattern
        : name == "ExpandCollapse" ? ExpandCollapsePattern.Pattern
        : name == "ScrollItem" ? ScrollItemPattern.Pattern : null;
      if (id == null || !el.TryGetCurrentPattern(id, out pat)) return false;
      if (name == "ExpandCollapse" && ((ExpandCollapsePattern)pat).Current.ExpandCollapseState == ExpandCollapseState.LeafNode) {
        pat = null;
        return false;
      }
      return true;
    }

    private static string[] ClickOrder(string role) {
      switch (role) {
        case "CheckBox": return new string[] { "Toggle", "Invoke" };
        case "RadioButton":
        case "TabItem":
        case "ListItem":
        case "DataItem":
        case "TreeItem": return new string[] { "SelectionItem", "Invoke", "Toggle" };
        case "ComboBox": return new string[] { "ExpandCollapse" };
        case "MenuItem": return new string[] { "Invoke", "ExpandCollapse", "Toggle" };
        case "Edit":
        case "Document":
        case "Text":
        case "Pane":
        case "Window":
        case "Image": return new string[] { "Invoke" };
        default: return new string[] { "Invoke", "Toggle", "SelectionItem", "ExpandCollapse" };
      }
    }

    private static Dictionary<string, object> ActOn(AutomationElement el, IntPtr hwnd, string pattern, object pat, string verb, bool restore) {
      string before = ControlState(el);
      bool already = false;
      if (pattern == "SelectionItem") already = ((SelectionItemPattern)pat).Current.IsSelected;
      if (pattern == "ExpandCollapse" && verb != "click") {
        ExpandCollapseState state = ((ExpandCollapsePattern)pat).Current.ExpandCollapseState;
        already = verb == "collapse" ? state == ExpandCollapseState.Collapsed : state == ExpandCollapseState.Expanded;
      }
      Dictionary<string, object> receipt = new Dictionary<string, object> { { "ok", true }, { "action_sent", true }, { "strategy", "a11y" }, { "pattern", pattern } };
      SetPoint(receipt, el);
      EffectProbe probe = new EffectProbe(hwnd);
      ForegroundLease lease = ForegroundLease.Observe(LeaseWindow(hwnd), restore);
      bool finished = false;
      string effect = null;
      try {
        BeginInput();
        finished = RunUntil(delegate() {
          if (pattern == "Invoke") ((InvokePattern)pat).Invoke();
          else if (pattern == "Toggle") ((TogglePattern)pat).Toggle();
          else if (pattern == "SelectionItem") {
            if (verb == "addtoselection") ((SelectionItemPattern)pat).AddToSelection();
            else if (verb == "removefromselection") ((SelectionItemPattern)pat).RemoveFromSelection();
            else ((SelectionItemPattern)pat).Select();
          } else if (pattern == "ScrollItem") ((ScrollItemPattern)pat).ScrollIntoView();
          else {
            ExpandCollapsePattern ec = (ExpandCollapsePattern)pat;
            bool open = ec.Current.ExpandCollapseState != ExpandCollapseState.Collapsed;
            if (verb == "collapse" || (verb == "click" && open)) ec.Collapse(); else ec.Expand();
          }
        }, 5000, probe.Settled);
        for (int i = 0; i < 6; i++) {
          effect = probe.Describe();
          if (effect == null && finished && !Win32Native.Responds(hwnd, 400)) finished = false;
          if (effect == null && finished) {
            string after = ControlState(el);
            if (after == null && before != null) effect = "control_closed";
            else if (!String.Equals(before, after, StringComparison.Ordinal)) effect = "state_changed";
          }
          if (effect != null || already) break;
          Pause(50);
        }
      } finally {
        lease.SettleFocus();
        lease.Release();
      }
      lease.Describe(receipt);
      if (effect == null && already) effect = "already_set";
      receipt["verified"] = effect != null;
      if (effect != null) receipt["effect"] = effect;
      else {
        receipt["verification_required"] = "observation";
        receipt["note"] = finished
          ? "The app accepted this action, but nothing about this control or its windows changed that could be read. Look before repeating it."
          : "The app is still handling this action. Look before doing anything else, and do not repeat it.";
      }
      return receipt;
    }

    private static Dictionary<string, object> HandlePerformAction(Dictionary<string, object> args) {
      Dictionary<string, object> target = GetDict(args, "target");
      string action = (GetString(args, "action") ?? "Invoke").Trim().ToLowerInvariant();
      bool click = GetBool(args, "click", false) || action == "click" || action == "axpress";
      IntPtr hwnd;
      AutomationElement cur = ResolveElementStrict(target, true, out hwnd);
      string[] order;
      string verb = click ? "click" : action;
      if (click) order = ClickOrder(CleanRole(cur));
      else if (action == "invoke") order = new string[] { "Invoke" };
      else if (action == "toggle") order = new string[] { "Toggle" };
      else if (action == "expand" || action == "expandcollapse" || action == "collapse") order = new string[] { "ExpandCollapse" };
      else if (action == "select" || action == "selectionitem" || action == "addtoselection" || action == "removefromselection") order = new string[] { "SelectionItem" };
      else if (action == "scrollitem" || action == "scrollintoview") order = new string[] { "ScrollItem" };
      else throw new AgentException("unsupported_action", "unsupported UIA action: " + action);
      for (int i = 0; i < order.Length; i++) {
        object pat;
        if (TryPattern(cur, order[i], out pat)) return ActOn(cur, hwnd, order[i], pat, verb, WantsRestore(args));
      }
      throw new AgentException("unsupported_action", "element does not support " + String.Join(" or ", order) + "Pattern");
    }

    private static Dictionary<string, object> HandleSetValue(Dictionary<string, object> args) {
      string value = GetString(args, "value") ?? "";
      IntPtr hwnd;
      AutomationElement cur = ResolveElementStrict(GetDict(args, "target"), true, out hwnd);
      object valueObj;
      object rangeObj;
      bool hasValue = cur.TryGetCurrentPattern(ValuePattern.Pattern, out valueObj);
      bool hasRange = cur.TryGetCurrentPattern(RangeValuePattern.Pattern, out rangeObj);
      bool readOnly = hasValue && ((ValuePattern)valueObj).Current.IsReadOnly;
      bool editable = hasValue && !readOnly && cur.FindFirst(TreeScope.Children, new PropertyCondition(AutomationElement.ControlTypeProperty, ControlType.Edit)) != null;
      if (CleanRole(cur) == "ComboBox" && !editable && (!hasValue || readOnly || cur.GetCurrentPropertyValue(AutomationElement.IsExpandCollapsePatternAvailableProperty).Equals(true)) && EditHandle(cur) == IntPtr.Zero) return ChooseComboItem(cur, hwnd, value, WantsRestore(args));
      double number = 0;
      bool useRange = (!hasValue || readOnly) && hasRange && !((RangeValuePattern)rangeObj).Current.IsReadOnly
        && Double.TryParse(value, NumberStyles.Float, CultureInfo.InvariantCulture, out number);
      if (!hasValue && !useRange) throw new AgentException("unsupported_action", "element does not support ValuePattern");
      if (readOnly && !useRange) throw new AgentException("element_read_only", "element_read_only: control is read-only");
      if (useRange) {
        RangeValuePattern range = (RangeValuePattern)rangeObj;
        if (number < range.Current.Minimum || number > range.Current.Maximum) {
          throw new AgentException("bad_args", String.Format(CultureInfo.InvariantCulture, "value must be between {0} and {1}", range.Current.Minimum, range.Current.Maximum));
        }
      }
      Dictionary<string, object> receipt = new Dictionary<string, object> { { "ok", true }, { "action_sent", true }, { "strategy", "a11y" } };
      IntPtr edit = useRange ? IntPtr.Zero : EditHandle(cur);
      IntPtr selected;
      if (edit != IntPtr.Zero && TakesWholeText(edit, value) && Win32Native.IsWindowEnabled(edit)) {
        BeginInput();
        if (!Ask(edit, Win32Native.EM_SETSEL, IntPtr.Zero, new IntPtr(-1), 2000, out selected)) throw new AgentException("app_not_responding", "The field did not answer, so its text was not replaced.");
        receipt = InsertIntoEdit(edit, value);
        receipt["action_sent"] = true;
        receipt["pointer_moved"] = false;
        receipt["foreground_taken"] = false;
        SetPoint(receipt, cur);
        return receipt;
      }
      SetPoint(receipt, cur);
      ForegroundLease lease = ForegroundLease.Observe(LeaseWindow(hwnd), WantsRestore(args));
      bool verified = false;
      try {
        BeginInput();
        bool finished = RunUntil(delegate() {
          if (useRange) ((RangeValuePattern)rangeObj).SetValue(number); else ((ValuePattern)valueObj).SetValue(value);
        }, 8000, delegate() { return false; });
        for (int i = 0; finished && i < 12; i++) {
          try {
            verified = useRange
              ? Math.Abs(((RangeValuePattern)rangeObj).Current.Value - number) < 0.0001
              : String.Equals(FoldNewlines(((ValuePattern)valueObj).Current.Value), FoldNewlines(value), StringComparison.Ordinal);
          } catch (ElementNotAvailableException) { break; }
          if (verified) break;
          Pause(50);
        }
      } finally {
        lease.SettleFocus();
        lease.Release();
      }
      lease.Describe(receipt);
      receipt["verified"] = verified;
      if (!verified) receipt["note"] = cur.Current.IsPassword
        ? "This is a password field, so what it holds was not read back."
        : "The control does not read back the value that was set. Read it before trying again.";
      return receipt;
    }

    private static Dictionary<string, object> ChooseComboItem(AutomationElement combo, IntPtr hwnd, string value, bool restore) {
      Dictionary<string, object> receipt = new Dictionary<string, object> { { "ok", true }, { "action_sent", true }, { "strategy", "a11y" } };
      SetPoint(receipt, combo);
      ForegroundLease lease = ForegroundLease.Observe(LeaseWindow(hwnd), restore);
      object expand;
      bool opened = false;
      bool canExpand = TryPattern(combo, "ExpandCollapse", out expand);
      AutomationElement item = null;
      bool verified = false;
      bool chosen = false;
      try {
        Condition byName = new AndCondition(new PropertyCondition(AutomationElement.ControlTypeProperty, ControlType.ListItem), new PropertyCondition(AutomationElement.NameProperty, value));
        item = combo.FindFirst(TreeScope.Descendants, byName);
        if (item == null && canExpand) {
          BeginInput();
          ((ExpandCollapsePattern)expand).Expand();
          opened = true;
          for (int i = 0; i < 20 && item == null; i++) {
            item = combo.FindFirst(TreeScope.Descendants, byName);
            if (item == null) Pause(50);
          }
        }
        object select;
        if (item == null || !TryPattern(item, "SelectionItem", out select)) {
          throw new AgentException("option_not_found", "This list has no choice called \"" + value + "\". Nothing was changed.");
        }
        BeginInput();
        chosen = true;
        ((SelectionItemPattern)select).Select();
        for (int i = 0; i < 10 && !verified; i++) {
          try { verified = ((SelectionItemPattern)select).Current.IsSelected; } catch (ElementNotAvailableException) { break; }
          if (!verified) Pause(40);
        }
      } finally {
        if (opened) { try { ((ExpandCollapsePattern)expand).Collapse(); } catch { } }
        lease.ClosesMenu = opened;
        if (!chosen && Current != null) Current.InputStarted = false;
        lease.SettleFocus();
        lease.Release();
      }
      lease.Describe(receipt);
      receipt["verified"] = verified;
      return receipt;
    }

    private static Dictionary<string, object> HandleGetValue(Dictionary<string, object> args) {
      AutomationElement cur = ResolveElementStrict(GetDict(args, "target"), false);
      string value = "";
      string role = CleanRole(cur);
      bool secret = cur.Current.IsPassword;
      if (!secret) {
        object pat;
        string text = role == "Document" || role == "Edit" ? ReadControlText(cur, 100000) : null;
        if (text != null) value = text;
        else if (cur.TryGetCurrentPattern(TogglePattern.Pattern, out pat)) value = ((TogglePattern)pat).Current.ToggleState.ToString();
        else if (cur.TryGetCurrentPattern(RangeValuePattern.Pattern, out pat)) value = ((RangeValuePattern)pat).Current.Value.ToString(CultureInfo.InvariantCulture);
        else if (cur.TryGetCurrentPattern(ValuePattern.Pattern, out pat)) value = ((ValuePattern)pat).Current.Value ?? "";
        else value = cur.Current.Name ?? "";
      }
      Dictionary<string, object> res = new Dictionary<string, object> {
        { "value", value },
        { "role", role },
        { "label", cur.Current.Name ?? "" }
      };
      if (secret) res["secure"] = true;
      return res;
    }

    private static Dictionary<string, object> HandleFocusElement(Dictionary<string, object> args) {
      IntPtr hwnd;
      AutomationElement cur = ResolveElementStrict(GetDict(args, "target"), true, out hwnd);
      Dictionary<string, object> receipt = new Dictionary<string, object> { { "action_sent", true }, { "strategy", "a11y" } };
      SetPoint(receipt, cur);
      ForegroundLease lease = ForegroundLease.Take(LeaseWindow(hwnd), WantsRestore(args));
      bool focused = false;
      try {
        BeginInput();
        FocusForInput(cur);
        focused = FocusIsInside(cur);
      } finally {
        lease.Release();
      }
      lease.Describe(receipt);
      receipt["focused"] = focused;
      receipt["verified"] = focused;
      return receipt;
    }

    private static Dictionary<string, object> HandleSelectText(Dictionary<string, object> args) {
      IntPtr hwnd;
      AutomationElement cur = ResolveElementStrict(GetDict(args, "target"), true, out hwnd);
      int[] range = GetIntArray(args, "text_range");
      if (range == null || range.Length != 2 || range[0] < 0 || range[1] < 0) throw new AgentException("bad_args", "select_text needs text_range [start, length]");
      if (cur.Current.IsPassword) throw new AgentException("unsupported_action", "select_text does not work on password fields");
      object pat;
      if (!cur.TryGetCurrentPattern(TextPattern.Pattern, out pat)) throw new AgentException("unsupported_action", "This control does not support selecting text by position. Click it and use the keyboard.");
      TextPattern text = (TextPattern)pat;
      string whole = text.DocumentRange.GetText(-1) ?? "";
      if (range[0] + range[1] > whole.Length) throw new AgentException("bad_args", "text_range ends after the last character; this control holds " + whole.Length + " characters");
      string wanted = whole.Substring(range[0], range[1]);
      System.Windows.Automation.Text.TextPatternRange pick = text.DocumentRange.Clone();
      pick.MoveEndpointByRange(System.Windows.Automation.Text.TextPatternRangeEndpoint.End, pick, System.Windows.Automation.Text.TextPatternRangeEndpoint.Start);
      if (range[0] > 0) pick.Move(System.Windows.Automation.Text.TextUnit.Character, range[0]);
      pick.MoveEndpointByRange(System.Windows.Automation.Text.TextPatternRangeEndpoint.End, pick, System.Windows.Automation.Text.TextPatternRangeEndpoint.Start);
      if (range[1] > 0) pick.MoveEndpointByUnit(System.Windows.Automation.Text.TextPatternRangeEndpoint.End, System.Windows.Automation.Text.TextUnit.Character, range[1]);
      if (!String.Equals(FoldNewlines(pick.GetText(-1)), FoldNewlines(wanted), StringComparison.Ordinal)) {
        throw new AgentException("unsupported_action", "This control counts characters differently from its text, so nothing was selected. Click it and use the keyboard.");
      }
      Dictionary<string, object> receipt = new Dictionary<string, object> { { "ok", true }, { "action_sent", true }, { "strategy", "a11y" } };
      SetPoint(receipt, cur);
      ForegroundLease lease = ForegroundLease.Observe(LeaseWindow(hwnd), WantsRestore(args));
      string held = null;
      try {
        BeginInput();
        pick.Select();
        for (int i = 0; i < 10; i++) {
          System.Windows.Automation.Text.TextPatternRange[] now = text.GetSelection();
          held = now.Length > 0 ? now[0].GetText(-1) : "";
          if (String.Equals(FoldNewlines(held), FoldNewlines(wanted), StringComparison.Ordinal)) break;
          Pause(40);
        }
      } finally {
        lease.SettleFocus();
        lease.Release();
      }
      lease.Describe(receipt);
      bool verified = String.Equals(FoldNewlines(held), FoldNewlines(wanted), StringComparison.Ordinal);
      receipt["verified"] = verified;
      receipt["selected"] = new Dictionary<string, object> { { "start", range[0] }, { "end", range[0] + range[1] } };
      receipt["text"] = held ?? "";
      if (!verified) receipt["note"] = "The app reports a different selection. Look before typing over it.";
      return receipt;
    }

    private static bool ScrollRoom(ScrollPattern sp, bool vertical, bool forward, out double at) {
      ScrollPattern.ScrollPatternInformation c = sp.Current;
      at = vertical ? c.VerticalScrollPercent : c.HorizontalScrollPercent;
      if (vertical ? !c.VerticallyScrollable : !c.HorizontallyScrollable) return false;
      if (at < 0) return false;
      return forward ? at < 99.99 : at > 0.01;
    }

    private static Dictionary<string, object> HandleScroll(Dictionary<string, object> args) {
      string direction = GetString(args, "direction");
      int amount = Math.Max(1, Math.Min(100, GetInt(args, "amount", 5)));
      uint vData = (uint)GetLong(args, "v_data", 0);
      uint hData = (uint)GetLong(args, "h_data", 0);
      bool vertical = String.IsNullOrEmpty(direction) ? hData == 0 : direction == "up" || direction == "down";
      bool forward = String.IsNullOrEmpty(direction) ? (vertical ? (int)vData < 0 : (int)hData > 0) : direction == "down" || direction == "right";
      Dictionary<string, object> elementRef = GetDict(args, "target");
      IntPtr hwnd = IntPtr.Zero;
      AutomationElement start = null;
      int x = GetInt(args, "x", 0);
      int y = GetInt(args, "y", 0);
      if (elementRef != null) {
        start = ResolveElementStrict(elementRef, false, out hwnd);
        Dictionary<string, object> at = new Dictionary<string, object>();
        SetPoint(at, start);
        if (at.ContainsKey("x")) { x = (int)at["x"]; y = (int)at["y"]; }
      } else {
        hwnd = ResolveInputWindow(args);
        if (hwnd == IntPtr.Zero) {
          AssertPointNotProtected(x, y);
          hwnd = RootAt(x, y);
        }
        if (hwnd == IntPtr.Zero) throw new AgentException("point_off_window", "point_off_window: this point is not on any window. No input was sent.");
        AssertReachable(hwnd);
        if (Win32Native.IsIconic(hwnd)) WindowIdentity.AssertUsableForInput(hwnd);
        RunBounded(delegate() { start = DescendTo(AutomationElement.FromHandle(hwnd), x, y); }, 3000);
      }

      ScrollPattern scroller = null;
      ScrollPattern stopped = null;
      AutomationElement host = null;
      AutomationElement stoppedHost = null;
      double before = -1;
      double stoppedAt = -1;
      AutomationElement cur = start;
      for (int depth = 0; cur != null && depth < 60; depth++) {
        CheckLive();
        object pat;
        double at;
        if (cur.TryGetCurrentPattern(ScrollPattern.Pattern, out pat)) {
          if (ScrollRoom((ScrollPattern)pat, vertical, forward, out at)) {
            scroller = (ScrollPattern)pat;
            host = cur;
            before = at;
            break;
          }
          if (stopped == null && at >= 0 && (vertical ? ((ScrollPattern)pat).Current.VerticallyScrollable : ((ScrollPattern)pat).Current.HorizontallyScrollable)) {
            stopped = (ScrollPattern)pat;
            stoppedHost = cur;
            stoppedAt = at;
          }
        }
        if (cur.Current.NativeWindowHandle == unchecked((int)hwnd.ToInt64())) break;
        cur = TreeWalker.RawViewWalker.GetParent(cur);
      }
      Dictionary<string, object> receipt = new Dictionary<string, object> { { "ok", true }, { "x", x }, { "y", y } };
      if (scroller == null && stopped != null) {
        receipt["action_sent"] = false;
        receipt["strategy"] = "a11y";
        receipt["moved"] = false;
        receipt["verified"] = true;
        receipt["before"] = Math.Round(stoppedAt, 2);
        receipt["after"] = Math.Round(stoppedAt, 2);
        receipt["note"] = "Nothing moved: this is already at the " + (vertical ? (forward ? "bottom" : "top") : (forward ? "right edge" : "left edge")) + ".";
        return receipt;
      }
      if (scroller != null) {
        ForegroundLease quiet = ForegroundLease.Observe(LeaseWindow(hwnd), WantsRestore(args));
        double after = before;
        try {
          BeginInput();
          Rect bounds = host.Current.BoundingRectangle;
          double view = vertical ? scroller.Current.VerticalViewSize : scroller.Current.HorizontalViewSize;
          double span = vertical ? bounds.Height : bounds.Width;
          bool web = String.Equals(host.Current.FrameworkId, "Chrome", StringComparison.Ordinal);
          bool stepped = false;
          if (!web && amount <= 20) {
            try {
              ScrollAmount step = forward ? ScrollAmount.SmallIncrement : ScrollAmount.SmallDecrement;
              for (int i = 0; i < amount * 3; i++) {
                CheckLive();
                scroller.Scroll(vertical ? ScrollAmount.NoAmount : step, vertical ? step : ScrollAmount.NoAmount);
                stepped = true;
              }
            } catch (InvalidOperationException) {
            } catch (ArgumentException) { }
          }
          if (!stepped) {
            double hidden = view > 0 && view < 100 ? span * 100.0 / view - span : span * 4;
            double delta = Math.Min(100.0 * amount, Math.Max(span * 0.8, 40) * amount) / Math.Max(1, hidden) * 100.0;
            double to = Math.Max(0, Math.Min(100, before + (forward ? delta : -delta)));
            scroller.SetScrollPercent(vertical ? ScrollPattern.NoScroll : to, vertical ? to : ScrollPattern.NoScroll);
          }
          double last = before;
          for (int i = 0; i < 24; i++) {
            after = vertical ? scroller.Current.VerticalScrollPercent : scroller.Current.HorizontalScrollPercent;
            if (!Same(after, before) && Same(after, last)) break;
            last = after;
            Pause(40);
          }
        } finally {
          quiet.SettleFocus();
          quiet.Release();
        }
        quiet.Describe(receipt);
        bool moved = !Same(after, before);
        receipt["action_sent"] = true;
        receipt["strategy"] = "a11y";
        receipt["moved"] = moved;
        receipt["verified"] = moved;
        receipt["before"] = Math.Round(before, 2);
        receipt["after"] = Math.Round(after, 2);
        receipt["unit"] = "percent";
        if (!moved) receipt["note"] = "The app accepted the scroll but its position did not change.";
        return receipt;
      }

      if (Win32Native.IsIconic(hwnd)) WindowIdentity.AssertUsableForInput(hwnd);
      IntPtr target = LeaseWindow(hwnd);
      bool visible = WindowIdentity.BelongsTo(RootAt(x, y), hwnd) && Win32Native.WheelFollowsPointer();
      ForegroundLease lease = visible ? ForegroundLease.Observe(target, WantsRestore(args)) : ForegroundLease.Take(target, WantsRestore(args));
      int[] pictureBefore = null;
      int[] pictureAfter = null;
      try {
        AssertPointReaches(x, y, hwnd);
        WaitForPersonKeys();
        MovePointer(lease, x, y);
        Pause(60);
        pictureBefore = SettledPatch(hwnd, x, y);
        Aim(lease, x, y, hwnd);
        BeginInput();
        uint flag = vertical ? Win32Native.MOUSEEVENTF_WHEEL : Win32Native.MOUSEEVENTF_HWHEEL;
        int notch = vertical ? (forward ? -120 : 120) : (forward ? 120 : -120);
        for (int i = 0; i < amount; i++) {
          CheckLive();
          Win32Native.POINT now;
          if (i > 0 && Win32Native.GetCursorPos(out now) && (now.X != x || now.Y != y)) Aim(lease, x, y, hwnd);
          Win32Native.SendMouse(flag, unchecked((uint)notch));
          Thread.Sleep(8);
        }
        Pause(180);
        pictureAfter = Patch(hwnd, x, y);
      } finally {
        lease.Release();
      }
      lease.Describe(receipt);
      receipt["action_sent"] = true;
      receipt["strategy"] = "wheel";
      if (pictureBefore != null && pictureAfter != null) {
        bool changed = Differences(pictureBefore, pictureAfter) > 120;
        receipt["moved"] = changed;
        receipt["evidence"] = "picture";
        receipt["note"] = changed
          ? "This app does not report its scroll position; the picture under the pointer changed."
          : "Nothing under the pointer changed. It may already be at the end, or this spot may not scroll.";
      } else receipt["note"] = "This app does not report its scroll position. Look to see whether it moved.";
      receipt["verified"] = false;
      receipt["verification_required"] = "observation";
      return receipt;
    }

    private static int Differences(int[] a, int[] b) {
      if (a == null || b == null || a.Length != b.Length) return Int32.MaxValue;
      int count = 0;
      for (int i = 0; i < a.Length; i++) if (a[i] != b[i]) count++;
      return count;
    }

    private static int[] SettledPatch(IntPtr hwnd, int x, int y) {
      int[] last = Patch(hwnd, x, y);
      for (int i = 0; i < 8 && last != null; i++) {
        Pause(40);
        int[] next = Patch(hwnd, x, y);
        if (Differences(next, last) <= 120) return next;
        last = next;
      }
      return null;
    }

    private static int[] Patch(IntPtr hwnd, int x, int y) {
      try {
        Win32Native.RECT frame;
        using (Bitmap bmp = CaptureWindowBitmap(hwnd, out frame)) {
          Rectangle want = Rectangle.Intersect(new Rectangle(x - frame.Left - 200, y - frame.Top - 150, 400, 300), new Rectangle(0, 0, bmp.Width, bmp.Height));
          if (want.Width < 8 || want.Height < 8) return null;
          BitmapData bits = bmp.LockBits(want, ImageLockMode.ReadOnly, PixelFormat.Format32bppArgb);
          try {
            int[] pixels = new int[want.Width * want.Height];
            for (int row = 0; row < want.Height; row++) Marshal.Copy(new IntPtr(bits.Scan0.ToInt64() + (long)row * bits.Stride), pixels, row * want.Width, want.Width);
            return pixels;
          } finally {
            bmp.UnlockBits(bits);
          }
        }
      } catch (AgentException ex) {
        if (ex.Code == "cancelled") throw;
        return null;
      } catch { return null; }
    }

    private static void MovePointer(ForegroundLease lease, int x, int y) {
      if (!Win32Native.SetCursorPos(x, y)) throw new AgentException("cursor_move_failed", "cursor_move_failed: Windows refused the pointer move");
      lease.PointerAt(x, y);
      Win32Native.POINT now;
      if (Win32Native.GetCursorPos(out now) && (now.X != x || now.Y != y)) {
        Win32Native.SetCursorPos(x, y);
        Win32Native.GetCursorPos(out now);
        if (now.X != x || now.Y != y) throw new AgentException("cursor_move_failed", "cursor_move_failed: the pointer did not land on this point, so no button was pressed");
      }
    }

    private static Dictionary<string, object> HandleMouseMove(Dictionary<string, object> args) {
      int x = GetInt(args, "x", 0);
      int y = GetInt(args, "y", 0);
      if (!Win32Native.DesktopAvailable()) throw new AgentException("screen_locked", "The screen is locked or showing a secure prompt, so nothing was sent.");
      CheckLive();
      if (!Win32Native.SetCursorPos(x, y)) throw new AgentException("cursor_move_failed", "cursor_move_failed: Windows refused the pointer move");
      Win32Native.POINT now;
      Win32Native.GetCursorPos(out now);
      ForegroundLease held = HeldLease;
      if (held != null) held.PointerAt(now.X, now.Y);
      return new Dictionary<string, object> { { "ok", true }, { "x", now.X }, { "y", now.Y }, { "verified", now.X == x && now.Y == y } };
    }

    private static Dictionary<string, object> TryPressAt(IntPtr hwnd, int x, int y, bool restore) {
      if (!WindowIdentity.BelongsTo(RootAt(x, y), hwnd)) return null;
      IntPtr root = RootAt(x, y);
      AutomationElement hit = null;
      if (!RunBounded(delegate() { hit = DescendTo(AutomationElement.FromHandle(root), x, y); }, 2500) || hit == null) return null;
      for (int up = 0; up < 3 && hit != null; up++) {
        string role = CleanRole(hit);
        if (role == "Text" || role == "Image" || role == "Group") { hit = TreeWalker.RawViewWalker.GetParent(hit); continue; }
        if (!IsPressable(role) || !hit.Current.IsEnabled) return null;
        string[] order = ClickOrder(role);
        for (int i = 0; i < order.Length; i++) {
          object pat;
          if (!TryPattern(hit, order[i], out pat)) continue;
          string label = hit.Current.Name ?? "";
          Dictionary<string, object> receipt = ActOn(hit, root, order[i], pat, "click", restore);
          receipt["pressed"] = new Dictionary<string, object> { { "role", role }, { "label", label } };
          return receipt;
        }
        return null;
      }
      return null;
    }

    private static Dictionary<string, object> HandleClick(Dictionary<string, object> args) {
      int button = GetInt(args, "button", 0);
      int x = GetInt(args, "x", 0);
      int y = GetInt(args, "y", 0);
      int clicks = Math.Max(1, Math.Min(3, GetInt(args, "clicks", 1)));
      bool restore = WantsRestore(args);
      IntPtr hwnd = ResolveInputWindow(args);
      if (hwnd == IntPtr.Zero) {
        AssertPointNotProtected(x, y);
        IntPtr under = RootAt(x, y);
        if (under != IntPtr.Zero && !WindowIdentity.IsShellSurface(under)) AssertReachable(under);
      } else {
        WindowIdentity.AssertUsableForInput(hwnd);
        if (GetBool(args, "semantic", false) && button == 0 && clicks == 1) {
          Dictionary<string, object> pressed = TryPressAt(hwnd, x, y, restore);
          if (pressed != null) return pressed;
        }
      }
      IntPtr target = LeaseWindow(hwnd);
      EffectProbe probe = hwnd == IntPtr.Zero ? null : new EffectProbe(hwnd);
      ForegroundLease lease = hwnd == IntPtr.Zero ? ForegroundLease.Observe(hwnd, restore) : ForegroundLease.Take(target, restore);
      Dictionary<string, object> receipt = new Dictionary<string, object> { { "ok", true }, { "action_sent", true }, { "strategy", "pointer" }, { "x", x }, { "y", y } };
      string effect = null;
      try {
        AssertPointReaches(x, y, hwnd);
        bool chromium = hwnd != IntPtr.Zero && Win32Native.ClassOf(hwnd).StartsWith("Chrome_WidgetWin", StringComparison.Ordinal);
        lease.AwaitMenu = button == 1 && !chromium;
        lease.PageMenu |= chromium && clicks == 1 && !PageMenuOpen(hwnd);
        WaitForPersonKeys();
        CheckLive();
        MovePointer(lease, x, y);
        Pause(25);
        uint down = button == 1 ? Win32Native.MOUSEEVENTF_RIGHTDOWN : (button == 2 ? Win32Native.MOUSEEVENTF_MIDDLEDOWN : Win32Native.MOUSEEVENTF_LEFTDOWN);
        uint up = button == 1 ? Win32Native.MOUSEEVENTF_RIGHTUP : (button == 2 ? Win32Native.MOUSEEVENTF_MIDDLEUP : Win32Native.MOUSEEVENTF_LEFTUP);
        for (int i = 0; i < clicks; i++) {
          Aim(lease, x, y, hwnd);
          BeginInput();
          Win32Native.SendMouse(down, 0);
          Thread.Sleep(20);
          Win32Native.SendMouse(up, 0);
          if (i + 1 < clicks) Thread.Sleep(40);
        }
        for (int i = 0; i < 4 && effect == null; i++) {
          Thread.Sleep(30);
          if (probe != null) effect = probe.Describe();
        }
      } finally {
        lease.Release();
      }
      lease.Describe(receipt);
      receipt["verified"] = effect != null;
      if (effect != null) receipt["effect"] = effect; else receipt["verification_required"] = "observation";
      return receipt;
    }

    private static Dictionary<string, object> HandleDrag(Dictionary<string, object> args) {
      int fx = GetInt(args, "from_x", 0);
      int fy = GetInt(args, "from_y", 0);
      int tx = GetInt(args, "to_x", 0);
      int ty = GetInt(args, "to_y", 0);
      IntPtr hwnd = ResolveInputWindow(args);
      if (hwnd == IntPtr.Zero) { AssertPointNotProtected(fx, fy); AssertPointNotProtected(tx, ty); }
      ForegroundLease lease = hwnd == IntPtr.Zero ? ForegroundLease.Observe(hwnd, WantsRestore(args)) : ForegroundLease.Take(LeaseWindow(hwnd), WantsRestore(args));
      Dictionary<string, object> receipt = new Dictionary<string, object> { { "ok", true }, { "action_sent", true }, { "strategy", "pointer" } };
      bool disturbed = false;
      try {
        AssertPointReaches(fx, fy, hwnd);
        AssertPointReaches(tx, ty, hwnd);
        WaitForPersonKeys();
        MovePointer(lease, tx, ty);
        MovePointer(lease, fx, fy);
        Pause(50);
        Aim(lease, fx, fy, hwnd);
        BeginInput();
        Win32Native.SendMouse(Win32Native.MOUSEEVENTF_LEFTDOWN, 0);
        try {
          Pause(60);
          double distance = Math.Sqrt(Math.Pow(tx - fx, 2) + Math.Pow(ty - fy, 2));
          int steps = Math.Max(8, Math.Min(60, (int)(distance / 12)));
          int lx = fx, ly = fy;
          for (int i = 1; i <= steps; i++) {
            CheckLive();
            Win32Native.POINT now;
            if (Win32Native.GetCursorPos(out now) && (Math.Abs(now.X - lx) > 3 || Math.Abs(now.Y - ly) > 3)) disturbed = true;
            lx = fx + (int)Math.Round((tx - fx) * (double)i / steps);
            ly = fy + (int)Math.Round((ty - fy) * (double)i / steps);
            Win32Native.SetCursorPos(lx, ly);
            Win32Native.SendMouse(Win32Native.MOUSEEVENTF_MOVE, 0);
            lease.PointerAt(lx, ly);
            Thread.Sleep(10);
          }
          Pause(60);
          Win32Native.SetCursorPos(tx, ty);
          lease.PointerAt(tx, ty);
          Pause(20);
        } finally {
          Win32Native.LiftLeft();
          Thread.Sleep(40);
        }
      } finally {
        lease.Release();
      }
      lease.Describe(receipt);
      receipt["verified"] = false;
      receipt["verification_required"] = "observation";
      if (disturbed) receipt["note"] = "The mouse was moved by someone else during this drag. Look at the result before going on.";
      return receipt;
    }

    private static Dictionary<string, object> HandleMouseDown(Dictionary<string, object> args) {
      int? x = GetNullableInt(args, "x");
      int? y = GetNullableInt(args, "y");
      Win32Native.POINT at;
      Win32Native.GetCursorPos(out at);
      if (x.HasValue && y.HasValue) { at.X = x.Value; at.Y = y.Value; }
      IntPtr hwnd = ResolveInputWindow(args);
      if (HeldLease != null) { HeldLease.Release(); HeldLease = null; }
      ForegroundLease lease = hwnd == IntPtr.Zero ? ForegroundLease.Observe(hwnd, WantsRestore(args)) : ForegroundLease.Take(LeaseWindow(hwnd), WantsRestore(args));
      bool pressed = false;
      try {
        AssertPointReaches(at.X, at.Y, hwnd);
        if (x.HasValue && y.HasValue) MovePointer(lease, at.X, at.Y);
        if (x.HasValue && y.HasValue) Aim(lease, at.X, at.Y, hwnd);
        BeginInput();
        Win32Native.SendMouse(Win32Native.MOUSEEVENTF_LEFTDOWN, 0);
        pressed = true;
      } finally {
        if (pressed) HeldLease = lease; else lease.Release();
      }
      Dictionary<string, object> receipt = new Dictionary<string, object> { { "ok", true }, { "action_sent", true } };
      lease.Describe(receipt);
      return receipt;
    }

    private static Dictionary<string, object> HandleMouseUp(Dictionary<string, object> args) {
      int button = GetInt(args, "button", 0);
      uint upFlag = button == 1 ? Win32Native.MOUSEEVENTF_RIGHTUP : (button == 2 ? Win32Native.MOUSEEVENTF_MIDDLEUP : Win32Native.MOUSEEVENTF_LEFTUP);
      if (Current != null) Current.InputStarted = true;
      Win32Native.SendMouse(upFlag, 0);
      Dictionary<string, object> receipt = new Dictionary<string, object> { { "ok", true }, { "action_sent", true } };
      if (HeldLease != null) {
        Win32Native.POINT now;
        if (Win32Native.GetCursorPos(out now)) HeldLease.PointerAt(now.X, now.Y);
        Thread.Sleep(40);
        HeldLease.Release();
        HeldLease.Describe(receipt);
        HeldLease = null;
      }
      return receipt;
    }

    private static bool PlainKey(char c, IntPtr layout, out ushort vk, out bool shift) {
      vk = 0;
      shift = false;
      int lang = (int)(layout.ToInt64() & 0x3FF);
      if (lang == 0x04 || lang == 0x11 || lang == 0x12) return false;
      if (Char.IsLetter(c) && (Win32Native.GetKeyState(0x14) & 1) != 0) return false;
      short scan = Win32Native.VkKeyScanEx(c, layout);
      if (scan == -1 || ((scan >> 8) & 0xFE) != 0) return false;
      vk = (ushort)(scan & 0xFF);
      shift = ((scan >> 8) & 1) != 0;
      return (Win32Native.MapVirtualKeyEx(vk, 2, layout) & 0x80000000) == 0;
    }

    private const int TypingBurst = 6;

    private static bool ReadFocus(out int[] id, out string role, out string label) {
      int[] foundId = null;
      string foundRole = null;
      string foundLabel = "";
      bool finished = RunBounded(delegate() {
        AutomationElement now = FocusedElementOrNull();
        try {
          if (now == null) return;
          int[] nowId = now.GetRuntimeId();
          foundLabel = now.Current.Name ?? "";
          foundRole = CleanRole(now);
          foundId = nowId;
        } catch (ElementNotAvailableException) { }
      }, 1500);
      id = finished ? foundId : null;
      role = finished ? foundRole : null;
      label = foundLabel;
      return finished && foundId != null;
    }

    private static bool LettersPress() {
      Win32Native.GUITHREADINFO info = new Win32Native.GUITHREADINFO();
      info.cbSize = Marshal.SizeOf(typeof(Win32Native.GUITHREADINFO));
      return !Win32Native.GetGUIThreadInfo(0, ref info) || info.hwndFocus == IntPtr.Zero || Win32Native.ClassOf(info.hwndFocus) != "Windows.UI.Core.CoreWindow";
    }

    private static void AssertKeysLandInText(bool readable, char next, int sent, int total) {
      int[] id;
      string role, label;
      if (!ReadFocus(out id, out role, out label)) {
        if (!readable) return;
        throw new AgentException("input_interrupted", "The app did not say where the keyboard focus went after " + sent + " of " + total + " characters, so typing stopped there. Read the field before going on; do not retype it all.");
      }
      bool presses = next == ' ' || next == '\r' || next == '\n';
      if ((IsPressable(role) && (presses || LettersPress())) || (presses && (role == "ListItem" || role == "TreeItem"))) {
        throw new AgentException("input_interrupted", "Focus moved to " + (label.Length > 0 ? "\"" + label + "\"" : "a button") + " after " + sent + " of " + total + " characters, so typing stopped before pressing it. Press it with its own call if that is what you want.");
      }
    }

    private static void TypeKeys(string text, IntPtr hwnd, bool newlinesAsReturn) {
      int[] focus = null;
      string focusRole, focusLabel;
      bool readable = text.Length > 1 && text.IndexOfAny(new char[] { '\t', '\r', '\n' }) >= 0 && ReadFocus(out focus, out focusRole, out focusLabel);
      bool keepsTabs = false;
      bool mayHaveMoved = false;
      bool submitted = false;
      IntPtr front = Win32Native.GetForegroundWindow();
      uint ignored;
      IntPtr layout = Win32Native.GetKeyboardLayout(Win32Native.GetWindowThreadProcessId(front, out ignored));
      int burst = 0;
      IntPtr allowed = IntPtr.Zero;
      for (int i = 0; i < text.Length; i++) {
        CheckLive();
        IntPtr now = Win32Native.GetForegroundWindow();
        if (now != allowed && hwnd != IntPtr.Zero && !WindowIdentity.BelongsTo(now, hwnd)) {
          throw new AgentException("input_interrupted", "Another window came to the front after " + i + " of " + text.Length + " characters, so typing stopped there. Read the field before going on; do not retype it all.");
        }
        if (now != allowed) {
          if (IsProtectedHwnd(now)) throw new AgentException("protected_application", "The Computer Use controls belong to the user and cannot be operated by this plugin.");
          if (allowed != IntPtr.Zero) mayHaveMoved = true;
          allowed = now;
        }
        char c = text[i];
        if ((mayHaveMoved && c != '\t') || (submitted && c == ' ')) {
          IntPtr answered;
          if (!Ask(now, 0, IntPtr.Zero, IntPtr.Zero, 1500, out answered)) throw new AgentException("input_interrupted", "The app stopped answering after " + i + " of " + text.Length + " characters, so typing stopped there. Read the field before going on; do not retype it all.");
          AssertKeysLandInText(readable, c, i, text.Length);
          mayHaveMoved = false;
        }
        BeginInput();
        if (c == '\r' && i + 1 < text.Length && text[i + 1] == '\n') continue;
        if (c == '\r' || c == '\n') {
          Win32Native.SendVk(Win32Native.VK_RETURN, new ushort[0], layout);
          mayHaveMoved = true;
          submitted = true;
          Thread.Sleep(15);
        } else if (c == '\t') {
          Win32Native.SendVk(Win32Native.VK_TAB, new ushort[0], layout);
          mayHaveMoved = true;
          Thread.Sleep(15);
          for (int wait = 0; readable && !keepsTabs && i + 1 < text.Length; wait++) {
            int[] moved;
            string movedRole, movedLabel;
            if (ReadFocus(out moved, out movedRole, out movedLabel) && !IntArraysEqual(moved, focus)) { focus = moved; break; }
            if (wait >= 10) { keepsTabs = true; break; }
            Pause(25);
          }
        } else {
          ushort vk;
          bool shift;
          if (PlainKey(c, layout, out vk, out shift)) {
            Win32Native.SendVk(vk, shift ? new ushort[] { 0x10 } : new ushort[0], layout);
          } else {
            string unit = Char.IsHighSurrogate(c) && i + 1 < text.Length ? text.Substring(i, 2) : text.Substring(i, 1);
            Win32Native.SendUnicode(unit);
            i += unit.Length - 1;
          }
          if (++burst % TypingBurst == 0) Thread.Sleep(12);
        }
        if (Current != null) Current.CharsSent = i + 1;
      }
    }

    private static bool InsertedExactly(string before, string after, string text) {
      if (before == null || after == null) return false;
      string b = FoldNewlines(before).Replace('\u00A0', ' ');
      string a = FoldNewlines(after).Replace('\u00A0', ' ');
      string t = FoldNewlines(text).Replace('\u00A0', ' ');
      if (t.Length == 0) return true;
      int at = a.IndexOf(t, StringComparison.Ordinal);
      for (int tries = 0; at >= 0 && tries < 2000; tries++) {
        int tail = a.Length - at - t.Length;
        if (at + tail <= b.Length && String.CompareOrdinal(a, 0, b, 0, at) == 0 && String.CompareOrdinal(a, at + t.Length, b, b.Length - tail, tail) == 0) return true;
        at = a.IndexOf(t, at + 1, StringComparison.Ordinal);
      }
      return false;
    }

    private static IntPtr EditHandle(AutomationElement el) {
      if (el == null) return IntPtr.Zero;
      IntPtr handle = new IntPtr(el.Current.NativeWindowHandle);
      return handle != IntPtr.Zero && IsEditClass(Win32Native.ClassOf(handle)) ? handle : IntPtr.Zero;
    }

    private static bool TakesWholeText(IntPtr edit, string text) {
      if (text.IndexOf('\n') < 0 && text.IndexOf('\r') < 0 && text.IndexOf('\t') < 0) return true;
      return (Win32Native.GetWindowLong(edit, Win32Native.GWL_STYLE) & Win32Native.ES_MULTILINE) != 0;
    }

    private static Dictionary<string, object> HandleType(Dictionary<string, object> args) {
      string text = GetString(args, "text") ?? "";
      if (GetBool(args, "press_enter", false)) text += "\n";
      Dictionary<string, object> target = GetDict(args, "target");
      IntPtr hwnd;
      AutomationElement el = null;
      if (target != null) el = ResolveElementStrict(target, true, out hwnd);
      else hwnd = ResolveInputWindow(args);
      if (hwnd == IntPtr.Zero) AssertForegroundNotProtected();
      if (text.Length == 0) return new Dictionary<string, object> { { "ok", true }, { "chars", 0 }, { "action_sent", false }, { "verified", true } };

      IntPtr edit = EditHandle(el);
      bool pressesEnter = GetBool(args, "press_enter", false);
      if (edit != IntPtr.Zero && !pressesEnter && TakesWholeText(edit, text)) {
        Dictionary<string, object> quiet = InsertIntoEdit(edit, text);
        quiet["action_sent"] = true;
        quiet["pointer_moved"] = false;
        quiet["foreground_taken"] = false;
        SetPoint(quiet, el);
        return quiet;
      }

      bool restore = WantsRestore(args);
      IntPtr window = LeaseWindow(hwnd);
      ForegroundLease lease = hwnd == IntPtr.Zero ? ForegroundLease.Observe(hwnd, restore) : ForegroundLease.Take(window, restore);
      Dictionary<string, object> receipt = null;
      try {
        if (el != null) {
          FocusForInput(el);
        } else {
          for (int i = 0; i < 10 && el == null; i++) {
            el = FocusedElementOrNull();
            if (el != null && hwnd != IntPtr.Zero && !FocusIn(el, hwnd)) el = null;
            if (el == null) Pause(30);
          }
          if (el == null && hwnd != IntPtr.Zero) {
            throw new AgentException("text_focus_unconfirmed", "text_focus_unconfirmed: no control in this app has keyboard focus, so nothing was typed. Click a field or pass its element as target.");
          }
        }
        edit = EditHandle(el);
        string focusRole = el == null ? "" : CleanRole(el);
        bool onlyReturn = text.Trim('\t', '\r', '\n').Length == 0;
        if (text.Trim('\t').Length > 0 && ((IsPressable(focusRole) && (onlyReturn || text.IndexOf(' ') >= 0 || LettersPress())) || (text[0] == ' ' && (focusRole == "ListItem" || focusRole == "TreeItem" || focusRole == "DataItem")))) {
          throw new AgentException("not_a_text_field", "not_a_text_field: the control with keyboard focus is a " + focusRole + ", and typing could press it, so nothing was typed. Click a text field first. If the app has none, send single keys with key; to press this control, use its own call.");
        }
        lease.ClosesEdit = pressesEnter;
        if (edit != IntPtr.Zero && !pressesEnter && TakesWholeText(edit, text)) {
          receipt = InsertIntoEdit(edit, text);
          receipt["action_sent"] = true;
        } else {
          bool secret = false;
          try { secret = el != null && el.Current.IsPassword; } catch { }
          string before = secret ? null : ReadControlText(el, 200000);
          bool verified = false;
          string expected = pressesEnter ? text.Substring(0, text.Length - 1) : text;
          WaitForPersonKeys();
          if (edit != IntPtr.Zero && expected.Length > 0 && TakesWholeText(edit, expected)) {
            receipt = InsertIntoEdit(edit, expected);
            receipt["action_sent"] = true;
            verified = Equals(receipt["verified"], true);
            if (!verified) throw new AgentException("input_interrupted", "The text does not read back as typed, so Enter was not pressed. Read the field before going on; do not retype it.");
            TypeKeys("\n", hwnd, true);
            before = null;
          } else {
            TypeKeys(text, hwnd, true);
            receipt = new Dictionary<string, object> { { "ok", true }, { "action_sent", true }, { "chars", text.Length }, { "strategy", "keys" } };
          }
          if (before == null) {
            IntPtr answered;
            Pause(60);
            Ask(Win32Native.GetForegroundWindow(), 0, IntPtr.Zero, IntPtr.Zero, 1500, out answered);
            Pause(60);
          }
          string last = null;
          DateTime settleBy = DateTime.UtcNow.AddMilliseconds(6000);
          for (int still = 0; before != null && still < 12 && DateTime.UtcNow < settleBy; still++) {
            Pause(40);
            string held = ReadControlText(el, 200000);
            if (InsertedExactly(before, held, expected) || (pressesEnter && InsertedExactly(before, held, text))) { verified = true; break; }
            if (!String.Equals(held, last, StringComparison.Ordinal)) still = 0;
            last = held;
          }
          receipt["verified"] = verified;
          if (secret) receipt["note"] = "This is a password field, so what it holds was not read back.";
          else if (!verified) receipt["note"] = before == null
            ? "This control's text cannot be read back. Look before typing again."
            : "The field does not read back exactly as typed; the app may have changed or completed the text. Read it before typing again.";
        }
      } finally {
        lease.Release();
      }
      lease.Describe(receipt);
      if (el != null) SetPoint(receipt, el);
      if (!Equals(receipt["verified"], true)) receipt["verification_required"] = "observation";
      return receipt;
    }

    private static bool FocusIn(AutomationElement el, IntPtr hwnd) {
      try {
        AutomationElement cur = el;
        for (int depth = 0; cur != null && depth < 80; depth++) {
          int handle = cur.Current.NativeWindowHandle;
          if (handle != 0) return WindowIdentity.BelongsTo(new IntPtr(handle), hwnd);
          cur = TreeWalker.RawViewWalker.GetParent(cur);
        }
      } catch { }
      return false;
    }

    private static Dictionary<string, object> HandleKey(Dictionary<string, object> args) {
      int vk = GetInt(args, "vk", 0);
      string symbol = GetString(args, "char");
      int[] rawMods = GetIntArray(args, "mods") ?? new int[0];
      int repeat = Math.Max(1, Math.Min(100, GetInt(args, "repeat", 1)));
      Dictionary<string, object> target = GetDict(args, "target");
      IntPtr hwnd;
      AutomationElement el = null;
      if (target != null) el = ResolveElementStrict(target, true, out hwnd);
      else hwnd = ResolveInputWindow(args);
      if (hwnd == IntPtr.Zero) AssertForegroundNotProtected();

      if (el != null && vk == 0x41 && rawMods.Length == 1 && rawMods[0] == 0x11 && EditHandle(el) != IntPtr.Zero) {
        IntPtr edit = EditHandle(el);
        IntPtr ignored;
        BeginInput();
        Ask(edit, Win32Native.EM_SETSEL, IntPtr.Zero, new IntPtr(-1), 2000, out ignored);
        int s, e;
        string held = WindowTextOf(edit);
        bool all = EditSelection(edit, out s, out e) && s == 0 && held != null && (e >= FoldNewlines(held).Length || e == 65535);
        return new Dictionary<string, object> { { "ok", true }, { "action_sent", true }, { "strategy", "edit-select" }, { "verified", all }, { "pointer_moved", false }, { "foreground_taken", false } };
      }

      ForegroundLease lease = hwnd == IntPtr.Zero ? ForegroundLease.Observe(hwnd, WantsRestore(args)) : ForegroundLease.Take(LeaseWindow(hwnd), WantsRestore(args));
      Dictionary<string, object> receipt = new Dictionary<string, object> { { "ok", true }, { "action_sent", true }, { "strategy", "keys" } };
      EffectProbe probe = hwnd == IntPtr.Zero ? null : new EffectProbe(hwnd);
      string effect = null;
      try {
        if (el != null) FocusForInput(el);
        WaitForPersonKeys();
        uint pid;
        IntPtr layout = Win32Native.GetKeyboardLayout(Win32Native.GetWindowThreadProcessId(Win32Native.GetForegroundWindow(), out pid));
        List<ushort> mods = new List<ushort>();
        for (int i = 0; i < rawMods.Length; i++) mods.Add((ushort)rawMods[i]);
        if (vk == 0 && !String.IsNullOrEmpty(symbol)) {
          short scan = Win32Native.VkKeyScanEx(symbol[0], layout);
          if (scan == -1) {
            if (mods.Count > 0) throw new AgentException("bad_args", "The keyboard layout of this app has no key for \"" + symbol + "\". Nothing was sent.");
          } else {
            vk = scan & 0xFF;
            int state = (scan >> 8) & 7;
            if ((state & 1) != 0 && !mods.Contains(0x10)) mods.Add(0x10);
            if ((state & 2) != 0 && !mods.Contains(0x11)) mods.Add(0x11);
            if ((state & 4) != 0 && !mods.Contains(0x12)) mods.Add(0x12);
          }
        }
        AssertForegroundNotProtected();
        lease.AwaitEdit = vk == 0x71 && mods.Count == 0;
        lease.AwaitMenu = vk == 0x5D || (vk == 0x79 && mods.Count == 1 && mods[0] == 0x10);
        lease.ClosesEdit = vk == 0x0D || vk == 0x1B;
        BeginInput();
        for (int i = 0; i < repeat; i++) {
          CheckLive();
          if (hwnd != IntPtr.Zero && !WindowIdentity.BelongsTo(Win32Native.GetForegroundWindow(), hwnd)) {
            if (i == 0) throw new AgentException("input_interrupted", "Another window came to the front, so the key was not pressed.");
            receipt["note"] = "Another window came to the front after " + i + " of " + repeat + " presses, so it stopped there.";
            break;
          }
          if (vk == 0) Win32Native.SendUnicode(symbol); else Win32Native.SendVk((ushort)vk, mods.ToArray(), layout);
          if (i + 1 < repeat) Thread.Sleep(12);
        }
        for (int i = 0; i < 3 && effect == null; i++) {
          Thread.Sleep(30);
          if (probe != null) effect = probe.Describe();
        }
      } finally {
        lease.Release();
      }
      lease.Describe(receipt);
      receipt["verified"] = effect != null;
      if (effect != null) receipt["effect"] = effect; else receipt["verification_required"] = "observation";
      return receipt;
    }

    private static Dictionary<string, object> HandleHoldKey(Dictionary<string, object> args) {
      int[] keys = GetIntArray(args, "keys") ?? new int[0];
      int durationMs = Math.Max(50, Math.Min(30000, GetInt(args, "duration_ms", 1000)));
      IntPtr hwnd = ResolveInputWindow(args);
      if (hwnd == IntPtr.Zero) AssertForegroundNotProtected();
      ForegroundLease lease = hwnd == IntPtr.Zero ? ForegroundLease.Observe(hwnd, WantsRestore(args)) : ForegroundLease.Take(LeaseWindow(hwnd), WantsRestore(args));
      int pressed = 0;
      bool interrupted = false;
      try {
        WaitForPersonKeys();
        AssertForegroundNotProtected();
        BeginInput();
        for (int i = 0; i < keys.Length; i++) {
          Win32Native.SendKey((ushort)keys[i], Win32Native.IsExtended((ushort)keys[i]) ? Win32Native.KEYEVENTF_EXTENDEDKEY : 0);
          pressed++;
        }
        DateTime until = DateTime.UtcNow.AddMilliseconds(durationMs);
        while (DateTime.UtcNow < until) {
          Pause(Math.Min(50, Math.Max(1, (int)(until - DateTime.UtcNow).TotalMilliseconds)));
          if (hwnd != IntPtr.Zero && !WindowIdentity.BelongsTo(Win32Native.GetForegroundWindow(), hwnd)) { interrupted = true; break; }
        }
      } finally {
        for (int i = pressed - 1; i >= 0; i--) {
          try { Win32Native.SendKey((ushort)keys[i], Win32Native.KEYEVENTF_KEYUP | (Win32Native.IsExtended((ushort)keys[i]) ? Win32Native.KEYEVENTF_EXTENDEDKEY : 0)); } catch { }
        }
        lease.Release();
      }
      Dictionary<string, object> receipt = new Dictionary<string, object> { { "ok", true }, { "action_sent", true }, { "verified", false }, { "verification_required", "observation" } };
      if (interrupted) receipt["note"] = "Another window came to the front, so the keys were released early.";
      lease.Describe(receipt);
      return receipt;
    }

    private static Dictionary<string, object> HandleInputOwner(Dictionary<string, object> args) {
      string kind = GetString(args, "kind");
      IntPtr bound = GetDict(args, "app_ref") != null || GetNullableLong(args, "window_id").HasValue ? ResolveInputWindow(args) : IntPtr.Zero;
      IntPtr hwnd = IntPtr.Zero;
      if (String.Equals(kind, "keyboard", StringComparison.Ordinal)) {
        hwnd = bound != IntPtr.Zero ? bound : Win32Native.GetForegroundWindow();
      } else if (String.Equals(kind, "pointer", StringComparison.Ordinal)) {
        Win32Native.POINT pt = new Win32Native.POINT();
        Dictionary<string, object> point = GetDict(args, "point");
        if (point != null) {
          pt.X = GetInt(point, "x", 0);
          pt.Y = GetInt(point, "y", 0);
        } else {
          Win32Native.GetCursorPos(out pt);
        }
        hwnd = bound != IntPtr.Zero ? bound : RootAt(pt.X, pt.Y);
      } else {
        throw new AgentException("bad_args", "input_owner kind must be \"keyboard\" or \"pointer\"");
      }
      return new Dictionary<string, object> { { "window", DescribeOwnerHwnd(hwnd) } };
    }

    private static Dictionary<string, object> HandleFocusedControl(Dictionary<string, object> args) {
      IntPtr hwnd = GetDict(args, "app_ref") != null || GetNullableLong(args, "window_id").HasValue ? ResolveInputWindow(args) : IntPtr.Zero;
      if (hwnd != IntPtr.Zero) AssertNotProtectedHwnd(hwnd);
      ForegroundLease lease = null;
      if (hwnd != IntPtr.Zero && !WindowIdentity.BelongsTo(Win32Native.GetForegroundWindow(), hwnd)) lease = ForegroundLease.Take(LeaseWindow(hwnd), true);
      try {
        AutomationElement el = null;
        for (int i = 0; i < 12 && el == null; i++) {
          try { el = AutomationElement.FocusedElement; }
          catch (Exception ex) {
            if (i == 11) throw new AgentException("focused_control_unknown", "focused_control_unknown: " + ex.Message);
          }
          if (el != null && hwnd != IntPtr.Zero && !FocusIn(el, hwnd)) el = null;
          if (el == null) Pause(30);
        }
        if (el == null) {
          if (hwnd != IntPtr.Zero) throw new AgentException("focused_control_unknown", "focused_control_unknown: no control in this app reports keyboard focus");
          return new Dictionary<string, object> { { "control", null } };
        }
        string label = el.Current.Name ?? "";
        string role = CleanRole(el);
        string inner = "";
        if (IsPressable(role)) {
          AutomationElementCollection texts = el.FindAll(TreeScope.Descendants, new PropertyCondition(AutomationElement.ControlTypeProperty, ControlType.Text));
          for (int i = 0; i < texts.Count && inner.Length < 200; i++) inner = (inner + " " + (texts[i].Current.Name ?? "")).Trim();
        }
        return new Dictionary<string, object> {
          {
            "control",
            new Dictionary<string, object> {
              { "role", role },
              { "label", label.Length > 0 ? label : inner },
              { "description", ((el.Current.HelpText ?? "") + (label.Length > 0 && inner.Length > 0 && inner != label ? " " + inner : "")).Trim() },
              { "pid", el.Current.ProcessId }
            }
          }
        };
      } finally {
        if (lease != null) lease.Release();
      }
    }

    private static Dictionary<string, object> HandleReleaseInput(Dictionary<string, object> args) {
      string[] buttons = GetStringArray(args, "buttons");
      int[] keys = GetIntArray(args, "keys") ?? new int[0];
      Exception failure = null;
      if (buttons != null) {
        for (int i = 0; i < buttons.Length; i++) {
          string b = buttons[i];
          uint flag = b == "RIGHT" ? Win32Native.MOUSEEVENTF_RIGHTUP : (b == "MIDDLE" ? Win32Native.MOUSEEVENTF_MIDDLEUP : Win32Native.MOUSEEVENTF_LEFTUP);
          try { Win32Native.SendMouse(flag, 0); } catch (Exception ex) { failure = ex; }
        }
      }
      for (int i = keys.Length - 1; i >= 0; i--) {
        try { Win32Native.SendKey((ushort)keys[i], Win32Native.KEYEVENTF_KEYUP); } catch (Exception ex) { failure = ex; }
      }
      ForegroundLease held = HeldLease;
      HeldLease = null;
      if (held != null) held.Release();
      if (failure != null) throw new AgentException("agent_error", "Not everything that was held could be released: " + failure.Message);
      return new Dictionary<string, object> { { "ok", true } };
    }

    private static string FoldTitle(string title) {
      string s = title ?? "";
      int tab = s.IndexOf('\t');
      if (tab >= 0) s = s.Substring(0, tab);
      StringBuilder key = new StringBuilder(s.Replace("...", "\u2026"));
      for (int i = 0; i < key.Length; i++) {
        if (key[i] >= 'A' && key[i] <= 'Z') key[i] = (char)(key[i] + 32);
      }
      while (key.Length > 0 && (key[key.Length - 1] == '\u2026' || key[key.Length - 1] == ' ')) key.Length--;
      return key.ToString();
    }

    private static string PlainMenuTitle(string raw) {
      string s = raw ?? "";
      int tab = s.IndexOf('\t');
      if (tab >= 0) s = s.Substring(0, tab);
      return s.Replace("&&", "\u0001").Replace("&", "").Replace('\u0001', '&').Trim();
    }

    private static string WithoutShortcut(string title) {
      return System.Text.RegularExpressions.Regex.Replace(title ?? "", @"( ((Ctrl|Alt|Shift|Windows|Win)\+)+\S+)( (((Ctrl|Alt|Shift|Windows|Win)\+)*\S+))?$| F[1-9][0-9]?$", "", System.Text.RegularExpressions.RegexOptions.CultureInvariant);
    }

    private static int PickTitle(List<string> titles, string wanted, List<string> pressed) {
      int exact = -1, close = -1, exactCount = 0, closeCount = 0;
      string key = FoldTitle(wanted);
      for (int i = 0; i < titles.Count; i++) {
        if (String.Equals(titles[i], wanted, StringComparison.Ordinal)) { exact = i; exactCount++; }
        else if (key.Length > 0 && String.Equals(FoldTitle(titles[i]), key, StringComparison.Ordinal)) { close = i; closeCount++; }
      }
      if (exactCount == 0 && closeCount == 0 && key.Length > 0) {
        for (int i = 0; i < titles.Count; i++) {
          string plain = WithoutShortcut(titles[i]);
          if (plain != titles[i] && String.Equals(FoldTitle(plain), key, StringComparison.Ordinal)) { close = i; closeCount++; }
        }
      }
      int count = exactCount > 0 ? exactCount : closeCount;
      if (count > 1) throw new AgentException("menu_item_ambiguous", "menu_item_ambiguous: more than one " + wanted + " under " + String.Join(" \u25B8 ", pressed.ToArray()));
      return exactCount > 0 ? exact : close;
    }

    private static AgentException MenuMissing(string wanted, List<string> pressed, List<string> titles) {
      List<string> shown = new List<string>();
      for (int i = 0; i < titles.Count && shown.Count < 20; i++) if (titles[i].Length > 0 && !shown.Contains(titles[i])) shown.Add(titles[i]);
      return new AgentException("menu_item_not_found", "menu_item_not_found: " + wanted + " under " + (pressed.Count > 0 ? String.Join(" \u25B8 ", pressed.ToArray()) : "the menu bar")
        + (shown.Count > 0 ? "; available: " + String.Join(", ", shown.ToArray()) : "") + "; use the exact observed title");
    }

    private static bool ReadMenuItem(IntPtr menu, int at, out string title, out Win32Native.MENUITEMINFO info) {
      title = "";
      info = new Win32Native.MENUITEMINFO();
      info.cbSize = Marshal.SizeOf(typeof(Win32Native.MENUITEMINFO));
      info.fMask = Win32Native.MIIM_STATE | Win32Native.MIIM_ID | Win32Native.MIIM_SUBMENU | Win32Native.MIIM_STRING | Win32Native.MIIM_FTYPE;
      IntPtr buffer = Marshal.AllocHGlobal(1024);
      try {
        Marshal.WriteInt16(buffer, 0);
        info.dwTypeData = buffer;
        info.cch = 510;
        if (!Win32Native.GetMenuItemInfo(menu, (uint)at, true, ref info)) return false;
        title = PlainMenuTitle(Marshal.PtrToStringUni(buffer) ?? "");
        return true;
      } finally {
        Marshal.FreeHGlobal(buffer);
      }
    }

    private static List<string> MenuTitles(IntPtr menu) {
      List<string> titles = new List<string>();
      int count = Win32Native.GetMenuItemCount(menu);
      for (int i = 0; i < count; i++) {
        string title;
        Win32Native.MENUITEMINFO info;
        titles.Add(ReadMenuItem(menu, i, out title, out info) ? title : "");
      }
      return titles;
    }

    private static Dictionary<string, object> InvokeClassicMenu(IntPtr hwnd, IntPtr bar, string[] path, bool restore) {
      List<string> pressed = new List<string>();
      IntPtr menu = bar;
      IntPtr ignored;
      Ask(hwnd, Win32Native.WM_INITMENU, bar, IntPtr.Zero, 1500, out ignored);
      Win32Native.MENUITEMINFO info = new Win32Native.MENUITEMINFO();
      int at = -1;
      for (int level = 0; level < path.Length; level++) {
        CheckLive();
        List<string> titles = MenuTitles(menu);
        at = PickTitle(titles, path[level], pressed);
        if (at < 0 && titles.Count > 0 && titles.TrueForAll(delegate(string t) { return t.Length == 0; })) {
          throw new AgentException("menu_item_not_found", "menu_item_not_found: this app draws its own menus, so Windows cannot read the titles under " + String.Join(" \u25B8 ", pressed.ToArray()) + ". Open the menu by clicking it and choose from a screenshot. Nothing was chosen.");
        }
        if (at < 0) throw MenuMissing(path[level], pressed, titles);
        string title;
        if (!ReadMenuItem(menu, at, out title, out info)) throw MenuMissing(path[level], pressed, titles);
        if ((info.fState & Win32Native.MFS_DISABLED) != 0) throw new AgentException("menu_item_disabled", "menu_item_disabled: " + title + " is disabled");
        pressed.Add(title);
        if (level + 1 < path.Length) {
          if (info.hSubMenu == IntPtr.Zero) throw MenuMissing(path[level + 1], pressed, new List<string>());
          Ask(hwnd, Win32Native.WM_INITMENUPOPUP, info.hSubMenu, new IntPtr(at), 1500, out ignored);
          menu = info.hSubMenu;
        }
      }
      if (info.hSubMenu != IntPtr.Zero) throw new AgentException("menu_item_not_found", "menu_item_not_found: " + pressed[pressed.Count - 1] + " is a submenu, not a command; available: " + String.Join(", ", MenuTitles(info.hSubMenu).ToArray()));
      uint stateBefore = info.fState;
      EffectProbe probe = new EffectProbe(hwnd);
      ForegroundLease lease = ForegroundLease.Observe(hwnd, restore);
      string effect = null;
      try {
        BeginInput();
        if (!Win32Native.PostMessage(hwnd, Win32Native.WM_COMMAND, new IntPtr((int)(info.wID & 0xFFFF)), IntPtr.Zero)) throw new AgentException("menu_failed", "Windows did not deliver this menu command.");
        for (int i = 0; i < 12 && effect == null; i++) {
          Pause(40);
          effect = probe.Describe();
          string title;
          Win32Native.MENUITEMINFO now;
          if (effect == null && Win32Native.IsWindow(hwnd) && ReadMenuItem(menu, at, out title, out now) && now.fState != stateBefore) effect = "state_changed";
        }
      } finally {
        lease.SettleFocus();
        lease.Release();
      }
      return MenuReceipt(pressed, "menu_command", effect, lease);
    }

    private static Dictionary<string, object> MenuReceipt(List<string> pressed, string strategy, string effect, ForegroundLease lease) {
      Dictionary<string, object> receipt = new Dictionary<string, object> { { "ok", true }, { "action_sent", true }, { "strategy", strategy }, { "menu", pressed.ToArray() } };
      lease.Describe(receipt);
      receipt["delivery"] = lease.Taken ? "foreground" : "background";
      receipt["verified"] = effect != null;
      if (effect != null) receipt["effect"] = effect;
      else {
        receipt["verification_required"] = "observation";
        receipt["note"] = "The menu command was sent, but nothing about the app's windows changed that could be read. Look before repeating it.";
      }
      return receipt;
    }


    private static void CollectMenuItems(AutomationElement root, bool bars, List<AutomationElement> items, List<string> titles) {
      List<Condition> kinds = new List<Condition>();
      kinds.Add(new PropertyCondition(AutomationElement.ControlTypeProperty, ControlType.MenuItem));
      if (!bars) {
        kinds.Add(new PropertyCondition(AutomationElement.ControlTypeProperty, ControlType.Button));
        kinds.Add(new PropertyCondition(AutomationElement.ControlTypeProperty, ControlType.SplitButton));
        kinds.Add(new PropertyCondition(AutomationElement.ControlTypeProperty, ControlType.CheckBox));
        kinds.Add(new PropertyCondition(AutomationElement.ControlTypeProperty, ControlType.RadioButton));
        kinds.Add(new PropertyCondition(AutomationElement.ControlTypeProperty, ControlType.TabItem));
        kinds.Add(new PropertyCondition(AutomationElement.ControlTypeProperty, ControlType.ListItem));
      }
      Condition kind = kinds.Count == 1 ? kinds[0] : new OrCondition(kinds.ToArray());
      CacheRequest cr = new CacheRequest();
      cr.Add(AutomationElement.NameProperty);
      cr.Add(AutomationElement.IsOffscreenProperty);
      cr.Add(AutomationElement.AutomationIdProperty);
      AutomationElementCollection found;
      using (cr.Activate()) found = root.FindAll(TreeScope.Descendants, kind);
      for (int i = 0; i < found.Count; i++) {
        string name = found[i].Cached.Name ?? "";
        if (name.Length == 0 || name == "System" || found[i].Cached.AutomationId == "Item 1") continue;
        items.Add(found[i]);
        titles.Add(PlainMenuTitle(name));
      }
    }

    private static bool PressItem(ForegroundLease lease, IntPtr hwnd, AutomationElement el) {
      Rect r = el.Current.BoundingRectangle;
      if (r.IsEmpty || r.Width < 2 || r.Height < 2) return false;
      int x = (int)(r.X + r.Width / 2);
      int y = (int)(r.Y + r.Height / 2);
      AssertPointReaches(x, y, hwnd);
      WaitForPersonKeys();
      MovePointer(lease, x, y);
      Pause(40);
      Aim(lease, x, y, hwnd);
      BeginInput();
      Win32Native.SendMouse(Win32Native.MOUSEEVENTF_LEFTDOWN, 0);
      Thread.Sleep(20);
      Win32Native.SendMouse(Win32Native.MOUSEEVENTF_LEFTUP, 0);
      return true;
    }

    private static bool OpenItem(ForegroundLease lease, IntPtr hwnd, AutomationElement el, out bool acted) {
      object pat;
      acted = false;
      if (el.TryGetCurrentPattern(ExpandCollapsePattern.Pattern, out pat) && ((ExpandCollapsePattern)pat).Current.ExpandCollapseState != ExpandCollapseState.LeafNode) {
        if (((ExpandCollapsePattern)pat).Current.ExpandCollapseState == ExpandCollapseState.Collapsed) {
          RunBounded(delegate() { ((ExpandCollapsePattern)pat).Expand(); }, 3000);
        }
        return true;
      }
      ControlType kind = el.Current.ControlType;
      if (kind != ControlType.MenuItem && kind != ControlType.TabItem) return false;
      acted = true;
      if (el.TryGetCurrentPattern(SelectionItemPattern.Pattern, out pat)) { ((SelectionItemPattern)pat).Select(); return true; }
      if (el.TryGetCurrentPattern(InvokePattern.Pattern, out pat)) {
        RunBounded(delegate() { ((InvokePattern)pat).Invoke(); }, 3000);
        return true;
      }
      return PressItem(lease, hwnd, el);
    }

    private static void CloseMenus(IntPtr hwnd, List<AutomationElement> opened, HashSet<long> before) {
      for (int i = opened.Count - 1; i >= 0; i--) {
        try {
          object pat;
          if (opened[i].TryGetCurrentPattern(ExpandCollapsePattern.Pattern, out pat) && ((ExpandCollapsePattern)pat).Current.ExpandCollapseState == ExpandCollapseState.Expanded) ((ExpandCollapsePattern)pat).Collapse();
        } catch { }
      }
      Thread.Sleep(80);
      for (int i = 0; i < opened.Count && WindowIdentity.MenuOpen(hwnd, before) && WindowIdentity.BelongsTo(Win32Native.GetForegroundWindow(), hwnd); i++) {
        try { Win32Native.SendVk(0x1B, new ushort[0], IntPtr.Zero); } catch (Win32Native.InputDeliveryException) { return; }
        Thread.Sleep(80);
      }
    }

    private static Dictionary<string, object> InvokeShownMenu(IntPtr hwnd, string[] path, bool restore) {
      List<string> pressed = new List<string>();
      List<AutomationElement> opened = new List<AutomationElement>();
      AutomationElement window = AutomationElement.FromHandle(hwnd);
      List<AutomationElement> items = new List<AutomationElement>();
      List<string> titles = new List<string>();
      CollectMenuItems(window, true, items, titles);
      int at = PickTitle(titles, path[0], pressed);
      if (at < 0) {
        List<string> barTitles = titles;
        items = new List<AutomationElement>();
        titles = new List<string>();
        CollectMenuItems(window, false, items, titles);
        at = PickTitle(titles, path[0], pressed);
        if (at < 0) {
          if (barTitles.Count == 0 && titles.Count == 0) throw new AgentException("menu_item_not_found", "menu_item_not_found: this app has no menu bar");
          throw MenuMissing(path[0], pressed, barTitles.Count > 0 ? barTitles : titles);
        }
      }
      ForegroundLease lease = ForegroundLease.Take(LeaseWindow(hwnd), restore);
      HashSet<long> popupsAtStart = WindowIdentity.OpenPopups(hwnd);
      EffectProbe probe = null;
      string effect = null;
      bool finished = false;
      bool chosen = false;
      bool acted = false;
      try {
        AutomationElement item = items[at];
        for (int level = 0; ; level++) {
          CheckLive();
          string title = titles[at];
          if (!item.Current.IsEnabled) throw new AgentException("menu_item_disabled", "menu_item_disabled: " + title + " is disabled");
          pressed.Add(title);
          if (level + 1 == path.Length) break;
          HashSet<string> already = new HashSet<string>();
          for (int i = 0; i < items.Count; i++) already.Add(IdOf(items[i]));
          HashSet<long> popupsBefore = WindowIdentity.OpenPopups(hwnd);
          if (Current != null) Current.InputStarted = true;
          opened.Add(item);
          bool pressedItem;
          if (!OpenItem(lease, hwnd, item, out pressedItem)) throw new AgentException("menu_item_not_found", "menu_item_not_found: " + title + " does not open a menu");
          acted |= pressedItem;
          AutomationElement next = null;
          int lastCount = -1;
          int settled = 0;
          DateTime until = DateTime.UtcNow.AddMilliseconds(2500);
          while (next == null) {
            Pause(60);
            List<AutomationElement> shown = new List<AutomationElement>();
            List<string> shownTitles = new List<string>();
            CollectMenuItems(item, true, shown, shownTitles);
            if (PickQuiet(shownTitles, path[level + 1]) < 0) {
              foreach (long popup in WindowIdentity.OpenPopups(hwnd)) {
                if (popupsBefore.Contains(popup) || !Win32Native.Responds(new IntPtr(popup), 400)) continue;
                CollectMenuItems(AutomationElement.FromHandle(new IntPtr(popup)), false, shown, shownTitles);
              }
            }
            List<string> ownTitles = new List<string>(shownTitles);
            if (pressedItem && ownTitles.Count > 0) { pressedItem = false; acted = false; }
            if (ownTitles.Count == 0) {
              List<AutomationElement> inWindow = new List<AutomationElement>();
              List<string> inWindowTitles = new List<string>();
              CollectMenuItems(window, false, inWindow, inWindowTitles);
              for (int i = 0; i < inWindow.Count; i++) {
                if (already.Contains(IdOf(inWindow[i]))) continue;
                shown.Add(inWindow[i]);
                shownTitles.Add(inWindowTitles[i]);
              }
            }
            Distinct(shown, shownTitles);
            int pick = PickTitle(shownTitles, path[level + 1], pressed);
            if (pick >= 0) {
              next = shown[pick];
              items = shown;
              titles = shownTitles;
              at = pick;
            } else {
              if (ownTitles.Count > 0 && ownTitles.Count == lastCount) settled++; else settled = 0;
              lastCount = ownTitles.Count;
              if (settled >= 5 || DateTime.UtcNow >= until) throw MenuMissing(path[level + 1], pressed, ownTitles.Count > 0 ? ownTitles : shownTitles);
            }
          }
          item = next;
        }
        object pat;
        string pattern = TryPattern(item, "Invoke", out pat) ? "Invoke" : TryPattern(item, "Toggle", out pat) ? "Toggle" : TryPattern(item, "SelectionItem", out pat) ? "SelectionItem" : TryPattern(item, "ExpandCollapse", out pat) ? "ExpandCollapse" : null;
        string before = ControlState(item);
        probe = new EffectProbe(hwnd);
        BeginInput();
        chosen = true;
        if (pattern == null && !PressItem(lease, hwnd, item)) throw new AgentException("unsupported_action", "This menu item offers no way to choose it. Open the menu and click it from a screenshot.");
        if (pattern != null)
        RunUntil(delegate() {
          if (pattern == "Invoke") ((InvokePattern)pat).Invoke();
          else if (pattern == "Toggle") ((TogglePattern)pat).Toggle();
          else if (pattern == "SelectionItem") ((SelectionItemPattern)pat).Select();
          else ((ExpandCollapsePattern)pat).Expand();
        }, 4000, probe.Settled);
        finished = true;
        for (int i = 0; i < 22 && effect == null; i++) {
          Pause(40);
          effect = probe.Describe();
          if (effect == null && pattern != "Invoke" && Win32Native.Responds(hwnd, 400)) {
            string after = ControlState(item);
            if (after != null && !String.Equals(before, after, StringComparison.Ordinal)) effect = "state_changed";
          }
        }
      } finally {
        if (!finished && opened.Count > 0) CloseMenus(hwnd, opened, popupsAtStart);
        if (!chosen && !acted && Current != null && !WindowIdentity.MenuOpen(hwnd, popupsAtStart)) Current.InputStarted = false;
        lease.Release();
      }
      return MenuReceipt(pressed, lease.PointerUsed ? "pointer" : "a11y", effect, lease);
    }

    private static string IdOf(AutomationElement el) {
      try { return String.Join(".", Array.ConvertAll(el.GetRuntimeId(), delegate(int n) { return n.ToString(CultureInfo.InvariantCulture); })); } catch { return ""; }
    }

    private static void Distinct(List<AutomationElement> items, List<string> titles) {
      HashSet<string> seen = new HashSet<string>();
      for (int i = 0; i < items.Count; i++) {
        if (seen.Add(IdOf(items[i]))) continue;
        items.RemoveAt(i);
        titles.RemoveAt(i);
        i--;
      }
    }

    private static int PickQuiet(List<string> titles, string wanted) {
      try { return PickTitle(titles, wanted, new List<string>()); } catch (AgentException) { return 0; }
    }

    private static Dictionary<string, object> HandleInvokeMenu(Dictionary<string, object> args) {
      string[] path = GetStringArray(args, "path");
      if (path == null || path.Length == 0) throw new AgentException("bad_args", "invoke_menu needs a non-empty path of menu titles, e.g. [\"File\",\"New\"]");
      for (int i = 0; i < path.Length; i++) {
        path[i] = (path[i] ?? "").Trim();
        if (path[i].Length == 0) throw new AgentException("bad_args", "menu titles must be non-empty strings");
      }
      IntPtr hwnd = ResolveInputWindow(args);
      if (hwnd == IntPtr.Zero) throw new AgentException("app_not_found", "open_application first; invoke_menu acts on the bound application");
      AssertReachable(hwnd);
      if (!Win32Native.IsWindowEnabled(hwnd)) throw new AgentException("dialog_open", "A dialog is open in this app and blocks its menus. Deal with the dialog first; nothing was sent.");
      IntPtr bar = Win32Native.GetMenu(hwnd);
      if (bar != IntPtr.Zero && Win32Native.GetMenuItemCount(bar) > 0) {
        bool owned = PickQuiet(MenuTitles(bar), path[0]) >= 0;
        if (owned) return InvokeClassicMenu(hwnd, bar, path, WantsRestore(args));
      }
      if (Win32Native.IsIconic(hwnd)) WindowIdentity.AssertUsableForInput(hwnd);
      return InvokeShownMenu(hwnd, path, WantsRestore(args));
    }

    private static Dictionary<string, object> HandleResolveElement(Dictionary<string, object> args) {
      int[] winId = GetIntArray(args, "window_runtime_id");
      int[] elemId = GetIntArray(args, "runtime_id");
      int[] pathArr = GetIntArray(args, "path");
      Dictionary<string, object> appRef = GetDict(args, "app_ref");

      AutomationElement cur = null;
      int[] resolvedWinId = null;
      try {
        if (winId != null && winId.Length > 0 && elemId != null && elemId.Length > 0) {
          cur = ResolveElementStrict(args, false);
          resolvedWinId = winId;
        } else {
          AutomationElement win = SelectUiaWindow(appRef, GetNullableLong(args, "window_id"));
          if (win == null) return new Dictionary<string, object> { { "found", false }, { "element", null }, { "reason", "window_not_found" } };
          resolvedWinId = win.GetRuntimeId() ?? new int[0];
          cur = win;
          if (pathArr != null && pathArr.Length > 1) {
            for (int step = 1; step < pathArr.Length; step++) {
              AutomationElementCollection kids = cur.FindAll(TreeScope.Children, Condition.TrueCondition);
              int idx = pathArr[step];
              if (idx < 0 || idx >= kids.Count) {
                return new Dictionary<string, object> { { "found", false }, { "element", null }, { "reason", "element_stale" } };
              }
              cur = kids[idx];
            }
          }
        }
      } catch (AgentException ae) {
        return new Dictionary<string, object> { { "found", false }, { "element", null }, { "reason", ae.Code }, { "message", ae.Message } };
      }

      Dictionary<string, object> pos;
      Dictionary<string, object> sz;
      ReadElementRect(cur, out pos, out sz);
      Dictionary<string, object> elem = new Dictionary<string, object>();
      elem["path"] = pathArr ?? new int[] { 0 };
      elem["windowIndex"] = 0;
      elem["runtime_id"] = cur.GetRuntimeId() ?? new int[0];
      elem["window_runtime_id"] = resolvedWinId ?? new int[0];
      elem["role"] = CleanRole(cur);
      elem["label"] = cur.Current.Name ?? "";
      elem["enabled"] = cur.Current.IsEnabled;
      elem["focused"] = cur.Current.HasKeyboardFocus;
      elem["position"] = pos;
      elem["size"] = sz;
      elem["actions"] = ReadPatternNames(cur);
      if (pos != null && sz != null) {
        elem["x"] = (int)pos["x"] + ((int)sz["w"] / 2);
        elem["y"] = (int)pos["y"] + ((int)sz["h"] / 2);
      }
      return new Dictionary<string, object> {
        { "found", true },
        { "element", elem },
        { "reason", null }
      };
    }

    private static Dictionary<string, object> DescribeOwnerHwnd(IntPtr hwnd) {
      if (hwnd == IntPtr.Zero) return null;
      uint pidU;
      Win32Native.GetWindowThreadProcessId(hwnd, out pidU);
      StringBuilder title = new StringBuilder(512);
      Win32Native.GetWindowText(hwnd, title, title.Capacity);
      StringBuilder cls = new StringBuilder(256);
      Win32Native.GetClassName(hwnd, cls, cls.Capacity);
      object aliases = null;
      bool unread = false;
      try { aliases = SpellingsOf((int)pidU, SafeProcessName((int)pidU), WindowIdentity.IsFrameHost(hwnd) ? title.ToString() : null, null); }
      catch (AgentException ex) {
        if (ex.Code != StartUnreadable) throw;
        unread = true;
      }
      return new Dictionary<string, object> {
        { "pid", (int)pidU },
        { "hwnd", hwnd.ToInt64() },
        { "class", cls.ToString() },
        { "title", title.ToString() },
        { "name", SafeProcessName((int)pidU) },
        { "aliases", aliases },
        { "titles", TitlesOf((int)pidU) },
        { "aliases_unreadable", unread }
      };
    }

    private static Dictionary<string, object> HandleCursorPosition() {
      Win32Native.POINT p;
      Win32Native.GetCursorPos(out p);
      return new Dictionary<string, object> { { "x", p.X }, { "y", p.Y } };
    }

    private static Dictionary<string, object> HandleReadClipboard() {
      string text = "";
      try {
        if (Clipboard.ContainsText()) text = Clipboard.GetText();
      } catch { }
      return new Dictionary<string, object> { { "text", text }, { "encoding", "utf8" } };
    }

    private static Dictionary<string, object> HandleWriteClipboard(Dictionary<string, object> args) {
      string text = GetString(args, "text") ?? "";
      if (text.Length == 0) {
        Clipboard.Clear();
      } else {
        Clipboard.SetText(text);
      }
      return new Dictionary<string, object> { { "written", text.Length } };
    }

    private static Dictionary<string, object> GetDict(Dictionary<string, object> map, string key) {
      object v;
      if (map != null && map.TryGetValue(key, out v)) return v as Dictionary<string, object>;
      return null;
    }

    private static string GetString(Dictionary<string, object> map, string key) {
      object v;
      if (map != null && map.TryGetValue(key, out v) && v != null) return Convert.ToString(v, CultureInfo.InvariantCulture);
      return null;
    }

    private static bool GetBool(Dictionary<string, object> map, string key, bool dflt) {
      object v;
      if (map != null && map.TryGetValue(key, out v) && v != null) {
        try { return Convert.ToBoolean(v, CultureInfo.InvariantCulture); } catch { }
      }
      return dflt;
    }

    private static int GetInt(Dictionary<string, object> map, string key, int dflt) {
      int? n = GetNullableInt(map, key);
      return n.HasValue ? n.Value : dflt;
    }

    private static int? GetNullableInt(Dictionary<string, object> map, string key) {
      object v;
      if (map != null && map.TryGetValue(key, out v) && v != null) {
        try { return Convert.ToInt32(v, CultureInfo.InvariantCulture); } catch { }
      }
      return null;
    }

    private static long GetLong(Dictionary<string, object> map, string key, long dflt) {
      long? n = GetNullableLong(map, key);
      return n.HasValue ? n.Value : dflt;
    }

    private static long? GetNullableLong(Dictionary<string, object> map, string key) {
      object v;
      if (map != null && map.TryGetValue(key, out v) && v != null) {
        try { return Convert.ToInt64(v, CultureInfo.InvariantCulture); } catch { }
      }
      return null;
    }

    private static int[] GetIntArray(Dictionary<string, object> map, string key) {
      object v;
      if (map == null || !map.TryGetValue(key, out v) || v == null) return null;
      object[] arr = v as object[];
      if (arr != null) {
        int[] outArr = new int[arr.Length];
        for (int i = 0; i < arr.Length; i++) outArr[i] = Convert.ToInt32(arr[i], CultureInfo.InvariantCulture);
        return outArr;
      }
      ArrayList list = v as ArrayList;
      if (list != null) {
        int[] outArr = new int[list.Count];
        for (int i = 0; i < list.Count; i++) outArr[i] = Convert.ToInt32(list[i], CultureInfo.InvariantCulture);
        return outArr;
      }
      return null;
    }

    private static string[] GetStringArray(Dictionary<string, object> map, string key) {
      object v;
      if (map == null || !map.TryGetValue(key, out v) || v == null) return null;
      object[] arr = v as object[];
      if (arr != null) {
        string[] outArr = new string[arr.Length];
        for (int i = 0; i < arr.Length; i++) outArr[i] = Convert.ToString(arr[i], CultureInfo.InvariantCulture);
        return outArr;
      }
      ArrayList list = v as ArrayList;
      if (list != null) {
        string[] outArr = new string[list.Count];
        for (int i = 0; i < list.Count; i++) outArr[i] = Convert.ToString(list[i], CultureInfo.InvariantCulture);
        return outArr;
      }
      return null;
    }
  }
}
