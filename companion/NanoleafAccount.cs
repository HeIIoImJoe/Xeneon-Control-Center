using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.IO;
using System.Linq;
using System.Net;
using System.Text;
using System.Threading;
using System.Threading.Tasks;

// ---------- The Nanoleaf account: names, rooms, scenes and each light's key, only ever read ----------
// Signed in once under Connections. The password goes straight to Nanoleaf and is not kept; the sign-in it gives back is
// stored encrypted. Nothing here runs, connects or keeps a timer until someone has signed in.

static class NanoleafAccount
{
    public static string Cloud = "https://my.nanoleaf.me/";
    const string Key = "nanoleafAccount";
    const string Default = "Default Room";
    static readonly object gate = new object(), syncing = new object();
    static Dictionary<string, object> state; // { refresh, access, devices, removed, at }
    static int fewer;                        // syncs in a row that lost most of the lights
    public static volatile string Problem = "";
    public static volatile bool Busy;
    public static DateTime TriedAt;

    static readonly string[] threadModels = { "NL45", "NL53", "NL54", "NL55", "NL58", "NL62", "NL65", "NL67", "NL68", "SQUB01", "SQUB03" };
    static readonly string[] panelModels = { "NL22", "NL29", "NL42", "NL42E", "NL52", "NL59", "NL64", "NL69", "NL81", "RTG", "SQFX01" };
    public static bool IsThread(object d) { return threadModels.Contains(J.S(d, "model")); }
    public static bool IsPanel(object d) { return panelModels.Contains(J.S(d, "model")); }

    static Dictionary<string, object> Load()
    {
        lock (gate)
        {
            if (state != null) return state;
            var text = Store.Secret(Key);
            try { state = text == "" ? null : J.Parse(text) as Dictionary<string, object>; } catch (Exception) { }
            return state ?? (state = new Dictionary<string, object>());
        }
    }
    static void Change(params object[] pairs)
    {
        lock (gate)
        {
            var next = new Dictionary<string, object>(Load());
            for (int i = 0; i < pairs.Length; i += 2) next[(string)pairs[i]] = pairs[i + 1];
            Store.SetSecret(Key, J.Text(next));
            state = next;
        }
    }

    public static bool On { get { var s = Load(); return J.S(s, "refresh") != "" || J.S(s, "access") != ""; } }
    public static object[] Devices { get { return J.A(Load(), "devices"); } }
    public static string SyncedAt { get { return J.S(Load(), "at"); } }

    // A panel taken off the list by hand stays off it.
    public static bool Removed(string serial) { return J.A(Load(), "removed").Contains(serial); }
    public static void Remove(string serial) { if (On && serial != "" && !Removed(serial)) Change("removed", J.A(Load(), "removed").Concat(new object[] { serial }).ToArray()); }

    // Where each Thread light last was, kept for the next start: a hub can go hours without announcing them.
    public static Dictionary<string, LtpduPlace> Places()
    {
        var kept = new Dictionary<string, LtpduPlace>();
        foreach (var o in J.A(Load(), "places"))
        {
            IPAddress at; int port = (int)J.N(o, "port");
            if (port > 0 && port < 65536 && IPAddress.TryParse(J.S(o, "at"), out at)) kept[J.S(o, "serial")] = new LtpduPlace { Name = "", Port = port, At = { at } };
        }
        return kept;
    }
    public static void KeepPlaces(Dictionary<string, LtpduPlace> places)
    {
        if (On) Change("places", places.Select(p => (object)J.O("serial", p.Key, "port", p.Value.Port, "at", p.Value.At[0].ToString())).ToArray());
    }

    public static void SignOut()
    {
        lock (gate) { state = new Dictionary<string, object>(); Store.SetSecret(Key, ""); }
        Problem = ""; fewer = 0; TriedAt = DateTime.MinValue;
    }

    // ---------- Talking to Nanoleaf ----------

    // asGet marks the home sync as a read. Nanoleaf's own app sends the same request with POST, PATCH or DELETE there to
    // change the home; this app never does.
    static string Ask(string method, string path, object body, string token, bool asGet)
    {
        var r = (HttpWebRequest)WebRequest.Create(Cloud + path);
        r.Method = method;
        r.Timeout = r.ReadWriteTimeout = 15000;
        r.AllowAutoRedirect = false; // a sign-in is never carried on to another address
        r.UserAgent = "XeneonControlCenter/1.0";
        r.Accept = "application/json";
        r.Headers["Authorization"] = "Bearer " + token;
        if (asGet) r.Headers["X-Request-Type"] = "GET";
        try
        {
            if (body != null)
            {
                var data = Encoding.UTF8.GetBytes(J.Text(body));
                r.ContentType = "application/json";
                r.ContentLength = data.Length;
                using (var s = r.GetRequestStream()) s.Write(data, 0, data.Length);
            }
            using (var res = (HttpWebResponse)r.GetResponse())
            {
                if ((int)res.StatusCode >= 300) throw new InvalidOperationException("Nanoleaf's server gave an answer this app does not know.");
                using (var reader = new StreamReader(res.GetResponseStream(), Encoding.UTF8)) return reader.ReadToEnd();
            }
        }
        catch (WebException e)
        {
            var res = e.Response as HttpWebResponse;
            if (res == null) throw new InvalidOperationException("Nanoleaf's server could not be reached.");
            // The body is left out: it could repeat what was sent.
            using (res) throw new HttpFail((int)res.StatusCode, "");
        }
    }

    static bool Refused(HttpFail e) { return e.Status == 400 || e.Status == 401 || e.Status == 403 || e.Status == 404; }

    public static void SignIn(string email, string password)
    {
        if (email.Trim() == "" || password == "") throw new ArgumentException("Type your Nanoleaf email and password.");
        object r;
        try { r = J.Parse(Ask("POST", "api/v1/users/local/login", J.O("grant_type", "password", "username", email.Trim(), "password", password), "", false)); }
        catch (HttpFail e)
        {
            if (Refused(e)) throw new InvalidOperationException("Nanoleaf did not accept that email and password.");
            throw new InvalidOperationException(e.Status == 429 ? "Nanoleaf asks you to wait a little before trying again." : "Nanoleaf's server had a problem (" + e.Status + "). Try again later.");
        }
        Accept(J.S(r, "access_token"), J.S(r, "refresh_token"));
    }

    public static void Accept(string access, string refresh)
    {
        if (access == "" && refresh == "") throw new InvalidOperationException("Nanoleaf did not give a sign-in back.");
        lock (gate) state = new Dictionary<string, object>();
        Change("access", access, "refresh", refresh);
        Problem = ""; fewer = 0;
        Log.Write("nanoleaf account: signed in");
    }

    // The access key is a JWT with its end time inside; a minute's margin is kept.
    static bool Fresh(string token)
    {
        try
        {
            var p = token.Split('.')[1].Replace('-', '+').Replace('_', '/');
            var claims = J.Parse(Encoding.UTF8.GetString(Convert.FromBase64String(p + new string('=', (4 - p.Length % 4) % 4))));
            return J.N(claims, "exp") > (DateTime.UtcNow - new DateTime(1970, 1, 1)).TotalSeconds + 60;
        }
        catch (Exception) { return false; }
    }

    static string Access(bool renew)
    {
        var s = Load();
        string access = J.S(s, "access"), refresh = J.S(s, "refresh");
        if (!renew && Fresh(access)) return access;
        if (refresh == "") throw new HttpFail(401, "");
        var r = J.Parse(Ask("GET", "api/v1/users/token/refresh/" + Uri.EscapeDataString(refresh), null, "", false));
        access = J.S(r, "access_token");
        if (access == "") throw new HttpFail(401, "");
        Change("access", access, "refresh", J.S(r, "refresh_token") == "" ? refresh : J.S(r, "refresh_token"));
        return access;
    }

    // Reads the homes. True when something changed. A failed or doubtful answer leaves the last good list alone.
    public static bool Sync()
    {
        if (!On) return false;
        lock (syncing)
        {
            TriedAt = DateTime.Now;
            Busy = true;
            try
            {
                var ask = J.O("data", new object[0]);
                string reply;
                try { reply = Ask("POST", "api/v4/homesync", ask, Access(false), true); }
                catch (HttpFail e)
                {
                    if (e.Status != 401) throw;
                    reply = Ask("POST", "api/v4/homesync", ask, Access(true), true);
                }
                if (!On) return false; // signed out meanwhile
                object homes = null;
                try { homes = J.Parse(reply); } catch (ArgumentException) { } catch (InvalidOperationException) { } // not JSON: an error page
                return Take(homes);
            }
            catch (HttpFail e)
            {
                Problem = e.Status == 401 || e.Status == 403 || e.Status == 400 ? "Sign in again" : "Nanoleaf's server had a problem (" + e.Status + ")";
                Log.Write("nanoleaf account: sync failed, HTTP " + e.Status);
                return false;
            }
            catch (Exception e) { Problem = e.Message.TrimEnd('.'); Log.Write("nanoleaf account: " + e.Message); return false; }
            finally { Busy = false; }
        }
    }

    static string counted = "";

    // How many scenes the account holds for each kind of light, for the log when that changes: counts and field names only.
    static void Counted(object[] homes)
    {
        var all = homes.SelectMany(h => J.A(h, "devices.data")).Where(d => !J.B(d, "deleted")).ToArray();
        var fields = all.SelectMany(d => J.A(d, "scenes")).OfType<IDictionary<string, object>>().SelectMany(s => s.Keys).Distinct();
        var now = string.Join(", ", all.GroupBy(d => J.S(d, "model")).Select(g => g.Key + " x" + g.Count() + " " + g.Sum(d => J.A(d, "scenes").Length) + " (" + g.Sum(d => J.A(d, "scenes").Count(s => SceneNumber(s) > 0)) + " numbered)")) + "; fields " + string.Join(" ", fields);
        if (now == counted) return;
        counted = now;
        Log.Write("nanoleaf account: scenes: " + now);
    }

    static int SceneNumber(object s)
    {
        int n;
        return int.TryParse(J.S(s, "effectId"), out n) && n > 0 && n < 255 ? n : 0;
    }

    public static bool Take(object reply)
    {
        var homes = J.Get(reply, "data") as object[];
        if (homes == null) throw new InvalidOperationException("Nanoleaf sent an answer without your homes. The last good list is kept.");
        var before = Devices;
        var list = new List<object>();
        foreach (var h in homes)
        {
            var home = J.S(h, "homeId");
            var devices = J.Get(h, "devices.data") as object[];
            // A home without its lights in the answer keeps the ones known for it.
            if (devices == null) { list.AddRange(before.Where(d => J.S(d, "home") == home)); continue; }
            var rooms = J.A(h, "rooms.data").Where(r => J.S(r, "id") != "").GroupBy(r => J.S(r, "id")).ToDictionary(g => g.Key, g => J.S(g.First(), "name").Trim());
            foreach (var d in devices)
            {
                if (J.S(d, "id") == "" || J.B(d, "deleted")) continue;
                string room;
                if (!rooms.TryGetValue(J.S(d, "roomId"), out room) || room == "") room = Default;
                // Thread lights number their scenes; panels have a name there instead, and list their scenes themselves.
                var scenes = J.A(d, "scenes").Where(s => J.S(s, "name") != "" && SceneNumber(s) > 0).Select(s => (object)J.O("id", SceneNumber(s), "name", J.S(s, "name"))).ToArray();
                list.Add(J.O("serial", J.S(d, "id"), "name", J.S(d, "name") == "" ? "Nanoleaf light" : J.S(d, "name"), "room", room, "model", J.S(d, "model"), "firmware", J.S(d, "firmwareVersion"), "home", home,
                    "eui", J.S(d, "eui"), "hk", J.S(d, "hkId"), "ip", J.S(d, "privateIPv4"), "key", J.S(d, "ltpduV2Token"), "panelKey", J.S(d, "openAPIAuthToken"), "stored", scenes));
            }
        }
        Counted(homes);
        var next = list.GroupBy(d => J.S(d, "serial")).Select(g => g.First()).ToArray();
        // An empty answer never wipes the list, and most of the lights going at once has to be said twice.
        if (next.Length == 0 && before.Length > 0) { Problem = "Nanoleaf sent an empty list, so the last good one is kept"; Log.Write("nanoleaf account: empty list ignored"); return false; }
        if (next.Length < before.Length / 2.0 && ++fewer < 2) { Problem = "Nanoleaf sent far fewer lights than before. Checking again before changing anything"; Log.Write("nanoleaf account: " + next.Length + " lights instead of " + before.Length + ", asking again"); return false; }
        fewer = 0;
        Problem = "";
        bool changed = J.Text(before) != J.Text(next);
        if (changed) { Change("devices", next, "at", DateTime.Now.ToString("d MMM HH:mm")); Log.Write("nanoleaf account: " + next.Length + " lights"); }
        else lock (gate) { var s = new Dictionary<string, object>(Load()); s["at"] = DateTime.Now.ToString("d MMM HH:mm"); state = s; } // not worth a write
        return changed;
    }

    // ---------- Google, Apple and the rest: Nanoleaf's own page in an Edge window of its own ----------
    // Nanoleaf's page hands the sign-in to the window that opened it when asked for its "token". Google's pages cut a page off
    // from the window that opened it, so there is no second window: the page itself is given a listener that asks and answers.
    // The window's profile is thrown away afterwards.

    static readonly string[] providers = { "google", "apple", "facebook" };
    static int open;
    public static string WindowFlags = ""; // for tests
    public static bool Opening { get { return open == 1; } }

    static bool StillOpen(int port, string id)
    {
        try { return ((J.Parse(Web.Send("GET", "http://127.0.0.1:" + port + "/json", null, "application/json", null, 2000)) as object[]) ?? new object[0]).Any(p => J.S(p, "id") == id); }
        catch (Exception) { return false; }
    }

    public static void SignInWith(string provider, Action done)
    {
        if (!providers.Contains(provider)) throw new ArgumentException("Pick Google, Apple or Facebook.");
        var edge = new[] { Environment.SpecialFolder.ProgramFilesX86, Environment.SpecialFolder.ProgramFiles }.Select(f => Path.Combine(Environment.GetFolderPath(f), @"Microsoft\Edge\Application\msedge.exe")).FirstOrDefault(File.Exists);
        if (edge == null) throw new InvalidOperationException("Microsoft Edge is needed to sign in.");
        if (Interlocked.Exchange(ref open, 1) == 1) throw new InvalidOperationException("A sign-in window is already open on this PC.");
        Problem = "";
        new Thread(() =>
        {
            var profile = Path.Combine(Path.GetTempPath(), "xcc-nanoleaf-" + Guid.NewGuid().ToString("N"));
            Process browser = null;
            try
            {
                var free = new System.Net.Sockets.TcpListener(IPAddress.Loopback, 0);
                free.Start(); int port = ((IPEndPoint)free.LocalEndpoint).Port; free.Stop();
                var at = Screens.Centred(620, 780);
                browser = Process.Start(new ProcessStartInfo(edge, "--user-data-dir=\"" + profile + "\" --remote-debugging-address=127.0.0.1 --remote-debugging-port=" + port + " --window-position=" + at.X + "," + at.Y +
                    " --window-size=" + at.Width + "," + at.Height + " --no-first-run --no-default-browser-check --disable-extensions --disable-sync " + WindowFlags + " about:blank") { UseShellExecute = false });
                using (var tab = Devtools.Attach(port))
                {
                    var home = Cloud.TrimEnd('/');
                    tab.Call("Page.enable");
                    // Only on Nanoleaf's own address; Google's and Apple's pages are left alone.
                    tab.Call("Page.addScriptToEvaluateOnNewDocument", J.O("source", "if (location.origin === '" + home + "' && window.top === window) { window.__got = '';" +
                        "var take = function (d) { if (d && typeof d === 'object') { try { d = JSON.stringify(d); } catch (e) { return; } } if (typeof d === 'string' && d !== 'token' && d.length > 20) window.__got = d; };" +
                        "try { Object.defineProperty(window, 'opener', { configurable: true, value: { closed: false, postMessage: take } }); } catch (e) { }" +
                        // The page may only answer Nanoleaf Desktop, which asks from this address on this PC: asked as it asks, and as the page itself.
                        "window.postMessage = function (d) { take(d); };" +
                        "setInterval(function () { ['http://localhost:15765', location.origin].forEach(function (o) { try { window.dispatchEvent(new MessageEvent('message', { data: 'token', origin: o, source: window })); } catch (e) { } }); }, 400);" +
                        // Or the sign-in is in the page or its cookies, where a page that keeps it for itself would have it.
                        "window.__find = function () { var all = document.documentElement.innerHTML + ' ' + document.cookie; try { all += ' ' + JSON.stringify(localStorage) + ' ' + JSON.stringify(sessionStorage); } catch (e) { }" +
                        " all = all.replace(/&quot;|&#34;|\\\\\"/g, '\"'); var a = all.match(/eyJ[\\w-]+\\.[\\w-]+\\.[\\w-]+/), f = all.match(/refresh_?token\"?'?\\s*[:=]\\s*[\"']?([\\w.~+\\/-]{12,})/i); return a ? JSON.stringify({ access_token: a[0], refresh_token: f ? f[1] : '' }) : ''; };" +
                        // What the page does, for the log, with addresses, keys and anything like them blanked out.
                        "window.__how = function () { return [].map.call(document.scripts, function (s) { return s.src ? '[' + s.src.split('?')[0] + ']' : s.textContent; }).join(' ').replace(/[^\\s\"'<>]+@[^\\s\"'<>]+/g, '<email>').replace(/((?:token|secret|password|code|key|session|name|id)\\w*[\"']?\\s*[:=]\\s*)([\"'])(?:(?!\\2).)*\\2/gi, '$1<hidden>').replace(/[\\w+\\/=.-]{8,}/g, function (x) { return /\\d/.test(x) || x.length > 40 ? '<' + x.length + '>' : x; }).replace(/\\s+/g, ' ').slice(0, 2500); }; }"));
                    tab.Call("Page.navigate", J.O("url", Cloud + "auth/" + provider));
                    var until = DateTime.UtcNow.AddMinutes(10);
                    string where = "";
                    int silent = 0;
                    bool away = false, told = false;
                    var since = DateTime.UtcNow;
                    while (true)
                    {
                        Thread.Sleep(500);
                        if (DateTime.UtcNow > until) throw new TimeoutException("The sign-in window was left open for 10 minutes, so it was closed");
                        string now, got;
                        try
                        {
                            // Asked in one go, so both belong to the same page. The part of an address after ? can hold a code: never read.
                            var both = J.S(tab.Call("Runtime.evaluate", J.O("expression", "location.origin + location.pathname + ' ' + (window.__got || '')", "returnByValue", true)), "result.value").Split(new[] { ' ' }, 2);
                            now = both[0]; got = both.Length > 1 ? both[1] : "";
                            silent = 0;
                        }
                        catch (Exception)
                        {
                            // Between two pages there is a moment without an answer; a closed window stays silent.
                            if (browser.HasExited || ++silent > 6 || !StillOpen(port, tab.Id)) { Log.Write("nanoleaf account: the sign-in window was closed at " + (where == "" ? "the start" : where)); return; }
                            continue;
                        }
                        if (now != where) { where = now; since = DateTime.UtcNow; Log.Write("nanoleaf account: sign-in window at " + now); }
                        if (now != "" && !now.StartsWith(home) && now.StartsWith("http")) away = true;
                        // Back from Google on the login page: Nanoleaf turned the sign-in down. The window stays, so its own form can be used.
                        if (away && now == home + "/login" && got == "") Problem = "Nanoleaf did not accept that sign-in. In its window you can try another way";
                        if (got == "" && !told && away && now.StartsWith(home + "/auth/") && (DateTime.UtcNow - since).TotalSeconds > 1.4)
                        {
                            told = true;
                            try
                            {
                                got = J.S(tab.Call("Runtime.evaluate", J.O("expression", "window.__find()", "returnByValue", true)), "result.value");
                                if (got == "") Log.Write("nanoleaf account: the page kept its sign-in: " + J.S(tab.Call("Runtime.evaluate", J.O("expression", "window.__how()", "returnByValue", true)), "result.value"));
                                else Log.Write("nanoleaf account: found the sign-in in the page");
                            }
                            catch (Exception e) { Log.Write("nanoleaf account: reading the page: " + e.GetType().Name); }
                        }
                        // The shop is where Nanoleaf sends a finished sign-in: nothing more will come.
                        if (got == "" && away && told && !now.StartsWith(home) && now.Contains("nanoleaf.me")) throw new InvalidOperationException("Google let you in, but Nanoleaf did not hand the sign-in over. Use your Nanoleaf email and password instead");
                        if (got == "") continue;
                        object r = null;
                        try { r = J.Parse(got); } catch (Exception) { }
                        if (J.S(r, "access_token") != "" || J.S(r, "refresh_token") != "") { Accept(J.S(r, "access_token"), J.S(r, "refresh_token")); break; }
                        if (got.Split('.').Length == 3 && Fresh(got)) { Accept(got, ""); break; }
                        // Something else came back: its kind goes in the log, not what it says.
                        Log.Write("nanoleaf account: the page answered with " + (r is IDictionary<string, object> ? "fields " + string.Join(", ", ((IDictionary<string, object>)r).Keys) : got.Length + " characters") + ", no sign-in in it");
                        tab.Call("Runtime.evaluate", J.O("expression", "window.__got = ''"));
                        Thread.Sleep(3000);
                    }
                }
                done();
            }
            catch (Exception e)
            {
                // Closing the window by hand ends up here too, and is not a problem to report.
                bool shut = browser == null || browser.HasExited;
                if (!shut) Problem = e.Message.TrimEnd('.');
                Log.Write("nanoleaf account: sign-in window: " + e.GetType().Name);
            }
            finally
            {
                try { if (browser != null && !browser.HasExited) { browser.CloseMainWindow(); if (!browser.WaitForExit(3000)) browser.Kill(); } } catch (Exception) { }
                for (int i = 0; i < 10 && Directory.Exists(profile); i++) try { Directory.Delete(profile, true); } catch (Exception) { Thread.Sleep(500); }
                open = 0;
                Changes.Bump();
            }
        }) { IsBackground = true, Name = "nanoleaf sign-in" }.Start();
    }
}

// ---------- The account's lights inside the Lights service ----------

partial class LightService
{
    // Everything known by name and room: the account's lights, then any that only Nanoleaf Desktop lists.
    object[] knownFrom, knownDesk, known;
    readonly object knownGate = new object();
    object[] Known()
    {
        var desk = appDevices;
        if (!NanoleafAccount.On) return Moves().Count == 0 ? desk : desk.Select(Placed).ToArray();
        var account = NanoleafAccount.Devices;
        lock (knownGate)
        {
            if (known != null && ReferenceEquals(account, knownFrom) && ReferenceEquals(desk, knownDesk)) return known;
            var theirs = desk.GroupBy(d => J.S(d, "serial")).ToDictionary(g => g.Key, g => g.First());
            var list = new List<object>();
            foreach (var a in account)
            {
                object d;
                var merged = theirs.TryGetValue(J.S(a, "serial"), out d) ? new Dictionary<string, object>((IDictionary<string, object>)d) : new Dictionary<string, object>();
                foreach (var k in new[] { "serial", "name", "room", "model", "firmware", "key", "eui", "hk", "stored" }) merged[k] = J.Get(a, k);
                merged["desk"] = d != null;
                merged["thread"] = NanoleafAccount.IsThread(a);
                if (NanoleafAccount.IsThread(a)) merged["scenes"] = true;
                list.Add(merged);
            }
            var mine = new HashSet<string>(account.Select(a => J.S(a, "serial")));
            list.AddRange(desk.Where(d => !mine.Contains(J.S(d, "serial"))).Select(d => With(d, "desk", true)));
            knownFrom = account; knownDesk = desk;
            return known = list.Select(Placed).ToArray();
        }
    }

    static bool ByThread(object d) { return J.B(d, "thread"); }
    object KnownBy(string serial) { return Known().FirstOrDefault(d => J.S(d, "serial") == serial); }

    // ---------- Thread lights, straight from this PC ----------

    readonly Dictionary<string, LtpduPlace> places = NanoleafAccount.Places();
    readonly Dictionary<string, LtpduLight> links = new Dictionary<string, LtpduLight>();
    DateTime lookedAt;
    int looking, misses;
    public static Func<LtpduPlace[]> Look = () => LtpduFinder.Find();
    bool Found(string serial) { lock (places) return places.ContainsKey(serial); }
    bool Quiet(object d) { lock (appLights) return LightOf(J.S(d, "serial")).Problem == "Not answering"; }

    static string Plain(string s) { return new string((s ?? "").Where(char.IsLetterOrDigit).ToArray()).ToLowerInvariant(); }

    // Which announced light is which: by its Thread address, its HomeKit id, its serial number, then its name.
    public static LtpduPlace Match(object d, LtpduPlace[] found)
    {
        string eui = Plain(J.S(d, "eui")), hk = Plain(J.S(d, "hk")), serial = Plain(J.S(d, "serial")), name = Plain(J.S(d, "name"));
        Func<LtpduPlace, string, bool> says = (p, v) => v.Length >= 6 && p.Txt.Values.Any(t => Plain(t) == v);
        return found.FirstOrDefault(p => says(p, eui) || eui.Length == 16 && Plain(p.Host).StartsWith(eui)) ?? found.FirstOrDefault(p => says(p, hk)) ?? found.FirstOrDefault(p => says(p, serial) || serial.Length >= 6 && Plain(p.Name).Contains(serial))
            ?? (name != "" && found.Count(p => Plain(p.Name) == name) == 1 ? found.First(p => Plain(p.Name) == name) : null);
    }

    void LookForThread()
    {
        if (Interlocked.Exchange(ref looking, 1) == 1) return;
        try
        {
            lookedAt = DateTime.Now;
            var found = Look();
            int hit = 0;
            bool any = false;
            foreach (var d in Known().Where(ByThread))
            {
                var p = Match(d, found);
                if (p == null || p.At.Count == 0 || p.Port == 0) continue;
                hit++;
                var serial = J.S(d, "serial");
                bool moved;
                lock (places) { LtpduPlace was; moved = !places.TryGetValue(serial, out was) || was.Port != p.Port || !was.At[0].Equals(p.At[0]); places[serial] = p; }
                if (moved) { any = true; Unlink(serial); lock (appLights) LightOf(serial).NextAt = DateTime.MinValue; }
            }
            if (any) lock (places) NanoleafAccount.KeepPlaces(places);
            bool absent = Known().Where(ByThread).Any(d => !Found(J.S(d, "serial")));
            misses = absent ? misses + 1 : 0;
            if (hit != lastHit) { lastHit = hit; Log.Write("nanoleaf thread: " + found.Length + " lights announced by a hub, " + hit + " of them in the account (" + string.Join(", ", found.Select(p => (p.Txt.ContainsKey("md") ? p.Txt["md"] : "?") + " port " + p.Port + ", " + p.At.Count + " addresses, says " + string.Join(" ", p.Txt.Keys))) + ")"); }
        }
        catch (Exception e) { Log.Write("nanoleaf thread: " + e.Message); }
        finally { looking = 0; }
    }
    int lastHit = -1;

    // Asked for with a tap: looks on the network now and tries every Thread light, and says which answer.
    object CheckThread()
    {
        if (!NanoleafAccount.On) throw new InvalidOperationException("Sign in to your Nanoleaf account in Connections first.");
        for (int i = 0; i < 100 && looking == 1; i++) Thread.Sleep(100); // a search already going is let finish
        LookForThread();
        misses = 0;
        var all = Known().Where(ByThread).ToArray();
        var said = all.Select(d => Task.Run(() =>
        {
            var serial = J.S(d, "serial");
            string problem = "";
            if (Quiet(d)) Unlink(serial); // an old session is not trusted
            try { ReadThread(d); } catch (Exception e) { problem = ThreadProblem(e); }
            lock (appLights)
            {
                var l = LightOf(serial);
                if (problem == "") l.NextAt = DateTime.MinValue;
                else if (appRunning && l.Answered && !l.ByThread && l.Problem == "") problem = "Not over Thread, but it works through Nanoleaf Desktop";
            }
            return (object)J.O("name", J.S(d, "name"), "room", J.S(d, "room"), "problem", problem);
        })).ToArray().Select(t => t.Result).ToArray();
        Log.Write("nanoleaf thread: checked, " + said.Count(x => J.S(x, "problem") == "") + " of " + said.Length + " answer");
        Want();
        return J.O("lights", said);
    }

    void Unlink(string serial)
    {
        LtpduLight l;
        lock (links) { if (!links.TryGetValue(serial, out l)) return; links.Remove(serial); }
        ThreadPool.QueueUserWorkItem(_ => l.Close());
    }
    void UnlinkAll() { string[] all; lock (links) all = links.Keys.ToArray(); foreach (var s in all) Unlink(s); }

    class NotThere : Exception { public NotThere(string m) : base(m) { } }

    LtpduLight LinkTo(object d)
    {
        var serial = J.S(d, "serial");
        var key = LtpduWire.KeyBytes(J.S(d, "key"));
        if (key.Length == 0) throw new NotThere("Nanoleaf has no key for it. Set it up again in the Nanoleaf app");
        LtpduPlace p;
        lock (places) places.TryGetValue(serial, out p);
        if (p == null) throw new NotThere("Not found through a Thread hub. Check that it has power");
        if (p.Port == 12566) throw new NotThere("Its newer firmware can't be controlled directly yet");
        lock (links)
        {
            LtpduLight l;
            if (!links.TryGetValue(serial, out l)) links[serial] = l = new LtpduLight(new IPEndPoint(p.At[0], p.Port), key);
            return l;
        }
    }

    static string ThreadProblem(Exception e)
    {
        return e is NotThere ? e.Message : e is UnauthorizedAccessException ? "It did not accept its key. Sync the account, or set it up again in the Nanoleaf app" : e is TimeoutException || e is System.Net.Sockets.SocketException ? "Not answering" : "It answered in a way this app does not know";
    }

    // The scenes on a light: the account's own, then the ones it comes with.
    static object[] StoredScenes(object d)
    {
        var model = J.S(d, "model");
        var own = J.A(d, "stored").ToList();
        var built = model == "NL62" ? new object[] { 244, "Cyberpunk 2077", 245, "VALORANT", 246, "Assassin's Creed", 247, "Dark Night", 248, "The Joker", 249, "Attack on Titan", 250, "Northern Lights", 251, "Secretlab Signature", 252, "Cloud9", 253, "Team Liquid" }
            : model.StartsWith("SQUB") ? new object[] { 248, "Modern", 249, "Casual", 251, "Northern Lights", 253, "Date Night", 254, "Starlight" }
            : new object[] { 251, "Northern Lights", 252, "Blaze", 253, "Date Night", 254, "Starlight" };
        for (int i = 0; i < built.Length; i += 2) { var n = (int)built[i]; if (!own.Any(s => (int)J.N(s, "id") == n)) own.Add(J.O("id", n, "name", built[i + 1])); }
        return own.ToArray();
    }

    Dictionary<string, object> ReadThread(object d)
    {
        var link = LinkTo(d);
        var f = link.Read();
        var playing = (int)f["sceneId"];
        var s = playing == 0 || playing == 255 ? null : StoredScenes(d).FirstOrDefault(x => (int)J.N(x, "id") == playing);
        f["scene"] = J.S(s, "name");
        return f;
    }

    // Changes the Thread lights among these, all at once; the rest come back for Nanoleaf Desktop.
    object[] SetThread(object[] chosen, bool strict, Action<object, LtpduLight> change, Func<object, Dictionary<string, object>> shows)
    {
        var mine = chosen.Where(ByThread).ToArray();
        if (mine.Length == 0) return chosen;
        if (mine.Any(d => { return !Found(J.S(d, "serial")); }) && (DateTime.Now - lookedAt).TotalSeconds > 60) LookForThread();
        // One known not to answer is left alone when others were chosen too, so it holds nothing up.
        var tries = mine.Where(d => { lock (appLights) { AppLight l; return mine.Length == 1 || !appLights.TryGetValue(J.S(d, "serial"), out l) || l.Problem == ""; } }).ToArray();
        var why = new System.Collections.Concurrent.ConcurrentDictionary<string, string>();
        Task.WaitAll(tries.Select(d => Task.Run(() =>
        {
            var serial = J.S(d, "serial");
            try
            {
                change(d, LinkTo(d));
                var c = shows(d);
                lock (appLights)
                {
                    var l = LightOf(serial);
                    var f = l.Fixture == null ? new Dictionary<string, object>() : new Dictionary<string, object>(l.Fixture);
                    foreach (var k in c) f[k.Key] = k.Value;
                    l.Fixture = f; l.Problem = ""; l.Answered = true; l.ByThread = true; l.NextAt = DateTime.Now.AddSeconds(1.5);
                }
            }
            catch (Exception e) { why[serial] = ThreadProblem(e); }
        })).ToArray());
        var left = mine.Where(d => why.ContainsKey(J.S(d, "serial")) || !tries.Contains(d)).ToArray();
        var rest = chosen.Where(d => !ByThread(d)).Concat(left.Where(d => appRunning && J.B(d, "desk"))).ToArray();
        if (strict && rest.Length == 0 && left.Length == mine.Length)
        {
            string reason;
            if (!why.TryGetValue(J.S(left[0], "serial"), out reason)) lock (appLights) reason = LightOf(J.S(left[0], "serial")).Problem;
            throw new InvalidOperationException(J.S(left[0], "name") + ": " + reason + ".");
        }
        return rest;
    }

    // ---------- Keeping the account's side up to date, only while something on a screen shows the lights ----------

    int accountWork;
    void TendAccount()
    {
        if (!NanoleafAccount.On || !Wanted) return;
        // Every 5 minutes; a doubtful or failed answer is asked again after one.
        if ((DateTime.Now - NanoleafAccount.TriedAt).TotalSeconds > (NanoleafAccount.Problem == "" ? 300 : NanoleafAccount.Problem == "Sign in again" ? 3600 : 60) && Interlocked.Exchange(ref accountWork, 1) == 0)
            ThreadPool.QueueUserWorkItem(_ => { try { SyncAccount(); } finally { accountWork = 0; } });
        var threads = Known().Where(ByThread).ToArray();
        if (threads.Length == 0) return;
        bool missing = threads.Any(d => { lock (places) if (!places.ContainsKey(J.S(d, "serial"))) return true; return Quiet(d); });
        // Looked for less and less often, up to every 3 minutes.
        if (missing && looking == 0 && (DateTime.Now - lookedAt).TotalSeconds > Math.Min(180, 30 * Math.Pow(2, Math.Min(5, misses)))) ThreadPool.QueueUserWorkItem(_ => LookForThread());
    }

    void SyncAccount()
    {
        if (NanoleafAccount.Sync())
        {
            // A light with a new key starts a new session.
            UnlinkAll();
            lock (appLights) foreach (var l in appLights.Values) if (l.Problem != "") l.NextAt = DateTime.MinValue;
        }
        if (NanoleafAccount.On) TakePanels();
        Refresh();
    }

    // Shapes, Elements, Lines and the like answer on Wi-Fi with the key the account holds, so they need no pairing here.
    void TakePanels()
    {
        foreach (var d in NanoleafAccount.Devices.Where(NanoleafAccount.IsPanel))
        {
            string serial = J.S(d, "serial"), ip = J.S(d, "ip"), key = J.S(d, "panelKey");
            IPAddress address;
            if (key == "" || NanoleafAccount.Removed(serial) || !IPAddress.TryParse(ip, out address) || !Home(address) || Saved.Any(s => J.S(s, "serial") == serial || J.S(s, "ip") == ip)) continue;
            var fresh = J.O("id", Guid.NewGuid().ToString("N").Substring(0, 8), "ip", ip, "token", key, "name", J.S(d, "name"), "room", "", "serial", serial, "account", true);
            try { if (J.S(J.Parse(Web.Send("GET", Base(fresh), null, "application/json", null, 2500)), "serialNo") != serial) continue; }
            catch (Exception) { continue; }
            lock (gate) if (NanoleafAccount.On && !Saved.Any(s => J.S(s, "serial") == serial)) Save(Saved.Concat(new object[] { fresh }));
            Log.Write("nanoleaf account: added a panel light");
        }
    }

    // Only an address on a home network: a key never goes out to the internet.
    static bool Home(IPAddress a)
    {
        var b = a.GetAddressBytes();
        return b.Length == 4 && (b[0] == 10 || b[0] == 192 && b[1] == 168 || b[0] == 172 && b[1] >= 16 && b[1] < 32);
    }

    void SignedIn()
    {
        NanoleafAccount.TriedAt = DateTime.Now;
        SyncAccount();
        lookedAt = DateTime.MinValue; misses = 0;
        Want();
        ReadApp(); // starts the watcher when nothing had yet
    }

    object AccountDo(string action, object a)
    {
        switch (action)
        {
            case "accountSignIn": NanoleafAccount.SignIn(J.S(a, "email"), J.S(a, "password")); SignedIn(); return AccountState();
            case "accountWith": NanoleafAccount.SignInWith(J.S(a, "provider"), SignedIn); Refresh(); return null;
            case "accountSync": lookedAt = DateTime.MinValue; misses = 0; Want(); SyncAccount(); return AccountState();
            case "accountThread": return CheckThread();
            case "accountSignOut":
                NanoleafAccount.SignOut();
                lock (gate) if (Saved.Any(s => J.B(s, "account"))) Save(Saved.Where(s => !J.B(s, "account")));
                UnlinkAll();
                lock (places) places.Clear();
                lock (appLights) appLights.Clear();
                lastHit = -1;
                Refresh();
                return null;
        }
        throw new ArgumentException("Unknown action: " + action);
    }

    object AccountState()
    {
        if (!NanoleafAccount.On) return J.O("on", false, "opening", NanoleafAccount.Opening, "problem", NanoleafAccount.Problem);
        var all = NanoleafAccount.Devices;
        var wifi = Saved.Select(s => J.S(s, "serial")).ToArray();
        // Wi-Fi strips and bulbs whose account entry has no key this app can use still pair the usual way.
        var unpaired = all.Where(d => !NanoleafAccount.IsThread(d) && !J.S(d, "model").StartsWith("NL82") && !wifi.Contains(J.S(d, "serial"))).Select(d => (object)J.S(d, "name")).ToArray();
        int threads = all.Count(NanoleafAccount.IsThread), up;
        lock (appLights) up = all.Where(NanoleafAccount.IsThread).Count(d => { AppLight l; return appLights.TryGetValue(J.S(d, "serial"), out l) && l.ByThread && l.Answered && l.Problem == ""; });
        return J.O("on", true, "opening", false, "busy", NanoleafAccount.Busy, "problem", NanoleafAccount.Problem, "synced", NanoleafAccount.SyncedAt, "lights", all.Length, "rooms", all.Select(d => J.S(d, "room")).Distinct().Count(),
            "thread", threads, "threadUp", up, "unpaired", unpaired);
    }
}
