using System;
using System.Drawing;
using System.IO;
using System.Linq;
using System.Threading;
using System.Windows.Forms;

// ---------- The first-run window: how do you want to use it? ----------
// Shown once on a PC that has never run the app, and any time from the tray ("Choose how to use it..."). Each choice
// only sets what the tray menu sets (Standalone: on, screen, floating place), so it can be changed there later.

static class Welcome
{
    static Form open;

    public static void Show()
    {
        if (open != null && !open.IsDisposed) { open.Activate(); return; }
        open = Build();
        open.Show();
        open.Activate();
    }

    static readonly Color back = Color.FromArgb(24, 26, 31), card = Color.FromArgb(36, 39, 46), hover = Color.FromArgb(48, 52, 61),
        accent = Color.FromArgb(255, 122, 69), dim = Color.FromArgb(160, 166, 178);

    // The app's own window look: a heading, a line under it, and a column for the choices.
    public static FlowLayoutPanel Window(string heading, string line, out Form f)
    {
        f = new Form
        {
            Text = "TileDock",
            FormBorderStyle = FormBorderStyle.FixedDialog, MaximizeBox = false, MinimizeBox = false,
            StartPosition = FormStartPosition.CenterScreen, BackColor = back, ForeColor = Color.White,
            Font = new Font("Segoe UI", 10f), AutoScaleMode = AutoScaleMode.Dpi, ShowInTaskbar = true,
            Icon = Icon.ExtractAssociatedIcon(Application.ExecutablePath), Padding = new Padding(24, 20, 24, 16),
            AutoSize = true, AutoSizeMode = AutoSizeMode.GrowAndShrink
        };
        var list = new FlowLayoutPanel { FlowDirection = FlowDirection.TopDown, WrapContents = false, AutoSize = true, Dock = DockStyle.Fill, BackColor = back };
        f.Controls.Add(list);

        list.Controls.Add(new Label { Text = heading, Font = new Font("Segoe UI Semibold", 16f), AutoSize = true, Margin = new Padding(0, 0, 0, 4) });
        list.Controls.Add(new Label { Text = line,
            ForeColor = dim, AutoSize = true, MaximumSize = new Size(520, 0), Margin = new Padding(0, 0, 0, 14) });
        return list;
    }

    static Form Build()
    {
        Form f;
        var list = Window("How do you want to use it?", "You can change this any time: right-click the TileDock icon in the tray (by the clock).", out f);

        // What is in use now, so reopening it from the tray shows the current choice.
        string now = !Standalone.On ? "icue" : Standalone.ScreenChoice == "" ? "edge" : Standalone.ScreenChoice;
        var edge = Screen.AllScreens.FirstOrDefault(Standalone.EdgeShaped);

        list.Controls.Add(Card("With iCUE, on the Xeneon Edge",
            "Add the TileDock widget to the Edge in iCUE. Opens the folder with the widget file, ready to drag into iCUE.", now == "icue",
            () => { Apply(false, "", null); ShowWidgetFile(); }));
        list.Controls.Add(Card("On the Xeneon Edge, without iCUE",
            edge != null ? "The panel fills the Edge by itself, so iCUE can be closed to save resources."
                : "No Xeneon Edge is connected right now. The panel appears on it once it is.", now == "edge",
            () => Apply(true, "", null)));
        foreach (var s in Screen.AllScreens.Where(x => !Standalone.EdgeShaped(x)).OrderBy(x => x.Bounds.X).ThenBy(x => x.Bounds.Y))
        {
            var device = s.DeviceName;
            list.Controls.Add(Card("Full screen on " + Standalone.Describe(s),
                "For a touchscreen or a spare monitor. The panel takes the shape of the screen.", now == device,
                () => Apply(true, device, null)));
        }
        list.Controls.Add(Card("Floating window on this screen",
            "A window you can move and resize, for a screen without touch. It can stay on top if you like (tray menu).", now == "floating",
            () => Apply(true, "floating", Screen.FromControl(f))));

        if (Store.FirstRun)
        {
            var before = new LinkLabel { Text = "I have used it before: choose its folder", AutoSize = true, LinkColor = accent, ActiveLinkColor = Color.White, Margin = new Padding(0, 10, 0, 0) };
            before.LinkClicked += (s, e) => OldCopy.Choose();
            list.Controls.Add(before);
        }
        var later = new LinkLabel { Text = "Decide later", AutoSize = true, LinkColor = dim, ActiveLinkColor = Color.White, Margin = new Padding(0, 10, 0, 0) };
        later.LinkClicked += (s, e) => f.Close();
        list.Controls.Add(later);
        return f;
    }

    // One choice: a title, a line under it, and the whole card clicks.
    public static Control Card(string title, string sub, bool current, Action pick)
    {
        var p = new Panel { Width = 520, BackColor = card, Margin = new Padding(0, 0, 0, 8), Padding = new Padding(14, 10, 14, 10), Cursor = Cursors.Hand, AutoSize = true, AutoSizeMode = AutoSizeMode.GrowAndShrink, MinimumSize = new Size(520, 0) };
        var t = new Label { Text = title + (current ? "   (now)" : ""), Font = new Font("Segoe UI Semibold", 11f), AutoSize = true, Location = new Point(14, 10), ForeColor = current ? accent : Color.White };
        var d = new Label { Text = sub, ForeColor = dim, AutoSize = true, MaximumSize = new Size(490, 0), Location = new Point(14, 36), Margin = new Padding(0, 0, 0, 4) };
        p.Controls.Add(t); p.Controls.Add(d);
        p.Paint += (s, e) => { if (current) using (var pen = new Pen(accent, 2)) e.Graphics.DrawRectangle(pen, 1, 1, p.Width - 2, p.Height - 2); };
        EventHandler click = (s, e) => { var f = p.FindForm(); pick(); if (f != null) f.Close(); };
        EventHandler enter = (s, e) => p.BackColor = hover, leave = (s, e) => { if (!p.ClientRectangle.Contains(p.PointToClient(Cursor.Position))) p.BackColor = card; };
        foreach (Control c in new Control[] { p, t, d }) { c.Click += click; c.MouseEnter += enter; c.MouseLeave += leave; c.Cursor = Cursors.Hand; }
        return p;
    }

    static void Apply(bool on, string monitor, Screen floatOn)
    {
        new Thread(() => Standalone.Use(on, monitor, floatOn)) { IsBackground = true }.Start();
        Program.Notify(on ? "Panel set up" : "Using iCUE",
            on ? "Right-click the tray icon to change the screen, or to hide the panel for a while (Desktop mode)."
               : "Drag Control Center.icuewidget into iCUE's widgets for the Xeneon Edge. If it asks for a code, type the one this PC shows. Double-click the tray icon to open the editor.");
    }

    public static void ShowWidgetFile() // also from a screen asking to connect (companion\Pairing.cs)
    {
        var dir = AppDomain.CurrentDomain.BaseDirectory;
        var file = Path.Combine(dir, "Control Center.icuewidget");
        try { System.Diagnostics.Process.Start("explorer.exe", File.Exists(file) ? "/select,\"" + file + "\"" : "\"" + dir + "\""); }
        catch (Exception e) { Log.Write("welcome: " + e.Message); }
    }
}
