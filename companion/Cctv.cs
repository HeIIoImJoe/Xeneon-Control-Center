using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.IO;
using System.Linq;
using System.Net;
using System.Text;
using System.Text.RegularExpressions;
using System.Threading;
using System.Xml.Linq;

// ---------- CCTV recorder: its cameras on the camera wall, playing recordings, saving clips, and motion ----------
// The connection itself is in CctvRelay.cs. With no camera open this does nothing at all; only motion pop-ups, which are
// off until chosen, keep one quiet connection to the recorder.

class CctvService : Service
{
    public static CctvService Instance;
    public CctvService() : base("cctv", 2000)
    {
        Instance = this;
        CctvRelay.Login = () => login ?? Load();
        new Thread(Listen) { IsBackground = true, Name = "cctv motion" }.Start();
    }

    // ---------- The sign-in, kept encrypted with the others ----------
    const string Kept = "cctv";
    volatile CctvLogin login;
    string model = "";
    List<object> cams = new List<object>(); // { ch, name, video, sound }
    TimeSpan clockAhead;                    // the recorder's clock against this PC's
    readonly object gate = new object();

    CctvLogin Load()
    {
        lock (gate)
        {
            if (login != null) return login;
            var o = J.Parse(Store.Secret(Kept));
            if (J.S(o, "host") == "") return null;
            model = J.S(o, "model"); cams = J.A(o, "cams").ToList();
            return login = new CctvLogin { Host = J.S(o, "host"), User = J.S(o, "user"), Pass = J.S(o, "pass"), Http = (int)J.N(o, "http"), Rtsp = (int)J.N(o, "rtsp") };
        }
    }
    void Save(CctvLogin l)
    {
        Store.SetSecret(Kept, l == null ? "" : J.Text(J.O("host", l.Host, "user", l.User, "pass", l.Pass, "http", l.Http, "rtsp", l.Rtsp, "model", model, "cams", cams.ToArray())));
    }
    CctvLogin Need() { var l = login ?? Load(); if (l == null) throw new InvalidOperationException("Sign in to your recorder first, under Connections, Cameras."); return l; }

    // Only an address on the home network: the recorder's web page has no protection fit for the internet.
    internal static bool AtHome(string host)
    {
        IPAddress ip;
        if (!Regex.IsMatch(host, @"^\d{1,3}(\.\d{1,3}){3}$") || !IPAddress.TryParse(host, out ip)) return false;
        var b = ip.GetAddressBytes();
        return b[0] == 10 || b[0] == 127 || (b[0] == 172 && b[1] >= 16 && b[1] < 32) || (b[0] == 192 && b[1] == 168);
    }

    object SignIn(object a)
    {
        var typed = Regex.Replace(J.S(a, "host").Trim(), @"^https?://|/.*$", "");
        var at = typed.Split(':');
        int port = 80;
        if (!AtHome(at[0]) || (at.Length > 1 && !int.TryParse(at[1], out port))) throw new ArgumentException("Type the recorder's address on your home network, like 192.168.1.20.");
        var l = new CctvLogin { Host = at[0], Http = port, User = J.S(a, "user").Trim(), Pass = J.S(a, "pass") };
        if (l.User == "" || l.Pass == "") throw new ArgumentException("Type the recorder's user name and password.");
        var before = CctvBox.Refused;
        CctvBox.Refused = "";
        List<object> found; string kind;
        try
        {
            kind = CctvBox.One(CctvBox.Xml(CctvBox.Ask(l, "GET", "ISAPI/System/deviceInfo")), "model");
            found = Look(l);
            try
            {
                foreach (var p in CctvBox.All(CctvBox.Xml(CctvBox.Ask(l, "GET", "ISAPI/Security/adminAccesses")), "AdminAccessProtocol"))
                { int n; if (CctvBox.One(p, "protocol") == "RTSP" && int.TryParse(CctvBox.One(p, "portNo"), out n)) l.Rtsp = n; }
            }
            catch (HttpFail) { } // a view-only user may not ask; 554 is what they all use
        }
        catch (CctvRefused)
        {
            var why = CctvBox.Refused;
            CctvBox.Refused = before;
            throw new InvalidOperationException(why == CctvBox.RefusedText ? "The recorder did not accept that user name or password. It locks after a few wrong tries, so check them before trying again." : why);
        }
        catch (HttpFail) { CctvBox.Refused = before; throw new InvalidOperationException("That address answered, but not like an Annke or Hikvision recorder."); }
        catch (Exception) { CctvBox.Refused = before; throw; }
        if (found.Count == 0) throw new InvalidOperationException("The recorder has no cameras switched on.");
        lock (gate) { login = l; model = kind; cams = found; Save(l); days.Clear(); }
        lock (logging) logs.Clear();
        ((CameraService)Program.Services["cameras"]).Recorder(l.Host, found);
        return J.O("cams", found.Count);
    }

    // Its cameras: the wired ones, then the network ones of a recorder that has those.
    List<object> Look(CctvLogin l)
    {
        var list = new List<object>();
        var clock = CctvBox.One(CctvBox.Xml(CctvBox.Ask(l, "GET", "ISAPI/System/time")), "localTime");
        if (clock.Length >= 19) clockAhead = CctvBox.Time(clock) - DateTime.Now;
        var sound = new HashSet<string>();
        try
        {
            foreach (var c in CctvBox.All(CctvBox.Xml(CctvBox.Ask(l, "GET", "ISAPI/Streaming/channels")), "StreamingChannel"))
            { var x = CctvBox.All(c, "Audio").FirstOrDefault(); if (x != null && CctvBox.One(x, "enabled") == "true") sound.Add(CctvBox.One(c, "id")); }
        }
        catch (HttpFail) { }
        foreach (var c in CctvBox.All(CctvBox.Xml(CctvBox.Ask(l, "GET", "ISAPI/System/Video/inputs/channels")), "VideoInputChannel"))
        {
            int ch;
            if (CctvBox.One(c, "videoInputEnabled") == "false" || !int.TryParse(CctvBox.One(c, "id"), out ch)) continue;
            list.Add(J.O("ch", ch, "name", CctvBox.One(c, "name"), "video", CctvBox.One(c, "resDesc") != "NO VIDEO", "sound", sound.Contains(ch + "01")));
        }
        try
        {
            foreach (var c in CctvBox.All(CctvBox.Xml(CctvBox.Ask(l, "GET", "ISAPI/ContentMgmt/InputProxy/channels")), "InputProxyChannel"))
            {
                int ch;
                if (!int.TryParse(CctvBox.One(c, "id"), out ch) || list.Any(x => (int)J.N(x, "ch") == ch)) continue;
                list.Add(J.O("ch", ch, "name", CctvBox.One(c, "name"), "video", true, "sound", sound.Contains(ch + "01")));
            }
        }
        catch (HttpFail) { }
        return list;
    }

    DateTime lookedAt;
    // Asked when Recordings opens: which cameras have a picture, and the recorder's clock. Once a minute at most.
    object Again()
    {
        var l = Need();
        if ((DateTime.UtcNow - lookedAt).TotalSeconds < 60) return null;
        lookedAt = DateTime.UtcNow;
        var found = Look(l);
        lock (gate) if (found.Count > 0 && J.Text(found) != J.Text(cams)) { cams = found; Save(l); }
        return null;
    }

    void SignOut()
    {
        lock (gate) { login = null; cams = new List<object>(); model = ""; Store.SetSecret(Kept, ""); days.Clear(); }
        lock (logging) logs.Clear();
        CctvBox.Refused = "";
        ((CameraService)Program.Services["cameras"]).Recorder("", new List<object>());
    }

    protected override object Read()
    {
        var l = login ?? Load();
        if (l == null) return J.O("set", false);
        object[] list; lock (gate) list = cams.ToArray();
        object now; lock (moved) now = moved.ToDictionary(m => m.Key.ToString(), m => (object)m.Value);
        return J.O("set", true, "host", l.Host, "model", model, "problem", CctvBox.Refused, "cams", list, "ahead", (long)clockAhead.TotalMilliseconds, "motion", now, "listening", listening, "clip", ClipView());
    }

    public override object Do(string action, object a)
    {
        switch (action)
        {
            case "signIn": return SignIn(a);
            case "signOut": SignOut(); return null;
            case "open": return Again();
            case "days": return Days((int)J.N(a, "ch"), J.S(a, "month"));
            case "day":
                return J.O("blocks", DayOf((int)J.N(a, "ch"), Moment(J.S(a, "day") + "T00:00:00"), false).Blocks.Select(b => (object)new object[] { Ms(b[0]), Ms(b[1]) }).ToArray());
            case "moves": // apart, as they can take some seconds
                try { return J.O("motion", Moves((int)J.N(a, "ch"), Moment(J.S(a, "day") + "T00:00:00")).Select(m => (object)Ms(m)).ToArray(), "motionProblem", ""); }
                catch (HttpFail) { return J.O("motion", new object[0], "motionProblem", "This user may not read the recorder's motion log."); }
            case "play": Play(a); return null;
            case "pause": With(J.S(a, "sid"), s => { s.At = s.Now; s.Paused = true; s.Wish++; }); return null;
            case "stop": With(J.S(a, "sid"), s => s.AskedAt = DateTime.MinValue); return null;
            case "still":
                byte[] picture = null; var name = "";
                With(J.S(a, "sid"), s => { picture = s.Cam != null ? s.Cam.Still() : null; picture = picture ?? s.Last; name = NameOf(s.Ch) + " " + s.Now.ToString("yyyy-MM-dd HH.mm.ss"); });
                if (picture == null) throw new InvalidOperationException("There is no picture to save yet.");
                return J.O("file", Path.GetFileName(Fresh(Environment.SpecialFolder.MyPictures, name, ".jpg", f => File.WriteAllBytes(f, picture))));
            case "clip": return Clip(a);
            case "clipStop": lock (gate) if (job != null) job.Stop = true; return null;
            case "clipSeen": lock (gate) if (job != null && job.Done) job = null; return null;
            default: return base.Do(action, a);
        }
    }

    public string NameOf(int ch)
    {
        var o = ((CameraService)Program.Services["cameras"]).NameOfChannel(ch);
        if (o != "") return o;
        lock (gate) return cams.Where(c => (int)J.N(c, "ch") == ch).Select(c => J.S(c, "name")).FirstOrDefault() ?? "Camera " + ch;
    }

    static string Fresh(Environment.SpecialFolder root, string name, string ending, Action<string> write)
    {
        var folder = Path.Combine(Environment.GetFolderPath(root), "TileDock");
        Directory.CreateDirectory(folder);
        name = new string(name.Where(c => !Path.GetInvalidFileNameChars().Contains(c)).ToArray()).Trim(' ', '.');
        var file = Path.Combine(folder, name + ending);
        for (int n = 2; File.Exists(file); n++) file = Path.Combine(folder, name + " (" + n + ")" + ending);
        write(file);
        return file;
    }

    // Times go to the screens as milliseconds of the recorder's own clock, written as if it were UTC, and come back as text.
    static readonly DateTime epoch = new DateTime(1970, 1, 1);
    static long Ms(DateTime t) { return (long)(t - epoch).TotalMilliseconds; }
    static DateTime Moment(string text) { try { return CctvBox.Time(text); } catch (Exception) { throw new ArgumentException("That is not a time."); } }
    DateTime Clock { get { return DateTime.Now + clockAhead; } }

    // ---------- What is recorded, and when something moved ----------
    class Day { public List<DateTime[]> Blocks = new List<DateTime[]>(); public DateTime ReadAt; }
    readonly Dictionary<string, Day> days = new Dictionary<string, Day>();
    readonly object reading = new object(); // one question at a time: the recorder is a small computer

    static string Question(string id, string inside, DateTime from, DateTime to, int at, string end)
    {
        return "<?xml version=\"1.0\" encoding=\"utf-8\"?><CMSearchDescription><searchID>" + id + "</searchID>" + inside +
            "<timeSpanList><timeSpan><startTime>" + CctvBox.Stamp(from) + "</startTime><endTime>" + CctvBox.Stamp(to) + "</endTime></timeSpan></timeSpanList><maxResults>100</maxResults><searchResultPostion>" + at + "</searchResultPostion>" + end + "</CMSearchDescription>";
    }

    // Every page of an answer.
    IEnumerable<XElement> Pages(string path, string inside, string end, DateTime from, DateTime to, string item, int most)
    {
        var l = Need();
        var id = Guid.NewGuid().ToString().ToUpperInvariant();
        for (int at = 0, page = 0; page < most; page++)
        {
            var x = CctvBox.Xml(CctvBox.Ask(l, "POST", path, Question(id, inside, from, to, at, end), 15000));
            var items = CctvBox.All(x, item).ToList();
            foreach (var i in items) yield return i;
            at += items.Count;
            if (items.Count == 0 || CctvBox.One(x, "responseStatusStrg") != "MORE") yield break;
        }
    }

    Day DayOf(int ch, DateTime date, bool fresh)
    {
        date = date.Date;
        var key = ch + " " + date.ToString("yyyy-MM-dd");
        lock (reading)
        {
            Day d;
            bool live = date >= Clock.Date;
            if (days.TryGetValue(key, out d) && !fresh && (!live || (DateTime.UtcNow - d.ReadAt).TotalSeconds < 60)) return d;
            d = new Day { ReadAt = DateTime.UtcNow };
            DateTime from = date, to = date.AddDays(1).AddSeconds(-1);
            foreach (var m in Pages("ISAPI/ContentMgmt/search", "<trackList><trackID>" + ch + "01</trackID></trackList>", "<metadataList><metadataDescriptor>//recordType.meta.std-cgi.com</metadataDescriptor></metadataList>", from, to, "searchMatchItem", 30))
            {
                DateTime a = CctvBox.Time(CctvBox.One(m, "startTime")), b = CctvBox.Time(CctvBox.One(m, "endTime"));
                if (a < from) a = from; if (b > to) b = to;
                if (b > a) d.Blocks.Add(new[] { a, b });
            }
            // One recording runs on into the next file: joined, so playing does not stop between them.
            var joined = new List<DateTime[]>();
            foreach (var b in d.Blocks.OrderBy(x => x[0]))
                if (joined.Count > 0 && (b[0] - joined[joined.Count - 1][1]).TotalSeconds <= 5) { if (b[1] > joined[joined.Count - 1][1]) joined[joined.Count - 1][1] = b[1]; }
                else joined.Add(b);
            d.Blocks = joined;
            if (days.Count > 40) days.Clear();
            days[key] = d;
            return d;
        }
    }

    // A day's movements. The recorder gives every camera's together, thousands on a windy day and 64 at a time, so they are read
    // once for all cameras, and today's only from where the last reading ended. Its own lock: playing does not wait for it.
    class Moved { public HashSet<string> Seen = new HashSet<string>(); public Dictionary<int, List<DateTime>> Of = new Dictionary<int, List<DateTime>>(); public DateTime Last, ReadAt; }
    readonly Dictionary<DateTime, Moved> logs = new Dictionary<DateTime, Moved>();
    readonly object logging = new object();

    // Starts of movement, those within 20 seconds of the last counted as one.
    List<DateTime> Moves(int ch, DateTime date)
    {
        var list = new List<DateTime>();
        lock (logging)
        {
            Moved g;
            bool today = date >= Clock.Date;
            if (!logs.TryGetValue(date, out g) || (today && (DateTime.UtcNow - g.ReadAt).TotalSeconds > 50))
            {
                g = g ?? new Moved { Last = date };
                var began = DateTime.UtcNow;
                // One search gives 2000 at most, oldest first: on from the last one until nothing new comes.
                for (var from = DateTime.MinValue; g.Last > from;)
                {
                    from = g.Last;
                    foreach (var m in Pages("ISAPI/ContentMgmt/logSearch", "<metaId>log.std-cgi.com/Alarm/motionStart</metaId>", "", g.Last, date.AddDays(1).AddSeconds(-1), "logDescriptor", 300))
                    {
                        string kind = CctvBox.One(m, "metaId"), when = CctvBox.One(m, "StartDateTime"); int c;
                        if (kind.IndexOf("motionStart/", StringComparison.Ordinal) < 0 || !int.TryParse(kind.Substring(kind.LastIndexOf('/') + 1), out c) || !g.Seen.Add(c + when)) continue;
                        if (!g.Of.ContainsKey(c)) g.Of[c] = new List<DateTime>();
                        var t = CctvBox.Time(when);
                        g.Of[c].Add(t); if (t > g.Last) g.Last = t;
                    }
                }
                if (logs.Count > 10) logs.Clear();
                g.ReadAt = began; logs[date] = g;
            }
            if (g.Of.ContainsKey(ch)) list = g.Of[ch].ToList();
        }
        var kept = new List<DateTime>(); var last = DateTime.MinValue;
        foreach (var t in list.OrderBy(x => x)) { if ((t - last).TotalSeconds > 20) kept.Add(t); last = t; }
        return kept;
    }

    object Days(int ch, string month)
    {
        var m = Regex.Match(month, @"^(\d{4})-(\d{2})$");
        if (!m.Success) throw new ArgumentException("That is not a month.");
        var x = CctvBox.Xml(CctvBox.Ask(Need(), "POST", "ISAPI/ContentMgmt/record/tracks/" + ch + "01/dailyDistribution", "<?xml version=\"1.0\" encoding=\"utf-8\"?><trackDailyParam><year>" + m.Groups[1].Value + "</year><monthOfYear>" + int.Parse(m.Groups[2].Value) + "</monthOfYear></trackDailyParam>"));
        return CctvBox.All(x, "day").Where(d => CctvBox.One(d, "record") == "true").Select(d => (object)int.Parse(CctvBox.One(d, "dayOfMonth"))).ToArray();
    }

    // ---------- Pictures: live at full size, or a recording ----------
    // Each screen that plays has one of these. It lets go ten seconds after the screen stops asking.
    class Playing
    {
        public string Sid; public int Ch, Wish = 1, Done, Fails; public DateTime At, AskedAt = DateTime.UtcNow; public double Speed = 1;
        public bool Paused, Ended, Shown; public string Problem = ""; public Camera Cam; public CctvFeed Feed; public byte[] Last; public long Base;
        public readonly AutoResetEvent Bell = new AutoResetEvent(false);
        // The player holds about half a second, so the picture showing is that far behind what has arrived.
        public DateTime Now { get { if (Feed == null || Cam == null) return At; var t = Feed.At.AddMilliseconds(-500 * Speed); return t < Feed.From ? Feed.From : t; } }
    }
    readonly Dictionary<string, Playing> playing = new Dictionary<string, Playing>();

    void With(string sid, Action<Playing> what)
    {
        Playing s;
        lock (playing) playing.TryGetValue(sid, out s);
        if (s == null) return;
        lock (s) what(s);
        s.Bell.Set();
    }

    void Play(object a)
    {
        Need();
        var sid = J.S(a, "sid");
        if (!Regex.IsMatch(sid, @"^\w{4,24}$")) throw new ArgumentException("Unknown screen.");
        var at = Moment(J.S(a, "at")); double speed = J.N(a, "speed");
        if (!new[] { 1.0, 2, 4, 8 }.Contains(speed)) speed = 1;
        lock (playing) if (!playing.ContainsKey(sid))
        {
            if (playing.Count >= 4) throw new InvalidOperationException("Recordings are already open on four screens.");
            var made = playing[sid] = new Playing { Sid = sid, Done = 1 };
            new Thread(() => Tend(made)) { IsBackground = true, Name = "cctv playing" }.Start();
        }
        With(sid, s => { if (s.Ch != (int)J.N(a, "ch")) { s.Last = null; s.Shown = false; } s.Ch = (int)J.N(a, "ch"); s.At = at; s.Speed = speed; s.Paused = J.B(a, "paused"); s.Ended = false; s.Problem = ""; s.Fails = 0; s.AskedAt = DateTime.UtcNow; s.Wish++; });
    }

    void Tend(Playing s)
    {
        while (true)
        {
            s.Bell.WaitOne(400);
            Camera old = null; bool start = false, over = false;
            lock (s)
            {
                if ((DateTime.UtcNow - s.AskedAt).TotalSeconds > 10) { old = s.Cam; s.Cam = null; over = true; }
                else if (s.Wish != s.Done) { s.Done = s.Wish; old = s.Cam; if (old != null) s.Last = old.Still() ?? s.Last; s.Cam = null; start = !s.Paused; }
                else if (s.Cam != null)
                {
                    var quiet = (DateTime.UtcNow.Ticks - Interlocked.Read(ref s.Feed.LastPacket)) / 1e7;
                    // The end of this stretch: said by the recorder, or nothing more came near its end. Then the next one.
                    if (s.Feed.Finished || (quiet > 4 && s.Feed.At >= s.Feed.To.AddSeconds(-4)))
                    {
                        bool none = s.Feed.At < s.Feed.From.AddSeconds(1);
                        s.Fails = none ? s.Fails + 1 : 0;
                        s.Last = s.Cam.Still() ?? s.Last; old = s.Cam; s.Cam = null;
                        s.At = s.Feed.Finished && s.Feed.At < s.Feed.To.AddSeconds(-4) && !none ? s.Feed.At : s.Feed.To.AddSeconds(1);
                        if (s.Fails > 2) { s.Ended = true; s.Problem = "The recorder would not play from there."; } else start = true;
                    }
                }
            }
            if (old != null) { try { old.Keep(true); } catch (Exception) { } CctvRelay.Close("play-" + s.Sid + "-" + old.Id); }
            if (over) { lock (playing) playing.Remove(s.Sid); return; }
            try
            {
                if (start) Begin(s);
                Camera c; lock (s) c = s.Cam;
                if (c != null) { c.WantedAt = DateTime.UtcNow; c.Keep(false); }
            }
            catch (Exception e) { lock (s) { if (s.Problem != e.Message) Log.Write("cctv: " + e.Message); s.Problem = e.Message; } Thread.Sleep(1000); }
        }
    }

    void Begin(Playing s)
    {
        int ch, wish; DateTime at; double speed;
        lock (s) { ch = s.Ch; at = s.At; speed = s.Speed; wish = s.Wish; }
        DateTime[] block = null;
        for (int tries = 0; tries < 2 && block == null; tries++)
            block = DayOf(ch, at, tries > 0 && at.Date == Clock.Date).Blocks.FirstOrDefault(b => b[1] > at.AddSeconds(1));
        if (block == null && at.Date < Clock.Date) block = DayOf(ch, at.Date.AddDays(1), false).Blocks.FirstOrDefault();
        lock (s)
        {
            if (s.Wish != wish) return; // asked for something else meanwhile
            if (block == null) { s.Ended = true; return; }
            s.Feed = new CctvFeed { Track = ch * 100 + 1, Play = true, From = at > block[0] ? at : block[0], To = block[1], Speed = speed };
            s.Base += 1000000;
            var id = s.Base.ToString();
            s.Cam = new Camera(id, CctvRelay.Open("play-" + s.Sid + "-" + id, s.Feed)) { WantedAt = DateTime.UtcNow, Gap = 70, Quick = speed <= 2, Why = s.Feed.Blank };
            s.At = s.Feed.From; s.Ended = false;
        }
    }

    // One recording's newest picture for a screen, with where it has got to (CameraService.FrameFor).
    public byte[] Frame(object want, out object entry)
    {
        var id = J.S(want, "id");
        Playing s;
        lock (playing) playing.TryGetValue(id.Substring(10), out s);
        if (s == null) { entry = J.O("id", id, "size", 0, "status", "removed", "frame", 0); return null; }
        byte[] picture = null;
        lock (s)
        {
            s.AskedAt = DateTime.UtcNow;
            long seen = (long)J.N(want, "frame"), number = seen;
            if (s.Cam != null)
            {
                picture = s.Cam.Picture(seen >= s.Base && seen < s.Base + 1000000 ? seen - s.Base : -1, (int)J.N(want, "w"), out number);
                number += s.Base;
                if (picture != null) s.Shown = true;
            }
            var problem = s.Problem != "" ? s.Problem : s.Feed != null && s.Cam != null ? (s.Feed.Problem != "" ? s.Feed.Problem : s.Cam.Missing) : "";
            entry = J.O("id", id, "frame", picture == null ? seen : number, "ratio", s.Cam == null ? 0 : s.Cam.Ratio, "size", picture == null ? 0 : picture.Length,
                "status", s.Shown ? "live" : problem != "" ? problem : "connecting", "at", Ms(s.Now), "paused", s.Paused, "ended", s.Ended, "speed", s.Speed, "problem", problem,
                "waiting", !s.Paused && !s.Ended && (s.Cam == null || s.Cam.Status != "live"));
        }
        return picture;
    }

    readonly Dictionary<string, CctvFeed> lives = new Dictionary<string, CctvFeed>();
    // The address VLC opens for a camera now: its small picture on the wall, its large one alone on the panel.
    public string Live(int ch, bool large)
    {
        var name = (large ? "hd-" : "live-") + ch;
        lock (lives)
        {
            if (!lives.ContainsKey(name)) lives[name] = new CctvFeed { Track = ch * 100 + (large ? 1 : 2) };
            return CctvRelay.Open(name, lives[name]);
        }
    }
    public string LiveProblem(int ch, bool large)
    {
        if (CctvBox.Refused != "") return CctvBox.Refused;
        CctvFeed f;
        lock (lives) return lives.TryGetValue((large ? "hd-" : "live-") + ch, out f) ? f.Problem : "";
    }

    // Why a camera stays blank although the recorder refused nothing.
    public string NoPicture(int ch, bool large)
    {
        CctvFeed f;
        lock (lives) lives.TryGetValue((large ? "hd-" : "live-") + ch, out f);
        return f == null ? "No picture from this camera. Trying again." : f.Blank();
    }

    // ---------- Saving a clip, in Videos\TileDock, as a file every player and phone opens ----------
    class ClipJob { public double Progress; public string Name = "", File = "", Error = ""; public bool Done; public volatile bool Stop; }
    ClipJob job;
    object ClipView() { lock (gate) return job == null ? null : J.O("name", job.Name, "progress", Math.Round(job.Progress, 2), "file", job.File, "error", job.Error, "done", job.Done); }

    object Clip(object a)
    {
        Need();
        var exe = ClipConvert.Tool();
        if (exe == null) throw new InvalidOperationException("Saving clips needs the converter (ffmpeg), which is not set up.");
        int ch = (int)J.N(a, "ch"); DateTime from = Moment(J.S(a, "from")), to = Moment(J.S(a, "to"));
        if (to <= from) throw new ArgumentException("The end of the clip must come after its start.");
        if ((to - from).TotalMinutes > 10) throw new ArgumentException("A clip can be ten minutes at most.");
        var block = DayOf(ch, from, false).Blocks.FirstOrDefault(b => b[1] > from.AddSeconds(1));
        if (block == null || block[0] >= to) throw new InvalidOperationException("Nothing is recorded there.");
        if (block[0] > from) from = block[0];
        if (block[1] < to && from.Date == to.Date) to = block[1];
        var j = new ClipJob { Name = NameOf(ch) + " " + from.ToString("yyyy-MM-dd HH.mm.ss") };
        lock (gate) { if (job != null && !job.Done) throw new InvalidOperationException("One clip is still being saved."); job = j; }
        new Thread(() => Make(exe, j, new CctvFeed { Track = ch * 100 + 1, Play = true, From = from, To = to, Speed = ClipSpeed })) { IsBackground = true, Name = "cctv clip" }.Start();
        return J.O("seconds", (to - from).TotalSeconds);
    }
    const double ClipSpeed = 4; // fetched faster than it was filmed, then put back to its own speed

    void Make(string exe, ClipJob j, CctvFeed feed)
    {
        var name = "clip-" + Guid.NewGuid().ToString("N");
        var part = Path.Combine(Path.GetTempPath(), "tiledock-" + name + ".mp4");
        try
        {
            double seconds = (feed.To - feed.From).TotalSeconds;
            var args = "-hide_banner -nostdin -y -rtsp_transport tcp -i \"" + CctvRelay.Open(name, feed) + "\" -t " + J.Num(seconds) + " -an" + (feed.Speed == 1 ? "" : " -vf setpts=" + J.Num(feed.Speed) + "*PTS") +
                (ClipConvert.Can("h264_nvenc") ? " -c:v h264_nvenc -preset p5 -cq 23 -b:v 0" : " -c:v libx264 -preset veryfast -crf 21") + " -pix_fmt yuv420p -movflags +faststart \"" + part + "\"";
            using (var p = Process.Start(new ProcessStartInfo(exe, args) { UseShellExecute = false, CreateNoWindow = true, RedirectStandardError = true }))
            {
                try { p.PriorityClass = ProcessPriorityClass.BelowNormal; } catch (Exception) { } // a game may be running
                p.ErrorDataReceived += (s, e) => { }; p.BeginErrorReadLine(); // read away, so it never fills up; it names the relay, so it is not logged
                var began = DateTime.UtcNow;
                while (!p.WaitForExit(500))
                {
                    j.Progress = Math.Min(0.99, (feed.At - feed.From).TotalSeconds / seconds);
                    if (j.Stop || (DateTime.UtcNow - began).TotalSeconds > seconds * 3 + 60) { try { p.Kill(); } catch (Exception) { } p.WaitForExit(5000); throw new InvalidOperationException(j.Stop ? "Stopped." : feed.Problem != "" ? feed.Problem : "The recorder took too long."); }
                }
                if (p.ExitCode != 0 || !File.Exists(part) || new FileInfo(part).Length < 2000) throw new InvalidOperationException(feed.Problem != "" ? feed.Problem : "The recorder sent nothing to save.");
            }
            j.File = Path.GetFileName(Fresh(Environment.SpecialFolder.MyVideos, j.Name, ".mp4", f => File.Move(part, f)));
            j.Progress = 1;
        }
        catch (Exception e) { j.Error = e.Message; if (!j.Stop) Log.Write("cctv: a clip was not saved: " + e.Message); }
        finally { j.Done = true; CctvRelay.Close(name); try { File.Delete(part); } catch (Exception) { } Refresh(); }
    }

    // ---------- Motion pop-ups: only for the cameras chosen, and none are to begin with ----------
    static HashSet<int> Chosen() { return new HashSet<int>(J.A(Store.Config, "cctv.pop").Select(x => Convert.ToInt32(x))); }
    public override bool AlwaysOn { get { return Chosen().Count > 0; } }
    readonly Dictionary<int, long> moved = new Dictionary<int, long>(); // camera: when its latest movement began, this PC's time
    readonly Dictionary<int, DateTime> lastSeen = new Dictionary<int, DateTime>();
    volatile bool listening;

    void Listen()
    {
        while (true)
        {
            Thread.Sleep(5000);
            HttpWebRequest r = null;
            try
            {
                var l = login ?? Load();
                if (l == null || CctvBox.Refused != "" || Chosen().Count == 0) continue;
                CctvBox.Ask(l, "GET", "ISAPI/System/time"); // a refusal stops here, before the long connection asks as well
                var root = new Uri("http://" + l.Host + ":" + l.Http + "/");
                r = (HttpWebRequest)WebRequest.Create(new Uri(root, "ISAPI/Event/notification/alertStream"));
                r.Proxy = null; r.Timeout = 10000; r.ReadWriteTimeout = 90000; r.AllowAutoRedirect = false; r.UserAgent = "TileDock"; r.KeepAlive = true;
                r.Credentials = new CredentialCache { { root, "Digest", new NetworkCredential(l.User, l.Pass) } };
                using (var res = r.GetResponse())
                using (var s = new StreamReader(res.GetResponseStream()))
                {
                    listening = true;
                    var block = new StringBuilder(); string line;
                    while ((line = s.ReadLine()) != null && login == l && Chosen().Count > 0)
                    {
                        if (block.Length < 20000) block.Append(line).Append('\n');
                        if (line.IndexOf("</EventNotificationAlert>", StringComparison.Ordinal) < 0) continue;
                        Heard(block.ToString()); block.Length = 0;
                    }
                }
            }
            catch (CctvRefused) { }
            catch (Exception e) { if (listening) Log.Write("cctv motion: " + e.Message); Thread.Sleep(25000); }
            finally { listening = false; if (r != null) try { r.Abort(); } catch (Exception) { } }
        }
    }

    // The recorder repeats a movement every second while it lasts: one that begins after ten quiet seconds is a new one.
    internal void Heard(string text)
    {
        if (!Regex.IsMatch(text, @"<eventType>\s*VMD\s*<", RegexOptions.IgnoreCase) || !Regex.IsMatch(text, @"<eventState>\s*active\s*<", RegexOptions.IgnoreCase)) return;
        var c = Regex.Match(text, @"<(?:dynChannelID|channelID)>\s*(\d+)\s*<");
        if (!c.Success) return;
        int ch = int.Parse(c.Groups[1].Value);
        var now = DateTime.UtcNow; DateTime before;
        bool fresh = !lastSeen.TryGetValue(ch, out before) || (now - before).TotalSeconds > 10;
        lastSeen[ch] = now;
        if (!fresh || !Chosen().Contains(ch)) return;
        lock (moved) moved[ch] = (long)(now - epoch).TotalMilliseconds;
        Refresh();
    }
}
