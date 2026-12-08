using System;
using System.Collections.Generic;
using System.IO;
using System.Linq;
using System.Net;
using System.Text;
using System.Text.RegularExpressions;

// Live previews of Skin Studio skins. Centerpiece Companion's Skin Studio makes .pak skins from the project files of its
// collection, and draws them live with its own renderer (MIT licence). Both come with this app, unchanged, in studio\
// (the skins in studio\skins), so Centerpiece Companion is not needed. When an installed .pak skin has the name of one
// of those projects, the panel draws the project itself, moving. Nothing is sent to the keyboard.
partial class CenterpieceService
{
    // Only these renderer files are served, in the order they load.
    static readonly string[] studioScripts = { "model.js", "space-effects.js", "collection-v2-effects.js", "games.js", "collection-effects.js", "motion.js", "render.js" };
    Dictionary<string, string> studioNames;   // skin name -> project id
    DateTime studioLookedAt = DateTime.MinValue;

    // The renderer's folder, and the skins' folder beside it: this app's own copy, else Centerpiece Companion's if installed.
    static string StudioDir() { string d, s; return StudioDirs(out d, out s) ? d : null; }
    static string StudioSkinsDir() { string d, s; return StudioDirs(out d, out s) ? s : null; }
    static bool StudioDirs(out string scripts, out string skins)
    {
        scripts = Path.Combine(AppDomain.CurrentDomain.BaseDirectory, "studio");
        skins = Path.Combine(scripts, "skins");
        if (File.Exists(Path.Combine(scripts, "render.js")) && Directory.Exists(skins)) return true;
        var local = Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData);
        scripts = Path.Combine(local, "Programs", "Centerpiece Companion", "resources", "app", "studio");
        skins = Path.Combine(scripts, "examples", "community-collection");
        if (File.Exists(Path.Combine(scripts, "render.js")) && Directory.Exists(skins)) return true;
        scripts = skins = null;
        return false;
    }

    // The Studio projects on this PC, by name. Looked through once, and again every 10 minutes if Companion is updated.
    Dictionary<string, string> StudioNames()
    {
        if (studioNames != null && (DateTime.UtcNow - studioLookedAt).TotalMinutes < 10) return studioNames;
        studioLookedAt = DateTime.UtcNow;
        var found = new Dictionary<string, string>(StringComparer.OrdinalIgnoreCase);
        try
        {
            var d = StudioSkinsDir();
            if (d != null)
                foreach (var f in Directory.GetFiles(d, "*.cpskin"))
                {
                    var id = Path.GetFileNameWithoutExtension(f);
                    if (!SafeId(id)) continue;
                    // The name is near the top; only the start of the file is read
                    var head = new char[1200];
                    int n;
                    using (var r = new StreamReader(f, Encoding.UTF8)) n = r.ReadBlock(head, 0, head.Length);
                    var m = Regex.Match(new string(head, 0, n), "\"name\"\\s*:\\s*\"((?:[^\"\\\\]|\\\\.)*)\"");
                    if (m.Success) { var name = J.Parse("\"" + m.Groups[1].Value + "\"") as string; if (!string.IsNullOrEmpty(name) && !found.ContainsKey(name)) found[name] = id; }
                }
        }
        catch (Exception e) { Log.Write("centerpiece: studio skins: " + e.Message); }
        studioNames = found;
        return found;
    }

    // Slot number -> Studio project id, for the installed .pak skins that can be drawn live.
    Dictionary<string, object> StudioView(object[] list)
    {
        var view = new Dictionary<string, object>();
        if (list == null) return view;
        var names = StudioNames();
        if (names.Count == 0) return view;
        foreach (var s in list.OfType<Dictionary<string, object>>())
        {
            string id;
            if (!J.B(s, "empty") && J.S(s, "ext") == "pak" && names.TryGetValue(J.S(s, "name").Trim(), out id)) view[((int)J.N(s, "slot")).ToString()] = id;
        }
        return view;
    }

    // GET /media/studio?js=<renderer file> or ?skin=<project id>
    public static void ServeStudio(HttpListenerContext c)
    {
        var h = c.Response.Headers;
        h["Access-Control-Allow-Origin"] = "*";
        h["Access-Control-Allow-Headers"] = "X-Key";
        h["Access-Control-Allow-Private-Network"] = "true";
        if (c.Request.HttpMethod == "OPTIONS") { c.Response.StatusCode = 204; return; }
        if ((c.Request.Headers["X-Key"] ?? c.Request.QueryString["key"]) != Store.Token) { c.Response.StatusCode = 401; return; }
        var d = StudioDir();
        string js = c.Request.QueryString["js"] ?? "", skin = c.Request.QueryString["skin"] ?? "", file = null, type = null;
        if (d != null && studioScripts.Contains(js)) { file = Path.Combine(d, js); type = "text/javascript; charset=utf-8"; }
        else if (d != null && skin != "" && SafeId(skin)) { file = Path.Combine(StudioSkinsDir(), skin + ".cpskin"); type = "application/json; charset=utf-8"; }
        if (file == null || !File.Exists(file)) { c.Response.StatusCode = 404; return; }
        var bytes = File.ReadAllBytes(file);
        c.Response.ContentType = type;
        h["Cache-Control"] = "private, max-age=3600";
        c.Response.ContentLength64 = bytes.Length;
        c.Response.OutputStream.Write(bytes, 0, bytes.Length);
    }
}
