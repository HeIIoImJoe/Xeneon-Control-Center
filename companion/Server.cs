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
        StartPlayer();
    }

    // ---------- The stream player page on its own port ----------
    // stream.html loads Twitch's embed script. On this port it would run in the same origin as the panel, which carries
    // the key, so it could read the key from the panel around it. On its own port it is another origin: it can still be
    // framed by the panel (Twitch accepts "localhost" as its parent whatever the port) but can read nothing of the panel's.
    // Apart from 47820 and the ports 47822-47830 used elsewhere. Its own listener, so a busy port leaves the panel working.
    public const string PlayerUrl = "http://localhost:47831/";
    static readonly HttpListener player = new HttpListener();

    static void StartPlayer()
    {
        try
        {
            player.Prefixes.Add(PlayerUrl);
            player.Start();
        }
        catch (Exception e) { Log.Write("stream player port: " + e.Message); return; }
        new Thread(() =>
        {
            while (player.IsListening)
            {
                HttpListenerContext c;
                try { c = player.GetContext(); }
                catch (HttpListenerException) { continue; }
                ThreadPool.QueueUserWorkItem(_ =>
                {
                    try
                    {
                        if (!IPAddress.IsLoopback(c.Request.RemoteEndPoint.Address)) { c.Response.StatusCode = 403; return; }
                        if (c.Request.Url.AbsolutePath == "/stream.html") Page(c, "/stream.html");
                        else Reply(c, 404, "Not found", "text/plain"); // only the player: never the panel, its key or the API
                    }
                    catch (HttpListenerException) { }
                    catch (Exception e) { Log.Write("stream player: " + e.Message); }
                    finally { try { c.Response.Close(); } catch (Exception) { } }
                });
            }
        }) { IsBackground = true, Name = "stream-player" }.Start();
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
            else if (path == "/media/wallpaper") WallpaperService.Serve(c); // Wallpaper Engine wallpapers and Workshop previews (companion\Wallpapers.cs)
            else if (path == "/media/photo") PhotoService.Serve(c); // the screensaver's photos, by id, from the one folder chosen (companion\Photos.cs)
            else if (path == "/media/streams") StreamsService.Media(c); // Twitch and Kick pictures (companion\Streams.cs)
            else if (path == "/media/discord") DiscordService.Media(c); // pictures in Discord messages, from Discord's hosts (companion\Discord.cs)
            else if (path == "/auth/kick") StreamsService.KickCallback(c); // Kick sends the browser back here after its sign-in
            // Plugin files need no key: they run sandboxed and could not use one (companion\Plugins.cs).
            else if (path.StartsWith("/plugins/")) PluginService.Serve(c, path.Substring(9));
            // The skin maker connector in the person's Claude app, with its own key (companion\SkinMaker.cs).
            else if (path.StartsWith("/api/skinmaker/")) CenterpieceService.ServeMaker(c, path.Substring(15));
            else if (path.StartsWith("/api/")) Api(c, path.Substring(5));
            else if (path == "/stream.html") Reply(c, 404, "Not found", "text/plain"); // only on its own port (StartPlayer)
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

    // An Origin header naming a web site (or a browser extension) other than this app's own page.
    static bool WebPage(string origin)
    {
        origin = (origin ?? "").Trim();
        if (origin == "" || origin == "null") return false;
        Uri u;
        if (!Uri.TryCreate(origin, UriKind.Absolute, out u)) return true;
        // The same rule as pairing (Pairing.Who): other schemes are this PC's own programs (iCUE's widget page among them).
        var scheme = u.Scheme.ToLowerInvariant();
        if (!(scheme == "http" || scheme == "https" || scheme == "ws" || scheme == "wss" || scheme.EndsWith("-extension"))) return false;
        return !(scheme == "http" && u.Host.ToLowerInvariant() == "localhost" && u.Port == Port);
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

        // The only calls without the key: a new screen asking to be let in, checking on it, and typing the code that this
        // PC shows (companion\Pairing.cs).
        try
        {
            if (path == "pair/start" && c.Request.HttpMethod == "POST")
            {
                string refused;
                var from = Pairing.Who(c.Request, out refused);
                if (refused != null) { Reply(c, 403, J.Text(J.O("error", refused))); return; }
                if (c.Request.QueryString["pad"] != "1") { Reply(c, 200, J.Text(Pairing.StartOld())); return; } // a widget from before 2.43
                Reply(c, 200, J.Text(Pairing.Start(from, (c.Request.Headers["Origin"] ?? "") + "|" + (c.Request.UserAgent ?? ""))));
                return;
            }
            if (path == "pair/show-file" && c.Request.HttpMethod == "POST")
            {
                var buffer = new char[256];
                int got;
                using (var r = new StreamReader(c.Request.InputStream, Encoding.UTF8)) got = r.ReadBlock(buffer, 0, buffer.Length);
                object asked = null;
                try { asked = J.Parse(new string(buffer, 0, got)); } catch (Exception) { }
                if (Pairing.ShowFile(J.S(asked, "id"))) Reply(c, 200, J.Text(J.O("ok", true)));
                else Reply(c, 409, J.Text(J.O("error", "Ask for a new code first.")));
                return;
            }
            if (path == "pair/check") { Reply(c, 200, J.Text(Pairing.Check(c.Request.QueryString["id"]))); return; }
            if (path == "pair/answer" && c.Request.HttpMethod == "POST")
            {
                var buffer = new char[1024];
                int got;
                using (var r = new StreamReader(c.Request.InputStream, Encoding.UTF8)) got = r.ReadBlock(buffer, 0, buffer.Length);
                object answer = null;
                try { answer = J.Parse(new string(buffer, 0, got)); } catch (Exception) { }
                Reply(c, 200, J.Text(Pairing.Answer(J.S(answer, "id"), J.S(answer, "code"))));
                return;
            }
        }
        catch (InvalidOperationException e) { Reply(c, 429, J.Text(J.O("error", e.Message))); return; }
        // Keyed calls never come from a web page: the panel is this app's own page, the iCUE widget (a file page, Origin
        // null or file:) or a program. So a key that leaked somewhere still cannot be used by a site the person visits.
        if (WebPage(c.Request.Headers["Origin"])) { Reply(c, 403, "{\"error\":\"Web pages cannot use this PC's controls.\"}"); return; }
        if (c.Request.Headers["X-Key"] != Store.Token) { Reply(c, 401, "{\"error\":\"This screen is not connected to the PC yet.\"}"); return; }
        if (path == "pack") { PackService.Transfer(c); return; } // a layout pack's bytes, up or down (companion\Packs.cs)

        object body = null;
        if (c.Request.HasEntityBody)
            using (var r = new StreamReader(c.Request.InputStream, Encoding.UTF8)) body = J.Parse(r.ReadToEnd());

        try
        {
            switch (path)
            {
                case "state":
                    Interlocked.Exchange(ref lastSeen, clock.ElapsedMilliseconds);
                    // ?want=a,b names the services the screen is showing ("want=" for none); a screen that does not say gets
                    // them all. "ping" is no service of its own but the part of "system" that asks the internet.
                    var want = c.Request.QueryString["want"];
                    if (want == null) foreach (var s in Program.Services.Values) s.Want();
                    else foreach (var n in want.Split(','))
                    {
                        Service s;
                        if (!Program.Services.TryGetValue(n == "ping" ? "system" : n, out s)) continue;
                        if (n == "ping") s.Want(); else s.WantRead();
                    }
                    // ?after=N waits briefly for something newer, so changes reach the screen as they happen.
                    long after;
                    var version = long.TryParse(c.Request.QueryString["after"], out after) ? Changes.Wait(after, 1500) : Changes.Version;
                    // Each service's JSON was written when it was read (Service.SnapshotText), so it is pieced together here
                    // rather than every service written again for each reply.
                    var head = J.Text(new Dictionary<string, object> { { "rev", Store.Revision }, { "pages", pages }, { "version", version } });
                    var all = new StringBuilder(head, 0, head.Length - 1, 1 << 16);
                    foreach (var s in Program.Services.Values) all.Append(',').Append(J.Text(s.Name)).Append(':').Append(s.SnapshotText);
                    // Which of them are new since "after", so a screen need not draw again for one it does not show. (An "after"
                    // from before this app restarted says nothing.)
                    if (after > 0 && after <= version) all.Append(",\"changed\":").Append(J.Text(Program.Services.Values.Where(s => s.TextVersion > after).Select(s => (object)s.Name).ToArray()));
                    all.Append(",\"pairing\":").Append(J.Text(Pairing.Waiting())).Append('}');
                    Reply(c, 200, all.ToString());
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
                        if (!Store.SaveConfig(body, int.TryParse(c.Request.QueryString["base"], out seen) ? seen : (int?)null))
                        {
                            Reply(c, 409, J.Text(J.O("error", "The layout changed on another screen.", "rev", Store.Revision)));
                            break;
                        }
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
                case "typing":
                    // The panel says a text box has the focus (or no longer has), so a tap there may keep the keyboard.
                    Standalone.Typing(J.B(body, "on"));
                    Reply(c, 200, "{}");
                    break;
                case "do":
                    Service service;
                    if (!Program.Services.TryGetValue(J.S(body, "service"), out service)) throw new ArgumentException("Unknown service.");
                    var result = service.Do(J.S(body, "action"), J.Get(body, "args"));
                    if (!service.OnlyAsks(J.S(body, "action"))) service.Refresh();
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
        if (path != "/video.html" && path != "/stream.html") c.Response.Headers["X-Frame-Options"] = "DENY"; // stream.html: the Twitch and Kick player, on its own port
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
