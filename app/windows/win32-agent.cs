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
      SendChecked(new INPUT[] { KeyInput(vk, 0, flags) });
    }

    private static void SendKeyPair(INPUT down, INPUT up) {
      try {
        SendChecked(new INPUT[] { down, up });
      } catch (InputDeliveryException failure) {
        if (failure.Inserted == 1) {
          try { SendChecked(new INPUT[] { up }); } catch (Exception cleanup) {
            throw new AggregateException("Key input failed: " + failure.Message + "; key-up recovery failed: " + cleanup.Message, failure, cleanup);
          }
        }
        throw;
      }
    }

    public static void SendString(string text) {
      for (int i = 0; i < text.Length; i++) {
        char c = text[i];
        if (c == '\r' && i + 1 < text.Length && text[i + 1] == '\n') continue;
        if (c == '\r' || c == '\n') {
          SendKeyPair(KeyInput(VK_RETURN, 0, 0), KeyInput(VK_RETURN, 0, KEYEVENTF_KEYUP));
          Thread.Sleep(5);
          continue;
        }
        if (c == '\t') {
          SendKeyPair(KeyInput(VK_TAB, 0, 0), KeyInput(VK_TAB, 0, KEYEVENTF_KEYUP));
          Thread.Sleep(5);
          continue;
        }
        SendKeyPair(KeyInput(0, c, KEYEVENTF_UNICODE), KeyInput(0, c, KEYEVENTF_UNICODE | KEYEVENTF_KEYUP));
        if (!Char.IsHighSurrogate(c)) Thread.Sleep(5);
      }
    }
  }

  internal sealed class AgentException : Exception {
    public readonly string Code;
    public AgentException(string code, string message) : base(message) {
      Code = code;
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
        Dictionary<string, object> req = null;
        object id = null;
        try {
          req = Json.DeserializeObject(line) as Dictionary<string, object>;
          if (req == null) {
            WriteReply(null, false, null, "bad_payload", "request must be a JSON object");
            continue;
          }
          req.TryGetValue("id", out id);
          string tool = GetString(req, "tool");
          Dictionary<string, object> toolArgs = GetDict(req, "args") ?? new Dictionary<string, object>();
          if (String.IsNullOrEmpty(tool)) {
            WriteReply(id, false, null, "bad_args", "missing tool name");
            continue;
          }
          if (tool == "shutdown") {
            WriteReply(id, true, new Dictionary<string, object> { { "ok", true } }, null, null);
            break;
          }
          object result = Dispatch(tool, toolArgs);
          WriteReply(id, true, result, null, null);
        } catch (AgentException ae) {
          WriteReply(id, false, null, ae.Code, ae.Message);
        } catch (Exception ex) {
          WriteReply(id, false, null, InferErrorCode(ex.Message), ex.Message);
        }
      }
      return 0;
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

    private static void WriteReply(object id, bool ok, object result, string code, string error) {
      Dictionary<string, object> reply = new Dictionary<string, object>();
      if (id != null) reply["id"] = id;
      reply["ok"] = ok;
      if (ok) {
        reply["result"] = result;
      } else {
        reply["error"] = error ?? "unknown error";
        if (!String.IsNullOrEmpty(code)) reply["code"] = code;
      }
      string serialized = Json.Serialize(reply);
      if (OutWriter != null) {
        OutWriter.WriteLine(serialized);
      } else {
        Console.Out.WriteLine(serialized);
        Console.Out.Flush();
      }
    }

    private static object Dispatch(string tool, Dictionary<string, object> args) {
      switch (tool) {
        case "ping":
        case "capabilities":
          return HandleCapabilities();
        case "list_displays":
          return HandleListDisplays();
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
          return HandleFocusedControl();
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

    private static Dictionary<string, object> HandleListApps(Dictionary<string, object> args) {
      bool includeAll = GetBool(args, "all", false);
      IntPtr fg = Win32Native.GetForegroundWindow();
      uint fgPidU = 0;
      if (fg != IntPtr.Zero) Win32Native.GetWindowThreadProcessId(fg, out fgPidU);
      int fgPid = (int)fgPidU;

      List<WindowEntry> wins = EnumerateWindows(true);
      Dictionary<int, WindowEntry> byPid = new Dictionary<int, WindowEntry>();
      for (int i = 0; i < wins.Count; i++) {
        WindowEntry w = wins[i];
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
            item["name"] = p.ProcessName;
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

    private static void ForceForeground(IntPtr hwnd) {
      if (hwnd == IntPtr.Zero || !Win32Native.IsWindow(hwnd)) return;
      if (Win32Native.IsIconic(hwnd)) {
        Win32Native.ShowWindow(hwnd, Win32Native.SW_RESTORE);
      }
      IntPtr fg = Win32Native.GetForegroundWindow();
      if (fg == hwnd) return;
      uint dummy;
      uint curTid = Win32Native.GetCurrentThreadId();
      uint fgTid = fg != IntPtr.Zero ? Win32Native.GetWindowThreadProcessId(fg, out dummy) : 0;
      uint targetTid = Win32Native.GetWindowThreadProcessId(hwnd, out dummy);
      bool attachedFg = false;
      bool attachedTarget = false;
      try {
        if (fgTid != 0 && fgTid != curTid) attachedFg = Win32Native.AttachThreadInput(curTid, fgTid, true);
        if (targetTid != 0 && targetTid != curTid) attachedTarget = Win32Native.AttachThreadInput(curTid, targetTid, true);
        Win32Native.BringWindowToTop(hwnd);
        Win32Native.SetForegroundWindow(hwnd);
      } finally {
        if (attachedTarget) Win32Native.AttachThreadInput(curTid, targetTid, false);
        if (attachedFg) Win32Native.AttachThreadInput(curTid, fgTid, false);
      }
    }

    private static void KeepWindowInBackground(IntPtr hwnd, IntPtr priorFg) {
      if (hwnd == IntPtr.Zero || !Win32Native.IsWindow(hwnd)) return;
      if (Win32Native.IsIconic(hwnd)) {
        Win32Native.ShowWindow(hwnd, Win32Native.SW_SHOWNOACTIVATE);
      }
      Win32Native.SetWindowPos(hwnd, Win32Native.HWND_BOTTOM, 0, 0, 0, 0,
        Win32Native.SWP_NOMOVE | Win32Native.SWP_NOSIZE | Win32Native.SWP_NOACTIVATE);
      if (priorFg != IntPtr.Zero && priorFg != hwnd && Win32Native.IsWindow(priorFg)) {
        IntPtr nowFg = Win32Native.GetForegroundWindow();
        if (nowFg == hwnd) {
          ForceForeground(priorFg);
        }
      }
    }

    private static WindowEntry FindBestWindowFor(int? pid, string name, long? preferredHwnd) {
      List<WindowEntry> wins = EnumerateWindows(true);
      if (preferredHwnd.HasValue && preferredHwnd.Value > 0) {
        for (int i = 0; i < wins.Count; i++) {
          if (wins[i].HwndId == preferredHwnd.Value) {
            if (!pid.HasValue || wins[i].Pid == pid.Value) return wins[i];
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
        try {
          try {
            started = Process.Start(psi);
          } catch (Exception ex) {
            throw new AgentException("app_not_found", "could not launch " + target + ": " + ex.Message);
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
            Thread.Sleep(120);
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
        } else {
          KeepWindowInBackground(win.Hwnd, priorFg);
          Thread.Sleep(60);
        }
        WindowEntry refreshed = FindBestWindowFor(win.Pid, null, win.HwndId);
        if (refreshed != null) win = refreshed;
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
            if (all[i].HwndId == windowId.Value) return all[i];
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
      if (win.Minimized) {
        IntPtr fg = Win32Native.GetForegroundWindow();
        KeepWindowInBackground(win.Hwnd, fg);
        Thread.Sleep(80);
      }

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
      ForceForeground(win.Hwnd);
      Thread.Sleep(40);
      bool frontmost = (Win32Native.GetForegroundWindow() == win.Hwnd);
      return new Dictionary<string, object> {
        { "focused", true },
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
          Win32Native.SWP_NOMOVE | Win32Native.SWP_NOSIZE | Win32Native.SWP_NOACTIVATE);
      }
      bool returnedFocus = false;
      Dictionary<string, object> restoredApp = null;
      if (restoreHwnd.HasValue && restoreHwnd.Value > 0) {
        IntPtr prev = new IntPtr(restoreHwnd.Value);
        if (Win32Native.IsWindow(prev) && Win32Native.IsWindowVisible(prev)) {
          ForceForeground(prev);
          returnedFocus = true;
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
      Win32Native.SetWindowPos(win.Hwnd, IntPtr.Zero, x, y, w, h, Win32Native.SWP_NOZORDER | Win32Native.SWP_NOACTIVATE);
      Win32Native.RECT afterRect;
      Win32Native.GetWindowRect(win.Hwnd, out afterRect);
      int aw = afterRect.Right - afterRect.Left;
      int ah = afterRect.Bottom - afterRect.Top;
      bool verified = Math.Abs(afterRect.Left - x) <= 4 && Math.Abs(afterRect.Top - y) <= 4
        && Math.Abs(aw - w) <= 16 && Math.Abs(ah - h) <= 16;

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

    private static string[] ReadPatternNames(AutomationElement el) {
      try {
        AutomationPattern[] pats = el.GetSupportedPatterns();
        string[] names = new string[pats.Length];
        for (int i = 0; i < pats.Length; i++) {
          string n = pats[i].ProgrammaticName ?? "";
          if (n.EndsWith("PatternIdentifiers.Pattern", StringComparison.Ordinal)) {
            n = n.Substring(0, n.Length - 26);
          } else if (n.EndsWith("Pattern", StringComparison.Ordinal)) {
            n = n.Substring(0, n.Length - 7);
          }
          names[i] = n;
        }
        return names;
      } catch {
        return new string[0];
      }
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

    private static AutomationElement SelectUiaWindow(Dictionary<string, object> appRef, long? windowId) {
      AutomationElement root = AutomationElement.RootElement;
      AutomationElementCollection children = root.FindAll(TreeScope.Children, Condition.TrueCondition);

      if (windowId.HasValue && windowId.Value > 0) {
        int wantHandle = unchecked((int)windowId.Value);
        for (int i = 0; i < children.Count; i++) {
          AutomationElement el = children[i];
          try {
            if (el.Current.NativeWindowHandle == wantHandle) {
              AssertNotProtectedPid(el.Current.ProcessId, SafeProcessName(el.Current.ProcessId));
              return el;
            }
          } catch (AgentException) { throw; } catch { }
        }
      }

      if (appRef != null && appRef.Count > 0) {
        int? wantPid = GetNullableInt(appRef, "pid");
        string wantName = GetString(appRef, "name");
        if (wantPid.HasValue) {
          string wantProc = SafeProcessName(wantPid.Value);
          AssertNotProtectedPid(wantPid.Value, wantProc);
          bool wantIsUwpHost = IsUwpHostProcess(wantProc);
          string[] nameCandidates = ExpandTargetNames(wantName);
          List<AutomationElement> pidMatches = new List<AutomationElement>();
          for (int i = 0; i < children.Count; i++) {
            AutomationElement el = children[i];
            try {
              if (el.Current.ProcessId != wantPid.Value) continue;
              if (wantIsUwpHost && nameCandidates.Length > 0) {
                string elTitle = el.Current.Name ?? "";
                bool titleMatch = false;
                for (int c = 0; c < nameCandidates.Length; c++) {
                  if (String.Equals(elTitle, nameCandidates[c], StringComparison.OrdinalIgnoreCase)) {
                    titleMatch = true;
                    break;
                  }
                }
                if (!titleMatch) continue;
              }
              pidMatches.Add(el);
            } catch { }
          }
          if (pidMatches.Count > 0) {
            if (windowId.HasValue && windowId.Value >= 0 && windowId.Value < pidMatches.Count) {
              return pidMatches[(int)windowId.Value];
            }
            return pidMatches[0];
          }
          return null;
        }
        if (!String.IsNullOrEmpty(wantName)) {
          string[] nameCandidates = ExpandTargetNames(wantName);
          List<AutomationElement> exactTitle = new List<AutomationElement>();
          for (int i = 0; i < children.Count; i++) {
            AutomationElement el = children[i];
            try {
              string elTitle = el.Current.Name ?? "";
              bool titleMatch = false;
              for (int c = 0; c < nameCandidates.Length; c++) {
                if (String.Equals(elTitle, nameCandidates[c], StringComparison.OrdinalIgnoreCase)) {
                  titleMatch = true;
                  break;
                }
              }
              if (titleMatch) {
                int ep = el.Current.ProcessId;
                if (IsProtectedProcess(ep, SafeProcessName(ep))) continue;
                exactTitle.Add(el);
              }
            } catch { }
          }
          if (exactTitle.Count > 1) {
            throw new AgentException("ambiguous_window", "More than one application window has this exact name");
          }
          if (exactTitle.Count == 1) return exactTitle[0];

          string normName = NormalizeAppName(wantName);
          if (ProtectedNames.Contains(normName)) {
            throw new AgentException("protected_application", "The Computer Use controls belong to the user and cannot be operated by this plugin.");
          }
          List<AutomationElement> procMatches = new List<AutomationElement>();
          for (int i = 0; i < children.Count; i++) {
            AutomationElement el = children[i];
            try {
              int ep = el.Current.ProcessId;
              string pname = SafeProcessName(ep);
              if (IsProtectedProcess(ep, pname)) continue;
              string normProc = NormalizeAppName(pname);
              bool procMatch = false;
              for (int c = 0; c < nameCandidates.Length; c++) {
                if (!String.IsNullOrEmpty(normProc) && String.Equals(normProc, nameCandidates[c], StringComparison.OrdinalIgnoreCase)) {
                  procMatch = true;
                  break;
                }
              }
              if (procMatch) {
                procMatches.Add(el);
              }
            } catch { }
          }
          if (procMatches.Count > 0) {
            if (windowId.HasValue && windowId.Value >= 0 && windowId.Value < procMatches.Count) {
              return procMatches[(int)windowId.Value];
            }
            return procMatches[0];
          }
          return null;
        }
      }

      IntPtr fg = Win32Native.GetForegroundWindow();
      if (fg != IntPtr.Zero) {
        int fgHandle = unchecked((int)fg.ToInt64());
        for (int i = 0; i < children.Count; i++) {
          AutomationElement el = children[i];
          try {
            if (el.Current.NativeWindowHandle == fgHandle) {
              AssertNotProtectedPid(el.Current.ProcessId, SafeProcessName(el.Current.ProcessId));
              return el;
            }
          } catch (AgentException) { throw; } catch { }
        }
      }
      for (int i = 0; i < children.Count; i++) {
        try {
          int ep = children[i].Current.ProcessId;
          if (!IsProtectedProcess(ep, SafeProcessName(ep))) return children[i];
        } catch { }
      }
      return null;
    }

    private sealed class WalkNode {
      public AutomationElement Element;
      public int[] Path;
    }

    private static Dictionary<string, object> HandleGetAppState(Dictionary<string, object> args) {
      Dictionary<string, object> appRef = GetDict(args, "app_ref");
      long? windowId = GetNullableLong(args, "window_id");
      string detail = GetString(args, "detail");
      string query = GetString(args, "query");
      string roleFilter = GetString(args, "role");
      bool interactiveOnly = GetBool(args, "interactive", false);
      int[] rootPath = GetIntArray(args, "root_path");
      int maxEls = (String.Equals(detail, "full", StringComparison.OrdinalIgnoreCase) || interactiveOnly || (rootPath != null && rootPath.Length > 0)) ? 800 : 400;

      AutomationElement target = SelectUiaWindow(appRef, windowId);
      if (target == null) {
        return new Dictionary<string, object> {
          { "found", false },
          { "name", null },
          { "truncated", false },
          { "elements", new List<object>() }
        };
      }

      string appName = "";
      int pid = 0;
      long hwnd = 0;
      int[] winRuntimeId = new int[0];
      try {
        appName = target.Current.Name ?? "";
        pid = target.Current.ProcessId;
        hwnd = target.Current.NativeWindowHandle;
        winRuntimeId = target.GetRuntimeId() ?? new int[0];
      } catch { }

      AutomationElement walkStart = target;
      int[] startPath = new int[] { 0 };
      if (rootPath != null && rootPath.Length > 0) {
        AutomationElement resolvedRoot = target;
        for (int p = 1; p < rootPath.Length && resolvedRoot != null; p++) {
          AutomationElementCollection rkids = resolvedRoot.FindAll(TreeScope.Children, Condition.TrueCondition);
          int idx = rootPath[p];
          resolvedRoot = (idx >= 0 && idx < rkids.Count) ? rkids[idx] : null;
        }
        if (resolvedRoot == null) {
          return new Dictionary<string, object> {
            { "found", true },
            { "name", appName },
            { "pid", pid },
            { "hwnd", hwnd },
            { "window_id", hwnd },
            { "truncated", false },
            { "elements", new List<object>() }
          };
        }
        walkStart = resolvedRoot;
        startPath = rootPath;
      }

      List<Dictionary<string, object>> elements = new List<Dictionary<string, object>>();
      bool truncated = false;
      Stack<WalkNode> stack = new Stack<WalkNode>();
      stack.Push(new WalkNode { Element = walkStart, Path = startPath });
      int visited = 0;
      int maxVisited = interactiveOnly ? maxEls * 6 : maxEls;

      while (stack.Count > 0) {
        WalkNode node = stack.Pop();
        if (elements.Count >= maxEls || visited >= maxVisited) {
          truncated = true;
          break;
        }
        visited++;
        AutomationElement cur = node.Element;
        try {
          string role = CleanRole(cur);
          string label = cur.Current.Name ?? "";
          string val = "";
          object patObj;
          if (!cur.Current.IsPassword && cur.TryGetCurrentPattern(ValuePattern.Pattern, out patObj)) {
            ValuePattern vp = patObj as ValuePattern;
            if (vp != null) {
              val = vp.Current.Value ?? "";
              if (val.Length > 120) val = val.Substring(0, 120);
            }
          }
          string[] actions = ReadPatternNames(cur);
          bool include = true;
          if (interactiveOnly) {
            bool isWrapper = String.Equals(role, "Pane", StringComparison.OrdinalIgnoreCase)
              || String.Equals(role, "Group", StringComparison.OrdinalIgnoreCase)
              || String.Equals(role, "Custom", StringComparison.OrdinalIgnoreCase);
            if (isWrapper && String.IsNullOrWhiteSpace(label) && String.IsNullOrWhiteSpace(val) && !cur.Current.HasKeyboardFocus && (actions == null || actions.Length == 0)) {
              include = false;
            }
          }
          if (include && !String.IsNullOrEmpty(roleFilter) && !String.Equals(role, roleFilter, StringComparison.OrdinalIgnoreCase)) {
            include = false;
          }
          if (include && !String.IsNullOrEmpty(query)) {
            bool hit = label.IndexOf(query, StringComparison.OrdinalIgnoreCase) >= 0
              || val.IndexOf(query, StringComparison.OrdinalIgnoreCase) >= 0
              || role.IndexOf(query, StringComparison.OrdinalIgnoreCase) >= 0;
            if (!hit) include = false;
          }
          if (include) {
            Dictionary<string, object> pos;
            Dictionary<string, object> sz;
            ReadElementRect(cur, out pos, out sz);
            Dictionary<string, object> item = new Dictionary<string, object>();
            item["index"] = elements.Count;
            item["windowIndex"] = 0;
            item["path"] = node.Path;
            item["runtime_id"] = cur.GetRuntimeId() ?? new int[0];
            item["window_runtime_id"] = winRuntimeId;
            item["role"] = role;
            item["label"] = label;
            item["value"] = val;
            item["enabled"] = cur.Current.IsEnabled;
            item["focused"] = cur.Current.HasKeyboardFocus;
            item["position"] = pos;
            item["size"] = sz;
            item["actions"] = actions;
            elements.Add(item);
          }
          AutomationElementCollection kids = cur.FindAll(TreeScope.Children, Condition.TrueCondition);
          for (int i = kids.Count - 1; i >= 0; i--) {
            int[] childPath = new int[node.Path.Length + 1];
            Array.Copy(node.Path, childPath, node.Path.Length);
            childPath[node.Path.Length] = i;
            stack.Push(new WalkNode { Element = kids[i], Path = childPath });
          }
        } catch { }
      }

      return new Dictionary<string, object> {
        { "found", true },
        { "name", appName },
        { "pid", pid },
        { "hwnd", hwnd },
        { "window_id", hwnd },
        { "truncated", truncated },
        { "elements", elements }
      };
    }

    private static bool IntArraysEqual(int[] a, int[] b) {
      if (a == null || b == null || a.Length != b.Length) return false;
      for (int i = 0; i < a.Length; i++) {
        if (a[i] != b[i]) return false;
      }
      return true;
    }

    private static AutomationElement ResolveElementStrict(Dictionary<string, object> target, bool requireEnabled) {
      if (target == null) throw new AgentException("unsupported_selector", "target is required");
      int[] winId = GetIntArray(target, "window_runtime_id");
      int[] elemId = GetIntArray(target, "runtime_id");
      int[] pathArr = GetIntArray(target, "path");
      if (winId == null || winId.Length == 0 || elemId == null || elemId.Length == 0 || pathArr == null || pathArr.Length == 0 || pathArr[0] != 0) {
        throw new AgentException("unsupported_selector", "Windows semantic actions require a fresh observed element with window and element runtime identities");
      }

      AutomationElement root = AutomationElement.RootElement;
      AutomationElementCollection windows = root.FindAll(TreeScope.Children, Condition.TrueCondition);
      List<AutomationElement> matches = new List<AutomationElement>();
      for (int i = 0; i < windows.Count; i++) {
        try {
          if (IntArraysEqual(windows[i].GetRuntimeId(), winId)) matches.Add(windows[i]);
        } catch { }
      }
      if (matches.Count != 1) {
        throw new AgentException("element_stale", "element_stale: observed window no longer exists");
      }

      AutomationElement cur = matches[0];
      AssertNotProtectedPid(cur.Current.ProcessId, SafeProcessName(cur.Current.ProcessId));
      Dictionary<string, object> appRef = GetDict(target, "app_ref");
      if (appRef != null) {
        string refName = GetString(appRef, "name");
        int? refPid = GetNullableInt(appRef, "pid");
        if (!String.IsNullOrEmpty(refName)) {
          string winTitle = cur.Current.Name ?? "";
          string procName = SafeProcessName(cur.Current.ProcessId) ?? "";
          if (!String.Equals(winTitle, refName, StringComparison.Ordinal)
              && !String.Equals(NormalizeAppName(procName), NormalizeAppName(refName), StringComparison.OrdinalIgnoreCase)) {
            throw new AgentException("element_stale", "element_stale: window identity changed");
          }
        }
        if (refPid.HasValue && cur.Current.ProcessId != refPid.Value) {
          throw new AgentException("element_stale", "element_stale: window process changed");
        }
      }

      for (int step = 1; step < pathArr.Length; step++) {
        AutomationElementCollection kids = cur.FindAll(TreeScope.Children, Condition.TrueCondition);
        int idx = pathArr[step];
        if (idx < 0 || idx >= kids.Count) {
          throw new AgentException("element_stale", "element_stale: observed path changed");
        }
        cur = kids[idx];
      }

      if (!IntArraysEqual(cur.GetRuntimeId(), elemId)) {
        throw new AgentException("element_stale", "element_stale: observed element was replaced");
      }
      string wantRole = GetString(target, "role");
      if (!String.IsNullOrEmpty(wantRole) && !String.Equals(CleanRole(cur), wantRole, StringComparison.Ordinal)) {
        throw new AgentException("element_stale", "element_stale: role changed");
      }
      object wantLabelObj;
      if (target.TryGetValue("label", out wantLabelObj) && wantLabelObj != null) {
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
        return new Dictionary<string, object> { { "found", false }, { "element", null }, { "reason", ae.Code } };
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

    private static Dictionary<string, object> HandleSetValue(Dictionary<string, object> args) {
      Dictionary<string, object> target = GetDict(args, "target");
      string value = GetString(args, "value") ?? "";
      AutomationElement cur = ResolveElementStrict(target, true);
      object patObj;
      if (!cur.TryGetCurrentPattern(ValuePattern.Pattern, out patObj)) {
        throw new AgentException("unsupported_action", "element does not support ValuePattern");
      }
      ValuePattern vp = (ValuePattern)patObj;
      if (vp.Current.IsReadOnly) {
        throw new AgentException("element_read_only", "element_read_only: control is read-only");
      }
      vp.SetValue(value);
      bool verified = String.Equals(vp.Current.Value, value, StringComparison.Ordinal);
      Dictionary<string, object> pos;
      Dictionary<string, object> sz;
      ReadElementRect(cur, out pos, out sz);
      Dictionary<string, object> res = new Dictionary<string, object> {
        { "ok", true },
        { "verified", verified }
      };
      if (pos != null && sz != null) {
        res["x"] = (int)pos["x"] + ((int)sz["w"] / 2);
        res["y"] = (int)pos["y"] + ((int)sz["h"] / 2);
      }
      return res;
    }

    private static Dictionary<string, object> HandleGetValue(Dictionary<string, object> args) {
      Dictionary<string, object> target = GetDict(args, "target");
      AutomationElement cur = ResolveElementStrict(target, false);
      string value = "";
      if (cur.Current.IsPassword) {
        value = "";
      } else {
        object patObj;
        if (cur.TryGetCurrentPattern(ValuePattern.Pattern, out patObj)) {
          value = ((ValuePattern)patObj).Current.Value ?? "";
        } else if (cur.TryGetCurrentPattern(TogglePattern.Pattern, out patObj)) {
          value = ((TogglePattern)patObj).Current.ToggleState.ToString();
        } else {
          value = cur.Current.Name ?? "";
        }
      }
      return new Dictionary<string, object> {
        { "value", value },
        { "role", CleanRole(cur) },
        { "label", cur.Current.Name ?? "" }
      };
    }

    private static Dictionary<string, object> HandleFocusElement(Dictionary<string, object> args) {
      Dictionary<string, object> target = GetDict(args, "target");
      AutomationElement cur = ResolveElementStrict(target, true);
      cur.SetFocus();
      Dictionary<string, object> pos;
      Dictionary<string, object> sz;
      ReadElementRect(cur, out pos, out sz);
      Dictionary<string, object> res = new Dictionary<string, object> {
        { "action_sent", true },
        { "strategy", "a11y" },
        { "focused", cur.Current.HasKeyboardFocus }
      };
      if (pos != null && sz != null) {
        res["x"] = (int)pos["x"] + ((int)sz["w"] / 2);
        res["y"] = (int)pos["y"] + ((int)sz["h"] / 2);
      }
      return res;
    }

    private static Dictionary<string, object> HandlePerformAction(Dictionary<string, object> args) {
      Dictionary<string, object> target = GetDict(args, "target");
      string action = (GetString(args, "action") ?? "Invoke").Trim().ToLowerInvariant();
      AutomationElement cur = ResolveElementStrict(target, true);
      object patObj;
      switch (action) {
        case "invoke":
        case "click":
        case "axpress":
          if (!cur.TryGetCurrentPattern(InvokePattern.Pattern, out patObj)) {
            throw new AgentException("unsupported_action", "element does not support InvokePattern");
          }
          ((InvokePattern)patObj).Invoke();
          break;
        case "toggle":
          if (!cur.TryGetCurrentPattern(TogglePattern.Pattern, out patObj)) {
            throw new AgentException("unsupported_action", "element does not support TogglePattern");
          }
          ((TogglePattern)patObj).Toggle();
          break;
        case "expand":
        case "expandcollapse":
          if (!cur.TryGetCurrentPattern(ExpandCollapsePattern.Pattern, out patObj)) {
            throw new AgentException("unsupported_action", "element does not support ExpandCollapsePattern");
          }
          ((ExpandCollapsePattern)patObj).Expand();
          break;
        case "collapse":
          if (!cur.TryGetCurrentPattern(ExpandCollapsePattern.Pattern, out patObj)) {
            throw new AgentException("unsupported_action", "element does not support ExpandCollapsePattern");
          }
          ((ExpandCollapsePattern)patObj).Collapse();
          break;
        case "select":
        case "selectionitem":
          if (!cur.TryGetCurrentPattern(SelectionItemPattern.Pattern, out patObj)) {
            throw new AgentException("unsupported_action", "element does not support SelectionItemPattern");
          }
          ((SelectionItemPattern)patObj).Select();
          break;
        default:
          throw new AgentException("unsupported_action", "unsupported UIA action: " + action);
      }
      Dictionary<string, object> pos;
      Dictionary<string, object> sz;
      ReadElementRect(cur, out pos, out sz);
      Dictionary<string, object> res = new Dictionary<string, object> { { "ok", true } };
      if (pos != null && sz != null) {
        res["x"] = (int)pos["x"] + ((int)sz["w"] / 2);
        res["y"] = (int)pos["y"] + ((int)sz["h"] / 2);
      }
      return res;
    }

    private static Dictionary<string, object> DescribeOwnerHwnd(IntPtr hwnd) {
      if (hwnd == IntPtr.Zero) return null;
      uint pidU;
      Win32Native.GetWindowThreadProcessId(hwnd, out pidU);
      StringBuilder title = new StringBuilder(512);
      Win32Native.GetWindowText(hwnd, title, title.Capacity);
      StringBuilder cls = new StringBuilder(256);
      Win32Native.GetClassName(hwnd, cls, cls.Capacity);
      return new Dictionary<string, object> {
        { "pid", (int)pidU },
        { "hwnd", hwnd.ToInt64() },
        { "class", cls.ToString() },
        { "title", title.ToString() },
        { "name", SafeProcessName((int)pidU) }
      };
    }

    private static Dictionary<string, object> HandleInputOwner(Dictionary<string, object> args) {
      string kind = GetString(args, "kind");
      IntPtr hwnd = IntPtr.Zero;
      if (String.Equals(kind, "keyboard", StringComparison.Ordinal)) {
        hwnd = Win32Native.GetForegroundWindow();
      } else if (String.Equals(kind, "pointer", StringComparison.Ordinal)) {
        Win32Native.POINT pt = new Win32Native.POINT();
        Dictionary<string, object> point = GetDict(args, "point");
        if (point != null) {
          pt.X = GetInt(point, "x", 0);
          pt.Y = GetInt(point, "y", 0);
        } else {
          Win32Native.GetCursorPos(out pt);
        }
        IntPtr raw = Win32Native.WindowFromPoint(pt);
        if (raw != IntPtr.Zero) {
          IntPtr root = Win32Native.GetAncestor(raw, Win32Native.GA_ROOT);
          hwnd = root != IntPtr.Zero ? root : raw;
        }
      } else {
        throw new AgentException("bad_args", "input_owner kind must be \"keyboard\" or \"pointer\"");
      }
      return new Dictionary<string, object> { { "window", DescribeOwnerHwnd(hwnd) } };
    }

    private static Dictionary<string, object> HandleFocusedControl() {
      AutomationElement el;
      try {
        el = AutomationElement.FocusedElement;
      } catch (Exception ex) {
        throw new AgentException("focused_control_unknown", "focused_control_unknown: " + ex.Message);
      }
      if (el == null) return new Dictionary<string, object> { { "control", null } };
      return new Dictionary<string, object> {
        {
          "control",
          new Dictionary<string, object> {
            { "role", CleanRole(el) },
            { "label", el.Current.Name ?? "" },
            { "description", el.Current.HelpText ?? "" },
            { "pid", el.Current.ProcessId }
          }
        }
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

    private static Dictionary<string, object> HandleMouseMove(Dictionary<string, object> args) {
      int x = GetInt(args, "x", 0);
      int y = GetInt(args, "y", 0);
      if (!Win32Native.SetCursorPos(x, y)) {
        throw new AgentException("cursor_move_failed", "cursor_move_failed: Windows refused the pointer move");
      }
      return new Dictionary<string, object> { { "ok", true }, { "x", x }, { "y", y } };
    }

    private static Dictionary<string, object> HandleClick(Dictionary<string, object> args) {
      int button = GetInt(args, "button", 0);
      int x = GetInt(args, "x", 0);
      int y = GetInt(args, "y", 0);
      AssertPointNotProtected(x, y);
      int clicks = Math.Max(1, Math.Min(3, GetInt(args, "clicks", 1)));
      bool restoreCursor = GetBool(args, "restore_cursor", false);
      Win32Native.POINT orig = new Win32Native.POINT();
      bool hasOrig = restoreCursor && Win32Native.GetCursorPos(out orig);
      if (!Win32Native.SetCursorPos(x, y)) {
        throw new AgentException("cursor_move_failed", "cursor_move_failed: Windows refused the pointer move");
      }
      Thread.Sleep(25);
      uint downFlag = button == 1 ? Win32Native.MOUSEEVENTF_RIGHTDOWN : (button == 2 ? Win32Native.MOUSEEVENTF_MIDDLEDOWN : Win32Native.MOUSEEVENTF_LEFTDOWN);
      uint upFlag = button == 1 ? Win32Native.MOUSEEVENTF_RIGHTUP : (button == 2 ? Win32Native.MOUSEEVENTF_MIDDLEUP : Win32Native.MOUSEEVENTF_LEFTUP);
      for (int i = 0; i < clicks; i++) {
        Win32Native.mouse_event(downFlag, 0, 0, 0, UIntPtr.Zero);
        Thread.Sleep(30);
        Win32Native.mouse_event(upFlag, 0, 0, 0, UIntPtr.Zero);
        if (i + 1 < clicks) Thread.Sleep(45);
      }
      if (hasOrig) {
        Thread.Sleep(15);
        Win32Native.SetCursorPos(orig.X, orig.Y);
      }
      return new Dictionary<string, object> { { "ok", true } };
    }

    private static Dictionary<string, object> HandleDrag(Dictionary<string, object> args) {
      int fx = GetInt(args, "from_x", 0);
      int fy = GetInt(args, "from_y", 0);
      int tx = GetInt(args, "to_x", 0);
      int ty = GetInt(args, "to_y", 0);
      AssertPointNotProtected(fx, fy);
      AssertPointNotProtected(tx, ty);
      if (!Win32Native.SetCursorPos(tx, ty)) {
        throw new AgentException("cursor_move_failed", "cursor_move_failed: Windows refused the pointer move before the button press");
      }
      if (!Win32Native.SetCursorPos(fx, fy)) {
        throw new AgentException("cursor_move_failed", "cursor_move_failed: Windows refused the pointer move before the button press");
      }
      Thread.Sleep(60);
      Win32Native.mouse_event(Win32Native.MOUSEEVENTF_LEFTDOWN, 0, 0, 0, UIntPtr.Zero);
      try {
        Thread.Sleep(60);
        if (!Win32Native.SetCursorPos(tx, ty)) {
          throw new AgentException("cursor_move_failed", "cursor_move_failed: Windows refused the pointer move after the button press");
        }
        Thread.Sleep(60);
      } finally {
        Win32Native.mouse_event(Win32Native.MOUSEEVENTF_LEFTUP, 0, 0, 0, UIntPtr.Zero);
      }
      return new Dictionary<string, object> { { "ok", true } };
    }

    private static Dictionary<string, object> HandleMouseDown(Dictionary<string, object> args) {
      int? x = GetNullableInt(args, "x");
      int? y = GetNullableInt(args, "y");
      if (x.HasValue && y.HasValue) {
        AssertPointNotProtected(x.Value, y.Value);
        if (!Win32Native.SetCursorPos(x.Value, y.Value)) {
          throw new AgentException("cursor_move_failed", "cursor_move_failed: Windows refused the pointer move");
        }
      } else {
        Win32Native.POINT cur;
        if (Win32Native.GetCursorPos(out cur)) AssertPointNotProtected(cur.X, cur.Y);
      }
      Win32Native.mouse_event(Win32Native.MOUSEEVENTF_LEFTDOWN, 0, 0, 0, UIntPtr.Zero);
      return new Dictionary<string, object> { { "ok", true } };
    }

    private static Dictionary<string, object> HandleMouseUp(Dictionary<string, object> args) {
      int button = GetInt(args, "button", 0);
      uint upFlag = button == 1 ? Win32Native.MOUSEEVENTF_RIGHTUP : (button == 2 ? Win32Native.MOUSEEVENTF_MIDDLEUP : Win32Native.MOUSEEVENTF_LEFTUP);
      Win32Native.mouse_event(upFlag, 0, 0, 0, UIntPtr.Zero);
      return new Dictionary<string, object> { { "ok", true } };
    }

    private static Dictionary<string, object> HandleScroll(Dictionary<string, object> args) {
      int x = GetInt(args, "x", 0);
      int y = GetInt(args, "y", 0);
      AssertPointNotProtected(x, y);
      uint vData = (uint)GetLong(args, "v_data", 0);
      uint hData = (uint)GetLong(args, "h_data", 0);
      bool restoreCursor = GetBool(args, "restore_cursor", false);
      Win32Native.POINT orig = new Win32Native.POINT();
      bool hasOrig = restoreCursor && Win32Native.GetCursorPos(out orig);
      if (!Win32Native.SetCursorPos(x, y)) {
        throw new AgentException("cursor_move_failed", "cursor_move_failed: Windows refused the pointer move");
      }
      Thread.Sleep(25);
      if (vData != 0) Win32Native.mouse_event(Win32Native.MOUSEEVENTF_WHEEL, 0, 0, vData, UIntPtr.Zero);
      if (hData != 0) Win32Native.mouse_event(Win32Native.MOUSEEVENTF_HWHEEL, 0, 0, hData, UIntPtr.Zero);
      if (hasOrig) {
        Thread.Sleep(15);
        Win32Native.SetCursorPos(orig.X, orig.Y);
      }
      return new Dictionary<string, object> { { "ok", true } };
    }

    private static Dictionary<string, object> HandleType(Dictionary<string, object> args) {
      AssertForegroundNotProtected();
      string text = GetString(args, "text") ?? "";
      if (text.Length > 0) {
        Win32Native.SendString(text);
      }
      return new Dictionary<string, object> { { "ok", true }, { "chars", text.Length } };
    }

    private static Dictionary<string, object> HandleKey(Dictionary<string, object> args) {
      AssertForegroundNotProtected();
      int vk = GetInt(args, "vk", 0);
      int[] mods = GetIntArray(args, "mods") ?? new int[0];
      int repeat = Math.Max(1, Math.Min(100, GetInt(args, "repeat", 1)));
      List<Win32Native.INPUT> seq = new List<Win32Native.INPUT>();
      for (int i = 0; i < mods.Length; i++) seq.Add(Win32Native.KeyInput((ushort)mods[i], 0, 0));
      for (int i = 0; i < repeat; i++) {
        seq.Add(Win32Native.KeyInput((ushort)vk, 0, 0));
        seq.Add(Win32Native.KeyInput((ushort)vk, 0, Win32Native.KEYEVENTF_KEYUP));
      }
      for (int i = mods.Length - 1; i >= 0; i--) seq.Add(Win32Native.KeyInput((ushort)mods[i], 0, Win32Native.KEYEVENTF_KEYUP));
      Win32Native.SendChecked(seq.ToArray());
      return new Dictionary<string, object> { { "ok", true } };
    }

    private static Dictionary<string, object> HandleHoldKey(Dictionary<string, object> args) {
      AssertForegroundNotProtected();
      int[] keys = GetIntArray(args, "keys") ?? new int[0];
      int durationMs = Math.Max(50, Math.Min(30000, GetInt(args, "duration_ms", 1000)));
      int pressed = 0;
      try {
        for (int i = 0; i < keys.Length; i++) {
          Win32Native.SendKey((ushort)keys[i], 0);
          pressed++;
        }
        Thread.Sleep(durationMs);
      } finally {
        for (int i = pressed - 1; i >= 0; i--) {
          try { Win32Native.SendKey((ushort)keys[i], Win32Native.KEYEVENTF_KEYUP); } catch { }
        }
      }
      return new Dictionary<string, object> { { "ok", true } };
    }

    private static Dictionary<string, object> HandleReleaseInput(Dictionary<string, object> args) {
      string[] buttons = GetStringArray(args, "buttons");
      int[] keys = GetIntArray(args, "keys") ?? new int[0];
      if (buttons != null) {
        for (int i = 0; i < buttons.Length; i++) {
          string b = buttons[i];
          uint flag = b == "RIGHT" ? Win32Native.MOUSEEVENTF_RIGHTUP : (b == "MIDDLE" ? Win32Native.MOUSEEVENTF_MIDDLEUP : Win32Native.MOUSEEVENTF_LEFTUP);
          Win32Native.mouse_event(flag, 0, 0, 0, UIntPtr.Zero);
        }
      }
      for (int i = keys.Length - 1; i >= 0; i--) {
        Win32Native.SendKey((ushort)keys[i], Win32Native.KEYEVENTF_KEYUP);
      }
      return new Dictionary<string, object> { { "ok", true } };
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
