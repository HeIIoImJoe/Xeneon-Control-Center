using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Drawing;
using System.Drawing.Drawing2D;
using System.Drawing.Imaging;
using System.IO;
using System.Linq;
using System.Net;
using System.Text;
using System.Text.RegularExpressions;
using System.Threading;

// ---------- Wallpaper Engine wallpapers, for the panel's background and the Centerpiece keyboard ----------
// Only the person's own wallpapers are used, and only on this PC:
//   - installed ones are read where Steam keeps them (steamapps\workshop\content\431960 in every Steam library) and in
//     Wallpaper Engine's own projects folders (myprojects, and the defaultprojects it ships with);
//   - Wallpaper Engine itself never has to run: video wallpapers are plain video files, and scene and web wallpapers are
//     shown from their preview (a GIF or a picture), clearly marked as a preview;
//   - nothing is downloaded from the Workshop here. Get opens the item's page in Steam, where the person subscribes, and
//     Steam downloads it for owners of Wallpaper Engine. The folder is watched and the panel offers to apply it.
//   - no wallpaper file ever leaves the PC: they are kept out of layout packs (Packs.cs keeps only listed theme keys) and
//     diagnostics (no titles or paths are logged).
// Browsing the Workshop uses Steam's Web API (IPublishedFileService/QueryFiles) with the person's own Web API key, the one
// the Games tile keeps (secret "steamKey"). Subscribed items Steam has not downloaded yet are looked up with
// ISteamRemoteStorage/GetPublishedFileDetails, which needs no key. Workshop previews come through /media/wallpaper?u=
// from Steam's picture hosts only.
// The keyboard gets a cropped 1920 x 550 H.264 loop (or a still JPEG), added to the Centerpiece skin library, which the
// keyboard then plays by itself: no work on the PC while it shows, and it sleeps with the keyboard.
partial class WallpaperService : Service
{
    public static WallpaperService Instance;
    const string AppId = "431960";
    static readonly string dir = Path.Combine(Store.Dir, "wallpapers"), cache = Path.Combine(dir, "cache"), cropsFile = Path.Combine(dir, "crops.json");
    // A Workshop reply saved here is used instead of the Web API while no key is set (for trying the browser without one).
    static readonly string mockFile = Path.Combine(dir, "workshop-mock.json");
    static readonly string[] pictureHosts = { "images.steamusercontent.com", "steamuserimages-a.akamaihd.net", "steamusercontent-a.akamaihd.net" };
    static readonly string[] videoExt = { ".mp4", ".webm", ".mov", ".m4v", ".mkv", ".avi" };

    class Paper
    {
        public string Id, Title, Type, Kind, Folder, Main, Preview, Source, Rating;
        public string Was; // a recorded scene or web wallpaper (WallpaperRecord.cs): the kind it had before, Main being the recording
        public bool Layered;    // a scene whose own files can be read here (WallpaperScene.cs): a full-size still and an interactive keyboard skin
        public string SceneFile;
        public string[] Tags;
        public long At, Stamp;
    }

    class Job { public double Progress; public string Error, Result, Note, Stage; public bool Done; public volatile bool Cancel; public volatile string Abort; public DateTime At = DateTime.UtcNow; }

    readonly object gate = new object();
    Dictionary<string, Paper> papers = new Dictionary<string, Paper>();
    readonly Dictionary<string, Paper> parsed = new Dictionary<string, Paper>(StringComparer.OrdinalIgnoreCase); // folder|time -> project.json read
    string[] waiting = new string[0];      // subscribed in Steam, not downloaded yet
    bool found;                            // Wallpaper Engine is installed
    DateTime scannedAt;
    readonly Dictionary<string, DateTime> watching = new Dictionary<string, DateTime>(); // Get pressed: id -> when
    readonly List<object> arrived = new List<object>();                                // ...and it is here now
    readonly Dictionary<string, Job> jobs = new Dictionary<string, Job>();
    readonly Dictionary<string, object> details = new Dictionary<string, object>();       // Workshop details by id (no key needed)

    public WallpaperService() : base("wallpapers", 4000) { Instance = this; }

    // Listens on while Steam downloads something the person asked for, so the panel hears when it is here.
    public override bool AlwaysOn { get { lock (gate) return watching.Count > 0; } }

    protected override object Read()
    {
        bool busy;
        lock (gate) busy = watching.Count > 0;
        if ((DateTime.UtcNow - scannedAt).TotalSeconds > (busy ? 4 : 20)) Scan();
        bool converter = ClipConvert.Tool() != null, h264 = converter && X264(); // asked outside the lock: the first look runs ffmpeg
        lock (gate)
        {
            foreach (var old in watching.Where(w => (DateTime.UtcNow - w.Value).TotalHours > 2).Select(w => w.Key).ToList()) watching.Remove(old);
            foreach (var old in jobs.Where(j => j.Value.Done && (DateTime.UtcNow - j.Value.At).TotalMinutes > 30).Select(j => j.Key).ToList()) jobs.Remove(old);
            return J.O("found", found, "count", papers.Count,
                "papers", papers.Values.OrderByDescending(p => p.At).Select(View).ToArray(),
                "waiting", waiting.Length, "watching", watching.Keys.ToArray(), "arrived", arrived.ToArray(),
                "key", Store.Secret("steamKey") != "", "mock", Store.Secret("steamKey") == "" && File.Exists(mockFile),
                "ffmpeg", converter, "x264", h264, "ffmpegSetup", FfmpegSetup.View(),
                "jobs", jobs.ToDictionary(j => j.Key, j => (object)JobView(j.Value)),
                "crops", Crops());
        }
    }

    static object View(Paper p)
    {
        return J.O("id", p.Id, "title", p.Title, "type", p.Type, "kind", p.Kind, "source", p.Source, "rating", p.Rating,
            "tags", p.Tags, "at", p.At, "v", p.Stamp, "preview", p.Kind != "video", "recorded", p.Was != null, "was", p.Was ?? p.Kind, "layered", p.Layered);
    }

    static object JobView(Job j) { return J.O("progress", Math.Round(j.Progress, 3), "error", j.Error, "done", j.Done, "result", j.Result, "note", j.Note, "stage", j.Stage); }

    // ---------- Finding wallpapers ----------

    static IEnumerable<string> Libraries()
    {
        var steam = Steam.Path();
        if (steam == null) return new string[0];
        try { return Steam.Libraries(steam); } catch (Exception) { return new[] { steam }; }
    }

    void Scan()
    {
        var list = new Dictionary<string, Paper>();
        var subscribed = new List<string>();
        bool installed = false;
        foreach (var lib in Libraries())
        {
            var app = Path.Combine(lib, @"steamapps\common\wallpaper_engine");
            if (Directory.Exists(app))
            {
                installed = true;
                foreach (var kind in new[] { "myprojects", "defaultprojects" })
                {
                    var folder = Path.Combine(app, "projects", kind);
                    if (!Directory.Exists(folder)) continue;
                    foreach (var d in SafeDirs(folder)) Add(list, d, (kind == "myprojects" ? "my-" : "we-") + Slug(Path.GetFileName(d)), kind == "myprojects" ? "mine" : "builtin");
                }
            }
            var workshop = Path.Combine(lib, @"steamapps\workshop\content\" + AppId);
            if (Directory.Exists(workshop))
                foreach (var d in SafeDirs(workshop))
                {
                    var name = Path.GetFileName(d);
                    if (Regex.IsMatch(name, @"^\d{1,20}$")) Add(list, d, name, "workshop");
                }
            // What the person subscribed to, from Steam's own list (downloaded or not).
            var acf = Path.Combine(lib, @"steamapps\workshop\appworkshop_" + AppId + ".acf");
            try
            {
                if (File.Exists(acf))
                {
                    var v = Steam.Vdf(File.ReadAllText(acf));
                    var items = J.Get(v, "AppWorkshop.WorkshopItemDetails") as Dictionary<string, object>;
                    if (items != null) subscribed.AddRange(items.Keys.Where(k => Regex.IsMatch(k, @"^\d{1,20}$")));
                }
            }
            catch (Exception) { }
        }
        lock (gate)
        {
            foreach (var id in watching.Keys.ToList())
            {
                Paper p;
                if (!list.TryGetValue(id, out p)) continue;
                watching.Remove(id);
                arrived.RemoveAll(a => J.S(a, "id") == id);
                arrived.Add(J.O("id", id, "title", p.Title, "at", (DateTime.UtcNow - new DateTime(1970, 1, 1)).TotalMilliseconds));
                Log.Write("wallpapers: a wallpaper from the Workshop arrived (" + p.Type + ")");
                Changes.Bump();
            }
            if (list.Count != papers.Count) Changes.Bump();
            papers = list;
            waiting = subscribed.Distinct().Where(id => !list.ContainsKey(id)).Take(500).ToArray();
            found = installed;
            scannedAt = DateTime.UtcNow;
        }
    }

    static string[] SafeDirs(string folder) { try { return Directory.GetDirectories(folder); } catch (Exception) { return new string[0]; } }
    static string Slug(string s) { var x = Regex.Replace(s.ToLowerInvariant(), "[^a-z0-9_-]", "_"); return x.Length > 60 ? x.Substring(0, 60) : x; }

    void Add(Dictionary<string, Paper> list, string folder, string id, string source)
    {
        var project = Path.Combine(folder, "project.json");
        if (!File.Exists(project)) return;
        Paper p;
        var stamp = File.GetLastWriteTimeUtc(project).Ticks;
        try { var main = Directory.GetFiles(folder, "*.*").Where(f => videoExt.Contains(Path.GetExtension(f).ToLowerInvariant()) || Path.GetFileName(f).StartsWith("preview.", StringComparison.OrdinalIgnoreCase)); foreach (var f in main) stamp = Math.Max(stamp, File.GetLastWriteTimeUtc(f).Ticks); } catch (Exception) { }
        var key = folder + "|" + stamp;
        lock (gate) parsed.TryGetValue(key, out p);
        if (p == null)
        {
            object j;
            try { j = J.Parse(File.ReadAllText(project)); } catch (Exception) { return; }
            var type = J.S(j, "type").ToLowerInvariant();
            var file = J.S(j, "file");
            if (type == "" && file != "") type = videoExt.Contains(Path.GetExtension(file).ToLowerInvariant()) ? "video" : file.EndsWith(".html", StringComparison.OrdinalIgnoreCase) ? "web" : "scene";
            var tags = J.A(j, "tags").Select(t => Convert.ToString(t)).Where(t => t != "").ToArray();
            p = new Paper { Id = id, Folder = folder, Source = source, Type = type == "" ? "scene" : type, Tags = tags, Stamp = stamp % 100000000,
                Title = Clean(J.S(j, "title")), Rating = J.S(j, "contentrating") };
            if (p.Title == "") p.Title = Path.GetFileName(folder);
            p.Main = Inside(folder, file);
            p.SceneFile = file == "" ? "scene.json" : file;
            p.Layered = p.Type == "scene" && (File.Exists(Path.Combine(folder, "scene.pkg")) || File.Exists(Path.Combine(folder, "scene.json")));
            p.Preview = Inside(folder, J.S(j, "preview"));
            if (p.Preview == null) foreach (var n in new[] { "preview.gif", "preview.jpg", "preview.png", "preview.webp" }) { p.Preview = Inside(folder, n); if (p.Preview != null) break; }
            if (p.Type == "video" && p.Main != null && videoExt.Contains(Path.GetExtension(p.Main).ToLowerInvariant())) p.Kind = "video";
            else if (p.Preview != null) p.Kind = p.Preview.EndsWith(".gif", StringComparison.OrdinalIgnoreCase) ? "gif" : "image";
            else return; // nothing that can be shown without Wallpaper Engine
            try { p.At = (long)(Directory.GetLastWriteTimeUtc(folder) - new DateTime(1970, 1, 1)).TotalMilliseconds; } catch (Exception) { }
            lock (gate) { if (parsed.Count > 3000) parsed.Clear(); parsed[key] = p; }
        }
        list[id] = WithRecording(p);
    }

    static string Clean(string s)
    {
        s = new string((s ?? "").Where(ch => !char.IsControl(ch)).ToArray()).Trim();
        return s.Length > 120 ? s.Substring(0, 120) : s;
    }

    // A file named in project.json, only if it really is inside the wallpaper's folder.
    static string Inside(string folder, string name)
    {
        if (string.IsNullOrEmpty(name)) return null;
        try
        {
            var full = Path.GetFullPath(Path.Combine(folder, name));
            var root = Path.GetFullPath(folder).TrimEnd('\\') + "\\";
            return full.StartsWith(root, StringComparison.OrdinalIgnoreCase) && File.Exists(full) ? full : null;
        }
        catch (Exception) { return null; }
    }

    Paper Find(string id)
    {
        Paper p;
        lock (gate) papers.TryGetValue(id ?? "", out p);
        if (p == null) { Scan(); lock (gate) papers.TryGetValue(id ?? "", out p); }
        return p;
    }

    // ---------- Actions ----------

    public override object Do(string action, object args)
    {
        switch (action)
        {
            case "scan": Scan(); return null;
            case "ffmpegInstall": FfmpegSetup.Start(); return FfmpegSetup.View();
            case "ffmpegState": return J.O("ready", ClipConvert.Tool() != null, "setup", FfmpegSetup.View());
            case "query": return Query(args);
            case "waiting": return Waiting((int)J.N(args, "page"));
            case "get": return GetFromSteam(J.S(args, "id"));
            case "dismiss": lock (gate) arrived.RemoveAll(a => J.S(a, "id") == J.S(args, "id")); Changes.Bump(); return null;
            case "stopWatching": lock (gate) watching.Remove(J.S(args, "id")); return null;
            case "crop": SaveCrop(J.S(args, "id"), J.S(args, "which"), J.Get(args, "crop")); return null;
            case "panelCopy": return PanelCopy(J.S(args, "id"));
            case "keyboard": return Keyboard(J.S(args, "id"), J.Get(args, "rect"), J.B(args, "still"));
            case "record": return Record(J.S(args, "id"), J.N(args, "seconds"));
            case "cancel": { Job j; lock (gate) jobs.TryGetValue(J.S(args, "key"), out j); if (j != null) j.Cancel = true; return null; }
            case "forgetRecording": ForgetRecording(J.S(args, "id")); return null;
            case "edgeSlot": return EdgeSlot(J.S(args, "id"), J.Get(args, "rect"), J.S(args, "slot"), (int)J.N(args, "w"), (int)J.N(args, "h"), J.B(args, "scene"));
            case "job": { Job j; lock (gate) jobs.TryGetValue(J.S(args, "key"), out j); return j == null ? null : JobView(j); }
            case "measure": return Measure(Math.Max(2, Math.Min(8, J.N(args, "seconds"))));
            case "store": Process.Start(new ProcessStartInfo("steam://store/431960") { UseShellExecute = true }); return null; // Wallpaper Engine in the Steam app, to buy or install it
            case "openFolder":
                {
                    var p = Find(J.S(args, "id"));
                    if (p == null) throw new ArgumentException("That wallpaper is gone.");
                    Process.Start("explorer.exe", "\"" + p.Folder + "\"");
                    return null;
                }
        }
        return base.Do(action, args);
    }

    object GetFromSteam(string id)
    {
        if (!Regex.IsMatch(id ?? "", @"^\d{1,20}$")) throw new ArgumentException("That is not a Workshop item.");
        Process.Start(new ProcessStartInfo("steam://url/CommunityFilePage/" + id) { UseShellExecute = true });
        lock (gate) watching[id] = DateTime.UtcNow;
        Refresh();
        return J.O("watching", true);
    }

    // ---------- Crops, kept per wallpaper: { id: { edge: {x,y,z}, cp: {x,y,z} } } ----------

    object Crops()
    {
        try { return File.Exists(cropsFile) ? J.Parse(File.ReadAllText(cropsFile)) : J.O(); } catch (Exception) { return J.O(); }
    }

    void SaveCrop(string id, string which, object crop)
    {
        if (which != "edge" && which != "cp") throw new ArgumentException("Choose the Edge or the keyboard.");
        if (Find(id) == null) throw new ArgumentException("That wallpaper is gone.");
        Func<string, double, double, double> num = (k, lo, hi) => Math.Max(lo, Math.Min(hi, J.N(crop, k)));
        var c = J.O("x", num("x", 0, 1), "y", num("y", 0, 1), "z", num("z", 1, 8));
        if (J.S(crop, "on") == "scene") c["on"] = "scene"; // measured on the full-size scene, not its square preview
        lock (gate)
        {
            var all = Crops() as Dictionary<string, object> ?? J.O();
            var one = (all.ContainsKey(id) ? all[id] : null) as Dictionary<string, object> ?? J.O();
            one[which] = c;
            all[id] = one;
            // Wallpapers that are gone take their crops with them.
            foreach (var k in all.Keys.Where(k => !papers.ContainsKey(k)).ToList()) all.Remove(k);
            Directory.CreateDirectory(dir);
            File.WriteAllText(cropsFile, J.Text(all));
        }
        Changes.Bump();
    }

    // ---------- The Workshop ----------

    // sort: trend | top | recent | subs | search. tags: required tags (all must match). shape: one resolution tag.
    object Query(object a)
    {
        var key = Store.Secret("steamKey");
        string text;
        if (key == "")
        {
            if (!File.Exists(mockFile)) return J.O("needKey", true);
            text = File.ReadAllText(mockFile);
        }
        else
        {
            var sort = J.S(a, "sort");
            var q = J.S(a, "q").Trim();
            if (q.Length > 100) q = q.Substring(0, 100);
            int type = q != "" ? 12 : sort == "recent" ? 1 : sort == "top" ? 0 : sort == "subs" ? 9 : 3;
            var cursor = J.S(a, "cursor");
            if (cursor == "" || cursor.Length > 200) cursor = "*";
            var url = new StringBuilder("https://api.steampowered.com/IPublishedFileService/QueryFiles/v1/?key=" + Uri.EscapeDataString(key)
                + "&query_type=" + type + "&cursor=" + Uri.EscapeDataString(cursor) + "&numperpage=30&appid=" + AppId + "&creator_appid=" + AppId
                + "&return_tags=true&return_short_description=true&return_previews=false&return_vote_data=true&match_all_tags=true");
            if (type == 3) url.Append("&days=7&include_recent_votes_only=false");
            if (q != "") url.Append("&search_text=" + Uri.EscapeDataString(q));
            var tags = J.A(a, "tags").Select(t => Convert.ToString(t)).Where(t => Regex.IsMatch(t, @"^[A-Za-z0-9 \-]{1,40}$")).Take(6).ToList();
            var shape = J.S(a, "shape");
            if (Regex.IsMatch(shape, @"^[A-Za-z0-9 \-]{1,40}$")) tags.Add(shape);
            for (int i = 0; i < tags.Count; i++) url.Append("&requiredtags[" + i + "]=" + Uri.EscapeDataString(tags[i]));
            var excluded = new List<string> { "Mature" };
            if (!J.B(a, "questionable")) excluded.Add("Questionable");
            for (int i = 0; i < excluded.Count; i++) url.Append("&excludedtags[" + i + "]=" + excluded[i]);
            try { text = Web.Send("GET", url.ToString(), null, "application/json", null, 15000); }
            catch (HttpFail e) { throw new InvalidOperationException(e.Status == 401 || e.Status == 403 ? "Steam did not accept the Web API key. Check it under Connections." : "The Steam Workshop did not answer (" + e.Status + ")."); }
            catch (WebException) { throw new InvalidOperationException("The Steam Workshop could not be reached."); }
        }
        var r = J.Get(J.Parse(text), "response");
        HashSet<string> have;
        lock (gate) have = new HashSet<string>(papers.Keys);
        var list = J.A(r, "publishedfiledetails").Select(x => Item(x, have)).Where(x => x != null).ToArray();
        return J.O("items", list, "total", J.N(r, "total"), "next", key == "" ? "" : J.S(r, "next_cursor"), "mock", key == "");
    }

    static readonly string[] typeTags = { "Scene", "Video", "Web", "Application", "Preset" };
    static readonly Regex resTag = new Regex(@"^(?:(Ultrawide|Dual|Triple|Portrait) )?(\d{3,5}) x (\d{3,5})$");

    static object Item(object x, HashSet<string> have)
    {
        var id = J.S(x, "publishedfileid");
        if (!Regex.IsMatch(id, @"^\d{1,20}$") || J.N(x, "result") > 1) return null;
        var tags = J.A(x, "tags").Select(t => J.S(t, "tag")).Where(t => t != "").ToArray();
        var preview = J.S(x, "preview_url");
        Uri u;
        if (!Uri.TryCreate(preview, UriKind.Absolute, out u) || !SafeWeb.Listed(u, pictureHosts)) preview = "";
        var res = tags.FirstOrDefault(t => resTag.IsMatch(t)) ?? "";
        double w = 0, ht = 0;
        var m = resTag.Match(res);
        if (m.Success) { w = double.Parse(m.Groups[2].Value); ht = double.Parse(m.Groups[3].Value); }
        var desc = J.S(x, "short_description");
        if (desc == "") desc = J.S(x, "file_description");
        if (desc == "") desc = J.S(x, "description");
        desc = Regex.Replace(desc, @"\[/?[a-z0-9]+(=[^\]]*)?\]", "");
        if (desc.Length > 240) desc = desc.Substring(0, 240) + "...";
        return J.O("id", id, "title", Clean(J.S(x, "title")), "preview", preview == "" ? "" : "/media/wallpaper?u=" + Uri.EscapeDataString(preview),
            "type", tags.FirstOrDefault(t => typeTags.Contains(t)) ?? "", "res", res, "w", w, "h", ht,
            "rating", tags.Contains("Mature") ? "Mature" : tags.Contains("Questionable") ? "Questionable" : tags.Contains("Everyone") ? "Everyone" : "",
            "tags", tags.Where(t => !typeTags.Contains(t) && t != "Wallpaper" && t != res && t != "Everyone").Take(6).ToArray(),
            "size", J.N(x, "file_size"), "subs", J.N(x, "subscriptions") > 0 ? J.N(x, "subscriptions") : J.N(x, "lifetime_subscriptions"),
            "desc", Clean(desc.Replace("\r", " ").Replace("\n", " ")), "installed", have.Contains(id));
    }

    // Subscribed in Steam, not downloaded yet: their details, 30 at a time (no key needed).
    object Waiting(int page)
    {
        string[] ids;
        lock (gate) ids = waiting.Skip(Math.Max(0, page) * 30).Take(30).ToArray();
        var missing = ids.Where(id => { lock (gate) return !details.ContainsKey(id); }).ToArray();
        if (missing.Length > 0)
        {
            var body = new StringBuilder("itemcount=" + missing.Length);
            for (int i = 0; i < missing.Length; i++) body.Append("&publishedfileids[" + i + "]=" + missing[i]);
            try
            {
                var r = J.Parse(Web.Send("POST", "https://api.steampowered.com/ISteamRemoteStorage/GetPublishedFileDetails/v1/", body.ToString(), "application/x-www-form-urlencoded", null, 15000));
                lock (gate) foreach (var x in J.A(r, "response.publishedfiledetails")) details[J.S(x, "publishedfileid")] = x;
            }
            catch (Exception e) { Log.Write("wallpapers: Workshop details: " + e.Message); }
        }
        HashSet<string> have;
        lock (gate) have = new HashSet<string>(papers.Keys);
        int total;
        lock (gate) total = waiting.Length;
        return J.O("items", ids.Select(id => { object d; lock (gate) details.TryGetValue(id, out d); return d == null ? J.O("id", id, "title", "Workshop item", "preview", "") : Item(d, have); })
            .Where(x => x != null).ToArray(), "total", total);
    }

    // ---------- Files for the screens ----------

    // GET /media/wallpaper?id=..&what=thumb|preview|video|webm|still (with the key), or ?u=<Steam picture> (a Workshop preview).
    public static void Serve(HttpListenerContext c)
    {
        if (c.Request.QueryString["u"] != null) { Picture(c); return; }
        var h = c.Response.Headers;
        h["Access-Control-Allow-Origin"] = "*";
        h["Access-Control-Allow-Headers"] = "X-Key, Range";
        h["Access-Control-Allow-Private-Network"] = "true";
        if (c.Request.HttpMethod == "OPTIONS") { c.Response.StatusCode = 204; return; }
        if ((c.Request.Headers["X-Key"] ?? c.Request.QueryString["key"]) != Store.Token) { c.Response.StatusCode = 401; return; }
        var me = Instance;
        var p = me == null ? null : me.Find(c.Request.QueryString["id"]);
        if (p == null) { c.Response.StatusCode = 404; return; }
        string file = null;
        switch (c.Request.QueryString["what"])
        {
            case "thumb": file = me.Thumb(p); break;
            case "preview": file = p.Preview; break;
            case "video": file = p.Kind == "video" ? p.Main : null; break;
            case "webm": file = p.Kind == "video" ? CopyFile(p, "panel", ".webm") : null; if (file != null && !File.Exists(file)) file = null; break;
            case "still": file = me.Still(p); break;
            case "scene": file = me.SceneStill(p); break;
        }
        if (file == null || !File.Exists(file)) { c.Response.StatusCode = 404; return; }
        Send(c, file);
    }

    static readonly Dictionary<string, string> mime = new Dictionary<string, string>(StringComparer.OrdinalIgnoreCase) {
        { ".mp4", "video/mp4" }, { ".m4v", "video/mp4" }, { ".mov", "video/mp4" }, { ".webm", "video/webm" }, { ".mkv", "video/x-matroska" }, { ".avi", "video/x-msvideo" },
        { ".gif", "image/gif" }, { ".jpg", "image/jpeg" }, { ".jpeg", "image/jpeg" }, { ".png", "image/png" }, { ".webp", "image/webp" } };

    // In pieces, as video players ask.
    static void Send(HttpListenerContext c, string file)
    {
        var h = c.Response.Headers;
        var size = new FileInfo(file).Length;
        long start = 0, end = size - 1;
        var range = c.Request.Headers["Range"];
        if (range != null && range.StartsWith("bytes="))
        {
            var parts = range.Substring(6).Split(',')[0].Split('-');
            long a, b;
            if (parts[0] == "" && parts.Length > 1 && long.TryParse(parts[1], out b)) start = Math.Max(0, size - b);
            else
            {
                if (long.TryParse(parts[0], out a)) start = a;
                if (parts.Length > 1 && long.TryParse(parts[1], out b)) end = Math.Min(b, size - 1);
            }
            if (start >= size || end < start) { c.Response.StatusCode = 416; h["Content-Range"] = "bytes */" + size; return; }
            c.Response.StatusCode = 206;
            h["Content-Range"] = "bytes " + start + "-" + end + "/" + size;
        }
        string type;
        c.Response.ContentType = mime.TryGetValue(Path.GetExtension(file), out type) ? type : "application/octet-stream";
        h["Accept-Ranges"] = "bytes";
        h["Cache-Control"] = "private, max-age=86400";
        c.Response.ContentLength64 = end - start + 1;
        if (c.Request.HttpMethod == "HEAD") return;
        using (var f = new FileStream(file, FileMode.Open, FileAccess.Read, FileShare.ReadWrite | FileShare.Delete))
        {
            f.Seek(start, SeekOrigin.Begin);
            var buffer = new byte[1 << 16];
            long left = end - start + 1;
            int n;
            while (left > 0 && (n = f.Read(buffer, 0, (int)Math.Min(buffer.Length, left))) > 0) { c.Response.OutputStream.Write(buffer, 0, n); left -= n; }
        }
    }

    // Workshop previews, from Steam's picture hosts only, kept a day in memory (about 64 MB at most).
    static readonly Dictionary<string, Tuple<byte[], DateTime>> pictures = new Dictionary<string, Tuple<byte[], DateTime>>();
    static long pictureBytes;
    static readonly SemaphoreSlim fetching = new SemaphoreSlim(4);

    static void Picture(HttpListenerContext c)
    {
        if (!SafeWeb.Cors(c)) return;
        Uri u;
        if (!Uri.TryCreate(c.Request.QueryString["u"] ?? "", UriKind.Absolute, out u) || !SafeWeb.Listed(u, pictureHosts)) { c.Response.StatusCode = 400; return; }
        var url = u.AbsoluteUri;
        byte[] data = null;
        lock (pictures) { Tuple<byte[], DateTime> have; if (pictures.TryGetValue(url, out have) && DateTime.UtcNow - have.Item2 < TimeSpan.FromDays(1)) data = have.Item1; }
        if (data == null)
        {
            if (!fetching.Wait(20000)) { c.Response.StatusCode = 503; return; }
            try
            {
                int status;
                try { status = SafeWeb.Get(url, pictureHosts, 12 * 1024 * 1024, "image/*", out data); }
                catch (Exception) { c.Response.StatusCode = 404; return; }
                if (status < 200 || status >= 300 || ImageType(data) == null) { c.Response.StatusCode = 404; return; }
                lock (pictures)
                {
                    Tuple<byte[], DateTime> old;
                    if (pictures.TryGetValue(url, out old)) pictureBytes -= old.Item1.Length;
                    pictures[url] = Tuple.Create(data, DateTime.UtcNow);
                    pictureBytes += data.Length;
                    if (pictureBytes > 64L << 20 || pictures.Count > 2000)
                        foreach (var k in pictures.OrderBy(x => x.Value.Item2).Take(pictures.Count / 3).Select(x => x.Key).ToList()) { pictureBytes -= pictures[k].Item1.Length; pictures.Remove(k); }
                }
            }
            finally { fetching.Release(); }
        }
        c.Response.ContentType = ImageType(data);
        c.Response.Headers["Cache-Control"] = "max-age=86400";
        c.Response.ContentLength64 = data.Length;
        c.Response.OutputStream.Write(data, 0, data.Length);
    }

    static string ImageType(byte[] d)
    {
        if (d == null || d.Length < 12) return null;
        if (d[0] == 0x89 && d[1] == 0x50 && d[2] == 0x4E && d[3] == 0x47) return "image/png";
        if (d[0] == 0xFF && d[1] == 0xD8) return "image/jpeg";
        if (d[0] == 0x47 && d[1] == 0x49 && d[2] == 0x46) return "image/gif";
        if (d[0] == 0x52 && d[1] == 0x49 && d[2] == 0x46 && d[3] == 0x46 && d[8] == 0x57 && d[9] == 0x45 && d[10] == 0x42 && d[11] == 0x50) return "image/webp";
        return null;
    }

    // Copies made from a wallpaper live in data\wallpapers\cache, named after it and its version, so a changed wallpaper
    // gets new ones. They never leave the PC.
    static string CopyFile(Paper p, string what, string ext)
    {
        return Path.Combine(cache, Slug(p.Id) + "-" + p.Stamp + "-" + what + ext);
    }

    // A small still for the lists (animated previews would cost a lot drawn by the hundred).
    string Thumb(Paper p)
    {
        var src = p.Preview;
        var file = CopyFile(p, "thumb", ".jpg");
        if (File.Exists(file)) return file;
        Directory.CreateDirectory(cache);
        try
        {
            if (src != null && !src.EndsWith(".webp", StringComparison.OrdinalIgnoreCase))
            {
                using (var b = new Bitmap(src)) SaveScaled(b, file, 400);
                return file;
            }
            if (p.Kind == "video" && ClipConvert.Still(p.Main, file + ".full.jpg"))
            {
                using (var b = new Bitmap(file + ".full.jpg")) SaveScaled(b, file, 400);
                File.Delete(file + ".full.jpg");
                return file;
            }
        }
        catch (Exception e) { Log.Write("wallpapers: a small picture failed: " + e.GetType().Name); }
        return src;
    }

    static void SaveScaled(Image b, string file, int width)
    {
        var w = Math.Min(width, b.Width);
        var ht = Math.Max(1, (int)Math.Round(b.Height * (double)w / b.Width));
        using (var canvas = new Bitmap(w, ht, PixelFormat.Format24bppRgb))
        {
            using (var g = Graphics.FromImage(canvas)) { g.InterpolationMode = InterpolationMode.HighQualityBicubic; g.DrawImage(b, 0, 0, w, ht); }
            SaveJpeg(canvas, file, 85);
        }
    }

    static void SaveJpeg(Image b, string file, long quality)
    {
        var codec = ImageCodecInfo.GetImageEncoders().First(x => x.MimeType == "image/jpeg");
        var settings = new EncoderParameters(1);
        settings.Param[0] = new EncoderParameter(System.Drawing.Imaging.Encoder.Quality, quality);
        b.Save(file + ".part", codec, settings);
        if (File.Exists(file)) File.Delete(file);
        File.Move(file + ".part", file);
    }

    // The "still image" choice: one full-size frame. Costs nothing once shown.
    string Still(Paper p)
    {
        var file = CopyFile(p, "still", ".jpg");
        if (File.Exists(file)) return file;
        Directory.CreateDirectory(cache);
        try
        {
            if (p.Kind == "video") return ClipConvert.Still(p.Main, file) ? file : null;
            if (p.Preview.EndsWith(".webp", StringComparison.OrdinalIgnoreCase)) return p.Preview;
            using (var b = new Bitmap(p.Preview))
            using (var flat = new Bitmap(b.Width, b.Height, PixelFormat.Format24bppRgb))
            {
                using (var g = Graphics.FromImage(flat)) g.DrawImage(b, 0, 0, b.Width, b.Height); // a GIF's first frame
                SaveJpeg(flat, file, 92);
            }
            return file;
        }
        catch (Exception e) { Log.Write("wallpapers: a still failed: " + e.GetType().Name); return null; }
    }

    // ---------- Copies made with ffmpeg ----------

    static bool? x264;
    public static void ForgetConverter() { x264 = null; }
    static bool X264()
    {
        if (x264.HasValue) return x264.Value;
        var exe = ClipConvert.Tool();
        if (exe == null) return false;
        try
        {
            using (var p = Process.Start(new ProcessStartInfo(exe, "-hide_banner -encoders") { UseShellExecute = false, CreateNoWindow = true, RedirectStandardOutput = true }))
            {
                var text = p.StandardOutput.ReadToEnd();
                p.WaitForExit(10000);
                x264 = text.Contains(" libx264 ");
            }
        }
        catch (Exception) { x264 = false; }
        return x264.Value;
    }

    // The panel plays the wallpaper's own video where it can (the Edge browser plays H.264). iCUE's screen cannot, so it
    // asks for a WebM copy: full height up to 1440 so a crop still looks sharp, three minutes at most since it loops.
    object PanelCopy(string id)
    {
        var p = Find(id);
        if (p == null || p.Kind != "video") throw new ArgumentException("That wallpaper is not a video.");
        var output = CopyFile(p, "panel", ".webm");
        if (File.Exists(output)) return J.O("ready", true);
        var exe = ClipConvert.Tool();
        if (exe == null) throw new InvalidOperationException("This screen cannot play that video as it is, and the converter (ffmpeg) is not set up. Use the still image instead.");
        var args = "-hide_banner -nostdin -y -i \"" + p.Main + "\" -t 180 -map 0:v:0 -an -vf \"scale=-2:'min(1440,ih)'\" -r 30 -c:v libvpx-vp9 -deadline realtime -cpu-used 8 -row-mt 1 -b:v 6M -f webm \"" + output + ".part\"";
        var job = Start("panel:" + id, exe, args, output, null);
        return JobView(job);
    }

    // The keyboard: rect is the crop as fractions of the picture { x, y, w, h }. A video or animated preview becomes a
    // 1920 x 550 H.264 MP4 loop (baseline, 30 fps, 2-30 s: what the keyboard plays, as Centerpiece Companion's export
    // makes them); a still becomes a 1920 x 550 JPEG. Either goes into the keyboard's skin library.
    object Keyboard(string id, object rect, bool still)
    {
        var p = Find(id);
        if (p == null) throw new ArgumentException("That wallpaper is gone.");
        Func<string, double> f = k => Math.Max(0, Math.Min(1, J.N(rect, k)));
        double rx = f("x"), ry = f("y"), rw = f("w"), rh = f("h");
        if (rw < 0.02 || rh < 0.02 || rx + rw > 1.0001 || ry + rh > 1.0001) throw new ArgumentException("Choose the part of the wallpaper for the keyboard first.");
        var moving = !still && (p.Kind == "video" || p.Kind == "gif");
        var source = p.Kind == "video" ? p.Main : p.Preview;
        if (!moving && p.Kind != "video" && p.Layered) source = SceneStill(p) ?? source; // the crop tool showed the full-size scene
        var key = "keyboard:" + id;
        lock (gate) { Job running; if (jobs.TryGetValue(key, out running) && !running.Done) return JobView(running); }
        var exe = ClipConvert.Tool();
        var crop = string.Format(System.Globalization.CultureInfo.InvariantCulture, "crop=trunc(iw*{2}/2)*2:trunc(ih*{3}/2)*2:trunc(iw*{0}):trunc(ih*{1}),scale=1920:550:flags=lanczos,setsar=1", rx, ry, rw, rh);
        Directory.CreateDirectory(cache);
        if (moving)
        {
            if (exe == null || !X264()) throw new InvalidOperationException("Making a moving keyboard skin needs the converter (ffmpeg with H.264), which is not set up. Choose Still image instead.");
            var output = Path.Combine(cache, "keyboard-" + Guid.NewGuid().ToString("N").Substring(0, 8) + ".mp4");
            string input;
            double seconds;
            string soft = null;
            if (p.Kind == "gif")
            {
                var loop = GifLength(source);
                // Whole loops, 6 to 30 seconds, so the skin loops without a jump.
                seconds = loop <= 0 ? 12 : Math.Min(30, loop * Math.Max(1, Math.Ceiling(6 / loop)));
                if (seconds > 30) seconds = Math.Floor(30 / loop) * loop;
                if (seconds < 2) seconds = 12;
                input = "-ignore_loop 0 -i \"" + source + "\"";
                // A scene's animated preview is small (often about 500 pixels wide): the part chosen is stretched to
                // 1920 x 550, so it is sharpened a little and the result says it will look soft.
                var size = GifSize(source);
                var across = (int)Math.Round(rw * size.Width);
                if (size.Width > 0 && across < 1100)
                {
                    crop += ",unsharp=5:5:0.7";
                    soft = "|It was made from the wallpaper's small animated preview (" + across + " pixels across, stretched to 1920), so it looks soft. For a sharp skin use Make a still skin (full size) or the interactive skin, which moves the wallpaper's own full-size layers.";
                }
            }
            else
            {
                var length = Duration(exe, source);
                seconds = length <= 0 ? 30 : length < 2 ? length * Math.Ceiling(2 / length) : Math.Min(30, length);
                input = (length > 0 && length < 2 ? "-stream_loop -1 " : "") + "-i \"" + source + "\"";
            }
            var args = "-hide_banner -nostdin -y " + input + " -t " + seconds.ToString("0.###", System.Globalization.CultureInfo.InvariantCulture)
                + " -map 0:v:0 -an -vf \"" + crop + ",fps=30,format=yuv420p\" -c:v libx264 -profile:v baseline -level 4.2 -preset medium -crf 20 -maxrate 16M -bufsize 32M -movflags +faststart -f mp4 \"" + output + ".part\"";
            var title = p.Title;
            return JobView(Start(key, exe, args, output, (job, file) => { Hand(job, file, title, "mp4", seconds); if (soft != null) job.Note += soft; }));
        }
        // A still: ffmpeg when there is one (any kind), or drawn here from a picture.
        {
            var output = Path.Combine(cache, "keyboard-" + Guid.NewGuid().ToString("N").Substring(0, 8) + ".jpg");
            var title = p.Title;
            if (exe != null)
            {
                var args = "-hide_banner -nostdin -y " + (p.Kind == "video" ? "-ss 1 " : "") + "-i \"" + source + "\" -frames:v 1 -vf \"" + crop + "\" -q:v 2 -f image2 -update 1 \"" + output + ".part\"";
                return JobView(Start(key, exe, args, output, (job, file) => Hand(job, file, title, "jpg", 0), true));
            }
            if (p.Kind == "video") throw new InvalidOperationException("A still from a video needs the converter (ffmpeg), which is not set up.");
            var j = new Job();
            lock (gate) jobs[key] = j;
            try
            {
                using (var b = new Bitmap(source))
                using (var canvas = new Bitmap(1920, 550, PixelFormat.Format24bppRgb))
                {
                    using (var g = Graphics.FromImage(canvas))
                    {
                        g.InterpolationMode = InterpolationMode.HighQualityBicubic;
                        g.PixelOffsetMode = PixelOffsetMode.HighQuality;
                        g.DrawImage(b, new Rectangle(0, 0, 1920, 550), new RectangleF((float)(rx * b.Width), (float)(ry * b.Height), (float)(rw * b.Width), (float)(rh * b.Height)), GraphicsUnit.Pixel);
                    }
                    SaveJpeg(canvas, output, 92);
                }
                Hand(j, output, title, "jpg", 0);
            }
            catch (Exception e) { j.Error = e.Message; }
            finally { j.Done = true; j.Progress = 1; }
            return JobView(j);
        }
    }

    // "Set from Wallpaper Engine" on one of the panel's background slots: a copy cropped to the panel's shape goes into
    // that slot (the same files the Backgrounds library keeps). A video slot gets a VP9 WebM loop, which every screen
    // plays (iCUE included); a picture slot a JPEG. rect is the crop as fractions of the picture { x, y, w, h }.
    object EdgeSlot(string id, object rect, string slot, int width, int height, bool scene)
    {
        var p = Find(id);
        if (p == null) throw new ArgumentException("That wallpaper is gone.");
        slot = (slot ?? "").ToLowerInvariant();
        if (!Regex.IsMatch(slot, "^[vp][1-5]$")) throw new ArgumentException("No such background slot.");
        Func<string, double> f = k => Math.Max(0, Math.Min(1, J.N(rect, k)));
        double rx = f("x"), ry = f("y"), rw = f("w"), rh = f("h");
        if (rw < 0.02 || rh < 0.02 || rx + rw > 1.0001 || ry + rh > 1.0001) throw new ArgumentException("Choose the part of the wallpaper for the panel first.");
        // The panel's own size, shrunk as a whole (never per side, which would stretch it) to 3840 on its long side at most.
        width = Math.Max(64, width); height = Math.Max(64, height);
        var fit = Math.Min(1.0, 3840.0 / Math.Max(width, height));
        int w = (int)(width * fit) / 2 * 2, h = (int)(height * fit) / 2 * 2;
        var video = slot[0] == 'v';
        if (video && p.Kind == "image") throw new ArgumentException("This wallpaper is a still picture. Choose one of the picture slots for it.");
        var key = "edge:" + slot;
        lock (gate) { Job running; if (jobs.TryGetValue(key, out running) && !running.Done) return JobView(running); }
        var exe = ClipConvert.Tool();
        var source = p.Kind == "video" ? p.Main : p.Preview;
        // A layered scene the crop tool showed full size (its rect is on that picture): a picture slot gets that sharp still.
        if (scene && !video && p.Kind != "video" && p.Layered) { source = SceneStill(p); if (source == null) throw new ArgumentException("This scene could not be drawn from its layers. Go back and try again."); }
        var title = p.Title;
        var crop = string.Format(System.Globalization.CultureInfo.InvariantCulture, "crop=trunc(iw*{2}/2)*2:trunc(ih*{3}/2)*2:trunc(iw*{0}):trunc(ih*{1}),scale={4}:{5}:flags=lanczos,setsar=1", rx, ry, rw, rh, w, h);
        Directory.CreateDirectory(cache);
        var output = Path.Combine(cache, "edge-" + Guid.NewGuid().ToString("N").Substring(0, 8) + (video ? ".webm" : ".jpg"));
        if (video)
        {
            if (exe == null) throw new InvalidOperationException("Putting a moving wallpaper in a video slot needs the converter (ffmpeg), which is not set up. Choose a picture slot instead.");
            string input;
            double seconds;
            if (p.Kind == "gif")
            {
                var loop = GifLength(source);
                seconds = loop <= 0 ? 12 : Math.Min(60, loop * Math.Max(1, Math.Ceiling(6 / loop)));
                if (seconds < 2) seconds = 12;
                input = "-ignore_loop 0 -i \"" + source + "\"";
            }
            else { seconds = 180; input = "-i \"" + source + "\""; }
            var args = "-hide_banner -nostdin -y " + input + " -t " + seconds.ToString("0.###", System.Globalization.CultureInfo.InvariantCulture)
                + " -map 0:v:0 -an -vf \"" + crop + ",fps=30,format=yuv420p\" -c:v libvpx-vp9 -deadline realtime -cpu-used 8 -row-mt 1 -b:v 6M -f webm \"" + output + ".part\"";
            return JobView(Start(key, exe, args, output, (job, file) => ToSlot(job, file, slot, title)));
        }
        if (exe != null)
        {
            var args = "-hide_banner -nostdin -y " + (p.Kind == "video" ? "-ss 1 " : "") + "-i \"" + source + "\" -frames:v 1 -vf \"" + crop + "\" -q:v 2 -f image2 -update 1 \"" + output + ".part\"";
            return JobView(Start(key, exe, args, output, (job, file) => ToSlot(job, file, slot, title), true));
        }
        if (p.Kind == "video") throw new InvalidOperationException("A still from a video needs the converter (ffmpeg), which is not set up.");
        var j = new Job();
        lock (gate) jobs[key] = j;
        try
        {
            using (var b = new Bitmap(source))
            using (var canvas = new Bitmap(w, h, PixelFormat.Format24bppRgb))
            {
                using (var g = Graphics.FromImage(canvas))
                {
                    g.InterpolationMode = InterpolationMode.HighQualityBicubic;
                    g.PixelOffsetMode = PixelOffsetMode.HighQuality;
                    g.DrawImage(b, new Rectangle(0, 0, w, h), new RectangleF((float)(rx * b.Width), (float)(ry * b.Height), (float)(rw * b.Width), (float)(rh * b.Height)), GraphicsUnit.Pixel);
                }
                SaveJpeg(canvas, output, 92);
            }
            ToSlot(j, output, slot, title);
        }
        // GDI+ says "Parameter is not valid" for a picture it cannot read (a WebP preview, say): put plainly instead.
        catch (Exception e) { j.Error = e is InvalidOperationException ? e.Message : e is ArgumentException || e is OutOfMemoryException ? "This wallpaper's picture cannot be read without the converter (ffmpeg). Choose another one." : "Making the copy failed."; }
        finally { j.Done = true; j.Progress = 1; j.At = DateTime.UtcNow; Changes.Bump(); }
        return JobView(j);
    }

    // Puts a finished copy into a background slot, as the Backgrounds library's own upload does (Server.Background):
    // media\bg-<slot>.<ext> with its name beside it, whatever the slot held before removed.
    static void ToSlot(Job job, string file, string slot, string title)
    {
        try
        {
            var dir = Path.Combine(Store.Dir, "media");
            Directory.CreateDirectory(dir);
            var ext = Path.GetExtension(file).ToLowerInvariant();
            foreach (var old in Directory.GetFiles(dir, "bg-" + slot + ".*").Where(x => !x.EndsWith(".tmp") && !x.EndsWith(".name"))) File.Delete(old);
            File.Move(file, Path.Combine(dir, "bg-" + slot + ext));
            var name = (title ?? "").Trim();
            if (name.Length > 40) name = name.Substring(0, 40);
            File.WriteAllText(Path.Combine(dir, "bg-" + slot + ".name"), name);
            job.Result = slot;
            job.Note = ext == ".webm" ? "A looping video" : "A picture";
            Log.Write("wallpapers: background " + slot + " set (" + new FileInfo(Path.Combine(dir, "bg-" + slot + ext)).Length / 1024 + " KB)");
        }
        finally { try { if (File.Exists(file)) File.Delete(file); } catch (Exception) { } }
    }

    // A finished keyboard copy goes into the Centerpiece skin library; the file made here is then removed.
    static void Hand(Job job, string file, string title, string ext, double seconds)
    {
        try
        {
            var bytes = File.ReadAllBytes(file);
            if (bytes.Length > 120L << 20) throw new InvalidOperationException("The skin came out over 120 MB. Choose Still image, or a shorter wallpaper.");
            var c = CenterpieceService.Instance;
            if (c == null) throw new InvalidOperationException("The keyboard part of the app is not running.");
            job.Result = c.AddWallpaperSkin(bytes, title, ext);
            job.Note = ext == "mp4" ? "A " + Math.Round(seconds) + " s loop, " + Math.Max(1, bytes.Length >> 20) + " MB" : "A still picture";
            Log.Write("wallpapers: made a keyboard skin (" + ext + ", " + bytes.Length / 1024 + " KB)");
        }
        finally { try { File.Delete(file); } catch (Exception) { } }
    }

    Job Start(string key, string exe, string args, string output, Action<Job, string> after, bool quick = false)
    {
        Job job;
        lock (gate)
        {
            if (jobs.TryGetValue(key, out job) && !job.Done) return job;
            job = new Job();
            jobs[key] = job;
        }
        var j = job;
        Directory.CreateDirectory(cache);
        new Thread(() =>
        {
            var part = output + ".part";
            string tail = "";
            var clock = Stopwatch.StartNew();
            try
            {
                using (var p = Process.Start(new ProcessStartInfo(exe, args) { UseShellExecute = false, CreateNoWindow = true, RedirectStandardError = true }))
                {
                    // A game may be running: the copy can wait its turn.
                    try { p.PriorityClass = ProcessPriorityClass.BelowNormal; } catch (Exception) { }
                    double total = 0;
                    string line;
                    var limit = Regex.Match(args, @" -t ([\d.]+)");
                    if (limit.Success) total = double.Parse(limit.Groups[1].Value, System.Globalization.CultureInfo.InvariantCulture);
                    while ((line = p.StandardError.ReadLine()) != null)
                    {
                        tail = line;
                        var d = Regex.Match(line, @"Duration: (\d+):(\d+):([\d.]+)");
                        // A video shorter than the -t limit ends sooner: its own length is the measure (a GIF or a looped input reports one pass, so not for those).
                        if (d.Success && (total == 0 || !args.Contains("-ignore_loop") && !args.Contains("-stream_loop") && Seconds(d) > 1 && Seconds(d) < total)) total = Seconds(d);
                        var t = Regex.Match(line, @"time=(\d+):(\d+):([\d.]+)");
                        if (t.Success && total > 0) j.Progress = Math.Min(0.99, Seconds(t) / total);
                    }
                    p.WaitForExit();
                    if (p.ExitCode != 0) throw new InvalidOperationException("ffmpeg stopped (" + p.ExitCode + "): " + tail);
                }
                if (File.Exists(output)) File.Delete(output);
                File.Move(part, output);
                Log.Write("wallpapers: " + key.Split(':')[0] + " copy made in " + Math.Round(clock.Elapsed.TotalSeconds, 1) + " s");
                if (after != null) after(j, output);
                Tidy();
            }
            catch (Exception e)
            {
                Log.Write("wallpapers: " + key.Split(':')[0] + " copy failed: " + e.Message);
                try { File.Delete(part); } catch (Exception) { }
                j.Error = e is ArgumentException || e is InvalidOperationException && !e.Message.StartsWith("ffmpeg") ? e.Message : "Making the copy failed. " + (quick ? "" : "Try Still image instead.");
            }
            finally { j.Progress = 1; j.Done = true; j.At = DateTime.UtcNow; Changes.Bump(); }
        }) { IsBackground = true, Name = "wallpaper copy" }.Start();
        return job;
    }

    static double Seconds(Match m)
    {
        return int.Parse(m.Groups[1].Value) * 3600 + int.Parse(m.Groups[2].Value) * 60 + double.Parse(m.Groups[3].Value, System.Globalization.CultureInfo.InvariantCulture);
    }

    // A video's length, from what ffmpeg says about it.
    static double Duration(string exe, string file)
    {
        try
        {
            using (var p = Process.Start(new ProcessStartInfo(exe, "-hide_banner -nostdin -i \"" + file + "\"") { UseShellExecute = false, CreateNoWindow = true, RedirectStandardError = true }))
            {
                var text = p.StandardError.ReadToEnd();
                p.WaitForExit(10000);
                var m = Regex.Match(text, @"Duration: (\d+):(\d+):([\d.]+)");
                return m.Success ? Seconds(m) : 0;
            }
        }
        catch (Exception) { return 0; }
    }

    // How long one pass of a GIF takes, from its frame delays (in 1/100 s; 0 or 1 is played as 1/10 s by browsers).
    // A GIF's width and height from its header (bytes 6-9), without decoding it; empty if it cannot be read.
    static Size GifSize(string file)
    {
        try
        {
            var head = new byte[10];
            using (var s = File.OpenRead(file)) if (s.Read(head, 0, 10) < 10) return Size.Empty;
            if (head[0] != 'G' || head[1] != 'I' || head[2] != 'F') return Size.Empty;
            return new Size(head[6] | head[7] << 8, head[8] | head[9] << 8);
        }
        catch (Exception) { return Size.Empty; }
    }

    static double GifLength(string file)
    {
        try
        {
            using (var b = Image.FromFile(file))
            {
                var item = b.PropertyItems.FirstOrDefault(x => x.Id == 0x5100);
                if (item == null) return 0;
                double total = 0;
                for (int i = 0; i + 3 < item.Value.Length; i += 4)
                {
                    var d = BitConverter.ToInt32(item.Value, i);
                    total += (d <= 1 ? 10 : d) / 100.0;
                }
                return total;
            }
        }
        catch (Exception) { return 0; }
    }

    // Keeps the copies for the panel under 6 GB, newest kept. Keyboard copies are removed once added to the library.
    static void Tidy()
    {
        try
        {
            long kept = 0;
            foreach (var f in new DirectoryInfo(cache).GetFiles().OrderByDescending(f => f.LastWriteTimeUtc))
            {
                kept += f.Length;
                if (kept > 6L << 30) f.Delete();
            }
        }
        catch (Exception) { }
    }

    // ---------- What showing it costs: the whole PC's processor and graphics use, sampled for a few seconds ----------

    [System.Runtime.InteropServices.DllImport("kernel32.dll")] static extern bool GetSystemTimes(out long idle, out long kernel, out long user);

    static object Measure(double seconds)
    {
        long i0, k0, u0, i1, k1, u1;
        GetSystemTimes(out i0, out k0, out u0);
        var gpu = new List<Tuple<string, PerformanceCounter>>();
        try
        {
            var cat = new PerformanceCounterCategory("GPU Engine");
            foreach (var n in cat.GetInstanceNames())
                if (n.Contains("engtype_3D") || n.Contains("engtype_VideoDecode"))
                    gpu.Add(Tuple.Create(n, new PerformanceCounter("GPU Engine", "Utilization Percentage", n, true)));
            foreach (var g in gpu) try { g.Item2.NextValue(); } catch (Exception) { }
        }
        catch (Exception) { gpu.Clear(); }
        Thread.Sleep((int)(seconds * 1000));
        GetSystemTimes(out i1, out k1, out u1);
        double busy = (k1 - k0) + (u1 - u0), idle = i1 - i0;
        var cpu = busy > 0 ? Math.Round(100 * (busy - idle) / busy, 1) : 0;
        // Each engine's use is the sum over processes; the busiest engine of each kind is reported.
        var engines = new Dictionary<string, double>();
        foreach (var g in gpu)
        {
            double v = 0;
            try { v = g.Item2.NextValue(); } catch (Exception) { }
            g.Item2.Dispose();
            var m = Regex.Match(g.Item1, @"(luid_\w+?_phys_\d+_eng_\d+)_engtype_(\w+)");
            if (!m.Success) continue;
            var k = m.Groups[2].Value + "|" + m.Groups[1].Value;
            engines[k] = (engines.ContainsKey(k) ? engines[k] : 0) + v;
        }
        Func<string, object> top = kind => { var x = engines.Where(e => e.Key.StartsWith(kind + "|")).Select(e => e.Value).DefaultIfEmpty(-1).Max(); return x < 0 ? null : (object)Math.Round(Math.Min(100, x), 1); };
        return J.O("cpu", cpu, "gpu", gpu.Count == 0 ? null : top("3D"), "decode", gpu.Count == 0 ? null : top("VideoDecode"));
    }
}

// The skin library takes wallpaper copies the same way as files chosen by hand (checked, kept, listed in the tile).
partial class CenterpieceService
{
    public string AddWallpaperSkin(byte[] bytes, string name, string ext)
    {
        var id = Import(bytes, name, ext);
        MarkFrom(id, "wallpaper"); // for the export's note about the wallpaper's art (CenterpieceExport.cs)
        Refresh();
        return id;
    }
}
