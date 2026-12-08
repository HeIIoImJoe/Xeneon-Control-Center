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

    class Site { public string Id, Name, Home, State = "off", Note; public DateTime Checked; public bool Enabled = true; }
    class Order
    {
        public string Key, App, Stage = "placed", Title = "", Text = "", Place, Courier, Url;
        public object Eta; public bool Problem;
        public DateTime Started = DateTime.Now, Updated = DateTime.Now, Gone = DateTime.MinValue;
        public List<object> Updates = new List<object>();
    }

    readonly Site uber = new Site { Id = "uber", Name = "Uber Eats", Home = "https://www.ubereats.com/robots.txt" };
    readonly Site roo = new Site { Id = "deliveroo", Name = "Deliveroo", Home = "https://deliveroo.co.uk/robots.txt" };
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
    public class Extra { public string Name; public Func<bool> Wanted; public Func<int> Run; public DateTime Next = DateTime.MinValue; }
    public readonly List<Extra> Extras = new List<Extra>();
    readonly Dictionary<string, Devtools> tabs = new Dictionary<string, Devtools>();
    DateTime foodNext = DateTime.MinValue;

    public void Start()
    {
        try
        {
            var saved = J.Parse(File.ReadAllText(settingsFile));
            foreach (var s in Sites) if (J.Get(saved, s.Id) is bool) s.Enabled = (bool)J.Get(saved, s.Id);
        }
        catch (Exception) { }
        AppDomain.CurrentDomain.ProcessExit += (s, e) => KillProfileBrowsers();
        new Thread(Loop) { IsBackground = true, Name = "food websites" }.Start();
    }

    void Save() { try { File.WriteAllText(settingsFile, J.Text(J.O("uber", uber.Enabled, "deliveroo", roo.Enabled))); } catch (Exception) { } }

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
            Save();
        }
        SignInAt(s == roo ? "https://deliveroo.co.uk/login" : "https://www.ubereats.com/gb/orders");
        lock (gate) { s.State = "signing"; s.Note = null; }
    }

    // A delivery notification arrived: look at the sites now rather than at the next slow check.
    public void Nudge()
    {
        if (!Sites.Any(s => s.Enabled)) return;
        foodNext = DateTime.MinValue;
        wake.Set();
    }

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
        lock (gate) { s.Enabled = false; s.State = "off"; foreach (var k in orders.Keys.Where(k => k.StartsWith(s.Id + ":")).ToList()) orders.Remove(k); }
        Save();
        try
        {
            var tab = s == uber ? uberTab : rooTab;
            if (tab != null)
            {
                var all = J.Get(tab.Call("Network.getAllCookies"), "cookies") as object[];
                foreach (var c in all ?? new object[0])
                    if (J.S(c, "domain").Contains(s == uber ? "uber" : "deliveroo"))
                        tab.Call("Network.deleteCookies", J.O("name", J.S(c, "name"), "domain", J.S(c, "domain"), "path", J.S(c, "path")));
            }
        }
        catch (Exception e) { Log.Write("food " + s.Id + " sign out: " + e.Message); }
        Changed();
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

    const string UberJs = @"(async()=>{
 const r = await fetch('/_p/api/getActiveOrdersV1',{method:'POST',credentials:'include',headers:{'content-type':'application/json','x-csrf-token':'x'},body:JSON.stringify({orderUuid:null,timezone:Intl.DateTimeFormat().resolvedOptions().timeZone,showAppUpsellIllustration:true})});
 if (r.status===401||r.status===403) return JSON.stringify({signedIn:false});
 let j; try { j = await r.json(); } catch(e) { return JSON.stringify({error:'Uber Eats answered '+r.status}); }
 if (j.status!=='success') return JSON.stringify({signedIn:!/auth|login|unauth|session/i.test(JSON.stringify(j).slice(0,400)), error:(j.data&&j.data.message)||'Uber Eats said '+j.status});
 const out=[];
 for (const o of (j.data&&j.data.orders)||[]) {
  const texts=[], seen=new Set(); let cur=null,total=null,place=null,courier=null,eta=null,id=o.uuid||o.orderUuid||null;
  const walk=(v,k,path,d)=>{ if(d>14||v==null) return;
   if(typeof v==='string'){
    if(/^(text|title|subtitle|titleText|subtitleText|statusText|summary|description|message|headline)$/i.test(k)&&v.length>1&&v.length<160&&!seen.has(v)&&!/^(https?:|#|rgb)/.test(v)){seen.add(v);texts.push(v);}
    if(!place&&/store/i.test(path)&&/^(title|name|storeName|displayName)$/i.test(k)) place=v;
    if(!courier&&/courier|driver/i.test(path)&&/^(name|firstName|displayName)$/i.test(k)&&v.length<30) courier=v;
    if(!id&&/^(orderUuid|workflowUuid|uuid)$/.test(k)) id=v;
    if(!eta&&/eta|arriv|estimat|dropoff/i.test(k)&&/^\d{4}-\d\d-\d\dT/.test(v)) eta=Date.parse(v);
    return; }
   if(typeof v==='number'){ if(/^currentProgress$/i.test(k)) cur=v; if(/^totalProgress$/i.test(k)) total=v;
    if(!eta&&/eta|arriv|estimat|dropoff/i.test(k)&&v>1.5e9){ const ms=v>1e12?v:v*1000; if(ms>Date.now()-36e5&&ms<Date.now()+3*36e5) eta=ms; } return; }
   if(Array.isArray(v)){ v.forEach(x=>walk(x,k,path,d+1)); return; }
   if(typeof v==='object'){ for(const kk of Object.keys(v)) walk(v[kk],kk,path+'.'+kk,d+1); }
  };
  walk(o,'','',0);
  out.push({id:String(id||out.length),texts:texts.slice(0,25),cur,total,place,courier,eta});
 }
 return JSON.stringify({signedIn:true,orders:out});
})()";

    void PollUber()
    {
        var r = J.Parse(Eval(uberTab, UberJs));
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
            if (stage == null && total > 0) stage = new[] { "placed", "preparing", "onway", "arriving", "delivered" }[Math.Max(0, Math.Min(4, (int)Math.Round(cur / total * 4)))];
            var detail = texts.FirstOrDefault(x => x != title && x.Length > 8 && x != J.S(o, "place")) ?? "";
            object eta = J.N(o, "eta") > 0 ? J.O("at", (long)J.N(o, "eta")) : FoodService.EtaIn(string.Join(" · ", texts.Take(8)), DateTime.Now);
            Update(key, "Uber Eats", stage ?? "placed", title, detail, J.S(o, "place"), J.S(o, "courier") != "" ? J.S(o, "courier") : FoodService.Courier(string.Join(". ", texts)),
                eta, FoodService.trouble.IsMatch(title), "https://www.ubereats.com/gb/orders/" + J.S(o, "id"));
        }
        Vanished("uber:", live);
    }

    // ---------- Deliveroo: its orders list, and the tracking page of an order on its way ----------

    const string RooJs = @"(async()=>{
 const r = await fetch('/orders',{credentials:'include'});
 const html = await r.text();
 const m = html.match(/<script id=""__NEXT_DATA__""[^>]*>([\s\S]*?)<\/script>/);
 if(!m) return JSON.stringify({error: r.status===403||/px-captcha|Access to this page has been denied/i.test(html) ? 'blocked' : 'Deliveroo answered '+r.status});
 const st = JSON.parse(m[1]).props.initialState || {};
 const user = st.config && st.config.user;
 const list = (st.order && st.order.history && st.order.history.orders) || [];
 const fin = /DELIVERED|COMPLETE|CANCEL|REJECT|FAIL|REFUND|COLLECTED/i;
 const orders = list.slice(0,6).map(o=>({id:String(o.id),status:String(o.status||''),code:String(o.consumerStatusCode||''),text:o.statusText||'',place:o.restaurantName||'',url:o.orderUrl||'',ts:Date.parse(o.statusTimestamp)||0,failed:!!o.shouldHighlightStatusFailed}))
   .map(o=>Object.assign(o,{fin:fin.test(o.status+' '+o.code)})).filter(o=>!o.fin || Date.now()-o.ts < 45*60000);
 let page = null;
 if (/\/orders\/\d+\/status/.test(location.pathname)) {
  const lines = document.body.innerText.split('\n').map(s=>s.trim()).filter(s=>s && s.length<160);
  const end = lines.findIndex(s=>/^(Order help|Products and services|Download Deliveroo)/i.test(s));
  page = { id: location.pathname.split('/')[2], lines: lines.slice(0, end>0?end:30).filter(s=>!/^(Deliveroo|Account)$/i.test(s)).slice(0,30) };
 }
 return JSON.stringify({signedIn: !!(user && user.id), orders, page});
})()";

    void PollRoo()
    {
        var r = J.Parse(Eval(rooTab, RooJs));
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
            var problem = (J.Get(o, "failed") is bool && (bool)J.Get(o, "failed")) || Regex(J.S(o, "status") + " " + J.S(o, "code"), "CANCEL|REJECT|FAIL");
            Update(key, "Deliveroo", stage ?? "preparing", title == "" ? "Order in progress" : title, detail, J.S(o, "place"),
                FoodService.Courier(title + ". " + detail), eta, problem, "https://deliveroo.co.uk" + J.S(o, "url"));
        }
        Vanished("deliveroo:", live);
        // Keep the hidden tab on the tracking page of the order on its way, or back on the list when there is none.
        var want = follow != null ? "https://deliveroo.co.uk" + follow.TrimEnd('/') + "/status" : null;
        if (want != rooOn)
        {
            rooTab.Call("Page.navigate", J.O("url", want ?? roo.Home));
            WaitLoaded(rooTab, "deliveroo.co.uk");
            rooOn = want;
            if (want != null) PollRoo(); // read the tracking page straight away
        }
    }

    static bool Regex(string s, string pattern) { return System.Text.RegularExpressions.Regex.IsMatch(s, pattern, System.Text.RegularExpressions.RegexOptions.IgnoreCase); }

    void Mark(Site s, string state, string note) { lock (gate) { s.State = state; s.Note = note; } }

    void Update(string key, string app, string stage, string title, string text, string place, string courier, object eta, bool problem, string url)
    {
        lock (gate)
        {
            Order o;
            if (!orders.TryGetValue(key, out o)) orders[key] = o = new Order { Key = key, App = app };
            var changed = o.Stage != stage || o.Title != title || o.Problem != problem || o.Updates.Count == 0;
            // Steps only go forward, so a vague line later on does not send it back.
            var steps = new List<string> { "placed", "preparing", "onway", "arriving", "delivered" };
            if (steps.IndexOf(stage) < steps.IndexOf(o.Stage) && o.Updates.Count > 0) stage = o.Stage;
            o.Stage = stage; o.Title = title; o.Text = text; o.Problem = problem; o.Url = url; o.Gone = DateTime.MinValue;
            if (!string.IsNullOrEmpty(place)) o.Place = place;
            if (!string.IsNullOrEmpty(courier)) o.Courier = courier;
            if (eta != null) o.Eta = eta;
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

    public object[] Orders()
    {
        var steps = new[] { "placed", "preparing", "onway", "arriving", "delivered" };
        lock (gate)
            return orders.Values.Select(o => (object)J.O("key", "web:" + o.Key, "app", o.App, "stage", o.Stage, "step", Array.IndexOf(steps, o.Stage),
                "problem", o.Problem, "title", o.Title, "text", o.Text, "place", o.Place, "courier", o.Courier, "eta", o.Eta,
                "started", FoodService.Ms(o.Started), "updated", FoodService.Ms(o.Updated), "updates", o.Updates.ToArray(), "source", "web")).ToArray();
    }
}
