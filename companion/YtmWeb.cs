using System;
using System.Collections.Generic;
using System.IO;
using System.Linq;
using System.Text.RegularExpressions;
using System.Threading;
using System.Windows.Forms;

// ---------- YouTube Music without the YouTube Music Desktop App ----------
// The real music.youtube.com in a WebView2 window of this app (the browser part of Windows), with its own profile,
// data\ytmusic-web. The person signs in with their own hands in that window. The player's window is never shown; it is
// asked and answers through WebView2's own messages, so there is no port and no other program can reach it. Only the
// player, queue and pages are read (ytm-page.js); never the profile's cookies, storage or passwords. Nothing about the
// browser is disguised, and adverts are left alone.
// Light by design: it starts with the first press, draws nothing, fetches no pictures and the smallest video, says when
// something changes instead of being asked, and closes after ten quiet minutes or when no YouTube Music tile is left.
static class YtmWeb
{
    const string Home = "https://music.youtube.com/";
    // No graphics process, no pictures, no spare processes: measured at about half of the Desktop App's memory.
    const string Light = " --disable-gpu --in-process-gpu --blink-settings=imagesEnabled=false --renderer-process-limit=1";
    const string Switches = "--autoplay-policy=no-user-gesture-required --disable-features=msEntityExtraction,SpareRendererForSitePerProcess,Translate";
    static readonly string Profile = Path.Combine(Store.Dir, "ytmusic-web"), file = Path.Combine(Store.Dir, "ytmusic-web.json");
    static readonly object job = new object(), telling = new object();
    internal static string Extra = ""; // the test runs it muted
    internal static double QuietMinutes = 10;
    internal static Func<bool> Tile = () => TransportService.LayoutItems().Any(Uses);
    static volatile Host link;
    static Dictionary<string, object> kept;
    static Dictionary<string, object> playing; // the page's last word: signedIn, playlistId, video, player (with its queue)
    static object queue;
    static DateTime at, busy;
    static System.Threading.Timer watch;
    public static volatile bool Waking;
    public static event Action Changed = () => { };

    // { on, skip, speed, speaker, song }: whether it is chosen, skip disliked songs, the speed, and what to carry on with after a rest.
    static Dictionary<string, object> Kept
    {
        get
        {
            if (kept == null) try { kept = (Dictionary<string, object>)J.Parse(File.ReadAllText(file)); } catch (Exception) { kept = J.O(); }
            return kept;
        }
    }
    static void Keep(string key, object value) { lock (telling) { Kept[key] = value; File.WriteAllText(file, J.Text(Kept)); } }

    // Chosen in Connections: the YouTube Music tiles then use this player.
    public static bool On { get { return J.B(Kept, "on"); } }
    public static bool Alive { get { var l = link; return l != null && !l.Dead; } }

    // Whether a tile, a bar part or a button on any panel is for YouTube Music.
    internal static bool Uses(object t)
    {
        var type = J.S(t, "type"); var from = J.S(t, "from");
        return type == "media" && (from == "" || from == "ytm") || from == "ytm" || J.S(t, "source") == "ytm" || type == "menu" && J.S(t, "what") == "music" || J.Text(t).Contains("\"ytm.");
    }

    public static void SignIn()
    {
        lock (job)
        {
            Close();
            link = new Host(Profile, Switches + Extra, null, () => { link = null; Changed(); }); // pictures on, so any check Google shows can be read
            Log.Write("youtube music: sign-in window opened");
        }
    }

    public static void Choose() { lock (job) { Close(); Keep("on", true); } }

    // Starts the player if it is resting. Nothing plays until something is pressed.
    public static void Wake()
    {
        busy = DateTime.UtcNow;
        if (Alive) return;
        lock (job)
        {
            if (Alive) return;
            if (!Tile()) throw new InvalidOperationException("Add a YouTube Music tile first.");
            Waking = true; Changed();
            try
            {
                Close(); // the sign-in window holds the same profile
                string script;
                using (var r = new StreamReader(typeof(YtmWeb).Assembly.GetManifestResourceStream("ytm-page.js"))) script = r.ReadToEnd();
                link = new Host(Profile, Switches + Light + Extra, script, null);
                link.Told = Told;
                if (!link.Page.Wait(15000)) throw new InvalidOperationException("YouTube wants an answer in its own window first (cookies or a sign-in). In Settings, Connections, YouTube Music, choose Sign in.");
                link.Js("td.ready");
                var speed = J.N(Kept, "speed");
                if (speed > 0 && speed != 1) link.Js("td.do('speed'," + J.Text(J.O("value", speed)) + ")");
                if (J.S(Kept, "speaker") != "") try { link.Js(Script("do", "speaker", J.O("name", J.S(Kept, "speaker"), "keep", true))); } catch (InvalidOperationException e) { Log.Write("youtube music: " + e.Message); }
                watch = new System.Threading.Timer(x => Watch(), null, 30000, 30000);
                Log.Write("youtube music: player started");
            }
            catch (Exception e) { Log.Write("youtube music: " + e.Message); Close(); throw new InvalidOperationException(e.Message); }
            finally { Waking = false; Changed(); }
        }
    }

    // Once when TileDock starts: the player is made ready without a song in it, so nothing sounds. The tiles show the last
    // song and what was next (kept on disk), and playlists open at once. It rests again after ten quiet minutes.
    public static void Preload()
    {
        if (On && Tile()) try { Wake(); } catch (Exception) { } // Wake has logged why
    }

    // Back to the YouTube Music Desktop App; the sign-in is kept for next time.
    public static void Off() { lock (job) { Close(); Keep("on", false); } }

    // The sign-in stays in the profile for next time.
    static void Close()
    {
        var l = link; link = null;
        if (watch != null) { watch.Dispose(); watch = null; }
        if (l != null) l.Dispose();
        lock (telling) { playing = null; queue = null; }
    }

    public static void Forget()
    {
        lock (job)
        {
            Off();
            Keep("song", null);
            for (int i = 0; i < 10 && Directory.Exists(Profile); i++) try { Directory.Delete(Profile, true); } catch (Exception) { Thread.Sleep(500); }
            if (Directory.Exists(Profile)) throw new InvalidOperationException("Some files are still in use. Try again in a moment.");
            Log.Write("youtube music: signed out and forgotten");
        }
    }

    static bool Loaded { get { return Alive && J.Get(playing, "video") != null; } }
    static bool Sounding { get { var p = playing; return p != null && J.N(p, "player.trackState") != 0; } }

    // Every half minute while it runs: rest after ten quiet minutes, or straight away once no tile is left.
    static void Watch()
    {
        try
        {
            if (Sounding) busy = DateTime.UtcNow;
            bool quiet = (DateTime.UtcNow - busy).TotalMinutes >= QuietMinutes, gone = !Tile();
            if (!quiet && !gone && Alive) return;
            lock (job) if (link != null) { Rest(); Close(); Log.Write("youtube music: player closed, " + (gone ? "no tile uses it" : "nothing playing")); }
            Changed();
        }
        catch (Exception e) { Log.Write("youtube music: " + e.Message); }
    }

    static void Rest()
    {
        var p = playing;
        if (J.S(p, "video.id") != "") Keep("song", J.O("video", J.Get(p, "video"), "playlistId", J.S(p, "playlistId"), "at", Math.Floor(Position(p)), "queue", queue));
    }

    static double Position(object p)
    {
        double rate = J.N(p, "player.rate");
        return J.N(p, "player.videoProgress") + (J.N(p, "player.trackState") == 1 ? (DateTime.UtcNow - at).TotalSeconds * (rate > 0 ? rate : 1) : 0);
    }

    static void Told(object o)
    {
        if (J.S(o, "why") != "") Log.Write("youtube music: " + J.S(o, "why"));
        var now = J.Get(o, "now") as Dictionary<string, object>;
        if (now == null) return;
        bool song, skip, list;
        lock (telling)
        {
            song = J.S(now, "video.id") != "" && J.S(now, "video.id") != J.S(playing, "video.id");
            list = J.Get(o, "queue") != null;
            if (list) queue = J.Get(o, "queue");
            playing = now; at = DateTime.UtcNow;
            skip = J.B(Kept, "skip") && J.Get(now, "video") != null && J.N(now, "video.likeStatus") == 0 && J.N(now, "player.trackState") == 1;
        }
        Tell(false);
        if (song || list) Rest(); // kept on disk, so it carries on after the PC restarts too
        if (skip) new Thread(() => { try { Do("next", null); } catch (Exception) { } }) { IsBackground = true }.Start(); // not on the thread that hears the answer
        Changed();
    }

    // The song on the person's own Discord profile, off unless turned on. Told on a change only, never more than once in 4 s
    // (Discord drops more than 5 in 20 s).
    static string told = ""; static System.Threading.Timer statusTimer;
    static void Tell(bool always)
    {
        var p = playing;
        bool on = J.B(Kept, "status") && Alive && J.N(p, "player.trackState") == 1;
        var said = on ? J.S(p, "video.id") : "";
        if (!always && !J.B(Kept, "status") || said == told) return;
        told = said;
        if (statusTimer != null) statusTimer.Dispose();
        statusTimer = new System.Threading.Timer(x =>
        {
            var v = J.Get(playing, "video"); double start = (DateTime.UtcNow.AddSeconds(-Position(playing)) - new DateTime(1970, 1, 1)).TotalSeconds;
            try
            {
                DiscordService.Activity(!on || v == null ? null : J.O("type", 2, "details", J.S(v, "title"), "state", J.S(v, "author"),
                    "timestamps", J.O("start", Math.Floor(start), "end", Math.Floor(start + J.N(v, "durationSeconds")))));
            }
            catch (Exception e) { Log.Write("youtube music: discord status: " + e.Message); }
        }, null, 4000, Timeout.Infinite);
    }

    // Lyrics with times from lrclib.net, a free library; off unless turned on, as it sends the song and artist name there.
    static object Timed(object a)
    {
        if (J.S(a, "title") == "") return null;
        string said;
        try
        {
            said = Web.Send("GET", "https://lrclib.net/api/get?track_name=" + Uri.EscapeDataString(J.S(a, "title")) + "&artist_name=" + Uri.EscapeDataString(J.S(a, "artist")) +
                (J.N(a, "length") > 0 ? "&duration=" + (int)J.N(a, "length") : ""));
        }
        catch (HttpFail) { return null; } // it does not know the song
        var lines = Lines(J.S(J.Parse(said), "syncedLyrics"));
        return lines.Length == 0 ? null : J.O("text", "", "from", "Source: lrclib.net", "lines", lines);
    }

    // "[01:02.50]Words" for each line, in time order.
    internal static object[] Lines(string text)
    {
        return Regex.Matches(text, @"^\[(\d+):(\d+(?:\.\d+)?)\][ \t]*(.*?)\s*$", RegexOptions.Multiline).Cast<Match>()
            .Select(m => J.O("at", Math.Round(int.Parse(m.Groups[1].Value) * 60 + double.Parse(m.Groups[2].Value, System.Globalization.CultureInfo.InvariantCulture), 2), "text", m.Groups[3].Value)).ToArray();
    }

    // Where to carry on: from the start if the song had ended.
    static double KeptAt(object song) { double at = J.N(song, "at"); return at < J.N(song, "video.durationSeconds") - 1 ? at : 0; }

    // In the shape the Desktop App's own state has, so everything after it is shared. At rest: the song it will carry on with.
    public static object State()
    {
        lock (telling)
        {
            var p = Alive ? playing : null;
            if (p != null && J.Get(p, "video") != null)
            {
                var player = new Dictionary<string, object>((Dictionary<string, object>)p["player"]);
                player["videoProgress"] = Math.Min(Position(p), Math.Max(1, J.N(p, "video.durationSeconds"))); player["queue"] = queue;
                return J.O("video", p["video"], "player", player, "playlistId", J.S(p, "playlistId"), "signedIn", J.B(p, "signedIn"));
            }
            var song = J.Get(Kept, "song");
            return J.Get(song, "video") == null ? J.O() : J.O("video", J.Get(song, "video"), "player", J.O("trackState", 0, "videoProgress", KeptAt(song), "volume", 100, "queue", J.Get(song, "queue")), "playlistId", "");
        }
    }

    public static object View() { return J.O("waking", Waking, "resting", !Alive, "skip", J.B(Kept, "skip"), "timed", J.B(Kept, "timed"), "status", J.B(Kept, "status"), "speed", J.N(Kept, "speed") > 0 ? J.N(Kept, "speed") : 1, "speaker", J.S(Kept, "speaker"), "signedIn", Alive && J.B(playing, "signedIn")); }

    static readonly Regex id = new Regex(@"^[\w-]{2,120}$"), token = new Regex(@"^[\w%=.-]{1,6000}$");
    static readonly string[] pages = { "queue", "speakers", "browse", "next", "search", "suggest", "related", "lyrics", "lists" };

    // Only numbers, checked ids and JSON text reach the page, so nothing from outside ends up in it as script.
    internal static string Script(string call, string action, object a)
    {
        var o = J.O();
        foreach (var k in new[] { "value", "to", "at" }) if (J.Get(a, k) != null) o[k] = J.N(a, k);
        foreach (var k in new[] { "id", "list" }) if (J.S(a, k) != "") { if (!id.IsMatch(J.S(a, k))) throw new ArgumentException("That is not from YouTube Music."); o[k] = J.S(a, k); }
        foreach (var k in new[] { "params", "token" }) if (J.S(a, k) != "") { if (!token.IsMatch(J.S(a, k))) throw new ArgumentException("That is not from YouTube Music."); o[k] = J.S(a, k); }
        foreach (var k in new[] { "down", "end", "search", "keep" }) if (J.B(a, k)) o[k] = true;
        if (J.S(a, "name") != "") o["name"] = J.S(a, "name");
        if (J.S(a, "q") != "") o["q"] = J.S(a, "q").Length > 200 ? J.S(a, "q").Substring(0, 200) : J.S(a, "q");
        return "td." + call + "('" + action + "'," + J.Text(o) + ")";
    }

    public static object Page(string kind, object a)
    {
        if (!pages.Contains(kind)) throw new ArgumentException("There is no such page.");
        var script = Script("page", kind, a);
        if (kind == "queue" && !Loaded && J.Get(Kept, "song.queue") != null) return J.Get(Kept, "song.queue");
        Wake();
        if (kind == "lyrics" && J.B(Kept, "timed")) try { var timed = Timed(a); if (timed != null) return timed; } catch (Exception e) { Log.Write("youtube music: lrclib: " + e.Message); }
        return link.Js(script);
    }

    public static void Do(string action, object a)
    {
        if (action == "set")
        {
            var what = J.S(a, "what");
            if (!new[] { "skip", "timed", "status" }.Contains(what)) throw new ArgumentException("There is no such option.");
            Keep(what, J.B(a, "value"));
            if (what == "status") Tell(true);
            Changed(); return;
        }
        if (action == "speaker")
        {
            Wake(); link.Js(Script("do", "speaker", a)); // one that is not there is refused, and not kept
            Keep("speaker", J.S(a, "name")); Changed(); return;
        }
        if (action == "speed") { a = J.O("value", Math.Max(0.25, Math.Min(2, J.N(a, "value")))); Keep("speed", J.N(a, "value")); if (!Alive) return; }
        var script = Script("do", action, a);
        Wake();
        // Nothing in it yet (just started, or after a rest): it carries on with the song it stopped at. The volume and speed
        // start nothing by themselves.
        if (action != "play" && !Loaded)
        {
            if (action == "volume" || action == "speed") { link.Js(script); return; }
            var song = J.Get(Kept, "song");
            if (J.S(song, "video.id") == "") throw new InvalidOperationException("Pick something to play first.");
            if (action == "move" || action == "remove") throw new InvalidOperationException("Press play first, then change the queue.");
            if (action == "queue")
            {
                var row = J.A(song, "queue.items").ElementAtOrDefault((int)J.N(a, "value"));
                if (row == null) throw new InvalidOperationException("Pick something to play first.");
                link.Js(Script("do", "play", J.O("id", J.S(row, "videoId"), "list", J.S(song, "playlistId")))); return;
            }
            link.Js(Script("do", "play", J.O("id", J.S(song, "video.id"), "list", J.S(song, "playlistId"), "at", KeptAt(song), "kept", true)));
            if (action == "toggle") return;
        }
        Told(J.O("now", link.Js(script)));
    }

    // The window with YouTube Music in it, on a thread of its own. With a script it is the player and never shows;
    // without, it is the sign-in window, and closing it ends it.
    sealed class Host : IDisposable
    {
        public volatile bool Dead;
        public Action<object> Told; // what the page says by itself (ytm-page.js)
        public readonly ManualResetEventSlim Page = new ManualResetEventSlim(); // YouTube Music itself is there, not a question before it
        readonly Dictionary<int, Action<object>> asked = new Dictionary<int, Action<object>>();
        readonly ManualResetEventSlim made = new ManualResetEventSlim();
        readonly Form form;
        ICoreWebView2Controller controller; ICoreWebView2 view; string problem; int last; volatile int browser;

        public Host(string profile, string switches, string script, Action closed)
        {
            if (!WebView2.Available) throw new InvalidOperationException("Microsoft Edge WebView2 Runtime is not installed.");
            var b = StreamsWeb.Centred();
            form = new Form { Text = "YouTube Music sign-in", StartPosition = FormStartPosition.Manual, Bounds = b };
            form.Resize += (s, e) => Fit();
            form.FormClosed += (s, e) => { Dead = true; if (controller != null) controller.Close(); if (closed != null) closed(); Application.ExitThread(); };
            var thread = new Thread(() =>
            {
                try
                {
                    var handle = form.Handle; // made without showing it
                    WebView2.Start(profile, (hr, env) => { if (hr < 0) Fail("WebView2 did not start (0x" + hr.ToString("X8") + ")."); else env.CreateCoreWebView2Controller(handle, new ControllerDone((h, c) => Ready(h, c, script))); }, switches);
                    if (script == null) form.Show();
                    Application.Run();
                }
                catch (Exception e) { Fail(e.Message); }
            }) { IsBackground = true, Name = "youtube music" };
            thread.SetApartmentState(ApartmentState.STA);
            thread.Start();
            if (!made.Wait(15000)) problem = "WebView2 did not start.";
            if (problem != null) { Dispose(); throw new InvalidOperationException(problem); }
        }

        void Fail(string why) { problem = why; Dead = true; made.Set(); }
        void Fit() { if (controller != null) controller.SetBounds(new WvRect { Right = form.ClientSize.Width, Bottom = form.ClientSize.Height }); }

        void Ready(int hr, ICoreWebView2Controller c, string script)
        {
            if (hr < 0) { Fail("The YouTube Music window was not made (0x" + hr.ToString("X8") + ")."); return; }
            long token;
            controller = c; view = c.GetCoreWebView2(); browser = (int)view.GetBrowserProcessId();
            Fit();
            c.SetIsVisible(1); // YouTube Music pauses in a page that says it is hidden
            view.AddProcessFailed(new ProcessFailed(() => Dead = true), out token);
            view.AddPermissionRequested(new PermissionRequested(a => a.SetState(2)), out token); // nothing here needs the microphone, notifications...
            view.AddNewWindowRequested(new NewWindowRequested(a => a.SetHandled(1)), out token);
            if (script != null)
            {
                view.AddWebMessageReceived(new MessageReceived(Heard), out token);
                view.AddScriptToExecuteOnDocumentCreated(script, IntPtr.Zero);
            }
            // Lets the page see and choose the speakers, and nothing else: not the microphone.
            if (script != null) view.CallDevToolsProtocolMethod("Browser.grantPermissions", "{\"origin\":\"https://music.youtube.com\",\"permissions\":[\"speakerSelection\"]}", IntPtr.Zero);
            view.Navigate(Home);
            made.Set();
        }

        void Heard(ICoreWebView2WebMessageReceivedEventArgs a)
        {
            try
            {
                if (!a.GetSource().StartsWith(Home)) return;
                var o = J.Parse(a.GetWebMessageAsJson());
                if (J.Get(o, "n") == null) { Page.Set(); if (Told != null) Told(o); return; }
                Action<object> answer; var n = (int)J.N(o, "n");
                lock (asked) { if (!asked.TryGetValue(n, out answer)) return; asked.Remove(n); }
                answer(o);
            }
            catch (Exception e) { Log.Write("youtube music: " + e.Message); }
        }

        public object Js(string script)
        {
            object said = null; int n;
            var done = new ManualResetEventSlim();
            lock (asked) { n = ++last; asked[n] = o => { said = o; done.Set(); }; }
            form.BeginInvoke((Action)(() => { if (!Dead) view.ExecuteScript("td.answer(" + n + ",()=>" + script + ")", new ScriptDone((hr, json) => { })); }));
            bool ok = done.Wait(20000);
            lock (asked) asked.Remove(n);
            if (!ok) throw new InvalidOperationException("YouTube Music did not answer.");
            if (J.S(said, "error") != "") throw new InvalidOperationException("YouTube Music: " + J.S(said, "error"));
            return J.Get(said, "ok");
        }

        public void Dispose()
        {
            Dead = true;
            try { form.BeginInvoke((Action)form.Close); } catch (InvalidOperationException) { } // already closed
            // WebView2 refuses a second start with other switches while the first still holds the profile.
            if (browser != 0) try { using (var p = System.Diagnostics.Process.GetProcessById(browser)) p.WaitForExit(8000); } catch (ArgumentException) { } // already gone
        }
    }
}
