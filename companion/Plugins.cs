using System;
using System.Collections.Generic;
using System.IO;
using System.Linq;
using System.Net;
using System.Net.Security;
using System.Net.Sockets;
using System.Security.Cryptography;
using System.Security.Cryptography.X509Certificates;
using System.Text;
using System.Text.RegularExpressions;

// ---------- Local plugins: tiles other people write, in data\plugins\<id>\ ----------
// A plugin is a folder with manifest.json and its own HTML, CSS and JS. The panel shows it in a sandboxed frame
// (no allow-same-origin), so it runs with an opaque origin of its own: it cannot read the panel page, its storage or
// the key, and its files are served here with a strict Content-Security-Policy that forbids every network request.
// Everything it asks for goes by postMessage to the panel page (widget\scripts\plugins.js), which checks the request
// against the permissions in the manifest that the user allowed, and makes the call itself. The key never reaches a plugin.
// network:fetch is the one call that leaves the PC: it is made here, only to the hosts the manifest lists.
class PluginService : Service
{
    public static readonly string Dir = Path.Combine(Store.Dir, "plugins");
    public static readonly string[] Known = { "metrics:read", "media:read", "media:control", "audio:read", "audio:control", "actions:run", "storage", "network:fetch", "media:stream" };
    static readonly string[] SettingTypes = { "text", "number", "check", "select", "secret" };
    static readonly Regex IdRx = new Regex(@"^[a-z0-9](?:[a-z0-9._-]{0,62}[a-z0-9])?$");
    static readonly Regex FileRx = new Regex(@"^[A-Za-z0-9_\-]+(?:\.[A-Za-z0-9_\-]+)*(?:/[A-Za-z0-9_\-]+(?:\.[A-Za-z0-9_\-]+)*)*$");
    static readonly Regex KeyRx = new Regex(@"^[A-Za-z][A-Za-z0-9_]{0,31}$");
    static readonly Regex HostRx = new Regex(@"^(?:(https?)://)?([a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)*|\[[0-9a-f:]+\])(?::(\d{1,5}))?$");

    static readonly Dictionary<string, string> fileTypes = new Dictionary<string, string> {
        { ".html", "text/html; charset=utf-8" }, { ".js", "text/javascript; charset=utf-8" }, { ".css", "text/css; charset=utf-8" },
        { ".json", "application/json" }, { ".svg", "image/svg+xml" }, { ".png", "image/png" }, { ".jpg", "image/jpeg" }, { ".jpeg", "image/jpeg" },
        { ".gif", "image/gif" }, { ".webp", "image/webp" }, { ".woff", "font/woff" }, { ".woff2", "font/woff2" }, { ".ttf", "font/ttf" }, { ".txt", "text/plain; charset=utf-8" } };

    // A fixed host (Name), or a device on the home network that the user names in one of the tile's settings (Setting).
    public class Host { public string Scheme, Name, Text, Setting, Label; public int Port; public bool Literal; public string[] Schemes; public int[] Ports; }
    public class Plugin { public string Id, Folder, Entry; public Dictionary<string, object> Info; public string[] Permissions; public List<Host> Hosts; }

    static Dictionary<string, Plugin> plugins = new Dictionary<string, Plugin>();
    static readonly Dictionary<string, Tuple<DateTime, object>> cache = new Dictionary<string, Tuple<DateTime, object>>();

    public PluginService() : base("plugins", 10000) { }
    public override bool AlwaysOn { get { return true; } } // the Add screen needs the list whatever the panel shows

    public static Plugin Find(string id)
    {
        Plugin p;
        lock (cache) return id != null && plugins.TryGetValue(id, out p) ? p : null;
    }

    protected override object Read()
    {
        PruneSecrets();
        var list = new List<object>();
        var problems = new List<object>();
        var found = new Dictionary<string, Plugin>();
        if (Directory.Exists(Dir))
        {
            foreach (var folder in Directory.GetDirectories(Dir).OrderBy(f => f, StringComparer.OrdinalIgnoreCase).Take(100))
            {
                var name = Path.GetFileName(folder);
                try
                {
                    if ((new DirectoryInfo(folder).Attributes & FileAttributes.ReparsePoint) != 0) throw new ArgumentException("The plugin folder is a link; copy the real folder in instead.");
                    var p = Load(folder);
                    found[p.Id] = p;
                    list.Add(p.Info);
                }
                catch (Exception e) { problems.Add(J.O("folder", name.Length > 64 ? name.Substring(0, 64) : name, "error", e.Message)); }
            }
        }
        lock (cache) plugins = found;
        return J.O("list", list.ToArray(), "problems", problems.ToArray(), "template", TemplateDir() != null);
    }

    // The same check, for a draft folder elsewhere (companion\PluginMaker.cs: plugins written with the person's Claude).
    public static Plugin Check(string folder) { return Load(folder); }
    public static bool ServedType(string file) { return fileTypes.ContainsKey(Path.GetExtension(file).ToLowerInvariant()); }
    public static bool SafeFileName(string relative) { return !string.IsNullOrEmpty(relative) && relative.Length <= 200 && FileRx.IsMatch(relative); }
    public static bool SafeId(string id) { return IdRx.IsMatch(id ?? ""); }

    // Reads and checks one manifest. Anything unexpected refuses the whole plugin, with a message saying why.
    static Plugin Load(string folder)
    {
        var id = Path.GetFileName(folder);
        if (!IdRx.IsMatch(id)) throw new ArgumentException("The folder name must be the plugin's id: lower-case letters, digits, dots, dashes and underscores.");
        var file = Path.Combine(folder, "manifest.json");
        if (!File.Exists(file)) throw new ArgumentException("No manifest.json.");
        var info = new FileInfo(file);
        if (info.Length > 64 * 1024) throw new ArgumentException("manifest.json is over 64 KB.");
        object parsed;
        lock (cache)
        {
            Tuple<DateTime, object> hit;
            if (cache.TryGetValue(file, out hit) && hit.Item1 == info.LastWriteTimeUtc) parsed = hit.Item2;
            else
            {
                try { parsed = J.Parse(File.ReadAllText(file, Encoding.UTF8)); }
                catch (Exception e) { throw new ArgumentException("manifest.json is not valid JSON: " + e.Message); }
                cache[file] = Tuple.Create(info.LastWriteTimeUtc, parsed);
            }
        }
        var m = parsed as Dictionary<string, object>;
        if (m == null) throw new ArgumentException("manifest.json must hold one JSON object.");
        foreach (var k in m.Keys)
            if (!new[] { "id", "name", "version", "entry", "size", "permissions", "hosts", "settings", "description", "author", "icon", "barParts", "keyboardAddins", "needsConnection" }.Contains(k))
                throw new ArgumentException("Unknown manifest field: " + Clip(k, 40));

        if (J.S(m, "id") != id) throw new ArgumentException("The manifest's id must match its folder name.");
        var title = Text(m, "name", 1, 40, true);
        var version = Text(m, "version", 1, 20, true);
        if (!Regex.IsMatch(version, @"^\d{1,5}(\.\d{1,5}){0,3}(-[A-Za-z0-9.]{1,12})?$")) throw new ArgumentException("version must look like 1.0.0.");
        var description = Text(m, "description", 0, 200, false);
        var author = Text(m, "author", 0, 60, false);
        var mark = Text(m, "icon", 0, 24, false);
        if (mark != "" && !Regex.IsMatch(mark, "^[A-Za-z]+$")) mark = "";

        var entry = m.ContainsKey("entry") ? J.S(m, "entry") : "index.html";
        if (!entry.EndsWith(".html") || Resolve(folder, entry) == null) throw new ArgumentException("entry must be an .html file inside the plugin's folder.");

        // Size in cells: w x h to start with, and the smallest it can be.
        int w = Cells(J.Get(m, "size.w"), 3, 30), hgt = Cells(J.Get(m, "size.h"), 2, 8);
        var min = J.Get(m, "size.min") as object[];
        int minW = min != null && min.Length == 2 ? Cells(min[0], 2, 30) : 2, minH = min != null && min.Length == 2 ? Cells(min[1], 2, 8) : 2;
        if (J.Get(m, "size") != null && !(J.Get(m, "size") is Dictionary<string, object>)) throw new ArgumentException("size must be an object.");

        var raw = m.ContainsKey("permissions") ? m["permissions"] as object[] : new object[0];
        if (raw == null) throw new ArgumentException("permissions must be a list.");
        var permissions = new List<string>();
        foreach (var o in raw)
        {
            var s = o as string;
            if (s == null || !Known.Contains(s)) throw new ArgumentException("Unknown permission: " + Clip(Convert.ToString(o), 40) + ". Allowed: " + string.Join(", ", Known) + ".");
            if (!permissions.Contains(s)) permissions.Add(s);
        }

        var hosts = new List<Host>();
        var hostText = new List<string>();
        var rawHosts = m.ContainsKey("hosts") ? m["hosts"] as object[] : new object[0];
        if (rawHosts == null || rawHosts.Length > 20) throw new ArgumentException("hosts must be a list of at most 20 hosts.");
        foreach (var o in rawHosts)
        {
            var spec = o as Dictionary<string, object>;
            if (spec != null) { var fromSetting = ParseSettingHost(spec); hosts.Add(fromSetting); hostText.Add(fromSetting.Text); continue; } // checked against the settings below
            var host = ParseHost(o as string);
            if (host == null) throw new ArgumentException("Not a host: " + Clip(Convert.ToString(o), 60) + ". Use api.example.com, or http://192.168.1.20:8080 for a device on your network.");
            hosts.Add(host);
            hostText.Add(Convert.ToString(o).ToLowerInvariant());
        }
        if (hosts.Count > 0 && !permissions.Contains("network:fetch")) throw new ArgumentException("hosts are listed but network:fetch is not asked for.");
        if (permissions.Contains("network:fetch") && hosts.Count == 0) throw new ArgumentException("network:fetch needs the hosts it may reach, in hosts.");

        var settings = ParseSettings(m.ContainsKey("settings") ? m["settings"] as object[] : new object[0], "");
        // A host from a setting names a plain text setting with no default, so the address is always one the user typed.
        foreach (var hs in hosts.Where(x => x.Setting != null))
        {
            var s = settings.OfType<Dictionary<string, object>>().FirstOrDefault(x => J.S(x, "key") == hs.Setting);
            if (s == null) throw new ArgumentException("hosts: " + hs.Setting + " is not one of the plugin's settings.");
            if (J.S(s, "type") != "text") throw new ArgumentException("hosts: the setting " + hs.Setting + " must be a text setting.");
            if (Convert.ToString(J.Get(s, "default") ?? "") != "") throw new ArgumentException("hosts: the setting " + hs.Setting + " cannot have a default. The user types the device's address.");
            hs.Label = J.S(s, "label") == "" ? hs.Setting : J.S(s, "label");
        }

        // A connection the tile cannot work without: some of its own settings (usually a secret key). The panel asks for
        // it when the tile is added and shows a Set up button on the tile until they are filled (widget connections.js).
        Dictionary<string, object> needs = null;
        if (m.ContainsKey("needsConnection"))
        {
            var nc = m["needsConnection"] as Dictionary<string, object>;
            if (nc == null) throw new ArgumentException("needsConnection must be an object with label and settings.");
            foreach (var k in nc.Keys)
                if (k != "label" && k != "settings") throw new ArgumentException("Unknown needsConnection field: " + Clip(k, 40));
            var keys = nc.ContainsKey("settings") ? nc["settings"] as object[] : null;
            if (keys == null || keys.Length == 0 || keys.Length > 5) throw new ArgumentException("needsConnection.settings must list 1 to 5 of the plugin's setting keys.");
            var known = new HashSet<string>(settings.OfType<Dictionary<string, object>>().Select(s => J.S(s, "key")));
            var needKeys = new List<object>();
            foreach (var o in keys)
            {
                var key = o as string;
                if (key == null || !known.Contains(key)) throw new ArgumentException("needsConnection.settings: " + Clip(Convert.ToString(o), 40) + " is not one of the plugin's settings.");
                if (!needKeys.Contains(key)) needKeys.Add(key);
            }
            var label = J.S(nc, "label").Trim();
            needs = J.O("label", Clip(label == "" ? title : label, 40), "settings", needKeys.ToArray());
        }

        // Small parts for the panel's top bar: each its own page in the plugin's folder, with its own settings.
        var barParts = new List<object>();
        var rawParts = m.ContainsKey("barParts") ? m["barParts"] as object[] : new object[0];
        if (rawParts == null || rawParts.Length > 4) throw new ArgumentException("barParts must be a list of at most 4.");
        var partIds = new HashSet<string>();
        foreach (var o in rawParts)
        {
            var bp = o as Dictionary<string, object>;
            if (bp == null) throw new ArgumentException("Each bar part must be an object.");
            foreach (var k in bp.Keys)
                if (!new[] { "id", "label", "cells", "page", "settings" }.Contains(k)) throw new ArgumentException("Unknown bar part field: " + Clip(k, 40));
            var pid = J.S(bp, "id");
            if (!KeyRx.IsMatch(pid) || !partIds.Add(pid)) throw new ArgumentException("Bar part ids must be unique words of letters, digits and _ (up to 32).");
            var page = J.S(bp, "page");
            if (!page.EndsWith(".html") || Resolve(folder, page) == null) throw new ArgumentException("Bar part " + pid + ": page must be an .html file inside the plugin's folder.");
            int cells = 3;
            if (bp.ContainsKey("cells"))
            {
                double d;
                try { d = Convert.ToDouble(bp["cells"], System.Globalization.CultureInfo.InvariantCulture); } catch (Exception) { throw new ArgumentException("Bar part " + pid + ": cells must be a number."); }
                cells = (int)Math.Max(1, Math.Min(8, Math.Round(d)));
            }
            var partSettings = ParseSettings(bp.ContainsKey("settings") ? bp["settings"] as object[] : new object[0], "Bar part " + pid + ": ");
            if (partSettings.OfType<Dictionary<string, object>>().Any(s => J.S(s, "type") == "secret")) throw new ArgumentException("Bar part " + pid + ": secret settings belong in the plugin's own settings, not a bar part's.");
            barParts.Add(J.O("id", pid, "label", Clip(J.S(bp, "label") == "" ? pid : J.S(bp, "label"), 40), "cells", cells, "page", page, "settings", partSettings.ToArray()));
        }

        // Keyboard add-ins: a template the Centerpiece overlay draws, filled from values the plugin's pages send (xcc.keyboard).
        var keyboardAddins = new List<object>();
        var rawAddins = m.ContainsKey("keyboardAddins") ? m["keyboardAddins"] as object[] : new object[0];
        if (rawAddins == null || rawAddins.Length > 4) throw new ArgumentException("keyboardAddins must be a list of at most 4.");
        var addinIds = new HashSet<string>();
        foreach (var o in rawAddins)
        {
            var ka = o as Dictionary<string, object>;
            if (ka == null) throw new ArgumentException("Each keyboard add-in must be an object.");
            foreach (var k in ka.Keys)
                if (!new[] { "id", "label", "w", "h", "template" }.Contains(k)) throw new ArgumentException("Unknown keyboard add-in field: " + Clip(k, 40));
            var kid = J.S(ka, "id");
            if (!KeyRx.IsMatch(kid) || !addinIds.Add(kid)) throw new ArgumentException("Keyboard add-in ids must be unique words of letters, digits and _ (up to 32).");
            var tpl = ka.ContainsKey("template") ? ka["template"] as Dictionary<string, object> : null;
            if (tpl == null || tpl.Keys.Any(k => !new[] { "label", "value", "sub", "bar", "tone" }.Contains(k)) || J.S(tpl, "value") == "")
                throw new ArgumentException("Keyboard add-in " + kid + ": template needs a value, and may have label, sub, bar and tone.");
            Func<string, int, int, int, int> size = (k, def, lo, hi) =>
            {
                double d;
                return ka.ContainsKey(k) && double.TryParse(Convert.ToString(ka[k], System.Globalization.CultureInfo.InvariantCulture), System.Globalization.NumberStyles.Float,
                    System.Globalization.CultureInfo.InvariantCulture, out d) ? (int)Math.Max(lo, Math.Min(hi, Math.Round(d))) : def;
            };
            keyboardAddins.Add(J.O("id", kid, "label", Clip(J.S(ka, "label") == "" ? kid : J.S(ka, "label"), 40), "w", size("w", 240, 96, 960), "h", size("h", 104, 48, 550),
                "template", J.O("label", Clip(J.S(tpl, "label"), 80), "value", Clip(J.S(tpl, "value"), 80), "sub", Clip(J.S(tpl, "sub"), 80), "bar", Clip(J.S(tpl, "bar"), 80), "tone", Clip(J.S(tpl, "tone"), 80))));
        }


        return new Plugin
        {
            Id = id, Folder = folder, Entry = entry, Permissions = permissions.ToArray(), Hosts = hosts,
            Info = J.O("id", id, "name", title, "version", version, "entry", entry, "description", description, "author", author, "icon", mark,
                "size", J.O("w", Math.Max(w, minW), "h", Math.Max(hgt, minH), "min", new object[] { minW, minH }),
                "permissions", permissions.ToArray(), "hosts", hostText.ToArray(), "settings", settings.ToArray(), "barParts", barParts.ToArray(), "keyboardAddins", keyboardAddins.ToArray(), "needsConnection", needs,
                "homeHosts", hosts.Where(x => x.Setting != null).Select(x => (object)J.O("text", x.Text, "setting", x.Setting, "label", x.Label, "schemes", x.Schemes, "ports", x.Ports.Cast<object>().ToArray())).ToArray())
        };
    }

    // A list of settings (the plugin's, or one bar part's), checked and tidied.
    static List<object> ParseSettings(object[] rawSettings, string where)
    {
        var settings = new List<object>();
        
        if (rawSettings == null || rawSettings.Length > 30) throw new ArgumentException(where + "settings must be a list of at most 30.");
        var keys = new HashSet<string>();
        foreach (var o in rawSettings)
        {
            var s = o as Dictionary<string, object>;
            if (s == null) throw new ArgumentException("Each setting must be an object.");
            var key = J.S(s, "key");
            if (!KeyRx.IsMatch(key) || !keys.Add(key)) throw new ArgumentException("Setting keys must be unique words of letters, digits and _ (up to 32).");
            var type = s.ContainsKey("type") ? J.S(s, "type") : "text";
            if (!SettingTypes.Contains(type)) throw new ArgumentException("Setting " + key + ": type must be one of " + string.Join(", ", SettingTypes) + ".");
            var options = new List<object>();
            if (type == "select")
            {
                var raws = J.A(s, "options");
                if (raws.Length == 0 || raws.Length > 50) throw new ArgumentException("Setting " + key + ": a select needs 1 to 50 options.");
                foreach (var x in raws)
                {
                    var pair = x as object[];
                    var value = pair != null && pair.Length == 2 ? Convert.ToString(pair[0]) : Convert.ToString(x);
                    var label = pair != null && pair.Length == 2 ? Convert.ToString(pair[1]) : value;
                    options.Add(new object[] { Clip(value, 80), Clip(label, 80) });
                }
            }
            object def = s.ContainsKey("default") ? s["default"] : null;
            if (def != null && !(def is string || def is bool || def is int || def is decimal || def is double)) throw new ArgumentException("Setting " + key + ": default must be text, a number or true/false.");
            if (def is string) def = Clip((string)def, 500);
            settings.Add(J.O("key", key, "type", type, "label", Clip(J.S(s, "label") == "" ? key : J.S(s, "label"), 60), "default", def, "options", options.ToArray()));
        }
        return settings;
    }

    static string Clip(string s, int n) { s = s ?? ""; return s.Length > n ? s.Substring(0, n) : s; }
    static int Cells(object o, int fallback, int max)
    {
        if (o == null) return fallback;
        double d;
        try { d = Convert.ToDouble(o, System.Globalization.CultureInfo.InvariantCulture); } catch (Exception) { throw new ArgumentException("size values must be numbers."); }
        return (int)Math.Max(2, Math.Min(max, Math.Round(d)));
    }
    static string Text(Dictionary<string, object> m, string key, int min, int max, bool required)
    {
        if (!m.ContainsKey(key)) { if (required) throw new ArgumentException("manifest.json needs " + key + "."); return ""; }
        var s = m[key] as string;
        if (s == null || s.Trim().Length < min || s.Length > max) throw new ArgumentException(key + " must be text of " + min + " to " + max + " characters.");
        if (s.Any(ch => char.IsControl(ch))) throw new ArgumentException(key + " has control characters.");
        return s.Trim();
    }

    // "api.example.com" means https on port 443 only. "http://192.168.1.20:8080" names the scheme and port exactly.
    // { "setting": "console", "schemes": ["https"], "ports": [443] }: a device on the home network at the address the
    // user types into that setting of the tile. Which address is allowed is checked on every request (Fetch).
    static Host ParseSettingHost(Dictionary<string, object> spec)
    {
        foreach (var k in spec.Keys)
            if (k != "setting" && k != "schemes" && k != "ports") throw new ArgumentException("Unknown hosts field: " + Clip(k, 40) + ". A host from a setting has setting, schemes and ports.");
        var key = J.S(spec, "setting");
        if (!Regex.IsMatch(key, "^[A-Za-z][A-Za-z0-9_]{0,31}$")) throw new ArgumentException("hosts: setting must name one of the plugin's settings.");
        var rawSchemes = spec.ContainsKey("schemes") ? spec["schemes"] as object[] : new object[] { "https" };
        if (rawSchemes == null || rawSchemes.Length == 0 || rawSchemes.Length > 2 || rawSchemes.Any(x => !"https".Equals(x) && !"http".Equals(x)))
            throw new ArgumentException("hosts: schemes is a list of https and http.");
        var schemes = rawSchemes.Cast<string>().Distinct().ToArray();
        var ports = new List<int>();
        if (!spec.ContainsKey("ports")) ports.AddRange(schemes.Select(x => x == "https" ? 443 : 80));
        else
        {
            var rawPorts = spec["ports"] as object[];
            if (rawPorts == null || rawPorts.Length == 0 || rawPorts.Length > 5) throw new ArgumentException("hosts: ports is a list of 1 to 5 port numbers.");
            foreach (var x in rawPorts)
            {
                double n;
                if (x == null || !double.TryParse(Convert.ToString(x, System.Globalization.CultureInfo.InvariantCulture), System.Globalization.NumberStyles.Float, System.Globalization.CultureInfo.InvariantCulture, out n)
                    || n != Math.Floor(n) || n < 1 || n > 65535) throw new ArgumentException("hosts: " + Clip(Convert.ToString(x), 20) + " is not a port number.");
                ports.Add((int)n);
            }
        }
        return new Host { Setting = key, Schemes = schemes, Ports = ports.Distinct().ToArray(), Text = "setting:" + key };
    }

    // A private home-network address: 10/8, 172.16/12, 192.168/16, or an IPv6 unique local address (fc00::/7). Never this
    // PC, link-local, multicast or a public address, which none of these ranges hold.
    static bool IsHome(IPAddress ip)
    {
        if (ip.IsIPv4MappedToIPv6) ip = ip.MapToIPv4();
        var b = ip.GetAddressBytes();
        if (ip.AddressFamily == AddressFamily.InterNetwork) return b[0] == 10 || (b[0] == 172 && b[1] >= 16 && b[1] <= 31) || (b[0] == 192 && b[1] == 168);
        return ip.AddressFamily == AddressFamily.InterNetworkV6 && (b[0] & 0xfe) == 0xfc;
    }

    // What the user typed into a device-address setting, as a host name: a private address, or a name ending in .local
    // (checked again once it resolves). A scheme or a trailing / is forgiven; a path, port or user name is not.
    static string HomeName(string typed)
    {
        var v = (typed ?? "").Trim().ToLowerInvariant();
        if (v.StartsWith("https://")) v = v.Substring(8); else if (v.StartsWith("http://")) v = v.Substring(7);
        v = v.TrimEnd('/');
        if (v.StartsWith("[") && v.EndsWith("]")) v = v.Substring(1, v.Length - 2);
        IPAddress ip;
        if (IPAddress.TryParse(v, out ip)) return (v.Contains(":") || v.Count(ch => ch == '.') == 3) && IsHome(ip) ? ip.ToString() : null;
        return Regex.IsMatch(v, @"^([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+local$") ? v : null;
    }

    // The value of one setting of a tile of this plugin (or of one of its top bar parts), as saved in the layout.
    static string TileSetting(string plugin, string tile, string key)
    {
        if (string.IsNullOrEmpty(tile)) return "";
        var panels = J.Get(Store.Config, "panels") as Dictionary<string, object>;
        if (panels == null) return "";
        foreach (var p in panels.Values.OfType<Dictionary<string, object>>())
        {
            foreach (var t in J.A(p, "tiles").OfType<Dictionary<string, object>>())
                if (J.S(t, "id") == tile && J.S(t, "plugin") == plugin) return J.S(J.Get(t, "settings"), key);
            var bar = J.Get(p, "bar") as Dictionary<string, object>;
            if (bar != null && tile.StartsWith("bar-"))
                foreach (var part in J.A(bar, "parts").OfType<Dictionary<string, object>>())
                    if (J.S(part, "id") == tile.Substring(4) && J.S(part, "kind").StartsWith("plugin:" + plugin + ":")) return J.S(part, key);
        }
        return "";
    }

    public static Host ParseHost(string s)
    {
        if (s == null || s.Length > 120) return null;
        var m = HostRx.Match(s.Trim().ToLowerInvariant());
        if (!m.Success) return null;
        var scheme = m.Groups[1].Success ? m.Groups[1].Value : "https";
        int port = m.Groups[3].Success ? int.Parse(m.Groups[3].Value) : scheme == "https" ? 443 : 80;
        if (port < 1 || port > 65535) return null;
        var name = m.Groups[2].Value.Trim('[', ']');
        IPAddress ip;
        var literal = IPAddress.TryParse(name, out ip);
        if (!literal && !name.Contains(".")) return null; // "localhost", bare machine names
        if (literal && !Reachable(ip, true)) return null;
        return new Host { Scheme = scheme, Name = name, Port = port, Literal = literal, Text = s.Trim().ToLowerInvariant() };
    }

    // A file of the plugin, or null if the path leaves its folder, passes through a link, or is not a plain file name.
    static string Resolve(string folder, string relative)
    {
        if (string.IsNullOrEmpty(relative) || relative.Length > 200 || !FileRx.IsMatch(relative)) return null;
        var root = Path.GetFullPath(folder).TrimEnd(Path.DirectorySeparatorChar) + Path.DirectorySeparatorChar;
        var full = Path.GetFullPath(Path.Combine(root, relative.Replace('/', Path.DirectorySeparatorChar)));
        if (!full.StartsWith(root, StringComparison.OrdinalIgnoreCase) || !File.Exists(full)) return null;
        for (var at = full; at.Length >= root.Length; at = Path.GetDirectoryName(at))
            if ((File.GetAttributes(at) & FileAttributes.ReparsePoint) != 0) return null;
        return full;
    }

    // ---------- Serving plugin files: /plugins/<id>/<file> ----------
    public static void Serve(System.Net.HttpListenerContext c, string rest)
    {
        var r = c.Response;
        r.Headers["X-Content-Type-Options"] = "nosniff";
        r.Headers["Referrer-Policy"] = "no-referrer";
        r.Headers["Cache-Control"] = "no-cache";
        if (c.Request.HttpMethod != "GET" && c.Request.HttpMethod != "HEAD") { NotFound(c, 405); return; }
        // The raw path: %2e%2e and %2f are never decoded into a way out.
        var raw = c.Request.RawUrl ?? "";
        var q = raw.IndexOf('?');
        if (q >= 0) raw = raw.Substring(0, q);
        if (!raw.StartsWith("/plugins/") || raw.Contains("%") || raw.Contains("\\") || raw.Contains("..")) { NotFound(c, 404); return; }
        rest = raw.Substring(9);
        var slash = rest.IndexOf('/');
        var id = slash > 0 ? rest.Substring(0, slash) : "";
        var p = Find(id);
        var file = p == null ? null : Resolve(p.Folder, rest.Substring(slash + 1));
        string type;
        if (file == null || !fileTypes.TryGetValue(Path.GetExtension(file).ToLowerInvariant(), out type) || new FileInfo(file).Length > 20L << 20) { NotFound(c, 404); return; }

        // Only this plugin's own files, inline code and data: pictures. No requests anywhere, no frames, no forms,
        // and sandboxed even if someone opens the address directly in a tab.
        var own = Server.Url + "plugins/" + p.Id + "/";
        r.Headers["Content-Security-Policy"] = "default-src 'none'; script-src 'unsafe-inline' " + own + "; style-src 'unsafe-inline' " + own +
            "; img-src " + own + " data: blob:; font-src " + own + " data:; media-src " + own + " data: blob:; connect-src 'none'; frame-src 'none'; child-src 'none'; worker-src 'none'" +
            "; object-src 'none'; manifest-src 'none'; form-action 'none'; base-uri 'none'; sandbox allow-scripts";
        r.Headers["Permissions-Policy"] = "camera=(), microphone=(), geolocation=(), usb=(), serial=(), hid=(), bluetooth=(), payment=(), clipboard-read=(), clipboard-write=(), display-capture=()";
        r.StatusCode = 200;
        r.ContentType = type;
        var data = File.ReadAllBytes(file);
        r.ContentLength64 = data.Length;
        if (c.Request.HttpMethod == "GET") r.OutputStream.Write(data, 0, data.Length);
    }

    static void NotFound(System.Net.HttpListenerContext c, int status)
    {
        var data = Encoding.UTF8.GetBytes("Not found");
        c.Response.StatusCode = status;
        c.Response.ContentType = "text/plain";
        c.Response.ContentLength64 = data.Length;
        c.Response.OutputStream.Write(data, 0, data.Length);
    }

    // ---------- Actions ----------
    public override object Do(string action, object a)
    {
        switch (action)
        {
            case "fetch": return Fetch(J.S(a, "id"), a);
            case "cert.pending": return CertPending(J.S(a, "plugin"), PinKey(J.S(a, "host"), J.Get(a, "port")));
            case "cert.trust": return CertTrust(J.S(a, "plugin"), PinKey(J.S(a, "host"), J.Get(a, "port")), J.S(a, "sha256"));
            case "cert.pins": return CertList(J.S(a, "plugin"));
            case "cert.forget": return CertForget(J.S(a, "plugin"), J.S(a, "host"));
            case "template": return InstallTemplate();
            case "secrets.get": return SecretsGet(J.S(a, "plugin"), J.S(a, "tile"));
            case "secret.set": return SecretSet(J.S(a, "plugin"), J.S(a, "tile"), J.S(a, "key"), J.S(a, "value"));
            case "open":
                Directory.CreateDirectory(Dir);
                System.Diagnostics.Process.Start("explorer.exe", "\"" + Dir + "\"");
                return null;
        }
        return base.Do(action, a);
    }

    // ---------- Secret settings ----------
    // A plugin's "secret" settings (API tokens and the like) live in the DPAPI store (signins.bin), one entry per tile,
    // never in config.json, so they stay out of the layout, its backups, /api/config and the whole-layout download.
    static readonly object secretGate = new object();
    static readonly Regex TileRx = new Regex("^[A-Za-z0-9_-]{1,40}$");

    static HashSet<string> SecretKeys(Plugin p)
    {
        return new HashSet<string>(((object[])p.Info["settings"]).OfType<Dictionary<string, object>>().Where(s => J.S(s, "type") == "secret").Select(s => J.S(s, "key")));
    }

    static Dictionary<string, object> SecretValues(string plugin, string tile)
    {
        var o = J.Parse(Store.Secret("plugin:" + tile) ?? "") as Dictionary<string, object>;
        var values = o == null || J.S(o, "plugin") != plugin ? null : J.Get(o, "values") as Dictionary<string, object>;
        return values ?? new Dictionary<string, object>();
    }

    // Secrets of plugin tiles that are no longer in the layout are wiped, every few minutes. Never with no layout loaded.
    static DateTime pruned;
    static readonly Dictionary<string, DateTime> secretSetAt = new Dictionary<string, DateTime>(); // a new tile's secret may come before its layout is saved
    static void PruneSecrets()
    {
        if ((DateTime.Now - pruned).TotalMinutes < 5) return;
        pruned = DateTime.Now;
        try
        {
            var panels = J.Get(Store.Config, "panels") as Dictionary<string, object>;
            if (panels == null || panels.Count == 0) return;
            var ids = new HashSet<string>(panels.Values.OfType<Dictionary<string, object>>()
                .SelectMany(p => J.A(p, "tiles").OfType<Dictionary<string, object>>()).Select(t => J.S(t, "id")));
            lock (secretGate)
                foreach (var name in Store.SecretNames())
                    if (name.StartsWith("plugin:") && !ids.Contains(name.Substring(7)) && Store.Secret(name) != "" && !(secretSetAt.ContainsKey(name) && (DateTime.Now - secretSetAt[name]).TotalMinutes < 30)) Store.SetSecret(name, "");
        }
        catch (Exception e) { Log.Write("plugins: tidying secrets: " + e.Message); }
    }

    // The tile's secret values, for the panel to hand to the plugin in ready and settings.get.
    static object SecretsGet(string plugin, string tile)
    {
        var p = Find(plugin);
        if (p == null || !TileRx.IsMatch(tile ?? "")) throw new ArgumentException("No such plugin tile.");
        var keys = SecretKeys(p);
        lock (secretGate) return SecretValues(plugin, tile).Where(kv => keys.Contains(kv.Key)).ToDictionary(kv => kv.Key, kv => kv.Value);
    }

    // Sets (or with an empty value, removes) one secret setting of one tile. Only keys the manifest marks as secret.
    static object SecretSet(string plugin, string tile, string key, string value)
    {
        var p = Find(plugin);
        if (p == null || !TileRx.IsMatch(tile ?? "")) throw new ArgumentException("No such plugin tile.");
        if (!SecretKeys(p).Contains(key ?? "")) throw new ArgumentException("That is not one of this plugin's secret settings.");
        if ((value ?? "").Length > 4096) throw new ArgumentException("A secret setting must stay under 4 KB.");
        lock (secretGate)
        {
            var values = SecretValues(plugin, tile);
            if (string.IsNullOrEmpty(value)) values.Remove(key); else values[key] = value;
            Store.SetSecret("plugin:" + tile, values.Count == 0 ? "" : J.Text(J.O("plugin", plugin, "values", values)));
            secretSetAt["plugin:" + tile] = DateTime.Now;
            return values.Keys.ToArray();
        }
    }

    // The starter plugin from docs\plugin-template (or plugin-template beside the app), copied into data\plugins.
    static string TemplateDir()
    {
        foreach (var d in new[] { Path.Combine(AppDomain.CurrentDomain.BaseDirectory, "docs", "plugin-template"), Path.Combine(AppDomain.CurrentDomain.BaseDirectory, "plugin-template") })
            if (File.Exists(Path.Combine(d, "manifest.json"))) return d;
        return null;
    }

    static object InstallTemplate()
    {
        var from = TemplateDir();
        if (from == null) throw new InvalidOperationException("The plugin template is not in this copy of the app.");
        var id = J.S(J.Parse(File.ReadAllText(Path.Combine(from, "manifest.json"))), "id");
        if (!IdRx.IsMatch(id)) throw new InvalidOperationException("The template's id is not valid.");
        var to = Path.Combine(Dir, id);
        if (Directory.Exists(to)) throw new InvalidOperationException("The starter plugin is already in data\\plugins\\" + id + ".");
        Directory.CreateDirectory(to);
        foreach (var f in Directory.GetFiles(from, "*", SearchOption.AllDirectories))
        {
            var target = Path.Combine(to, f.Substring(from.Length + 1));
            Directory.CreateDirectory(Path.GetDirectoryName(target));
            File.Copy(f, target);
        }
        Log.Write("plugins: starter plugin copied to data\\plugins\\" + id);
        return J.O("id", id);
    }

    // ---------- Approved certificates of home devices: per plugin and host, in the protected store, never in packs ----------
    static readonly object pinGate = new object();
    static readonly Dictionary<string, Tuple<DateTime, Dictionary<string, object>>> pendingCerts = new Dictionary<string, Tuple<DateTime, Dictionary<string, object>>>();

    static string Sha256(byte[] data) { using (var h = SHA256.Create()) return BitConverter.ToString(h.ComputeHash(data)).Replace("-", ""); }
    static string PinKey(string host, object port) { return (host ?? "").Trim().ToLowerInvariant().Trim('[', ']') + ":" + Convert.ToString(port, System.Globalization.CultureInfo.InvariantCulture); }

    // Store and J look keys up as dotted paths, and plugin ids and addresses hold dots: so the store key has none, and
    // the pins are read with TryGetValue.
    static string PinStoreKey(string plugin) { return "certpins:" + plugin.Replace(".", "|"); }
    static Dictionary<string, object> Pins(string plugin)
    {
        var text = Store.Secret(PinStoreKey(plugin));
        try { return text == "" ? new Dictionary<string, object>() : (J.Parse(text) as Dictionary<string, object> ?? new Dictionary<string, object>()); }
        catch (Exception) { return new Dictionary<string, object>(); }
    }
    static Dictionary<string, object> CertPin(string plugin, string key)
    {
        object pin;
        lock (pinGate) return Pins(plugin).TryGetValue(key, out pin) ? pin as Dictionary<string, object> : null;
    }

    // The certificate this PC last saw from that host for that plugin, if it was refused in the last 30 minutes.
    static object CertPending(string plugin, string key)
    {
        lock (pinGate)
        {
            Tuple<DateTime, Dictionary<string, object>> seen;
            if (!pendingCerts.TryGetValue(plugin + "|" + key, out seen) || (DateTime.UtcNow - seen.Item1).TotalMinutes > 30) return null;
            object pin;
            return J.O("cert", seen.Item2, "replaces", Pins(plugin).TryGetValue(key, out pin) ? pin : null);
        }
    }

    // Only from the panel's own sheet (an /api call with this PC's key): a plugin cannot reach this. It pins exactly the
    // certificate this PC saw, and only if that is the one the sheet showed.
    static object CertTrust(string plugin, string key, string sha256)
    {
        if (Find(plugin) == null) throw new ArgumentException("That plugin is not installed.");
        lock (pinGate)
        {
            Tuple<DateTime, Dictionary<string, object>> seen;
            if (!pendingCerts.TryGetValue(plugin + "|" + key, out seen) || (DateTime.UtcNow - seen.Item1).TotalMinutes > 30 || J.S(seen.Item2, "sha256") != (sha256 ?? "").ToUpperInvariant())
                throw new InvalidOperationException("That certificate is not the one the device showed. Try the plugin again, then approve.");
            var pins = Pins(plugin);
            if (!pins.ContainsKey(key) && pins.Count >= 20) throw new InvalidOperationException("This plugin already has 20 approved certificates. Remove one in its settings first.");
            var c = seen.Item2;
            pins[key] = J.O("sha256", J.S(c, "sha256"), "subject", J.S(c, "subject"), "until", J.S(c, "until"), "at", DateTime.UtcNow.ToString("o"));
            Store.SetSecret(PinStoreKey(plugin), J.Text(pins));
            pendingCerts.Remove(plugin + "|" + key);
            Log.Write("plugins: a home device's certificate was approved for " + plugin); // not its address: logs go into diagnostics
        }
        return CertList(plugin);
    }

    static object CertList(string plugin)
    {
        lock (pinGate)
            return Pins(plugin).Select(kv => (object)J.O("host", kv.Key, "sha256", J.S(kv.Value, "sha256"), "subject", J.S(kv.Value, "subject"), "until", J.S(kv.Value, "until"), "at", J.S(kv.Value, "at"))).ToArray();
    }

    static object CertForget(string plugin, string key)
    {
        lock (pinGate)
        {
            var pins = Pins(plugin);
            if (pins.Remove(key)) Store.SetSecret(PinStoreKey(plugin), pins.Count == 0 ? "" : J.Text(pins));
        }
        return CertList(plugin);
    }

    // ---------- network:fetch ----------
    static readonly Dictionary<string, Queue<DateTime>> recent = new Dictionary<string, Queue<DateTime>>();
    static readonly string[] Methods = { "GET", "POST", "PUT", "PATCH", "DELETE" };

    // True for addresses a plugin may reach. Never this PC, link-local or multicast; addresses on the home network only
    // when the manifest lists that address itself (so a public name that resolves to a local address is refused).
    static bool Reachable(IPAddress ip, bool listedLiteral)
    {
        if (ip.IsIPv4MappedToIPv6) ip = ip.MapToIPv4();
        if (IPAddress.IsLoopback(ip) || ip.Equals(IPAddress.Any) || ip.Equals(IPAddress.IPv6Any) || ip.Equals(IPAddress.Broadcast)) return false;
        var b = ip.GetAddressBytes();
        if (ip.AddressFamily == AddressFamily.InterNetwork)
        {
            if (b[0] == 0 || b[0] == 127 || (b[0] == 169 && b[1] == 254) || b[0] >= 224) return false;
            bool local = b[0] == 10 || (b[0] == 172 && b[1] >= 16 && b[1] <= 31) || (b[0] == 192 && b[1] == 168) || (b[0] == 100 && b[1] >= 64 && b[1] <= 127);
            return !local || listedLiteral;
        }
        if (ip.IsIPv6LinkLocal || ip.IsIPv6Multicast || ip.IsIPv6SiteLocal) return false;
        bool unique = (b[0] & 0xfe) == 0xfc;
        return !unique || listedLiteral;
    }

    static object Fetch(string id, object a)
    {
        var p = Find(id);
        if (p == null) throw new ArgumentException("That plugin is not installed.");
        if (!p.Permissions.Contains("network:fetch")) throw new ArgumentException("This plugin did not ask for network:fetch.");
        // The user's own yes, kept in the layout when the plugin was added.
        var grant = J.Get(Store.Config, "pluginGrants") as Dictionary<string, object>;
        object g;
        if (grant == null || !grant.TryGetValue(id, out g) || !J.A(g, "permissions").Contains("network:fetch")) throw new ArgumentException("network:fetch has not been allowed for this plugin.");

        lock (recent)
        {
            Queue<DateTime> q;
            if (!recent.TryGetValue(id, out q)) recent[id] = q = new Queue<DateTime>();
            while (q.Count > 0 && (DateTime.UtcNow - q.Peek()).TotalSeconds > 60) q.Dequeue();
            if (q.Count >= 60) throw new InvalidOperationException("Too many requests: at most 60 a minute.");
            q.Enqueue(DateTime.UtcNow);
        }

        Uri uri;
        var url = J.S(a, "url");
        if (url.Length > 2000 || !Uri.TryCreate(url, UriKind.Absolute, out uri) || (uri.Scheme != "https" && uri.Scheme != "http") || uri.UserInfo != "")
            throw new ArgumentException("Not a web address this plugin may use.");
        var host = uri.IdnHost.ToLowerInvariant().Trim('[', ']');
        var match = p.Hosts.FirstOrDefault(x => x.Setting == null && x.Name == host && x.Scheme == uri.Scheme && x.Port == uri.Port);
        // Or the home-network device the user typed into this tile's setting (the panel says which tile is asking).
        if (match == null)
            foreach (var hs in p.Hosts.Where(x => x.Setting != null && x.Schemes.Contains(uri.Scheme) && x.Ports.Contains(uri.Port)))
                if (HomeName(TileSetting(id, J.S(a, "tile"), hs.Setting)) == host) { match = hs; break; }
        if (match == null) throw new ArgumentException(host + " is not in this plugin's hosts list" + (p.Hosts.Any(x => x.Setting != null)
            ? ", and is not the home-network device set in this tile's settings (a private address, or a name ending in .local)." : "."));
        if (!J.A(g, "hosts").Contains(match.Text)) throw new ArgumentException(host + " was added to the plugin after you allowed it. Allow it again in the editor.");

        IPAddress literalIp;
        var literal = IPAddress.TryParse(host, out literalIp);
        IPAddress[] addresses;
        try { addresses = literal ? new[] { literalIp } : Dns.GetHostAddresses(host); }
        catch (SocketException) { throw new InvalidOperationException("Could not find " + host + "."); }
        var fromSetting = match.Setting != null;
        // A .local name in the manifest is a home device too: same check as an address from a setting.
        var homeOnly = fromSetting || (!match.Literal && host.EndsWith(".local"));
        if (homeOnly)
        {
            // Only home-network addresses, and the request goes to the one checked here (below), so a name cannot be
            // answered with another address between the check and the connection.
            addresses = addresses.Where(IsHome).ToArray();
            if (addresses.Length == 0) throw new ArgumentException(host + " is not a device on your home network (a private address), so this plugin may not reach it.");
        }
        else if (addresses.Length == 0 || addresses.Any(ip => !Reachable(ip, match.Literal))) throw new ArgumentException(host + " points at this PC or the local network, which plugins may not reach.");
        // A device on the home network: its certificate may be self-signed, so the user can approve it once (pinned).
        var home = homeOnly || (match.Literal && IsHome(addresses[0]));

        var method = (J.S(a, "method") == "" ? "GET" : J.S(a, "method")).ToUpperInvariant();
        if (!Methods.Contains(method)) throw new ArgumentException("Method not allowed.");
        var body = J.Get(a, "body") == null ? null : J.S(a, "body");
        if (body != null && body.Length > 256 * 1024) throw new ArgumentException("The request body is over 256 KB.");
        if ((url + body + J.Text(J.Get(a, "headers"))).IndexOf(Store.Token, StringComparison.OrdinalIgnoreCase) >= 0) throw new ArgumentException("Refused.");

        // Plain http goes to the address just checked, so the name cannot be pointed elsewhere between the check and
        // the connection (DNS rebinding). https keeps the name for its certificate, which a local service cannot present.
        var target = uri;
        if (!literal && (uri.Scheme == "http" || home))
            target = new UriBuilder(uri) { Host = addresses[0].AddressFamily == AddressFamily.InterNetworkV6 ? "[" + addresses[0] + "]" : addresses[0].ToString() }.Uri;
        var r = (HttpWebRequest)WebRequest.Create(target);
        if (target != uri) r.Host = uri.IsDefaultPort ? uri.Host : uri.Host + ":" + uri.Port;
        r.Method = method;
        r.Proxy = null; // straight to the checked address
        r.AllowAutoRedirect = false; // a redirect comes back to the plugin, whose next request is checked again
        r.Timeout = r.ReadWriteTimeout = 10000;
        r.UserAgent = "XeneonControlCenter-Plugin/1.0";
        r.CookieContainer = null;
        r.AutomaticDecompression = DecompressionMethods.GZip | DecompressionMethods.Deflate;
        // Home devices over https: Windows' own check, or the one certificate the user approved for this plugin and this
        // host (then a name that does not match is allowed, as self-signed certificates rarely name the address). Every
        // request makes its own connection, so it never rides on one that another plugin's approval let through.
        // Other hosts keep the full Windows check: nothing here is set for them.
        var pinKey = host + ":" + uri.Port;
        string certCode = null;
        Dictionary<string, object> certSeen = null;
        if (home && uri.Scheme == "https")
        {
            r.KeepAlive = false;
            r.ConnectionGroupName = "plugin-" + Guid.NewGuid().ToString("N");
            r.ServerCertificateValidationCallback = (sender, certificate, chain, errors) =>
            {
                if (certificate == null) return false;
                var c2 = new X509Certificate2(certificate);
                var fingerprint = Sha256(c2.RawData);
                var pin = CertPin(id, pinKey);
                if (pin != null && J.S(pin, "sha256") == fingerprint) return true;
                if (pin == null && errors == SslPolicyErrors.None) return true;
                certCode = pin == null ? "cert_unapproved" : "cert_changed";
                certSeen = J.O("host", host, "port", uri.Port, "sha256", fingerprint, "subject", Clip(c2.Subject, 200), "issuer", Clip(c2.Issuer, 200),
                    "from", c2.NotBefore.ToUniversalTime().ToString("o"), "until", c2.NotAfter.ToUniversalTime().ToString("o"));
                return false;
            };
        }
        var headers = J.Get(a, "headers") as Dictionary<string, object>;
        if (headers != null)
        {
            if (headers.Count > 20) throw new ArgumentException("Too many headers.");
            foreach (var kv in headers)
            {
                var name = kv.Key.Trim();
                var value = Convert.ToString(kv.Value);
                if (value.Length > 4000 || value.IndexOfAny(new[] { '\r', '\n' }) >= 0) throw new ArgumentException("Header " + Clip(name, 40) + " is not allowed.");
                if (name.Equals("Accept", StringComparison.OrdinalIgnoreCase)) r.Accept = value;
                else if (name.Equals("Content-Type", StringComparison.OrdinalIgnoreCase)) r.ContentType = value;
                else if (name.Equals("Authorization", StringComparison.OrdinalIgnoreCase) || name.Equals("Accept-Language", StringComparison.OrdinalIgnoreCase)
                    || (Regex.IsMatch(name, "^X-[A-Za-z0-9-]{1,40}$") && !name.Equals("X-Key", StringComparison.OrdinalIgnoreCase))) r.Headers[name] = value;
                else throw new ArgumentException("Header " + Clip(name, 40) + " is not allowed. Use Accept, Content-Type, Authorization, Accept-Language or X-...");
            }
        }
        HttpWebResponse res;
        try
        {
            if (body != null)
            {
                var data = Encoding.UTF8.GetBytes(body);
                if (r.ContentType == null) r.ContentType = "application/json";
                r.ContentLength = data.Length;
                using (var s = r.GetRequestStream()) s.Write(data, 0, data.Length); // the connection (and certificate) is made here
            }
            else if (method != "GET") r.ContentLength = 0;
            res = (HttpWebResponse)r.GetResponse();
        }
        catch (WebException e)
        {
            if (certCode != null)
            {
                // Kept for the panel's approval sheet, which shows the user what this PC saw (never what the plugin says).
                lock (pinGate) pendingCerts[id + "|" + pinKey] = Tuple.Create(DateTime.UtcNow, certSeen);
                return J.O("status", 0, "error", certCode, "cert", certSeen, "message", certCode == "cert_changed"
                    ? "This device's certificate changed since you approved it. It may be a different device."
                    : "This device's certificate is not one Windows trusts. Approve it once on the panel to use it.");
            }
            res = e.Response as HttpWebResponse;
            if (res == null) throw new InvalidOperationException("The request failed: " + e.Status);
        }
        using (res)
        {
            var bytes = new MemoryStream();
            using (var s = res.GetResponseStream())
            {
                var buffer = new byte[65536];
                int n;
                while ((n = s.Read(buffer, 0, buffer.Length)) > 0)
                {
                    bytes.Write(buffer, 0, n);
                    if (bytes.Length > 2 << 20) throw new InvalidOperationException("The answer is over 2 MB.");
                }
            }
            var type = res.ContentType ?? "";
            var text = Regex.IsMatch(type, @"^(text/|application/(json|xml|[\w.+-]*\+(json|xml))|application/javascript)", RegexOptions.IgnoreCase) || type == "";
            return J.O("status", (int)res.StatusCode, "type", type, "location", res.Headers["Location"],
                "body", text ? Encoding.UTF8.GetString(bytes.ToArray()) : Convert.ToBase64String(bytes.ToArray()), "base64", !text);
        }
    }
}
