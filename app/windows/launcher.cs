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
using System.Security.Cryptography;
using System.Text;
using System.Threading;
using System.Web.Script.Serialization;
using System.Windows.Forms;

namespace CodewhaleComputerUseApp {
  internal static class Native {
    public const int WS_EX_TOPMOST = 0x00000008;
    public const int WS_EX_TRANSPARENT = 0x00000020;
    public const int WS_EX_TOOLWINDOW = 0x00000080;
    public const int WS_EX_LAYERED = 0x00080000;
    public const int WS_EX_NOACTIVATE = 0x08000000;
    public const int SW_SHOWNOACTIVATE = 4;
    public const uint WDA_EXCLUDEFROMCAPTURE = 0x00000011;
    public const int DWMWA_USE_IMMERSIVE_DARK_MODE = 20;
    public const int DWMWA_EXTENDED_FRAME_BOUNDS = 9;
    public const uint PW_RENDERFULLCONTENT = 0x00000002;
    public const uint SPI_GETCLIENTAREAANIMATION = 0x1042;
    public const int WM_NCLBUTTONDOWN = 0xA1;
    public const int HTCAPTION = 0x2;
    public const byte AC_SRC_OVER = 0x00;
    public const byte AC_SRC_ALPHA = 0x01;
    public const int ULW_ALPHA = 0x02;

    public static readonly IntPtr DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2 = new IntPtr(-4);

    [StructLayout(LayoutKind.Sequential)]
    public struct POINT {
      public int X;
      public int Y;
    }

    [StructLayout(LayoutKind.Sequential)]
    public struct SIZE {
      public int cx;
      public int cy;
    }

    [StructLayout(LayoutKind.Sequential)]
    public struct RECT {
      public int Left;
      public int Top;
      public int Right;
      public int Bottom;
    }

    [StructLayout(LayoutKind.Sequential, Pack = 1)]
    public struct BLENDFUNCTION {
      public byte BlendOp;
      public byte BlendFlags;
      public byte SourceConstantAlpha;
      public byte AlphaFormat;
    }

    [DllImport("user32.dll")]
    public static extern bool SetProcessDpiAwarenessContext(IntPtr value);

    [DllImport("user32.dll")]
    public static extern bool SetProcessDPIAware();

    [DllImport("user32.dll")]
    public static extern bool SetWindowDisplayAffinity(IntPtr hWnd, uint dwAffinity);

    [DllImport("user32.dll")]
    public static extern bool ShowWindow(IntPtr hWnd, int nCmdShow);

    [DllImport("user32.dll")]
    public static extern bool DestroyIcon(IntPtr hIcon);

    [DllImport("user32.dll")]
    public static extern bool SystemParametersInfo(uint uiAction, uint uiParam, out bool pvParam, uint fWinIni);

    [DllImport("user32.dll")]
    public static extern bool ReleaseCapture();

    [DllImport("user32.dll")]
    public static extern IntPtr SendMessage(IntPtr hWnd, int msg, int wParam, int lParam);

    [DllImport("user32.dll")]
    public static extern bool IsWindow(IntPtr hWnd);

    [DllImport("user32.dll")]
    public static extern bool IsIconic(IntPtr hWnd);

    [DllImport("user32.dll")]
    public static extern bool GetWindowRect(IntPtr hWnd, out RECT lpRect);

    [DllImport("user32.dll")]
    public static extern bool PrintWindow(IntPtr hwnd, IntPtr hdcBlt, uint nFlags);

    [DllImport("dwmapi.dll")]
    public static extern int DwmSetWindowAttribute(IntPtr hwnd, int attr, ref int attrValue, int attrSize);

    [DllImport("dwmapi.dll")]
    public static extern int DwmGetWindowAttribute(IntPtr hwnd, int attr, out RECT pvAttribute, int cbAttribute);

    [DllImport("user32.dll", ExactSpelling = true, SetLastError = true)]
    public static extern bool UpdateLayeredWindow(IntPtr hwnd, IntPtr hdcDst, ref POINT pptDst, ref SIZE psize,
      IntPtr hdcSrc, ref POINT pptSrc, uint crKey, ref BLENDFUNCTION pblend, int dwFlags);

    [DllImport("user32.dll", ExactSpelling = true, SetLastError = true)]
    public static extern IntPtr GetDC(IntPtr hWnd);

    [DllImport("user32.dll", ExactSpelling = true)]
    public static extern int ReleaseDC(IntPtr hWnd, IntPtr hDC);

    [DllImport("gdi32.dll", ExactSpelling = true, SetLastError = true)]
    public static extern IntPtr CreateCompatibleDC(IntPtr hDC);

    [DllImport("gdi32.dll", ExactSpelling = true, SetLastError = true)]
    public static extern bool DeleteDC(IntPtr hdc);

    [DllImport("gdi32.dll", ExactSpelling = true)]
    public static extern IntPtr SelectObject(IntPtr hDC, IntPtr hObject);

    [DllImport("gdi32.dll", ExactSpelling = true, SetLastError = true)]
    public static extern bool DeleteObject(IntPtr hObject);

    public static void InitDpi() {
      try {
        if (!SetProcessDpiAwarenessContext(DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2)) {
          SetProcessDPIAware();
        }
      } catch {
        try { SetProcessDPIAware(); } catch { }
      }
    }

    public static void ApplyDarkTitleBar(IntPtr hwnd) {
      try {
        int val = 1;
        DwmSetWindowAttribute(hwnd, DWMWA_USE_IMMERSIVE_DARK_MODE, ref val, sizeof(int));
      } catch { }
    }

    public static void ExcludeFromCapture(IntPtr hwnd) {
      try {
        SetWindowDisplayAffinity(hwnd, WDA_EXCLUDEFROMCAPTURE);
      } catch { }
    }

    public static void SetCaptureExclusion(IntPtr hwnd, bool exclude) {
      try {
        SetWindowDisplayAffinity(hwnd, exclude ? WDA_EXCLUDEFROMCAPTURE : 0u);
      } catch { }
    }

    public static bool SystemPrefersReducedMotion() {
      try {
        bool animEnabled = true;
        if (SystemParametersInfo(SPI_GETCLIENTAREAANIMATION, 0, out animEnabled, 0)) {
          return !animEnabled;
        }
      } catch { }
      return false;
    }
  }

  internal static class Theme {
    public static readonly Color BgCanvas = Color.FromArgb(11, 18, 24);
    public static readonly Color BgSurface = Color.FromArgb(18, 29, 39);
    public static readonly Color BgHover = Color.FromArgb(26, 42, 56);
    public static readonly Color BorderGlass = Color.FromArgb(36, 58, 76);
    public static readonly Color TextPrimary = Color.FromArgb(234, 243, 248);
    public static readonly Color TextMuted = Color.FromArgb(148, 174, 192);
    public static readonly Color AccentCyan = Color.FromArgb(105, 218, 228);
    public static readonly Color AccentCyanDim = Color.FromArgb(28, 72, 82);
    public static readonly Color AccentAmber = Color.FromArgb(245, 183, 73);
    public static readonly Color AccentCoral = Color.FromArgb(240, 106, 106);
    public static readonly Color AccentCoralBg = Color.FromArgb(68, 28, 32);
    public static readonly Color AccentSeafoam = Color.FromArgb(72, 214, 176);

    public static Button MakeButton(string text, bool primary, bool danger) {
      Button btn = new Button();
      btn.UseMnemonic = false;
      btn.Text = text;
      btn.FlatStyle = FlatStyle.Flat;
      btn.Height = 32;
      btn.Padding = new Padding(10, 0, 10, 0);
      btn.AutoSize = true;
      btn.Cursor = Cursors.Hand;
      btn.Font = new Font("Segoe UI", 9.5f, primary ? FontStyle.Bold : FontStyle.Regular);
      if (danger) {
        btn.BackColor = AccentCoralBg;
        btn.ForeColor = AccentCoral;
        btn.FlatAppearance.BorderColor = AccentCoral;
        btn.FlatAppearance.MouseOverBackColor = Color.FromArgb(92, 34, 38);
      } else if (primary) {
        btn.BackColor = AccentCyanDim;
        btn.ForeColor = AccentCyan;
        btn.FlatAppearance.BorderColor = AccentCyan;
        btn.FlatAppearance.MouseOverBackColor = Color.FromArgb(38, 92, 104);
      } else {
        btn.BackColor = BgSurface;
        btn.ForeColor = TextPrimary;
        btn.FlatAppearance.BorderColor = BorderGlass;
        btn.FlatAppearance.MouseOverBackColor = BgHover;
      }
      btn.FlatAppearance.BorderSize = 1;
      return btn;
    }
  }

  internal sealed class OceanMenuColorTable : ProfessionalColorTable {
    public override Color MenuBorder { get { return Theme.BorderGlass; } }
    public override Color MenuItemBorder { get { return Theme.AccentCyanDim; } }
    public override Color MenuItemSelected { get { return Theme.BgHover; } }
    public override Color MenuItemSelectedGradientBegin { get { return Theme.BgHover; } }
    public override Color MenuItemSelectedGradientEnd { get { return Theme.BgHover; } }
    public override Color MenuStripGradientBegin { get { return Theme.BgCanvas; } }
    public override Color MenuStripGradientEnd { get { return Theme.BgCanvas; } }
    public override Color ToolStripDropDownBackground { get { return Theme.BgSurface; } }
    public override Color ImageMarginGradientBegin { get { return Theme.BgSurface; } }
    public override Color ImageMarginGradientMiddle { get { return Theme.BgSurface; } }
    public override Color ImageMarginGradientEnd { get { return Theme.BgSurface; } }
    public override Color SeparatorDark { get { return Theme.BorderGlass; } }
    public override Color SeparatorLight { get { return Theme.BgSurface; } }
    public override Color CheckBackground { get { return Theme.AccentCyanDim; } }
    public override Color CheckSelectedBackground { get { return Theme.AccentCyanDim; } }
  }

  internal sealed class OceanMenuRenderer : ToolStripProfessionalRenderer {
    public OceanMenuRenderer() : base(new OceanMenuColorTable()) { }
    protected override void OnRenderItemText(ToolStripItemTextRenderEventArgs e) {
      e.TextColor = e.Item.Enabled ? Theme.TextPrimary : Theme.TextMuted;
      base.OnRenderItemText(e);
    }
  }

  internal sealed class SessionSummary {
    public string SessionId;
    public string TargetName;
    public int Pid;
    public long WindowId;
    public string Mode;
    public string Action;
  }

  internal sealed class ConsentPromptState {
    public string Id;
    public string Headline;
    public string Reason;
    public List<string> Lines;
    public long ExpiresAt;
  }

  internal sealed class AppState {
    public string Mode = "connecting";
    public bool CleanupPending = false;
    public string Approval = "standard";
    public string Version = "";
    public string Error = null;
    public string ContainerMode = "window";
    public bool AgentCursor = true;
    public bool ReduceMotion = false;
    public bool AutoShowPreview = false;
    public bool ShowMenuBarLabel = true;
    public bool Unbranded = false;
    public bool DemoMode = false;
    public List<SessionSummary> Sessions = new List<SessionSummary>();
    public ConsentPromptState Consent = null;
    public string UpdateMessage = null;
    public bool UpdateAvailable = false;
    public bool UpdateBusy = false;
  }

  internal sealed class AgentCursorOverlayForm : Form {
    private const int CanvasSize = 128;
    private const int TipOffset = 64;

    private readonly System.Windows.Forms.Timer animTimer;
    private float curX;
    private float curY;
    private float startX;
    private float startY;
    private float targetX;
    private float targetY;
    private DateTime glideStart;
    private double glideDurationMs;
    private DateTime lastActivity;
    private DateTime rippleStart;
    private bool hasRipple;
    private bool doubleRipple;
    private bool rightRipple;
    private bool reduceMotion;
    private bool unbranded;
    private bool demoMode;
    private bool active;

    public AgentCursorOverlayForm() {
      FormBorderStyle = FormBorderStyle.None;
      ShowInTaskbar = false;
      TopMost = true;
      StartPosition = FormStartPosition.Manual;
      Size = new Size(CanvasSize, CanvasSize);
      Location = new Point(-2000, -2000);

      animTimer = new System.Windows.Forms.Timer();
      animTimer.Interval = 16;
      animTimer.Tick += OnAnimTick;
    }

    protected override bool ShowWithoutActivation {
      get { return true; }
    }

    protected override CreateParams CreateParams {
      get {
        CreateParams cp = base.CreateParams;
        cp.ExStyle |= Native.WS_EX_LAYERED | Native.WS_EX_TRANSPARENT | Native.WS_EX_TOPMOST | Native.WS_EX_NOACTIVATE | Native.WS_EX_TOOLWINDOW;
        return cp;
      }
    }

    protected override void OnHandleCreated(EventArgs e) {
      base.OnHandleCreated(e);
      Native.ExcludeFromCapture(Handle);
    }

    public void ShowCursorEvent(int x, int y, string kind, bool click, int clicks, int glideMs, bool reduce, bool unbrandedMode, bool demo) {
      reduceMotion = reduce || Native.SystemPrefersReducedMotion();
      demoMode = demo;
      unbranded = unbrandedMode || demo;
      DateTime now = DateTime.UtcNow;
      if (!active || reduceMotion || glideMs <= 0) {
        curX = x;
        curY = y;
        startX = x;
        startY = y;
        targetX = x;
        targetY = y;
        glideDurationMs = 0;
      } else {
        startX = curX;
        startY = curY;
        targetX = x;
        targetY = y;
        glideStart = now;
        glideDurationMs = Math.Min(450, Math.Max(40, glideMs));
      }
      if (click && !reduceMotion && !demoMode) {
        hasRipple = true;
        rippleStart = now;
        doubleRipple = clicks >= 2;
        rightRipple = String.Equals(kind, "right_click", StringComparison.OrdinalIgnoreCase);
      } else {
        hasRipple = false;
      }
      lastActivity = now;
      active = true;
      if (!IsHandleCreated) CreateHandle();
      Native.SetCaptureExclusion(Handle, !demoMode);
      if (!Visible) Show();
      RenderFrame(now);
      if (!animTimer.Enabled) animTimer.Start();
    }

    public void HideImmediately() {
      active = false;
      animTimer.Stop();
      if (Visible) Hide();
    }

    public void UpdateDisplayMode(bool unbrandedMode, bool demo) {
      demoMode = demo;
      unbranded = unbrandedMode || demo;
      if (IsHandleCreated) Native.SetCaptureExclusion(Handle, !demoMode);
      if (active && Visible) RenderFrame(DateTime.UtcNow);
    }

    protected override void Dispose(bool disposing) {
      if (disposing) {
        try { animTimer.Stop(); animTimer.Dispose(); } catch { }
      }
      base.Dispose(disposing);
    }

    private void OnAnimTick(object sender, EventArgs e) {
      if (!active) {
        animTimer.Stop();
        return;
      }
      DateTime now = DateTime.UtcNow;
      double idleMs = (now - lastActivity).TotalMilliseconds;
      double maxIdleMs = demoMode ? 15000.0 : 2400.0;
      if (idleMs > maxIdleMs) {
        HideImmediately();
        return;
      }
      if (glideDurationMs > 0) {
        double t = Math.Min(1.0, (now - glideStart).TotalMilliseconds / glideDurationMs);
        double eased = 1.0 - Math.Pow(1.0 - t, 3.0);
        curX = (float)(startX + (targetX - startX) * eased);
        curY = (float)(startY + (targetY - startY) * eased);
        if (t >= 1.0) glideDurationMs = 0;
      }
      RenderFrame(now);
    }

    private void RenderFrame(DateTime now) {
      double idleMs = (now - lastActivity).TotalMilliseconds;
      double fadeStartMs = demoMode ? 14200.0 : 1600.0;
      double alphaScale = idleMs <= fadeStartMs ? 1.0 : Math.Max(0.0, 1.0 - (idleMs - fadeStartMs) / 800.0);
      byte masterAlpha = (byte)Math.Max(0, Math.Min(255, (int)Math.Round(255 * alphaScale)));
      if (masterAlpha == 0) return;

      using (Bitmap bmp = new Bitmap(CanvasSize, CanvasSize, PixelFormat.Format32bppPArgb)) {
        using (Graphics g = Graphics.FromImage(bmp)) {
          g.SmoothingMode = SmoothingMode.AntiAlias;
          g.Clear(Color.Transparent);

          if (hasRipple) {
            double rt = (now - rippleStart).TotalMilliseconds / 420.0;
            if (rt >= 1.0) {
              hasRipple = false;
            } else {
              Color baseColor = rightRipple ? Theme.AccentAmber : (unbranded ? Color.FromArgb(230, 236, 244) : Theme.AccentCyan);
              int ra = (int)Math.Round((1.0 - rt) * 210);
              float radius = (float)(8.0 + rt * 28.0);
              using (Pen pen = new Pen(Color.FromArgb(ra, baseColor), 2.4f)) {
                g.DrawEllipse(pen, TipOffset - radius, TipOffset - radius, radius * 2, radius * 2);
              }
              if (doubleRipple && rt > 0.18) {
                double rt2 = Math.Min(1.0, (rt - 0.18) / 0.82);
                int ra2 = (int)Math.Round((1.0 - rt2) * 185);
                float r2 = (float)(6.0 + rt2 * 22.0);
                using (Pen pen2 = new Pen(Color.FromArgb(ra2, baseColor), 1.8f)) {
                  g.DrawEllipse(pen2, TipOffset - r2, TipOffset - r2, r2 * 2, r2 * 2);
                }
              }
            }
          }

          if (!unbranded) {
            using (GraphicsPath glowPath = new GraphicsPath()) {
              glowPath.AddEllipse(TipOffset - 10, TipOffset - 10, 26, 26);
              using (PathGradientBrush pgb = new PathGradientBrush(glowPath)) {
                pgb.CenterColor = Color.FromArgb(90, Theme.AccentCyan);
                pgb.SurroundColors = new Color[] { Color.FromArgb(0, Theme.AccentCyan) };
                g.FillPath(pgb, glowPath);
              }
            }
          }

          PointF[] arrow = new PointF[] {
            new PointF(TipOffset, TipOffset),
            new PointF(TipOffset, TipOffset + 22f),
            new PointF(TipOffset + 5.5f, TipOffset + 17.5f),
            new PointF(TipOffset + 10.5f, TipOffset + 25.5f),
            new PointF(TipOffset + 13.8f, TipOffset + 23.8f),
            new PointF(TipOffset + 8.8f, TipOffset + 15.8f),
            new PointF(TipOffset + 16.2f, TipOffset + 15.2f),
          };
          using (Pen haloPen = new Pen(Color.FromArgb(235, 255, 255, 255), 3.4f)) {
            haloPen.LineJoin = LineJoin.Round;
            g.DrawPolygon(haloPen, arrow);
          }
          using (SolidBrush fill = new SolidBrush(unbranded ? Color.FromArgb(255, 16, 16, 16) : Theme.AccentCyan)) {
            g.FillPolygon(fill, arrow);
          }
          using (Pen outline = new Pen(Color.FromArgb(245, 8, 26, 36), 1.3f)) {
            outline.LineJoin = LineJoin.Round;
            g.DrawPolygon(outline, arrow);
          }
        }

        ApplyLayeredBitmap(bmp, (int)Math.Round(curX) - TipOffset, (int)Math.Round(curY) - TipOffset, masterAlpha);
      }
    }

    private void ApplyLayeredBitmap(Bitmap bmp, int x, int y, byte alpha) {
      IntPtr screenDc = Native.GetDC(IntPtr.Zero);
      if (screenDc == IntPtr.Zero) return;
      IntPtr memDc = Native.CreateCompatibleDC(screenDc);
      if (memDc == IntPtr.Zero) {
        Native.ReleaseDC(IntPtr.Zero, screenDc);
        return;
      }
      IntPtr hBitmap = IntPtr.Zero;
      IntPtr oldBitmap = IntPtr.Zero;
      try {
        hBitmap = bmp.GetHbitmap(Color.FromArgb(0));
        oldBitmap = Native.SelectObject(memDc, hBitmap);
        Native.SIZE size = new Native.SIZE { cx = bmp.Width, cy = bmp.Height };
        Native.POINT src = new Native.POINT { X = 0, Y = 0 };
        Native.POINT dst = new Native.POINT { X = x, Y = y };
        Native.BLENDFUNCTION blend = new Native.BLENDFUNCTION {
          BlendOp = Native.AC_SRC_OVER,
          BlendFlags = 0,
          SourceConstantAlpha = alpha,
          AlphaFormat = Native.AC_SRC_ALPHA,
        };
        Native.UpdateLayeredWindow(Handle, screenDc, ref dst, ref size, memDc, ref src, 0, ref blend, Native.ULW_ALPHA);
      } finally {
        if (oldBitmap != IntPtr.Zero) Native.SelectObject(memDc, oldBitmap);
        if (hBitmap != IntPtr.Zero) Native.DeleteObject(hBitmap);
        Native.DeleteDC(memDc);
        Native.ReleaseDC(IntPtr.Zero, screenDc);
      }
    }
  }

  internal sealed class FloatingPreviewForm : Form {
    private readonly Action onFocus;
    private readonly Action onPark;
    private readonly Action onPauseResume;
    private readonly Action onStop;
    private readonly Action onHide;

    private readonly Label titleLabel;
    private readonly Label modeLabel;
    private readonly Panel statusDot;
    private readonly Button focusBtn;
    private readonly Button pauseBtn;
    private readonly Button stopBtn;
    private readonly Button closeBtn;
    private readonly PictureBox canvas;
    private readonly System.Windows.Forms.Timer captureTimer;

    private long targetHwnd;
    private string targetName;
    private string appMode = "ready";
    private Bitmap currentBitmap;
    private Point? lastCursor;

    public FloatingPreviewForm(Action onFocus, Action onPark, Action onPauseResume, Action onStop, Action onHide) {
      this.onFocus = onFocus;
      this.onPark = onPark;
      this.onPauseResume = onPauseResume;
      this.onStop = onStop;
      this.onHide = onHide;

      FormBorderStyle = FormBorderStyle.None;
      ShowInTaskbar = false;
      TopMost = true;
      StartPosition = FormStartPosition.Manual;
      BackColor = Theme.BgCanvas;
      Size = new Size(340, 248);
      Padding = new Padding(1);

      Screen primary = Screen.PrimaryScreen;
      Rectangle wa = primary != null ? primary.WorkingArea : new Rectangle(0, 0, 1280, 720);
      Location = new Point(wa.Right - Width - 20, wa.Bottom - Height - 20);

      Panel outer = new Panel();
      outer.Dock = DockStyle.Fill;
      outer.BackColor = Theme.BgCanvas;
      outer.Paint += delegate(object s, PaintEventArgs e) {
        using (Pen p = new Pen(Theme.BorderGlass, 1)) {
          e.Graphics.DrawRectangle(p, 0, 0, outer.Width - 1, outer.Height - 1);
        }
      };

      Panel header = new Panel();
      header.Dock = DockStyle.Top;
      header.Height = 36;
      header.BackColor = Theme.BgSurface;
      header.Padding = new Padding(10, 0, 6, 0);
      header.MouseDown += OnHeaderMouseDown;

      statusDot = new Panel();
      statusDot.Size = new Size(8, 8);
      statusDot.Location = new Point(10, 14);
      statusDot.BackColor = Theme.AccentCyan;

      titleLabel = new Label();
      titleLabel.UseMnemonic = false;
      titleLabel.Text = "Codewhale Computer Use";
      titleLabel.ForeColor = Theme.TextPrimary;
      titleLabel.Font = new Font("Segoe UI", 9f, FontStyle.Bold);
      titleLabel.AutoEllipsis = true;
      titleLabel.Location = new Point(24, 9);
      titleLabel.Size = new Size(268, 18);
      titleLabel.MouseDown += OnHeaderMouseDown;

      closeBtn = new Button();
      closeBtn.Text = "\u00d7";
      closeBtn.FlatStyle = FlatStyle.Flat;
      closeBtn.FlatAppearance.BorderSize = 0;
      closeBtn.ForeColor = Theme.TextMuted;
      closeBtn.BackColor = Theme.BgSurface;
      closeBtn.Font = new Font("Segoe UI", 11f, FontStyle.Bold);
      closeBtn.Size = new Size(28, 28);
      closeBtn.Location = new Point(Width - 34, 4);
      closeBtn.Anchor = AnchorStyles.Top | AnchorStyles.Right;
      closeBtn.Cursor = Cursors.Hand;
      closeBtn.Click += delegate { if (this.onHide != null) this.onHide(); };

      header.Controls.Add(statusDot);
      header.Controls.Add(titleLabel);
      header.Controls.Add(closeBtn);

      Panel footer = new Panel();
      footer.Dock = DockStyle.Bottom;
      footer.Height = 38;
      footer.BackColor = Theme.BgSurface;
      footer.Padding = new Padding(8, 5, 8, 5);

      modeLabel = new Label();
      modeLabel.Text = "Click preview to focus";
      modeLabel.ForeColor = Theme.TextMuted;
      modeLabel.Font = new Font("Segoe UI", 8f);
      modeLabel.Location = new Point(8, 11);
      modeLabel.Size = new Size(118, 16);

      FlowLayoutPanel btns = new FlowLayoutPanel();
      btns.Dock = DockStyle.Right;
      btns.FlowDirection = FlowDirection.LeftToRight;
      btns.AutoSize = true;
      btns.WrapContents = false;
      btns.BackColor = Color.Transparent;

      focusBtn = Theme.MakeButton("Focus", true, false);
      focusBtn.Height = 26;
      focusBtn.Font = new Font("Segoe UI", 8.5f, FontStyle.Bold);
      focusBtn.Click += delegate { if (this.onFocus != null) this.onFocus(); };

      pauseBtn = Theme.MakeButton("Pause", false, false);
      pauseBtn.Height = 26;
      pauseBtn.Font = new Font("Segoe UI", 8.5f);
      pauseBtn.Click += delegate { if (this.onPauseResume != null) this.onPauseResume(); };

      stopBtn = Theme.MakeButton("Stop", false, true);
      stopBtn.Height = 26;
      stopBtn.Font = new Font("Segoe UI", 8.5f, FontStyle.Bold);
      stopBtn.Click += delegate { if (this.onStop != null) this.onStop(); };

      btns.Controls.Add(focusBtn);
      btns.Controls.Add(pauseBtn);
      btns.Controls.Add(stopBtn);
      footer.Controls.Add(modeLabel);
      footer.Controls.Add(btns);

      canvas = new PictureBox();
      canvas.Dock = DockStyle.Fill;
      canvas.BackColor = Color.FromArgb(8, 13, 18);
      canvas.SizeMode = PictureBoxSizeMode.Zoom;
      canvas.Cursor = Cursors.Hand;
      canvas.Click += delegate { if (this.onFocus != null) this.onFocus(); };

      outer.Controls.Add(canvas);
      outer.Controls.Add(footer);
      outer.Controls.Add(header);
      Controls.Add(outer);

      captureTimer = new System.Windows.Forms.Timer();
      captureTimer.Interval = 280;
      captureTimer.Tick += OnCaptureTick;
    }

    protected override bool ShowWithoutActivation {
      get { return true; }
    }

    protected override CreateParams CreateParams {
      get {
        CreateParams cp = base.CreateParams;
        cp.ExStyle |= Native.WS_EX_TOPMOST | Native.WS_EX_NOACTIVATE | Native.WS_EX_TOOLWINDOW;
        return cp;
      }
    }

    protected override void OnHandleCreated(EventArgs e) {
      base.OnHandleCreated(e);
      Native.ExcludeFromCapture(Handle);
    }

    private void OnHeaderMouseDown(object sender, MouseEventArgs e) {
      if (e.Button == MouseButtons.Left) {
        Native.ReleaseCapture();
        Native.SendMessage(Handle, Native.WM_NCLBUTTONDOWN, Native.HTCAPTION, 0);
      }
    }

    public void UpdateCursor(int x, int y) {
      lastCursor = new Point(x, y);
    }

    public void UpdateState(AppState state) {
      appMode = state.Mode;
      SessionSummary active = state.Sessions.Count > 0 ? state.Sessions[0] : null;
      targetHwnd = active != null ? active.WindowId : 0;
      targetName = active != null ? active.TargetName : null;

      if (appMode == "paused") {
        statusDot.BackColor = Theme.AccentAmber;
        titleLabel.Text = state.Unbranded ? "Computer Use \u2014 Paused" : "Codewhale CU \u2014 Paused";
        pauseBtn.Text = "Resume";
      } else if (appMode == "stopped") {
        statusDot.BackColor = Theme.AccentCoral;
        titleLabel.Text = state.Unbranded ? "Computer Use \u2014 Stopped" : "Codewhale CU \u2014 Stopped";
        pauseBtn.Text = "Resume";
      } else if (!String.IsNullOrEmpty(targetName) && active != null && active.Mode == "observing") {
        statusDot.BackColor = Theme.AccentCyan;
        titleLabel.Text = (state.Unbranded ? "Observing " : "Codewhale is observing ") + targetName;
        pauseBtn.Text = "Pause";
      } else if (!String.IsNullOrEmpty(targetName)) {
        statusDot.BackColor = Theme.AccentCyan;
        titleLabel.Text = (state.Unbranded ? "Using " : "Codewhale is using ") + targetName;
        pauseBtn.Text = "Pause";
      } else {
        statusDot.BackColor = Theme.AccentSeafoam;
        titleLabel.Text = state.Unbranded ? "Computer Use" : "Codewhale Computer Use";
        pauseBtn.Text = "Pause";
      }
      bool operable = active != null && active.Mode != "observing" && appMode == "ready";
      focusBtn.Enabled = operable;
      modeLabel.Text = active != null && active.Mode == "observing"
        ? "Observing (read-only)"
        : (active != null ? "Click preview to focus" : "Waiting for active app");
    }

    public void ShowPreview() {
      if (!IsHandleCreated) CreateHandle();
      Native.ExcludeFromCapture(Handle);
      if (!Visible) Show();
      if (!captureTimer.Enabled) captureTimer.Start();
      CaptureOnce();
    }

    public void HidePreview() {
      captureTimer.Stop();
      if (Visible) Hide();
    }

    protected override void Dispose(bool disposing) {
      if (disposing) {
        try { captureTimer.Stop(); captureTimer.Dispose(); } catch { }
        try {
          canvas.Image = null;
          if (currentBitmap != null) { currentBitmap.Dispose(); currentBitmap = null; }
        } catch { }
      }
      base.Dispose(disposing);
    }

    private void OnCaptureTick(object sender, EventArgs e) {
      if (!Visible) {
        captureTimer.Stop();
        return;
      }
      CaptureOnce();
    }

    private void CaptureOnce() {
      if (targetHwnd <= 0) return;
      IntPtr hwnd = new IntPtr(targetHwnd);
      if (!Native.IsWindow(hwnd) || Native.IsIconic(hwnd)) return;
      Native.RECT r;
      if (!Native.GetWindowRect(hwnd, out r)) return;
      Native.RECT ext;
      bool hasExt = Native.DwmGetWindowAttribute(hwnd, Native.DWMWA_EXTENDED_FRAME_BOUNDS, out ext, Marshal.SizeOf(typeof(Native.RECT))) == 0
        && ext.Right > ext.Left && ext.Bottom > ext.Top;
      if (!hasExt) ext = r;
      int w = r.Right - r.Left;
      int h = r.Bottom - r.Top;
      if (w <= 0 || h <= 0) return;

      Bitmap raw = null;
      Bitmap scaled = null;
      try {
        raw = new Bitmap(w, h, PixelFormat.Format32bppArgb);
        bool ok = false;
        using (Graphics g = Graphics.FromImage(raw)) {
          IntPtr hdc = g.GetHdc();
          try {
            ok = Native.PrintWindow(hwnd, hdc, Native.PW_RENDERFULLCONTENT);
            if (!ok) ok = Native.PrintWindow(hwnd, hdc, 0);
          } finally {
            g.ReleaseHdc(hdc);
          }
        }
        if (!ok) {
          raw.Dispose();
          return;
        }
        int cx = Math.Max(0, ext.Left - r.Left);
        int cy = Math.Max(0, ext.Top - r.Top);
        int cw = Math.Min(w - cx, ext.Right - ext.Left);
        int ch = Math.Min(h - cy, ext.Bottom - ext.Top);
        if (cw <= 0 || ch <= 0) { cx = 0; cy = 0; cw = w; ch = h; ext = r; }
        int tw = 640;
        int th = Math.Max(1, (int)Math.Round(ch * ((double)tw / (double)cw)));
        scaled = new Bitmap(tw, th, PixelFormat.Format32bppArgb);
        using (Graphics sg = Graphics.FromImage(scaled)) {
          sg.InterpolationMode = InterpolationMode.HighQualityBilinear;
          sg.DrawImage(raw, new Rectangle(0, 0, tw, th), new Rectangle(cx, cy, cw, ch), GraphicsUnit.Pixel);
          if (lastCursor.HasValue && lastCursor.Value.X >= ext.Left && lastCursor.Value.X <= ext.Right
              && lastCursor.Value.Y >= ext.Top && lastCursor.Value.Y <= ext.Bottom) {
            float px = (float)((lastCursor.Value.X - ext.Left) * ((double)tw / (double)cw));
            float py = (float)((lastCursor.Value.Y - ext.Top) * ((double)th / (double)ch));
            using (SolidBrush b = new SolidBrush(Theme.AccentCyan)) {
              sg.FillEllipse(b, px - 5, py - 5, 10, 10);
            }
            using (Pen pen = new Pen(Color.White, 1.5f)) {
              sg.DrawEllipse(pen, px - 5, py - 5, 10, 10);
            }
          }
        }
        raw.Dispose();
        raw = null;
        Bitmap old = currentBitmap;
        currentBitmap = scaled;
        scaled = null;
        canvas.Image = currentBitmap;
        if (old != null) old.Dispose();
      } catch {
        if (raw != null) raw.Dispose();
        if (scaled != null) scaled.Dispose();
      }
    }
  }

  internal sealed class ConsentDialogForm : Form {
    public readonly string PromptId;
    private readonly Action<string, bool> onDecision;
    private bool decided;

    public ConsentDialogForm(ConsentPromptState prompt, bool unbranded, Action<string, bool> onDecision) {
      PromptId = prompt.Id;
      this.onDecision = onDecision;

      Text = unbranded ? "Computer Use \u2014 Approval" : "Codewhale Computer Use \u2014 Approval";
      FormBorderStyle = FormBorderStyle.FixedDialog;
      MaximizeBox = false;
      MinimizeBox = false;
      TopMost = true;
      StartPosition = FormStartPosition.CenterScreen;
      BackColor = Theme.BgCanvas;
      ForeColor = Theme.TextPrimary;
      ClientSize = new Size(460, 250);
      Padding = new Padding(20);

      Label head = new Label();
      head.UseMnemonic = false;
      string rawHead = prompt.Headline ?? "Allow Computer Use access?";
      head.Text = unbranded ? NeutralizeBrand(rawHead) : rawHead;
      head.Font = new Font("Segoe UI", 11.5f, FontStyle.Bold);
      head.ForeColor = Theme.TextPrimary;
      head.Dock = DockStyle.Top;
      head.AutoSize = false;
      head.Height = 46;

      TextBox details = new TextBox();
      details.Multiline = true;
      details.ReadOnly = true;
      details.BorderStyle = BorderStyle.FixedSingle;
      details.BackColor = Theme.BgSurface;
      details.ForeColor = Theme.TextMuted;
      details.Font = new Font("Segoe UI", 9.5f);
      string rawLines = prompt.Lines != null ? String.Join(Environment.NewLine, prompt.Lines.ToArray()) : "";
      details.Text = unbranded ? NeutralizeBrand(rawLines) : rawLines;
      details.Dock = DockStyle.Fill;
      details.TabStop = false;

      FlowLayoutPanel footer = new FlowLayoutPanel();
      footer.Dock = DockStyle.Bottom;
      footer.FlowDirection = FlowDirection.RightToLeft;
      footer.Height = 46;
      footer.Padding = new Padding(0, 10, 0, 0);

      Button denyBtn = Theme.MakeButton("Deny", false, true);
      Button allowBtn = Theme.MakeButton("Allow", true, false);
      denyBtn.Click += delegate { Decide(false); };
      allowBtn.Click += delegate { Decide(true); };

      footer.Controls.Add(denyBtn);
      footer.Controls.Add(allowBtn);

      Controls.Add(details);
      Controls.Add(footer);
      Controls.Add(head);

      AcceptButton = denyBtn;
      CancelButton = denyBtn;
    }

    private static string NeutralizeBrand(string text) {
      if (String.IsNullOrEmpty(text)) return text;
      string s = text;
      s = System.Text.RegularExpressions.Regex.Replace(s, "Codewhale Computer Use", "Computer Use", System.Text.RegularExpressions.RegexOptions.IgnoreCase);
      s = System.Text.RegularExpressions.Regex.Replace(s, "Codewhale Desktop", "Desktop", System.Text.RegularExpressions.RegexOptions.IgnoreCase);
      s = System.Text.RegularExpressions.Regex.Replace(s, "Codewhale", "Computer Use", System.Text.RegularExpressions.RegexOptions.IgnoreCase);
      return s;
    }

    protected override void OnHandleCreated(EventArgs e) {
      base.OnHandleCreated(e);
      Native.ApplyDarkTitleBar(Handle);
    }

    protected override void OnFormClosing(FormClosingEventArgs e) {
      if (!decided) {
        decided = true;
        if (onDecision != null) onDecision(PromptId, false);
      }
      base.OnFormClosing(e);
    }

    private void Decide(bool allow) {
      if (decided) return;
      decided = true;
      if (onDecision != null) onDecision(PromptId, allow);
      Close();
    }
  }

  internal sealed class ControlPanelForm : Form {
    private readonly Action<Dictionary<string, object>> sendCommand;
    private readonly Action togglePreview;
    private readonly Action quitApp;

    private readonly Label titleLabel;
    private readonly Label versionLabel;
    private readonly Label statusBadge;
    private readonly Label sessionSummaryLabel;
    private readonly Label errorLabel;
    private readonly Button focusBtn;
    private readonly Button backgroundBtn;
    private readonly Button pauseBtn;
    private readonly Button stopBtn;
    private readonly Button previewBtn;
    private readonly ComboBox modeCombo;
    private readonly Label modeDescLabel;
    private readonly ComboBox approvalCombo;
    private readonly Label approvalDescLabel;
    private readonly CheckBox cursorCheck;
    private readonly CheckBox reduceMotionCheck;
    private readonly CheckBox autoPreviewCheck;
    private readonly CheckBox unbrandedCheck;
    private readonly CheckBox demoModeCheck;
    private readonly Label updateLabel;
    private readonly Button updateBtn;
    private readonly Icon brandedIcon;
    private readonly Icon neutralIcon;

    private bool suppressControlEvents;
    private string currentMode = "connecting";
    private string activeSessionId;
    public bool AllowExit;

    public ControlPanelForm(Icon appIcon, Icon neutralAppIcon, Action<Dictionary<string, object>> sendCommand, Action togglePreview, Action quitApp) {
      this.sendCommand = sendCommand;
      this.togglePreview = togglePreview;
      this.quitApp = quitApp;
      this.brandedIcon = appIcon;
      this.neutralIcon = neutralAppIcon;

      Text = "Codewhale Computer Use";
      if (appIcon != null) Icon = appIcon;
      FormBorderStyle = FormBorderStyle.FixedSingle;
      MaximizeBox = false;
      StartPosition = FormStartPosition.CenterScreen;
      BackColor = Theme.BgCanvas;
      ForeColor = Theme.TextPrimary;
      ClientSize = new Size(524, 594);

      Panel root = new Panel();
      root.Dock = DockStyle.Fill;
      root.Padding = new Padding(18);
      root.BackColor = Theme.BgCanvas;

      Panel header = new Panel();
      header.Dock = DockStyle.Top;
      header.Height = 56;
      header.BackColor = Color.Transparent;

      titleLabel = new Label();
      titleLabel.UseMnemonic = false;
      titleLabel.Text = "Codewhale Computer Use";
      titleLabel.Font = new Font("Segoe UI", 13.5f, FontStyle.Bold);
      titleLabel.ForeColor = Theme.TextPrimary;
      titleLabel.Location = new Point(0, 2);
      titleLabel.AutoSize = true;

      versionLabel = new Label();
      versionLabel.UseMnemonic = false;
      versionLabel.Text = "Windows Desktop Helper";
      versionLabel.Font = new Font("Segoe UI", 9f);
      versionLabel.ForeColor = Theme.TextMuted;
      versionLabel.Location = new Point(1, 29);
      versionLabel.AutoSize = true;

      statusBadge = new Label();
      statusBadge.UseMnemonic = false;
      statusBadge.Text = "Connecting\u2026";
      statusBadge.Font = new Font("Segoe UI", 9f, FontStyle.Bold);
      statusBadge.ForeColor = Theme.AccentCyan;
      statusBadge.BackColor = Theme.AccentCyanDim;
      statusBadge.AutoSize = true;
      statusBadge.Padding = new Padding(10, 4, 10, 4);
      statusBadge.Location = new Point(386, 12);
      statusBadge.Anchor = AnchorStyles.Top | AnchorStyles.Right;

      header.Controls.Add(titleLabel);
      header.Controls.Add(versionLabel);
      header.Controls.Add(statusBadge);

      Panel controlsCard = MakeCard(110);
      Label secTitle = MakeSectionTitle("Live Session & Controls");
      secTitle.Location = new Point(14, 11);

      previewBtn = Theme.MakeButton("Mini preview", false, false);
      previewBtn.Height = 25;
      previewBtn.Font = new Font("Segoe UI", 8.5f);
      previewBtn.Padding = new Padding(8, 0, 8, 0);
      previewBtn.Location = new Point(368, 7);
      previewBtn.Anchor = AnchorStyles.Top | AnchorStyles.Right;
      previewBtn.Click += delegate { if (this.togglePreview != null) this.togglePreview(); };

      sessionSummaryLabel = new Label();
      sessionSummaryLabel.UseMnemonic = false;
      sessionSummaryLabel.Text = "Ready \u2014 waiting for an MCP host to connect.";
      sessionSummaryLabel.ForeColor = Theme.TextMuted;
      sessionSummaryLabel.Font = new Font("Segoe UI", 9f);
      sessionSummaryLabel.Location = new Point(14, 38);
      sessionSummaryLabel.Size = new Size(458, 20);
      sessionSummaryLabel.AutoEllipsis = true;

      FlowLayoutPanel actionRow = new FlowLayoutPanel();
      actionRow.Location = new Point(11, 64);
      actionRow.Size = new Size(466, 36);
      actionRow.FlowDirection = FlowDirection.LeftToRight;
      actionRow.WrapContents = false;
      actionRow.BackColor = Color.Transparent;

      focusBtn = Theme.MakeButton("Focus app", true, false);
      focusBtn.Visible = false;
      focusBtn.Click += delegate {
        if (!String.IsNullOrEmpty(activeSessionId)) {
          this.sendCommand(new Dictionary<string, object> { { "command", "focus_session" }, { "sessionId", activeSessionId } });
        }
      };

      backgroundBtn = Theme.MakeButton("Background", false, false);
      backgroundBtn.Visible = false;
      backgroundBtn.Click += delegate {
        if (!String.IsNullOrEmpty(activeSessionId)) {
          this.sendCommand(new Dictionary<string, object> { { "command", "park_session" }, { "sessionId", activeSessionId } });
        }
      };

      pauseBtn = Theme.MakeButton("Pause", false, false);
      pauseBtn.Click += delegate {
        string cmd = currentMode == "ready" ? "pause" : "resume";
        this.sendCommand(new Dictionary<string, object> { { "command", cmd } });
      };

      stopBtn = Theme.MakeButton("Stop", false, true);
      stopBtn.Click += delegate {
        this.sendCommand(new Dictionary<string, object> { { "command", "stop" } });
      };

      actionRow.Controls.Add(focusBtn);
      actionRow.Controls.Add(backgroundBtn);
      actionRow.Controls.Add(pauseBtn);
      actionRow.Controls.Add(stopBtn);

      controlsCard.Controls.Add(secTitle);
      controlsCard.Controls.Add(previewBtn);
      controlsCard.Controls.Add(sessionSummaryLabel);
      controlsCard.Controls.Add(actionRow);

      Panel settingsCard = MakeCard(306);
      Label settingsTitle = MakeSectionTitle("Quick Settings");
      settingsTitle.Location = new Point(14, 10);

      Label modeLbl = new Label();
      modeLbl.UseMnemonic = false;
      modeLbl.Text = "Background mode";
      modeLbl.ForeColor = Theme.TextPrimary;
      modeLbl.Font = new Font("Segoe UI", 9.5f, FontStyle.Bold);
      modeLbl.Location = new Point(14, 40);
      modeLbl.AutoSize = true;

      modeCombo = new ComboBox();
      modeCombo.DropDownStyle = ComboBoxStyle.DropDownList;
      modeCombo.BackColor = Theme.BgCanvas;
      modeCombo.ForeColor = Theme.TextPrimary;
      modeCombo.FlatStyle = FlatStyle.Flat;
      modeCombo.Location = new Point(182, 37);
      modeCombo.Width = 290;
      modeCombo.Items.Add("Background Window (Recommended)");
      modeCombo.Items.Add("Direct (No Container)");
      modeCombo.SelectedIndex = 0;
      modeCombo.SelectedIndexChanged += delegate {
        if (suppressControlEvents) return;
        string mode = modeCombo.SelectedIndex == 1 ? "off" : "window";
        this.sendCommand(new Dictionary<string, object> {
          { "command", "set_settings" },
          { "settings", new Dictionary<string, object> { { "containerMode", mode } } }
        });
      };

      modeDescLabel = new Label();
      modeDescLabel.UseMnemonic = false;
      modeDescLabel.Text = "Streams and captures windows behind your active app with instant click-to-focus.";
      modeDescLabel.ForeColor = Theme.TextMuted;
      modeDescLabel.Font = new Font("Segoe UI", 8.5f);
      modeDescLabel.Location = new Point(14, 67);
      modeDescLabel.Size = new Size(458, 30);

      Label apprLbl = new Label();
      apprLbl.UseMnemonic = false;
      apprLbl.Text = "Approval mode";
      apprLbl.ForeColor = Theme.TextPrimary;
      apprLbl.Font = new Font("Segoe UI", 9.5f, FontStyle.Bold);
      apprLbl.Location = new Point(14, 104);
      apprLbl.AutoSize = true;

      approvalCombo = new ComboBox();
      approvalCombo.DropDownStyle = ComboBoxStyle.DropDownList;
      approvalCombo.BackColor = Theme.BgCanvas;
      approvalCombo.ForeColor = Theme.TextPrimary;
      approvalCombo.FlatStyle = FlatStyle.Flat;
      approvalCombo.Location = new Point(182, 101);
      approvalCombo.Width = 290;
      approvalCombo.Items.Add("Standard (No per-app prompt)");
      approvalCombo.Items.Add("Strict (Prompt per app)");
      approvalCombo.SelectedIndex = 0;
      approvalCombo.SelectedIndexChanged += delegate {
        if (suppressControlEvents) return;
        string m = approvalCombo.SelectedIndex == 1 ? "strict" : "standard";
        this.sendCommand(new Dictionary<string, object> { { "command", "set_approval_mode" }, { "mode", m } });
      };

      approvalDescLabel = new Label();
      approvalDescLabel.UseMnemonic = false;
      approvalDescLabel.Text = "Standard: starts without prompting per app. Pause or Stop ends access immediately.";
      approvalDescLabel.ForeColor = Theme.TextMuted;
      approvalDescLabel.Font = new Font("Segoe UI", 8.5f);
      approvalDescLabel.Location = new Point(14, 131);
      approvalDescLabel.Size = new Size(458, 30);

      cursorCheck = MakeCheck("Show Codewhale cursor overlay", 168);
      cursorCheck.CheckedChanged += delegate {
        if (suppressControlEvents) return;
        this.sendCommand(new Dictionary<string, object> {
          { "command", "set_settings" },
          { "settings", new Dictionary<string, object> { { "agentCursor", cursorCheck.Checked } } }
        });
      };

      reduceMotionCheck = MakeCheck("Hold still (reduce motion & ripples)", 194);
      reduceMotionCheck.CheckedChanged += delegate {
        if (suppressControlEvents) return;
        this.sendCommand(new Dictionary<string, object> {
          { "command", "set_settings" },
          { "settings", new Dictionary<string, object> { { "reduceMotion", reduceMotionCheck.Checked } } }
        });
      };

      autoPreviewCheck = MakeCheck("Auto-show floating mini preview", 220);
      autoPreviewCheck.CheckedChanged += delegate {
        if (suppressControlEvents) return;
        this.sendCommand(new Dictionary<string, object> {
          { "command", "set_settings" },
          { "settings", new Dictionary<string, object> { { "autoShowPreview", autoPreviewCheck.Checked } } }
        });
      };

      unbrandedCheck = MakeCheck("Unbranded mode (hide branding)", 246);
      unbrandedCheck.CheckedChanged += delegate {
        if (suppressControlEvents) return;
        this.sendCommand(new Dictionary<string, object> {
          { "command", "set_settings" },
          { "settings", new Dictionary<string, object> { { "unbranded", unbrandedCheck.Checked } } }
        });
      };

      demoModeCheck = MakeCheck("Demo mode (neutral 2nd cursor, human typing & clean screen)", 272);
      demoModeCheck.CheckedChanged += delegate {
        if (suppressControlEvents) return;
        this.sendCommand(new Dictionary<string, object> {
          { "command", "set_settings" },
          { "settings", new Dictionary<string, object> { { "demoMode", demoModeCheck.Checked } } }
        });
      };

      settingsCard.Controls.Add(settingsTitle);
      settingsCard.Controls.Add(modeLbl);
      settingsCard.Controls.Add(modeCombo);
      settingsCard.Controls.Add(modeDescLabel);
      settingsCard.Controls.Add(apprLbl);
      settingsCard.Controls.Add(approvalCombo);
      settingsCard.Controls.Add(approvalDescLabel);
      settingsCard.Controls.Add(cursorCheck);
      settingsCard.Controls.Add(reduceMotionCheck);
      settingsCard.Controls.Add(autoPreviewCheck);
      settingsCard.Controls.Add(unbrandedCheck);
      settingsCard.Controls.Add(demoModeCheck);

      errorLabel = new Label();
      errorLabel.UseMnemonic = false;
      errorLabel.Text = "";
      errorLabel.ForeColor = Theme.AccentCoral;
      errorLabel.Font = new Font("Segoe UI", 8.5f);
      errorLabel.Dock = DockStyle.Top;
      errorLabel.Height = 22;

      Panel footer = new Panel();
      footer.Dock = DockStyle.Bottom;
      footer.Height = 36;
      footer.BackColor = Color.Transparent;

      updateLabel = new Label();
      updateLabel.UseMnemonic = false;
      updateLabel.Text = "Closing hides to system tray.";
      updateLabel.ForeColor = Theme.TextMuted;
      updateLabel.Font = new Font("Segoe UI", 8.5f);
      updateLabel.Location = new Point(0, 9);
      updateLabel.Size = new Size(300, 18);
      updateLabel.AutoEllipsis = true;

      updateBtn = Theme.MakeButton("Updates", false, false);
      updateBtn.Height = 28;
      updateBtn.Location = new Point(316, 4);
      updateBtn.Click += delegate {
        this.sendCommand(new Dictionary<string, object> { { "command", "updates" } });
      };

      Button quitBtn = Theme.MakeButton("Quit", false, true);
      quitBtn.Height = 28;
      quitBtn.Location = new Point(416, 4);
      quitBtn.Click += delegate { if (this.quitApp != null) this.quitApp(); };

      footer.Controls.Add(updateLabel);
      footer.Controls.Add(updateBtn);
      footer.Controls.Add(quitBtn);

      Panel spacer1 = new Panel { Dock = DockStyle.Top, Height = 10 };
      Panel spacer2 = new Panel { Dock = DockStyle.Top, Height = 10 };

      root.Controls.Add(errorLabel);
      root.Controls.Add(spacer2);
      root.Controls.Add(settingsCard);
      root.Controls.Add(spacer1);
      root.Controls.Add(controlsCard);
      root.Controls.Add(header);
      root.Controls.Add(footer);
      Controls.Add(root);

      Shown += delegate { ActiveControl = null; };
      Activated += delegate { if (ActiveControl == modeCombo || ActiveControl == approvalCombo) ActiveControl = null; };
    }

    protected override void OnHandleCreated(EventArgs e) {
      base.OnHandleCreated(e);
      Native.ApplyDarkTitleBar(Handle);
    }

    protected override void OnFormClosing(FormClosingEventArgs e) {
      if (!AllowExit && e.CloseReason != CloseReason.WindowsShutDown && e.CloseReason != CloseReason.ApplicationExitCall) {
        e.Cancel = true;
        Hide();
        return;
      }
      base.OnFormClosing(e);
    }

    private static Panel MakeCard(int height) {
      Panel p = new Panel();
      p.Dock = DockStyle.Top;
      p.Height = height;
      p.BackColor = Theme.BgSurface;
      p.Paint += delegate(object s, PaintEventArgs e) {
        using (Pen pen = new Pen(Theme.BorderGlass, 1)) {
          e.Graphics.DrawRectangle(pen, 0, 0, p.Width - 1, p.Height - 1);
        }
      };
      return p;
    }

    private static Label MakeSectionTitle(string text) {
      Label l = new Label();
      l.UseMnemonic = false;
      l.Text = text;
      l.ForeColor = Theme.AccentCyan;
      l.Font = new Font("Segoe UI", 9.5f, FontStyle.Bold);
      l.AutoSize = true;
      return l;
    }

    private static CheckBox MakeCheck(string text, int y) {
      CheckBox c = new CheckBox();
      c.UseMnemonic = false;
      c.Text = text;
      c.ForeColor = Theme.TextPrimary;
      c.Font = new Font("Segoe UI", 9f);
      c.Location = new Point(14, y);
      c.AutoSize = true;
      c.Cursor = Cursors.Hand;
      return c;
    }

    public void ApplyState(AppState state, bool previewVisible) {
      suppressControlEvents = true;
      try {
        currentMode = state.Mode;
        if (!String.IsNullOrEmpty(state.Version)) {
          versionLabel.Text = "Windows Desktop Helper  \u00b7  v" + state.Version;
        }
        SessionSummary active = state.Sessions.Count > 0 ? state.Sessions[0] : null;
        activeSessionId = active != null ? active.SessionId : null;

        if (state.CleanupPending) {
          statusBadge.Text = "Stopping\u2026";
          statusBadge.ForeColor = Theme.AccentAmber;
          statusBadge.BackColor = Color.FromArgb(62, 48, 22);
        } else if (state.Mode == "paused") {
          statusBadge.Text = "Paused";
          statusBadge.ForeColor = Theme.AccentAmber;
          statusBadge.BackColor = Color.FromArgb(62, 48, 22);
        } else if (state.Mode == "stopped") {
          statusBadge.Text = "Stopped";
          statusBadge.ForeColor = Theme.AccentCoral;
          statusBadge.BackColor = Theme.AccentCoralBg;
        } else if (active != null && active.Mode == "observing") {
          statusBadge.Text = "Observing";
          statusBadge.ForeColor = Theme.AccentCyan;
          statusBadge.BackColor = Theme.AccentCyanDim;
        } else if (active != null) {
          statusBadge.Text = "Active";
          statusBadge.ForeColor = Theme.AccentCyan;
          statusBadge.BackColor = Theme.AccentCyanDim;
        } else {
          statusBadge.Text = "Ready";
          statusBadge.ForeColor = Theme.AccentSeafoam;
          statusBadge.BackColor = Color.FromArgb(20, 56, 48);
        }
        statusBadge.Left = ClientSize.Width - 36 - statusBadge.Width;

        if (active != null && active.Mode == "observing") {
          sessionSummaryLabel.Text = "Observing " + active.TargetName + "  \u00b7  Read-only";
          focusBtn.Visible = false;
          backgroundBtn.Visible = false;
        } else if (active != null) {
          string actionPart = !String.IsNullOrEmpty(active.Action) ? " (" + active.Action + ")" : "";
          sessionSummaryLabel.Text = "Using " + active.TargetName + actionPart + "  \u00b7  " + (state.ContainerMode == "off" ? "Direct" : "Background Window");
          string shortName = active.TargetName.Length > 14 ? active.TargetName.Substring(0, 13) + "\u2026" : active.TargetName;
          focusBtn.Text = "Focus " + shortName;
          focusBtn.Visible = state.Mode == "ready";
          backgroundBtn.Visible = state.Mode == "ready";
        } else {
          sessionSummaryLabel.Text = state.Mode == "ready"
            ? "Ready \u2014 waiting for an MCP host to connect."
            : (state.Mode == "paused" ? "Paused \u2014 click Resume to allow computer control." : "Stopped \u2014 click Resume to allow computer control.");
          focusBtn.Visible = false;
          backgroundBtn.Visible = false;
        }

        pauseBtn.Text = state.Mode == "ready" ? "Pause" : "Resume";
        pauseBtn.Enabled = !state.CleanupPending && (state.Mode == "ready" || state.Mode == "paused" || state.Mode == "stopped");
        stopBtn.Enabled = !state.CleanupPending && state.Mode != "stopped";
        previewBtn.Text = previewVisible ? "Hide preview" : "Mini preview";
        previewBtn.Left = previewBtn.Parent.Width - previewBtn.Width - 12;

        modeCombo.SelectedIndex = state.ContainerMode == "off" ? 1 : 0;
        modeDescLabel.Text = state.ContainerMode == "off"
          ? "Direct: controls apps directly without background container streaming."
          : "Background Window: streams and captures windows behind your active app with instant click-to-focus.";

        approvalCombo.SelectedIndex = state.Approval == "strict" ? 1 : 0;
        approvalDescLabel.Text = state.Approval == "strict"
          ? "Strict: asks for your approval in a native dialog before operating each app."
          : "Standard: starts without prompting per app. Pause or Stop ends access immediately.";

        Text = state.Unbranded ? "Computer Use" : "Codewhale Computer Use";
        titleLabel.Text = state.Unbranded ? "Computer Use" : "Codewhale Computer Use";
        Icon desiredIcon = state.Unbranded ? neutralIcon : brandedIcon;
        if (desiredIcon != null && Icon != desiredIcon) Icon = desiredIcon;
        cursorCheck.Text = state.Unbranded ? "Show animated agent cursor" : "Show Codewhale cursor overlay";
        cursorCheck.Checked = state.AgentCursor;
        reduceMotionCheck.Checked = state.ReduceMotion;
        autoPreviewCheck.Checked = state.AutoShowPreview;
        unbrandedCheck.Checked = state.Unbranded;
        demoModeCheck.Checked = state.DemoMode;

        errorLabel.Text = state.Error ?? "";
        if (!String.IsNullOrEmpty(state.UpdateMessage)) {
          updateLabel.Text = state.UpdateMessage;
        }
        updateBtn.Enabled = !state.UpdateBusy;
      } finally {
        suppressControlEvents = false;
      }
    }
  }

  internal sealed class TrayAppContext : ApplicationContext {
    private readonly JavaScriptSerializer json = new JavaScriptSerializer { MaxJsonLength = 16 * 1024 * 1024 };
    private readonly string exeDir;
    private readonly string logFile;
    private readonly AppState state = new AppState();
    private readonly NotifyIcon tray;
    private readonly ContextMenuStrip menu;
    private readonly ToolStripMenuItem statusMenuItem;
    private readonly ToolStripMenuItem focusMenuItem;
    private readonly ToolStripMenuItem backgroundMenuItem;
    private readonly ToolStripMenuItem previewMenuItem;
    private readonly ToolStripMenuItem pauseMenuItem;
    private readonly ToolStripMenuItem stopMenuItem;
    private readonly ToolStripMenuItem modeWindowItem;
    private readonly ToolStripMenuItem modeOffItem;
    private readonly ToolStripMenuItem approvalStandardItem;
    private readonly ToolStripMenuItem approvalStrictItem;
    private readonly ToolStripMenuItem cursorMenuItem;
    private readonly ToolStripMenuItem reduceMotionMenuItem;
    private readonly ToolStripMenuItem autoPreviewMenuItem;
    private readonly ToolStripMenuItem unbrandedMenuItem;
    private readonly ToolStripMenuItem demoModeMenuItem;

    private readonly Icon baseIcon;
    private readonly Icon neutralIcon;
    private Icon currentTrayIcon;
    private string currentBadgeKey;

    private readonly ControlPanelForm controlPanel;
    private readonly AgentCursorOverlayForm cursorOverlay;
    private readonly FloatingPreviewForm floatingPreview;
    private ConsentDialogForm activeConsentDialog;

    private readonly EventWaitHandle showSignal;
    private Thread showSignalThread;
    private Process daemon;
    private StreamWriter daemonIn;
    private readonly object writeLock = new object();
    private int commandSeq;
    private volatile bool quitting;
    private bool userPreviewPinned;

    public bool HasExited {
      get { return quitting; }
    }

    public TrayAppContext(string exeDir, EventWaitHandle showSignal) {
      this.exeDir = exeDir;
      this.showSignal = showSignal;
      string logDir = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "Codewhale Computer Use");
      Directory.CreateDirectory(logDir);
      logFile = Path.Combine(logDir, "app.log");

      baseIcon = LoadAppIcon(exeDir);
      neutralIcon = CreateNeutralIcon();
      LoadInitialBranding();
      controlPanel = new ControlPanelForm(baseIcon, neutralIcon, SendCommand, ToggleFloatingPreview, QuitCleanly);
      IntPtr ensuredHandle = controlPanel.Handle;
      if (ensuredHandle == IntPtr.Zero) controlPanel.CreateControl();
      cursorOverlay = new AgentCursorOverlayForm();
      floatingPreview = new FloatingPreviewForm(
        FocusActiveSession,
        ParkActiveSession,
        TogglePauseResume,
        delegate { SendCommand(new Dictionary<string, object> { { "command", "stop" } }); },
        HideFloatingPreview
      );

      menu = new ContextMenuStrip();
      menu.Renderer = new OceanMenuRenderer();
      menu.BackColor = Theme.BgSurface;
      menu.ForeColor = Theme.TextPrimary;
      menu.ShowImageMargin = true;

      statusMenuItem = new ToolStripMenuItem("Connecting\u2026");
      statusMenuItem.Enabled = false;
      statusMenuItem.Font = new Font("Segoe UI", 9f, FontStyle.Bold);

      focusMenuItem = new ToolStripMenuItem("Focus active app");
      focusMenuItem.Visible = false;
      focusMenuItem.Click += delegate { FocusActiveSession(); };

      backgroundMenuItem = new ToolStripMenuItem("Send to background");
      backgroundMenuItem.Visible = false;
      backgroundMenuItem.Click += delegate { ParkActiveSession(); };

      previewMenuItem = new ToolStripMenuItem("Show floating mini preview");
      previewMenuItem.Click += delegate { ToggleFloatingPreview(); };

      pauseMenuItem = new ToolStripMenuItem("Pause");
      pauseMenuItem.Click += delegate { TogglePauseResume(); };

      stopMenuItem = new ToolStripMenuItem("Stop computer use");
      stopMenuItem.Click += delegate { SendCommand(new Dictionary<string, object> { { "command", "stop" } }); };

      ToolStripMenuItem quickSettings = new ToolStripMenuItem("Quick Settings");
      modeWindowItem = new ToolStripMenuItem("Background Window (Recommended)");
      modeWindowItem.Click += delegate { SetSetting("containerMode", "window"); };
      modeOffItem = new ToolStripMenuItem("Direct (No Container)");
      modeOffItem.Click += delegate { SetSetting("containerMode", "off"); };

      approvalStandardItem = new ToolStripMenuItem("Standard Approval");
      approvalStandardItem.Click += delegate { SendCommand(new Dictionary<string, object> { { "command", "set_approval_mode" }, { "mode", "standard" } }); };
      approvalStrictItem = new ToolStripMenuItem("Strict Approval");
      approvalStrictItem.Click += delegate { SendCommand(new Dictionary<string, object> { { "command", "set_approval_mode" }, { "mode", "strict" } }); };

      cursorMenuItem = new ToolStripMenuItem("Show Codewhale cursor");
      cursorMenuItem.Click += delegate { SetSetting("agentCursor", !state.AgentCursor); };
      reduceMotionMenuItem = new ToolStripMenuItem("Hold still (reduce motion)");
      reduceMotionMenuItem.Click += delegate { SetSetting("reduceMotion", !state.ReduceMotion); };
      autoPreviewMenuItem = new ToolStripMenuItem("Auto-show floating mini preview");
      autoPreviewMenuItem.Click += delegate { SetSetting("autoShowPreview", !state.AutoShowPreview); };
      unbrandedMenuItem = new ToolStripMenuItem("Unbranded mode (hide branding)");
      unbrandedMenuItem.Click += delegate { SetSetting("unbranded", !state.Unbranded); };
      demoModeMenuItem = new ToolStripMenuItem("Demo mode (neutral 2nd cursor, human typing & clean screen)");
      demoModeMenuItem.Click += delegate { SetSetting("demoMode", !state.DemoMode); };

      quickSettings.DropDownItems.Add(modeWindowItem);
      quickSettings.DropDownItems.Add(modeOffItem);
      quickSettings.DropDownItems.Add(new ToolStripSeparator());
      quickSettings.DropDownItems.Add(approvalStandardItem);
      quickSettings.DropDownItems.Add(approvalStrictItem);
      quickSettings.DropDownItems.Add(new ToolStripSeparator());
      quickSettings.DropDownItems.Add(cursorMenuItem);
      quickSettings.DropDownItems.Add(reduceMotionMenuItem);
      quickSettings.DropDownItems.Add(autoPreviewMenuItem);
      quickSettings.DropDownItems.Add(unbrandedMenuItem);
      quickSettings.DropDownItems.Add(demoModeMenuItem);

      ToolStripMenuItem openPanelItem = new ToolStripMenuItem("Open Control Panel\u2026");
      openPanelItem.Click += delegate { ShowControlPanel(); };

      ToolStripMenuItem updatesItem = new ToolStripMenuItem("Check for updates");
      updatesItem.Click += delegate {
        ShowControlPanel();
        SendCommand(new Dictionary<string, object> { { "command", "updates" } });
      };

      ToolStripMenuItem quitItem = new ToolStripMenuItem("Quit Computer Use");
      quitItem.Click += delegate { QuitCleanly(); };

      menu.Items.Add(statusMenuItem);
      menu.Items.Add(focusMenuItem);
      menu.Items.Add(backgroundMenuItem);
      menu.Items.Add(previewMenuItem);
      menu.Items.Add(new ToolStripSeparator());
      menu.Items.Add(pauseMenuItem);
      menu.Items.Add(stopMenuItem);
      menu.Items.Add(new ToolStripSeparator());
      menu.Items.Add(quickSettings);
      menu.Items.Add(new ToolStripSeparator());
      menu.Items.Add(openPanelItem);
      menu.Items.Add(updatesItem);
      menu.Items.Add(quitItem);

      tray = new NotifyIcon();
      tray.Icon = state.Unbranded ? neutralIcon : baseIcon;
      tray.Text = state.Unbranded ? "Computer Use" : "Codewhale Computer Use";
      tray.ContextMenuStrip = menu;
      tray.Visible = true;
      tray.DoubleClick += delegate { ShowControlPanel(); };
      tray.MouseUp += delegate(object s, MouseEventArgs e) {
        if (e.Button == MouseButtons.Left) ShowControlPanel();
      };

      controlPanel.ApplyState(state, false);
      StartShowSignalWatcher();
      StartDaemon();
    }

    private void LoadInitialBranding() {
      bool demo = false;
      bool demoExplicit = false;
      string demoEnv = (Environment.GetEnvironmentVariable("CODEWHALE_CU_DEMO_MODE") ?? "").Trim().ToLowerInvariant();
      if (demoEnv == "1" || demoEnv == "true") { demo = true; demoExplicit = true; }
      else if (demoEnv == "0" || demoEnv == "false") { demo = false; demoExplicit = true; }
      bool unbranded = false;
      bool unbrandedExplicit = false;
      string unbEnv = (Environment.GetEnvironmentVariable("CODEWHALE_CU_UNBRANDED") ?? "").Trim().ToLowerInvariant();
      if (unbEnv == "1" || unbEnv == "true") { unbranded = true; unbrandedExplicit = true; }
      else if (unbEnv == "0" || unbEnv == "false") { unbranded = false; unbrandedExplicit = true; }
      try {
        string stateDir = Environment.GetEnvironmentVariable("CODEWHALE_CU_STATE_DIR");
        if (String.IsNullOrEmpty(stateDir)) {
          stateDir = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.UserProfile), ".codewhale-cu");
        }
        string settingsFile = Path.Combine(stateDir, "settings.json");
        if (File.Exists(settingsFile)) {
          Dictionary<string, object> parsed = json.DeserializeObject(File.ReadAllText(settingsFile, Encoding.UTF8)) as Dictionary<string, object>;
          if (parsed != null) {
            if (!demoExplicit) demo = ReadBool(parsed, "demoMode", false);
            if (!unbrandedExplicit) unbranded = ReadBool(parsed, "unbranded", false);
          }
        }
      } catch { }
      state.DemoMode = demo;
      state.Unbranded = unbrandedExplicit ? unbranded : (unbranded || demo);
    }

    private void StartShowSignalWatcher() {
      if (showSignal == null) return;
      showSignalThread = new Thread(delegate() {
        while (!quitting) {
          try {
            if (showSignal.WaitOne(500)) {
              if (!quitting) InvokeUi(ShowControlPanel);
            }
          } catch {
            break;
          }
        }
      });
      showSignalThread.IsBackground = true;
      showSignalThread.Start();
    }

    private void InvokeUi(Action action) {
      if (quitting) return;
      try {
        if (controlPanel.IsHandleCreated && !controlPanel.IsDisposed) {
          controlPanel.BeginInvoke(action);
        }
      } catch { }
    }

    private static Icon LoadAppIcon(string dir) {
      string icoPath = Path.Combine(dir, "icon.ico");
      if (File.Exists(icoPath)) {
        try { return new Icon(icoPath, 32, 32); } catch { }
      }
      using (Bitmap bmp = new Bitmap(32, 32, PixelFormat.Format32bppArgb)) {
        using (Graphics g = Graphics.FromImage(bmp)) {
          g.SmoothingMode = SmoothingMode.AntiAlias;
          g.Clear(Color.Transparent);
          using (SolidBrush bg = new SolidBrush(Theme.BgSurface)) g.FillEllipse(bg, 2, 2, 28, 28);
          using (Pen ring = new Pen(Theme.AccentCyan, 2.2f)) g.DrawEllipse(ring, 3, 3, 26, 26);
          using (SolidBrush dot = new SolidBrush(Theme.AccentCyan)) g.FillEllipse(dot, 11, 11, 10, 10);
        }
        IntPtr h = bmp.GetHicon();
        try {
          using (Icon tmp = Icon.FromHandle(h)) {
            return (Icon)tmp.Clone();
          }
        } finally {
          Native.DestroyIcon(h);
        }
      }
    }

    private static Icon CreateNeutralIcon() {
      using (Bitmap bmp = new Bitmap(32, 32, PixelFormat.Format32bppArgb)) {
        using (Graphics g = Graphics.FromImage(bmp)) {
          g.SmoothingMode = SmoothingMode.AntiAlias;
          g.Clear(Color.Transparent);
          using (Pen p = new Pen(Color.FromArgb(230, 236, 244), 2.2f)) {
            g.DrawRectangle(p, 4, 6, 24, 15);
            g.DrawLine(p, 16, 21, 16, 26);
            g.DrawLine(p, 10, 26, 22, 26);
          }
        }
        IntPtr h = bmp.GetHicon();
        try {
          using (Icon tmp = Icon.FromHandle(h)) {
            return (Icon)tmp.Clone();
          }
        } finally {
          Native.DestroyIcon(h);
        }
      }
    }

    private void UpdateTrayBadge(string key, Color? dotColor) {
      string fullKey = (state.Unbranded ? "u:" : "b:") + key;
      if (currentBadgeKey == fullKey) return;
      currentBadgeKey = fullKey;
      Icon srcIcon = state.Unbranded ? neutralIcon : baseIcon;
      Icon nextIcon;
      if (!dotColor.HasValue) {
        nextIcon = (Icon)srcIcon.Clone();
      } else {
        using (Bitmap bmp = new Bitmap(32, 32, PixelFormat.Format32bppArgb)) {
          using (Graphics g = Graphics.FromImage(bmp)) {
            g.SmoothingMode = SmoothingMode.AntiAlias;
            g.Clear(Color.Transparent);
            g.DrawIcon(srcIcon, new Rectangle(0, 0, 32, 32));
            using (SolidBrush halo = new SolidBrush(Theme.BgCanvas)) g.FillEllipse(halo, 18, 18, 13, 13);
            using (SolidBrush dot = new SolidBrush(dotColor.Value)) g.FillEllipse(dot, 20, 20, 9, 9);
          }
          IntPtr h = bmp.GetHicon();
          try {
            using (Icon tmp = Icon.FromHandle(h)) {
              nextIcon = (Icon)tmp.Clone();
            }
          } finally {
            Native.DestroyIcon(h);
          }
        }
      }
      Icon old = currentTrayIcon;
      currentTrayIcon = nextIcon;
      tray.Icon = nextIcon;
      if (old != null) old.Dispose();
    }

    private string FindNodeExecutable() {
      string envNode = Environment.GetEnvironmentVariable("CODEWHALE_CU_NODE");
      if (!String.IsNullOrEmpty(envNode) && File.Exists(envNode)) return envNode;
      string bundled = Path.Combine(exeDir, "node.exe");
      if (File.Exists(bundled)) return bundled;
      string pinned = Path.Combine(exeDir, "node-path");
      if (File.Exists(pinned)) {
        string raw = File.ReadAllText(pinned).Trim();
        if (File.Exists(raw)) return raw;
      }
      string pathEnv = Environment.GetEnvironmentVariable("PATH") ?? "";
      string[] parts = pathEnv.Split(';');
      for (int i = 0; i < parts.Length; i++) {
        string dir = parts[i].Trim().Trim('"');
        if (String.IsNullOrEmpty(dir)) continue;
        string candidate = Path.Combine(dir, "node.exe");
        if (File.Exists(candidate)) return candidate;
      }
      string[] fallbacks = new string[] {
        Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.ProgramFiles), "nodejs", "node.exe"),
        Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "Programs", "nodejs", "node.exe"),
      };
      for (int i = 0; i < fallbacks.Length; i++) {
        if (File.Exists(fallbacks[i])) return fallbacks[i];
      }
      return null;
    }

    private string FindDaemonScript() {
      string envScript = Environment.GetEnvironmentVariable("CODEWHALE_CU_DAEMON_SCRIPT");
      if (!String.IsNullOrEmpty(envScript) && File.Exists(envScript)) return envScript;
      string bundled = Path.Combine(exeDir, "plugin", "app", "daemon.mjs");
      if (File.Exists(bundled)) return bundled;
      string devParent = Path.Combine(exeDir, "app", "daemon.mjs");
      if (File.Exists(devParent)) return devParent;
      return null;
    }

    private void AppendLog(string line) {
      try {
        File.AppendAllText(logFile, line + Environment.NewLine, Encoding.UTF8);
      } catch { }
    }

    private void StartDaemon() {
      string node = FindNodeExecutable();
      string script = FindDaemonScript();
      if (String.IsNullOrEmpty(node) || String.IsNullOrEmpty(script)) {
        string msg = String.IsNullOrEmpty(node)
          ? "Node.js 20 or newer was not found. Install Node.js, then reopen Codewhale Computer Use."
          : "daemon.mjs was not found in the Codewhale Computer Use bundle.";
        AppendLog(DateTime.UtcNow.ToString("o") + " Codewhale Computer Use: " + msg);
        MessageBox.Show(msg, "Codewhale Computer Use", MessageBoxButtons.OK, MessageBoxIcon.Error);
        QuitCleanly();
        return;
      }

      ProcessStartInfo psi = new ProcessStartInfo();
      psi.FileName = node;
      psi.Arguments = "\"" + script + "\"";
      psi.WorkingDirectory = exeDir;
      psi.UseShellExecute = false;
      psi.CreateNoWindow = true;
      psi.RedirectStandardInput = true;
      psi.RedirectStandardOutput = true;
      psi.RedirectStandardError = true;
      psi.StandardOutputEncoding = new UTF8Encoding(false);
      psi.StandardErrorEncoding = new UTF8Encoding(false);
      psi.EnvironmentVariables["CODEWHALE_CU_CONTROL_FD"] = "stdio";
      string existingProtected = Environment.GetEnvironmentVariable("CODEWHALE_CU_PROTECTED_PIDS") ?? "";
      string selfPidStr = Process.GetCurrentProcess().Id.ToString(CultureInfo.InvariantCulture);
      psi.EnvironmentVariables["CODEWHALE_CU_PROTECTED_PIDS"] = String.IsNullOrEmpty(existingProtected)
        ? selfPidStr
        : (existingProtected + "," + selfPidStr);
      if (String.IsNullOrEmpty(psi.EnvironmentVariables["CODEWHALE_CU_APP_BUNDLE"])) {
        psi.EnvironmentVariables["CODEWHALE_CU_APP_BUNDLE"] = exeDir;
      }

      daemon = new Process();
      daemon.StartInfo = psi;
      daemon.EnableRaisingEvents = true;
      daemon.Exited += delegate {
        if (!quitting) {
          InvokeUi(delegate {
            state.Mode = "stopped";
            state.Consent = null;
            state.Error = "Helper process exited. Reopen Computer Use to restart it.";
            SyncConsentDialog();
            RefreshUi();
          });
        }
      };

      try {
        daemon.Start();
      } catch (Exception ex) {
        AppendLog(DateTime.UtcNow.ToString("o") + " Codewhale Computer Use: failed to start daemon: " + ex.Message);
        MessageBox.Show("Could not start Computer Use daemon: " + ex.Message, "Codewhale Computer Use", MessageBoxButtons.OK, MessageBoxIcon.Error);
        QuitCleanly();
        return;
      }

      daemonIn = new StreamWriter(daemon.StandardInput.BaseStream, new UTF8Encoding(false));
      daemonIn.AutoFlush = true;

      Thread errThread = new Thread(delegate() {
        try {
          string line;
          while ((line = daemon.StandardError.ReadLine()) != null) {
            AppendLog(line);
          }
        } catch { }
      });
      errThread.IsBackground = true;
      errThread.Start();

      Thread outThread = new Thread(delegate() {
        try {
          string line;
          while ((line = daemon.StandardOutput.ReadLine()) != null) {
            if (String.IsNullOrWhiteSpace(line)) continue;
            string captured = line;
            InvokeUi(delegate { HandleDaemonLine(captured); });
          }
        } catch { }
      });
      outThread.IsBackground = true;
      outThread.Start();

      SendCommand(new Dictionary<string, object> { { "command", "capabilities" }, { "consent", 1 }, { "hostTrust", 0 } });
      SendCommand(new Dictionary<string, object> { { "command", "status" } });
    }

    private void SendCommand(Dictionary<string, object> payload) {
      if (quitting || daemonIn == null) return;
      try {
        lock (writeLock) {
          payload["id"] = ++commandSeq;
          daemonIn.WriteLine(json.Serialize(payload));
        }
      } catch { }
    }

    private void SetSetting(string key, object value) {
      SendCommand(new Dictionary<string, object> {
        { "command", "set_settings" },
        { "settings", new Dictionary<string, object> { { key, value } } }
      });
    }

    private void FocusActiveSession() {
      if (state.Sessions.Count == 0) return;
      SendCommand(new Dictionary<string, object> {
        { "command", "focus_session" },
        { "sessionId", state.Sessions[0].SessionId }
      });
    }

    private void ParkActiveSession() {
      if (state.Sessions.Count == 0) return;
      SendCommand(new Dictionary<string, object> {
        { "command", "park_session" },
        { "sessionId", state.Sessions[0].SessionId }
      });
    }

    private void TogglePauseResume() {
      string cmd = state.Mode == "ready" ? "pause" : "resume";
      SendCommand(new Dictionary<string, object> { { "command", cmd } });
    }

    private void ToggleFloatingPreview() {
      if (floatingPreview.Visible) {
        HideFloatingPreview();
      } else {
        userPreviewPinned = true;
        floatingPreview.UpdateState(state);
        floatingPreview.ShowPreview();
        RefreshUi();
      }
    }

    private void HideFloatingPreview() {
      userPreviewPinned = false;
      floatingPreview.HidePreview();
      RefreshUi();
    }

    private void ShowControlPanel() {
      if (!controlPanel.Visible) controlPanel.Show();
      if (controlPanel.WindowState == FormWindowState.Minimized) controlPanel.WindowState = FormWindowState.Normal;
      controlPanel.TopMost = true;
      controlPanel.TopMost = false;
      controlPanel.Activate();
      controlPanel.BringToFront();
    }

    private void HandleDaemonLine(string line) {
      Dictionary<string, object> msg;
      try {
        msg = json.DeserializeObject(line) as Dictionary<string, object>;
      } catch {
        return;
      }
      if (msg == null) return;

      object cursorObj;
      if (msg.TryGetValue("cursor", out cursorObj)) {
        Dictionary<string, object> c = cursorObj as Dictionary<string, object>;
        if (c != null) HandleCursorMessage(c);
        return;
      }

      if (msg.ContainsKey("mode")) {
        ParseStatusMessage(msg);
        RefreshUi();
      }
    }

    private void HandleCursorMessage(Dictionary<string, object> c) {
      if (!state.AgentCursor && !state.DemoMode) {
        cursorOverlay.HideImmediately();
        return;
      }
      int x = ReadInt(c, "x", 0);
      int y = ReadInt(c, "y", 0);
      string kind = ReadString(c, "kind") ?? "move";
      bool click = ReadBool(c, "click", false);
      int clicks = ReadInt(c, "clicks", click ? 1 : 0);
      int glideMs = ReadInt(c, "glide_ms", 180);
      bool reduce = ReadBool(c, "reduce_motion", false) || state.ReduceMotion;
      cursorOverlay.ShowCursorEvent(x, y, kind, click, clicks, glideMs, reduce, state.Unbranded, state.DemoMode);
      floatingPreview.UpdateCursor(x, y);
    }

    private void ParseStatusMessage(Dictionary<string, object> msg) {
      state.Mode = ReadString(msg, "mode") ?? state.Mode;
      state.CleanupPending = ReadBool(msg, "cleanupPending", false);
      state.Approval = ReadString(msg, "approval") ?? state.Approval;
      state.Version = ReadString(msg, "version") ?? state.Version;
      state.Error = ReadString(msg, "error");

      Dictionary<string, object> settings = ReadDict(msg, "settings");
      if (settings != null) {
        state.ContainerMode = ReadString(settings, "containerMode") ?? state.ContainerMode;
        state.AgentCursor = ReadBool(settings, "agentCursor", state.AgentCursor);
        state.ReduceMotion = ReadBool(settings, "reduceMotion", state.ReduceMotion);
        state.AutoShowPreview = ReadBool(settings, "autoShowPreview", state.AutoShowPreview);
        state.ShowMenuBarLabel = ReadBool(settings, "showMenuBarLabel", state.ShowMenuBarLabel);
        state.Unbranded = ReadBool(settings, "unbranded", state.Unbranded);
        state.DemoMode = ReadBool(settings, "demoMode", state.DemoMode);
      }
      state.DemoMode = ReadBool(msg, "demoMode", state.DemoMode);
      state.Unbranded = ReadBool(msg, "unbranded", state.Unbranded || state.DemoMode);

      if (!state.AgentCursor && !state.DemoMode) cursorOverlay.HideImmediately();
      else cursorOverlay.UpdateDisplayMode(state.Unbranded, state.DemoMode);

      state.Sessions.Clear();
      object sessObj;
      if (msg.TryGetValue("sessions", out sessObj) && sessObj is IEnumerable) {
        foreach (object item in (IEnumerable)sessObj) {
          Dictionary<string, object> s = item as Dictionary<string, object>;
          if (s == null) continue;
          Dictionary<string, object> t = ReadDict(s, "target");
          SessionSummary sum = new SessionSummary();
          sum.SessionId = ReadString(s, "sessionId") ?? "";
          sum.Mode = ReadString(s, "mode") ?? "background";
          sum.Action = ReadString(s, "action");
          sum.TargetName = t != null ? (ReadString(t, "name") ?? "Application") : "Application";
          sum.Pid = t != null ? ReadInt(t, "pid", 0) : 0;
          sum.WindowId = t != null ? ReadLong(t, "windowId", 0) : 0;
          state.Sessions.Add(sum);
        }
      }

      Dictionary<string, object> upd = ReadDict(msg, "update");
      if (upd != null) {
        state.UpdateAvailable = ReadBool(upd, "available", false);
        state.UpdateBusy = ReadBool(upd, "busy", false);
        state.UpdateMessage = ReadString(upd, "message");
      }

      Dictionary<string, object> consent = ReadDict(msg, "consent");
      if (consent != null && !String.IsNullOrEmpty(ReadString(consent, "id"))) {
        ConsentPromptState p = new ConsentPromptState();
        p.Id = ReadString(consent, "id");
        p.Headline = ReadString(consent, "headline");
        p.Reason = ReadString(consent, "reason");
        p.ExpiresAt = ReadLong(consent, "expiresAt", 0);
        p.Lines = new List<string>();
        object linesObj;
        if (consent.TryGetValue("lines", out linesObj) && linesObj is IEnumerable) {
          foreach (object l in (IEnumerable)linesObj) {
            if (l != null) p.Lines.Add(Convert.ToString(l, CultureInfo.InvariantCulture));
          }
        }
        state.Consent = p;
      } else {
        state.Consent = null;
      }

      SyncConsentDialog();
      SyncFloatingPreview();
    }

    private void SyncConsentDialog() {
      if (state.Consent == null) {
        if (activeConsentDialog != null && !activeConsentDialog.IsDisposed) {
          activeConsentDialog.Close();
          activeConsentDialog = null;
        }
        return;
      }
      if (activeConsentDialog != null && !activeConsentDialog.IsDisposed && activeConsentDialog.PromptId == state.Consent.Id) {
        return;
      }
      if (activeConsentDialog != null && !activeConsentDialog.IsDisposed) {
        activeConsentDialog.Close();
      }
      activeConsentDialog = new ConsentDialogForm(state.Consent, state.Unbranded, delegate(string id, bool allow) {
        SendCommand(new Dictionary<string, object> {
          { "command", "consent_decision" },
          { "consent", id },
          { "decision", allow ? "allow" : "deny" },
          { "auth", allow ? "local" : "none" }
        });
        activeConsentDialog = null;
      });
      activeConsentDialog.Show();
    }

    private void SyncFloatingPreview() {
      floatingPreview.UpdateState(state);
      if (state.DemoMode) {
        if (floatingPreview.Visible) floatingPreview.HidePreview();
        return;
      }
      bool hasActiveWindow = state.Mode == "ready" && state.Sessions.Count > 0 && state.Sessions[0].WindowId > 0;
      if (state.AutoShowPreview && hasActiveWindow && !floatingPreview.Visible) {
        floatingPreview.ShowPreview();
      } else if (!userPreviewPinned && (!hasActiveWindow || !state.AutoShowPreview) && floatingPreview.Visible) {
        floatingPreview.HidePreview();
      }
    }

    private void RefreshUi() {
      SessionSummary active = state.Sessions.Count > 0 ? state.Sessions[0] : null;
      string brandPrefix = state.Unbranded ? "Computer Use" : "Codewhale Computer Use";
      string shortBrandPrefix = state.Unbranded ? "Computer Use" : "Codewhale CU";
      string tooltip;
      if (state.Mode == "paused") {
        UpdateTrayBadge("paused", Theme.AccentAmber);
        tooltip = brandPrefix + " \u2014 Paused";
        statusMenuItem.Text = "Paused";
      } else if (state.Mode == "stopped") {
        UpdateTrayBadge("stopped", Theme.AccentCoral);
        tooltip = brandPrefix + " \u2014 Stopped";
        statusMenuItem.Text = "Stopped";
      } else if (state.Consent != null) {
        UpdateTrayBadge("consent", Theme.AccentAmber);
        tooltip = brandPrefix + " \u2014 Approval needed";
        statusMenuItem.Text = "Approval needed";
      } else if (state.DemoMode) {
        UpdateTrayBadge("idle", null);
        tooltip = brandPrefix + " \u2014 Ready";
        statusMenuItem.Text = active != null ? "Using " + active.TargetName : "Ready · Demo mode";
      } else if (active != null && active.Mode == "observing") {
        UpdateTrayBadge("active", Theme.AccentCyan);
        tooltip = shortBrandPrefix + " \u2014 Observing " + active.TargetName;
        statusMenuItem.Text = "Observing " + active.TargetName;
      } else if (active != null) {
        UpdateTrayBadge("active", Theme.AccentCyan);
        tooltip = shortBrandPrefix + " \u2014 Using " + active.TargetName;
        statusMenuItem.Text = "Using " + active.TargetName;
      } else {
        UpdateTrayBadge("idle", null);
        tooltip = brandPrefix + " \u2014 Ready";
        statusMenuItem.Text = "Ready";
      }
      tray.Text = tooltip.Length > 63 ? tooltip.Substring(0, 62) + "\u2026" : tooltip;

      bool hasOperableTarget = active != null && active.Mode != "observing" && state.Mode == "ready";
      focusMenuItem.Visible = hasOperableTarget;
      if (hasOperableTarget) focusMenuItem.Text = "Focus " + active.TargetName;
      backgroundMenuItem.Visible = hasOperableTarget;
      previewMenuItem.Text = floatingPreview.Visible ? "Hide floating mini preview" : "Show floating mini preview";
      pauseMenuItem.Text = state.Mode == "ready" ? "Pause" : "Resume";
      pauseMenuItem.Enabled = !state.CleanupPending && (state.Mode == "ready" || state.Mode == "paused" || state.Mode == "stopped");
      stopMenuItem.Enabled = !state.CleanupPending && state.Mode != "stopped";

      modeWindowItem.Checked = state.ContainerMode != "off";
      modeOffItem.Checked = state.ContainerMode == "off";
      approvalStandardItem.Checked = state.Approval != "strict";
      approvalStrictItem.Checked = state.Approval == "strict";
      cursorMenuItem.Text = state.Unbranded ? "Show agent cursor" : "Show Codewhale cursor";
      cursorMenuItem.Checked = state.AgentCursor;
      reduceMotionMenuItem.Checked = state.ReduceMotion;
      autoPreviewMenuItem.Checked = state.AutoShowPreview;
      unbrandedMenuItem.Checked = state.Unbranded;
      demoModeMenuItem.Checked = state.DemoMode;

      controlPanel.ApplyState(state, floatingPreview.Visible);
    }

    private void QuitCleanly() {
      if (quitting) return;
      quitting = true;
      try {
        if (daemonIn != null) {
          lock (writeLock) {
            daemonIn.WriteLine("{\"id\":999999,\"command\":\"quit\"}");
            daemonIn.Flush();
            daemonIn.Dispose();
            daemonIn = null;
          }
        }
      } catch { }
      try {
        if (daemon != null) {
          if (!daemon.HasExited && !daemon.WaitForExit(1800)) daemon.Kill();
          daemon.Dispose();
          daemon = null;
        }
      } catch { }
      try {
        if (activeConsentDialog != null && !activeConsentDialog.IsDisposed) activeConsentDialog.Close();
      } catch { }
      try { cursorOverlay.HideImmediately(); cursorOverlay.Dispose(); } catch { }
      try { floatingPreview.HidePreview(); floatingPreview.Dispose(); } catch { }
      try {
        controlPanel.AllowExit = true;
        controlPanel.Close();
        controlPanel.Dispose();
      } catch { }
      try { menu.Dispose(); } catch { }
      try { tray.Visible = false; tray.Dispose(); } catch { }
      try { if (currentTrayIcon != null) currentTrayIcon.Dispose(); } catch { }
      try { if (baseIcon != null) baseIcon.Dispose(); } catch { }
      try { if (neutralIcon != null) neutralIcon.Dispose(); } catch { }
      ExitThread();
    }

    private static Dictionary<string, object> ReadDict(Dictionary<string, object> m, string k) {
      object v;
      if (m != null && m.TryGetValue(k, out v)) return v as Dictionary<string, object>;
      return null;
    }

    private static string ReadString(Dictionary<string, object> m, string k) {
      object v;
      if (m != null && m.TryGetValue(k, out v) && v != null) return Convert.ToString(v, CultureInfo.InvariantCulture);
      return null;
    }

    private static bool ReadBool(Dictionary<string, object> m, string k, bool dflt) {
      object v;
      if (m != null && m.TryGetValue(k, out v) && v != null) {
        try { return Convert.ToBoolean(v, CultureInfo.InvariantCulture); } catch { }
      }
      return dflt;
    }

    private static int ReadInt(Dictionary<string, object> m, string k, int dflt) {
      object v;
      if (m != null && m.TryGetValue(k, out v) && v != null) {
        try { return Convert.ToInt32(v, CultureInfo.InvariantCulture); } catch { }
      }
      return dflt;
    }

    private static long ReadLong(Dictionary<string, object> m, string k, long dflt) {
      object v;
      if (m != null && m.TryGetValue(k, out v) && v != null) {
        try { return Convert.ToInt64(v, CultureInfo.InvariantCulture); } catch { }
      }
      return dflt;
    }
  }

  public static class Program {
    private static string InstanceKey() {
      string dir = Environment.GetEnvironmentVariable("CODEWHALE_CU_STATE_DIR")
        ?? Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.UserProfile), ".codewhale-cu");
      using (SHA256 sha = SHA256.Create()) {
        byte[] hash = sha.ComputeHash(Encoding.UTF8.GetBytes(dir.Trim().ToLowerInvariant()));
        StringBuilder sb = new StringBuilder(16);
        for (int i = 0; i < 8; i++) sb.Append(hash[i].ToString("x2", CultureInfo.InvariantCulture));
        return sb.ToString();
      }
    }

    [STAThread]
    public static void Main(string[] args) {
      string envBundle = Environment.GetEnvironmentVariable("CODEWHALE_CU_APP_BUNDLE");
      string bundleDir = !String.IsNullOrEmpty(envBundle) && Directory.Exists(envBundle)
        ? envBundle.TrimEnd('\\', '/')
        : AppDomain.CurrentDomain.BaseDirectory.TrimEnd('\\', '/');
      Run(bundleDir);
    }

    public static void Run(string bundleDir) {
      Native.InitDpi();
      Application.EnableVisualStyles();
      Application.SetCompatibleTextRenderingDefault(false);

      string key = InstanceKey();
      string mutexName = "Local\\CodewhaleComputerUseLauncher_" + key;
      string eventName = "Local\\CodewhaleComputerUseShowPanel_" + key;
      bool createdNew = false;
      using (Mutex mutex = new Mutex(true, mutexName, out createdNew)) {
        if (!createdNew) {
          try {
            using (EventWaitHandle ev = EventWaitHandle.OpenExisting(eventName)) {
              ev.Set();
            }
          } catch { }
          return;
        }
        using (EventWaitHandle showSignal = new EventWaitHandle(false, EventResetMode.AutoReset, eventName)) {
          string exeDir = !String.IsNullOrEmpty(bundleDir)
            ? bundleDir.TrimEnd('\\', '/')
            : AppDomain.CurrentDomain.BaseDirectory.TrimEnd('\\', '/');
          TrayAppContext ctx = new TrayAppContext(exeDir, showSignal);
          if (!ctx.HasExited) Application.Run(ctx);
        }
      }
    }
  }
}
