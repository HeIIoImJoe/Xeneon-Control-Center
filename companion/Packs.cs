using System;
using System.Collections.Generic;
using System.IO;
using System.IO.Compression;
using System.Linq;
using System.Net;
using System.Security.Cryptography;
using System.Text;
using System.Text.RegularExpressions;

// ---------- Layout packs (.xccpack): a layout to share, with nothing private in it ----------
// A ZIP of pack.json (format and app version), layout.json (the chosen panels), theme.json, rules.json and
// backgrounds\*. Export copies only fields on an allow-list: a few that every tile has, plus the ones each tile type
// declares safe to share (share: [...] in widget\scripts\tiles.js, sent by the editor). Tile ids are made anew.
// Custom commands (button steps, slider scripts, rules) go in only when asked for. Before anything is written, the
// result is checked against every private value on this PC (the key, sign-ins, and the private fields of the
// layout and other data files, found the same way publish.ps1 finds them) and refused if any appears.
// Import checks the ZIP (size, file names, known files only, picture types), copies only allowed fields again,
// keeps a backup first, and leaves commands out unless asked.
class PackService : Service
{
    public static readonly string Dir = Path.Combine(Store.Dir, "packs");
    const int Format = 1;
    const long MaxPack = 60L << 20, MaxJson = 4L << 20, MaxPicture = 25L << 20, MaxTotal = 120L << 20;
    static readonly string[] Common = { "type", "x", "y", "w", "h", "page", "parent", "label", "icon", "iconOn", "labelOn", "color", "bg", "textSize", "simple" };
    static readonly string[] ThemeKeys = { "mode", "bg", "tile", "text", "accent", "bgOpacity", "picture", "opacity", "gap", "radius", "scale", "depth", "font", "glow", "gradient", "calm", "blur", "image", "style" };
    static readonly string[] CommandKeys = { "steps", "stepsOff" };
    static readonly Regex NameRx = new Regex(@"^[A-Za-z0-9][A-Za-z0-9 _\-().]{0,60}\.xccpack$");
    static readonly Regex Picture = new Regex(@"^backgrounds/[A-Za-z0-9_\-]{1,40}\.(png|jpg|jpeg|webp)$");

    public PackService() : base("packs", 30000) { }

    protected override object Read()
    {
        if (!Directory.Exists(Dir)) return J.O("list", new object[0], "folder", Dir);
        return J.O("folder", Dir, "list", new DirectoryInfo(Dir).GetFiles("*.xccpack").OrderByDescending(f => f.LastWriteTimeUtc).Take(50)
            .Select(f => (object)J.O("name", f.Name, "kb", Math.Max(1, f.Length / 1024), "at", f.LastWriteTime.ToString("d MMM yyyy, HH:mm"))).ToArray());
    }

    public override object Do(string action, object a)
    {
        switch (action)
        {
            case "export": return Export(a);
            case "list": return Read();
            case "inspect": return Inspect(File(J.S(a, "name")));
            case "import": return Import(a);
            case "remove": System.IO.File.Delete(File(J.S(a, "name"))); return null;
            case "open":
                Directory.CreateDirectory(Dir);
                System.Diagnostics.Process.Start("explorer.exe", "\"" + Dir + "\"");
                return null;
        }
        return base.Do(action, a);
    }

    static string File(string name)
    {
        name = Path.GetFileName(name ?? "");
        if (!NameRx.IsMatch(name)) throw new ArgumentException("That is not a pack name.");
        var file = Path.Combine(Dir, name);
        if (!System.IO.File.Exists(file)) throw new ArgumentException("That pack is gone.");
        return file;
    }

    // ---------- Downloading and uploading packs: GET/POST /api/pack?name=... (with the key) ----------
    public static void Transfer(HttpListenerContext c)
    {
        var name = Path.GetFileName(c.Request.QueryString["name"] ?? "");
        if (c.Request.HttpMethod == "POST")
        {
            if (!name.EndsWith(".xccpack", StringComparison.OrdinalIgnoreCase)) name += ".xccpack";
            name = Regex.Replace(name.Substring(0, name.Length - 8), @"[^A-Za-z0-9 _\-().]", "").Trim();
            if (name.Length == 0 || !char.IsLetterOrDigit(name[0])) name = "Imported " + DateTime.Now.ToString("yyyy-MM-dd HH-mm-ss");
            name = (name.Length > 50 ? name.Substring(0, 50) : name) + ".xccpack";
            if (c.Request.ContentLength64 > MaxPack) { Reply(c, 413, J.O("error", "That pack is over 60 MB.")); return; }
            Directory.CreateDirectory(Dir);
            var temp = Path.Combine(Dir, Guid.NewGuid().ToString("N") + ".upload");
            try
            {
                using (var f = System.IO.File.Create(temp))
                {
                    var buffer = new byte[65536];
                    int n;
                    long total = 0;
                    while ((n = c.Request.InputStream.Read(buffer, 0, buffer.Length)) > 0)
                    {
                        total += n;
                        if (total > MaxPack) throw new ArgumentException("That pack is over 60 MB.");
                        f.Write(buffer, 0, n);
                    }
                }
                Inspect(temp); // refuses anything that is not a valid pack before it is kept
                var target = Path.Combine(Dir, name);
                for (int i = 2; System.IO.File.Exists(target); i++) target = Path.Combine(Dir, name.Substring(0, name.Length - 8) + " (" + i + ").xccpack");
                System.IO.File.Move(temp, target);
                Reply(c, 200, J.O("name", Path.GetFileName(target)));
            }
            catch (Exception e) { Reply(c, 400, J.O("error", e.Message)); }
            finally { if (System.IO.File.Exists(temp)) System.IO.File.Delete(temp); }
            return;
        }
        string file;
        try { file = File(name); } catch (ArgumentException e) { Reply(c, 404, J.O("error", e.Message)); return; }
        var data = System.IO.File.ReadAllBytes(file);
        c.Response.ContentType = "application/zip";
        c.Response.Headers["Content-Disposition"] = "attachment; filename=\"" + Path.GetFileName(file) + "\"";
        c.Response.ContentLength64 = data.Length;
        c.Response.OutputStream.Write(data, 0, data.Length);
    }

    static void Reply(HttpListenerContext c, int status, object o)
    {
        var data = Encoding.UTF8.GetBytes(J.Text(o));
        c.Response.StatusCode = status;
        c.Response.ContentType = "application/json";
        c.Response.ContentLength64 = data.Length;
        c.Response.OutputStream.Write(data, 0, data.Length);
    }

    // ---------- The allow-list ----------
    // share: { type: [field, ...] } from the panel's tile types; plugins: { pluginId: [setting keys that are not secret] }.
    static Dictionary<string, HashSet<string>> ShareMap(object a)
    {
        var map = new Dictionary<string, HashSet<string>>();
        var share = J.Get(a, "share") as Dictionary<string, object>;
        if (share == null) throw new ArgumentException("The editor did not say which tile settings may be shared.");
        foreach (var kv in share)
            if (Regex.IsMatch(kv.Key, "^[A-Za-z]{1,24}$"))
                map[kv.Key] = new HashSet<string>((kv.Value as object[] ?? new object[0]).OfType<string>().Where(s => Regex.IsMatch(s, "^[A-Za-z][A-Za-z0-9]{0,30}$") && !CommandKeys.Contains(s)));
        return map;
    }

    static readonly Regex SafeId = new Regex(@"^[a-z0-9_.*:-]{1,40}$");
    // Reading ids that name one device (iCUE's sensor ids, a battery called after its device) do not travel.
    static bool ShareableReading(string id) { return SafeId.IsMatch(id) && !Regex.IsMatch(id, "[0-9a-f]{8}") && (!id.StartsWith("icue:") || id == "icue:fps"); }

    static object Value(object v, int depth = 0)
    {
        if (v == null || v is bool || v is int || v is long || v is double || v is decimal) return v;
        var s = v as string;
        if (s != null) return s.Length > 2000 ? s.Substring(0, 2000) : s;
        if (depth > 3) return null;
        var list = v as object[];
        if (list != null) return list.Take(100).Select(x => Value(x, depth + 1)).Where(x => x != null).ToArray();
        var d = v as Dictionary<string, object>;
        if (d != null)
        {
            var o = new Dictionary<string, object>();
            foreach (var kv in d.Take(100)) if (Regex.IsMatch(kv.Key, "^[A-Za-z0-9_.:*-]{1,40}$")) { var x = Value(kv.Value, depth + 1); if (x != null) o[kv.Key] = x; }
            return o;
        }
        return null;
    }

    static bool Number(object v) { return v is int || v is long || v is double || v is decimal; }

    // One tile through the allow-list. Returns null for a tile that cannot travel at all.
    // needs: what the person importing (or exporting) has to set up again for this tile.
    static Dictionary<string, object> CleanTile(Dictionary<string, object> t, Dictionary<string, HashSet<string>> share, Dictionary<string, HashSet<string>> plugins,
        bool commands, Dictionary<string, string> ids, List<object> needs, string panelName)
    {
        var type = J.S(t, "type");
        HashSet<string> allowed;
        if (!share.TryGetValue(type, out allowed)) return null;
        var o = new Dictionary<string, object>();
        o["id"] = ids[J.S(t, "id")];
        foreach (var k in Common.Concat(allowed))
        {
            if (!t.ContainsKey(k) || o.ContainsKey(k)) continue;
            var v = Value(t[k]);
            if (v == null) continue;
            if (k == "parent") { string p; if (ids.TryGetValue(J.S(t, "parent"), out p)) o[k] = p; continue; }
            if ((k == "x" || k == "y" || k == "w" || k == "h" || k == "page") && !(Number(v) && Convert.ToDouble(v) >= 0 && Convert.ToDouble(v) <= 200)) continue;
            o[k] = v;
        }
        var why = "";
        // Values that name one device or account on this PC.
        if (type == "fader" && J.S(o, "source").StartsWith("bright:")) o["source"] = "bright";
        if (type == "sensor")
        {
            var kept = J.A(o, "ids").OfType<string>().Where(ShareableReading).ToArray();
            if (kept.Length < J.A(t, "ids").Length) why = "Choose its readings";
            o["ids"] = kept;
            var names = J.Get(o, "names") as Dictionary<string, object>;
            if (names != null) foreach (var k in names.Keys.ToList()) if (!kept.Contains(k) || !(names[k] is string)) names.Remove(k);
        }
        if (type == "plugin")
        {
            var id = J.S(t, "plugin");
            HashSet<string> keys;
            if (!plugins.TryGetValue(id, out keys)) keys = new HashSet<string>();
            o["plugin"] = id;
            var settings = J.Get(t, "settings") as Dictionary<string, object>;
            var copy = new Dictionary<string, object>();
            if (settings != null) foreach (var k in keys) if (settings.ContainsKey(k)) { var v = Value(settings[k]); if (v != null && !(v is Dictionary<string, object>)) copy[k] = v; }
            o["settings"] = copy;
            why = "Needs the plugin " + id;
        }
        if (commands)
            foreach (var k in CommandKeys) if (t.ContainsKey(k) && (type == "button" || type == "fader")) o[k] = Value(t[k]);
        if (!commands && (t.ContainsKey("steps") || t.ContainsKey("stepsOff")) && J.A(t, "steps").Concat(J.A(t, "stepsOff")).Any()) why = (why == "" ? "" : why + ". ") + "Its commands were left out";
        if (why != "") needs.Add(J.O("panel", panelName, "id", o["id"], "type", type, "label", J.S(t, "label"), "why", why));
        return o;
    }

    static Dictionary<string, object> CleanPanel(Dictionary<string, object> p, Dictionary<string, HashSet<string>> share, Dictionary<string, HashSet<string>> plugins,
        bool commands, List<object> needs, string name, List<string> pluginIds)
    {
        var tiles = J.A(p, "tiles").OfType<Dictionary<string, object>>().Take(400).ToList();
        var ids = new Dictionary<string, string>();
        foreach (var t in tiles) { var id = J.S(t, "id"); if (id != "" && !ids.ContainsKey(id)) ids[id] = NewId(); }
        var clean = new List<object>();
        foreach (var t in tiles)
        {
            if (!ids.ContainsKey(J.S(t, "id"))) continue;
            var c = CleanTile(t, share, plugins, commands, ids, needs, name);
            if (c == null) continue;
            if (J.S(c, "type") == "plugin" && !pluginIds.Contains(J.S(c, "plugin"))) pluginIds.Add(J.S(c, "plugin"));
            clean.Add(c);
        }
        var o = J.O("tiles", clean.ToArray());
        foreach (var k in new[] { "w", "h", "pages" }) if (Number(J.Get(p, k)) && J.N(p, k) >= 0 && J.N(p, k) <= 10000) o[k] = J.Get(p, k);
        return o;
    }

    static readonly RandomNumberGenerator rng = RandomNumberGenerator.Create();
    static string NewId()
    {
        var b = new byte[6];
        rng.GetBytes(b);
        return new string(b.Select(x => "abcdefghijklmnopqrstuvwxyz0123456789"[x % 36]).ToArray()) + "pk";
    }

    static Dictionary<string, object> CleanTheme(object theme, List<string> notes)
    {
        var o = new Dictionary<string, object>();
        var t = theme as Dictionary<string, object>;
        if (t == null) return o;
        foreach (var k in ThemeKeys)
        {
            if (!t.ContainsKey(k)) continue;
            var v = t[k];
            if (k == "image")
            {
                var s = v as string;
                if (s == null || s == "") continue;
                if (!Regex.IsMatch(s, @"^data:image/(png|jpeg|webp);base64,[A-Za-z0-9+/=]+$") || s.Length > 14 << 20) { notes.Add("The background picture was left out."); continue; }
            }
            else if (v is string)
            {
                var s = (string)v;
                if (k == "bg" || k == "tile" || k == "text" || k == "accent") { if (!Regex.IsMatch(s, "^#[0-9a-fA-F]{3,8}$")) continue; }
                else if (k == "font") { if (!Regex.IsMatch(s, @"^[A-Za-z0-9 \-]{1,60}$")) continue; }
                else if (!Regex.IsMatch(s, "^[a-z]{1,20}$")) continue;
            }
            else if (!(v is bool) && !(Number(v) && Math.Abs(Convert.ToDouble(v)) <= 10000)) continue;
            o[k] = v;
        }
        return o;
    }

    static object[] CleanRules(object rules, List<object> commandsSeen)
    {
        var list = new List<object>();
        foreach (var r in (rules as object[] ?? new object[0]).OfType<Dictionary<string, object>>().Take(100))
        {
            var metric = J.S(r, "metric");
            if (!ShareableReading(metric)) continue;
            var op = J.S(r, "op") == "below" ? "below" : "above";
            var steps = Value(J.Get(r, "steps")) as object[] ?? new object[0];
            list.Add(J.O("id", NewId(), "on", false, "metric", metric, "op", op, "value", Number(J.Get(r, "value")) ? J.Get(r, "value") : 0,
                "cooldown", Number(J.Get(r, "cooldown")) ? J.Get(r, "cooldown") : 60, "steps", steps));
            foreach (var s in steps) commandsSeen.Add(s);
        }
        return list.ToArray();
    }

    // ---------- Export ----------
    static object Export(object a)
    {
        var config = J.Parse(J.Text(Store.Config)) as Dictionary<string, object>;
        if (config == null) throw new InvalidOperationException("There is no layout yet.");
        var share = ShareMap(a);
        var plugins = new Dictionary<string, HashSet<string>>();
        var p = J.Get(a, "plugins") as Dictionary<string, object>;
        if (p != null) foreach (var kv in p) plugins[kv.Key] = new HashSet<string>((kv.Value as object[] ?? new object[0]).OfType<string>());
        bool commands = J.B(a, "includeCommands"), withTheme = J.Get(a, "includeTheme") == null || J.B(a, "includeTheme");
        var all = J.Get(config, "panels") as Dictionary<string, object> ?? new Dictionary<string, object>();
        var chosen = J.A(a, "panels").OfType<string>().Where(all.ContainsKey).ToList();
        if (chosen.Count == 0) throw new ArgumentException("Choose at least one panel.");

        var needs = new List<object>();
        var notes = new List<string>();
        var pluginIds = new List<string>();
        var panels = new Dictionary<string, object>();
        int n = 1;
        // Panel names can be personal ("joes-office"): they travel as panel 1, 2...
        foreach (var name in chosen)
        {
            var label = "Panel " + n++;
            panels[label] = CleanPanel((Dictionary<string, object>)all[name], share, plugins, commands, needs, label, pluginIds);
        }

        var files = new Dictionary<string, byte[]>();
        var theme = withTheme ? CleanTheme(config.ContainsKey("theme") ? config["theme"] : null, notes) : new Dictionary<string, object>();
        if (withTheme)
        {
            var t = J.Get(config, "theme");
            if (J.S(t, "video") != "") notes.Add("Background videos are not put in packs.");
            var slot = J.S(t, "picSlot");
            if (Regex.IsMatch(slot, "^p[1-5]$"))
            {
                var media = Path.Combine(Store.Dir, "media");
                var pic = Directory.Exists(media) ? Directory.GetFiles(media, "bg-" + slot + ".*").FirstOrDefault(f => Regex.IsMatch(f, @"\.(png|jpe?g|webp)$", RegexOptions.IgnoreCase)) : null;
                if (pic != null && new FileInfo(pic).Length <= MaxPicture)
                {
                    var ext = Path.GetExtension(pic).ToLowerInvariant();
                    files["backgrounds/background" + ext] = System.IO.File.ReadAllBytes(pic);
                    theme["picture_file"] = "background" + ext;
                }
                else notes.Add("The background picture was too big for a pack.");
            }
        }
        var seen = new List<object>();
        var rules = commands ? CleanRules(J.Get(config, "rules"), seen) : new object[0];

        files["pack.json"] = Utf8(J.O("format", Format, "app", AppVersion(), "made", DateTime.UtcNow.ToString("yyyy-MM-dd"), "commands", commands, "plugins", pluginIds.ToArray()));
        files["layout.json"] = Utf8(J.O("panels", panels));
        files["theme.json"] = Utf8(theme);
        files["rules.json"] = Utf8(rules);

        // The second line of defence: nothing private from this PC may be in the pack.
        var found = PrivateValues().FirstOrDefault(s => files.Where(f => f.Key.EndsWith(".json")).Any(f => Encoding.UTF8.GetString(f.Value).IndexOf(s.Item2, StringComparison.OrdinalIgnoreCase) >= 0));
        if (found != null) throw new InvalidOperationException("A private value from " + found.Item1 + " would have gone into the pack, so nothing was saved. Remove it from the tile and try again.");
        // Words that must never leave this PC (private-words.txt beside the app, as publish.ps1 uses), matched as whole words.
        var wordsFile = Path.Combine(AppDomain.CurrentDomain.BaseDirectory, "private-words.txt");
        if (System.IO.File.Exists(wordsFile))
            foreach (var w in System.IO.File.ReadAllLines(wordsFile).Select(x => x.Trim()).Where(x => x != "" && !x.StartsWith("#")))
                if (files.Where(f => f.Key.EndsWith(".json")).Any(f => Regex.IsMatch(Encoding.UTF8.GetString(f.Value), @"(?i)\b" + Regex.Escape(w) + @"\b")))
                    throw new InvalidOperationException("A word from private-words.txt would have gone into the pack, so nothing was saved. Check the custom commands and names.");

        Directory.CreateDirectory(Dir);
        var clean = Regex.Replace(J.S(a, "name"), @"[^A-Za-z0-9 _\-]", "").Trim();
        if (clean.Length > 40) clean = clean.Substring(0, 40);
        var stem = (clean == "" ? "Layout" : clean) + " " + DateTime.Now.ToString("yyyy-MM-dd HH-mm-ss");
        var file = Path.Combine(Dir, stem + ".xccpack");
        for (int i = 2; System.IO.File.Exists(file); i++) file = Path.Combine(Dir, stem + " (" + i + ").xccpack");
        using (var zip = ZipFile.Open(file, ZipArchiveMode.Create))
            foreach (var f in files)
                using (var s = zip.CreateEntry(f.Key, f.Key.EndsWith(".json") ? CompressionLevel.Optimal : CompressionLevel.NoCompression).Open()) s.Write(f.Value, 0, f.Value.Length);
        Log.Write("packs: exported " + Path.GetFileName(file) + " (" + panels.Count + " panels" + (commands ? ", with commands" : "") + ")");
        return J.O("name", Path.GetFileName(file), "kb", Math.Max(1, new FileInfo(file).Length / 1024), "needs", needs.ToArray(), "notes", notes.ToArray(), "commands", seen.Count);
    }

    static byte[] Utf8(object o) { return new UTF8Encoding(false).GetBytes(J.Text(o)); }
    static string AppVersion()
    {
        try { return J.S(J.Parse(System.IO.File.ReadAllText(Path.Combine(AppDomain.CurrentDomain.BaseDirectory, "widget", "manifest.json"))), "version"); }
        catch (Exception) { return ""; }
    }

    // Every key, sign-in and account value on this PC, found as publish.ps1 finds them: the key, everything in
    // signins.bin, and fields of the data files whose names suggest something private. (source, value) pairs.
    public static List<Tuple<string, string>> PrivateValues()
    {
        var list = new List<Tuple<string, string>>();
        Action<string, object> add = (from, v) =>
        {
            var s = v as string;
            if (s == null) return;
            s = s.Trim();
            if (s.Length >= 6 && !Regex.IsMatch(s, @"^(true|false|null|https?://[a-z0-9.-]+/?|[a-z]+)$") && !Regex.IsMatch(s, @"\$\{CC_|^\[/|^""?127\.0\.0\.1"))
                list.Add(Tuple.Create(from, s));
        };
        var privatePath = new Regex(@"(?i)token|key|secret|pass|code|auth|cookie|serial|\bip\b|host|address|url|rtsp|user|account|id$|xuid|steam|email|name$");
        Action<string, object, string, bool> walk = null;
        walk = (from, o, path, everything) =>
        {
            var d = o as System.Collections.IDictionary;
            if (d != null) { foreach (System.Collections.DictionaryEntry kv in d) walk(from, kv.Value, path + "." + kv.Key, everything); return; }
            if (o is System.Collections.IEnumerable && !(o is string)) { foreach (var x in (System.Collections.IEnumerable)o) walk(from, x, path, everything); return; }
            if (everything || privatePath.IsMatch(path)) add(from + path, o);
        };
        add("token.txt", Store.Token);
        var signins = Path.Combine(Store.Dir, "signins.bin");
        if (System.IO.File.Exists(signins))
            try { walk("signins.bin", J.Parse(Encoding.UTF8.GetString(ProtectedData.Unprotect(System.IO.File.ReadAllBytes(signins), null, DataProtectionScope.CurrentUser))), "", true); }
            catch (Exception e) { throw new InvalidOperationException("Could not read the saved sign-ins to check the pack against them: " + e.Message); }
        foreach (var f in new[] { "config.json", "discord-dms.json", "doorbell.json", "games.json", "notes.json", "parcels.json" })
        {
            var file = Path.Combine(Store.Dir, f);
            if (!System.IO.File.Exists(file)) continue;
            try { walk(f, J.Parse(System.IO.File.ReadAllText(file)), "", false); } catch (Exception) { }
        }
        foreach (var f in new[] { "go2rtc.yaml", "go2rtc-cameras.yaml" })
        {
            var file = Path.Combine(Store.Dir, f);
            if (System.IO.File.Exists(file)) foreach (Match m in Regex.Matches(System.IO.File.ReadAllText(file), @"(?:rtsp|https?)://\S+|(?<=:\s)\S{8,}")) add(f, m.Value);
        }
        return list;
    }

    // ---------- Reading a pack ----------
    class Pack { public Dictionary<string, object> Info, Layout, Theme; public object[] Rules; public Dictionary<string, byte[]> Pictures = new Dictionary<string, byte[]>(); }

    // Opens and checks a pack. Anything unexpected refuses the whole pack.
    static Pack Open(string file)
    {
        if (new FileInfo(file).Length > MaxPack) throw new ArgumentException("That pack is over 60 MB.");
        var pack = new Pack();
        var texts = new Dictionary<string, string>();
        ZipArchive zip;
        try { zip = ZipFile.OpenRead(file); }
        catch (Exception) { throw new ArgumentException("That file is not a layout pack (not a ZIP)."); }
        using (zip)
        {
            if (zip.Entries.Count > 40) throw new ArgumentException("That pack has too many files.");
            long total = 0;
            var names = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
            foreach (var e in zip.Entries)
            {
                var name = e.FullName;
                if (name == "backgrounds/" && e.Length == 0) continue;
                if (name.Contains("\\") || name.Contains("..") || name.Contains(":") || name.StartsWith("/") || name.Any(ch => char.IsControl(ch)))
                    throw new ArgumentException("That pack has a file outside its own folder (" + Safe(name) + ").");
                bool json = name == "pack.json" || name == "layout.json" || name == "theme.json" || name == "rules.json";
                if (!json && !Picture.IsMatch(name)) throw new ArgumentException("That pack has a file packs never hold (" + Safe(name) + ").");
                if (!names.Add(name)) throw new ArgumentException("That pack has the same file twice.");
                var limit = json ? MaxJson : MaxPicture;
                if (e.Length > limit) throw new ArgumentException("A file in that pack is too big (" + Safe(name) + ").");
                // The sizes in a ZIP's directory can lie: read no more than the limit, whatever it says.
                var bytes = new MemoryStream();
                using (var s = e.Open())
                {
                    var buffer = new byte[65536];
                    int n;
                    while ((n = s.Read(buffer, 0, buffer.Length)) > 0)
                    {
                        bytes.Write(buffer, 0, n);
                        total += n;
                        if (bytes.Length > limit || total > MaxTotal) throw new ArgumentException("A file in that pack is too big (" + Safe(name) + ").");
                    }
                }
                if (json) texts[name] = Encoding.UTF8.GetString(bytes.ToArray());
                else
                {
                    var b = bytes.ToArray();
                    bool png = b.Length > 8 && b[0] == 0x89 && b[1] == 0x50 && b[2] == 0x4E && b[3] == 0x47, jpg = b.Length > 3 && b[0] == 0xFF && b[1] == 0xD8 && b[2] == 0xFF,
                        webp = b.Length > 12 && Encoding.ASCII.GetString(b, 0, 4) == "RIFF" && Encoding.ASCII.GetString(b, 8, 4) == "WEBP";
                    if (!png && !jpg && !webp) throw new ArgumentException("A picture in that pack is not a PNG, JPEG or WebP picture.");
                    pack.Pictures[name.Substring(12)] = b;
                }
            }
        }
        foreach (var k in new[] { "pack.json", "layout.json" }) if (!texts.ContainsKey(k)) throw new ArgumentException("That pack has no " + k + ".");
        Func<string, object> parse = (k) =>
        {
            if (!texts.ContainsKey(k)) return null;
            try { return J.Parse(texts[k]); } catch (Exception) { throw new ArgumentException(k + " in that pack is not valid JSON."); }
        };
        pack.Info = parse("pack.json") as Dictionary<string, object>;
        if (pack.Info == null || !Number(J.Get(pack.Info, "format"))) throw new ArgumentException("pack.json is not a layout pack's.");
        if (J.N(pack.Info, "format") > Format) throw new ArgumentException("That pack was made by a newer version of the app. Update first.");
        pack.Layout = parse("layout.json") as Dictionary<string, object>;
        var panels = J.Get(pack.Layout, "panels") as Dictionary<string, object>;
        if (panels == null || panels.Count == 0 || panels.Count > 8) throw new ArgumentException("layout.json has no panels, or too many.");
        foreach (var kv in panels)
        {
            if (!Regex.IsMatch(kv.Key, @"^[A-Za-z0-9 _\-]{1,40}$") || !(kv.Value is Dictionary<string, object>)) throw new ArgumentException("layout.json has a panel that is not valid.");
            if (J.A(kv.Value, "tiles").Length > 400) throw new ArgumentException("A panel in that pack has too many tiles.");
        }
        pack.Theme = parse("theme.json") as Dictionary<string, object> ?? new Dictionary<string, object>();
        pack.Rules = parse("rules.json") as object[] ?? new object[0];
        return pack;
    }

    static string Safe(string s) { s = Regex.Replace(s ?? "", @"[^\w./ -]", "?"); return s.Length > 60 ? s.Substring(0, 60) : s; }

    // What a pack holds, for the import screen, including every command so they can be read before choosing to keep them.
    static object Inspect(string file)
    {
        var pack = Open(file);
        var panels = (Dictionary<string, object>)pack.Layout["panels"];
        var commands = new List<object>();
        foreach (var kv in panels)
            foreach (var t in J.A(kv.Value, "tiles").OfType<Dictionary<string, object>>())
                foreach (var k in CommandKeys)
                    foreach (var s in J.A(t, k)) commands.Add(J.O("where", kv.Key + ": " + (J.S(t, "label") == "" ? J.S(t, "type") : J.S(t, "label")), "kind", J.S(s, "kind"), "text", Describe(s)));
        foreach (var r in pack.Rules.OfType<Dictionary<string, object>>())
            foreach (var s in J.A(r, "steps")) commands.Add(J.O("where", "Rule: " + J.S(r, "metric") + " " + J.S(r, "op") + " " + J.S(r, "value"), "kind", J.S(s, "kind"), "text", Describe(s)));
        return J.O("app", J.S(pack.Info, "app"), "made", J.S(pack.Info, "made"), "plugins", J.A(pack.Info, "plugins").OfType<string>().Take(20).ToArray(),
            "panels", panels.Select(kv => (object)J.O("name", kv.Key, "tiles", J.A(kv.Value, "tiles").Length, "pages", J.N(kv.Value, "pages"))).ToArray(),
            "theme", pack.Theme.Count > 0, "pictures", pack.Pictures.Count, "rules", pack.Rules.Length, "commands", commands.Take(200).ToArray());
    }

    // The parts of a step that ActionService.Run acts on (companion\Windows.cs), shown first and in full, so nothing that
    // runs can hide behind a long harmless field. Other fields come after, each cut short (they do nothing when run).
    static readonly string[] RunKeys = { "text", "args", "method", "body", "seconds" };
    static string Describe(object step)
    {
        var d = step as Dictionary<string, object>;
        if (d == null) return "";
        var runs = RunKeys.Where(d.ContainsKey).Select(k => k + ": " + J.Text(d[k]));
        var rest = d.Where(kv => kv.Key != "kind" && !RunKeys.Contains(kv.Key)).Select(kv => { var v = J.Text(kv.Value); return kv.Key + ": " + (v.Length > 120 ? v.Substring(0, 120) + "..." : v); });
        return string.Join("\n", runs.Concat(rest).ToArray());
    }

    // Every command step in the pack: the import screen lists at most 200, so a pack with more cannot keep them.
    static int CommandCount(Pack pack)
    {
        var n = 0;
        foreach (var kv in (Dictionary<string, object>)pack.Layout["panels"])
            foreach (var t in J.A(kv.Value, "tiles").OfType<Dictionary<string, object>>())
                foreach (var k in CommandKeys) n += J.A(t, k).Length;
        foreach (var r in pack.Rules.OfType<Dictionary<string, object>>()) n += J.A(r, "steps").Length;
        return n;
    }

    // ---------- Import ----------
    // { name, panel: which of the pack's panels, mode: "new" | "replace", target: the panel to replace,
    //   useTheme, keepCommands, share, plugins }
    static object Import(object a)
    {
        var pack = Open(File(J.S(a, "name")));
        var share = ShareMap(a);
        var pluginKeys = new Dictionary<string, HashSet<string>>();
        var p = J.Get(a, "plugins") as Dictionary<string, object>;
        if (p != null) foreach (var kv in p) pluginKeys[kv.Key] = new HashSet<string>((kv.Value as object[] ?? new object[0]).OfType<string>());
        // A plugin tile keeps the settings its pack gave it only when that plugin is installed here.
        bool keep = J.B(a, "keepCommands"), replace = J.S(a, "mode") == "replace";
        if (keep && CommandCount(pack) > 200) throw new ArgumentException("This pack has more commands than can be shown here, so it can only be added without them.");
        var panels = (Dictionary<string, object>)pack.Layout["panels"];
        var from = J.S(a, "panel");
        if (!panels.ContainsKey(from)) from = panels.Keys.First();

        var config = J.Parse(J.Text(Store.Config)) as Dictionary<string, object> ?? J.O("theme", J.O(), "panels", J.O(), "rules", new object[0]);
        if (!(config.ContainsKey("panels") && config["panels"] is Dictionary<string, object>)) config["panels"] = J.O();
        var mine = (Dictionary<string, object>)config["panels"];
        var needs = new List<object>();
        var notes = new List<string>();
        var none = new List<string>();
        var name = replace ? J.S(a, "target") : Regex.Replace(J.S(a, "newName"), @"[^A-Za-z0-9 _\-]", "").Trim();
        if (replace && !mine.ContainsKey(name)) throw new ArgumentException("Choose the panel to replace.");
        if (!replace)
        {
            if (name == "") name = "pack";
            var stem = name;
            for (int i = 2; mine.ContainsKey(name); i++) name = stem + " " + i;
        }
        var clean = CleanPanel((Dictionary<string, object>)panels[from], share, pluginKeys, keep, needs, name, none);
        if (replace)
        {
            // The screen keeps its own size; the pack's tiles are placed on it.
            var old = (Dictionary<string, object>)mine[name];
            foreach (var k in new[] { "w", "h" }) if (old.ContainsKey(k)) clean[k] = old[k];
        }

        Store.Backup("before pack import");
        mine[name] = clean;
        if (J.B(a, "useTheme") && pack.Theme.Count > 0)
        {
            var theme = CleanTheme(pack.Theme, notes);
            var picture = J.S(pack.Theme, "picture_file");
            byte[] bytes;
            if (picture != "" && pack.Pictures.TryGetValue(picture, out bytes))
            {
                var slot = SavePicture(picture, bytes);
                if (slot != null) { theme["picSlot"] = slot; theme["picAt"] = (long)(DateTime.UtcNow - new DateTime(1970, 1, 1)).TotalMilliseconds; }
                else notes.Add("All five picture slots are full, so the pack's background picture was not added.");
            }
            config["theme"] = theme;
        }
        if (keep && pack.Rules.Length > 0)
        {
            var rules = (config.ContainsKey("rules") ? config["rules"] as object[] : null) ?? new object[0];
            config["rules"] = rules.Concat(CleanRules(pack.Rules, new List<object>())).ToArray();
            notes.Add("The pack's rules were added switched off. Turn them on under Rules.");
        }
        Store.SaveConfig(config);
        Log.Write("packs: imported " + Path.GetFileName(J.S(a, "name")) + (replace ? " over a panel" : " as a new panel") + (keep ? ", with commands" : ""));
        return J.O("panel", name, "rev", Store.Revision, "needs", needs.ToArray(), "notes", notes.ToArray());
    }

    static string SavePicture(string picture, byte[] bytes)
    {
        var media = Path.Combine(Store.Dir, "media");
        Directory.CreateDirectory(media);
        foreach (var slot in new[] { "p1", "p2", "p3", "p4", "p5" })
        {
            if (Directory.GetFiles(media, "bg-" + slot + ".*").Any(f => !f.EndsWith(".name") && !f.EndsWith(".tmp"))) continue;
            var ext = Path.GetExtension(picture).ToLowerInvariant();
            System.IO.File.WriteAllBytes(Path.Combine(media, "bg-" + slot + ext), bytes);
            System.IO.File.WriteAllText(Path.Combine(media, "bg-" + slot + ".name"), "From a layout pack");
            return slot;
        }
        return null;
    }
}
