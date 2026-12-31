using System;
using System.Collections.Concurrent;
using System.Collections.Generic;
using System.IO;
using System.IO.Pipes;
using System.Linq;
using System.Net.WebSockets;
using System.Text;
using System.Threading;

// ---------- YouTube Music Desktop App ----------

class YtmService : Service
{
    const string Api = "http://localhost:9863/api/v1", Space = "/api/v1/realtime";
    readonly object sending = new object(), swapLock = new object();
    DateTime sentAt;
    readonly string recentFile = Path.Combine(Store.Dir, "recent.json");
    List<object> recent;
    object[] playlists = new object[0];
    DateTime playlistsAt, retryAt;
    string lastFailure = "closed";
    ClientWebSocket socket;
    volatile object state;
    DateTime stateAt, shownAt;
    double shownSecond = -1; // the whole second of the song last put in the view (see Read)
    volatile string code = "";

    public YtmService() : base("ytm", 1000) { YtmWeb.Changed += Refresh; }

    static string Token { get { return Store.Secret("ytmToken"); } }

    static object Call(string method, string path, object body = null, int timeout = 5000)
    {
        return J.Parse(Web.Send(method, Api + path, body == null ? null : J.Text(body), "application/json", Token == "" ? null : Token, timeout));
    }

    void Connect()
    {
        var ws = new ClientWebSocket();
        try
        {
            state = Call("GET", "/state");
            stateAt = DateTime.UtcNow;
            if (!ws.ConnectAsync(new Uri("ws://localhost:9863/socket.io/?EIO=4&transport=websocket"), CancellationToken.None).Wait(5000)) throw new TimeoutException();
        }
        catch (Exception) { ws.Dispose(); throw; }
        socket = ws;
        new Thread(() =>
        {
            try { Listen(ws); } catch (Exception) { }
            if (socket == ws) socket = null;
            ws.Dispose();
        }) { IsBackground = true, Name = "ytm-reader" }.Start();
    }

    static void Send(ClientWebSocket ws, string text)
    {
        ws.SendAsync(new ArraySegment<byte>(Encoding.UTF8.GetBytes(text)), WebSocketMessageType.Text, true, CancellationToken.None).Wait(5000);
    }

    // Socket.IO framing: "0" open, "2" ping, "3" pong, "40" join, "42" event, "41"/"44" refused.
    void Listen(ClientWebSocket ws)
    {
        var buffer = new ArraySegment<byte>(new byte[65536]);
        while (ws.State == WebSocketState.Open)
        {
            using (var m = new MemoryStream())
            {
                WebSocketReceiveResult r;
                do { r = ws.ReceiveAsync(buffer, CancellationToken.None).Result; m.Write(buffer.Array, 0, r.Count); } while (!r.EndOfMessage);
                if (r.MessageType == WebSocketMessageType.Close) return;
                var text = Encoding.UTF8.GetString(m.ToArray());
                if (text.StartsWith("0")) Send(ws, "40" + Space + "," + J.Text(J.O("token", Token)));
                else if (text == "2") Send(ws, "3");
                else if (text.StartsWith("41") || text.StartsWith("44")) return;
                else if (text.StartsWith("42" + Space + ","))
                {
                    var e = J.Parse(text.Substring(3 + Space.Length));
                    // Passed on straight away rather than at the next check.
                    if (J.S(e, "0") == "state-update" && !YtmWeb.On) { state = J.Get(e, "1"); stateAt = DateTime.UtcNow; Refresh(); }
                }
            }
        }
    }

    static string Art(object o, int size)
    {
        var best = J.A(o, "thumbnails").OrderByDescending(t => J.N(t, "width")).FirstOrDefault();
        return System.Text.RegularExpressions.Regex.Replace(J.S(best, "url"), @"=w\d+-h\d+", "=w" + size + "-h" + size);
    }

    protected override object Read()
    {
        var view = View();
        if (YtmWeb.On) view["own"] = YtmWeb.View(); // our own player (YtmWeb.cs) rather than the Desktop App
        return view;
    }

    Dictionary<string, object> View()
    {
        if (YtmWeb.On)
        {
            state = YtmWeb.State(); stateAt = DateTime.UtcNow;
        }
        else if (code != "") return J.O("status", "pairing", "code", code);
        else if (Token == "") return J.O("status", "setup");
        else if (socket == null)
        {
            // Between tries it keeps saying what the last try found (a refused key stays "setup" rather than flashing "closed").
            if (DateTime.Now < retryAt) return J.O("status", lastFailure);
            retryAt = DateTime.Now.AddSeconds(6);
            try { Connect(); }
            catch (HttpFail e) { lastFailure = e.Status == 401 ? "setup" : "closed"; return J.O("status", lastFailure); }
            catch (Exception) { lastFailure = "closed"; return J.O("status", lastFailure); }
        }

        var v = J.Get(state, "video");
        var p = J.Get(state, "player");
        if (v == null) return J.O("status", "connected", "title", "");
        Remember(v);
        var q = J.Get(p, "queue");
        int first = (int)J.N(q, "selectedItemIndex") + 1;
        var next = J.A(q, "items").Concat(J.A(q, "automixItems")).Skip(first).Take(20)
            .Select((t, i) => J.O("index", first + i, "title", J.S(t, "title"), "artist", J.S(t, "author"), "art", Art(t, 120))).ToArray();
        double playing = J.N(p, "trackState");
        // YouTube Music reports progress in fractions of a second several times a second. Whole seconds are all any screen
        // shows (the time counts up once a second), and each change of this view sends every screen the whole state and
        // redraws every tile, so the view changes at most once a second; "at" is when that second was read.
        double second = Math.Floor(J.N(p, "videoProgress"));
        if (second != shownSecond) { shownSecond = second; shownAt = stateAt; }

        // A song and its music video are two versions of one queue entry.
        var id = J.S(v, "id");
        var entry = J.A(q, "items").ElementAtOrDefault(first - 1);
        var other = new[] { entry }.Concat(J.A(entry, "counterparts")).FirstOrDefault(x => J.S(x, "videoId") != "" && J.S(x, "videoId") != id);
        bool isVideo = J.S(v, "videoType") == "1";
        bool paired = J.A(entry, "counterparts").Any(x => J.S(x, "videoId") == id) || J.S(entry, "videoId") == id;
        return J.O("status", "connected", "title", J.S(v, "title"), "artist", J.S(v, "author"), "art", Art(v, 600),
            "playing", playing == 1 || playing == 2, "position", second, "length", J.N(v, "durationSeconds"),
            "liked", J.N(v, "likeStatus") == 2, "disliked", J.Get(v, "likeStatus") != null && J.N(v, "likeStatus") == 0, "id", id, "volume", J.N(p, "volume"), "muted", J.B(p, "muted"),
            "video", isVideo ? id : paired ? J.S(other, "videoId") : "", "isVideo", isVideo, "videoLength", J.S(other, "duration"),
            "other", paired ? J.S(other, "videoId") : "",
            "at", (shownAt - new DateTime(1970, 1, 1)).TotalMilliseconds, "shuffle", J.B(q, "shuffleEnabled"), "repeat", J.N(q, "repeatMode"), "queue", next);
    }

    void Remember(object v)
    {
        if (recent == null)
        {
            try { recent = ((object[])J.Parse(File.ReadAllText(recentFile))).ToList(); }
            catch (Exception) { recent = new List<object>(); }
        }
        var id = J.S(v, "id");
        if (id == "" || recent.Count > 0 && J.S(recent[0], "id") == id && J.S(recent[0], "title") == J.S(v, "title")) return;
        var list = recent.Where(r => J.S(r, "id") != id).ToList();
        list.Insert(0, J.O("id", id, "title", J.S(v, "title"), "artist", J.S(v, "author"), "art", Art(v, 120)));
        recent = list.Take(60).ToList();
        File.WriteAllText(recentFile, J.Text(recent));
    }

    void Command(string name, object data = null)
    {
        var body = J.O("command", name);
        if (data != null) body["data"] = data;
        // The app accepts two commands per second: wait only when the last one was very recent.
        lock (sending)
        {
            var wait = 510 - (int)(DateTime.UtcNow - sentAt).TotalMilliseconds;
            if (wait > 0) Thread.Sleep(wait);
            Call("POST", "/command", body);
            sentAt = DateTime.UtcNow;
        }
    }

    // Song to music video and back inside YouTube Music, so the sound never leaves it: play the other version of the
    // current queue entry (same queue) and carry on from the same moment of the song. Versions of the same length line up
    // as they are. A longer video usually has an intro, so the moment moves by the difference ("synced"); if that lands
    // outside the other version, it starts from the top ("start"). Returns which it was, for the tile to say.
    string SwapVersion(string target)
    {
        // One at a time: two screens asking for the same song's video both land here, and the second finds it done.
        lock (swapLock)
        {
            var s = state;
            var v = J.Get(s, "video");
            var p = J.Get(s, "player");
            var q = J.Get(p, "queue");
            var entry = J.A(q, "items").ElementAtOrDefault((int)J.N(q, "selectedItemIndex"));
            if (target == "" || v == null || target == J.S(v, "id")) return "";
            var other = new[] { entry }.Concat(J.A(entry, "counterparts")).FirstOrDefault(x => J.S(x, "videoId") == target);
            if (other == null) throw new InvalidOperationException("That is not a version of this song.");
            double track = J.N(p, "trackState");
            bool playing = track == 1 || track == 2;
            double at = J.N(p, "videoProgress") + (track == 1 ? (DateTime.UtcNow - stateAt).TotalSeconds : 0);
            double from = J.N(v, "durationSeconds"), to = Seconds(J.S(other, "duration"));
            var mode = Line(ref at, from, to);
            // Only changeVideo (a fresh "watch") makes YouTube Music play a given version: tried live, it is instant and keeps
            // the moment, but YouTube Music rebuilds the queue from there. Playing a queue entry (queueAdd + playQueueIndex)
            // keeps the queue but follows YouTube Music's own Song/Video mode, so it cannot switch.
            // So the queue that was coming up is noted first and put back afterwards (RestoreQueue).
            int sel = (int)J.N(q, "selectedItemIndex");
            // Its autoplay picks (automixItems, as for a single song) count too: they are what plays next.
            var upcoming = J.A(q, "items").Concat(J.A(q, "automixItems")).Skip(sel + 1).Select(x => J.S(x, "videoId")).Where(x => x != "").Take(50).ToList();
            var data = J.O("videoId", target);
            if (J.S(s, "playlistId") != "") data["playlistId"] = J.S(s, "playlistId");
            int run = Interlocked.Increment(ref restoreRun);
            Command("changeVideo", data);
            Until(() => J.S(J.Get(state, "video"), "id") == target, "YouTube Music did not switch versions.");
            if (at > 2) Command("seekTo", Math.Round(at, 1));
            if (!playing) Command("pause"); // the new version starts by itself: keep a paused song paused
            new Thread(() => RestoreQueue(upcoming, target, run)) { IsBackground = true }.Start();
            return mode;
        }
    }

    // After a swap YouTube Music has made a queue of its own: put what was coming up back straight after the playing song,
    // in order; its own picks follow on after them. (Emptying its queue first does not work: tried live, it refills itself
    // with new songs as it runs low.) Two commands a second, so a long queue takes a while; the music carries on meanwhile.
    // A newer swap, or a different song playing, stops it.
    int restoreRun; // bumped with Interlocked, read between commands
    void RestoreQueue(List<string> upcoming, string playing, int run)
    {
        Func<bool> current = () => run == restoreRun && J.S(J.Get(state, "video"), "id") == playing;
        Func<object[]> items = () => J.A(J.Get(state, "player.queue"), "items");
        try
        {
            Thread.Sleep(1500); // let YouTube Music finish building its own queue
            for (int i = 0; i < upcoming.Count; i++)
            {
                if (!current()) return;
                var list = items();
                int count = list.Length, sel = (int)J.N(J.Get(state, "player.queue"), "selectedItemIndex");
                // Sometimes YouTube Music rebuilds the same queue (seen live): a song already in its place is not added twice.
                if (J.S(list.ElementAtOrDefault(sel + 1 + i), "videoId") == upcoming[i]) continue;
                Command("queueAdd", J.O("videoId", upcoming[i], "index", Math.Min(count, sel + 1 + i)));
                Until(() => items().Length > count, "YouTube Music did not add a song to the queue.");
            }
            Log.Write("ytm: queue put back after a song/video swap (" + upcoming.Count + " songs)");
        }
        catch (Exception e) { Log.Write("ytm: queue not fully put back after a swap: " + e.Message); }
    }

    // Waits up to 8 s for YouTube Music to report a change.
    void Until(Func<bool> done, string failed)
    {
        var until = DateTime.UtcNow.AddSeconds(8);
        while (!done())
        {
            if (DateTime.UtcNow > until) throw new InvalidOperationException(failed);
            Thread.Sleep(100);
        }
    }

    // "3:45" or "1:02:03" as seconds; 0 if it is neither.
    static double Seconds(string text)
    {
        double total = 0, part;
        foreach (var bit in text.Split(':'))
        {
            if (!double.TryParse(bit, System.Globalization.NumberStyles.None, System.Globalization.CultureInfo.InvariantCulture, out part)) return 0;
            total = total * 60 + part;
        }
        return total;
    }

    public override bool OnlyAsks(string action) { return action == "page" || action == "playlists" || action == "recent"; }

    // The same buttons, on our own player.
    object Own(string action, object a)
    {
        switch (action)
        {
            case "page": return YtmWeb.Page(J.S(a, "kind"), a);
            case "playSong": action = "play"; break;
            case "playPlaylist": action = "play"; a = J.O("list", J.S(a, "id")); break;
            case "playlists":
                return J.A(YtmWeb.Page("browse", J.O("id", "FEmusic_liked_playlists")), "sections").SelectMany(s => J.A(s, "items"))
                    .Where(p => J.S(p, "open.id").StartsWith("VL")).Select(p => J.O("id", J.S(p, "open.id").Substring(2), "title", J.S(p, "title"))).ToArray();
            case "version":
                YtmWeb.Do("swap", J.O("id", J.S(a, "id"))); // YouTube Music keeps the place, openings and all
                return "";
        }
        YtmWeb.Do(action, a);
        return null;
    }

    // Where a song's other version should carry on from, so the two line up. "same", "synced" (moved by the difference in
    // length) or "start" (from the top).
    internal static string Line(ref double at, double from, double to)
    {
        // In the first seconds (a new song, say) the other version simply starts from its own beginning, intro and all.
        if (at < 5) { at = 0; return "same"; }
        // YouTube Music's lengths are a second or two out either way (seen live: 183 s and "3:04" for one video).
        if (from <= 0 || to <= 0 || Math.Abs(to - from) <= 5) return "same";
        // The extra length counts as an intro, whichever way round (into the longer one it adds, out of it it takes away).
        at += to - from;
        if (at >= 0 && at <= to - 3) return "synced";
        at = 0;
        return "start";
    }

    public override object Do(string action, object a)
    {
        switch (action)
        {
            case "ownSignIn": YtmWeb.SignIn(); return null;
            case "ownOn": YtmWeb.Choose(); state = null; { var ws = socket; if (ws != null) ws.Abort(); } Refresh(); return null;
            case "ownWake": if (YtmWeb.On) YtmWeb.Wake(); return null;
            case "ownOff": YtmWeb.Off(); state = null; Refresh(); return null;
            case "ownForget": YtmWeb.Forget(); state = null; Refresh(); return null;
        }
        if (YtmWeb.On && action != "recent" && action != "pair") return Own(action, a);
        switch (action)
        {
            case "pair":
                var app = "xeneon-control-center";
                try { code = J.S(Call("POST", "/auth/requestcode", J.O("appId", app, "appName", "TileDock", "appVersion", "1.0.0")), "code"); }
                catch (HttpFail e)
                {
                    if (e.Body.Contains("AUTHORIZATION_DISABLED")) throw new InvalidOperationException("In YouTube Music, open Settings > Integrations and turn on \"Enable companion authorization\", then try again.");
                    throw;
                }
                catch (System.Net.WebException) { throw new InvalidOperationException("YouTube Music Desktop App is closed, or its companion server is off."); }
                Refresh();
                try { Store.SetSecret("ytmToken", J.S(Call("POST", "/auth/request", J.O("appId", app, "code", code), 45000), "token")); }
                catch (HttpFail) { throw new InvalidOperationException("The request was declined or timed out."); }
                finally { code = ""; retryAt = DateTime.MinValue; }
                return null;
            case "toggle": Command("playPause"); return null;
            case "next": Command("next"); return null;
            case "previous": Command("previous"); return null;
            case "like": Command("toggleLike"); return null;
            case "shuffle": Command("shuffle"); return null;
            case "repeat": Command("repeatMode", (int)J.N(a, "value")); return null;
            case "seek": Command("seekTo", J.N(a, "value")); return null;
            case "volume": Command("setVolume", (int)J.N(a, "value")); return null;
            case "queue": Command("playQueueIndex", (int)J.N(a, "value")); return null;
            case "playSong": Command("changeVideo", J.O("videoId", J.S(a, "id"))); return null;
            case "playPlaylist": Command("changeVideo", J.O("playlistId", J.S(a, "id"))); return null;
            case "version": return SwapVersion(J.S(a, "id"));
            case "recent": return recent == null ? new object[0] : recent.ToArray();
            case "playlists":
                // Shared only while a song is loaded, and at most every 30 seconds.
                if ((DateTime.Now - playlistsAt).TotalSeconds > 31)
                {
                    playlistsAt = DateTime.Now;
                    try { var list = Call("GET", "/playlists", null, 15000) as object[]; if (list != null && list.Length > 0) playlists = list; }
                    catch (HttpFail) { }
                }
                return playlists;
        }
        return base.Do(action, a);
    }
}

// ---------- Opening the apps the tiles depend on ----------

// Each tile that needs another program shows "Open <app>" while that program is closed. Only the programs listed here can
// be opened, each from its Start-menu shortcut, its usual install folder or its Store package: never a path sent by a screen.
class AppsService : Service
{
    class Known
    {
        public string Id, Name, Shortcut, Exe, Args, Package;
        public string[] Processes;
    }

    static readonly Known[] known = {
        new Known { Id = "ytm", Name = "YouTube Music Desktop App", Shortcut = "YouTube Music Desktop App", Processes = new[] { "youtube-music-desktop-app", "YouTube Music Desktop App" },
            Exe = @"%LOCALAPPDATA%\youtube_music_desktop_app\youtube-music-desktop-app.exe" },
        new Known { Id = "discord", Name = "Discord", Shortcut = "Discord", Processes = new[] { "Discord" },
            Exe = @"%LOCALAPPDATA%\Discord\Update.exe", Args = "--processStart Discord.exe" },
        new Known { Id = "spotify", Name = "Spotify", Shortcut = "Spotify", Processes = new[] { "Spotify" },
            Exe = @"%APPDATA%\Spotify\Spotify.exe", Package = "SpotifyAB.SpotifyMusic_zpdnekdrzrea0!Spotify" },
        new Known { Id = "gg", Name = "SteelSeries GG", Shortcut = "SteelSeries GG", Processes = new[] { "SteelSeriesGG" },
            Exe = @"%ProgramFiles%\SteelSeries\GG\SteelSeriesGG.exe" },
        new Known { Id = "proton", Name = "Proton VPN", Shortcut = "Proton VPN", Processes = new[] { "ProtonVPN.Client", "ProtonVPN" },
            Exe = @"%ProgramFiles%\Proton\VPN\ProtonVPN.Launcher.exe" },
        new Known { Id = "nord", Name = "NordVPN", Shortcut = "NordVPN", Processes = new[] { "NordVPN" },
            Exe = @"%ProgramFiles%\NordVPN\NordVPN.exe" },
        new Known { Id = "nanoleaf", Name = "Nanoleaf Desktop", Shortcut = "Nanoleaf Desktop", Processes = new[] { "Nanoleaf Desktop" },
            Exe = @"%ProgramFiles%\Nanoleaf Desktop\Nanoleaf Desktop.exe" },
        new Known { Id = "nvidia", Name = "NVIDIA App", Shortcut = "NVIDIA App", Processes = new[] { "NVIDIA App" },
            Exe = @"%ProgramFiles%\NVIDIA Corporation\NVIDIA App\CEF\NVIDIA App.exe" },
        new Known { Id = "phonelink", Name = "Phone Link", Processes = new[] { "PhoneExperienceHost" }, Package = "Microsoft.YourPhone_8wekyb3d8bbwe!App" },
        // Its usual shortcut starts it in its own folder, which OBS needs to find its files.
        new Known { Id = "obs", Name = "OBS Studio", Shortcut = "OBS Studio (64bit)", Processes = new[] { "obs64" },
            Exe = @"%ProgramFiles%\obs-studio\bin\64bit\obs64.exe" },
    };

    readonly Dictionary<string, string> found = new Dictionary<string, string>(); // id: shortcut or program to open, "" if not installed
    DateTime foundAt = DateTime.MinValue;

    public AppsService() : base("apps", 3000) { }

    static string[] StartMenus()
    {
        return new[] { Environment.GetFolderPath(Environment.SpecialFolder.Programs), Environment.GetFolderPath(Environment.SpecialFolder.CommonPrograms) }
            .Where(d => d != "" && Directory.Exists(d)).ToArray();
    }

    static string Shortcut(string name)
    {
        if (string.IsNullOrEmpty(name)) return "";
        foreach (var root in StartMenus())
        {
            try
            {
                var top = Path.Combine(root, name + ".lnk");
                if (File.Exists(top)) return top;
                var deeper = Directory.EnumerateFiles(root, name + ".lnk", SearchOption.AllDirectories).FirstOrDefault();
                if (deeper != null) return deeper;
            }
            catch (Exception) { } // a folder that cannot be read
        }
        return "";
    }

    // What opens each app: its Start-menu shortcut, else its usual program file, else its Store package. Looked up again every few minutes.
    string Target(Known k)
    {
        lock (found)
        {
            if ((DateTime.Now - foundAt).TotalMinutes > 5) { found.Clear(); foundAt = DateTime.Now; }
            string target;
            if (found.TryGetValue(k.Id, out target)) return target;
            target = Shortcut(k.Shortcut);
            if (target == "" && k.Exe != null)
            {
                var exe = Environment.ExpandEnvironmentVariables(k.Exe);
                if (File.Exists(exe)) target = exe;
            }
            if (target == "" && k.Package != null)
            {
                var family = k.Package.Split('!')[0];
                if (Directory.Exists(Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "Packages", family))) target = "package:" + k.Package;
            }
            return found[k.Id] = target;
        }
    }

    protected override object Read()
    {
        var names = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
        foreach (var p in System.Diagnostics.Process.GetProcesses()) using (p) names.Add(p.ProcessName);
        var running = new Dictionary<string, object>();
        var installed = new Dictionary<string, object>();
        foreach (var k in known)
        {
            running[k.Id] = k.Processes.Any(names.Contains);
            installed[k.Id] = Target(k) != "";
            if (k.Id == "ytm" && YtmWeb.On) { running[k.Id] = installed[k.Id] = true; }
        }
        return J.O("running", running, "installed", installed);
    }

    public override object Do(string action, object a)
    {
        if (action != "launch") return base.Do(action, a);
        var id = J.S(a, "app");
        var k = known.FirstOrDefault(x => x.Id == id);
        if (k == null) throw new ArgumentException("That app cannot be opened from here.");
        if (id == "ytm" && YtmWeb.On) { YtmWeb.Wake(); return null; }
        var target = Target(k);
        if (target == "") throw new InvalidOperationException(k.Name + " is not installed on this PC.");
        if (target.StartsWith("package:"))
            System.Diagnostics.Process.Start(new System.Diagnostics.ProcessStartInfo("explorer.exe", "shell:AppsFolder\\" + target.Substring(8)) { UseShellExecute = false });
        else
            System.Diagnostics.Process.Start(new System.Diagnostics.ProcessStartInfo(target, target.EndsWith(".lnk", StringComparison.OrdinalIgnoreCase) ? "" : k.Args ?? "")
                { UseShellExecute = true, WorkingDirectory = Path.GetDirectoryName(target) });
        Log.Write("apps: opened " + k.Name);
        Refresh();
        return null;
    }
}
