using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.IO;
using System.Linq;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;

// ---------- Food orders from the Uber Eats and Deliveroo websites ----------
// You sign in to each site once, in an Edge window that uses a profile of the companion's own (data\food-browser), with
// sync off so nothing of your normal browser comes in. While the panel is on, the same profile runs in an Edge window
// kept off screen, and the pages there are asked for your orders, exactly as the sites' own pages ask: Uber Eats'
// active-orders feed, and Deliveroo's orders list and tracking page. Nothing is sent anywhere else.

class FoodWeb
{
    const int Port = 47827;
    static readonly string profile = Path.Combine(Store.Dir, "food-browser");
    static readonly string settingsFile = Path.Combine(Store.Dir, "food-web.json");
    static readonly string edge = new[] {
        Environment.GetFolderPath(Environment.SpecialFolder.ProgramFilesX86) + @"\Microsoft\Edge\Application\msedge.exe",
        Environment.GetFolderPath(Environment.SpecialFolder.ProgramFiles) + @"\Microsoft\Edge\Application\msedge.exe" }.FirstOrDefault(File.Exists);
    const string Flags = "--no-first-run --no-default-browser-check --hide-crash-restore-bubble --disable-session-crashed-bubble --disable-sync --disable-features=msImplicitSignin,msEdgeAutoSignIn,CalculateNativeWinOcclusion --mute-audio --disable-extensions";

    // Where each site's tab rests, and the rest of what is read there, come from scrapers.json (Scrapers.cs).
    class Site { public string Id, Name, State = "off", Note; public DateTime Checked; public bool Enabled = true; public string Home { get { return Scrapers.S(Id + ".home"); } } }
    class Order
    {
        public string Key, App, Stage = "placed", Title = "", Text = "", Place, Courier, Url;
        public object Eta; public bool Problem;
        public DateTime Started = DateTime.Now, Updated = DateTime.Now, Gone = DateTime.MinValue;
        public List<object> Updates = new List<object>();
    }

    readonly Site uber = new Site { Id = "uber", Name = "Uber Eats" };
    readonly Site roo = new Site { Id = "deliveroo", Name = "Deliveroo" };
    readonly object gate = new object();
    readonly Dictionary<string, Order> orders = new Dictionary<string, Order>();
    readonly AutoResetEvent wake = new AutoResetEvent(false);
    public Action Changed = () => { };
    Process browser, signing;
    Devtools uberTab, rooTab;
    DateTime openedAt;
    string rooOn; // the Deliveroo tracking page the hidden tab shows, if any

    Site[] Sites { get { return new[] { uber, roo }; } }

    // Other trackers (parcels) share this browser and its sign-ins. Run returns the seconds until it wants to run again.
    // Busy: something it follows is on its way today (a parcel out for delivery), so the browser stays open during games.
    public class Extra { public string Name; public Func<bool> Wanted, Busy; public Func<int> Run; public DateTime Next = DateTime.MinValue; }
    public readonly List<Extra> Extras = new List<Extra>();
    readonly Dictionary<string, Devtools> tabs = new Dictionary<string, Devtools>();
    DateTime foodNext = DateTime.MinValue;
    readonly HashSet<string> forget = new HashSet<string>(); // sites signed out of whose sign-in is still to be cleared

    public void Start()
    {
        try
        {
            var saved = J.Parse(File.ReadAllText(settingsFile));
            foreach (var s in Sites) if (J.Get(saved, s.Id) is bool) s.Enabled = (bool)J.Get(saved, s.Id);
            foreach (var id in J.A(saved, "forget")) forget.Add(Convert.ToString(id));
        }
        catch (Exception) { }
        Extras.Add(new Extra { Name = "food sign out", Wanted = () => { lock (gate) return forget.Count > 0; }, Run = ForgetSignIns });
        AppDomain.CurrentDomain.ProcessExit += (s, e) => KillProfileBrowsers();
        new Thread(Loop) { IsBackground = true, Name = "food websites" }.Start();
    }

    void Save() { try { File.WriteAllText(settingsFile, J.Text(J.O("uber", uber.Enabled, "deliveroo", roo.Enabled, "forget", forget.Cast<object>().ToArray()))); } catch (Exception) { } }

    public object State()
    {
        lock (gate)
            return J.O("signingIn", signing != null, "ready", edge != null && Directory.Exists(profile),
                "sites", Sites.Select(s => J.O("id", s.Id, "name", s.Name, "state", s.Enabled ? s.State : "stopped", "note", s.Note)).ToArray());
    }

    // ---------- Signing in: a normal Edge window on the same profile, which you close when done ----------

    public void SignIn(string site)
    {
        if (edge == null) throw new InvalidOperationException("Microsoft Edge is needed to sign in.");
        var s = Sites.FirstOrDefault(x => x.Id == site) ?? uber;
        lock (gate)
        {
            if (signing != null && !signing.HasExited) return;
            s.Enabled = true;
            forget.Remove(s.Id);
            Save();
        }
        SignInAt(Scrapers.S(s.Id + ".signIn"));
        lock (gate) { s.State = "signing"; s.Note = null; }
    }

    // While a game runs and no order is on its way, the hidden browser (several hundred MB across its processes) is closed
    // cleanly, its profile and sign-ins kept, so the game has the memory. It opens again when the game ends (no game in
    // front for 2 minutes), or for 10 minutes after a delivery notification so a new order is found; an order on its way
    // keeps it open. The game is only looked at from outside (GameGuard: the window in front), never its process.
    DateTime nudgedAt = DateTime.MinValue;
    bool GameRest()
    {
        bool live;
        lock (gate) live = orders.Values.Any(o => o.Stage != "delivered" && o.Gone == DateTime.MinValue);
        if (Extras.ToArray().Any(x => x.Wanted() && x.Busy != null && x.Busy())) live = true;
        return !live && (DateTime.UtcNow - nudgedAt).TotalMinutes > 10 && GameGuard.Playing(2);
    }

    // A delivery notification arrived: look at the sites now rather than at the next slow check.
    public void Nudge()
    {
        nudgedAt = DateTime.UtcNow; // also opens it during a game, for the parcel trackers too
        if (!Sites.Any(s => s.Enabled)) { wake.Set(); return; }
        foodNext = DateTime.MinValue;
        wake.Set();
    }

    // Looks now at what is due, without asking the food sites early.
    public void Soon() { wake.Set(); }

    // Opens a normal Edge window on the companion's profile at a sign-in page; checking resumes once it is closed.
    public void SignInAt(string url)
    {
        if (edge == null) throw new InvalidOperationException("Microsoft Edge is needed to sign in.");
        lock (gate) if (signing != null && !signing.HasExited) return;
        CloseHidden();
        KillProfileBrowsers(); // a hidden one holding the profile
        Directory.CreateDirectory(profile);
        MarkCleanExit(); // the sign-in window opens on the sign-in page alone, not last time's hidden pages
        // Placed on the main monitor: the hidden browser is kept off screen, and Edge would otherwise open where that one was.
        var at = Screens.Centred(1280, 900);
        var p = Process.Start(new ProcessStartInfo(edge, "--user-data-dir=\"" + profile + "\" " + Flags + " --window-position=" + at.X + "," + at.Y + " --window-size=" + at.Width + "," + at.Height + " --new-window " + url) { UseShellExecute = false });
        lock (gate) signing = p;
        new Thread(() => PlaceOnScreen(p, at)) { IsBackground = true, Name = "food sign-in window" }.Start();
        Changed();
        new Thread(() =>
        {
            try { p.WaitForExit(); } catch (Exception) { }
            // Edge can hand over to helper processes as it closes; wait until the profile is free.
            for (int i = 0; i < 40 && ProfileInUse(); i++) Thread.Sleep(500);
            lock (gate) { signing = null; foreach (var x in Sites) if (x.State == "signing") x.State = "checking"; }
            foreach (var x in Extras) x.Next = DateTime.MinValue; // check straight away with the new sign-in
            wake.Set();
            Changed();
        }) { IsBackground = true, Name = "food sign-in" }.Start();
    }

    // Stops following a site and forgets its sign-in.
    public void SignOut(string site)
    {
        var s = Sites.FirstOrDefault(x => x.Id == site);
        if (s == null) return;
        lock (gate) { forget.Add(s.Id); s.Enabled = false; s.State = "off"; foreach (var k in orders.Keys.Where(k => k.StartsWith(s.Id + ":")).ToList()) orders.Remove(k); }
        Save();
        wake.Set();
        Changed();
    }

    // Clears the sign-ins of sites signed out of. Run by the hidden browser's own thread, which opens it for this if need be;
    // the list is saved, so closing the app first only puts it off.
    int ForgetSignIns()
    {
        var tab = TabFor("signout", "about:blank");
        foreach (var s in Sites)
        {
            lock (gate) if (!forget.Contains(s.Id)) continue;
            foreach (var c in J.Get(tab.Call("Network.getAllCookies"), "cookies") as object[] ?? new object[0])
                if (J.S(c, "domain").Contains(s.Id))
                    tab.Call("Network.deleteCookies", J.O("name", J.S(c, "name"), "domain", J.S(c, "domain"), "path", J.S(c, "path")));
            lock (gate) forget.Remove(s.Id);
            Save();
            Log.Write("food " + s.Id + ": signed out");
        }
        DropTab("signout");
        return 60;
    }

    // ---------- The hidden browser ----------

    void Loop()
    {
        var quietSince = DateTime.UtcNow;
        while (true)
        {
            int wait = 60000;
            try
            {
                bool want = Server.Active && edge != null && Directory.Exists(profile) && (Sites.Any(s => s.Enabled) || Extras.ToArray().Any(x => x.Wanted()));
                lock (gate) if (signing != null) want = false;
                if (want) quietSince = DateTime.UtcNow;
                if (!want)
                {
                    // Close it once the panel has been off for five minutes.
                    if (browser != null && (DateTime.UtcNow - quietSince).TotalMinutes > 5) CloseHidden();
                    wait = 3000;
                }
                else if (GameRest())
                {
                    if (browser != null) { CloseHidden(); Log.Write("food websites: closed while a game runs (no order on its way)"); }
                    wait = 10000;
                }
                else
                {
                    if (browser == null) KillProfileBrowsers(); // a hidden one left behind by an earlier run
                    if (ProfileInUse() && browser == null) { wait = 5000; } // your own sign-in window is still open
                    else
                    {
                        Open();
                        if (DateTime.UtcNow >= foodNext)
                        {
                            if (uber.Enabled) Check(uber, PollUber);
                            if (roo.Enabled) Check(roo, PollRoo);
                            Tidy();
                            Changed();
                            bool active;
                            lock (gate) active = orders.Values.Any(o => o.Stage != "delivered" && o.Gone == DateTime.MinValue);
                            // Gently: an order on its way is read every 45 seconds, otherwise every 10 minutes. A delivery
                            // notification from the phone (Phone Link) asks for a look straight away (Nudge).
                            foodNext = DateTime.UtcNow.AddSeconds(active ? 45 : 600);
                        }
                        foreach (var x in Extras.ToArray().Where(x => x.Wanted() && DateTime.UtcNow >= x.Next).ToList())
                        {
                            int again = 300;
                            try { again = x.Run(); }
                            catch (Exception e) { Log.Write(x.Name + ": " + e.Message); again = 120; }
                            x.Next = DateTime.UtcNow.AddSeconds(again);
                        }
                        var due = new[] { Sites.Any(s => s.Enabled) ? foodNext : DateTime.MaxValue }.Concat(Extras.ToArray().Where(x => x.Wanted()).Select(x => x.Next)).Min();
                        wait = (int)Math.Max(2000, Math.Min(60000, (due - DateTime.UtcNow).TotalMilliseconds));
                        // Fresh pages now and then, so the sites keep the sign-in alive.
                        if ((DateTime.UtcNow - openedAt).TotalHours > 4) CloseHidden();
                        else Hide();
                    }
                }
            }
            catch (Exception e)
            {
                Log.Write("food websites: " + e.Message);
                CloseHidden();
                wait = 30000;
            }
            wake.WaitOne(wait);
        }
    }

    void Check(Site s, Action poll)
    {
        try { poll(); lock (gate) s.Checked = DateTime.Now; }
        catch (Exception e)
        {
            lock (gate) { s.State = "error"; s.Note = e.Message; }
            // A tab that stopped answering is opened afresh next time.
            if (s == uber) { Dispose(ref uberTab); } else { Dispose(ref rooTab); rooOn = null; }
        }
    }

    static void Dispose(ref Devtools tab) { if (tab != null) tab.Dispose(); tab = null; }

    void Open()
    {
        if (browser == null || browser.HasExited)
        {
            CloseHidden();
            KillProfileBrowsers();
            // The tabs rest on each site's tiny robots.txt page: same site, so the sign-in comes with every request, without a whole shop page in memory.
            // A real Edge window, placed off screen and hidden, rather than headless: the sites treat headless browsers as robots.
            MarkCleanExit();
            lock (ownTargets) ownTargets.Clear();
            browser = Process.Start(new ProcessStartInfo(edge, "--user-data-dir=\"" + profile + "\" " + Flags +
                " --remote-debugging-address=127.0.0.1 --remote-debugging-port=" + Port + " --window-position=-32000,-32000 --window-size=1280,900 --no-startup-window") { UseShellExecute = false });
            browser = Relaunched(browser);
            openedAt = DateTime.UtcNow;
            // For its first minute, keep hiding any window it shows, and close pages it brought back from last time.
            var mine = browser;
            new Thread(() =>
            {
                for (int i = 0; i < 300 && !mine.HasExited; i++)
                {
                    Hide(mine);
                    if (i % 10 == 5) CloseStrays();
                    Thread.Sleep(200);
                }
            }) { IsBackground = true, Name = "food hide" }.Start();
        }
        if (uber.Enabled && uberTab == null) { uberTab = Tab(uber.Home); }
        if (roo.Enabled && rooTab == null) { rooTab = Tab(roo.Home); rooOn = null; }
        Hide();
    }

    // A tab of its own for another tracker, kept between runs. url is where it rests (same site as what it reads).
    public Devtools TabFor(string key, string url)
    {
        Devtools t;
        if (tabs.TryGetValue(key, out t)) return t;
        t = Tab(url);
        tabs[key] = t;
        return t;
    }

    public void DropTab(string key)
    {
        Devtools t;
        if (tabs.TryGetValue(key, out t)) { t.Dispose(); tabs.Remove(key); }
    }

    public static void Load(Devtools t, string url)
    {
        t.Call("Page.navigate", J.O("url", url));
        WaitLoaded(t, url.Split('/')[2]);
    }

    public static string Run(Devtools t, string js) { return Eval(t, js); }

    Devtools Tab(string url)
    {
        var t = Devtools.Attach(Port);
        lock (ownTargets) ownTargets.Add(t.Id);
        // The new tab may have opened a window of its own on screen: move it off screen and hide it before it loads anything.
        try
        {
            var win = J.Get(t.Call("Browser.getWindowForTarget"), "windowId");
            if (win != null) t.Call("Browser.setWindowBounds", J.O("windowId", win, "bounds", J.O("left", -32000, "top", -32000, "windowState", "normal")));
        }
        catch (Exception) { }
        Hide();
        t.Call("Page.enable");
        t.Call("Page.navigate", J.O("url", url));
        WaitLoaded(t, url.Split('/')[2]);
        return t;
    }

    static void WaitLoaded(Devtools t, string host)
    {
        var until = DateTime.UtcNow.AddSeconds(25);
        while (DateTime.UtcNow < until)
        {
            Thread.Sleep(400);
            try { if (Eval(t, "location.host.endsWith('" + host.Replace("www.", "") + "') && document.readyState === 'complete'") == "True") { Thread.Sleep(800); return; } }
            catch (Exception) { }
        }
    }

    static string Eval(Devtools t, string js)
    {
        var r = t.Call("Runtime.evaluate", J.O("expression", js, "returnByValue", true, "awaitPromise", true));
        if (J.Get(r, "exceptionDetails") != null) throw new InvalidOperationException("Page script: " + J.S(r, "exceptionDetails.exception.description"));
        var v = J.Get(r, "result.value");
        return v == null ? "" : v is bool ? ((bool)v ? "True" : "False") : Convert.ToString(v);
    }

    void CloseHidden()
    {
        // A polite close first, so the sites' cookies are written to disk.
        var any = uberTab ?? rooTab ?? tabs.Values.FirstOrDefault();
        if (any != null && browser != null) try { any.Call("Browser.close"); } catch (Exception) { }
        Dispose(ref uberTab); Dispose(ref rooTab); rooOn = null;
        foreach (var x in tabs.Values) x.Dispose();
        tabs.Clear();
        if (browser != null)
        {
            try { if (!browser.WaitForExit(5000)) browser.Kill(); } catch (Exception) { }
            browser = null;
        }
    }

    static bool ProfileInUse()
    {
        try
        {
            using (var s = new System.Management.ManagementObjectSearcher("SELECT CommandLine FROM Win32_Process WHERE Name = 'msedge.exe'"))
                foreach (System.Management.ManagementObject p in s.Get())
                    if (Convert.ToString(p["CommandLine"]).Contains(profile)) return true;
        }
        catch (Exception) { }
        return false;
    }

    static void KillProfileBrowsers()
    {
        try
        {
            using (var s = new System.Management.ManagementObjectSearcher("SELECT ProcessId, CommandLine FROM Win32_Process WHERE Name = 'msedge.exe'"))
                foreach (System.Management.ManagementObject p in s.Get())
                    if (Convert.ToString(p["CommandLine"]).Contains(profile) && Convert.ToString(p["CommandLine"]).Contains("--remote-debugging-port=" + Port))
                        try { using (var gone = Process.GetProcessById(Convert.ToInt32(p["ProcessId"]))) { gone.Kill(); gone.WaitForExit(3000); } } catch (Exception) { }
        }
        catch (Exception) { }
    }

    [DllImport("user32.dll")] static extern bool SetWindowPos(IntPtr w, IntPtr after, int x, int y, int cx, int cy, uint flags);
    [DllImport("user32.dll")] static extern bool SetForegroundWindow(IntPtr w);

    // Edge may still open the sign-in window where it last was (off screen, as the hidden one is kept there): move it to the main monitor.
    static void PlaceOnScreen(Process p, System.Drawing.Rectangle at)
    {
        for (int i = 0; i < 40; i++)
        {
            Thread.Sleep(250);
            try
            {
                if (p.HasExited) return;
                p.Refresh();
                var w = p.MainWindowHandle;
                if (w == IntPtr.Zero) continue;
                ShowWindow(w, 9); // SW_RESTORE
                SetWindowPos(w, IntPtr.Zero, at.X, at.Y, at.Width, at.Height, 0x0004 | 0x0040); // NOZORDER, SHOWWINDOW
                SetForegroundWindow(w);
                return;
            }
            catch (Exception) { return; }
        }
    }

    [DllImport("user32.dll")] static extern bool EnumWindows(EnumProc f, IntPtr l);
    [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr w, out uint pid);
    [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr w);
    [DllImport("user32.dll")] static extern bool ShowWindow(IntPtr w, int cmd);
    delegate bool EnumProc(IntPtr w, IntPtr l);

    // Edge brings back the last session's pages (in a window on screen) when it thinks it crashed, which a hard close
    // looks like. Telling the profile it closed properly, and to open nothing at start, stops that.
    static void MarkCleanExit()
    {
        try
        {
            var file = Path.Combine(profile, "Default", "Preferences");
            if (!File.Exists(file)) return;
            var text = File.ReadAllText(file);
            var was = text;
            text = System.Text.RegularExpressions.Regex.Replace(text, "\"exit_type\":\"[A-Za-z]+\"", "\"exit_type\":\"Normal\"");
            text = text.Replace("\"exited_cleanly\":false", "\"exited_cleanly\":true");
            text = System.Text.RegularExpressions.Regex.Replace(text, "\"restore_on_startup\":\\d+", "\"restore_on_startup\":5");
            if (text != was) File.WriteAllText(file, text);
        }
        catch (Exception e) { Log.Write("food browser prefs: " + e.Message); }
    }

    // Pages the companion did not open (brought back from last time) are closed before they load more.
    readonly HashSet<string> ownTargets = new HashSet<string>();
    void CloseStrays()
    {
        try
        {
            var list = J.Parse(Web.Send("GET", "http://127.0.0.1:" + Port + "/json/list", null, null, null, 2000)) as object[];
            foreach (var t in list ?? new object[0])
            {
                var id = J.S(t, "id");
                bool own; lock (ownTargets) own = ownTargets.Contains(id);
                if (J.S(t, "type") == "page" && !own && !J.S(t, "url").StartsWith("about:blank"))
                    Web.Send("GET", "http://127.0.0.1:" + Port + "/json/close/" + id, null, null, null, 2000);
            }
        }
        catch (Exception) { }
    }

    // Keeps the browser's windows out of sight and off the taskbar.
    // Edge sometimes starts itself again straight away (its "compat layer relaunch") and the process we started ends.
    // Without this the new one's window was never hidden and its robots.txt pages showed on screen.
    static Process Relaunched(Process started)
    {
        for (int i = 0; i < 20; i++)
        {
            bool gone = true;
            try { gone = started.HasExited; } catch (Exception) { }
            if (gone)
                try
                {
                    using (var s = new System.Management.ManagementObjectSearcher("SELECT ProcessId, CommandLine FROM Win32_Process WHERE Name = 'msedge.exe'"))
                        foreach (System.Management.ManagementObject p in s.Get())
                        {
                            var line = Convert.ToString(p["CommandLine"]);
                            if (line.Contains(profile) && line.Contains("--remote-debugging-port=" + Port) && !line.Contains("--type="))
                                return Process.GetProcessById(Convert.ToInt32(p["ProcessId"]));
                        }
                }
                catch (Exception) { }
            Thread.Sleep(200);
        }
        return started;
    }

    void Hide() { Hide(browser); }
    static void Hide(Process browser)
    {
        if (browser == null) return;
        uint id;
        try { if (browser.HasExited) return; id = (uint)browser.Id; } catch (Exception) { return; }
        EnumWindows((w, l) => { uint pid; GetWindowThreadProcessId(w, out pid); if (pid == id && IsWindowVisible(w)) ShowWindow(w, 0); return true; }, IntPtr.Zero);
    }

    // ---------- Uber Eats: the active-orders feed its orders page uses ----------

    void PollUber()
    {
        var r = J.Parse(Eval(uberTab, Scrapers.Js("uber.script")));
        if (J.Get(r, "signedIn") is bool && !(bool)J.Get(r, "signedIn")) { Mark(uber, "signedOut", "Sign in again to follow orders"); return; }
        if (J.S(r, "error") != "") { Mark(uber, "error", J.S(r, "error")); return; }
        Mark(uber, "on", null);
        var live = new HashSet<string>();
        foreach (var o in (J.Get(r, "orders") as object[]) ?? new object[0])
        {
            var key = "uber:" + J.S(o, "id");
            live.Add(key);
            var texts = ((J.Get(o, "texts") as object[]) ?? new object[0]).Select(Convert.ToString).ToList();
            // The headline is the first line that names a step; the rest is detail.
            var title = texts.FirstOrDefault(x => FoodService.StageIn(x) != null) ?? texts.FirstOrDefault() ?? "Order in progress";
            var stage = FoodService.StageIn(title) ?? texts.Select(FoodService.StageIn).FirstOrDefault(x => x != null);
            double cur = J.N(o, "cur"), total = J.N(o, "total");
            var steps = Scrapers.Strings("uber.progress"); // how far along its progress bar is, as a step
            if (stage == null && total > 0 && steps.Length > 0) stage = steps[Math.Max(0, Math.Min(steps.Length - 1, (int)Math.Round(cur / total * (steps.Length - 1))))];
            var detail = texts.FirstOrDefault(x => x != title && x.Length > 8 && x != J.S(o, "place")) ?? "";
            object eta = J.N(o, "eta") > 0 ? J.O("at", (long)J.N(o, "eta")) : FoodService.EtaIn(string.Join(" · ", texts.Take(8)), DateTime.Now);
            Update(key, "Uber Eats", stage ?? "placed", title, detail, J.S(o, "place"), J.S(o, "courier") != "" ? J.S(o, "courier") : FoodService.Courier(string.Join(". ", texts)),
                eta, FoodService.trouble.IsMatch(title), Scrapers.S("uber.order").Replace("{id}", J.S(o, "id")));
        }
        Vanished("uber:", live);
    }

    // ---------- Deliveroo: its orders list, and the tracking page of an order on its way ----------

    void PollRoo()
    {
        var r = J.Parse(Eval(rooTab, Scrapers.Js("deliveroo.script")));
        var site = Scrapers.S("deliveroo.site");
        var error = J.S(r, "error");
        if (error == "blocked") { Mark(roo, "error", "Deliveroo asked for a robot check: tap Sign in and open any page once"); return; }
        if (error != "") { Mark(roo, "error", error); return; }
        if (!(J.Get(r, "signedIn") is bool) || !(bool)J.Get(r, "signedIn")) { Mark(roo, "signedOut", "Sign in again to follow orders"); return; }
        Mark(roo, "on", null);
        var page = J.Get(r, "page");
        var live = new HashSet<string>();
        string follow = null;
        foreach (var o in (J.Get(r, "orders") as object[]) ?? new object[0])
        {
            var key = "deliveroo:" + J.S(o, "id");
            live.Add(key);
            var fin = J.Get(o, "fin") is bool && (bool)J.Get(o, "fin");
            var words = J.S(o, "text");
            var stage = fin ? "delivered" : FoodService.StageIn(words);
            string title = words, detail = "";
            object eta = null;
            // The tracking page says much more while it is on its way: the step, the rider and the time.
            if (!fin && page != null && J.S(page, "id") == J.S(o, "id"))
            {
                var lines = ((J.Get(page, "lines") as object[]) ?? new object[0]).Select(Convert.ToString).ToList();
                var head = lines.FirstOrDefault(x => FoodService.StageIn(x) != null);
                if (head != null) { title = head; stage = FoodService.StageIn(head); }
                detail = lines.FirstOrDefault(x => x != head && x.Length > 10 && !x.Contains(J.S(o, "place"))) ?? "";
                eta = FoodService.EtaIn(string.Join(" · ", lines.Take(12)), DateTime.Now);
            }
            if (!fin && follow == null) follow = J.S(o, "url");
            var problem = (J.Get(o, "failed") is bool && (bool)J.Get(o, "failed")) || Scrapers.Rx("deliveroo.problem").IsMatch(J.S(o, "status") + " " + J.S(o, "code"));
            Update(key, "Deliveroo", stage ?? "preparing", title == "" ? "Order in progress" : title, detail, J.S(o, "place"),
                FoodService.Courier(title + ". " + detail), eta, problem, site + J.S(o, "url"));
        }
        Vanished("deliveroo:", live);
        // Keep the hidden tab on the tracking page of the order on its way, or back on the list when there is none.
        var want = follow != null ? site + follow.TrimEnd('/') + Scrapers.S("deliveroo.status") : null;
        if (want != rooOn)
        {
            rooTab.Call("Page.navigate", J.O("url", want ?? roo.Home));
            WaitLoaded(rooTab, new Uri(site).Host);
            rooOn = want;
            if (want != null) PollRoo(); // read the tracking page straight away
        }
    }

    void Mark(Site s, string state, string note) { lock (gate) { s.State = state; s.Note = note; } }

    void Update(string key, string app, string stage, string title, string text, string place, string courier, object eta, bool problem, string url)
    {
        lock (gate)
        {
            Order o;
            if (!orders.TryGetValue(key, out o)) orders[key] = o = new Order { Key = key, App = app };
            // Steps only go forward, so a vague line later on does not send it back.
            var steps = new List<string> { "placed", "preparing", "onway", "arriving", "delivered" };
            if (steps.IndexOf(stage) < steps.IndexOf(o.Stage) && o.Updates.Count > 0) stage = o.Stage;
            var changed = o.Stage != stage || o.Title != title || o.Problem != problem || o.Updates.Count == 0;
            o.Stage = stage; o.Title = title; o.Text = text; o.Problem = problem; o.Url = url; o.Gone = DateTime.MinValue;
            if (!string.IsNullOrEmpty(place)) o.Place = place;
            if (!string.IsNullOrEmpty(courier)) o.Courier = courier;
            if (eta != null) o.Eta = eta;
            if (o.Place != null) FoodUsual.Saw(app, o.Place, PageOf("web:" + key));
            if (changed)
            {
                o.Updated = DateTime.Now;
                o.Updates.Insert(0, J.O("at", FoodService.Ms(o.Updated), "title", title, "text", text, "stage", stage));
                if (o.Updates.Count > 6) o.Updates.RemoveAt(6);
            }
        }
    }

    // An Uber Eats order drops off the active list once it has arrived.
    void Vanished(string prefix, HashSet<string> live)
    {
        lock (gate)
            foreach (var o in orders.Values.Where(x => x.Key.StartsWith(prefix) && !live.Contains(x.Key) && x.Gone == DateTime.MinValue).ToList())
            {
                o.Gone = DateTime.Now;
                if (o.Stage != "delivered" && !o.Problem)
                {
                    o.Stage = "delivered"; o.Title = "Delivered"; o.Text = ""; o.Updated = DateTime.Now; o.Eta = null;
                    o.Updates.Insert(0, J.O("at", FoodService.Ms(o.Updated), "title", "Delivered", "text", "", "stage", "delivered"));
                }
            }
    }

    void Tidy()
    {
        lock (gate)
            foreach (var k in orders.Where(p => (p.Value.Stage == "delivered" || p.Value.Gone != DateTime.MinValue) && (DateTime.Now - p.Value.Updated).TotalMinutes > 45).Select(p => p.Key).ToList())
                orders.Remove(k);
    }

    // The order's own page: only an https address on the site it was read from, never one the panel names.
    public string PageOf(string key)
    {
        lock (gate)
        {
            Order o;
            return key != null && key.StartsWith("web:") && orders.TryGetValue(key.Substring(4), out o) ? SafePage(o.Url, o.App == "Deliveroo" ? Scrapers.S("deliveroo.site") : Scrapers.S("uber.order").Replace("{id}", "x")) : null;
        }
    }

    internal static string SafePage(string url, string site)
    {
        Uri u, home;
        return Uri.TryCreate(url, UriKind.Absolute, out u) && Uri.TryCreate(site, UriKind.Absolute, out home)
            && u.Scheme == "https" && u.IsDefaultPort && u.UserInfo == "" && u.Host == home.Host ? u.AbsoluteUri : null;
    }

    public object[] Orders()
    {
        var steps = new[] { "placed", "preparing", "onway", "arriving", "delivered" };
        lock (gate)
            return orders.Values.Select(o => (object)J.O("key", "web:" + o.Key, "app", o.App, "stage", o.Stage, "step", Array.IndexOf(steps, o.Stage),
                "problem", o.Problem, "title", o.Title, "text", o.Text, "place", o.Place, "courier", o.Courier, "eta", o.Eta,
                "started", FoodService.Ms(o.Started), "updated", FoodService.Ms(o.Updated), "updates", o.Updates.ToArray(), "source", "web", "page", PageOf("web:" + o.Key) != null)).ToArray();
    }
}
