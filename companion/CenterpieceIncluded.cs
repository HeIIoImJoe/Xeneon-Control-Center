using System;
using System.Collections.Generic;
using System.IO;
using System.Linq;
using System.Net;
using System.Security.Cryptography;
using System.Text.RegularExpressions;

// The keyboard skins and games that come with the app ("Included"): listed in skins\included.json (with their pictures and
// previews) in the skins folder next to the exe, and signed with every release (FILES.sha256). The .pak files themselves are
// downloaded on request from the skins-library release (CenterpieceIncludedDownloads.cs) and checked against that list. From the
// Keyboard skins sheet they go straight into a slot (the usual install, with its rules) or into the library. Each entry has a version; when an update brings a newer one, it is marked new until the list is seen.
// add-included-skin.ps1 (on the developer's PC) adds or updates an entry.
partial class CenterpieceService
{
    static readonly string includedDir = Path.Combine(AppDomain.CurrentDomain.BaseDirectory, "skins");
    static readonly string includedSeenFile = Path.Combine(dir, "included-seen.json");

    object IncludedDo(string action, object args)
    {
        switch (action)
        {
            case "included": return IncludedView();
            case "includedAdd": return IncludedAdd(J.S(args, "id"));
            case "includedDownload": return IncludedDownload(J.S(args, "id"));
            case "includedRemove": return IncludedRemove(J.S(args, "id"));
            case "includedSeen": foreach (var id in J.A(args, "ids").Select(Convert.ToString).Take(200)) MarkIncludedSeen(id); return null;
        }
        throw new ArgumentException("Unknown action.");
    }

    static bool IncludedFile(string name, params string[] types)
    {
        return Regex.IsMatch(name ?? "", @"^[a-z0-9][a-z0-9_-]{0,79}\.[a-z0-9]{2,4}$") && types.Contains(Path.GetExtension(name).TrimStart('.'));
    }

    // The entries whose files are here and named safely. Anything odd in the list is left out rather than shown.
    static List<Dictionary<string, object>> IncludedItems()
    {
        var list = new List<Dictionary<string, object>>();
        try
        {
            var file = Path.Combine(includedDir, "included.json");
            if (!File.Exists(file)) return list;
            foreach (var x in J.A(J.Parse(File.ReadAllText(file)), "items").OfType<Dictionary<string, object>>())
            {
                var id = J.S(x, "id");
                if (!Regex.IsMatch(id, "^[a-z0-9][a-z0-9-]{0,39}$") || list.Any(y => J.S(y, "id") == id)) continue;
                if (!IncludedFile(J.S(x, "file"), "pak") || !Regex.IsMatch(J.S(x, "sha256"), "^[0-9a-f]{64}$")) continue;
                if (!Regex.IsMatch(IncludedAsset(x), AssetPattern) || (long)J.N(x, "size") <= 0) continue;
                list.Add(x);
            }
        }
        catch (Exception e) { Log.Write("centerpiece: the included skins list could not be read: " + e.Message); }
        return list;
    }

    static Dictionary<string, object> IncludedItem(string id) { return IncludedItems().FirstOrDefault(x => J.S(x, "id") == id); }

    static string IncText(string text, int most)
    {
        text = new string((text ?? "").Where(ch => !char.IsControl(ch) || ch == '\n').ToArray()).Trim();
        return text.Length > most ? text.Substring(0, most) : text;
    }

    // Its picture or moving preview, when the list names one that is here.
    static string IncludedMedia(Dictionary<string, object> x, string what)
    {
        var name = J.S(x, what == "video" ? "video" : "picture");
        if (!IncludedFile(name, what == "video" ? new[] { "mp4" } : new[] { "jpg", "png" })) return null;
        var file = Path.Combine(includedDir, name);
        return File.Exists(file) ? file : null;
    }

    object IncludedView()
    {
        if (!adoptTried) { adoptTried = true; AdoptShipped(); }
        var seen = IncludedSeen();
        var library = new HashSet<string>(Library().OfType<Dictionary<string, object>>().Select(x => J.S(x, "id")));
        return IncludedItems().Select(x =>
        {
            var id = J.S(x, "id");
            string was;
            var fresh = !seen.TryGetValue(id, out was) ? "new" : Newer(J.S(x, "version"), was) ? "updated" : "";
            var controls = J.A(x, "controls").OfType<object[]>().Where(c => c.Length == 2).Take(12)
                .Select(c => (object)new object[] { IncText(Convert.ToString(c[0]), 40), IncText(Convert.ToString(c[1]), 120) }).ToArray();
            return (object)J.O("id", id, "name", IncText(J.S(x, "name"), 60), "kind", J.S(x, "kind") == "game" ? "game" : "skin",
                "version", IncText(J.S(x, "version"), 20), "description", IncText(J.S(x, "description"), 400), "interact", IncText(J.S(x, "interact"), 400),
                "controls", controls, "credits", IncText(J.S(x, "credits"), 300), "license", IncText(J.S(x, "license"), 60),
                "size", (long)J.N(x, "size"), "downloaded", IncludedDownloaded(x), "oldDownload", IncludedOldDownload(x),
                "downloading", (bool)IncludedDownloadState(id, x)[0], "progress", IncludedDownloadState(id, x)[1], "error", IncludedDownloadState(id, x)[2],
                "picture", IncludedMedia(x, "picture") != null, "video", IncludedMedia(x, "video") != null,
                // A library skin's id is the start of its file's SHA-256 (Keep), so the same file is found there by that.
                "inLibrary", library.Contains(J.S(x, "sha256").Substring(0, 16)), "fresh", fresh);
        }).ToArray();
    }

    // The downloaded file, checked against the list again: a damaged or swapped file is never written to the keyboard.
    static byte[] IncludedBytes(Dictionary<string, object> x)
    {
        var file = DownloadedPath(x);
        var info = new FileInfo(file);
        if (!info.Exists) throw new ArgumentException("\"" + J.S(x, "name") + "\" is not downloaded yet. Tap Download first.");
        if (info.Length > MaxFile) throw new ArgumentException("Skins can be up to 128 MB.");
        var bytes = File.ReadAllBytes(file);
        string sum;
        using (var sha = SHA256.Create()) sum = string.Concat(sha.ComputeHash(bytes).Select(b => b.ToString("x2")));
        if (sum != J.S(x, "sha256")) throw new ArgumentException("\"" + J.S(x, "name") + "\" in your downloads is damaged. Remove the download and download it again.");
        return Prepare(bytes, "pak");
    }

    string IncludedAdd(string id)
    {
        var x = IncludedItem(id);
        if (x == null) throw new ArgumentException("That included skin is not in this version of the app.");
        string added;
        lock (libraryGate) added = Keep(IncludedBytes(x), J.S(x, "name"), "pak");
        MarkIncludedSeen(id);
        lock (gate) note = "\"" + J.S(x, "name") + "\" is in your skins.";
        Changes.Bump();
        return added;
    }

    static Dictionary<string, string> IncludedSeen()
    {
        var seen = new Dictionary<string, string>();
        try
        {
            if (File.Exists(includedSeenFile))
                foreach (var kv in (J.Parse(File.ReadAllText(includedSeenFile)) as Dictionary<string, object>) ?? new Dictionary<string, object>())
                    seen[kv.Key] = Convert.ToString(kv.Value);
        }
        catch (Exception) { }
        return seen;
    }

    // Notes the version of one entry as seen (all of them when id is null), so only later updates are marked new.
    static readonly object seenGate = new object();
    static void MarkIncludedSeen(string id)
    {
        lock (seenGate)
        {
            var seen = IncludedSeen();
            bool changed = false;
            foreach (var x in IncludedItems())
            {
                if (id != null && J.S(x, "id") != id) continue;
                string was;
                if (!seen.TryGetValue(J.S(x, "id"), out was) || was != J.S(x, "version")) { seen[J.S(x, "id")] = J.S(x, "version"); changed = true; }
            }
            if (!changed) return;
            try
            {
                Directory.CreateDirectory(dir);
                File.WriteAllText(includedSeenFile, J.Text(seen.ToDictionary(kv => kv.Key, kv => (object)kv.Value)));
            }
            catch (Exception e) { Log.Write("centerpiece: could not note the included skins seen: " + e.Message); }
        }
        Changes.Bump();
    }

    // "1.2.10" is newer than "1.2.9". Parts that are not numbers count as 0.
    static bool Newer(string a, string b)
    {
        var x = (a ?? "").Split('.'); var y = (b ?? "").Split('.');
        for (int i = 0; i < Math.Max(x.Length, y.Length); i++)
        {
            int p, q;
            int.TryParse(i < x.Length ? x[i] : "0", out p); int.TryParse(i < y.Length ? y[i] : "0", out q);
            if (p != q) return p > q;
        }
        return false;
    }

    // GET /media/keyboard?included=<id>[&what=video]: an included skin's picture or moving preview, from the app's skins folder.
    static bool ServeIncluded(HttpListenerContext c, string id)
    {
        var x = Regex.IsMatch(id ?? "", "^[a-z0-9][a-z0-9-]{0,39}$") ? IncludedItem(id) : null;
        var file = x == null ? null : IncludedMedia(x, c.Request.QueryString["what"] == "video" ? "video" : "picture");
        if (file == null) { c.Response.StatusCode = 404; return true; }
        var bytes = File.ReadAllBytes(file);
        var ext = Path.GetExtension(file).ToLowerInvariant();
        c.Response.ContentType = ext == ".mp4" ? "video/mp4" : ext == ".png" ? "image/png" : "image/jpeg";
        c.Response.Headers["Cache-Control"] = "private, max-age=3600";
        c.Response.ContentLength64 = bytes.Length;
        c.Response.OutputStream.Write(bytes, 0, bytes.Length);
        return true;
    }
}
