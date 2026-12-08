using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.IO;
using System.Linq;
using System.Net;
using System.Text;
using System.Threading;

// Local web server. It can run scripts, so every /api call needs the secret key, and it only answers on this PC.
static class Server
{
    public const int Port = 47820;
    public const string Url = "http://localhost:47820/";
    static readonly string ui = Path.Combine(AppDomain.CurrentDomain.BaseDirectory, "widget");
    static readonly HttpListener listener = new HttpListener();
    static long lastSeen = -60000;
    // Changes with every update, so an editor tab left open knows to refresh itself.
    static readonly string pages = new DirectoryInfo(ui).GetFiles("*", SearchOption.AllDirectories).Max(f => f.LastWriteTimeUtc.Ticks).ToString();

    static readonly Dictionary<string, string> types = new Dictionary<string, string> {
        { ".html", "text/html; charset=utf-8" }, { ".js", "text/javascript; charset=utf-8" }, { ".css", "text/css; charset=utf-8" },
        { ".svg", "image/svg+xml" }, { ".json", "application/json" } };

    // True while a dashboard is open; services rest otherwise.
    public static bool Active { get { return clock.ElapsedMilliseconds - Interlocked.Read(ref lastSeen) < 15000; } }
    static readonly Stopwatch clock = Stopwatch.StartNew();

    public static void Start()
    {
        listener.Prefixes.Add(Url);
        listener.Start();
        new Thread(() =>
        {
            while (listener.IsListening)
            {
                HttpListenerContext c;
                try { c = listener.GetContext(); }
                catch (HttpListenerException) { continue; }
                ThreadPool.QueueUserWorkItem(_ => Handle(c));
            }
        }) { IsBackground = true, Name = "server" }.Start();
    }

    static void Handle(HttpListenerContext c)
    {
        try
        {
            // Windows opens the port to the whole network, so turn away everything that is not this PC.
            if (!IPAddress.IsLoopback(c.Request.RemoteEndPoint.Address)) { c.Response.StatusCode = 403; return; }
            var path = c.Request.Url.AbsolutePath;
            if (path.StartsWith("/talk/")) Talk.Serve(c, path.Substring(6));
            else if (path == "/media/background") Background(c);
            else if (path == "/media/art") ArtCache.Serve(c);
            else if (path == "/media/web") WebFeed.Serve(c);
            else if (path == "/media/clip") Captures.Serve(c);
            else if (path == "/media/keyboard") CenterpieceService.Serve(c);
            else if (path == "/media/studio") CenterpieceService.ServeStudio(c);
            else if (path.StartsWith("/api/")) Api(c, path.Substring(5));
            else Page(c, path);
        }
        catch (HttpListenerException) { } // the dashboard closed mid-reply
        catch (Exception e) { Log.Write("request: " + e); }
        finally { try { c.Response.Close(); } catch (Exception) { } }
    }

    static void Reply(HttpListenerContext c, int status, string text, string type = "application/json")
    {
        var data = Encoding.UTF8.GetBytes(text);
        c.Response.StatusCode = status;
        c.Response.ContentType = type;
        c.Response.ContentLength64 = data.Length;
        c.Response.OutputStream.Write(data, 0, data.Length);
    }

    static void Api(HttpListenerContext c, string path)
    {
        var h = c.Response.Headers;
        h["Access-Control-Allow-Origin"] = "*";
        h["Access-Control-Allow-Headers"] = "X-Key, Content-Type";
        h["Access-Control-Allow-Methods"] = "GET, POST";
        h["Access-Control-Allow-Private-Network"] = "true";
        h["Access-Control-Max-Age"] = "7200";
        h["Cache-Control"] = "no-store";
        if (c.Request.HttpMethod == "OPTIONS") { c.Response.StatusCode = 204; return; }

        // The only calls without the key: a new screen asking to be let in, and checking whether it has been.
        try
        {
            if (path == "pair/start" && c.Request.HttpMethod == "POST") { Reply(c, 200, J.Text(Pairing.Start())); return; }
            if (path == "pair/check") { Reply(c, 200, J.Text(Pairing.Check(c.Request.QueryString["id"]))); return; }
        }
        catch (InvalidOperationException e) { Reply(c, 429, J.Text(J.O("error", e.Message))); return; }
        if (c.Request.Headers["X-Key"] != Store.Token) { Reply(c, 401, "{\"error\":\"This screen is not connected to the PC yet.\"}"); return; }

        object body = null;
        if (c.Request.HasEntityBody)
            using (var r = new StreamReader(c.Request.InputStream, Encoding.UTF8)) body = J.Parse(r.ReadToEnd());

        try
        {
            switch (path)
            {
                case "state":
                    Interlocked.Exchange(ref lastSeen, clock.ElapsedMilliseconds);
                    // ?want=a,b names the services the screen is showing; a screen that does not say gets them all.
                    var want = c.Request.QueryString["want"];
                    if (want == null) foreach (var s in Program.Services.Values) s.Want();
                    else foreach (var n in want.Split(',')) { Service s; if (Program.Services.TryGetValue(n, out s)) s.Want(); }
                    // ?after=N waits briefly for something newer, so changes reach the screen as they happen.
                    long after;
                    var version = long.TryParse(c.Request.QueryString["after"], out after) ? Changes.Wait(after, 1500) : Changes.Version;
                    var all = new Dictionary<string, object> { { "rev", Store.Revision }, { "pages", pages }, { "version", version } };
                    foreach (var s in Program.Services.Values) all[s.Name] = s.Snapshot;
                    all["pairing"] = Pairing.Waiting();
                    Reply(c, 200, J.Text(all));
                    break;
                case "pair/allow":
                    Pairing.Answer(J.S(body, "id"), J.B(body, "allow"));
                    Reply(c, 200, J.Text(J.O("pairing", Pairing.Waiting())));
                    break;
                case "frames":
                    var frames = ((CameraService)Program.Services["cameras"]).Frames(body);
                    c.Response.ContentType = "application/octet-stream";
                    c.Response.ContentLength64 = frames.Length;
                    c.Response.OutputStream.Write(frames, 0, frames.Length);
                    break;
                case "clip":
                    int page;
                    int.TryParse(c.Request.QueryString["page"], out page);
                    var shot = ((ClipService)Program.Services["clip"]).Picture(page);
                    if (shot == null) { c.Response.StatusCode = 204; break; }
                    c.Response.ContentType = "image/jpeg";
                    c.Response.ContentLength64 = shot.Length;
                    c.Response.OutputStream.Write(shot, 0, shot.Length);
                    break;
                case "config":
                    if (c.Request.HttpMethod == "POST")
                    {
                        // A screen saving over a layout it never saw (changed elsewhere since) is turned away; it reloads instead.
                        int seen;
                        if (int.TryParse(c.Request.QueryString["base"], out seen) && seen != Store.Revision)
                        {
                            Reply(c, 409, J.Text(J.O("error", "The layout changed on another screen.", "rev", Store.Revision)));
                            break;
                        }
                        Store.SaveConfig(body);
                    }
                    Reply(c, 200, J.Text(J.O("rev", Store.Revision, "config", c.Request.HttpMethod == "POST" ? null : Store.Config)));
                    break;
                case "backups":
                    // POST { save: "label" } | { restore: "name" } | { layout: {...} } | { open: true }
                    string made = null;
                    if (J.Get(body, "save") != null) made = Store.Backup(J.S(body, "save"));
                    if (J.Get(body, "restore") != null) Store.RestoreBackup(J.S(body, "restore"));
                    if (J.Get(body, "layout") != null) Store.Restore(J.Get(body, "layout"));
                    if (J.Get(body, "open") != null) { Directory.CreateDirectory(Store.BackupDir); Process.Start("explorer.exe", "\"" + Store.BackupDir + "\""); }
                    Reply(c, 200, J.Text(J.O("rev", Store.Revision, "made", made, "list", Store.Backups(), "folder", Store.BackupDir)));
                    break;
                case "costs":
                    // Processor time each service has used since the companion started, busiest first.
                    Reply(c, 200, J.Text(Program.Services.Values.OrderByDescending(s => s.CpuMs)
                        .Select(s => J.O("name", s.Name, "cpuMs", Math.Round(s.CpuMs), "reads", s.Reads, "wanted", s.Wanted, "always", s.AlwaysOn)).ToArray()));
                    break;
                case "log":
                    // What the panel saw (errors, the background video), as iCUE gives it no console.
                    var said = J.S(body, "text");
                    Log.Write("panel: " + (said.Length > 400 ? said.Substring(0, 400) : said));
                    Reply(c, 200, "{}");
                    break;
                case "do":
                    Service service;
                    if (!Program.Services.TryGetValue(J.S(body, "service"), out service)) throw new ArgumentException("Unknown service.");
                    var result = service.Do(J.S(body, "action"), J.Get(body, "args"));
                    service.Refresh();
                    Reply(c, 200, J.Text(J.O("result", result)));
                    break;
                default:
                    Reply(c, 404, "{\"error\":\"Not found\"}");
                    break;
            }
        }
        catch (HttpListenerException) { throw; }
        catch (Exception e)
        {
            Log.Write(path + " " + J.S(body, "service") + "." + J.S(body, "action") + ": " + e.Message);
            Reply(c, 500, J.Text(J.O("error", e.Message)));
        }
    }

    // Background videos and pictures: kept as files rather than in the layout, as they are far too big for it.
    // Five of each, in slots v1-v5 and p1-p5. GET ?list=1 lists them; POST ?slot=v2&ext=mp4&name=... with the file as
    // the body saves one (POST ?slot=v2&remove=1 deletes it); GET ?slot=v2 streams it in pieces, as video players ask for.
    // With no slot it means v1, the single video of earlier versions. A video element cannot send headers, so the key may come as ?key= too.
    static readonly Dictionary<string, string> videoTypes = new Dictionary<string, string> { { ".mp4", "video/mp4" }, { ".webm", "video/webm" }, { ".mov", "video/quicktime" }, { ".m4v", "video/mp4" } };
    static readonly Dictionary<string, string> pictureTypes = new Dictionary<string, string> { { ".jpg", "image/jpeg" }, { ".jpeg", "image/jpeg" }, { ".png", "image/png" }, { ".webp", "image/webp" } };
    static readonly string mediaDir = Path.Combine(Store.Dir, "media");

    static string SlotFile(string slot) { return Directory.GetFiles(mediaDir, "bg-" + slot + ".*").FirstOrDefault(f => !f.EndsWith(".name") && !f.EndsWith(".tmp")); }

    static void Background(HttpListenerContext c)
    {
        var h = c.Response.Headers;
        h["Access-Control-Allow-Origin"] = "*";
        h["Access-Control-Allow-Headers"] = "X-Key, Content-Type, Range";
        h["Access-Control-Allow-Methods"] = "GET, POST";
        h["Access-Control-Allow-Private-Network"] = "true";
        if (c.Request.HttpMethod == "OPTIONS") { c.Response.StatusCode = 204; return; }
        if ((c.Request.Headers["X-Key"] ?? c.Request.QueryString["key"]) != Store.Token) { Reply(c, 401, "{\"error\":\"Wrong key.\"}"); return; }
        Directory.CreateDirectory(mediaDir);
        // The one video of earlier versions becomes the first video slot.
        var legacy = Directory.GetFiles(mediaDir, "background.*").FirstOrDefault();
        if (legacy != null && SlotFile("v1") == null)
        {
            File.Move(legacy, Path.Combine(mediaDir, "bg-v1" + Path.GetExtension(legacy).ToLowerInvariant()));
            File.WriteAllText(Path.Combine(mediaDir, "bg-v1.name"), "Background video");
        }

        if (c.Request.QueryString["list"] != null)
        {
            var list = new List<object>();
            foreach (var slot in new[] { "v1", "v2", "v3", "v4", "v5", "p1", "p2", "p3", "p4", "p5" })
            {
                var file = SlotFile(slot);
                if (file == null) continue;
                var nameFile = Path.Combine(mediaDir, "bg-" + slot + ".name");
                list.Add(J.O("slot", slot, "name", File.Exists(nameFile) ? File.ReadAllText(nameFile) : "", "size", new FileInfo(file).Length, "at", new FileInfo(file).LastWriteTimeUtc.Ticks / 10000));
            }
            Reply(c, 200, J.Text(list.ToArray()));
            return;
        }

        var want = (c.Request.QueryString["slot"] ?? "v1").ToLowerInvariant();
        if (!System.Text.RegularExpressions.Regex.IsMatch(want, "^[vp][1-5]$")) { Reply(c, 400, "{\"error\":\"No such background slot.\"}"); return; }
        var picture = want[0] == 'p';
        var types = picture ? pictureTypes : videoTypes;
        var current = SlotFile(want);

        if (c.Request.HttpMethod == "POST")
        {
            string type;
            var ext = "." + (c.Request.QueryString["ext"] ?? "").ToLowerInvariant().Trim('.');
            var removing = c.Request.QueryString["remove"] != null;
            if (!removing && !types.TryGetValue(ext, out type)) { Reply(c, 400, picture ? "{\"error\":\"Choose a JPEG, PNG or WebP picture.\"}" : "{\"error\":\"Choose an MP4, WebM or MOV video.\"}"); return; }
            if (!removing)
            {
                if (c.Request.ContentLength64 > (picture ? 40L << 20 : 1L << 30)) { Reply(c, 413, picture ? "{\"error\":\"That picture is over 40 MB.\"}" : "{\"error\":\"That video is over 1 GB.\"}"); return; }
                var temp = Path.Combine(mediaDir, "bg-" + want + ".upload.tmp");
                using (var f = File.Create(temp)) c.Request.InputStream.CopyTo(f);
                // The iCUE screen plays WebM but not the H.264 most MP4 and MOV files hold, so make a WebM copy when ffmpeg is set up.
                if (!picture && ext != ".webm")
                {
                    var webm = Path.Combine(mediaDir, "bg-" + want + ".webm.tmp");
                    var made = false;
                    try { made = ClipConvert.Background(temp, webm); }
                    catch (Exception e) { Log.Write("background video: " + e.Message); }
                    if (made) { File.Delete(temp); temp = webm; ext = ".webm"; Log.Write("background video converted to WebM"); }
                    else if (c.Request.QueryString["needWebm"] != null)
                    {
                        // The editor can convert it itself instead.
                        File.Delete(temp);
                        Reply(c, 415, "{\"error\":\"convert\"}");
                        return;
                    }
                }
                foreach (var old in Directory.GetFiles(mediaDir, "bg-" + want + ".*").Where(x => !x.EndsWith(".tmp") && !x.EndsWith(".name"))) File.Delete(old);
                File.Move(temp, Path.Combine(mediaDir, "bg-" + want + ext));
                File.WriteAllText(Path.Combine(mediaDir, "bg-" + want + ".name"), (c.Request.QueryString["name"] ?? "").Trim());
                Log.Write("background " + want + " saved (" + new FileInfo(Path.Combine(mediaDir, "bg-" + want + ext)).Length / 1024 + " KB)");
            }
            else foreach (var old in Directory.GetFiles(mediaDir, "bg-" + want + ".*")) File.Delete(old);
            Reply(c, 200, "{\"ok\":true}");
            return;
        }
        if (current == null) { Reply(c, 404, "{\"error\":\"Nothing in that background slot.\"}"); return; }
        var size = new FileInfo(current).Length;
        long start = 0, end = size - 1;
        var range = c.Request.Headers["Range"];
        if (range != null && range.StartsWith("bytes="))
        {
            var parts = range.Substring(6).Split(',')[0].Split('-');
            long a, b;
            if (parts[0] == "" && long.TryParse(parts[1], out b)) start = Math.Max(0, size - b);
            else
            {
                if (long.TryParse(parts[0], out a)) start = a;
                if (parts.Length > 1 && long.TryParse(parts[1], out b)) end = Math.Min(b, size - 1);
            }
            if (start >= size) { c.Response.StatusCode = 416; h["Content-Range"] = "bytes */" + size; return; }
            c.Response.StatusCode = 206;
            h["Content-Range"] = "bytes " + start + "-" + end + "/" + size;
        }
        c.Response.ContentType = types[Path.GetExtension(current).ToLowerInvariant()];
        h["Accept-Ranges"] = "bytes";
        // The address changes with each new video (?v=), so the player may keep what it has.
        h["Cache-Control"] = "private, max-age=31536000";
        c.Response.ContentLength64 = end - start + 1;
        if (c.Request.HttpMethod == "HEAD") return;
        using (var f = new FileStream(current, FileMode.Open, FileAccess.Read, FileShare.ReadWrite | FileShare.Delete))
        {
            f.Seek(start, SeekOrigin.Begin);
            var buffer = new byte[1 << 16];
            long left = end - start + 1;
            int n;
            while (left > 0 && (n = f.Read(buffer, 0, (int)Math.Min(buffer.Length, left))) > 0) { c.Response.OutputStream.Write(buffer, 0, n); left -= n; }
        }
    }

    // The editor page. Only this page carries the key, and other sites can neither read nor frame it.
    static void Page(HttpListenerContext c, string path)
    {
        // The video page holds no key, so the widget may show it in a frame.
        if (path != "/video.html") c.Response.Headers["X-Frame-Options"] = "DENY";
        c.Response.Headers["Cache-Control"] = "no-store";
        if (path == "/") path = "/index.html";
        var file = Path.GetFullPath(Path.Combine(ui, path.TrimStart('/')));
        string type;
        if (!file.StartsWith(ui + Path.DirectorySeparatorChar) || !File.Exists(file) || !types.TryGetValue(Path.GetExtension(file), out type))
        {
            Reply(c, 404, "Not found", "text/plain");
            return;
        }
        var text = File.ReadAllText(file);
        if (path == "/index.html") text = text.Replace("<script src=\"scripts/key.js\"></script>", "<script>window.CC_KEY='" + Store.Token + "';</script>");
        Reply(c, 200, text, type);
    }
}

// ---------- Pairing: how the iCUE widget gets the key without it being in the download ----------
// The widget asks to connect and shows a 6-digit code; the same code shows in the editor on this PC,
// and only once someone there chooses Allow does the widget receive the key. Requests end after 10 minutes.
static class Pairing
{
    class Ask { public string Id, Code; public DateTime At; public bool Allowed; }
    static readonly List<Ask> asks = new List<Ask>();
    static readonly System.Security.Cryptography.RandomNumberGenerator rng = System.Security.Cryptography.RandomNumberGenerator.Create();

    static void Prune() { asks.RemoveAll(a => (DateTime.Now - a.At).TotalMinutes > 10); }

    public static object Start()
    {
        Ask ask;
        lock (asks)
        {
            Prune();
            if (asks.Count >= 5) throw new InvalidOperationException("Too many screens are waiting to connect. Try again in a few minutes.");
            var bytes = new byte[20];
            rng.GetBytes(bytes);
            ask = new Ask { Id = BitConverter.ToString(bytes, 0, 16).Replace("-", "").ToLowerInvariant(), Code = (BitConverter.ToUInt32(bytes, 16) % 1000000).ToString("000000"), At = DateTime.Now };
            asks.Add(ask);
        }
        Changes.Bump();
        Program.Notify("A screen wants to connect", "Code " + ask.Code.Substring(0, 3) + " " + ask.Code.Substring(3) + ". Click here to allow it.");
        return J.O("id", ask.Id, "code", ask.Code);
    }

    public static object Check(string id)
    {
        lock (asks)
        {
            Prune();
            var ask = asks.FirstOrDefault(a => a.Id == id);
            if (ask == null) return J.O("status", "gone");
            if (!ask.Allowed) return J.O("status", "waiting");
            asks.Remove(ask); // the key goes out once
            return J.O("status", "allowed", "key", Store.Token);
        }
    }

    public static object[] Waiting()
    {
        lock (asks)
        {
            Prune();
            return asks.Where(a => !a.Allowed).Select(a => (object)J.O("id", a.Id, "code", a.Code)).ToArray();
        }
    }

    public static void Answer(string id, bool allow)
    {
        Ask ask;
        lock (asks)
        {
            ask = asks.FirstOrDefault(a => a.Id == id);
            if (ask == null) throw new ArgumentException("That request has ended. The screen will show a new code.");
            if (allow) ask.Allowed = true; else asks.Remove(ask);
        }
        Log.Write("pairing: code " + ask.Code + (allow ? " allowed" : " ignored") + " in the editor");
        Changes.Bump();
    }
}
