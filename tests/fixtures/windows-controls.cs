using System;
using System.Drawing;
using System.IO;
using System.Text;
using System.Threading;
using System.Windows.Forms;

public class WindowsControlsFixture : Form {
  private readonly string log;

  private void Write(string line) {
    byte[] bytes = Encoding.UTF8.GetBytes(line.Replace("\r\n", "\\n") + "\n");
    for (int i = 0; i < 40; i++) {
      try {
        using (FileStream stream = new FileStream(log, FileMode.Append, FileAccess.Write, FileShare.ReadWrite)) stream.Write(bytes, 0, bytes.Length);
        return;
      } catch (IOException) { Thread.Sleep(5); }
    }
  }

  public WindowsControlsFixture(string title, string log, int left, bool topmost) {
    this.log = log;
    Text = title;
    StartPosition = FormStartPosition.Manual;
    Location = new Point(left, 80);
    ClientSize = new Size(560, 440);
    TopMost = topmost;

    MainMenu bar = new MainMenu();
    MenuItem file = new MenuItem("&File");
    file.MenuItems.Add(new MenuItem("&Save As...", delegate { Write("menu save as"); }));
    MenuItem locked = new MenuItem("&Locked", delegate { Write("menu locked"); });
    locked.Enabled = false;
    file.MenuItems.Add(locked);
    Form second = null;
    Form palette = null;
    file.MenuItems.Add(new MenuItem("Open &extras", delegate {
      second = new Form { Text = title + " second", StartPosition = FormStartPosition.Manual, Location = new Point(left + 40, 560), ClientSize = new Size(300, 90), TopMost = topmost };
      Button vanish = new Button { Text = "Vanish", Left = 10, Top = 20, Width = 90 };
      vanish.Click += delegate { second.Controls.Remove(vanish); vanish.Dispose(); Write("vanished"); };
      second.Controls.Add(vanish);
      palette = new Form { Text = title + " palette", StartPosition = FormStartPosition.Manual, Location = new Point(left + 360, 560), ClientSize = new Size(160, 90), FormBorderStyle = FormBorderStyle.FixedToolWindow, ShowInTaskbar = false };
      second.Show();
      palette.Show();
      Activate();
      Write("extras open");
    }));
    file.MenuItems.Add(new MenuItem("&Close extras", delegate { second.Close(); palette.Close(); Write("extras closed"); }));
    bar.MenuItems.Add(file);
    Menu = bar;

    MenuStrip strip = new MenuStrip();
    ToolStripMenuItem tools = new ToolStripMenuItem("&Tools");
    tools.DropDownItems.Add("&Options...", null, delegate { Write("strip options"); });
    strip.Items.Add(tools);
    Controls.Add(strip);

    Button press = new Button { Text = "Press me", Left = 10, Top = 40, Width = 90 };
    press.Click += delegate { Write("pressed"); };
    Controls.Add(press);
    Button hang = new Button { Text = "Freeze", Left = 110, Top = 40, Width = 90 };
    hang.Click += delegate { Write("frozen"); Thread.Sleep(9000); Write("thawed"); };
    Controls.Add(hang);
    Button save = new Button { Text = "Save dialog", Left = 210, Top = 40, Width = 90 };
    save.Click += delegate {
      using (SaveFileDialog dialog = new SaveFileDialog { InitialDirectory = Path.GetDirectoryName(log), FileName = "default", Filter = "Text|*.txt" }) {
        if (dialog.ShowDialog(this) == DialogResult.OK) Write("save " + Path.GetFileName(dialog.FileName));
      }
    };
    Controls.Add(save);

    ComboBox combo = new ComboBox { Left = 320, Top = 41, Width = 120, DropDownStyle = ComboBoxStyle.DropDownList };
    combo.Items.AddRange(new object[] { "Red", "Green", "Blue" });
    combo.SelectedIndexChanged += delegate { Write("combo " + combo.Text); };
    Controls.Add(combo);

    TextBox entry = new TextBox { Left = 10, Top = 80, Width = 260, AccessibleName = "Entry" };
    entry.TextChanged += delegate { Write("entry " + entry.Text); };
    Controls.Add(entry);
    TextBox body = new TextBox { Left = 290, Top = 80, Width = 250, Height = 150, Multiline = true, ScrollBars = ScrollBars.Vertical, AccessibleName = "Body" };
    body.TextChanged += delegate { Write("body " + body.Text); };
    Controls.Add(body);

    ListBox list = new ListBox { Left = 10, Top = 110, Width = 200, Height = 120, AccessibleName = "Rows" };
    for (int i = 0; i < 100; i++) list.Items.Add("Row " + i);
    Controls.Add(list);

    TextBox slow = new TextBox { Left = 220, Top = 110, Width = 60, TabStop = false, AccessibleName = "Slow" };
    slow.Enter += delegate { Write("slow entered"); Thread.Sleep(6000); Write("slow ready"); };
    slow.TextChanged += delegate { Write("slow " + slow.Text); };
    Controls.Add(slow);

    Panel canvas = new Panel { Left = 10, Top = 250, Width = 530, Height = 170, BackColor = Color.Wheat, AccessibleName = "Canvas" };
    canvas.MouseDown += delegate(object sender, MouseEventArgs e) { Write("down " + e.Button + " " + e.X + "," + e.Y); };
    canvas.MouseUp += delegate(object sender, MouseEventArgs e) { Write("up " + e.X + "," + e.Y); };
    canvas.MouseDoubleClick += delegate { Write("double"); };
    Controls.Add(canvas);
    Label glow = new Label { Text = "Glow", Left = 420, Top = 20, Width = 90, Height = 60, BackColor = Color.LightGray, AccessibleName = "Glow" };
    glow.MouseEnter += delegate { glow.BackColor = Color.Orange; };
    glow.MouseLeave += delegate { glow.BackColor = Color.LightGray; };
    canvas.Controls.Add(glow);
    Shown += delegate { Write("ready"); };
  }

  public static void Run(string title, string log, int left, bool topmost) {
    Application.EnableVisualStyles();
    Application.Run(new WindowsControlsFixture(title, log, left, topmost));
  }
}
