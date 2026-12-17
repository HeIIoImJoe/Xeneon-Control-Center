using System;
using System.Collections.Generic;
using System.IO;
using System.IO.Compression;
using System.Linq;
using System.Net;
using System.Security.Cryptography;
using System.Text;
using System.Text.RegularExpressions;
using System.Threading;

// ---------- Community skins: made by people who use the app, posted by the app's maker ----------
// Browse: a list signed with the project's key (community.json and community.json.sig) on the "skins-community" GitHub
// release, next to each skin's .pak, picture and preview. The app takes the list only when its signature checks and its
// version is not older than the one it has; every file is kept only with exactly the size and SHA-256 the list gives.
// Each entry shows the name its creator chose for the list, and nothing else about them.
// Submit: a skin from "Your skins" is checked for anything from this PC (the same check publish.ps1 runs), then saved
// with its details as one .zip in Documents\Xeneon Control Center\Community submissions, for the person to send to the
// app's maker in a Discord DM. Nothing is uploaded from here. The maker posts it with post-community-skin.ps1.
partial class CenterpieceService
{
    const string CommunityUrl = "https://github.com/" + UpdateService.Repo + "/releases/download/skins-community/";
    // Where submissions go: the maker's Discord. Set from the signed list's "contact" when it has one; this is the
    // built-in fallback for before the list is posted. Discord has no link that opens a DM from a user name, so without a
    // link the button opens Discord itself (DiscordApp) and the name is shown and copied.
    const string ContactName = "JoeOG", ContactUrl = "https://discord.com/users/532534994820923393", DiscordApp = "https://discord.com/app";
    const string CommunitySigned = "xcc-community-index\n"; // signed with the text, so this signature means nothing elsewhere
    const long CommunityMaxPak = 64L << 20;
    static readonly string communityDir = Path.Combine(Store.Dir, "skins-community");
    static readonly string communityMedia = Path.Combine(communityDir, "media");
    static readonly string submissionsHome = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.MyDocuments), "Xeneon Control Center", "Community submissions");
    static readonly object comGate = new object();
    static object comIndex;          // the list in use (parsed), or null
    static int comVersion;
    static bool comLoading;
    static string comError = "";
    static DateTime comChecked = DateTime.MinValue;

    object CommunityDo(string action, object args)
    {
        switch (action)
        {
            case "community": return CommunityView(J.B(args, "refresh"));
            case "communityDownload": return CommunityDownload(J.S(args, "id"));
            case "communityAdd": return CommunityAdd(J.S(args, "id"));
            case "communityRemove": return CommunityRemove(J.S(args, "id"));
            case "communitySubmitInfo": return SubmitInfo(J.S(args, "id"));
            case "communitySubmit": return Submit(args);
            case "communityFolder": OpenSubmissions(); return null;
            case "communityContact": OpenContact(); return null;
        }
        throw new ArgumentException("Unknown action.");
    }

    // ---------- The list ----------

    static bool ComFile(string name, params string[] types)
    {
        return Regex.IsMatch(name ?? "", @"^[a-z0-9][a-z0-9_-]{0,79}(\.[0-9]+)*\.[a-z0-9]{2,4}$") && types.Contains(Path.GetExtension(name).TrimStart('.'));
    }

    static bool ComHash(object x) { return Regex.IsMatch(J.S(x, "sha256"), "^[0-9a-f]{64}$"); }

    // The entries that are well formed. Anything odd is left out rather than shown.
    static List<Dictionary<string, object>> CommunityItems()
    {
        object index; lock (comGate) index = comIndex;
        var list = new List<Dictionary<string, object>>();
        if (index == null) return list;
        foreach (var x in J.A(index, "items").OfType<Dictionary<string, object>>().Take(500))
        {
            var id = J.S(x, "id");
            if (!Regex.IsMatch(id, "^[a-z0-9][a-z0-9-]{0,39}$") || list.Any(y => J.S(y, "id") == id)) continue;
            if (!Regex.IsMatch(J.S(x, "asset"), AssetPattern) || !ComHash(x)) continue;
            long size = (long)J.N(x, "size");
            if (size <= 0 || size > CommunityMaxPak) continue;
            list.Add(x);
        }
        return list;
    }

    static Dictionary<string, object> CommunityItem(string id) { return CommunityItems().FirstOrDefault(x => J.S(x, "id") == id); }

    // A picture or preview the list names: { file, size, sha256 }, with limits (3 MB pictures, 16 MB previews).
    static Dictionary<string, object> ComMediaEntry(Dictionary<string, object> x, string what)
    {
        var m = J.Get(x, what) as Dictionary<string, object>;
        if (m == null || !ComHash(m)) return null;
        long size = (long)J.N(m, "size");
        if (size <= 0 || size > (what == "video" ? 16L << 20 : 3L << 20)) return null;
        if (!ComFile(J.S(m, "file"), what == "video" ? new[] { "mp4" } : new[] { "jpg", "png" })) return null;
        return m;
    }

    static string ComMediaPath(Dictionary<string, object> x, string what)
    {
        var m = ComMediaEntry(x, what);
        if (m == null) return null;
        var file = Path.Combine(communityMedia, J.S(m, "file"));
        try { return File.Exists(file) && new FileInfo(file).Length == (long)J.N(m, "size") ? file : null; } catch (Exception) { return null; }
    }

    static string ComPakPath(Dictionary<string, object> x) { return Path.Combine(communityDir, J.S(x, "asset")); }

    static bool ComDownloaded(Dictionary<string, object> x)
    {
        try { var f = new FileInfo(ComPakPath(x)); return f.Exists && f.Length == (long)J.N(x, "size"); } catch (Exception) { return false; }
    }

    object CommunityView(bool refresh)
    {
        lock (comGate)
        {
            if (comIndex == null && comChecked == DateTime.MinValue) LoadCachedIndex();
            // Looked for again after 20 minutes, or when the person taps Refresh (not more than once a minute).
            var age = DateTime.UtcNow - comChecked;
            if (!comLoading && (age > TimeSpan.FromMinutes(20) || (refresh && age > TimeSpan.FromMinutes(1))))
            {
                comLoading = true; comChecked = DateTime.UtcNow;
                new Thread(FetchIndex) { IsBackground = true, Name = "community-list" }.Start();
            }
        }
        var library = new HashSet<string>(Library().OfType<Dictionary<string, object>>().Select(x => J.S(x, "id")));
        var items = CommunityItems().Select(x =>
        {
            var id = J.S(x, "id");
            var state = IncludedDownloadState("com:" + id, x);
            var controls = J.A(x, "controls").OfType<object[]>().Where(c => c.Length == 2).Take(12)
                .Select(c => (object)new object[] { IncText(Convert.ToString(c[0]), 40), IncText(Convert.ToString(c[1]), 120) }).ToArray();
            return (object)J.O("id", id, "name", IncText(J.S(x, "name"), 60), "creator", IncText(J.S(x, "creator"), 32), "kind", J.S(x, "kind") == "game" ? "game" : "skin",
                "version", IncText(J.S(x, "version"), 20), "description", IncText(J.S(x, "description"), 400), "interact", IncText(J.S(x, "interact"), 400),
                "controls", controls, "credits", IncText(J.S(x, "credits"), 300), "license", IncText(J.S(x, "license"), 60), "added", IncText(J.S(x, "added"), 10),
                "fps", IncText(J.S(x, "fps"), 20), "size", (long)J.N(x, "size"), "downloaded", ComDownloaded(x),
                "downloading", (bool)state[0], "progress", state[1], "error", state[2],
                "picture", ComMediaPath(x, "picture") != null, "video", ComMediaPath(x, "video") != null,
                "inLibrary", library.Contains(J.S(x, "sha256").Substring(0, 16)));
        }).ToArray();
        lock (comGate)
            return J.O("loading", comLoading, "error", comError, "listed", comIndex != null, "items", items, "contact", ContactView());
    }

    // The maker's Discord, from the signed list or built in: a name to look up and, when there is one, a link that opens it.
    static object ContactView()
    {
        string name = ContactName, url = ContactUrl;
        object index; lock (comGate) index = comIndex;
        if (index != null && J.Get(index, "contact") is Dictionary<string, object>) { name = J.S(index, "contact.name"); url = J.S(index, "contact.url"); }
        if (!Regex.IsMatch(name ?? "", @"^[A-Za-z0-9_.]{2,32}$")) name = "";
        if (!ContactLink(url)) url = "";
        return name == "" && url == "" ? null : J.O("name", name, "url", url != "");
    }

    static bool ContactLink(string url)
    {
        return Regex.IsMatch(url ?? "", @"^https://(discord\.com/users/[0-9]{5,25}|discord\.gg/[A-Za-z0-9-]{2,40}|discord\.com/invite/[A-Za-z0-9-]{2,40})$");
    }

    void OpenContact()
    {
        string url = ContactUrl;
        object index; lock (comGate) index = comIndex;
        if (index != null && J.Get(index, "contact") is Dictionary<string, object>) url = J.S(index, "contact.url");
        if (!ContactLink(url)) url = DiscordApp; // Discord itself: the person finds the name shown and sends it there
        // A profile link opens in the Discord app when it is installed (its Message button starts the DM), else in the browser.
        var user = Regex.Match(url, "^https://discord\\.com/users/([0-9]{5,25})$");
        if (user.Success)
            try { System.Diagnostics.Process.Start(new System.Diagnostics.ProcessStartInfo("discord://-/users/" + user.Groups[1].Value) { UseShellExecute = true }); return; }
            catch (Exception) { } // no Discord app on this PC
        System.Diagnostics.Process.Start(new System.Diagnostics.ProcessStartInfo(url) { UseShellExecute = true });
    }

    // The signed text: the list as UTF-8 without a byte-order mark and with \n line ends.
    static bool CommunityVerify(byte[] bytes, string sigBase64, out string text)
    {
        text = Encoding.UTF8.GetString(bytes).TrimStart('\uFEFF').Replace("\r", "");
        try
        {
            var sig = Convert.FromBase64String((sigBase64 ?? "").Trim());
            using (var rsa = new RSACryptoServiceProvider())
            {
                rsa.PersistKeyInCsp = false;
                rsa.FromXmlString(Scrapers.PublicKey);
                return rsa.VerifyData(Encoding.UTF8.GetBytes(CommunitySigned + text), "SHA256", sig);
            }
        }
        catch (Exception) { return false; }
    }

    // Under comGate. The copy kept from last time, if it still checks.
    static void LoadCachedIndex()
    {
        try
        {
            var file = Path.Combine(communityDir, "community.json");
            if (!File.Exists(file) || !File.Exists(file + ".sig")) return;
            string text;
            if (!CommunityVerify(File.ReadAllBytes(file), File.ReadAllText(file + ".sig"), out text)) return;
            var parsed = J.Parse(text);
            if (J.S(parsed, "format") != "xcc-community-index") return;
            comIndex = parsed; comVersion = (int)J.N(parsed, "version");
        }
        catch (Exception e) { Log.Write("community: the kept list could not be read: " + e.Message); }
    }

    static byte[] ComGet(string url, long most)
    {
        var w = (HttpWebRequest)WebRequest.Create(url);
        w.UserAgent = "XeneonControlCenter/" + UpdateService.Current;
        w.Timeout = 20000; w.ReadWriteTimeout = 20000;
        using (var resp = w.GetResponse())
        using (var input = resp.GetResponseStream())
        using (var output = new MemoryStream())
        {
            var buffer = new byte[65536]; int n;
            while ((n = input.Read(buffer, 0, buffer.Length)) > 0) { output.Write(buffer, 0, n); if (output.Length > most) throw new ArgumentException("too large"); }
            return output.ToArray();
        }
    }

    static void FetchIndex()
    {
        string problem = "";
        try
        {
            var json = ComGet(CommunityUrl + "community.json", 4L << 20);
            var sig = Encoding.ASCII.GetString(ComGet(CommunityUrl + "community.json.sig", 4096));
            string text;
            if (!CommunityVerify(json, sig, out text))
            {
                // Most often the list and its signature were caught half-way through a post: looked at again in a minute.
                problem = "The community list on GitHub is not signed by the app's maker, so it was not used.";
                lock (comGate) comChecked = DateTime.UtcNow - TimeSpan.FromMinutes(19);
            }
            else
            {
                var parsed = J.Parse(text);
                int v = (int)J.N(parsed, "version");
                if (J.S(parsed, "format") != "xcc-community-index") problem = "The community list on GitHub could not be read.";
                else
                {
                    bool take;
                    lock (comGate) { take = v >= comVersion; if (take) { comIndex = parsed; comVersion = v; } }
                    if (take)
                    {
                        Directory.CreateDirectory(communityDir);
                        var file = Path.Combine(communityDir, "community.json");
                        File.WriteAllBytes(file + ".new", json);
                        File.WriteAllText(file + ".sig", sig.Trim());
                        if (File.Exists(file)) File.Delete(file);
                        File.Move(file + ".new", file);
                    }
                    else Log.Write("community: GitHub's list is older than the one kept, so the kept one stays");
                }
            }
        }
        catch (WebException e)
        {
            var status = e.Response as HttpWebResponse;
            // No list posted yet: not an error, there are just none.
            if (status != null && status.StatusCode == HttpStatusCode.NotFound) problem = "";
            else problem = status != null ? "GitHub answered " + (int)status.StatusCode + ". Try again later." : "Could not reach GitHub. The community list needs an internet connection.";
        }
        catch (Exception e) { problem = "The community list could not be read."; Log.Write("community: list: " + e.Message); }
        lock (comGate) { comError = problem; comLoading = false; }
        Changes.Bump();
        FetchMedia();
    }

    // Pictures and previews, after the list: each kept only with the size and SHA-256 the list gives.
    static void FetchMedia()
    {
        foreach (var x in CommunityItems())
            foreach (var what in new[] { "picture", "video" })
            {
                var m = ComMediaEntry(x, what);
                if (m == null || ComMediaPath(x, what) != null) continue;
                try
                {
                    var bytes = ComGet(CommunityUrl + J.S(m, "file"), (long)J.N(m, "size"));
                    string sum;
                    using (var sha = SHA256.Create()) sum = string.Concat(sha.ComputeHash(bytes).Select(b => b.ToString("x2")));
                    if (bytes.Length != (long)J.N(m, "size") || sum != J.S(m, "sha256")) { Log.Write("community: " + J.S(m, "file") + " does not match the list"); continue; }
                    Directory.CreateDirectory(communityMedia);
                    File.WriteAllBytes(Path.Combine(communityMedia, J.S(m, "file")), bytes);
                    Changes.Bump();
                }
                catch (Exception e) { Log.Write("community: " + J.S(m, "file") + ": " + e.Message); }
            }
    }

    // ---------- Download, add, install, remove ----------

    object CommunityDownload(string id)
    {
        var x = CommunityItem(id);
        if (x == null) throw new ArgumentException("That community skin is not in the list any more.");
        if (ComDownloaded(x)) return null;
        IncDownload d;
        lock (incGate)
        {
            if (incDownloads.TryGetValue("com:" + id, out d) && d.Running) return null;
            d = new IncDownload { Running = true, Total = (long)J.N(x, "size") };
            incDownloads["com:" + id] = d;
        }
        Changes.Bump();
        new Thread(() =>
        {
            try
            {
                long last = 0;
                DownloadIncluded(x, CommunityUrl, (done, total) =>
                {
                    lock (incGate) { d.Done = done; d.Total = total; }
                    if (done - last > total / 50) { last = done; Changes.Bump(); }
                }, communityDir);
                lock (incGate) { d.Error = null; d.Running = false; }
                Log.Write("community: downloaded " + J.S(x, "asset"));
            }
            catch (Exception e)
            {
                lock (incGate) { d.Error = e is ArgumentException ? e.Message : "The download did not finish. Try again."; d.Running = false; }
                Log.Write("community: download of " + J.S(x, "asset") + " failed: " + e.Message);
            }
            Changes.Bump();
        }) { IsBackground = true, Name = "community-download" }.Start();
        return null;
    }

    // The downloaded file, checked against the list again: a damaged or swapped file is never written to the keyboard.
    static byte[] CommunityBytes(Dictionary<string, object> x)
    {
        var file = ComPakPath(x);
        var info = new FileInfo(file);
        if (!info.Exists) throw new ArgumentException("\"" + J.S(x, "name") + "\" is not downloaded yet. Tap Download first.");
        if (info.Length > CommunityMaxPak) throw new ArgumentException("That community skin is too large.");
        var bytes = File.ReadAllBytes(file);
        string sum;
        using (var sha = SHA256.Create()) sum = string.Concat(sha.ComputeHash(bytes).Select(b => b.ToString("x2")));
        if (sum != J.S(x, "sha256")) throw new ArgumentException("\"" + J.S(x, "name") + "\" in your downloads is damaged. Remove the download and download it again.");
        return Prepare(bytes, "pak");
    }

    string CommunityAdd(string id)
    {
        var x = CommunityItem(id);
        if (x == null) throw new ArgumentException("That community skin is not in the list any more.");
        string added;
        lock (libraryGate) added = Keep(CommunityBytes(x), J.S(x, "name"), "pak");
        lock (gate) note = "\"" + J.S(x, "name") + "\" is in your skins.";
        Changes.Bump();
        return added;
    }

    object CommunityRemove(string id)
    {
        var x = CommunityItem(id);
        if (x == null) throw new ArgumentException("That community skin is not in the list any more.");
        lock (incGate) { IncDownload d; if (incDownloads.TryGetValue("com:" + id, out d) && d.Running) throw new ArgumentException("It is still downloading."); incDownloads.Remove("com:" + id); }
        var any = new Regex("^" + Regex.Escape(id) + @"-[0-9]+(\.[0-9]+)*\.pak$");
        if (Directory.Exists(communityDir))
            foreach (var f in Directory.GetFiles(communityDir, "*.pak"))
                if (any.IsMatch(Path.GetFileName(f))) try { File.Delete(f); } catch (Exception e) { throw new ArgumentException("The file could not be removed: " + e.Message); }
        Changes.Bump();
        return null;
    }

    // GET /media/keyboard?community=<id>[&what=video]: a community skin's picture or preview, once downloaded and checked.
    static bool ServeCommunity(HttpListenerContext c, string id)
    {
        var x = Regex.IsMatch(id ?? "", "^[a-z0-9][a-z0-9-]{0,39}$") ? CommunityItem(id) : null;
        var file = x == null ? null : ComMediaPath(x, c.Request.QueryString["what"] == "video" ? "video" : "picture");
        if (file == null) { c.Response.StatusCode = 404; return true; }
        var bytes = File.ReadAllBytes(file);
        var ext = Path.GetExtension(file).ToLowerInvariant();
        c.Response.ContentType = ext == ".mp4" ? "video/mp4" : ext == ".png" ? "image/png" : "image/jpeg";
        c.Response.Headers["Cache-Control"] = "private, max-age=3600";
        c.Response.ContentLength64 = bytes.Length;
        c.Response.OutputStream.Write(bytes, 0, bytes.Length);
        return true;
    }

    // ---------- Submitting a skin ----------

    static readonly string[] Licences = { "original", "ai", "cc0", "cc-by" };

    object SubmitInfo(string id)
    {
        var item = Find(id);
        if (item == null) throw new ArgumentException("That skin is not in your library.");
        if (J.S(item, "ext") != "pak") throw new ArgumentException("Only interactive skins (.pak) built with the skin builder or the skin maker can be community skins.");
        var saved = Saved(id);
        // The parts of its design the load estimate needs (keyfx.js kfBudget): no pictures, names or paths.
        object design = null;
        if (saved != null)
        {
            Func<object, object> slim = l => J.O("type", J.S(l, "type"), "width", J.N(l, "width"), "height", J.N(l, "height"), "imageMotion", J.S(l, "imageMotion"),
                "density", J.N(l, "density"), "count", J.N(l, "count"), "size", J.N(l, "size"), "pulse", J.N(l, "pulse"), "spin", J.N(l, "spin"), "visible", !(J.Get(l, "visible") is bool) || J.B(l, "visible"));
            Func<object, object> rule = r => J.O("effect", J.S(r, "effect"), "target", J.S(r, "target"), "key", J.S(r, "key"), "keys", J.A(r, "keys").Select(Convert.ToString).Take(120).Cast<object>().ToArray());
            design = J.O("layers", J.A(saved, "base.layers").Take(64).Select(slim).ToArray(), "rules", J.A(saved, "base.rules").Take(64).Select(rule).ToArray(),
                "fxLayers", J.A(saved, "effects.layers").Take(64).Select(slim).ToArray(), "fxRules", J.A(saved, "effects.rules").Take(64).Select(rule).ToArray(),
                "limit", J.N(saved, "effects.limit"), "cap", J.N(saved, "effects.cap"), "calm", J.B(saved, "effects.calm"), "keepOwn", J.B(saved, "effects.keepOwn"));
        }
        long size = (long)J.N(item, "size");
        return J.O("id", id, "name", J.S(item, "name"), "size", size, "tooLarge", size > CommunityMaxPak, "picture", File.Exists(Path.Combine(nativeProjects, id + ".jpg")),
            "wallpaper", FromWallpaper(item, saved), "design", design, "contact", ContactView());
    }

    object Submit(object args)
    {
        var id = J.S(args, "id");
        var item = Find(id);
        if (item == null || !SafeId(id)) throw new ArgumentException("That skin is not in your library.");
        if (J.S(item, "ext") != "pak") throw new ArgumentException("Only interactive skins (.pak) can be community skins.");
        if (!J.B(args, "confirm")) throw new ArgumentException("Confirm that the art is yours to share first.");
        string name = IncText(J.S(args, "name"), 60), creator = IncText(J.S(args, "creator"), 32), licence = J.S(args, "license");
        string credits = IncText(J.S(args, "credits"), 300), description = IncText(J.S(args, "description"), 400), interact = IncText(J.S(args, "interact"), 400);
        if (name.Length < 2) throw new ArgumentException("Give the skin a name.");
        if (creator.Length < 2) throw new ArgumentException("Give the creator name to show with it (any name you like, at least 2 letters).");
        if (!Licences.Contains(licence)) throw new ArgumentException("Choose where its art comes from.");
        if ((licence == "cc0" || licence == "cc-by") && credits.Length < 3) throw new ArgumentException("Name the CC0 or CC-BY art and its creators in Credits.");
        if (description.Length < 10) throw new ArgumentException("Describe the skin in a sentence or two.");
        var controls = J.A(args, "controls").OfType<object[]>().Where(c => c.Length == 2).Take(12)
            .Select(c => new object[] { IncText(Convert.ToString(c[0]), 40), IncText(Convert.ToString(c[1]), 120) })
            .Where(c => ((string)c[0]).Length > 0 && ((string)c[1]).Length > 0).Cast<object>().ToArray();
        var file = Path.Combine(libraryDir, id + ".pak");
        if (!File.Exists(file)) throw new ArgumentException("That skin's file is missing from this PC.");
        if (new FileInfo(file).Length > CommunityMaxPak) throw new ArgumentException("Community skins can be up to 64 MB.");
        var pak = File.ReadAllBytes(file);

        // Nothing from this PC may go: the same check publish.ps1 runs (scan-paks.ps1), on the skin and on the words typed.
        var found = PakPrivacy.Find(pak);
        if (found != null) throw new ArgumentException("This skin contains " + found + ", so it was not saved. Build it again from its design (the build leaves those out) and try again.");
        var words = PakPrivacy.FindInText(string.Join("\n", name, creator, credits, description, interact, string.Join("\n", controls.Select(c => string.Join(" ", (object[])c)))));
        if (words != null) throw new ArgumentException("What you typed contains " + words + ". Take it out and try again.");

        string sum;
        using (var sha = SHA256.Create()) sum = string.Concat(sha.ComputeHash(pak).Select(b => b.ToString("x2")));
        var saved = Saved(id);
        double fps = Math.Max(0, Math.Min(30, J.N(args, "fps"))), estimate = Math.Max(0, Math.Min(30, J.N(args, "estimate")));
        var details = J.O("format", "xcc-community-submission", "version", 1, "madeWith", "Xeneon Control Center " + UpdateService.Current,
            "name", name, "creator", creator, "kind", J.S(args, "kind") == "game" ? "game" : "skin", "description", description, "interact", interact,
            "controls", controls, "license", licence, "credits", credits, "fpsMeasured", fps > 0 ? (object)Math.Round(fps) : null, "fpsEstimate", estimate > 0 ? (object)Math.Round(estimate) : null,
            "fromWallpaper", FromWallpaper(item, saved), "pak", J.O("file", "skin.pak", "size", pak.Length, "sha256", sum),
            "statement", "I made this skin. Its art is my own, made with AI tools, or CC0 or CC-BY with the credits above. It uses no one else's art, characters, logos, music or game assets, and I agree to it being shared for free in Xeneon Control Center.",
            "privacyCheck", "nothing from this PC inside", "at", DateTime.UtcNow.ToString("yyyy-MM-dd"));

        Directory.CreateDirectory(submissionsHome);
        var zip = Unused(submissionsHome, FileName(name + " by " + creator) + " - community skin", ".zip");
        using (var fs = File.Create(zip))
        using (var z = new ZipArchive(fs, ZipArchiveMode.Create))
        {
            using (var w = new StreamWriter(z.CreateEntry("submission.json").Open(), new UTF8Encoding(false))) w.Write(J.Text(details));
            using (var s = z.CreateEntry("skin.pak", CompressionLevel.Optimal).Open()) s.Write(pak, 0, pak.Length);
            var picture = Path.Combine(nativeProjects, id + ".jpg");
            if (File.Exists(picture))
            {
                // Drawn again, so nothing but its pixels goes (no camera, place or author).
                var clean = CleanPicture("data:image/jpeg;base64," + Convert.ToBase64String(File.ReadAllBytes(picture)));
                var m = Regex.Match(clean, "^data:image/jpeg;base64,(.+)$");
                if (m.Success) { var b = Convert.FromBase64String(m.Groups[1].Value); using (var s = z.CreateEntry("picture.jpg").Open()) s.Write(b, 0, b.Length); }
            }
        }
        Log.Write("community: saved a submission (" + new FileInfo(zip).Length / 1024 + " KB)");
        long size = new FileInfo(zip).Length;
        // "Submit Community Skins via Discord": the folder with the package selected, then the maker's Discord.
        if (J.B(args, "open"))
        {
            try { System.Diagnostics.Process.Start(new System.Diagnostics.ProcessStartInfo("explorer.exe", "/select,\"" + zip + "\"") { UseShellExecute = true }); } catch (Exception e) { Log.Write("community: opening the folder: " + e.Message); }
            try { OpenContact(); } catch (Exception e) { Log.Write("community: opening Discord: " + e.Message); }
        }
        return J.O("folder", "Documents\\Xeneon Control Center\\Community submissions", "file", Path.GetFileName(zip), "size", size, "overDiscord", size > 10L << 20, "contact", ContactView());
    }

    void OpenSubmissions()
    {
        Directory.CreateDirectory(submissionsHome);
        System.Diagnostics.Process.Start(new System.Diagnostics.ProcessStartInfo("explorer.exe", "\"" + submissionsHome + "\"") { UseShellExecute = true });
    }
}

// The check scan-paks.ps1 runs before anything ships, for skins shared from this PC: the Windows user name, the PC's
// name, local paths and the app's own folder, in the raw file and in every zlib block in it (Unreal stores the cooked
// assets compressed). A pak whose contents cannot be unpacked cannot be shown to be clean, so it is refused too.
static class PakPrivacy
{
    static List<KeyValuePair<string, Regex>> Checks()
    {
        var list = new List<KeyValuePair<string, Regex>>();
        Action<string, string> add = (what, pattern) => list.Add(new KeyValuePair<string, Regex>(what, new Regex(pattern, RegexOptions.IgnoreCase | RegexOptions.CultureInvariant)));
        foreach (var n in new[] { Environment.UserName, Path.GetFileName(Environment.GetFolderPath(Environment.SpecialFolder.UserProfile).TrimEnd('\\')) }.Where(n => !string.IsNullOrEmpty(n) && n.Length >= 3).Distinct(StringComparer.OrdinalIgnoreCase))
            add("your Windows user name", "(?<![a-z0-9])" + Regex.Escape(n) + "(?![a-z0-9])");
        if (!string.IsNullOrEmpty(Environment.MachineName) && Environment.MachineName.Length >= 3) add("this PC's name", "(?<![a-z0-9])" + Regex.Escape(Environment.MachineName) + "(?![a-z0-9])");
        add("a path in a user folder (C:\\Users\\...)", @"[a-z]:[\\/]+(users|documents and settings)[\\/]");
        add("a path to this app's folder", Regex.Escape(AppDomain.CurrentDomain.BaseDirectory.TrimEnd('\\')).Replace("\\\\", "[\\\\/]+"));
        add("a temporary build folder", @"appdata[\\/]+local[\\/]+temp|[\\/]XCCB[\\/]");
        return list;
    }

    // What was found (in plain words, never the text itself), or null when it is clean.
    public static string Find(byte[] b)
    {
        bool readable;
        var texts = Read(b, out readable);
        if (!readable) return "parts that could not be unpacked to check them (only Zlib-compressed, unencrypted skins can be checked)";
        foreach (var c in Checks()) foreach (var t in texts) if (c.Value.IsMatch(t)) return c.Key;
        return null;
    }

    public static string FindInText(string text)
    {
        foreach (var c in Checks()) if (c.Value.IsMatch(text ?? "")) return c.Key;
        return null;
    }

    static string[] Read(byte[] b, out bool readable)
    {
        var parts = new List<byte[]> { b };
        long total = 0;
        for (int i = 0; i + 2 < b.Length && total < (512L << 20); i++)
        {
            if (b[i] != 0x78 || (b[i + 1] != 0x9C && b[i + 1] != 0xDA && b[i + 1] != 0x01 && b[i + 1] != 0x5E)) continue;
            if (((b[i] << 8) | b[i + 1]) % 31 != 0) continue;
            try
            {
                using (var input = new MemoryStream(b, i + 2, b.Length - i - 2))
                using (var z = new DeflateStream(input, CompressionMode.Decompress))
                using (var output = new MemoryStream())
                {
                    var buffer = new byte[65536]; int n, got = 0;
                    while ((n = z.Read(buffer, 0, buffer.Length)) > 0) { output.Write(buffer, 0, n); got += n; if (got > (64 << 20)) break; }
                    if (output.Length > 0) { parts.Add(output.ToArray()); total += output.Length; }
                }
            }
            catch (Exception) { }
        }
        var all = new MemoryStream();
        foreach (var p in parts) { all.Write(p, 0, p.Length); all.WriteByte(0); }
        var bytes = all.ToArray();
        // Every cooked asset starts with Unreal's package tag: none readable means the contents could not be unpacked.
        readable = false;
        for (int i = 0; i + 3 < bytes.Length && !readable; i++) if (bytes[i] == 0xC1 && bytes[i + 1] == 0x83 && bytes[i + 2] == 0x2A && bytes[i + 3] == 0x9E) readable = true;
        return new[] { Encoding.GetEncoding(28591).GetString(bytes), Encoding.Unicode.GetString(bytes), bytes.Length > 1 ? Encoding.Unicode.GetString(bytes, 1, bytes.Length - 1) : "" };
    }
}
