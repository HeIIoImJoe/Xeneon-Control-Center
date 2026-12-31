using System;
using System.Collections.Generic;
using System.Drawing;
using System.Drawing.Drawing2D;
using System.Drawing.Imaging;
using System.Drawing.Text;
using System.IO;
using System.Linq;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;

// ---------- Keyboard overlay: live plugins placed anywhere on the Centerpiece screen, plus UK legends and a Caps Lock glow ----------
// Works like Centerpiece Companion's plugin engine, but cheaper: pictures are drawn in memory with GDI+ (no browser, no
// PowerShell), only when what they show has changed, and no more often than every two or three seconds. Only the overlay
// slots that Companion set aside for itself are written (never 1 to 4, which hold the owner's own overlays), and turning it
// off puts back the overlay and legends that were showing before.
partial class CenterpieceService
{
    static readonly string overlayFile = Path.Combine(dir, "overlay.json");
    const int ScreenW = 1920, ScreenH = 550;

    // The plugins are add-ins now: the original ones are BuiltInPlugins in CenterpieceAddins.cs, and apps register theirs
    // with OverlayAddins.Register (see the notes at the top of CenterpieceAddins.cs).
    // Single readings: id -> label, unit, scale (0 = scale to the highest recent value)
    static readonly Dictionary<string, object[]> Readings = new Dictionary<string, object[]>
    {
        { "cpu", new object[] { "CPU", "%", 100.0 } }, { "gpu", new object[] { "GPU", "%", 100.0 } }, { "ram", new object[] { "RAM", "%", 100.0 } },
        { "gputemp", new object[] { "GPU TEMP", "°", 95.0 } }, { "cputemp", new object[] { "CPU TEMP", "°", 95.0 } }, { "fps", new object[] { "FPS", "", 0.0 } },
        { "down", new object[] { "DOWN Mbps", "", 0.0 } }, { "up", new object[] { "UP Mbps", "", 0.0 } }, { "ping", new object[] { "PING", " ms", 0.0 } }
    };
    static readonly Dictionary<string, string[]> Groups = new Dictionary<string, string[]>
    {
        { "monitors", new[] { "cpu", "gpu", "ram", "gputemp" } }, { "network", new[] { "down", "up", "ping" } }, { "game", new[] { "fps", "gputemp", "cputemp", "gpu" } }
    };
    // Companion's strip panel, over the right-hand column: the starting layout.
    static readonly Rectangle Panel = new Rectangle(1597, 5, 96, 397);
    static readonly string[] KeyNames = { "Esc", "1", "2", "3", "4", "5", "6", "7", "8", "9", "0", "-", "=", "Backspace", "Previous", "Next", "Tab", "Q", "W", "E", "R", "T", "Y", "U", "I", "O", "P", "[", "]", "\\", "Play / pause", "Volume", "Caps Lock", "A", "S", "D", "F", "G", "H", "J", "K", "L", ";", "'", "Enter", "Left Shift", "Z", "X", "C", "V", "B", "N", "M", ",", ".", "/", "Right Shift", "Up", "Left Ctrl", "Windows", "Left Alt", "Space", "Right Alt", "L1", "Right Ctrl", "Left", "Down", "Right" };
    // The keyboard laid out on a 1800 x 500 grid (x, y, width), in the same order; the screen is 1920 x 550 under it.
    static readonly int[] KeyGrid = {
        0,0,100, 100,0,100, 200,0,100, 300,0,100, 400,0,100, 500,0,100, 600,0,100, 700,0,100, 800,0,100, 900,0,100, 1000,0,100, 1100,0,100, 1200,0,100, 1300,0,200, 1600,0,100, 1700,0,100,
        0,100,150, 150,100,100, 250,100,100, 350,100,100, 450,100,100, 550,100,100, 650,100,100, 750,100,100, 850,100,100, 950,100,100, 1050,100,100, 1150,100,100, 1250,100,100, 1350,100,150, 1600,100,100, 1700,100,100,
        0,200,175, 175,200,100, 275,200,100, 375,200,100, 475,200,100, 575,200,100, 675,200,100, 775,200,100, 875,200,100, 975,200,100, 1075,200,100, 1175,200,100, 1275,200,225,
        0,300,225, 225,300,100, 325,300,100, 425,300,100, 525,300,100, 625,300,100, 725,300,100, 825,300,100, 925,300,100, 1025,300,100, 1125,300,100, 1225,300,275, 1600,300,100,
        0,400,125, 125,400,125, 250,400,125, 375,400,625, 1000,400,125, 1125,400,125, 1250,400,125, 1500,400,100, 1600,400,100, 1700,400,100 };

    class OvItem { public string P, S = ""; public int X, Y, W, H, C = 0xFFC400; }

    readonly object ovGate = new object();
    readonly AutoResetEvent ovWake = new AutoResetEvent(false);
    Thread ovThread, ovKeysThread;
    uint ovKeysThreadId;
    volatile bool ovStop, ovForce, ovWant, ovAgain;
    volatile int ovKeyState; // Shift (1) and Caps Lock (2) as last seen, so our legends follow them
    // Settings, kept in data/keyboard/overlay.json
    bool ovOn, ovUk, ovLegends = true, ovShow = true;
    List<OvItem> ovItems = new List<OvItem> { CapsItem(), new OvItem { P = "media", X = Panel.X, Y = Panel.Y, W = Panel.Width, H = Panel.Height } };

    // The Caps Lock light starts on the Caps Lock key; it can be dragged, sized and restyled like any plugin.
    static OvItem CapsItem()
    {
        var r = KeyRect(32);
        return new OvItem { P = "caps", S = "glow", X = (int)r.X + 4, Y = (int)r.Y + 4, W = (int)r.Width - 8, H = (int)r.Height - 8 };
    }
    long ovTimerEnd, ovTimerLength;   // unix ms; 0 = no timer
    // What the keyboard showed before, so turning off can put it back (saved in case the app closes first)
    int ovPrevSlot = -1, ovLegendsWere = -1;
    // Live state
    bool ovReady; int[] ovSlots; Point[] ovKeys; int ovNative = -1; DateTime ovNativeAt;
    volatile LegendStyle ovStyle = new LegendStyle();
    int ovPreviewLayer = -1; // the editor's picture can show layer 1 (set under ovDraw)
    string ovModel = "", ovStatus = "", ovHotkeys = "";
    DateTime ovSentAt, ovCheckedAt, ovSampledAt; int ovFrames, ovSamples; string ovBlocked;
    string ovArtKey = ""; Image ovArt;
    readonly Dictionary<string, List<double>> ovHistory = new Dictionary<string, List<double>>();

    void OverlayInit()
    {
        RegisterAddins();
        try
        {
            var s = File.Exists(overlayFile) ? J.Parse(File.ReadAllText(overlayFile)) : null;
            if (s != null)
            {
                ovOn = J.B(s, "on"); ovUk = J.B(s, "uk");
                ovLegends = J.Get(s, "legends") == null || J.B(s, "legends");
                ovShow = J.Get(s, "show") == null || J.B(s, "show");
                ovStyle = LegendStyle.Parse(J.Get(s, "legendStyle"));
                if (J.Get(s, "items") != null) ovItems = ParseItems(J.Get(s, "items"));
                // 2.31 kept the Caps Lock glow as a setting; it is now an item
                if (J.Get(s, "caps") is bool && J.B(s, "caps") && !ovItems.Any(i => i.P == "caps")) ovItems.Insert(0, CapsItem());
                ovTimerEnd = (long)J.N(s, "timerEnd"); ovTimerLength = (long)J.N(s, "timerLength");
                ovPrevSlot = J.Get(s, "prevSlot") == null ? -1 : (int)J.N(s, "prevSlot");
                ovLegendsWere = J.Get(s, "legendsWere") == null ? -1 : (int)J.N(s, "legendsWere");
                if (J.Get(s, "sleep") != null && ScreenSleepRule.Valid((int)J.N(s, "sleep"))) ovSleepMin = (int)J.N(s, "sleep");
            }
        }
        catch (Exception e) { Log.Write("centerpiece overlay: settings: " + e.Message); }
        if (ovOn) OverlayStart();
    }

    static List<OvItem> ParseItems(object list)
    {
        var items = new List<OvItem>();
        foreach (var x in (list as object[] ?? new object[0]).Take(24))
        {
            var p = J.S(x, "p");
            // Any well-formed id is kept, even while its add-in is missing (a plugin turned off): it is skipped when drawn
            if (!System.Text.RegularExpressions.Regex.IsMatch(p ?? "", "^[a-z][A-Za-z0-9_.:-]{0,120}$")) continue;
            int w = Clamp((int)J.N(x, "w"), 48, ScreenW), h = Clamp((int)J.N(x, "h"), 48, ScreenH);
            items.Add(new OvItem { P = p, W = w, H = h, X = Clamp((int)J.N(x, "x"), 0, ScreenW - w), Y = Clamp((int)J.N(x, "y"), 0, ScreenH - h),
                S = J.S(x, "s"), C = J.Get(x, "c") == null ? 0xFFC400 : Clamp((int)J.N(x, "c"), 0, 0xFFFFFF) });
        }
        return items;
    }

    static int Clamp(int v, int lo, int hi) { return Math.Max(lo, Math.Min(hi, v)); }
    object[] ItemsView() { return ovItems.Select(i => (object)J.O("p", i.P, "x", i.X, "y", i.Y, "w", i.W, "h", i.H, "s", i.S, "c", i.C)).ToArray(); }

    void OverlaySave()
    {
        lock (ovGate)
            try
            {
                Directory.CreateDirectory(dir);
                File.WriteAllText(overlayFile, J.Text(J.O("on", ovOn, "uk", ovUk, "legends", ovLegends, "show", ovShow, "items", ItemsView(),
                    "timerEnd", ovTimerEnd, "timerLength", ovTimerLength, "prevSlot", ovPrevSlot, "legendsWere", ovLegendsWere, "sleep", ovSleepMin, "legendStyle", ovStyle.View())));
            }
            catch (Exception e) { Log.Write("centerpiece overlay: save: " + e.Message); }
    }

    object OverlayView()
    {
        lock (ovGate)
            return J.O("on", ovOn, "uk", ovUk, "legends", ovLegends, "show", ovShow, "items", ItemsView(), "status", ovStatus,
                "timerEnd", ovTimerEnd, "timerLength", ovTimerLength, "hotkeys", ovHotkeys, "sleep", ovSleepMin, "asleep", ovOn && ovAsleep != null, "legendStyle", ovStyle.View(), "keyJobs", KeyJobsView(),
                "styleChoices", J.O("fonts", LegendStyle.Fonts, "sizes", LegendStyle.Sizes, "weights", LegendStyle.Weights, "effects", LegendStyle.Effects),
                "catalog", OverlayAddins.All().Select(a => J.O("id", a.Id, "name", a.Name, "w", a.W, "h", a.H, "x", a.X, "y", a.Y, "group", a.Group, "options", OptionsView(a.Id))).ToArray());
    }

    object OverlayDo(string action, object args)
    {
        switch (action)
        {
            case "overlay": return OverlayView();
            case "overlayFlash": Interlocked.Exchange(ref quietRead, 1); return OverlayFlash(args);
            case "overlayValues": Interlocked.Exchange(ref quietRead, 1); return AddinValues(args);
            // Only a real change redraws the frame (the panel repeats its list every 10 minutes); the panel's catalog
            // follows through the service's own read, which bumps only if the view changed.
            case "overlayAddin": { var r = OverlayAddinRegister(args); if ((bool)r) { ovForce = true; ovWake.Set(); } return r; }
            case "overlayAddinRemove": { var r = OverlayAddinRemove(args); if ((bool)r) { ovForce = true; ovWake.Set(); } return r; }
            case "overlayAddinKeep": { var r = OverlayAddinKeep(args); if ((int)r > 0) { ovForce = true; ovWake.Set(); } return r; }
            case "overlaySet":
                {
                    bool turnOn = false, turnOff = false;
                    lock (ovGate)
                    {
                        if (J.Get(args, "uk") is bool) ovUk = J.B(args, "uk");
                        if (J.Get(args, "legends") is bool) ovLegends = J.B(args, "legends");
                        if (J.Get(args, "show") is bool) ovShow = J.B(args, "show");
                        if (J.Get(args, "legendStyle") != null) ovStyle = LegendStyle.Parse(J.Get(args, "legendStyle"));
                        if (J.Get(args, "items") != null) ovItems = ParseItems(J.Get(args, "items"));
                        var sleep = J.Get(args, "sleep");
                        if (sleep != null)
                        {
                            int minutes = sleep is int ? (int)sleep : -1; // a whole number, as the widget sends it
                            if (!ScreenSleepRule.Valid(minutes)) throw new ArgumentException("Choose one of the listed screen time-outs.");
                            ovSleepMin = minutes;
                        }
                        if (J.Get(args, "on") is bool)
                        {
                            bool on = J.B(args, "on");
                            if (on && !ovOn)
                            {
                                if (OtherApp()) throw new ArgumentException("Close Centerpiece Companion first (right-click its tray icon, Quit companion): it runs its own overlay.");
                                if (!Hid.Present(ScreenId)) throw new ArgumentException("The Centerpiece keyboard is not plugged in.");
                                turnOn = true;
                            }
                            if (!on && ovOn) turnOff = true;
                            ovOn = on;
                        }
                    }
                    OverlaySave();
                    if (turnOn) OverlayStart();
                    else if (turnOff) OverlayStop();
                    else { ovForce = true; ovWake.Set(); }
                    return OverlayView();
                }
            case "overlayKeyJob": return KeyJobSet(args);
            case "overlayPreview":
                {
                    // The whole screen as it would be sent (the editor lays it under the keys)
                    lock (ovGate) foreach (var i in ovItems) WantFor(i.P);
                    Sample(false);
                    // layer 1: how the legends look while L1 is held (for the legend style's layer tint)
                    int layer = J.Get(args, "layer") is int ? Math.Max(0, Math.Min(1, (int)J.Get(args, "layer"))) : -1;
                    lock (ovDraw)
                    {
                        ovPreviewLayer = layer;
                        try { return "data:image/png;base64," + Convert.ToBase64String(Render(IsCaps(), true)); }
                        finally { ovPreviewLayer = -1; }
                    }
                }
            case "overlayTimer":
                {
                    double seconds = J.N(args, "seconds");
                    lock (ovGate)
                    {
                        if (seconds <= 0) { ovTimerEnd = 0; ovTimerLength = 0; }
                        else { ovTimerLength = (long)(Math.Min(seconds, 24 * 3600) * 1000); ovTimerEnd = NowMs() + ovTimerLength; }
                    }
                    OverlaySave(); ovForce = true; ovWake.Set();
                    return OverlayView();
                }
        }
        throw new ArgumentException("Unknown action: " + action);
    }

    static long NowMs() { return (long)(DateTime.UtcNow - new DateTime(1970, 1, 1)).TotalMilliseconds; }
    static bool IsCaps() { return (GetKeyState(0x14) & 1) != 0; }
    static bool IsShift() { return (GetAsyncKeyState(0x10) & 0x8000) != 0; }
    static int KeyState() { return (IsShift() ? 1 : 0) | (IsCaps() ? 2 : 0); }

    void OverlayToggle(ref bool setting)
    {
        lock (ovGate) setting = !setting;
        OverlaySave(); ovForce = true; ovWake.Set();
        Refresh(); // the panel's legends switch and the overlay sheet show the change too
    }

    void OverlayStart()
    {
        lock (ovGate)
        {
            ovWant = true;
            if (ovThread != null && ovThread.IsAlive)
            {
                if (!ovStop || ovAgain) return;
                // Turned off a moment ago and still putting the keyboard back: start again once it has.
                ovAgain = true;
                var last = ovThread;
                new Thread(() => { last.Join(); lock (ovGate) ovAgain = false; if (ovWant) OverlayStart(); }) { IsBackground = true, Name = "centerpiece overlay restart" }.Start();
                return;
            }
            ovStop = false; ovReady = false; ovModel = ""; ovStatus = "Starting"; ovAsleep = null;
            ovThread = new Thread(OverlayLoop) { IsBackground = true, Name = "centerpiece overlay", Priority = ThreadPriority.BelowNormal };
            ovThread.Start();
        }
        HotkeysStart();
        LayersStart();
    }

    void OverlayStop()
    {
        ovWant = false; ovStop = true; ovWake.Set();
        HotkeysStop();
    }

    void OverlayLoop()
    {
        int fails = 0;
        string lastError = null;
        while (!ovStop)
        {
            try { OverlayTick(); fails = 0; lastError = null; }
            catch (Exception e)
            {
                ovReady = false; // look at the keyboard afresh next time
                lock (ovGate) ovStatus = e.Message;
                if (e.Message != lastError) Log.Write("centerpiece overlay: " + e.Message);
                lastError = e.Message;
                fails++;
                ovWake.WaitOne(Math.Min(60000, 3000 * fails));
                continue;
            }
            // Shift and Caps Lock are looked at every 25 ms, so the legends change as soon as they are pressed
            // Looked at every 100 ms (Shift and Caps Lock every 25 ms), so a counter that changes each second (a song's time, a
            // timer) is sent within 100 ms of the change and never skips a second.
            for (int w = 0; w < 4 && !ovStop; w++) { if (ovWake.WaitOne(25)) break; if (KeyState() != ovKeyState) break; }
        }
        ovAsleep = null; // off: nothing is held back any more
        try { OverlayRestore(); }
        catch (Exception e) { Log.Write("centerpiece overlay: putting back: " + e.Message); lock (ovGate) ovStatus = "Could not put the old overlay back: " + e.Message; }
        Refresh(); Changes.Bump();
    }

    // One picture a second. 900 ms, not 1000, so a second noticed a little late does not push the next one back. While something
    // counts seconds, other changes wait for its next second (or 1.1 s when it does not come) instead of starting a beat of their own.
    string ovLead;
    internal static bool Due(bool counting, bool counted, double sinceMs) { return sinceMs >= (counting && !counted ? 1100 : 900); }

    void OverlayTick()
    {
        // Left to sleep: nothing is drawn or sent, and no timer, plugin or skin can wake it; only input on the PC does.
        if (ScreenAsleep()) return;
        // Looking for the keyboard and for Companion costs a little, so only every few seconds.
        if ((DateTime.UtcNow - ovCheckedAt).TotalSeconds > 5)
        {
            ovCheckedAt = DateTime.UtcNow;
            ovBlocked = !Hid.Present(ScreenId) ? "The keyboard is not plugged in" : OtherApp() ? "Paused while Centerpiece Companion is running" : null;
        }
        if (ovBlocked != null) { ovReady = false; SetStatus(ovBlocked); return; }
        OvItem[] items;
        bool show;
        lock (ovGate) { show = ovShow; items = ovItems.Where(i => show || i.P == "caps").ToArray(); }
        foreach (var i in items) WantFor(i.P);
        Sample(true);
        int keys = KeyState(), lastKeys = ovKeyState;
        ovKeyState = keys;
        bool caps = (keys & 2) != 0, own = OwnLegends(), shift = own && (keys & 1) != 0;
        // A press shows at once: Shift and Caps Lock (when the legends are ours), a plugin's buttons, a held layer, a change on the panel.
        bool pressed = ovForce || own && keys != lastKeys;
        string model, lead = null;
        lock (ovGate) model = string.Join(";", items.Select(i => i.P + "@" + i.X + "," + i.Y + "," + i.W + "," + i.H + "~" + i.S + "=" + ItemModel(i)))
            + "|" + caps + shift + ovUk + ovLegends + "|S" + ovStyle.Key() + "|L" + ovLayer + "@" + ovKeymapAt.Ticks + "|F" + (ovFocus == null ? "" : ovFocus.P + ovFocus.X + "," + ovFocus.Y) + "|X" + FlashModel() + "|T" + System.Runtime.CompilerServices.RuntimeHelpers.GetHashCode(OverlayTheme.Current); // a new theme (OverlayTheme.Current replaced) redraws
        // What counts seconds sets the beat: a playing song, else a running timer.
        var m = Svc("media") == null ? null : Svc("media").Snapshot;
        var leads = (J.B(m, "playing") ? items.FirstOrDefault(i => i.P == "media") : null) ?? (TimerLeft() > 0 ? items.FirstOrDefault(i => i.P == "timer") : null);
        if (leads != null) lock (ovGate) lead = ItemModel(leads);
        bool force = ovForce;
        if (model == ovModel && ovReady && !force) return;
        // Every plugin and reading goes in the one picture a second. (Counted from the start of the last one: from its end, frames
        // came every 1.3-1.5 s, so a song's seconds skipped.) A press is sent in between and does not move that beat.
        bool due = Due(lead != null, lead != ovLead, (DateTime.UtcNow - ovSentAt).TotalMilliseconds);
        if (!due && !pressed) return;
        if (doing != "") return; // a skin is being sent; wait
        if (!Monitor.TryEnter(device, 300)) return;
        var started = DateTime.UtcNow;
        try
        {
            using (var link = Link.Open(ScreenId, 1, 3))
            {
                if (link == null) throw new IOException("The keyboard's screen connection could not be opened.");
                if (!ovReady) OverlayPrepare(link);
                ovForce = false;
                OverlayShow(link, Render(caps, false, shift));
            }
        }
        finally { Monitor.Exit(device); }
        ovModel = model; ovLead = lead; if (due) ovSentAt = started; ovFrames++;
        int n = items.Count(i => i.P != "caps" && OverlayAddins.Get(i.P) != null); // missing add-ins are not drawn
        // No Changes.Bump per frame: nothing the panel shows changes with a frame, and each bump sent every screen the
        // whole state again (about 150 KB) and redrew every tile on it, once per keyboard frame.
        SetStatus(n == 0 ? (show ? "On: legends only" : "On: plugins hidden (Ctrl+Alt+P)") : "On: " + n + (n == 1 ? " plugin" : " plugins"));
    }

    // A new status reaches the panel through a fresh read of this service (which bumps only if its view changed).
    void SetStatus(string s) { lock (ovGate) { if (ovStatus == s) return; ovStatus = s; } Refresh(); }

    [DllImport("user32.dll")] static extern short GetKeyState(int key);
    // ---------- Talking to the keyboard ----------

    static int OverlaySlot(Link link) { var p = Ask(link, 50, new byte[0], x => x.Length > 0, 3000); return p[0]; }
    static int LegendsShown(Link link) { var p = Ask(link, 52, new byte[0], x => x.Length == 1, 3000); return p[0] != 0 ? 1 : 0; }

    static void SetLegends(Link link, bool on)
    {
        var p = Ask(link, 52, new[] { (byte)(on ? 1 : 0) }, x => x.Length == 1, 3000);
        if ((p[0] != 0) != on) throw new IOException("The keyboard did not change its legends.");
    }

    static void SelectOverlay(Link link, int slot) { link.Drain(); link.Screen(50, new[] { (byte)slot }); Thread.Sleep(150); }

    static Point[] LegendPositions(Link link)
    {
        var p = Ask(link, 55, new byte[0], x => x.Length == 340, 3000);
        var keys = new Point[68];
        var seen = new bool[68];
        for (int n = 0; n < 340; n += 5)
        {
            int id = p[n], x = p[n + 1] | p[n + 2] << 8, y = p[n + 3] | p[n + 4] << 8;
            if (id > 67 || seen[id] || x > 1920 || y > 550) return null;
            seen[id] = true; keys[id] = new Point(x, y);
        }
        return keys;
    }

    // The overlay slots Companion keeps for itself; we use the last two of them in turn, so a frame is never shown half-sent.
    static int[] OwnedSlots()
    {
        try
        {
            var file = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.ApplicationData), "centerpiece-companion", "hardware", "hardware.json");
            if (File.Exists(file))
            {
                var owned = J.A(J.Parse(File.ReadAllText(file)), "ownedSlots").Select(x => Convert.ToInt32(x)).Where(x => x >= 5 && x <= 10).Distinct().OrderBy(x => x).ToArray();
                if (owned.Length >= 2) return owned.Skip(owned.Length - 2).ToArray();
            }
        }
        catch (Exception e) { Log.Write("centerpiece overlay: hardware.json: " + e.Message); }
        return new[] { 9, 10 };
    }

    void OverlayPrepare(Link link)
    {
        ovSlots = OwnedSlots(); ovShownSlot = 0;
        try { ovKeys = LegendPositions(link); } catch (Exception e) { ovKeys = null; Log.Write("centerpiece overlay: legend positions: " + e.Message); }
        int active = OverlaySlot(link);
        ovNative = LegendsShown(link); ovNativeAt = DateTime.UtcNow;
        bool save = false;
        lock (ovGate)
        {
            if (ovPrevSlot < 0) { ovPrevSlot = ovSlots.Contains(active) ? 0 : active; save = true; }
            if (ovLegendsWere < 0) { ovLegendsWere = ovNative; save = true; }
        }
        if (save) OverlaySave();
        ovReady = true;
    }

    // Our own legends are drawn for UK, or when plugins sit under keys (so a key's label is hidden where a plugin covers it).
    bool OwnLegends() { lock (ovGate) if (!ovLegends) return false; else if (ovUk || ovShow && ovItems.Any(i => i.P != "caps" && CoveredKeys(i).Any())) return true; return LayerRemapped(ovLayer); }

    // Waits for the keyboard to show a slot by itself: looked at after 100 ms, then every 50 ms up to the limit.
    internal static bool SwitchedTo(Func<int> showing, int target, int limitMs, Action<int> sleep)
    {
        sleep(100);
        for (int waited = 100; ; waited += 50)
        {
            if (showing() == target) return true;
            if (waited >= limitMs) return false;
            sleep(50);
        }
    }

    // Something that may be seen as a blink on the keyboard, told at most once a minute.
    int ovShownSlot; DateTime ovOddAt = DateTime.MinValue;
    void OverlayOdd(string what)
    {
        if ((DateTime.UtcNow - ovOddAt).TotalMinutes < 1) return;
        ovOddAt = DateTime.UtcNow;
        Log.Write("centerpiece overlay: the keyboard " + what);
    }

    void OverlayShow(Link link, byte[] png)
    {
        int active = OverlaySlot(link);
        if (ovShownSlot > 0 && active != ovShownSlot) OverlayOdd("was showing slot " + active + " instead of the last picture (slot " + ovShownSlot + ")");
        ovShownSlot = 0;
        int target = active == ovSlots[0] ? ovSlots[1] : ovSlots[0];
        var manifest = J.O("slot", target, "fileName", "Control Center overlay", "fileExtension", "png", "fileSize", png.Length, "fileID", Guid.NewGuid().ToString());
        Transfer(link, 1, Encoding.UTF8.GetBytes(J.Text(manifest)), false);
        Transfer(link, 4, png, false);
        // The keyboard shows a finished overlay upload by itself; choosing the slot already showing would turn it off,
        // so only choose it if the keyboard did not switch to it. It normally has within 100-150 ms, but a busy one can take
        // longer: choosing the slot just as it got there by itself turned the whole picture off until the next one (every
        // plugin blinking away for a second), so it gets a full second first.
        bool there = SwitchedTo(() => OverlaySlot(link), target, 1000, Thread.Sleep);
        if (!there) { OverlayOdd("did not switch to the new picture by itself; chosen for it"); SelectOverlay(link, target); }
        ovShownSlot = target;
        // Native legends go off only once our own are on screen, and come back if ours are turned off.
        bool legends; lock (ovGate) legends = ovLegends;
        bool native = legends && !OwnLegends();
        // A safeguard: if the keyboard ever turns its own legends back on (e.g. Companion or XPANEL touched it), they would show
        // under ours. So what it shows is read again every 20 seconds. (The bold layer-1 legends are a different thing: see KeyboardLabels.)
        if ((DateTime.UtcNow - ovNativeAt).TotalSeconds >= 20)
        {
            try { ovNative = LegendsShown(link); } catch (Exception e) { Log.Write("centerpiece overlay: reading legends: " + e.Message); }
            ovNativeAt = DateTime.UtcNow;
        }
        if (ovNative != (native ? 1 : 0))
        {
            if (ovFrames > 0 && !native) Log.Write("centerpiece overlay: the keyboard's own legends were back on; turned off again");
            SetLegends(link, native); ovNative = native ? 1 : 0;
        }
    }

    void OverlayRestore()
    {
        if (!ovReady || OtherApp() || !Hid.Present(ScreenId)) return;
        int prev, were;
        lock (ovGate) { prev = ovPrevSlot; were = ovLegendsWere; }
        lock (device)
            using (var link = Link.Open(ScreenId, 1, 3))
            {
                if (link == null) return;
                int active = OverlaySlot(link);
                if (ovSlots.Contains(active)) SelectOverlay(link, prev > 0 ? prev : active); // no overlay before: choosing ours again turns it off
                if (were >= 0 && LegendsShown(link) != were) SetLegends(link, were == 1);
            }
        lock (ovGate) { ovPrevSlot = -1; ovLegendsWere = -1; ovStatus = "Off"; }
        ovReady = false;
        OverlaySave();
    }

    // ---------- Keys on the screen ----------

    // Where a key sits on the screen. Checked against Finalmouse's own overlay template (its space-bar logo lands on this grid);
    // the positions the keyboard reports (cmd 55) are where its legend text goes, which is not the key's middle.
    static RectangleF KeyRect(int i)
    {
        return new RectangleF(KeyGrid[i * 3] * ScreenW / 1800f, KeyGrid[i * 3 + 1] * ScreenH / 500f, KeyGrid[i * 3 + 2] * ScreenW / 1800f, 100 * ScreenH / 500f);
    }

    // Where a key's legend goes: the keyboard's own spot for it when known, else the key's middle.
    PointF LegendPoint(int i)
    {
        var keys = ovKeys;
        if (keys != null && i < keys.Length && (keys[i].X != 0 || keys[i].Y != 0)) return keys[i];
        return KeyCentre(i);
    }

    static PointF KeyCentre(int i) { var r = KeyRect(i); return new PointF(r.X + r.Width / 2, r.Y + r.Height / 2); }

    IEnumerable<int> CoveredKeys(OvItem item)
    {
        var r = new RectangleF(item.X, item.Y, item.W, item.H);
        for (int i = 0; i < 68; i++) if (r.Contains(KeyCentre(i))) yield return i;
    }

    // ---------- What each plugin shows ----------

    static Service Svc(string name) { Service s; return Program.Services.TryGetValue(name, out s) ? s : null; }

    static void WantFor(string plugin)
    {
        var addin = OverlayAddins.Get(plugin);
        if (addin != null && !addin.BuiltIn) { foreach (var name in addin.Wants) { var s = Svc(name); if (s != null) s.Want(); } return; }
        var names = plugin == "media" ? new[] { "media" } : plugin == "discord" ? new[] { "discord" } : plugin == "parcels" ? new[] { "parcels" } : plugin == "batteries" ? new[] { "system" }
            : Groups.ContainsKey(plugin) || Readings.ContainsKey(plugin) ? new[] { "system", "sensors", "hardware" } : new string[0];
        foreach (var name in names) { var s = Svc(name); if (s != null) s.Want(); }
    }

    static object Metric(string id)
    {
        var s = Svc("system");
        return s == null ? null : J.A(s.Snapshot, "metrics").FirstOrDefault(m => J.S(m, "id") == id);
    }

    // iCUE's readings (pushed by the widget in iCUE) and the companion's own (Hardware.cs), for when iCUE is not used.
    static object[] Sensors()
    {
        var s = Svc("sensors"); var h = Svc("hardware");
        var icue = s == null ? new object[0] : (s.Snapshot as object[] ?? new object[0]);
        return icue.Concat(h == null ? new object[0] : J.A(h.Snapshot, "list")).ToArray();
    }

    static double? Sensor(Func<string, string, string, bool> match)
    {
        // Sensors already picked for the widget's own tiles win, so the overlay shows the same GPU or CPU temperature.
        var picked = PickedSensors();
        foreach (var pass in new[] { true, false })
            foreach (var x in Sensors())
            {
                var id = J.S(x, "id");
                if (pass && !picked.Contains(id)) continue;
                if (match(id.ToLowerInvariant(), J.S(x, "name").ToLowerInvariant(), J.S(x, "unit"))) return J.N(x, "value");
            }
        return null;
    }

    static HashSet<string> pickedSensors = new HashSet<string>(); static int pickedAt;
    static HashSet<string> PickedSensors()
    {
        if (pickedAt == Store.Revision) return pickedSensors;
        var set = new HashSet<string>();
        Action<object> walk = null;
        walk = o =>
        {
            var d = o as Dictionary<string, object>;
            if (d != null)
            {
                object ids;
                if (d.TryGetValue("ids", out ids) && ids is object[]) foreach (var s in (object[])ids) if (s is string && ((string)s).StartsWith("icue:")) set.Add((string)s);
                foreach (var v in d.Values) walk(v);
            }
            var a = o as object[];
            if (a != null) foreach (var v in a) walk(v);
        };
        try { walk(Store.Config); } catch (Exception) { }
        pickedSensors = set; pickedAt = Store.Revision;
        return set;
    }

    static bool IsTemp(string unit) { return unit.Contains("C") && !unit.Contains("%"); }
    // iCUE names sensors after the device ("NVIDIA GeForce RTX 4080 SUPER ..."), so "gpu" alone often is not in the name.
    static bool IsGpu(string n) { return n.Contains("gpu") || n.Contains("geforce") || n.Contains("radeon") || n.Contains("nvidia") || n.Contains("rtx") || n.Contains("gtx") || n.Contains("intel arc"); }
    static bool IsCpu(string n) { return !IsGpu(n) && (n.Contains("cpu") || n.Contains("ryzen") || n.Contains("core i") || n.Contains("core ultra") || n.Contains("processor") || n.Contains("package") || n.Contains("tctl")); }
    static bool Side(string n) { return n.Contains("fan") || n.Contains("mem") || n.Contains("vram") || n.Contains("hot") || n.Contains("junction") || n.Contains("power") || n.Contains("clock"); }
    static double? GpuLoad() { return Sensor((id, name, unit) => IsGpu(name) && unit == "%" && !Side(name) && (name.Contains("load") || name.Contains("usage") || name.Contains("util"))) ?? Sensor((id, name, unit) => IsGpu(name) && unit == "%" && !Side(name)); }
    static double? GpuTemp() { return Sensor((id, name, unit) => IsGpu(name) && IsTemp(unit) && !Side(name)) ?? Sensor((id, name, unit) => IsGpu(name) && IsTemp(unit)); }
    static double? CpuTemp() { return Sensor((id, name, unit) => IsCpu(name) && IsTemp(unit) && (name.Contains("package") || name.Contains("tctl"))) ?? Sensor((id, name, unit) => IsCpu(name) && IsTemp(unit)); }
    static double? Fps() { return Sensor((id, name, unit) => id == "icue:fps") ?? Sensor((id, name, unit) => id == "fps"); }
    static double? SystemValue(string id) { var m = Metric(id); return m == null ? (double?)null : J.N(m, "value"); }

    static double? Reading(string key)
    {
        switch (key)
        {
            case "cpu": case "ram": case "down": case "up": case "ping": return SystemValue(key);
            case "gpu": return GpuLoad();
            case "gputemp": return GpuTemp();
            case "cputemp": return CpuTemp();
            case "fps": return Fps();
        }
        return null;
    }

    static IEnumerable<string> ReadingsOf(string plugin) { return Readings.ContainsKey(plugin) ? new[] { plugin } : Groups.ContainsKey(plugin) ? Groups[plugin] : new string[0]; }

    // Every two seconds, note each reading that a placed plugin shows, for its graph (two minutes kept).
    void Sample(bool timed)
    {
        if (timed && (DateTime.UtcNow - ovSampledAt).TotalMilliseconds < 2000) return;
        ovSampledAt = DateTime.UtcNow;
        string[] keys;
        lock (ovGate) keys = ovItems.SelectMany(i => ReadingsOf(i.P)).Distinct().ToArray();
        lock (ovHistory)
        {
            foreach (var k in keys)
            {
                var v = Reading(k);
                if (v == null) continue;
                List<double> list;
                if (!ovHistory.TryGetValue(k, out list)) ovHistory[k] = list = new List<double>();
                list.Add(v.Value);
                if (list.Count > 60) list.RemoveAt(0);
            }
            foreach (var gone in ovHistory.Keys.Where(k => !keys.Contains(k)).ToList()) ovHistory.Remove(gone);
            if (keys.Length > 0) ovSamples++;
        }
    }

    double[] History(string key) { lock (ovHistory) { List<double> l; return ovHistory.TryGetValue(key, out l) ? l.ToArray() : new double[0]; } }

    static string Round(double? v, int step) { return v == null ? "-" : ((int)(Math.Round(v.Value / step) * step)).ToString(); }

    static string Show(string key, double? v)
    {
        if (v == null) return "-";
        if (key == "down" || key == "up") return v.Value >= 100 ? v.Value.ToString("0") : v.Value.ToString("0.0");
        return Round(v, 1);
    }

    // A short text that changes only when the picture would; the frame is redrawn only when it does.
    string PluginModel(string plugin, OvItem item)
    {
        if (Readings.ContainsKey(plugin) || Groups.ContainsKey(plugin))
            return string.Join(",", ReadingsOf(plugin).Select(k => Show(k, Reading(k)))) + (Readings.ContainsKey(plugin) && OptOf(item, "graph") != "off" ? "#" + ovSamples : ""); // the graph moves on each sample; without it only the shown value counts
        switch (plugin)
        {
            case "media":
                {
                    var m = Svc("media") == null ? null : Svc("media").Snapshot;
                    return J.S(m, "title") + "|" + J.S(m, "artist") + "|" + J.B(m, "playing") + "|" + J.S(m, "art") + "|" + (int)MediaPosition(m);
                }
            case "clock": return DateTime.Now.ToString("yyyyMMddHHmm");
            case "timer": return ovTimerEnd == 0 ? "none" : (TimerLeft() / 1000).ToString();
            case "batteries": return string.Join(",", Batteries().Select(b => b.Key + b.Value));
            case "parcels": return string.Join(",", ParcelLines().Select(p => p[0] + p[1]));
            case "discord": return DiscordModel();
        }
        return "";
    }

    // The playing song's position now. The media service reads it once a second, so between reads it is carried on from
    // when that read arrived; the time on the keyboard then turns over on the second, like the panel's.
    readonly object mediaGate = new object();
    object mediaSeen; DateTime mediaSeenAt;
    double MediaPosition(object m)
    {
        if (m == null) return 0;
        double pos = J.N(m, "position"), len = J.N(m, "length");
        DateTime seen;
        lock (mediaGate) { if (!ReferenceEquals(m, mediaSeen)) { mediaSeen = m; mediaSeenAt = DateTime.UtcNow; } seen = mediaSeenAt; }
        if (J.B(m, "playing")) pos += Math.Min(2, (DateTime.UtcNow - seen).TotalSeconds);
        return len > 0 ? Math.Min(pos, len) : pos;
    }

    long TimerLeft() { return ovTimerEnd == 0 ? 0 : Math.Max(0, ovTimerEnd - NowMs()); }

    static List<KeyValuePair<string, int>> Batteries()
    {
        var s = Svc("system");
        return J.A(s == null ? null : s.Snapshot, "metrics").Where(m => J.S(m, "id").StartsWith("bat:"))
            .Select(m => new KeyValuePair<string, int>(J.S(m, "name"), (int)Math.Round(J.N(m, "value")))).Take(6).ToList();
    }

    static List<string[]> ParcelLines()
    {
        var s = Svc("parcels");
        return J.A(s == null ? null : s.Snapshot, "parcels").Where(p => J.S(p, "stage") != "delivered").Take(4)
            .Select(p => new[] { J.S(p, "title") != "" ? J.S(p, "title") : J.S(p, "seller") != "" ? J.S(p, "seller") : J.S(p, "carrier"), J.S(p, "eta") != "" ? J.S(p, "eta") : J.S(p, "headline") }).ToList();
    }

    // ---------- Drawing ----------

    static readonly string FontFace = "Segoe UI";
    static readonly Color Dim = Color.FromArgb(160, 255, 255, 255), Accent = Color.FromArgb(255, 255, 196, 0), Hot = Color.FromArgb(255, 255, 90, 80);
    readonly object ovDraw = new object();

    // forEditor: the editor shows its own key outlines, so legends are left to the keyboard picture there as well.
    byte[] Render(bool caps, bool forEditor, bool shift = false)
    {
        lock (ovDraw)
        using (var bmp = new Bitmap(ScreenW, ScreenH, PixelFormat.Format32bppArgb))
        {
            using (var g = Graphics.FromImage(bmp))
            {
                g.Clear(Color.Transparent);
                g.SmoothingMode = SmoothingMode.AntiAlias;
                g.TextRenderingHint = TextRenderingHint.AntiAliasGridFit;
                g.InterpolationMode = InterpolationMode.HighQualityBicubic;
                OvItem[] all, items;
                lock (ovGate) { all = ovItems.ToArray(); items = ovShow ? all.Where(i => i.P != "caps" && OverlayAddins.Get(i.P) != null).ToArray() : new OvItem[0]; }
                // The Caps Lock light goes under the legends, so the key keeps its label; the editor always shows it
                if (caps || forEditor) foreach (var i in all.Where(i => i.P == "caps")) DrawCaps(g, i);
                if (OwnLegends()) DrawLegends(g, items, shift, caps);
                foreach (var i in items) DrawItem(g, i);
                // On top while L1 is held, so each key says what it does even under a plugin
                if (!forEditor || ovPreviewLayer > 0) DrawShortcutKeys(g, items);
                if (!forEditor) DrawFocus(g, items);
                if (!forEditor) DrawFlash(g);
            }
            using (var ms = new MemoryStream()) { bmp.Save(ms, ImageFormat.Png); return ms.ToArray(); }
        }
    }

    // Looks: glow (outline with a soft fill), fill, outline, bar (along the bottom), dot, text ("CAPS")
    static void DrawCaps(Graphics g, OvItem item)
    {
        var col = Color.FromArgb(255, (item.C >> 16) & 255, (item.C >> 8) & 255, item.C & 255);
        var r = new RectangleF(item.X, item.Y, item.W, item.H);
        float radius = Math.Min(12, Math.Min(r.Width, r.Height) / 4);
        switch (item.S)
        {
            case "fill":
                using (var path = Rounded(r, radius)) using (var b = new SolidBrush(Color.FromArgb(190, col))) g.FillPath(b, path);
                break;
            case "outline":
                r.Inflate(-2, -2);
                using (var path = Rounded(r, radius)) using (var pen = new Pen(col, 4)) g.DrawPath(pen, path);
                break;
            case "bar":
                using (var path = Rounded(new RectangleF(r.X, r.Bottom - Math.Min(10, r.Height), r.Width, Math.Min(10, r.Height)), 4)) using (var b = new SolidBrush(col)) g.FillPath(b, path);
                break;
            case "dot":
                {
                    float d = Math.Min(18, Math.Min(r.Width, r.Height));
                    using (var b = new SolidBrush(col)) g.FillEllipse(b, r.X + (r.Width - d) / 2, r.Y + (r.Height - d) / 2, d, d);
                    break;
                }
            case "text":
                Text(g, "CAPS", Math.Max(9, Math.Min(r.Height * 0.5f, r.Width * 0.25f)), FontStyle.Bold, col, r, StringAlignment.Center, false, StringAlignment.Center);
                break;
            default: // glow
                r.Inflate(-3, -3);
                using (var path = Rounded(r, radius))
                {
                    using (var fill = new SolidBrush(Color.FromArgb(70, col))) g.FillPath(fill, path);
                    for (int n = 3; n >= 1; n--) using (var pen = new Pen(Color.FromArgb(n == 1 ? 255 : 60, col), n * 3)) g.DrawPath(pen, path);
                }
                break;
        }
    }

    string LegendText(int i)
    {
        bool uk; lock (ovGate) uk = ovUk;
        switch (KeyNames[i])
        {
            case "Backspace": return "⌫";
            case "Previous": return "⏮";
            case "Next": return "⏭";
            case "Play / pause": return "⏯";
            case "Volume": return "Vol";
            case "Caps Lock": return "Caps";
            case "Left Shift": case "Right Shift": return "Shift";
            case "Left Ctrl": case "Right Ctrl": return "Ctrl";
            case "Windows": return "Win";
            case "Left Alt": return "Alt";
            case "Right Alt": return uk ? "AltGr" : "Alt";
            case "Space": return "";
            case "Up": return "↑";
            case "Down": return "↓";
            case "Left": return "←";
            case "Right": return "→";
            case "\\": return uk ? "#" : "\\";   // a UK board has #~ here
        }
        return KeyNames[i];
    }

    // What a key types with Shift held (UK or US).
    string Shifted(int i)
    {
        bool uk; lock (ovGate) uk = ovUk;
        switch (KeyNames[i])
        {
            case "1": return "!"; case "2": return uk ? "\"" : "@"; case "3": return uk ? "£" : "#"; case "4": return "$"; case "5": return "%";
            case "6": return "^"; case "7": return "&"; case "8": return "*"; case "9": return "("; case "0": return ")";
            case "-": return "_"; case "=": return "+"; case "[": return "{"; case "]": return "}"; case "\\": return uk ? "~" : "|";
            case ";": return ":"; case "'": return uk ? "@" : "\""; case ",": return "<"; case ".": return ">"; case "/": return "?";
        }
        return null;
    }

    // UK shifted symbols that differ from the US printing on the keycaps.
    string UkShift(int i)
    {
        bool uk; lock (ovGate) uk = ovUk;
        if (!uk) return null;
        switch (KeyNames[i]) { case "2": return "\""; case "3": return "£"; case "'": return "@"; case "\\": return "~"; }
        return null;
    }

    // Every legend in the one style (font, size, weight, colour, outline or shadow); keys that change on the layer being held
    // can be tinted. Nothing is left from another layer: the whole picture is drawn afresh for each layer.
    void DrawLegends(Graphics g, OvItem[] items, bool shift, bool caps)
    {
        var hidden = new HashSet<int>(items.SelectMany(CoveredKeys));
        int layer = ovPreviewLayer >= 0 ? ovPreviewLayer : ovLayer;
        var st = ovStyle;
        float k = st.Size / 100f;
        Color text = st.TextColour(), dim = Color.FromArgb(text.A * 170 / 255, text), tint = st.Layer1Colour() ?? text;
        for (int i = 0; i < 68; i++)
        {
            if (hidden.Contains(i)) continue;
            if (layer > 0 && KeyboardLabels(i, layer)) continue; // the keyboard draws this one itself while the layer is held
            if (layer > 0 && ActionKey(i, layer) != null) continue; // lit up by DrawShortcutKeys instead
            var p = LegendPoint(i);
            // A remapped key shows what it does now (on the layer being held), not what its keycap says.
            var mapped = MappedLegend(i, layer);
            string main = mapped != null ? mapped[1] : LegendText(i), up = mapped != null ? mapped[0] : UkShift(i);
            if (mapped == null)
            {
                // Like typing: letters follow Shift and Caps Lock, and Shift shows the symbol a key types
                if (main.Length == 1 && main[0] >= 'A' && main[0] <= 'Z') { if (shift == caps) main = main.ToLowerInvariant(); }
                else if (shift) { var s = Shifted(i); if (s != null) { main = s; up = null; } }
            }
            if (main == "") continue;
            var base0 = layer > 0 ? MappedLegend(i, 0) : null;
            bool changed = layer > 0 && !(base0 == null && mapped == null) && !SameLegend(base0, mapped);
            var colour = changed ? tint : text;
            bool sym = main.Length == 1 && main[0] > 0x2000;
            float px = (sym ? 20 : main.Length > 3 ? 14 : 21) * k;
            if (up != null)
            {
                st.Draw(g, up, 14 * k, changed ? Color.FromArgb(dim.A, tint) : dim, new RectangleF(p.X - 50, p.Y - 28 * k, 100, 20 * k), false);
                st.Draw(g, main, px, colour, new RectangleF(p.X - 50, p.Y - 6 * k, 100, 28 * k), sym);
            }
            else st.Draw(g, main, px, colour, new RectangleF(p.X - 50, p.Y - 16 * k, 100, 32 * k), sym);
        }
    }

    // While a layer is held the keyboard draws its own legend, in its own bold font and on top of ours, on every key that
    // layer sends an F key or \ from (seen on the owner's keyboard; Home, End and keys with Ctrl/Alt get none),
    // even with its own legends turned off. No command found turns that off (XPANEL's Masked Mode only blacks out the keys),
    // so ours is left out there: one legend per key, not two.
    bool KeyboardLabels(int key, int layer)
    {
        var map = ovKeymap;
        if (map == null || layer >= map.Length) return false;
        var b = map[layer][key];
        if (b[0] == TransparentBehaviour) return false;
        int code = PlainCode(b);
        // Only what the keyboard was seen drawing: F keys and the backslash/hash keys (Home and End on layer 1 got nothing)
        bool drawn = (code >= 58 && code <= 69) || (code >= 104 && code <= 115) || code == 49 || code == 50 || code == 100;
        return drawn && (b[0] != map[0][key][0] || b[1] != map[0][key][1]);
    }

    // Keyboard functions (XPANEL's names, from its behaviour list) and the app's own shortcuts
    const int SkinSelect = 23129, OverlaySelect = 42547, SkinNext = 3191, SkinPrev = 36620, OverlayNext = 7404, OverlayPrev = 28194,
        LegendToggle = 20793, MaskToggle = 41877, PluginToggle = 60498, ProfileSelect = 52275;
    static readonly Color SkinTone = Color.FromArgb(255, 190, 120, 255), OverlayTone = Color.FromArgb(255, 45, 226, 255),
        PluginTone = Color.FromArgb(255, 90, 230, 120), ControlTone = Color.FromArgb(255, 255, 90, 170), KeyboardTone = Color.FromArgb(255, 255, 150, 60);

    // What a key does on a held layer when that is a keyboard or app action worth lighting up: { name, line under it }
    // and its colour; null for ordinary keys.
    Tuple<string, string, Color> ActionKey(int key, int layer)
    {
        var map = ovKeymap;
        if (map == null || layer >= map.Length) return null;
        var b = map[layer][key];
        if (b[0] == TransparentBehaviour) return null;
        int p = b[1];
        switch (b[0])
        {
            case SkinSelect: return Tuple.Create("Skin " + p, SkinName(p), SkinTone);
            case OverlaySelect: return Tuple.Create("Overlay " + p, "", OverlayTone);
            case SkinNext: return Tuple.Create("Skin +", "next", SkinTone);
            case SkinPrev: return Tuple.Create("Skin -", "previous", SkinTone);
            case OverlayNext: return Tuple.Create("Overlay +", "next", OverlayTone);
            case OverlayPrev: return Tuple.Create("Overlay -", "previous", OverlayTone);
            case LegendToggle: return Tuple.Create("Legends", "Finalmouse", KeyboardTone);
            case MaskToggle: return Tuple.Create("Mask", "Finalmouse", KeyboardTone);
            case PluginToggle: return Tuple.Create("Plugin mode", "Finalmouse", KeyboardTone);
            case ProfileSelect: return Tuple.Create("Profile " + (p + 1), "", KeyboardTone);
        }
        var m = MappedLegend(key, layer);
        if (m == null || m[0] != null) return null;
        bool legends, show; lock (ovGate) { legends = ovLegends; show = ovShow; }
        if (m[1] == "Legends") return Tuple.Create(legends ? "Legends on" : "Legends off", "this app", OverlayTheme.Current.Accent);
        if (m[1] == "Plugins") return Tuple.Create(show ? "Plugins on" : "Plugins off", "tap: show/hide", PluginTone);
        if (m[1] == "Plugin control") return Tuple.Create("Control", "next plugin", ControlTone);
        return null;
    }

    // The largest size up to max (pixels) at which text fits the width, so short keys keep whole words
    static float Fit(Graphics g, LegendStyle st, string text, float max, float width)
    {
        var face = st.Face();
        for (float px = max; px > 9; px -= 1)
            using (var f = new Font(face.Item1, px, face.Item2, GraphicsUnit.Pixel))
                if (g.MeasureString(text, f).Width <= width) return px;
        return 9;
    }

    // The name of the skin in a slot (1-5), short, without its file type
    string SkinName(int slot)
    {
        object[] list; lock (gate) list = slots;
        if (list == null || slot < 1 || slot > list.Length) return "";
        var name = J.S(list[slot - 1], "name") ?? "";
        if (name == "") return J.Get(list[slot - 1], "empty") is bool && (bool)J.Get(list[slot - 1], "empty") ? "empty" : "";
        name = Path.GetFileNameWithoutExtension(name);
        return name.Length > 14 ? name.Substring(0, 13) + "…" : name;
    }

    // While L1 is held, the keys that turn the legends and plugins on and off are lit up with their names, whether legends
    // are shown or hidden: so the key that brings hidden legends back can always be found.
    void DrawShortcutKeys(Graphics g, OvItem[] items)
    {
        int layer = ovPreviewLayer >= 0 ? ovPreviewLayer : ovLayer;
        if (layer == 0 || ovKeymap == null) return;
        var st = ovStyle;
        for (int i = 0; i < 68; i++)
        {
            // Drawn over plugins too: while L1 is held, what the key does matters more than what sits on it
            var a = ActionKey(i, layer);
            if (a == null) continue;
            var r = KeyRect(i);
            r.Inflate(-6, -6);
            // Bright, so what each key does is clear at a glance: a tinted fill and a solid edge in the action's colour
            using (var path = Rounded(r, 10))
            {
                using (var fill = new SolidBrush(Color.FromArgb(150, a.Item3))) g.FillPath(fill, path);
                using (var pen = new Pen(a.Item3, 4)) g.DrawPath(pen, path);
            }
            var c = new RectangleF(r.X + 2, r.Y + r.Height / 2 - (a.Item2 == "" ? 14 : 22), r.Width - 4, 26);
            st.Draw(g, a.Item1, Fit(g, st, a.Item1, 20, r.Width - 8), Color.White, c, false);
            if (a.Item2 != "") st.Draw(g, a.Item2, Fit(g, st, a.Item2, 13, r.Width - 8), Color.FromArgb(235, 255, 255, 255), new RectangleF(r.X + 2, c.Bottom, r.Width - 4, 18), false);
        }
    }

    static bool SameLegend(string[] a, string[] b) { return a != null && b != null && a[0] == b[0] && a[1] == b[1]; }

    static GraphicsPath Rounded(RectangleF r, float radius)
    {
        var path = new GraphicsPath();
        float d = Math.Min(radius * 2, Math.Min(r.Width, r.Height));
        path.AddArc(r.X, r.Y, d, d, 180, 90);
        path.AddArc(r.Right - d, r.Y, d, d, 270, 90);
        path.AddArc(r.Right - d, r.Bottom - d, d, d, 0, 90);
        path.AddArc(r.X, r.Bottom - d, d, d, 90, 90);
        path.CloseFigure();
        return path;
    }

    static void Text(Graphics g, string s, float size, FontStyle style, Color color, RectangleF r, StringAlignment align = StringAlignment.Center, bool wrap = false, StringAlignment line = StringAlignment.Near)
    {
        if (r.Width < 4 || r.Height < 4) return;
        using (var f = new Font(FontFace, Math.Max(6, size), style, GraphicsUnit.Pixel))
        using (var b = new SolidBrush(color))
        using (var fmt = new StringFormat { Alignment = align, LineAlignment = line, Trimming = StringTrimming.EllipsisCharacter })
        {
            if (!wrap) fmt.FormatFlags = StringFormatFlags.NoWrap;
            g.DrawString(s ?? "", f, b, r, fmt);
        }
    }

    static void Bar(Graphics g, float x, float y, float w, double fraction, Color color)
    {
        if (w < 6) return;
        fraction = Math.Max(0, Math.Min(1, fraction));
        using (var back = new SolidBrush(Color.FromArgb(50, 255, 255, 255))) using (var p = Rounded(new RectangleF(x, y, w, 5), 2.5f)) g.FillPath(back, p);
        if (fraction > 0.02) using (var fill = new SolidBrush(color)) using (var p = Rounded(new RectangleF(x, y, (float)(w * fraction), 5), 2.5f)) g.FillPath(fill, p);
    }

    static Color Heat(double fraction) { return fraction > 0.85 ? Hot : fraction > 0.6 ? Accent : Color.FromArgb(255, 90, 200, 255); }

    static void Spark(Graphics g, RectangleF r, double[] values, double scale, Color color)
    {
        if (values.Length < 2 || r.Width < 10 || r.Height < 8) return;
        double top = scale > 0 ? scale : Math.Max(1, values.Max() * 1.15);
        var pts = new PointF[values.Length];
        for (int n = 0; n < values.Length; n++)
            pts[n] = new PointF(r.X + r.Width * n / 59f + r.Width * (60 - values.Length) / 59f, r.Bottom - (float)(Math.Max(0, Math.Min(1, values[n] / top)) * r.Height));
        using (var area = new GraphicsPath())
        {
            area.AddLines(pts);
            area.AddLine(pts[pts.Length - 1], new PointF(pts[pts.Length - 1].X, r.Bottom));
            area.AddLine(new PointF(pts[pts.Length - 1].X, r.Bottom), new PointF(pts[0].X, r.Bottom));
            area.CloseFigure();
            using (var fill = new LinearGradientBrush(new RectangleF(r.X, r.Y - 1, r.Width, r.Height + 2), Color.FromArgb(110, color), Color.FromArgb(0, color), 90f)) g.FillPath(fill, area);
        }
        using (var pen = new Pen(color, 2) { LineJoin = LineJoin.Round }) g.DrawLines(pen, pts);
    }

    // One reading in a cell: label, number, then a graph when there is room (or a bar).
    void DrawReading(Graphics g, RectangleF c, string key)
    {
        var info = Readings[key];
        double scale = (double)info[2];
        var v = Reading(key);
        double fraction = v == null ? -1 : scale > 0 ? v.Value / scale : -1;
        float pad = Math.Max(5, Math.Min(10, c.Height * 0.08f));
        var inner = new RectangleF(c.X + pad, c.Y + pad, c.Width - pad * 2, c.Height - pad * 2);
        float label = Clamp((int)(Math.Min(inner.Height * 0.16f, inner.Width * 0.14f)), 9, 14);
        float value = Clamp((int)Math.Min(inner.Height * 0.36f, inner.Width * 0.24f), 12, 44);
        bool wideCell = inner.Width > inner.Height * 1.7f;
        Color tone = fraction >= 0 ? Heat(fraction) : Color.FromArgb(255, 90, 200, 255);
        bool graphs = Opt("graph") != "off";
        var hist = graphs ? History(key) : new double[0];
        if (wideCell && inner.Height < 120)
        {
            // Short and wide: words on the left, graph on the right
            float textW = graphs ? Math.Min(inner.Width * 0.45f, value * 3.6f) : inner.Width;
            Text(g, (string)info[0], label, FontStyle.Bold, Dim, new RectangleF(inner.X, inner.Y, textW, label + 4), StringAlignment.Near);
            Text(g, Show(key, v) + (v == null ? "" : (string)info[1]), value, FontStyle.Bold, Color.White, new RectangleF(inner.X - 2, inner.Y + label + 2, textW + 4, value * 1.4f), StringAlignment.Near);
            var gr = new RectangleF(inner.X + textW + 6, inner.Y + 2, inner.Width - textW - 6, inner.Height - 4);
            if (hist.Length >= 2) Spark(g, gr, hist, scale, tone); else if (fraction >= 0 && graphs) Bar(g, gr.X, gr.Bottom - 5, gr.Width, fraction, tone);
            return;
        }
        Text(g, (string)info[0], label, FontStyle.Bold, Dim, new RectangleF(inner.X, inner.Y, inner.Width, label + 4), StringAlignment.Near);
        Text(g, Show(key, v) + (v == null ? "" : (string)info[1]), value, FontStyle.Bold, Color.White, new RectangleF(inner.X - 2, inner.Y + label + 1, inner.Width + 4, value * 1.4f), StringAlignment.Near);
        float below = inner.Y + label + value * 1.35f + 4;
        var graph = new RectangleF(inner.X, below, inner.Width, inner.Bottom - below);
        if (graph.Height >= 18 && hist.Length >= 2) Spark(g, graph, hist, scale, tone);
        else if (fraction >= 0 && graphs) Bar(g, inner.X, inner.Bottom - 5, inner.Width, fraction, tone);
    }

    // Cells for n things in a box: a column when tall, a row when wide, a grid when square.
    static RectangleF[] Cells(RectangleF r, int n)
    {
        if (n <= 0) return new RectangleF[0];
        int cols, rows;
        if (r.Height >= r.Width * 1.5f) { cols = 1; rows = n; }
        else if (r.Width >= r.Height * 1.5f) { rows = r.Height >= 180 && n > 2 ? 2 : 1; cols = (n + rows - 1) / rows; }
        else { cols = n == 1 ? 1 : 2; rows = (n + cols - 1) / cols; }
        var cells = new RectangleF[n];
        for (int i = 0; i < n; i++)
            cells[i] = new RectangleF(r.X + r.Width * (i % cols) / cols, r.Y + r.Height * (i / cols) / rows, r.Width / cols, r.Height / rows);
        return cells;
    }

    void DrawItem(Graphics g, OvItem item)
    {
        var r = new RectangleF(item.X, item.Y, item.W, item.H);
        ovDrawing = item;
        int op = Opacity(item); // only the panel behind the plugin fades; its words and pictures stay solid
        if (op > 0)
            using (var p = Rounded(r, 12))
            {
                using (var b = new SolidBrush(Color.FromArgb(240 * op / 100, 12, 12, 16))) g.FillPath(b, p);
                using (var pen = new Pen(Color.FromArgb(60 * op / 100, 255, 255, 255), 1)) g.DrawPath(pen, p);
            }
        var state = g.Save();
        using (var clip = Rounded(r, 12)) g.SetClip(clip);
        try
        {
            if (Readings.ContainsKey(item.P)) { DrawReading(g, r, item.P); return; }
            if (Groups.ContainsKey(item.P))
            {
                var keys = Groups[item.P];
                var cells = Cells(r, keys.Length);
                for (int n = 0; n < keys.Length; n++) DrawReading(g, cells[n], keys[n]);
                return;
            }
            switch (item.P)
            {
                case "media": DrawMedia(g, r); break;
                case "clock": DrawClock(g, r); break;
                case "timer": DrawTimer(g, r); break;
                case "batteries": DrawBatteries(g, r); break;
                case "parcels": DrawParcels(g, r); break;
                case "discord": DrawDiscord(g, r); break;
                default:
                    {
                        var addin = OverlayAddins.Get(item.P);
                        if (addin != null && !addin.BuiltIn)
                            try { addin.Draw(new AddinContext(this, item), g, r); }
                            catch (Exception e) { AddinFailed(item.P, e); }
                        break;
                    }
            }
        }
        finally { g.Restore(state); }
    }

    void DrawMedia(Graphics g, RectangleF r)
    {
        var m = Svc("media") == null ? null : Svc("media").Snapshot;
        float pad = 8;
        if (J.S(m, "title") == "") { Text(g, "Nothing playing", 12, FontStyle.Bold, Dim, r, StringAlignment.Center, true, StringAlignment.Center); return; }
        var art = Art(J.S(m, "art"));
        double len = Opt("bar") == "off" ? 0 : J.N(m, "length"), pos = MediaPosition(m);
        bool playing = J.B(m, "playing");
        RectangleF box, text;
        if (Opt("art") == "off") { box = RectangleF.Empty; text = new RectangleF(r.X + pad + 4, r.Y + pad, r.Width - pad * 2 - 8, r.Height - pad * 2); }
        else if (r.Height >= r.Width * 1.3f)
        {
            box = new RectangleF(r.X + pad, r.Y + pad, r.Width - pad * 2, r.Width - pad * 2);
            text = new RectangleF(r.X + pad, box.Bottom + 8, r.Width - pad * 2, r.Bottom - box.Bottom - 16);
        }
        else
        {
            float s = Math.Min(r.Height - pad * 2, r.Width * 0.45f);
            box = new RectangleF(r.X + pad, r.Y + (r.Height - s) / 2, s, s);
            text = new RectangleF(box.Right + 10, r.Y + pad, r.Right - box.Right - 10 - pad, r.Height - pad * 2);
        }
        if (box.Width <= 0) { }
        else if (art != null)
        {
            var st = g.Save();
            using (var clip = Rounded(box, 8)) g.SetClip(clip, CombineMode.Intersect);
            g.DrawImage(art, box);
            g.Restore(st);
        }
        else using (var b = new SolidBrush(Color.FromArgb(40, 255, 255, 255))) using (var clip = Rounded(box, 8)) g.FillPath(b, clip);
        float title = Clamp((int)Math.Min(text.Height * 0.2f, text.Width * 0.09f + 4), 10, 22), small = Math.Max(9, title * 0.8f);
        float bottomRow = len > 0 ? small * 1.6f + 10 : 0;
        float lines = text.Height - bottomRow;
        // Whole lines only, so a long title ends in "..." rather than being cut through
        float titleH = Math.Max(1, Math.Min(3, (int)((lines - small * 1.4f) / (title * 1.36f)))) * title * 1.36f;
        Text(g, J.S(m, "title"), title, FontStyle.Bold, Color.White, new RectangleF(text.X, text.Y, text.Width, titleH), StringAlignment.Near, true);
        float artistY = text.Y + titleH;
        float artistH = Math.Max(1, (int)((text.Y + lines - artistY) / (small * 1.36f))) * small * 1.36f;
        Text(g, J.S(m, "artist"), small, FontStyle.Regular, Dim, new RectangleF(text.X, artistY, text.Width, artistH), StringAlignment.Near, true);
        if (len > 0)
        {
            float y = text.Bottom - bottomRow + 4;
            Bar(g, text.X, y, text.Width, pos / len, Color.White);
            Text(g, (playing ? "▶  " : "❚❚  ") + Clock(pos) + " / " + Clock(len), small, FontStyle.Regular, Dim, new RectangleF(text.X - 2, y + 8, text.Width + 4, small * 1.5f), text.Width > 120 ? StringAlignment.Near : StringAlignment.Center);
        }
    }

    void DrawClock(Graphics g, RectangleF r)
    {
        var now = DateTime.Now;
        if (r.Height >= r.Width * 1.6f)
        {
            float s = Math.Min(r.Width * 0.45f, r.Height * 0.14f);
            float y = r.Y + (r.Height - s * 2.6f - 40) / 2;
            Text(g, now.ToString(Opt("hours") == "12" ? "%h" : "HH"), s, FontStyle.Bold, Color.White, new RectangleF(r.X, y, r.Width, s * 1.3f));
            Text(g, now.ToString("mm"), s, FontStyle.Bold, Accent, new RectangleF(r.X, y + s * 1.25f, r.Width, s * 1.3f));
            if (Opt("date") != "off") Text(g, now.ToString("ddd d MMM"), 12, FontStyle.Bold, Dim, new RectangleF(r.X + 4, y + s * 2.6f + 8, r.Width - 8, 32), StringAlignment.Center, true);
            return;
        }
        float big = Math.Min(r.Height * 0.48f, r.Width * 0.26f), date = Math.Max(10, big * 0.3f);
        float top = r.Y + (r.Height - big * 1.25f - (Opt("date") != "off" ? date * 1.4f : 0)) / 2;
        Text(g, now.ToString(Opt("hours") == "12" ? "h:mm" : "HH:mm"), big, FontStyle.Bold, Color.White, new RectangleF(r.X, top, r.Width, big * 1.35f));
        if (Opt("date") != "off") Text(g, now.ToString("dddd d MMM"), date, FontStyle.Bold, Dim, new RectangleF(r.X + 6, top + big * 1.25f, r.Width - 12, date * 1.5f));
    }

    void DrawTimer(Graphics g, RectangleF r)
    {
        float pad = 8;
        if (ovTimerEnd == 0) { Text(g, "Timer: set one from the widget", 12, FontStyle.Regular, Dim, new RectangleF(r.X + pad, r.Y, r.Width - pad * 2, r.Height), StringAlignment.Center, true, StringAlignment.Center); return; }
        long left = TimerLeft();
        bool done = left == 0;
        var t = TimeSpan.FromMilliseconds(left);
        string big = done ? "Done" : t.TotalHours >= 1 ? ((int)t.TotalHours) + ":" + t.Minutes.ToString("00") + ":" + t.Seconds.ToString("00") : t.Minutes.ToString("0") + ":" + t.Seconds.ToString("00");
        float s = Math.Min(r.Height * 0.42f, r.Width / Math.Max(3, big.Length) * 1.6f);
        Text(g, "TIMER", Math.Max(9, s * 0.28f), FontStyle.Bold, Dim, new RectangleF(r.X, r.Y + pad, r.Width, s * 0.5f));
        Text(g, big, s, FontStyle.Bold, done ? Accent : Color.White, new RectangleF(r.X, r.Y + (r.Height - s * 1.3f) / 2, r.Width, s * 1.4f));
        if (ovTimerLength > 0) Bar(g, r.X + pad * 1.5f, r.Bottom - pad - 6, r.Width - pad * 3, 1 - (double)left / ovTimerLength, done ? Accent : Color.White);
    }

    void DrawBatteries(Graphics g, RectangleF r)
    {
        var list = Batteries();
        if (list.Count == 0) { Text(g, "No batteries found", 12, FontStyle.Regular, Dim, r, StringAlignment.Center, true, StringAlignment.Center); return; }
        var cells = Cells(r, list.Count);
        for (int n = 0; n < list.Count; n++)
        {
            var c = cells[n]; var b = list[n];
            float pad = 7, label = Clamp((int)Math.Min(c.Height * 0.15f, 13), 9, 13), value = Clamp((int)Math.Min(c.Height * 0.32f, c.Width * 0.22f), 12, 32);
            var col = b.Value <= 20 ? Hot : Color.FromArgb(255, 120, 220, 120);
            Text(g, b.Key, label, FontStyle.Regular, Dim, new RectangleF(c.X + pad, c.Y + pad, c.Width - pad * 2, label + 4), StringAlignment.Near);
            Text(g, b.Value + "%", value, FontStyle.Bold, b.Value <= 20 ? Hot : Color.White, new RectangleF(c.X + pad - 2, c.Y + pad + label + 2, c.Width - pad * 2, value * 1.4f), StringAlignment.Near);
            Bar(g, c.X + pad, c.Bottom - pad - 5, c.Width - pad * 2, b.Value / 100.0, col);
        }
    }

    void DrawParcels(Graphics g, RectangleF r)
    {
        var list = ParcelLines();
        float pad = 8;
        bool wide = r.Width >= r.Height * 1.5f;
        float head = wide ? Math.Min(r.Width * 0.22f, 90) : r.Width - pad * 2;
        float s = Math.Min(r.Height * 0.4f, 34);
        Text(g, "PARCELS", 11, FontStyle.Bold, Dim, new RectangleF(r.X + pad, r.Y + pad, head, 14), wide ? StringAlignment.Near : StringAlignment.Center);
        Text(g, list.Count.ToString(), s, FontStyle.Bold, list.Count > 0 ? Accent : Color.White, new RectangleF(r.X + pad, r.Y + pad + 14, head, s * 1.4f), wide ? StringAlignment.Near : StringAlignment.Center);
        var area = wide ? new RectangleF(r.X + pad + head + 8, r.Y + pad, r.Width - head - pad * 2 - 8, r.Height - pad * 2)
                        : new RectangleF(r.X + pad, r.Y + pad + 18 + s * 1.4f, r.Width - pad * 2, r.Bottom - (r.Y + pad + 18 + s * 1.4f) - pad);
        int fits = Math.Max(0, Math.Min(list.Count, (int)(area.Height / 34)));
        for (int n = 0; n < fits; n++)
        {
            float y = area.Y + n * area.Height / fits;
            Text(g, list[n][0], 12, FontStyle.Bold, Color.White, new RectangleF(area.X, y, area.Width, 16), StringAlignment.Near);
            Text(g, list[n][1], 10, FontStyle.Regular, Dim, new RectangleF(area.X, y + 16, area.Width, 14), StringAlignment.Near);
        }
    }

    static string Clock(double seconds) { var t = TimeSpan.FromSeconds(Math.Max(0, seconds)); return t.TotalHours >= 1 ? ((int)t.TotalHours) + ":" + t.ToString("mm\\:ss") : ((int)t.TotalMinutes) + ":" + t.Seconds.ToString("00"); }

    // Album art is fetched once per track and kept.
    Image Art(string key)
    {
        if (key == ovArtKey) return ovArt;
        ovArtKey = key;
        if (ovArt != null) { ovArt.Dispose(); ovArt = null; }
        if (key == "") return null;
        try
        {
            var data = Svc("media").Do("art", null) as string ?? "";
            int comma = data.IndexOf(',');
            if (comma < 0) return null;
            using (var ms = new MemoryStream(Convert.FromBase64String(data.Substring(comma + 1))))
            using (var src = Image.FromStream(ms))
            {
                var small = new Bitmap(200, 200);
                using (var g = Graphics.FromImage(small)) { g.InterpolationMode = InterpolationMode.HighQualityBicubic; g.DrawImage(src, 0, 0, 200, 200); }
                ovArt = small;
            }
        }
        catch (Exception e) { Log.Write("centerpiece overlay: art: " + e.Message); }
        return ovArt;
    }

    // ---------- Hotkeys: Ctrl+Alt+P shows or hides the plugins, Ctrl+Alt+F11 the legends (only while the overlay is on) ----------

    [DllImport("user32.dll")] static extern bool RegisterHotKey(IntPtr hwnd, int id, uint mods, uint vk);
    [DllImport("user32.dll")] static extern bool UnregisterHotKey(IntPtr hwnd, int id);
    [DllImport("user32.dll")] static extern int GetMessage(out Msg msg, IntPtr hwnd, uint min, uint max);
    [DllImport("user32.dll")] static extern bool PostThreadMessage(uint thread, uint msg, IntPtr w, IntPtr l);
    [DllImport("kernel32.dll")] static extern uint GetCurrentThreadId();
    [StructLayout(LayoutKind.Sequential)] struct Msg { public IntPtr hwnd; public uint message; public IntPtr wParam, lParam; public uint time; public int x, y; }

    void HotkeysStart()
    {
        lock (ovGate) if (ovKeysThread != null && ovKeysThread.IsAlive) return;
        var t = new Thread(() =>
        {
            ovKeysThreadId = GetCurrentThreadId();
            const uint Alt = 1, Ctrl = 2, NoRepeat = 0x4000;
            bool p = RegisterHotKey(IntPtr.Zero, 1, Ctrl | Alt | NoRepeat, 0x50), f = RegisterHotKey(IntPtr.Zero, 2, Ctrl | Alt | NoRepeat, 0x7A);
            if (!RegisterHotKey(IntPtr.Zero, 3, Ctrl | NoRepeat, 0x26)) Log.Write("centerpiece overlay: hotkeys: Ctrl+Up is taken by another app");
            lock (ovGate) ovHotkeys = p && f ? "ready" : !p && !f ? "taken" : !p ? "Ctrl+Alt+P is taken by another app" : "Ctrl+Alt+F11 is taken by another app";
            if (!p || !f) Log.Write("centerpiece overlay: hotkeys: " + ovHotkeys);
            Msg m;
            while (GetMessage(out m, IntPtr.Zero, 0, 0) > 0)
            {
                if (m.message == 0x8001) { if (ovFocus != null && DateTime.UtcNow > ovFocusUntil) SetFocus(null); continue; }
                if (m.message != 0x0312) continue;
                if (m.wParam.ToInt32() == 1) OverlayToggle(ref ovShow);
                else if (m.wParam.ToInt32() == 2) OverlayToggle(ref ovLegends);
                else if (m.wParam.ToInt32() == 3) FocusNext();
                else FocusKey(m.wParam.ToInt32());
            }
            for (int id = 1; id <= 7; id++) UnregisterHotKey(IntPtr.Zero, id);
            ovArrows = false; ovFocus = null;
            lock (ovGate) ovHotkeys = "";
        }) { IsBackground = true, Name = "centerpiece hotkeys" };
        lock (ovGate) ovKeysThread = t;
        t.Start();
    }

    void HotkeysStop()
    {
        for (int i = 0; i < 20 && ovKeysThreadId == 0 && ovKeysThread != null && ovKeysThread.IsAlive; i++) Thread.Sleep(50);
        if (ovKeysThreadId != 0) PostThreadMessage(ovKeysThreadId, 0x0012, IntPtr.Zero, IntPtr.Zero); // WM_QUIT
        ovKeysThreadId = 0;
    }
}
