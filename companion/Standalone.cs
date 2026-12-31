using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.IO;
using System.Linq;
using System.Threading;
using System.Windows.Forms;

// ---------- The panel on the Xeneon Edge without iCUE: a full-screen Edge app window the companion keeps open ----------
// Settings live in data\standalone.json ({ "on": true, "panel": "main", "monitor": "\\.\DISPLAY3" }), apart from the
// layout in config.json, which the screens save whole. The page is the normal widget page with ?panel=<name>, which
// makes it behave exactly as it does inside iCUE (see `standalone` in widget\scripts\core.js).

static class Standalone
{
    static readonly string edge = new[] {
        Environment.GetFolderPath(Environment.SpecialFolder.ProgramFilesX86) + @"\Microsoft\Edge\Application\msedge.exe",
        Environment.GetFolderPath(Environment.SpecialFolder.ProgramFiles) + @"\Microsoft\Edge\Application\msedge.exe" }.FirstOrDefault(File.Exists);
    static readonly string profile = Path.Combine(Store.Dir, "panel-browser");
    static readonly string file = Path.Combine(Store.Dir, "standalone.json");
    static readonly object gate = new object();
    static readonly AutoResetEvent wake = new AutoResetEvent(false);
    static object settings;
    static Process browser;
    static string lastProblem;

    public static bool On { get { return J.B(Settings, "on"); } }
    public static string Panel { get { var p = J.S(Settings, "panel"); return p == "" ? "main" : p; } }

    static object Settings
    {
        get
        {
            lock (gate)
            {
                if (settings == null)
                    try { settings = File.Exists(file) ? J.Parse(File.ReadAllText(file)) : null; }
                    catch (Exception e) { Log.Write("standalone.json unreadable: " + e.Message); }
                return settings ?? (settings = J.O("on", false));
            }
        }
    }

    static void Save(string key, object value)
    {
        lock (gate)
        {
            var d = Settings as System.Collections.Generic.Dictionary<string, object> ?? J.O();
            d[key] = value;
            settings = d;
            File.WriteAllText(file, J.Text(d));
        }
    }

    public static void Start()
    {
        KillLeftovers(); // one left over from a run that ended badly
        new Thread(Watch) { IsBackground = true, Name = "standalone" }.Start();
        var focus = new Thread(KeepFocusAway) { IsBackground = true, Name = "standalone focus" };
        focus.SetApartmentState(ApartmentState.STA);
        focus.Start();
    }

    // ---------- Taps on the panel leave the focus with the game or app in front ----------
    // Edge ignores the window's no-activate style for touch, so a tap on the panel took the focus from a game and the
    // next key press or click went nowhere. When the panel window becomes the foreground, the window that had it before
    // is put back a moment later, unless a text box on the panel has the focus (the panel says so: Typing), so the
    // touch keyboard still types into it. Never for a floating panel, which is an ordinary window.
    static volatile bool typing;
    static IntPtr before; // the last foreground window that was not the panel
    static WinEventProc onForeground; // kept, or the collector frees it while Windows still calls it
    delegate void WinEventProc(IntPtr hook, uint e, IntPtr w, int obj, int child, uint thread, uint time);
    [System.Runtime.InteropServices.DllImport("user32.dll")] static extern IntPtr SetWinEventHook(uint min, uint max, IntPtr module, WinEventProc proc, uint pid, uint thread, uint flags);
    [System.Runtime.InteropServices.DllImport("user32.dll")] static extern IntPtr GetForegroundWindow();
    [System.Runtime.InteropServices.DllImport("user32.dll")] static extern bool SetForegroundWindow(IntPtr w);
    [System.Runtime.InteropServices.DllImport("user32.dll")] static extern bool IsWindow(IntPtr w);
    [System.Runtime.InteropServices.DllImport("user32.dll")] static extern bool AttachThreadInput(uint a, uint b, bool on);
    [System.Runtime.InteropServices.DllImport("kernel32.dll")] static extern uint GetCurrentThreadId();

    public static void Typing(bool on)
    {
        typing = on;
        if (!on) GiveBack(GetForegroundWindow());
    }

    static void KeepFocusAway()
    {
        onForeground = (hook, e, w, obj, child, thread, time) =>
        {
            if (w == IntPtr.Zero) return;
            if (!IsPanel(w)) { before = w; return; }
            // Wait for the tap to land: a tap in a text box says Typing first and keeps the focus.
            var timer = new System.Windows.Forms.Timer { Interval = 200 };
            timer.Tick += (s, a) => { timer.Dispose(); GiveBack(w); };
            timer.Start();
        };
        SetWinEventHook(3, 3, IntPtr.Zero, onForeground, 0, 0, 0); // EVENT_SYSTEM_FOREGROUND, out of context
        Application.Run();
    }

    static bool IsPanel(IntPtr w)
    {
        int id, pid;
        lock (gate) { if (browser == null) return false; try { id = browser.Id; } catch (Exception) { return false; } }
        GetWindowThreadProcessId(w, out pid);
        return pid == id;
    }

    static void GiveBack(IntPtr panel)
    {
        try
        {
            if (typing || floating || desktop || WaWeb.Covering || StreamsWeb.Covering) return;
            if (GetForegroundWindow() != panel || !IsPanel(panel)) return; // something else took it meanwhile
            var to = before;
            if (to == IntPtr.Zero || !IsWindow(to) || !IsWindowVisible(to) || IsIconic(to)) return;
            int ignore;
            uint theirs = GetWindowThreadProcessId(panel, out ignore), mine = GetCurrentThreadId();
            // Windows only lets the app in front hand the focus on; sharing its input state for a moment allows it.
            bool joined = theirs != mine && AttachThreadInput(mine, theirs, true);
            SetForegroundWindow(to);
            if (joined) AttachThreadInput(mine, theirs, false);
        }
        catch (Exception e) { Log.Write("panel focus: " + e.Message); }
    }

    public static void Set(bool on) { Save("on", on); if (!on) { Close(); desktop = false; } wake.Set(); }

    // Desktop mode: the panel is hidden (not closed) so the Edge works as an ordinary screen; unticking brings it straight back.
    static volatile bool desktop;
    static readonly System.Collections.Generic.List<IntPtr> hidden = new System.Collections.Generic.List<IntPtr>();
    public static bool Desktop { get { return desktop; } }
    [System.Runtime.InteropServices.DllImport("user32.dll")] static extern bool ShowWindow(IntPtr w, int how);

    public static void SetDesktop(bool on)
    {
        lock (gate)
        {
            desktop = on;
            if (on)
            {
                hidden.Clear();
                if (browser != null && !browser.HasExited)
                {
                    int id = browser.Id;
                    EnumWindows((w, l) => { int pid; GetWindowThreadProcessId(w, out pid); if (pid == id && IsWindowVisible(w)) hidden.Add(w); return true; }, IntPtr.Zero);
                }
                foreach (var w in hidden) ShowWindow(w, 0); // hide; Edge also stops drawing it
            }
            else
            {
                foreach (var w in hidden) ShowWindow(w, 8); // show again without taking the focus
                hidden.Clear();
            }
        }
        wake.Set(); // back on top (or reopened) straight away
    }
    public static void SetPanel(string name) { Save("panel", name); Close(); wake.Set(); } // reopens on the new panel

    // Which screen: "" finds the Xeneon Edge, a device name (\\.\DISPLAY2) is that screen, "floating" is a normal window.
    public static string ScreenChoice { get { return J.S(Settings, "monitor"); } }
    public static bool OnTop { get { return J.B(Settings, "ontop"); } }
    public static void SetMonitor(string device) { Save("monitor", device); Close(); wake.Set(); }
    public static void SetOnTop(bool on) { Save("ontop", on); wake.Set(); }
    static volatile bool floating;

    // A choice from the welcome window: on or off, which screen, and for a floating window which screen it starts on.
    public static void Use(bool on, string monitor, Screen floatOn)
    {
        if (floatOn != null)
        {
            var a = floatOn.WorkingArea;
            int width = Math.Min(1400, a.Width - 80), height = Math.Min(460, a.Height - 80);
            Save("window", new object[] { (double)(a.X + (a.Width - width) / 2), (double)(a.Y + (a.Height - height) / 2), (double)width, (double)height });
        }
        Save("monitor", monitor);
        Close();
        desktop = false;
        Set(on);
    }

    // Keeps the window open while the option is on; it comes back if it is closed or Edge crashes.
    static void Watch()
    {
        int failures = 0;
        while (true)
        {
            if (On)
            {
                bool gone;
                lock (gate) gone = browser == null || browser.HasExited;
                if (Desktop) { } // the screen is a normal desktop for now: leave the panel hidden (or closed)
                else if (gone)
                {
                    var started = DateTime.Now;
                    Open();
                    // Edge that closes straight away again: wait longer each time rather than open windows in a loop.
                    failures = DateTime.Now - started < TimeSpan.FromSeconds(1) && browser == null ? failures + 1 : 0;
                    // A new window starts as an ordinary one, with a taskbar button: mark it as part of the screen as soon as
                    // it shows, rather than on the next check 3 seconds later, so the button never gets a chance to appear.
                    for (int i = 0; i < 80 && browser != null && !Desktop; i++) { Thread.Sleep(100); NoFocus(); }
                }
                else { NoFocus(); if (LeftThePanel()) { Log.Write("standalone: the panel's window showed another page, so the panel was opened again"); Close(); continue; } if (BackHome()) { Close(); continue; } }
            }
            wake.WaitOne(Math.Min(60000, 3000 * (1 + failures)));
        }
    }

    // The kiosk shows one page in one window, and a kiosk opens any pop-up in that same window. Had something in the panel
    // (a site's sign-in, say) taken it over, there would be no way back on a touchscreen: when none of its windows has
    // shown the panel's title (core.js sets "TileDock panel") for about 12 seconds, it is opened again. Only the
    // window's title is looked at, never the page.
    static int away;
    static DateTime openedAt;
    static bool LeftThePanel()
    {
        int id;
        lock (gate) { if (browser == null) return false; id = browser.Id; }
        bool any = false, ours = false;
        EnumWindows((w, l) =>
        {
            int pid;
            GetWindowThreadProcessId(w, out pid);
            if (pid != id || !IsWindowVisible(w)) return true;
            var title = new System.Text.StringBuilder(256);
            if (GetWindowText(w, title, title.Capacity) == 0) return true;
            any = true;
            var t = title.ToString(); // Edge titles its "can't reach" page with the host: that is still the panel's own address
            if (t.IndexOf("TileDock", StringComparison.OrdinalIgnoreCase) >= 0 || t.IndexOf("Control Center", StringComparison.OrdinalIgnoreCase) >= 0 || t.StartsWith("localhost", StringComparison.OrdinalIgnoreCase) || t.StartsWith("127.0.0.1")) ours = true;
            return true;
        }, IntPtr.Zero);
        away = any && !ours ? away + 1 : 0; // no titled window yet (still opening): not counted
        if (away < 4) return false;
        away = 0;
        return true;
    }
    [System.Runtime.InteropServices.DllImport("user32.dll", CharSet = System.Runtime.InteropServices.CharSet.Unicode)]
    static extern int GetWindowText(IntPtr w, System.Text.StringBuilder text, int max);

    // The tray's "Reload the panel": closes the panel's window; the watch opens it again straight away.
    public static void Reload() { Close(); wake.Set(); }

    // Taps on the panel must not take the focus from the window in front (a game would lose it, or minimise),
    // so its windows are marked as never activating, like iCUE's own.
    [System.Runtime.InteropServices.DllImport("user32.dll")] static extern bool EnumWindows(EnumProc f, IntPtr l);
    delegate bool EnumProc(IntPtr w, IntPtr l);
    [System.Runtime.InteropServices.DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr w, out int pid);
    [System.Runtime.InteropServices.DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr w);
    [System.Runtime.InteropServices.DllImport("user32.dll")] static extern IntPtr GetWindowLongPtr(IntPtr w, int index);
    [System.Runtime.InteropServices.DllImport("user32.dll")] static extern IntPtr SetWindowLongPtr(IntPtr w, int index, IntPtr value);
    [System.Runtime.InteropServices.DllImport("user32.dll")] static extern bool SetWindowPos(IntPtr w, IntPtr after, int x, int y, int cx, int cy, uint flags);
    const int ExStyle = -20; const long NoActivate = 0x08000000, TopMost = 0x8, ToolWindow = 0x80, AppWindow = 0x40000;

    [System.Runtime.InteropServices.StructLayout(System.Runtime.InteropServices.LayoutKind.Sequential)]
    struct Rect { public int Left, Top, Right, Bottom; }
    [System.Runtime.InteropServices.DllImport("user32.dll")] static extern bool GetWindowRect(IntPtr w, out Rect r);
    [System.Runtime.InteropServices.DllImport("user32.dll")] static extern bool IsIconic(IntPtr w);

    static void NoFocus()
    {
        int id;
        lock (gate) { if (browser == null) return; id = browser.Id; }
        // WhatsApp Web or the streams' signed-in window is open over the panel: the panel stays behind it until it is closed.
        bool covered = WaWeb.Covering || StreamsWeb.Covering;
        EnumWindows((w, l) =>
        {
            int pid;
            GetWindowThreadProcessId(w, out pid);
            if (pid == id && IsWindowVisible(w) && floating)
            {
                // A floating panel is an ordinary window: it takes the focus like one (so it can be typed in and moved),
                // stays on top only if asked, and opens next time where it was left.
                var style = GetWindowLongPtr(w, ExStyle).ToInt64();
                bool top = (style & TopMost) != 0;
                if (top != OnTop) SetWindowPos(w, new IntPtr(OnTop ? -1 : -2), 0, 0, 0, 0, 0x0001 | 0x0002 | 0x0010);
                Rect r;
                if (!IsIconic(w) && GetWindowRect(w, out r) && r.Right - r.Left > 150 && r.Bottom - r.Top > 100)
                {
                    var now = new object[] { (double)r.Left, (double)r.Top, (double)(r.Right - r.Left), (double)(r.Bottom - r.Top) };
                    if (J.Text(now) != J.Text(J.Get(Settings, "window"))) Save("window", now);
                }
            }
            else if (pid == id && IsWindowVisible(w))
            {
                var style = GetWindowLongPtr(w, ExStyle).ToInt64();
                // Not on the taskbar or in Alt+Tab either (a tool window): it is part of the screen, not an app to switch to.
                // The taskbar only notices once the window is hidden and shown again, which is done while it opens, without the focus.
                long want = (style | NoActivate | ToolWindow) & ~AppWindow;
                if (style != want)
                {
                    SetWindowLongPtr(w, ExStyle, new IntPtr(want));
                    if ((style & ToolWindow) == 0 && !Desktop)
                    {
                        // On a panel already open that is a blink of the whole panel (15 in one evening), so there Taskbar.Remove
                        // below takes the button off by itself.
                        if ((DateTime.Now - openedAt).TotalSeconds > 20) Log.Write("standalone: Edge made the panel an ordinary window again; taken off the taskbar without hiding it");
                        else { ShowWindow(w, 0); ShowWindow(w, 8); }
                    }
                }
                // Edge can put its button back without touching the style (going full screen, a title change), which the
                // style alone never undoes: tell the taskbar itself, every check. Removing a button that isn't there does nothing.
                Taskbar.Remove(w);
                // Always on top, and back in front every few seconds: iCUE's own dashboard on the Edge is an on-top window too.
                if (!covered) SetWindowPos(w, new IntPtr(-1), 0, 0, 0, 0, 0x0001 | 0x0002 | 0x0010); // no size, no move, no activate
            }
            return true;
        }, IntPtr.Zero);
    }

    // ---------- The panel stays on its own screen ----------
    // When the PC wakes, a screen can be missing for a moment: Windows then moves the panel to another one and leaves it
    // there. So each check looks at which screen the panel is on, and puts it back once its own screen is there again.
    static bool openedOnEdge; // opened on the Xeneon Edge: stay with it even if Windows gives it another number
    static int astray;

    static Screen HomeScreen()
    {
        var screens = Screen.AllScreens;
        var chosen = screens.FirstOrDefault(s => s.DeviceName == ScreenChoice);
        if (openedOnEdge) return chosen != null && EdgeShaped(chosen) ? chosen : screens.FirstOrDefault(EdgeShaped);
        return chosen; // null while it is missing: wait for it
    }

    // What to do on this check: 0 nothing, 1 move it back, 2 open it again. Two checks in a row must agree, so a screen
    // that is still settling is left alone; two moves are tried, then one reopening, then nothing until it is right again.
    internal static int AstrayStep(bool known, bool right, ref int count)
    {
        if (!known || right) { count = 0; return 0; }
        if (count < 1000) count++;
        return count == 2 || count == 4 ? 1 : count == 6 ? 2 : 0;
    }

    // True when the panel should be opened again.
    static bool BackHome()
    {
        if ((DateTime.Now - openedAt).TotalSeconds < 10) return false; // still opening
        try
        {
            if (floating)
            {
                // It floats only because its screen was missing when it opened: open it again once the screen is back.
                bool back = ScreenChoice != "floating" && ChosenScreen() != null;
                astray = back ? astray + 1 : 0;
                if (astray < 2) return false;
                astray = 0;
                Log.Write("standalone: the panel's screen is back, so the panel was opened on it again");
                return true;
            }
            int id;
            lock (gate) { if (browser == null) return false; id = browser.Id; }
            var home = HomeScreen();
            var window = IntPtr.Zero;
            long largest = 0;
            EnumWindows((w, l) =>
            {
                int pid;
                Rect r;
                GetWindowThreadProcessId(w, out pid);
                if (pid != id || !IsWindowVisible(w) || !GetWindowRect(w, out r)) return true;
                long area = (long)(r.Right - r.Left) * (r.Bottom - r.Top);
                if (area > largest) { largest = area; window = w; }
                return true;
            }, IntPtr.Zero);
            var at = IntPtr.Zero;
            if (home != null) at = MonitorFromPoint(new Spot { X = home.Bounds.X + home.Bounds.Width / 2, Y = home.Bounds.Y + home.Bounds.Height / 2 }, 0);
            bool known = window != IntPtr.Zero && at != IntPtr.Zero;
            int step = AstrayStep(known, known && MonitorFromWindow(window, 2) == at, ref astray);
            if (step == 0) return false;
            if (step == 2) { Log.Write("standalone: the panel would not move back to " + home.DeviceName + ", so it was opened again"); return true; }
            Log.Write("standalone: the panel was on another screen; moved back to " + home.DeviceName);
            var old = IntPtr.Zero;
            try { old = SetThreadDpiAwarenessContext(new IntPtr(-4)); } catch (Exception) { } // real pixels, this thread only
            try
            {
                var info = new MonitorInfo { Size = System.Runtime.InteropServices.Marshal.SizeOf(typeof(MonitorInfo)) };
                if (GetMonitorInfo(at, ref info))
                    SetWindowPos(window, new IntPtr(-1), info.Screen.Left, info.Screen.Top, info.Screen.Right - info.Screen.Left, info.Screen.Bottom - info.Screen.Top, 0x0004 | 0x0010); // same order, no activate
            }
            finally { if (old != IntPtr.Zero) try { SetThreadDpiAwarenessContext(old); } catch (Exception) { } }
        }
        catch (Exception e) { Problem("checking the panel's screen: " + e.Message); }
        return false;
    }

    [System.Runtime.InteropServices.StructLayout(System.Runtime.InteropServices.LayoutKind.Sequential)]
    struct Spot { public int X, Y; }
    [System.Runtime.InteropServices.StructLayout(System.Runtime.InteropServices.LayoutKind.Sequential)]
    struct MonitorInfo { public int Size; public Rect Screen, Work; public int Flags; }
    [System.Runtime.InteropServices.DllImport("user32.dll")] static extern IntPtr MonitorFromPoint(Spot p, uint otherwise);
    [System.Runtime.InteropServices.DllImport("user32.dll")] static extern IntPtr MonitorFromWindow(IntPtr w, uint otherwise);
    [System.Runtime.InteropServices.DllImport("user32.dll")] static extern bool GetMonitorInfo(IntPtr monitor, ref MonitorInfo info);
    [System.Runtime.InteropServices.DllImport("user32.dll")] static extern IntPtr SetThreadDpiAwarenessContext(IntPtr context);

    // The Xeneon Edge: a 2560x720 screen (or 720x2560 turned), told apart by its shape, since Windows may scale the numbers.
    public static bool EdgeShaped(Screen s)
    {
        double r = (double)Math.Max(s.Bounds.Width, s.Bounds.Height) / Math.Min(s.Bounds.Width, s.Bounds.Height);
        return Math.Abs(r - 2560.0 / 720) < 0.05;
    }

    // The screen chosen in the tray, else the Xeneon Edge; null means a floating window (also when neither is plugged in).
    public static Screen ChosenScreen()
    {
        var chosen = ScreenChoice;
        if (chosen == "floating") return null;
        var screens = Screen.AllScreens;
        return screens.FirstOrDefault(s => s.DeviceName == chosen) ?? screens.FirstOrDefault(EdgeShaped);
    }

    // "Screen 2, 1920 x 1080 (main)": the number Windows shows in its display settings.
    public static string Describe(Screen s)
    {
        var digits = new string(s.DeviceName.Where(char.IsDigit).ToArray());
        return "Screen " + (digits == "" ? "?" : digits) + ", " + s.Bounds.Width + " x " + s.Bounds.Height +
            (EdgeShaped(s) ? " (Xeneon Edge)" : "") + (s.Primary ? " (main)" : "");
    }

    // Where the floating window was left, if that is still on a screen; otherwise a strip across the middle of the main one.
    static System.Drawing.Rectangle FloatingPlace()
    {
        var w = J.Get(Settings, "window") as System.Collections.IList;
        if (w != null && w.Count == 4)
        {
            var r = new System.Drawing.Rectangle((int)Convert.ToDouble(w[0]), (int)Convert.ToDouble(w[1]), (int)Convert.ToDouble(w[2]), (int)Convert.ToDouble(w[3]));
            if (Screen.AllScreens.Any(s => s.WorkingArea.IntersectsWith(new System.Drawing.Rectangle(r.X + 40, r.Y + 10, Math.Max(1, r.Width - 80), 30)))) return r;
        }
        var a = Screen.PrimaryScreen.WorkingArea;
        int width = Math.Min(1400, a.Width - 80), height = Math.Min(460, a.Height - 80);
        return new System.Drawing.Rectangle(a.X + (a.Width - width) / 2, a.Y + (a.Height - height) / 2, width, height);
    }

    static void Problem(string text)
    {
        if (text != lastProblem) Log.Write("standalone: " + text);
        lastProblem = text;
    }

    // Edge hands a playing video (the moving background) to Windows as a layer of its own, on the graphics card's video
    // overlays. With several monitors, or a video playing in another app, those layers make parts of the page blink away
    // for a moment, which nothing in the page can see or undo. So the panel's Edge draws the video into the page itself.
    // One of Chromium's own switches, for this window only: nothing in Windows or in the person's own Edge changes.
    const string NoVideoOverlays = " --disable_direct_composition_video_overlays";

    // Lets the panel's page choose the speaker its streams play through (setPreferredSinkId, in speakers.js). Pop-outs use it too.
    public const string SpeakerSwitch = "--enable-features=PreferredAudioOutputDevices";

    // Lets the panel's own page, in the panel's own browser profile, see the speakers by name. Not the microphone, and nothing
    // in Windows or the person's own Edge. Written once, while that Edge is closed. Edge ignores it InPrivate, which is
    // why the kiosk is opened without --edge-kiosk-type: with it Edge runs the panel InPrivate and the speaker buttons hide.
    public static void AllowSpeakers(string folder, string origin)
    {
        try
        {
            var file = Path.Combine(folder, @"Default\Preferences");
            var all = File.Exists(file) ? J.Parse(File.ReadAllText(file)) as Dictionary<string, object> : new Dictionary<string, object>();
            if (all == null) return;
            var at = all;
            foreach (var step in new[] { "profile", "content_settings", "exceptions", "speaker_selection" })
            {
                object next;
                if (!at.TryGetValue(step, out next) || !(next is Dictionary<string, object>)) at[step] = next = new Dictionary<string, object>();
                at = (Dictionary<string, object>)next;
            }
            if (at.ContainsKey(origin + ",*")) return;
            at[origin + ",*"] = J.O("setting", 1);
            Directory.CreateDirectory(Path.GetDirectoryName(file));
            Store.WriteWhole(file, System.Text.Encoding.UTF8.GetBytes(J.Text(all)));
        }
        catch (Exception e) { Log.Write("standalone: the page was not given the speakers: " + e.Message); }
    }

    static void Open()
    {
        if (edge == null) { Problem("Microsoft Edge is not installed."); return; }
        var screen = ChosenScreen();
        bool floats = screen == null;
        KillLeftovers();
        AllowSpeakers(profile, Server.Url.TrimEnd('/'));
        var b = floats ? FloatingPlace() : screen.Bounds;
        // On the Edge the panel keeps iCUE's sizes; anywhere else it takes the shape of its screen or window.
        var url = Server.Url.TrimEnd('/') + "/?panel=" + Uri.EscapeDataString(Panel) + "&screen=1" + (floats || !EdgeShaped(screen) ? "&fit=1" : "");
        // No sign-in, sync or pop-ups on this profile (Edge signs new profiles in to the Windows account otherwise).
        var args = (floats ? "--app=\"" + url + "\"" : "--kiosk \"" + url + "\"") +
            " --user-data-dir=\"" + profile + "\" --no-first-run --no-default-browser-check" +
            " --hide-crash-restore-bubble --disable-session-crashed-bubble --disable-sync --disable-features=msImplicitSignin,msEdgeAutoSignIn,Translate" +
            " --autoplay-policy=no-user-gesture-required " + SpeakerSwitch + NoVideoOverlays + " --window-position=" + b.X + "," + b.Y + " --window-size=" + b.Width + "," + b.Height +
            PanelGpu.SwitchFor((screen ?? Screen.FromRectangle(b)).DeviceName); // drawn on the card wired to its screen (PanelGpu.cs)
        floating = floats;
        openedOnEdge = !floats && EdgeShaped(screen);
        try
        {
            var p = Process.Start(new ProcessStartInfo(edge, args) { UseShellExecute = false });
            p = Relaunched(p);
            lock (gate) browser = p;
            openedAt = DateTime.Now;
            lastProblem = null;
            Log.Write("standalone: panel '" + Panel + "' opened " + (floats ? "floating" : "on " + screen.DeviceName) + " " + b);
        }
        catch (Exception e) { Problem(e.Message); }
    }

    // Edge can start itself again straight away (its "compat layer relaunch"), ending the process we started. Take over
    // the new one; otherwise the panel looked closed, was opened again, and the new one closed, every few seconds.
    static Process Relaunched(Process started)
    {
        for (int i = 0; i < 25; i++)
        {
            bool gone = true;
            try { gone = started.HasExited; } catch (Exception) { }
            if (gone)
                try
                {
                    using (var s = new System.Management.ManagementObjectSearcher("SELECT ProcessId, CommandLine FROM Win32_Process WHERE Name = 'msedge.exe'"))
                        foreach (System.Management.ManagementObject m in s.Get())
                        {
                            var line = Convert.ToString(m["CommandLine"]);
                            if (line.Contains(profile) && !line.Contains("--type=")) return Process.GetProcessById(Convert.ToInt32(m["ProcessId"]));
                        }
                }
                catch (Exception) { }
            Thread.Sleep(200);
        }
        return started;
    }

    public static void Close()
    {
        lock (gate)
        {
            if (browser != null) { try { if (!browser.HasExited) browser.Kill(); } catch (Exception) { } browser = null; }
        }
        KillLeftovers();
    }

    // Every Edge running on the panel's own profile (only this feature uses it).
    static void KillLeftovers()
    {
        try
        {
            using (var s = new System.Management.ManagementObjectSearcher("SELECT ProcessId, CommandLine FROM Win32_Process WHERE Name = 'msedge.exe'"))
                foreach (System.Management.ManagementObject p in s.Get())
                {
                    var line = Convert.ToString(p["CommandLine"]);
                    if (line.Contains(profile) && !line.Contains("--type="))
                        try { Process.GetProcessById(Convert.ToInt32(p["ProcessId"])).Kill(); } catch (Exception) { }
                }
        }
        catch (Exception e) { Log.Write("standalone cleanup: " + e.Message); }
    }

    // ---------- Tray menu ----------

    public static void AddMenu(ContextMenuStrip menu)
    {
        var item = new ToolStripMenuItem("Run the panel without iCUE") { CheckOnClick = true, Checked = On,
            ToolTipText = "On the Xeneon Edge, any other screen (touch or not), or in a floating window.\nOn the Edge, turn off iCUE's own dashboard, or close iCUE, so it does not draw over this window." };
        var where = new ToolStripMenuItem("Show it on");
        where.DropDownItems.Add("Xeneon Edge"); // filled in when opened
        where.DropDownOpening += (s, e) =>
        {
            where.DropDownItems.Clear();
            var chosen = ScreenChoice;
            var auto = new ToolStripMenuItem("The Xeneon Edge (found by itself)") { Checked = chosen == "" };
            auto.Click += (s2, e2) => new Thread(() => SetMonitor("")) { IsBackground = true }.Start();
            where.DropDownItems.Add(auto);
            foreach (var screen in Screen.AllScreens.OrderBy(x => x.Bounds.X).ThenBy(x => x.Bounds.Y))
            {
                var device = screen.DeviceName;
                var choice = new ToolStripMenuItem(Describe(screen)) { Checked = chosen == device,
                    ToolTipText = EdgeShaped(screen) ? null : "The panel fills this screen. If you also use iCUE on the Edge, give this screen its own panel (New panel in the editor), as one panel takes one shape." };
                choice.Click += (s2, e2) => new Thread(() => SetMonitor(device)) { IsBackground = true }.Start();
                where.DropDownItems.Add(choice);
            }
            where.DropDownItems.Add(new ToolStripSeparator());
            var floatIt = new ToolStripMenuItem("A floating window") { Checked = chosen == "floating",
                ToolTipText = "A normal window you can move and resize; the panel fits itself to it." };
            floatIt.Click += (s2, e2) => new Thread(() => SetMonitor("floating")) { IsBackground = true }.Start();
            where.DropDownItems.Add(floatIt);
            var top = new ToolStripMenuItem("Keep the floating window on top") { Checked = OnTop, Enabled = chosen == "floating" };
            top.Click += (s2, e2) => { var on = !OnTop; new Thread(() => SetOnTop(on)) { IsBackground = true }.Start(); };
            where.DropDownItems.Add(top);
        };
        var pick = new ToolStripMenuItem("Panel to show");
        pick.DropDownItems.Add("main"); // filled in when opened
        pick.DropDownOpening += (s, e) =>
        {
            pick.DropDownItems.Clear();
            var panels = J.Get(Store.Config, "panels") as System.Collections.Generic.IDictionary<string, object>;
            var names = panels == null ? new[] { "main" } : panels.Keys.ToArray();
            foreach (var name in names)
            {
                var n = name;
                var choice = new ToolStripMenuItem(n) { Checked = n == Panel };
                choice.Click += (s2, e2) => new Thread(() => SetPanel(n)) { IsBackground = true }.Start();
                pick.DropDownItems.Add(choice);
            }
        };
        var desk = new ToolStripMenuItem("Desktop mode (hide the panel)") { CheckOnClick = true,
            ToolTipText = "Use the panel's screen as a normal screen. Untick to bring the panel back." };
        desk.Click += (s, e) => SetDesktop(desk.Checked);
        menu.Opening += (s, e) => { desk.Enabled = pick.Enabled = where.Enabled = item.Checked; desk.Checked = Desktop; };
        item.Click += (s, e) => { var on = item.Checked; new Thread(() => Set(on)) { IsBackground = true }.Start(); };
        var reload = new ToolStripMenuItem("Reload the panel") { ToolTipText = "Opens the panel again, for example if a site's page took its place." };
        reload.Click += (s, e) => new Thread(Reload) { IsBackground = true }.Start();
        menu.Opening += (s, e) => { reload.Enabled = item.Checked; };
        menu.Items.Add(item);
        menu.Items.Add(where);
        menu.Items.Add(desk);
        menu.Items.Add(pick);
        menu.Items.Add(reload);
    }
}

// The taskbar's own list of buttons (ITaskbarList): the panel's window is taken off it directly, whatever its style says.
static class Taskbar
{
    [System.Runtime.InteropServices.ComImport, System.Runtime.InteropServices.Guid("56FDF342-FD6D-11d0-958A-006097C9A090"),
     System.Runtime.InteropServices.InterfaceType(System.Runtime.InteropServices.ComInterfaceType.InterfaceIsIUnknown)]
    interface ITaskbarList
    {
        void HrInit();
        void AddTab(IntPtr w);
        void DeleteTab(IntPtr w);
        void ActivateTab(IntPtr w);
        void SetActiveAlt(IntPtr w);
    }
    [System.Runtime.InteropServices.ComImport, System.Runtime.InteropServices.Guid("56FDF344-FD6D-11d0-958A-006097C9A090")]
    class TaskbarListClass { }

    static ITaskbarList list;
    static bool broken;

    public static void Remove(IntPtr w)
    {
        if (broken) return;
        try
        {
            if (list == null) { list = (ITaskbarList)new TaskbarListClass(); list.HrInit(); }
            list.DeleteTab(w);
        }
        catch (Exception e)
        {
            // Explorer restarted (the old list is gone): make a new one next time. Anything else: stop trying, and say so once.
            list = null;
            if (!(e is System.Runtime.InteropServices.COMException)) { broken = true; Log.Write("standalone: taskbar list unavailable: " + e.Message); }
        }
    }
}
