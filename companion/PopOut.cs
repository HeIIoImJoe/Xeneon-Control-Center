using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Drawing;
using System.Drawing.Drawing2D;
using System.IO;
using System.Linq;
using System.Runtime.InteropServices;
using System.Text.RegularExpressions;
using System.Threading;
using System.Windows.Forms;

// ---------- Pop-outs: any tile in a window of its own, on any screen ----------
// A tile popped out of the panel shows in a window of this app (WebView2, see WebView2.cs) on the screen chosen; its
// place on the panel shows a Put back card meanwhile. The window loads the panel's own page with ?popout=<tile id>, so
// the tile has the same data, pop-ups and controls, and keeps reading while it shows. Two kinds:
//   window:  an ordinary window with its title bar, on the taskbar.
//   pinned:  borderless and always on top, moved by its grip, no minimise or maximise, off the taskbar; it does not take
//            the focus until it is clicked, and hides while a full-screen game or app is in front (on by default).
// Both open again where they were left (place, size and screen) when the app starts. Saved in data\popouts.json.
//
// Kept safe alongside games with anti-cheat: these are ordinary windows of this process only. Nothing is injected,
// hooked or read from other programs, no input is sent, and no window is see-through, click-through or full-screen.
// The only look at other programs is which window is in front and whether it fills its screen, once a second, and
// only while a pinned window is open.

class PopOutService : Service
{
    public PopOutService() : base("popouts", 5000) { }
    public override bool AlwaysOn { get { return true; } } // the panel's Put back cards need the list whatever it shows
    protected override object Read() { return PopOuts.Snapshot(); }
    public override object Do(string action, object args)
    {
        switch (action)
        {
            case "open": PopOuts.Open(args); break;
            case "back": PopOuts.Back(J.S(args, "panel"), J.S(args, "tile")); break;
            case "mode": PopOuts.SetMode(J.S(args, "panel"), J.S(args, "tile"), J.S(args, "mode")); break;
            case "room": PopOuts.Room(J.S(args, "panel"), J.S(args, "tile"), J.B(args, "on")); break;
            case "hideInGames": PopOuts.SetHideInGames(J.B(args, "on")); break;
            default: return base.Do(action, args);
        }
        return PopOuts.Snapshot();
    }
}

static class PopOuts
{
    public const int Most = 12;
    public static string Page = Server.Url; // the panel page every pop-out shows (only a test picture rig points it elsewhere)
    static readonly string file = Path.Combine(Store.Dir, "popouts.json");
    static readonly string profile = Path.Combine(Store.Dir, "popout-browser");
    static readonly object gate = new object();
    static readonly List<Entry> entries = new List<Entry>();
    static bool hideInGames = true, loaded;
    static volatile bool gameInFront;
    static string problem = "";

    public class Entry
    {
        public string Panel, Tile, Mode, Label, Screen;
        public int W, H;           // the tile's size on its panel, in the panel's pixels (a pop-out starts at that size)
        public int[] Place;        // the window's last place and size, in screen pixels
        public PopOutWindow Window; // on the pop-outs' own thread
        public string Key { get { return Panel + "\n" + Tile; } }
    }

    // ---- Saved list ----

    static void Load()
    {
        if (loaded) return;
        loaded = true;
        try
        {
            if (!File.Exists(file)) return;
            var d = J.Parse(File.ReadAllText(file));
            hideInGames = J.Get(d, "hideInGames") == null || J.B(d, "hideInGames");
            foreach (var o in J.A(d, "list"))
            {
                var e = new Entry { Panel = J.S(o, "panel"), Tile = J.S(o, "tile"), Mode = J.S(o, "mode") == "pinned" ? "pinned" : "window",
                    Label = J.S(o, "label"), Screen = J.S(o, "screen"), W = (int)J.N(o, "w"), H = (int)J.N(o, "h") };
                var p = J.A(o, "place");
                if (p.Length == 4) e.Place = p.Select(x => Convert.ToInt32(x)).ToArray();
                if (ValidId(e.Tile) && e.Panel != "" && entries.Count < Most) entries.Add(e);
            }
        }
        catch (Exception e) { Log.Write("popouts.json unreadable: " + e.Message); }
    }

    static void Save()
    {
        try
        {
            var list = entries.Select(e => (object)J.O("panel", e.Panel, "tile", e.Tile, "mode", e.Mode, "label", e.Label, "screen", e.Screen,
                "w", e.W, "h", e.H, "place", e.Place == null ? null : e.Place.Select(x => (object)x).ToArray())).ToArray();
            var temp = file + ".tmp";
            File.WriteAllText(temp, J.Text(J.O("hideInGames", hideInGames, "list", list)));
            if (File.Exists(file)) File.Replace(temp, file, null); else File.Move(temp, file);
        }
        catch (Exception e) { Log.Write("popouts: could not save: " + e.Message); }
    }

    static bool ValidId(string id) { return id != null && Regex.IsMatch(id, "^[A-Za-z0-9_-]{1,40}$"); }
    static string Clean(string s, int max)
    {
        s = new string((s ?? "").Where(c => !char.IsControl(c)).ToArray()).Trim();
        return s.Length > max ? s.Substring(0, max) : s;
    }

    // ---- What the panel sees ----

    public static object Snapshot()
    {
        lock (gate)
        {
            Load();
            var screens = Screen.AllScreens.OrderBy(s => s.Bounds.X).ThenBy(s => s.Bounds.Y)
                .Select(s => (object)J.O("id", s.DeviceName, "name", Standalone.Describe(s), "main", s.Primary)).ToArray();
            return J.O("available", WebView2.Available, "problem", problem, "hideInGames", hideInGames, "gameInFront", gameInFront && hideInGames,
                "most", Most, "screens", screens,
                "list", entries.Select(e => (object)J.O("panel", e.Panel, "tile", e.Tile, "mode", e.Mode, "screen", e.Screen)).ToArray());
        }
    }

    static void Changed() { Service s; if (Program.Services.TryGetValue("popouts", out s)) s.Refresh(); }

    // ---- Asked by the panel ----

    public static void Open(object args)
    {
        var panel = Clean(J.S(args, "panel"), 64);
        var tile = J.S(args, "tile");
        if (panel == "" || !ValidId(tile)) throw new ArgumentException("That tile cannot be popped out.");
        if (!WebView2.Available) throw new InvalidOperationException("Pop-outs need Microsoft Edge WebView2 Runtime, which comes with Windows 11 and Microsoft Edge.");
        var screen = J.S(args, "screen");
        if (screen != "" && !Screen.AllScreens.Any(s => s.DeviceName == screen)) screen = "";
        var mode = J.S(args, "mode") == "pinned" ? "pinned" : "window";
        Entry e;
        lock (gate)
        {
            Load();
            e = entries.FirstOrDefault(x => x.Panel == panel && x.Tile == tile);
            if (e == null)
            {
                if (entries.Count >= Most) throw new InvalidOperationException("Up to " + Most + " tiles can be popped out at once.");
                e = new Entry { Panel = panel, Tile = tile };
                entries.Add(e);
            }
            else if (e.Screen != screen) e.Place = null; // asked for another screen: it starts afresh there
            e.Mode = mode;
            e.Screen = screen;
            e.Label = Clean(J.S(args, "label"), 80);
            e.W = Math.Max(60, Math.Min(4000, (int)J.N(args, "w")));
            e.H = Math.Max(60, Math.Min(4000, (int)J.N(args, "h")));
            Save();
        }
        Log.Write("pop-out: " + mode + " for tile " + tile + " on " + (screen == "" ? "the main screen" : screen));
        Post(() => Show(e, true));
        Changed();
    }

    public static void Back(string panel, string tile)
    {
        Entry e;
        lock (gate)
        {
            Load();
            e = entries.FirstOrDefault(x => x.Panel == panel && x.Tile == tile);
            if (e == null) return;
            entries.Remove(e);
            Save();
        }
        Post(() => { if (e.Window != null) { e.Window.Release(); e.Window = null; } Watch(); });
        Changed();
    }

    public static void SetMode(string panel, string tile, string mode)
    {
        Entry e;
        lock (gate)
        {
            e = entries.FirstOrDefault(x => x.Panel == panel && x.Tile == tile);
            if (e == null) return;
            e.Mode = mode == "pinned" ? "pinned" : "window";
            Save();
        }
        Post(() => { if (e.Window != null) { e.Window.Release(); e.Window = null; } Show(e, true); });
        Changed();
    }

    // A pop-up or sheet opened in the window: it grows to give it room, and goes back to its own size afterwards.
    public static void Room(string panel, string tile, bool on)
    {
        Entry e;
        lock (gate) e = entries.FirstOrDefault(x => x.Panel == panel && x.Tile == tile);
        if (e != null) Post(() => { if (e.Window != null) e.Window.Room(on); });
    }

    public static void SetHideInGames(bool on)
    {
        lock (gate) { hideInGames = on; Save(); }
        Post(() => { gameInFront = false; Watch(); ApplyGameHide(); });
        Changed();
    }

    // The window's own Put back, its close button or Alt+F4.
    public static void PutBack(Entry e) { Back(e.Panel, e.Tile); }

    public static void Placed(Entry e, Rectangle r, string screen)
    {
        lock (gate)
        {
            e.Place = new[] { r.X, r.Y, r.Width, r.Height };
            e.Screen = screen;
            if (entries.Contains(e)) Save();
        }
    }

    // ---- The windows' own thread ----

    static Control marshal;
    static Thread thread;
    static ICoreWebView2Environment environment;
    static bool starting;
    static readonly List<Action> waiting = new List<Action>();
    static volatile bool exiting;

    // At start: opens the pop-outs saved last time.
    public static void Start()
    {
        bool any;
        lock (gate) { Load(); any = entries.Count > 0; }
        if (!any) return;
        if (!WebView2.Available) { problem = "Microsoft Edge WebView2 Runtime is not installed."; Log.Write("pop-outs: " + problem); return; }
        Post(() => { List<Entry> all; lock (gate) all = entries.ToList(); foreach (var e in all) Show(e, false); });
    }

    static void Post(Action a)
    {
        lock (gate)
        {
            if (exiting) return;
            if (thread == null)
            {
                var ready = new ManualResetEvent(false);
                thread = new Thread(() =>
                {
                    // Real pixels on every screen (per-monitor DPI), for this thread's windows only.
                    try { SetThreadDpiAwarenessContext(new IntPtr(-4)); } catch (Exception) { }
                    // Videos in tiles play with their sound without a tap first, as on the panel.
                    Environment.SetEnvironmentVariable("WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS", "--autoplay-policy=no-user-gesture-required --disable-features=Translate");
                    marshal = new Control();
                    marshal.CreateControl();
                    ready.Set();
                    Application.ThreadException += (s, x) => Log.Write("pop-outs: " + x.Exception);
                    Application.Run();
                }) { IsBackground = true, Name = "pop-outs" };
                thread.SetApartmentState(ApartmentState.STA);
                thread.Start();
                ready.WaitOne(5000);
            }
        }
        try { marshal.BeginInvoke(a); } catch (Exception x) { Log.Write("pop-outs: " + x.Message); }
    }

    // WebView2's environment is made once and shared by every pop-out (one set of browser processes).
    static void WithEnvironment(Action a)
    {
        if (environment != null) { a(); return; }
        waiting.Add(a);
        if (starting) return;
        starting = true;
        try
        {
            WebView2.Start(profile, (hr, env) =>
            {
                starting = false;
                if (hr < 0 || env == null) { problem = "WebView2 did not start (0x" + hr.ToString("X8") + ")."; Log.Write("pop-outs: " + problem); waiting.Clear(); Changed(); return; }
                environment = env;
                problem = "";
                var all = waiting.ToList();
                waiting.Clear();
                foreach (var w in all) w();
            }, Standalone.SpeakerSwitch);
        }
        catch (Exception x) { starting = false; waiting.Clear(); problem = x.Message; Log.Write("pop-outs: " + x.Message); Changed(); }
    }

    static void Show(Entry e, bool fresh)
    {
        if (exiting) return;
        lock (gate) if (!entries.Contains(e)) return;
        if (e.Window != null && !e.Window.IsDisposed && e.Window.Mode == e.Mode)
        {
            if (fresh && e.Place == null) e.Window.MoveToChosen(); // asked for another screen
            e.Window.Present(fresh);
            return;
        }
        if (e.Window != null) { e.Window.Release(); e.Window = null; }
        WithEnvironment(() =>
        {
            lock (gate) if (!entries.Contains(e) || e.Window != null) return;
            try
            {
                e.Window = new PopOutWindow(e, environment);
                if (e.Mode == "pinned") e.Window.GameHide(gameInFront && hideInGames); // a game already in front: it waits
                e.Window.Present(fresh);
                Watch();
            }
            catch (Exception x) { Log.Write("pop-out window: " + x); e.Window = null; }
        });
    }

    // On exit: the windows close, but stay in the list to open again next time.
    public static void Close()
    {
        exiting = true;
        var m = marshal;
        if (m == null) return;
        try
        {
            m.Invoke((Action)(() =>
            {
                List<Entry> all;
                lock (gate) all = entries.ToList();
                foreach (var e in all) if (e.Window != null) { e.Window.SavePlace(); e.Window.Release(); e.Window = null; }
                Application.ExitThread();
            }));
        }
        catch (Exception) { }
    }

    // ---- Full-screen games: pinned windows step aside ----

    static System.Windows.Forms.Timer watch;

    static void Watch()
    {
        bool pinned;
        lock (gate) pinned = entries.Any(e => e.Mode == "pinned" && e.Window != null);
        if (pinned && hideInGames)
        {
            if (watch == null) { watch = new System.Windows.Forms.Timer { Interval = 1000 }; watch.Tick += (s, a) => CheckFront(); }
            watch.Start();
        }
        else
        {
            if (watch != null) watch.Stop();
            if (gameInFront) { gameInFront = false; ApplyGameHide(); Changed(); }
        }
    }

    static void CheckFront()
    {
        var now = FullScreenInFront();
        if (now == gameInFront) return;
        gameInFront = now;
        Log.Write(now ? "pop-outs: a full-screen app is in front, so pinned pop-outs are hidden" : "pop-outs: pinned pop-outs are back");
        ApplyGameHide();
        Changed();
    }

    static void ApplyGameHide()
    {
        List<Entry> all;
        lock (gate) all = entries.ToList();
        foreach (var e in all) if (e.Window != null && e.Mode == "pinned") e.Window.GameHide(gameInFront && hideInGames);
    }

    // Is the window in front a full-screen game or app? Windows says so for exclusive full-screen and presentations; a
    // borderless full-screen window is one with no title bar (or not maximised) that covers its whole screen. Never the
    // desktop, the taskbar, this app's own windows, or anything on the Xeneon Edge (the panel's own screen).
    static bool FullScreenInFront()
    {
        int state;
        if (SHQueryUserNotificationState(out state) == 0 && (state == 2 || state == 3 || state == 4)) // busy, D3D full screen, presentation
        {
            var w0 = GetForegroundWindow();
            if (w0 == IntPtr.Zero || !OnEdgeScreen(w0)) return true;
        }
        var w = GetForegroundWindow();
        if (w == IntPtr.Zero) return false;
        int pid;
        GetWindowThreadProcessId(w, out pid);
        if (pid == Process.GetCurrentProcess().Id) return false;
        var cls = new System.Text.StringBuilder(64);
        GetClassName(w, cls, cls.Capacity);
        var c = cls.ToString();
        if (c == "Progman" || c == "WorkerW" || c == "Shell_TrayWnd" || c == "Shell_SecondaryTrayWnd") return false;
        Rect r;
        if (!GetWindowRect(w, out r)) return false;
        var mi = new MonitorInfo { Size = Marshal.SizeOf(typeof(MonitorInfo)) };
        if (!GetMonitorInfo(MonitorFromWindow(w, 2), ref mi)) return false;
        var m = mi.Monitor;
        if (!(r.Left <= m.Left && r.Top <= m.Top && r.Right >= m.Right && r.Bottom >= m.Bottom)) return false;
        if (IsEdgeShaped(m)) return false;
        long style = GetWindowLongPtr(w, -16).ToInt64();
        bool caption = (style & 0x00C00000L) == 0x00C00000L;
        return !(caption && IsZoomed(w)); // a maximised ordinary window is not full screen
    }

    static bool OnEdgeScreen(IntPtr w)
    {
        var mi = new MonitorInfo { Size = Marshal.SizeOf(typeof(MonitorInfo)) };
        return GetMonitorInfo(MonitorFromWindow(w, 2), ref mi) && IsEdgeShaped(mi.Monitor);
    }

    static bool IsEdgeShaped(Rect m)
    {
        double w = m.Right - m.Left, h = m.Bottom - m.Top;
        if (w <= 0 || h <= 0) return false;
        return Math.Abs(Math.Max(w, h) / Math.Min(w, h) - 2560.0 / 720) < 0.05;
    }

    // ---- Tray menu ----

    public static void AddMenu(ContextMenuStrip menu)
    {
        var item = new ToolStripMenuItem("Pop-outs");
        var hide = new ToolStripMenuItem("Hide pinned pop-outs while a full-screen game is in front") { CheckOnClick = true,
            ToolTipText = "Pinned pop-outs stay on top of other windows. While a game or another app fills a screen, they hide, and come back when it leaves the front." };
        hide.Click += (s, e) => { var on = hide.Checked; new Thread(() => SetHideInGames(on)) { IsBackground = true }.Start(); };
        var all = new ToolStripMenuItem("Put every pop-out back on the panel");
        all.Click += (s, e) => new Thread(() => { List<Entry> list; lock (gate) list = entries.ToList(); foreach (var x in list) Back(x.Panel, x.Tile); }) { IsBackground = true }.Start();
        item.DropDownItems.Add(hide);
        item.DropDownItems.Add(all);
        menu.Opening += (s, e) => { lock (gate) { Load(); hide.Checked = hideInGames; all.Enabled = entries.Count > 0; } };
        menu.Items.Add(item);
    }

    // ---- Windows calls ----

    [StructLayout(LayoutKind.Sequential)] public struct Rect { public int Left, Top, Right, Bottom; }
    [StructLayout(LayoutKind.Sequential)] struct MonitorInfo { public int Size; public Rect Monitor, Work; public int Flags; }
    [DllImport("user32.dll")] static extern IntPtr SetThreadDpiAwarenessContext(IntPtr context);
    [DllImport("user32.dll")] static extern IntPtr GetForegroundWindow();
    [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr w, out int pid);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetClassName(IntPtr w, System.Text.StringBuilder name, int max);
    [DllImport("user32.dll")] static extern bool GetWindowRect(IntPtr w, out Rect r);
    [DllImport("user32.dll")] static extern IntPtr MonitorFromWindow(IntPtr w, uint flags);
    [DllImport("user32.dll")] static extern bool GetMonitorInfo(IntPtr monitor, ref MonitorInfo info);
    [DllImport("user32.dll")] static extern IntPtr GetWindowLongPtr(IntPtr w, int index);
    [DllImport("user32.dll")] static extern bool IsZoomed(IntPtr w);
    [DllImport("shell32.dll")] static extern int SHQueryUserNotificationState(out int state);
}

// One pop-out: the tile's page in WebView2, inside this app's own window.
class PopOutWindow : Form
{
    readonly PopOuts.Entry entry;
    public readonly string Mode;
    readonly bool pinned;
    ICoreWebView2Controller controller;
    ICoreWebView2 view;
    bool released, gameHidden, roomy, activatable;
    Rectangle beforeRoom;
    Color tileColor = Color.FromArgb(27, 33, 41), textColor = Color.FromArgb(237, 241, 245), accentColor = Color.FromArgb(255, 122, 69);
    readonly System.Windows.Forms.Timer look = new System.Windows.Forms.Timer { Interval = 20000 };

    // In 96-dpi pixels: the grip across the top of a pinned window, and the edge around it that resizes it.
    const int Strip = 32, Edge = 5;
    float K { get { return DeviceDpiNow / 96f; } }
    int DeviceDpiNow { get { try { var d = GetDpiForWindow(Handle); return d == 0 ? 96 : (int)d; } catch (Exception) { return 96; } } }

    public PopOutWindow(PopOuts.Entry e, ICoreWebView2Environment env)
    {
        entry = e;
        Mode = e.Mode;
        pinned = Mode == "pinned";
        Text = (e.Label == "" ? "Tile" : e.Label) + " - TileDock";
        try { Icon = Icon.ExtractAssociatedIcon(Application.ExecutablePath); } catch (Exception) { }
        StartPosition = FormStartPosition.Manual;
        AutoScaleMode = AutoScaleMode.None;
        DoubleBuffered = true;
        BackColor = tileColor;
        MinimumSize = new Size(120, 80);
        if (pinned) { FormBorderStyle = FormBorderStyle.None; ShowInTaskbar = false; MaximizeBox = false; MinimizeBox = false; TopMost = true; }
        else { FormBorderStyle = FormBorderStyle.Sizable; ShowInTaskbar = true; }
        Bounds = FirstPlace();
        // Windows 11 rounds the corners of a borderless window when asked (a style of this window only).
        if (pinned) try { int round = 2; DwmSetWindowAttribute(Handle, 33, ref round, 4); } catch (Exception) { }
        env.CreateCoreWebView2Controller(Handle, new ControllerDone(Ready));
        look.Tick += (s, a) => ReadLook();
    }

    protected override bool ShowWithoutActivation { get { return true; } } // never takes the focus from a game by opening

    protected override CreateParams CreateParams
    {
        get
        {
            var p = base.CreateParams;
            if (pinned) p.ExStyle |= 0x08000000 | 0x00000080 | 0x00000008; // no activate (until clicked), tool window (no taskbar button), top-most
            return p;
        }
    }

    // Where it was left, if that is still on a screen; otherwise in the middle of the chosen screen, at the tile's size.
    Rectangle FirstPlace()
    {
        var p = entry.Place;
        if (p != null && p[2] > 60 && p[3] > 40)
        {
            var r = new Rectangle(p[0], p[1], p[2], p[3]);
            var grab = new Rectangle(r.X + 20, r.Y, Math.Max(1, r.Width - 40), Math.Max(1, Math.Min(r.Height, 40)));
            if (Screen.AllScreens.Any(s => s.WorkingArea.IntersectsWith(grab))) return r;
        }
        var screen = Screen.AllScreens.FirstOrDefault(s => s.DeviceName == entry.Screen) ?? Screen.PrimaryScreen;
        var a = screen.WorkingArea;
        uint dx, dy;
        float k = GetDpiForMonitor(MonitorFromPoint(new Point(a.X + a.Width / 2, a.Y + a.Height / 2), 2), 0, out dx, out dy) == 0 ? dx / 96f : 1f;
        int cw = (int)(entry.W * k), ch = (int)(entry.H * k);
        int w, h;
        if (pinned) { w = cw + (int)(2 * Edge * k); h = ch + (int)((Strip + Edge) * k); }
        else { var chrome = SystemInformation.FrameBorderSize; w = cw + 2 * (int)(chrome.Width * k) + (int)(8 * k); h = ch + (int)((SystemInformation.CaptionHeight + 2 * chrome.Height + 8) * k); }
        w = Math.Min(w, a.Width * 9 / 10); h = Math.Min(h, a.Height * 9 / 10);
        // Beside other pop-outs already there (then below them), so a new one never opens hidden under another;
        // if the screen is full, back in the middle.
        var centre = new Rectangle(a.X + (a.Width - w) / 2, a.Y + (a.Height - h) / 2, w, h);
        var spot = centre;
        int gap = (int)(16 * k);
        var others = Application.OpenForms.OfType<PopOutWindow>().Where(f => f != this && f.Visible).Select(f => f.Bounds).ToList();
        for (int i = 0; i <= others.Count; i++)
        {
            var hit = others.Where(o => o.IntersectsWith(spot)).Select(o => (Rectangle?)o).FirstOrDefault();
            if (hit == null) return spot;
            spot.X = hit.Value.Right + gap;
            if (spot.Right > a.Right) { spot.X = a.X + gap; spot.Y = hit.Value.Bottom + gap; }
            if (spot.Bottom > a.Bottom) break;
        }
        return centre;
    }

    public void MoveToChosen()
    {
        if (WindowState != FormWindowState.Normal) WindowState = FormWindowState.Normal;
        // FirstPlace is already sized for the new screen's scaling, so the size Windows suggests on crossing to a screen
        // with other scaling is ignored (taking it made the window 1.25 x 1.25 too big, seen live moving 100% -> 125%).
        var r = FirstPlace();
        placing = true;
        try { Bounds = r; } finally { placing = false; }
        Bounds = r;
    }
    bool placing;

    public void Present(bool fresh)
    {
        if (!Visible && !gameHidden) Show();
        if (WindowState == FormWindowState.Minimized && fresh) WindowState = FormWindowState.Normal;
    }

    void Ready(int hr, ICoreWebView2Controller c)
    {
        if (released) { if (c != null) try { c.Close(); } catch (Exception) { } return; }
        if (hr < 0 || c == null) { Log.Write("pop-out: WebView2 window not made (0x" + hr.ToString("X8") + ")"); return; }
        controller = c;
        try { ((ICoreWebView2Controller2)c).SetDefaultBackgroundColor(new WvColor { A = 255, R = tileColor.R, G = tileColor.G, B = tileColor.B }); } catch (Exception) { }
        view = c.GetCoreWebView2();
        var settings = view.GetSettings();
        settings.SetAreDevToolsEnabled(0);
        settings.SetIsStatusBarEnabled(0);
        settings.SetAreDefaultContextMenusEnabled(0);
        settings.SetIsZoomControlEnabled(0);
        settings.SetAreHostObjectsAllowed(0);
        settings.SetIsWebMessageEnabled(0);
        long token;
        // The window shows the panel's own page and nothing else: other addresses open in the PC's browser instead.
        view.AddNavigationStarting(new NavigationStarting(a =>
        {
            var uri = a.GetUri() ?? "";
            if (Ours(uri)) return;
            a.SetCancel(1);
            if (a.GetIsUserInitiated() != 0) OpenOutside(uri);
        }), out token);
        view.AddNewWindowRequested(new NewWindowRequested(a =>
        {
            a.SetHandled(1);
            if (a.GetIsUserInitiated() != 0) OpenOutside(a.GetUri());
        }), out token);
        view.AddProcessFailed(new ProcessFailed(() =>
        {
            Log.Write("pop-out: its page stopped, so it was loaded again");
            try { BeginInvoke((Action)(() => { if (!released && view != null) try { view.Reload(); } catch (Exception) { } })); } catch (Exception) { }
        }), out token);
        // The page may see and choose the speakers (speakers.js). Only that: the microphone stays as it was.
        view.CallDevToolsProtocolMethod("Browser.setPermission", "{\"origin\":\"" + Server.Url.TrimEnd('/') + "\",\"permission\":{\"name\":\"speaker-selection\"},\"setting\":\"granted\"}", IntPtr.Zero);
        c.AddGotFocus(new FocusChanged(() => Activatable()), out token);
        Fit();
        c.SetIsVisible(Visible && !gameHidden && WindowState != FormWindowState.Minimized ? 1 : 0);
        view.Navigate(PopOuts.Page + "?popout=" + Uri.EscapeDataString(entry.Tile) + "&panel=" + Uri.EscapeDataString(entry.Panel) + (pinned ? "&pinned=1" : ""));
        var first = new System.Windows.Forms.Timer { Interval = 2500 };
        first.Tick += (s, a) => { first.Dispose(); ReadLook(); };
        first.Start();
        look.Start();
    }

    static bool Ours(string uri)
    {
        return uri.StartsWith(PopOuts.Page, StringComparison.OrdinalIgnoreCase) || uri == "about:blank";
    }

    static void OpenOutside(string uri)
    {
        Uri u;
        if (!Uri.TryCreate(uri, UriKind.Absolute, out u) || (u.Scheme != Uri.UriSchemeHttps && u.Scheme != Uri.UriSchemeHttp)) return;
        try { Process.Start(new ProcessStartInfo(u.AbsoluteUri) { UseShellExecute = true }); } catch (Exception e) { Log.Write("pop-out: link not opened: " + e.Message); }
    }

    // The grip and edge take the tile's own colours (themes and theme packs set them on the page).
    void ReadLook()
    {
        if (released || view == null || !Visible || gameHidden) return;
        try
        {
            view.ExecuteScript("(() => { const s = getComputedStyle(document.querySelector('#grid > .tile') || document.documentElement); return [s.getPropertyValue('--tile'), s.getPropertyValue('--text'), s.getPropertyValue('--accent')].join('|'); })()",
                new ScriptDone((hr, json) =>
                {
                    if (hr < 0 || json == null || released) return;
                    var parts = json.Trim('"').Split('|');
                    if (parts.Length != 3) return;
                    var t = Parse(parts[0], tileColor); var x = Parse(parts[1], textColor); var a = Parse(parts[2], accentColor);
                    if (t == tileColor && x == textColor && a == accentColor) return;
                    tileColor = t; textColor = x; accentColor = a;
                    BackColor = tileColor;
                    try { ((ICoreWebView2Controller2)controller).SetDefaultBackgroundColor(new WvColor { A = 255, R = t.R, G = t.G, B = t.B }); } catch (Exception) { }
                    Invalidate();
                }));
        }
        catch (Exception) { }
    }

    static Color Parse(string css, Color fallback)
    {
        css = (css ?? "").Trim();
        var m = Regex.Match(css, "^#([0-9a-fA-F]{6})$");
        if (m.Success) return Color.FromArgb(Convert.ToInt32(m.Groups[1].Value, 16) | unchecked((int)0xFF000000));
        m = Regex.Match(css, "^rgba?\\((\\d+)[ ,]+(\\d+)[ ,]+(\\d+)");
        if (m.Success) return Color.FromArgb(Math.Min(255, int.Parse(m.Groups[1].Value)), Math.Min(255, int.Parse(m.Groups[2].Value)), Math.Min(255, int.Parse(m.Groups[3].Value)));
        return fallback;
    }

    Rectangle Content()
    {
        var c = ClientRectangle;
        if (!pinned) return c;
        int e = (int)Math.Round(Edge * K), s = (int)Math.Round(Strip * K);
        return new Rectangle(e, s, Math.Max(1, c.Width - 2 * e), Math.Max(1, c.Height - s - e));
    }

    void Fit()
    {
        if (controller == null) return;
        var r = Content();
        try { controller.SetBounds(new WvRect { Left = r.Left, Top = r.Top, Right = r.Right, Bottom = r.Bottom }); } catch (Exception) { }
    }

    protected override void OnResize(EventArgs e)
    {
        base.OnResize(e);
        Fit();
        if (controller != null) try { controller.SetIsVisible(WindowState == FormWindowState.Minimized || gameHidden ? 0 : 1); } catch (Exception) { }
        Invalidate();
    }

    protected override void OnMove(EventArgs e)
    {
        base.OnMove(e);
        if (controller != null) try { controller.NotifyParentWindowPositionChanged(); } catch (Exception) { }
    }

    // ---- The grip (pinned) ----

    Rectangle BackButton()
    {
        float k = K;
        int h = (int)(24 * k), w = (int)(84 * k), right = (int)(18 * k);
        int top = ((int)Math.Round(Strip * k) - h) / 2;
        return new Rectangle(ClientSize.Width - right - w, top, w, h);
    }

    bool overBack;

    protected override void OnPaint(PaintEventArgs e)
    {
        base.OnPaint(e);
        if (!pinned) return;
        var g = e.Graphics;
        g.SmoothingMode = SmoothingMode.AntiAlias;
        g.TextRenderingHint = System.Drawing.Text.TextRenderingHint.ClearTypeGridFit;
        float k = K;
        using (var muted = new SolidBrush(Color.FromArgb(150, textColor)))
        {
            // Six grip dots, 18 px in from the left.
            float cx = 18 * k, cy = (float)Math.Round(Strip * k) / 2f, d = 3.2f * k, gap = 6 * k;
            for (int col = 0; col < 3; col++)
                for (int row = 0; row < 2; row++)
                    g.FillEllipse(muted, cx + col * gap, cy - gap / 2 + row * gap - d / 2, d, d);
            using (var label = new Font(Family, 12.5f * k, FontStyle.Bold, GraphicsUnit.Pixel))
            using (var small = new Font(Family, 12f * k, FontStyle.Regular, GraphicsUnit.Pixel))
            {
                var b = BackButton();
                var text = entry.Label == "" ? "Tile" : entry.Label;
                var area = new RectangleF(cx + 3 * gap + 8 * k, 0, Math.Max(0, b.Left - (cx + 3 * gap + 16 * k)), (float)Math.Round(Strip * k));
                using (var fmt = new StringFormat { LineAlignment = StringAlignment.Center, Trimming = StringTrimming.EllipsisCharacter, FormatFlags = StringFormatFlags.NoWrap })
                using (var brush = new SolidBrush(Color.FromArgb(200, textColor)))
                    g.DrawString(text, label, brush, area, fmt);
                using (var path = Pill(b))
                {
                    using (var fill = new SolidBrush(overBack ? accentColor : Color.FromArgb(28, textColor))) g.FillPath(fill, path);
                    using (var fmt = new StringFormat { Alignment = StringAlignment.Center, LineAlignment = StringAlignment.Center })
                    using (var brush = new SolidBrush(overBack ? Ink(accentColor) : textColor))
                        g.DrawString("Put back", small, brush, b, fmt);
                }
            }
        }
    }

    // The panel's own font where Windows has it (Windows 11), else Segoe UI.
    static FontFamily family;
    static FontFamily Family
    {
        get
        {
            if (family == null)
                try { family = new FontFamily("Segoe UI Variable Text"); } catch (Exception) { family = new FontFamily("Segoe UI"); }
            return family;
        }
    }

    static Color Ink(Color c) { return c.R * 0.299 + c.G * 0.587 + c.B * 0.114 > 150 ? Color.Black : Color.White; }

    static GraphicsPath Pill(Rectangle r)
    {
        var p = new GraphicsPath();
        int d = r.Height;
        p.AddArc(r.Left, r.Top, d, d, 90, 180);
        p.AddArc(r.Right - d, r.Top, d, d, 270, 180);
        p.CloseFigure();
        return p;
    }

    protected override void OnMouseMove(MouseEventArgs e)
    {
        base.OnMouseMove(e);
        var over = pinned && BackButton().Contains(e.Location);
        if (over != overBack) { overBack = over; Cursor = over ? Cursors.Hand : Cursors.Default; Invalidate(BackButton()); }
    }

    protected override void OnMouseLeave(EventArgs e)
    {
        base.OnMouseLeave(e);
        if (overBack) { overBack = false; Cursor = Cursors.Default; Invalidate(BackButton()); }
    }

    protected override void OnMouseUp(MouseEventArgs e)
    {
        base.OnMouseUp(e);
        if (pinned && e.Button == MouseButtons.Left && BackButton().Contains(e.Location)) PopOuts.PutBack(entry);
    }

    // ---- Window messages ----

    const int WM_NCHITTEST = 0x84, WM_NCLBUTTONDBLCLK = 0xA3, WM_MOUSEACTIVATE = 0x21, WM_ACTIVATE = 0x6, WM_EXITSIZEMOVE = 0x232, WM_DPICHANGED = 0x2E0;

    protected override void WndProc(ref Message m)
    {
        switch (m.Msg)
        {
            case WM_NCHITTEST:
                if (pinned) { m.Result = (IntPtr)HitTest(PointToClient(new Point(unchecked((short)(long)m.LParam), unchecked((short)((long)m.LParam >> 16))))); return; }
                break;
            case WM_NCLBUTTONDBLCLK:
                if (pinned) { m.Result = IntPtr.Zero; return; } // no maximise from the grip
                break;
            case WM_MOUSEACTIVATE:
                // A click is the first time it may take the focus (to type in it); until then it never does.
                if (pinned) Activatable();
                break;
            case WM_ACTIVATE:
                if (pinned && ((int)(long)m.WParam & 0xFFFF) == 0) NoActivate(); // lost the focus: back to never taking it by itself
                break;
            case WM_EXITSIZEMOVE:
                SavePlace();
                break;
            case WM_DPICHANGED:
                var r = (PopOuts.Rect)Marshal.PtrToStructure(m.LParam, typeof(PopOuts.Rect));
                if (!placing) SetWindowPos(Handle, IntPtr.Zero, r.Left, r.Top, r.Right - r.Left, r.Bottom - r.Top, 0x0004 | 0x0010); // no z-order, no activate
                Invalidate();
                m.Result = IntPtr.Zero;
                return;
        }
        base.WndProc(ref m);
    }

    int HitTest(Point p)
    {
        int e = (int)Math.Round(Edge * K) + 2, w = ClientSize.Width, h = ClientSize.Height;
        bool left = p.X < e, right = p.X >= w - e, top = p.Y < e, bottom = p.Y >= h - e;
        if (top && left) return 13; if (top && right) return 14; if (bottom && left) return 16; if (bottom && right) return 17;
        if (left) return 10; if (right) return 11; if (top) return 12; if (bottom) return 15;
        if (p.Y < (int)Math.Round(Strip * K)) return BackButton().Contains(p) ? 1 : 2; // the button, else the grip (moves it)
        return 1;
    }

    void Activatable()
    {
        if (!pinned || activatable || released) return;
        activatable = true;
        var style = GetWindowLongPtr(Handle, -20).ToInt64();
        SetWindowLongPtr(Handle, -20, new IntPtr(style & ~0x08000000L));
    }

    void NoActivate()
    {
        if (!pinned || !activatable || released) return;
        activatable = false;
        var style = GetWindowLongPtr(Handle, -20).ToInt64();
        SetWindowLongPtr(Handle, -20, new IntPtr(style | 0x08000000L));
    }

    public void SavePlace()
    {
        if (released || roomy || WindowState != FormWindowState.Normal || !IsHandleCreated) return;
        var screen = Screen.FromRectangle(Bounds);
        PopOuts.Placed(entry, Bounds, screen.DeviceName);
    }

    // ---- Room for pop-ups ----

    public void Room(bool on)
    {
        if (released || on == roomy || WindowState != FormWindowState.Normal) return;
        if (on)
        {
            beforeRoom = Bounds;
            roomy = true;
            var a = Screen.FromRectangle(Bounds).WorkingArea;
            float k = K;
            int w = Math.Min(a.Width, Math.Max(Width, (int)(980 * k))), h = Math.Min(a.Height, Math.Max(Height, (int)(640 * k)));
            int x = Math.Max(a.Left, Math.Min(Left, a.Right - w)), y = Math.Max(a.Top, Math.Min(Top, a.Bottom - h));
            SetWindowPos(Handle, IntPtr.Zero, x, y, w, h, 0x0004 | 0x0010);
        }
        else
        {
            roomy = false;
            SetWindowPos(Handle, IntPtr.Zero, beforeRoom.X, beforeRoom.Y, beforeRoom.Width, beforeRoom.Height, 0x0004 | 0x0010);
        }
    }

    // ---- Full-screen games ----

    public void GameHide(bool hide)
    {
        if (hide == gameHidden || released) return;
        gameHidden = hide;
        if (controller != null) try { controller.SetIsVisible(hide ? 0 : 1); } catch (Exception) { } // stops drawing while hidden
        if (hide) ShowWindow(Handle, 0);
        else ShowWindow(Handle, 4); // back without taking the focus
    }

    protected override void OnFormClosing(FormClosingEventArgs e)
    {
        base.OnFormClosing(e);
        if (released) return;
        // The window's own close (its x, or Alt+F4) puts the tile back; the app closing keeps it for next time.
        if (e.CloseReason == CloseReason.UserClosing) { e.Cancel = true; PopOuts.PutBack(entry); }
    }

    // Closes the window for good (Put back, a mode change, or the app closing).
    public void Release()
    {
        if (released) return;
        released = true;
        look.Stop();
        look.Dispose();
        if (controller != null) try { controller.Close(); } catch (Exception) { }
        controller = null;
        view = null;
        try { Close(); } catch (Exception) { }
        Dispose();
    }

    [DllImport("user32.dll")] static extern uint GetDpiForWindow(IntPtr w);
    [DllImport("shcore.dll")] static extern int GetDpiForMonitor(IntPtr monitor, int type, out uint x, out uint y);
    [DllImport("user32.dll")] static extern IntPtr MonitorFromPoint(Point p, uint flags);
    [DllImport("user32.dll")] static extern bool SetWindowPos(IntPtr w, IntPtr after, int x, int y, int cx, int cy, uint flags);
    [DllImport("user32.dll")] static extern bool ShowWindow(IntPtr w, int how);
    [DllImport("user32.dll")] static extern IntPtr GetWindowLongPtr(IntPtr w, int index);
    [DllImport("user32.dll")] static extern IntPtr SetWindowLongPtr(IntPtr w, int index, IntPtr value);
    [DllImport("dwmapi.dll")] static extern int DwmSetWindowAttribute(IntPtr w, int attribute, ref int value, int size);
}
