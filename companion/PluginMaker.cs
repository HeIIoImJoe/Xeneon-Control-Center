using System;
using System.Collections.Generic;
using System.Drawing;
using System.IO;
using System.Linq;
using System.Text;
using System.Text.RegularExpressions;
using System.Windows.Forms;

// Plugins written with the person's own Claude, through the same local connector as the skin maker (companion\SkinMaker.cs).
// Claude writes a draft into data\plugin-drafts\<id>; the app checks it with the plugin service's own manifest check
// (companion\Plugins.cs) and a code check for what the sandbox does not or cannot stop (WebRTC, obfuscated code, keys in
// files, unused permissions); and only a tap on Install in a window on this PC copies it into data\plugins. Adding its
// tile then asks for the usual Allow, as for any plugin. Drafts and plugins stay on this PC; nothing is published.
static class PluginMaker
{
    static readonly string drafts = Path.Combine(Store.Dir, "plugin-drafts"), made = Path.Combine(drafts, "installed.txt");
    static readonly object gate = new object();
    static Dictionary<string, object> askView; static string askId;

    public static object Call(string call, object args)
    {
        switch (call)
        {
            case "pluginSdk": return Sdk();
            case "pluginDrafts": return Drafts();
            case "pluginGet": return Get(J.S(args, "id"));
            case "pluginSave": return Save(J.S(args, "id"), J.Get(args, "files") as Dictionary<string, object>, J.B(args, "replace"));
            case "pluginCheck": return Check(J.S(args, "id"));
            case "pluginInstall": return InstallAsk(J.S(args, "id"));
            case "pluginInstallStatus": lock (gate) return askView;
        }
        throw new ArgumentException("Unknown plugin maker call.");
    }

    static string Folder(string id)
    {
        if (!PluginService.SafeId(id)) throw new ArgumentException("A plugin id is lower-case letters, digits, dots, dashes and underscores (for example com.yourname.weather), up to 64.");
        return Path.Combine(drafts, id);
    }

    // The SDK helper every plugin uses, as this app ships it. Every draft gets exactly this copy: the app writes it on each
    // save (whatever Claude sent under that name), and the check only skips xcc.js while it still matches byte for byte.
    static string AppXcc() { return Path.Combine(AppDomain.CurrentDomain.BaseDirectory, "docs", "plugin-template", "xcc.js"); }

    static void PutXcc(string dir)
    {
        var from = AppXcc();
        if (!File.Exists(from)) throw new InvalidOperationException("The app's xcc.js (docs\\plugin-template) is missing. Reinstall Xeneon Control Center.");
        Directory.CreateDirectory(dir);
        File.Copy(from, Path.Combine(dir, "xcc.js"), true);
    }

    static bool SameAsAppXcc(string file)
    {
        try { var a = File.ReadAllBytes(AppXcc()); var b = File.ReadAllBytes(file); return a.Length == b.Length && a.SequenceEqual(b); }
        catch (Exception) { return false; }
    }

    // The starter plugin's files (xcc.js is the SDK helper the app adds to every draft), from this app's own folder.
    static object Sdk()
    {
        var from = new[] { Path.Combine(AppDomain.CurrentDomain.BaseDirectory, "docs", "plugin-template") }.FirstOrDefault(d => File.Exists(Path.Combine(d, "manifest.json")));
        var files = new Dictionary<string, object>();
        if (from != null)
            foreach (var f in Directory.GetFiles(from).Where(f => new FileInfo(f).Length < 200000))
                files[Path.GetFileName(f)] = File.ReadAllText(f);
        files.Remove("xcc.js");
        return J.O("template", files, "permissions", PluginService.Known, "note", "Don't send xcc.js: the app adds its own copy to every draft when you save (load it with <script src=\"xcc.js\">). The full SDK guide is in the xeneon-plugin-skill skill (REFERENCE.md).");
    }

    static object Drafts()
    {
        if (!Directory.Exists(drafts)) return new object[0];
        var installed = Installed();
        return Directory.GetDirectories(drafts).Select(d => (object)J.O("id", Path.GetFileName(d), "at", Directory.GetLastWriteTimeUtc(d).ToString("o"),
            "installed", installed.Contains(Path.GetFileName(d)))).ToArray();
    }

    static object Get(string id)
    {
        var dir = Folder(id);
        if (!Directory.Exists(dir)) throw new ArgumentException("No draft with that id on this PC.");
        var files = new Dictionary<string, object>();
        foreach (var f in Directory.GetFiles(dir, "*", SearchOption.AllDirectories))
        {
            var rel = f.Substring(dir.Length + 1).Replace('\\', '/');
            files[rel] = IsText(rel) ? (object)File.ReadAllText(f) : "(binary, " + new FileInfo(f).Length / 1024 + " KB)";
        }
        return J.O("id", id, "files", files);
    }

    static bool IsText(string rel) { return Regex.IsMatch(rel, @"\.(html|js|css|json|svg|txt)$", RegexOptions.IgnoreCase); }

    // files: { "manifest.json": "...", "index.html": "...", "icons/a.png": "base64:..." }. replace: start the folder afresh.
    static object Save(string id, Dictionary<string, object> files, bool replace)
    {
        var dir = Folder(id);
        if (files == null || files.Count == 0) throw new ArgumentException("Send files: { \"manifest.json\": \"...\", \"index.html\": \"...\" }.");
        if (files.Count > 60) throw new ArgumentException("A plugin draft has up to 60 files.");
        long total = 0;
        var write = new List<Tuple<string, byte[]>>();
        foreach (var kv in files)
        {
            var rel = kv.Key.Replace('\\', '/').Trim();
            if (!PluginService.SafeFileName(rel) || !PluginService.ServedType(rel)) throw new ArgumentException(rel + ": file names use letters, digits, _ - and dots, in folders by /, and the types plugins may serve (.html .js .css .json .svg .png .jpg .gif .webp .woff .woff2 .ttf .txt).");
            var s = Convert.ToString(kv.Value) ?? "";
            byte[] bytes;
            if (s.StartsWith("base64:")) { try { bytes = Convert.FromBase64String(s.Substring(7)); } catch (Exception) { throw new ArgumentException(rel + ": not valid base64."); } }
            else if (IsText(rel)) bytes = new UTF8Encoding(false).GetBytes(s);
            else throw new ArgumentException(rel + ": pictures and fonts are sent as \"base64:...\".");
            total += bytes.Length;
            if (bytes.Length > 2 << 20 || total > 8 << 20) throw new ArgumentException("A draft is up to 2 MB a file and 8 MB in all.");
            write.Add(Tuple.Create(rel, bytes));
        }
        lock (gate)
        {
            if (replace && Directory.Exists(dir)) Directory.Delete(dir, true);
            foreach (var w in write)
            {
                if (w.Item1 == "xcc.js") continue; // the app's own copy goes in below
                var target = Path.Combine(dir, w.Item1.Replace('/', '\\'));
                Directory.CreateDirectory(Path.GetDirectoryName(target));
                File.WriteAllBytes(target, w.Item2);
            }
            PutXcc(dir);
        }
        var report = CheckReport(id);
        report["savedIn"] = "this PC only (Xeneon Control Center's data folder, plugin-drafts)";
        return report;
    }

    static object Check(string id) { return CheckReport(id); }

    // What a check looks for in the code. Errors stop an install; warnings are for Claude to fix or explain.
    static readonly Tuple<Regex, string>[] blocked = {
        Tuple.Create(new Regex(@"RTCPeerConnection|webkitRTCPeerConnection|RTCDataChannel"), "WebRTC: it could send what the plugin reads past the sandbox. Plugins may not use it."),
        Tuple.Create(new Regex(@"(?<![\w.])fetch\s*\(|XMLHttpRequest|new\s+WebSocket|EventSource|sendBeacon|importScripts"), "its own network requests: the sandbox blocks them. Use xcc.fetch with network:fetch and the host in hosts."),
        Tuple.Create(new Regex(@"localStorage|sessionStorage|indexedDB|document\.cookie|caches\.open"), "browser storage: plugins have none. Use xcc.settings (storage permission)."),
        Tuple.Create(new Regex(@"(?<![\w.])eval\s*\(|new\s+Function\s*\(|set(Timeout|Interval)\s*\(\s*['""`]"), "code built from text (eval, new Function, string timers)."),
        Tuple.Create(new Regex(@"window\.open\s*\(|(top|parent)\.location|<(iframe|object|embed|form)[\s>]"), "leaving the tile (pop-ups, navigation, frames, forms): the panel stops a plugin that tries."),
        Tuple.Create(new Regex(@"(src|href|action)\s*=\s*[""']?\s*(https?:)?//|url\(\s*[""']?\s*(https?:)?//|@import\s+(url\()?\s*[""']?(https?:)?//", RegexOptions.IgnoreCase), "files from the web: plugins load only their own files and data: pictures."),
        Tuple.Create(new Regex(@"_0x[0-9a-f]{3,}|(\\x[0-9a-f]{2}){8,}|String\.fromCharCode\s*\((\s*\d+\s*,){10,}|atob\s*\(\s*['""][A-Za-z0-9+/=]{200,}", RegexOptions.IgnoreCase), "obfuscated code: everything must be plain, readable source."),
        Tuple.Create(new Regex(@"(sk-[A-Za-z0-9_-]{20,}|AKIA[0-9A-Z]{16}|ghp_[A-Za-z0-9]{30,}|xox[abp]-[A-Za-z0-9-]{20,}|AIza[0-9A-Za-z_-]{30,})"), "a key or token written into the files: use a secret setting the person types in.")
    };
    static readonly Dictionary<string, Regex> uses = new Dictionary<string, Regex> {
        { "metrics:read", new Regex(@"xcc\.metrics\b|on\(\s*['""]metrics") }, { "media:read", new Regex(@"xcc\.media\b|on\(\s*['""]media") },
        { "media:control", new Regex(@"act\(\s*['""]media") }, { "audio:read", new Regex(@"xcc\.audio\b|on\(\s*['""]audio") },
        { "audio:control", new Regex(@"act\(\s*['""]audio") }, { "actions:run", new Regex(@"xcc\.(buttons|press)\b") },
        { "storage", new Regex(@"settings\.set\b") }, { "network:fetch", new Regex(@"xcc\.fetch\b") },
        { "media:stream", new Regex(@"xcc\.playStream\b") } };

    static Dictionary<string, object> CheckReport(string id)
    {
        var dir = Folder(id);
        if (!Directory.Exists(dir)) throw new ArgumentException("No draft with that id on this PC.");
        var errors = new List<object>(); var warnings = new List<object>();
        object manifest = null; string[] permissions = new string[0]; string[] hosts = new string[0];
        try
        {
            var p = PluginService.Check(dir);
            manifest = p.Info; permissions = p.Permissions; hosts = J.A(p.Info, "hosts").Select(Convert.ToString).ToArray();
        }
        catch (Exception e) { errors.Add("manifest.json: " + e.Message); }
        var code = new StringBuilder();
        var token = Store.Token ?? "";
        foreach (var f in Directory.GetFiles(dir, "*", SearchOption.AllDirectories))
        {
            var rel = f.Substring(dir.Length + 1).Replace('\\', '/');
            if ((File.GetAttributes(f) & FileAttributes.ReparsePoint) != 0) { errors.Add(rel + ": links are not allowed."); continue; }
            if (!IsText(rel)) continue;
            var text = File.ReadAllText(f);
            if (token.Length > 0 && text.Contains(token)) errors.Add(rel + ": contains this PC's private key. Remove it.");
            if (rel == "xcc.js")
            {
                // The SDK helper is trusted only as the app ships it; a changed copy is checked like any other file and refused.
                if (SameAsAppXcc(f)) continue;
                errors.Add("xcc.js: differs from the app's own copy. Save the draft again and the app puts its copy back.");
            }
            if (rel.EndsWith(".json")) continue;
            foreach (var b in blocked) if (b.Item1.IsMatch(text)) errors.Add(rel + ": " + b.Item2);
            if (rel.EndsWith(".js") && text.Split('\n').Any(l => l.Length > 1500)) errors.Add(rel + ": has lines over 1500 characters (minified or obfuscated). Send plain, readable source.");
            code.Append(text).Append('\n');
        }
        var all = code.ToString();
        if (!File.Exists(Path.Combine(dir, "xcc.js"))) warnings.Add("xcc.js is missing: save the draft again and the app adds its own copy.");
        foreach (var perm in permissions)
        {
            Regex rx;
            if (uses.TryGetValue(perm, out rx) && !rx.IsMatch(all)) errors.Add("permissions: " + perm + " is asked for but never used. Ask only for what the plugin uses.");
        }
        foreach (var kv in uses)
            if (!permissions.Contains(kv.Key) && kv.Value.IsMatch(all) && manifest != null) errors.Add("the code uses " + kv.Key + " but the manifest does not ask for it (the call would be refused).");
        // xcc.fetch to a web host not in hosts
        foreach (Match m in Regex.Matches(all, @"xcc\.fetch\(\s*['""`]https?://([^/'""`:]+)"))
        {
            var host = m.Groups[1].Value.ToLowerInvariant();
            if (!hosts.Any(h => h == host || h.EndsWith("//" + host) || h.Contains("//" + host + ":"))) errors.Add("xcc.fetch to " + host + ", which is not in hosts.");
        }
        var installed = Installed().Contains(id);
        var live = Directory.Exists(Path.Combine(PluginService.Dir, id));
        if (live && !installed) errors.Add("A plugin with this id is already in data\\plugins and was not made here. Choose another id.");
        return J.O("id", id, "ok", errors.Count == 0, "errors", errors.ToArray(), "warnings", warnings.ToArray(), "manifest", manifest,
            "next", errors.Count == 0 ? "It passes. Ask the person whether to install it; install_plugin opens a window on their PC for them to confirm." : "Fix the errors and save again.");
    }

    static HashSet<string> Installed()
    {
        lock (gate) return new HashSet<string>(File.Exists(made) ? File.ReadAllLines(made).Where(x => x != "") : new string[0]);
    }

    // ---------- Installing: only after Install is tapped in a window on this PC ----------

    static object InstallAsk(string id)
    {
        var report = CheckReport(id);
        if (!J.B(report, "ok")) throw new ArgumentException("The check found problems: " + string.Join(" ", J.A(report, "errors").Select(Convert.ToString)));
        var info = J.Get(report, "manifest");
        var askNow = Guid.NewGuid().ToString("N").Substring(0, 10);
        lock (gate) { askId = askNow; askView = J.O("id", askNow, "state", "waiting", "plugin", J.S(info, "name"), "note", "Waiting for the person to tap Install in the window on their PC."); }
        var perms = J.A(info, "permissions").Select(Convert.ToString).ToArray();
        var hosts = J.A(info, "hosts").Select(Convert.ToString).ToArray();
        var text = "\"" + J.S(info, "name") + "\" " + J.S(info, "version") + (J.S(info, "description") != "" ? ": " + J.S(info, "description") : "") + "\n\n"
            + "It asks for: " + (perms.Length == 0 ? "nothing (it only shows things)" : string.Join(", ", perms)) + "\n"
            + (hosts.Length > 0 ? "It may reach: " + string.Join(", ", hosts) + "\n" : "")
            + "\nIt was written by Claude on this PC and checked by the app. It is not signed or reviewed by anyone else. Install copies it into the app's plugins folder; "
            + "adding its tile then asks you to Allow these permissions.";
        if (!Program.OnUi(() => Confirm("Claude asks to install a plugin", text, () => Install(askNow, id), () => Done(askNow, "declined", "The person chose Not now. Nothing was installed."))))
            throw new InvalidOperationException("The app is still starting. Try again in a moment.");
        Program.Notify("Claude wants to install a plugin", "\"" + J.S(info, "name") + "\". Tap Install in the window on your PC if you want it.");
        return askView;
    }

    static void Done(string id, string state, string note)
    {
        lock (gate) if (askId == id) askView = J.O("id", id, "state", state, "plugin", J.S(askView, "plugin"), "note", note);
        Changes.Bump();
    }

    static void Install(string ask, string id)
    {
        try
        {
            var report = CheckReport(id); // again: the draft may have changed while the window was open
            if (!J.B(report, "ok")) throw new ArgumentException("The draft changed and no longer passes the check.");
            var from = Folder(id); var to = Path.Combine(PluginService.Dir, id);
            if (Directory.Exists(to)) Directory.Delete(to, true); // only one made here (the check refuses others)
            foreach (var f in Directory.GetFiles(from, "*", SearchOption.AllDirectories))
            {
                var target = Path.Combine(to, f.Substring(from.Length + 1));
                Directory.CreateDirectory(Path.GetDirectoryName(target));
                File.Copy(f, target);
            }
            lock (gate) { if (!Installed().Contains(id)) File.AppendAllText(made, id + Environment.NewLine); }
            Log.Write("plugin maker: installed a plugin made with Claude (" + id + ")");
            Done(ask, "done", "Installed in the app's plugins folder. In the editor: Add, then the plugin's tile; it asks the person to Allow its permissions.");
        }
        catch (Exception e) { Done(ask, "failed", e.Message); }
    }

    // A small window on the main monitor: what is asked, Install / Not now. Closing it or 2 minutes passing is Not now.
    public static void Confirm(string title, string text, Action yes, Action no)
    {
        Color back = Color.FromArgb(24, 26, 31), dim = Color.FromArgb(160, 166, 178);
        var f = new Form
        {
            Text = title + " - Xeneon Control Center", FormBorderStyle = FormBorderStyle.FixedDialog, MaximizeBox = false, MinimizeBox = false, TopMost = true,
            StartPosition = FormStartPosition.CenterScreen, BackColor = back, ForeColor = Color.White, Font = new Font("Segoe UI", 10f), AutoScaleMode = AutoScaleMode.Dpi,
            Icon = Icon.ExtractAssociatedIcon(Application.ExecutablePath), Padding = new Padding(24, 20, 24, 16), AutoSize = true, AutoSizeMode = AutoSizeMode.GrowAndShrink
        };
        var list = new FlowLayoutPanel { FlowDirection = FlowDirection.TopDown, WrapContents = false, AutoSize = true, Dock = DockStyle.Fill, BackColor = back };
        f.Controls.Add(list);
        list.Controls.Add(new Label { Text = title, Font = new Font("Segoe UI Semibold", 15f), AutoSize = true });
        list.Controls.Add(new Label { Text = text, ForeColor = dim, AutoSize = true, MaximumSize = new Size(500, 0), Margin = new Padding(0, 6, 0, 14) });
        var row = new FlowLayoutPanel { AutoSize = true, BackColor = back };
        var ok = new Button { Text = "Install", AutoSize = true, FlatStyle = FlatStyle.Flat, BackColor = Color.FromArgb(255, 122, 69), ForeColor = Color.Black, Padding = new Padding(12, 4, 12, 4) };
        var cancel = new Button { Text = "Not now", AutoSize = true, FlatStyle = FlatStyle.Flat, BackColor = Color.FromArgb(48, 52, 61), Padding = new Padding(12, 4, 12, 4) };
        ok.FlatAppearance.BorderSize = 0; cancel.FlatAppearance.BorderSize = 0;
        row.Controls.Add(ok); row.Controls.Add(cancel); list.Controls.Add(row);
        f.CancelButton = cancel;
        CenterpieceService.ArmLater(f, ok, cancel);
        var answered = false;
        ok.Click += (s, e) => { answered = true; f.Close(); yes(); };
        cancel.Click += (s, e) => f.Close();
        f.FormClosed += (s, e) => { if (!answered) no(); };
        var timer = new Timer { Interval = 120000 };
        timer.Tick += (s, e) => { timer.Dispose(); if (!f.IsDisposed) f.Close(); };
        timer.Start();
        f.Show(); f.Activate();
    }
}
