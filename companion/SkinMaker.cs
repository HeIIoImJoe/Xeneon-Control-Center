using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Drawing;
using System.IO;
using System.Linq;
using System.Net;
using System.Text;
using System.Text.RegularExpressions;
using System.Threading;
using System.Windows.Forms;
using Microsoft.Win32;

// "Make skins with your own Claude": the person's Claude (Claude Desktop or Claude Code, on their own plan) designs an
// interactive keyboard skin through a small local connector (claude\centerpiece-skin-skill\server\index.js), and this app keeps,
// previews and builds it exactly as the Interactive skins editor does. No API key anywhere.
//
// Everything stays on this PC: designs, pictures, previews and built skins live in data\keyboard\skinmaker and the
// usual skin library. The connector only talks to this app on localhost; what reaches Anthropic is only what the
// person's own Claude conversation sees (the design text and preview pictures it asks for). Nothing is shared unless
// the person uses Export themselves.
//
// The connector's key: made only when the person taps "Add skin maker to Claude" in the app's own editor (already
// connected), written to a file only this Windows user can read (%LOCALAPPDATA%\Xeneon Control Center), never in the
// connector's package, never logged. It is its own key, not the panel's: it opens only the skinmaker/ calls below,
// which can read and build designs but never write the keyboard. Putting a skin on the keyboard always waits for a
// tap on Install in a window on this PC. "Remove from Claude" deletes the key at once.
partial class CenterpieceService
{
    static readonly string makerDir = Path.Combine(dir, "skinmaker"), makerDesigns = Path.Combine(makerDir, "designs"), makerPreviews = Path.Combine(makerDir, "previews"),
        makerWork = Path.Combine(makerDir, "workspace"), makerBrowserDir = Path.Combine(makerDir, "browser");
    static readonly string makerKeyFile = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "Xeneon Control Center", "skin-maker.json");
    const int MakerDebugPort = 47830; // the next free local port (47820-47829 are taken: see the list in the release notes memory)
    static readonly object makerGate = new object();
    static string makerKey; static DateTime makerKeyRead = DateTime.MinValue;
    // Layer types a design may add itself (all drawn by the keyboard's generator, studio\sdk\Device\Tools\device_materials.py).
    static readonly string[] makerLayerTypes = { "solid", "gradient", "image", "snow", "rain", "fireflies", "stars", "particles", "aurora", "nebula", "meteors", "wave", "rings", "plasma", "grid", "lightning", "tornado" };

    // ---------- The connector's key ----------

    public static string MakerKey()
    {
        lock (makerGate)
        {
            if ((DateTime.UtcNow - makerKeyRead).TotalSeconds < 5) return makerKey;
            makerKeyRead = DateTime.UtcNow;
            makerKey = null;
            try { if (File.Exists(makerKeyFile)) makerKey = J.S(J.Parse(File.ReadAllText(makerKeyFile)), "key"); } catch (Exception) { }
            if (makerKey != null && makerKey.Length < 32) makerKey = null;
            return makerKey;
        }
    }

    static void MakeMakerKey()
    {
        lock (makerGate)
        {
            if (MakerKeyNoCache() != null) return;
            var bytes = new byte[32];
            using (var rng = System.Security.Cryptography.RandomNumberGenerator.Create()) rng.GetBytes(bytes);
            var key = BitConverter.ToString(bytes).Replace("-", "").ToLowerInvariant();
            Directory.CreateDirectory(Path.GetDirectoryName(makerKeyFile));
            File.WriteAllText(makerKeyFile, J.Text(J.O("port", Server.Port, "key", key, "about", "Lets the Xeneon skin maker in your Claude app reach Xeneon Control Center on this PC. Delete it (or tap Remove from Claude in the app) to cut it off.")));
            makerKey = key; makerKeyRead = DateTime.UtcNow;
            Log.Write("skin maker: a key for the Claude connector was made");
        }
    }
    static string MakerKeyNoCache() { makerKeyRead = DateTime.MinValue; return MakerKey(); }

    static void RemoveMakerKey()
    {
        lock (makerGate)
        {
            try { if (File.Exists(makerKeyFile)) File.Delete(makerKeyFile); } catch (Exception) { }
            makerKey = null; makerKeyRead = DateTime.UtcNow;
        }
        try { File.Delete(Path.Combine(makerDir, "setup.json")); } catch (Exception) { }
        Log.Write("skin maker: removed from Claude (its key is gone)");
    }

    // GET/POST /api/skinmaker/<call> from the connector. Called by Server before the panel's key is checked.
    public static void ServeMaker(HttpListenerContext c, string call)
    {
        var origin = (c.Request.Headers["Origin"] ?? "").Trim();
        // A web page always sends its Origin: only programs on this PC (the connector) may use these calls.
        if (origin != "" && origin != "null") { MakerReply(c, 403, J.O("error", "Only the skin maker connector on this PC can use this.")); return; }
        var key = MakerKey();
        var given = c.Request.Headers["X-Skin-Key"] ?? "";
        if (key == null || !SameText(given, key)) { MakerReply(c, 401, J.O("error", "The skin maker is not added to Claude on this PC. In Xeneon Control Center, open Keyboard skins, Interactive, \"Add to Claude \u00b7 Create skin with AI\" (or for plugins, the editor's Add screen, \"Create plugin with AI\"), then tap Add to Claude.")); return; }
        object body = null;
        if (c.Request.HasEntityBody)
            using (var r = new StreamReader(c.Request.InputStream, Encoding.UTF8))
            {
                var text = r.ReadToEnd();
                if (text.Length > 24 << 20) { MakerReply(c, 413, J.O("error", "That design is over 24 MB.")); return; }
                body = J.Parse(text);
            }
        try
        {
            var me = Instance;
            if (me == null) throw new InvalidOperationException("The keyboard part of the app is not running.");
            MakerReply(c, 200, J.O("result", me.MakerCall(call, body)));
        }
        catch (ArgumentException e) { MakerReply(c, 400, J.O("error", e.Message)); }
        catch (InvalidOperationException e) { MakerReply(c, 409, J.O("error", e.Message)); }
        catch (Exception e) { Log.Write("skin maker: " + call + ": " + e.Message); MakerReply(c, 500, J.O("error", e.Message)); }
    }

    static void MakerReply(HttpListenerContext c, int status, object o)
    {
        var data = Encoding.UTF8.GetBytes(J.Text(o));
        c.Response.StatusCode = status;
        c.Response.ContentType = "application/json";
        c.Response.Headers["Cache-Control"] = "no-store";
        // Tells the connector this app has the Claude skills, so "not connected" can say "tap Add to Claude" rather than "update the app".
        c.Response.Headers["X-Claude-Skills"] = "1";
        c.Response.ContentLength64 = data.Length;
        c.Response.OutputStream.Write(data, 0, data.Length);
    }

    static bool SameText(string a, string b)
    {
        if (a.Length != b.Length) return false;
        var d = 0;
        for (var i = 0; i < a.Length; i++) d |= a[i] ^ b[i];
        return d == 0;
    }

    // ---------- What the connector can do ----------

    object MakerCall(string call, object args)
    {
        if (call.StartsWith("plugin")) return PluginMaker.Call(call, args); // plugins written with Claude (PluginMaker.cs)
        switch (call)
        {
            case "hello": return J.O("app", "Xeneon Control Center", "screen", J.O("width", 1920, "height", 550), "local", true);
            case "catalog": return MakerCatalog();
            case "designs": return MakerDesigns();
            case "design": return MakerOpen(J.S(args, "id"));
            case "save": return MakerSave(args);
            case "preview": return MakerPreview(J.S(args, "id"), J.B(args, "full"));
            case "build": return MakerBuild(J.S(args, "id"));
            case "job": RecordBuilt(); lock (nativeGate) return nativeJob == null ? null : JobView(nativeJob);
            case "cancel": lock (nativeGate) if (nativeJob != null && !nativeJob.Done) { nativeJob.Cancel = true; KillChild(nativeJob); } return null;
            case "slots": return MakerSlots();
            case "install": return MakerInstallAsk(J.S(args, "skin"), (int)J.N(args, "slot"));
            case "installStatus": lock (makerGate) return askView;
        }
        throw new ArgumentException("Unknown skin maker call.");
    }

    // From the app's own editor (the panel's key): setting up, asking Claude, the designs list.
    object SkinMakerDo(string action, object args)
    {
        switch (action)
        {
            case "skinmakerState": return MakerState(J.S(args, "kind"));
            case "skinmakerSetup": return MakerSetup(J.S(args, "target"), J.S(args, "kind"));
            case "skinmakerAsk": return MakerAsk(J.S(args, "text"), J.S(args, "target"), J.S(args, "kind") == "plugin");
            case "skinmakerRemove": RemoveMakerKey(); return MakerState(J.S(args, "kind"));
            case "skinmakerDesigns": return MakerDesigns();
            case "skinmakerForget":
                {
                    var id = J.S(args, "id");
                    if (!SafeId(id)) throw new ArgumentException("No such design.");
                    try { File.Delete(Path.Combine(makerDesigns, id + ".json")); } catch (Exception) { }
                    try { File.Delete(Path.Combine(makerPreviews, id + ".jpg")); } catch (Exception) { }
                    return MakerDesigns();
                }
            case "skinmakerGetClaude": Process.Start(new ProcessStartInfo(ClaudeDownload) { UseShellExecute = true }); return null;
            case "skinmakerFolder": Directory.CreateDirectory(makerDir); Process.Start("explorer.exe", "\"" + makerDir + "\""); return null;
        }
        return null;
    }

    // Every effect, layer, sprite and Studio skin a design can use, so Claude picks only what the keyboard can draw.
    object MakerCatalog()
    {
        object sprites;
        try { sprites = ((object[])SpriteList()).OfType<Dictionary<string, object>>().Select(s => (object)J.O("id", J.S(s, "id"), "name", J.S(s, "name"), "motion", J.S(s, "motion"), "credit", J.S(s, "credit"))).ToArray(); }
        catch (Exception) { sprites = new object[0]; }
        var studios = new List<object>();
        try
        {
            var d = StudioSkinsDir();
            foreach (var kv in StudioNames().OrderBy(x => x.Key))
            {
                string problem = null, description = "";
                try
                {
                    var p = J.Parse(File.ReadAllText(Path.Combine(d, kv.Value + ".cpskin"))) as Dictionary<string, object>;
                    problem = p == null ? "unreadable" : StudioProblem(p);
                    description = p == null ? "" : J.S(p, "description");
                }
                catch (Exception) { problem = "unreadable"; }
                if (problem == null) studios.Add(J.O("id", kv.Value, "name", kv.Key, "description", description));
            }
        }
        catch (Exception) { }
        var pictures = Library().OfType<Dictionary<string, object>>().Where(x => imageTypes.Contains(J.S(x, "ext"))).Select(x => (object)J.O("id", J.S(x, "id"), "name", J.S(x, "name"))).ToArray();
        var tools = Detect();
        return J.O(
            "screen", J.O("width", 1920, "height", 550, "drawScale", 0.4, "fps", "27-30 on the keyboard"),
            "layerTypes", makerLayerTypes, "ambientTypes", ambientTypes, "keyEffects", keyEffects, "keys", keyNames.ToArray(),
            "spriteMotions", spriteMotions, "spriteReactions", spriteReactions, "sprites", sprites,
            "bases", J.O("none", "an empty canvas: background colour plus your own layers", "studio", studios.ToArray(), "template", new object[] { J.O("id", "aquarium", "name", "Aquarium: lifelike koi (options: preset 'ai-koi')") },
                "picture", pictures),
            "limits", J.O("addedLayers", 16, "ambientLayers", 6, "keyRules", 24, "allLayers", 48, "allRules", 32, "pictureMB", 8, "pictureMaxPx", 4096),
            "builder", J.O("unreal427", tools.Engine != null, "prepared", tools.Prepared != null || (tools.Vs != null && tools.Ubt != null)));
    }


    // ---------- Designs ----------

    // A design (from Claude):
    // { id?, name, description, background, base: { kind: 'none'|'studio'|'template'|'picture', id, ... },
    //   layers: [ { type, name, x, y, width, height, opacity, color, color2, density, size, speed, seed, blend, image | svg, credit } ],
    //   effects: { rules: [...], layers: [...], limit, cap, calm, keepOwn }, credits: [ ... ] }
    // Kept as { name, base: <Skin Studio project>, effects, design }: the shape the editor keeps, so it opens there too.
    object MakerSave(object design)
    {
        if (!(design is Dictionary<string, object>)) throw new ArgumentException("Send the design as an object.");
        var id = J.S(design, "id");
        if (id == "") id = "ai-" + Guid.NewGuid().ToString("N").Substring(0, 10);
        if (!SafeId(id) || id.Length > 40) throw new ArgumentException("A design id is letters, digits and dashes.");
        var name = Clean(J.S(design, "name"), "AI skin");
        var src = J.Get(design, "base");
        var kind = J.S(src, "kind");
        Dictionary<string, object> project;
        if (kind == "" || kind == "none") project = NewProject(name, new object[0]);
        else if (kind == "studio" || kind == "template" || kind == "picture")
        {
            var b = NativeBase(src) as Dictionary<string, object>;
            project = J.Parse(J.Text(b["project"])) as Dictionary<string, object>;
            lock (nativeGate) bases.Remove(J.S(b, "base"));
        }
        else throw new ArgumentException("base.kind is none, studio, template or picture.");
        project["name"] = name;
        project["description"] = Clean(J.S(design, "description"), "Made with Claude on this PC");
        var canvas = J.Get(project, "canvas") as Dictionary<string, object>;
        if (canvas != null && J.Get(design, "background") != null) canvas["background"] = Colour(design, "background", "#000000");
        var layers = J.A(project, "layers").ToList();
        var svgs = new List<Tuple<Dictionary<string, object>, string>>();
        int n = 0;
        foreach (var a in J.A(design, "layers").Take(17))
        {
            if (++n > 16) throw new ArgumentException("A design adds up to 16 layers of its own.");
            var type = J.S(a, "type");
            if (!makerLayerTypes.Contains(type)) throw new ArgumentException("Layer " + n + ": '" + type + "' is not a layer the keyboard can draw. Use one of: " + string.Join(", ", makerLayerTypes) + ".");
            double x = Range(a, "x", -1920, 3840, 0), y = Range(a, "y", -550, 1100, 0), w = Range(a, "width", 1, 3840, 1920), h = Range(a, "height", 1, 1100, 550);
            var l = WeScene.Layer("ai-" + n + "-" + Guid.NewGuid().ToString("N").Substring(0, 6), Clean(J.S(a, "name"), type), type, x, y, w, h);
            l["opacity"] = Range(a, "opacity", 0, 1, 1);
            l["color"] = Colour(a, "color", "#ffffff"); l["color2"] = Colour(a, "color2", "#a787ff");
            l["density"] = (int)Range(a, "density", 1, 160, 40); l["size"] = Range(a, "size", 1, 120, 12); l["speed"] = Range(a, "speed", 0, 8, 1);
            l["seed"] = (int)Range(a, "seed", 0, 1000000, 1729 + n);
            l["rotation"] = Range(a, "rotation", -360, 360, 0);
            var blend = J.S(a, "blend");
            l["blend"] = blend == "lighter" || blend == "screen" ? blend : "source-over";
            if (type == "image")
            {
                var image = J.S(a, "image"); var svg = J.S(a, "svg");
                if (svg != "")
                {
                    if (svg.Length > 2 << 20) throw new ArgumentException("Layer " + n + ": the SVG is over 2 MB.");
                    if (!Regex.IsMatch(svg, @"^\s*(<\?xml[^>]*>\s*)?<svg[\s>]", RegexOptions.IgnoreCase)) throw new ArgumentException("Layer " + n + ": svg must be one <svg> drawing.");
                    // Nothing outside the drawing: no scripts, no links to the web or to files.
                    if (Regex.IsMatch(svg, @"<script|<foreignObject|\bon[a-z]+\s*=|(href|src)\s*=\s*[""']\s*(?!#|data:image/)", RegexOptions.IgnoreCase))
                        throw new ArgumentException("Layer " + n + ": the SVG may only draw (no scripts, events or links other than #ids and data:image pictures).");
                    svgs.Add(Tuple.Create(l, svg));
                }
                else
                {
                    var m = Regex.Match(image, "^data:image/(png|jpeg);base64,([A-Za-z0-9+/=]+)$");
                    if (!m.Success) throw new ArgumentException("Layer " + n + ": an image layer needs svg (a drawing) or image (a PNG or JPEG data URL).");
                    var bytes = Convert.FromBase64String(m.Groups[2].Value);
                    if (bytes.Length > 8 << 20) throw new ArgumentException("Layer " + n + ": the picture is over 8 MB.");
                    using (var bmp = Image.FromStream(new MemoryStream(bytes))) if (bmp.Width > 4096 || bmp.Height > 4096) throw new ArgumentException("Layer " + n + ": the picture is larger than 4096 pixels.");
                    l["image"] = image;
                }
            }
            layers.Add(l);
        }
        project["layers"] = layers.ToArray();
        var effects = J.Get(design, "effects") as Dictionary<string, object> ?? J.O("rules", new object[0], "layers", new object[0]);
        if (svgs.Count > 0) RasterSvgs(svgs);
        // Checked now exactly as a build will, so Claude hears about anything the keyboard cannot run straight away.
        var whole = WithEffects(project, effects);
        Directory.CreateDirectory(makerDesigns);
        var kept = J.O("id", id, "name", name, "base", project, "effects", effects, "credits", J.Get(design, "credits"), "at", DateTime.UtcNow.ToString("o"), "from", "claude");
        File.WriteAllText(Path.Combine(makerDesigns, id + ".json"), J.Text(kept), new UTF8Encoding(false));
        try { File.Delete(Path.Combine(makerPreviews, id + ".jpg")); } catch (Exception) { }
        Changes.Bump();
        return J.O("id", id, "name", name, "layers", J.A(whole, "layers").Length, "rules", J.A(whole, "rules").Length, "savedIn", "this PC only (Xeneon Control Center's data folder)",
            "next", "Call preview_skin to see it, then build_skin when it looks right.");
    }

    Dictionary<string, object> MakerSaved(string id)
    {
        if (!SafeId(id ?? "")) return null;
        var f = Path.Combine(makerDesigns, id + ".json");
        if (!File.Exists(f)) return null;
        return J.Parse(File.ReadAllText(f)) as Dictionary<string, object>;
    }

    object MakerOpen(string id)
    {
        var d = MakerSaved(id);
        if (d == null) throw new ArgumentException("No design with that id on this PC.");
        // Pictures are long: the layers are listed without them.
        var layers = J.A(d, "base.layers").OfType<Dictionary<string, object>>().Select(l =>
        {
            var copy = new Dictionary<string, object>(l);
            if (J.S(copy, "image") != "") copy["image"] = "(picture, " + (J.S(copy, "image").Length * 3 / 4 / 1024) + " KB)";
            return (object)copy;
        }).ToArray();
        return J.O("id", id, "name", J.S(d, "name"), "background", J.S(d, "base.canvas.background"), "layers", layers, "effects", J.Get(d, "effects"), "credits", J.Get(d, "credits"));
    }

    object MakerDesigns()
    {
        if (!Directory.Exists(makerDesigns)) return new object[0];
        return new DirectoryInfo(makerDesigns).GetFiles("*.json").OrderByDescending(f => f.LastWriteTimeUtc).Take(200).Select(f =>
        {
            string name = f.Name;
            try { name = J.S(J.Parse(File.ReadAllText(f.FullName)), "name"); } catch (Exception) { }
            var id = Path.GetFileNameWithoutExtension(f.Name);
            return (object)J.O("id", id, "name", name, "at", f.LastWriteTimeUtc.ToString("o"), "preview", File.Exists(Path.Combine(makerPreviews, id + ".jpg")));
        }).ToArray();
    }

    // For the editor (CenterpieceNative.cs NativeBase, kind 'skinmaker'): the design's project and effects.
    Dictionary<string, object> MakerBase(string id, out object effects, out string name)
    {
        var d = MakerSaved(id);
        if (d == null) throw new ArgumentException("That design is not on this PC.");
        effects = J.Get(d, "effects"); name = J.S(d, "name");
        var p = d["base"] as Dictionary<string, object>;
        if (p == null) throw new ArgumentException("That design could not be read.");
        return p;
    }

    // ---------- Building ----------

    object MakerBuild(string id)
    {
        object effects; string name;
        var project = MakerBase(id, out effects, out name);
        var baseId = Guid.NewGuid().ToString("N");
        lock (nativeGate)
        {
            while (bases.Count >= 3) bases.Remove(bases.OrderBy(b => b.Value.Item4).First().Key);
            bases[baseId] = Tuple.Create(project, (object)null, name, DateTime.UtcNow);
        }
        var job = NativeBuild(baseId, effects, name);
        lock (makerGate) { makerBuilding = J.S(job, "id"); }
        return J.O("job", job, "note", "Building with Unreal Engine 4.27 on this PC; call build_status every 20-30 s. It takes 2-10 minutes (longer the first time).");
    }
    string makerBuilding;

    // The skins the skin maker built (their library ids, in built.txt): only these can be put on the keyboard from Claude.
    static readonly string makerBuilt = Path.Combine(makerDir, "built.txt");
    void RecordBuilt()
    {
        string result = null;
        lock (nativeGate) if (nativeJob != null && nativeJob.Done && nativeJob.Id == makerBuilding && !string.IsNullOrEmpty(nativeJob.Result)) result = nativeJob.Result;
        if (result == null) return;
        lock (makerGate)
        {
            Directory.CreateDirectory(makerDir);
            var known = File.Exists(makerBuilt) ? File.ReadAllLines(makerBuilt) : new string[0];
            if (!known.Contains(result)) File.AppendAllText(makerBuilt, result + Environment.NewLine);
        }
    }
    bool MadeByMaker(string libId)
    {
        if (!SafeId(libId ?? "")) return false;
        RecordBuilt();
        lock (makerGate) return File.Exists(makerBuilt) && File.ReadAllLines(makerBuilt).Contains(libId) && File.Exists(Path.Combine(libraryDir, libId + ".pak"));
    }
    // ---------- Slots, and installing only with a tap on this PC ----------

    object MakerSlots()
    {
        object[] known; int now;
        lock (gate) { known = slots; now = active; }
        var library = Library().OfType<Dictionary<string, object>>().Where(x => J.S(x, "ext") == "pak" && MadeByMaker(J.S(x, "id")))
            .Select(x => (object)J.O("skin", J.S(x, "id"), "name", J.S(x, "name"))).ToArray();
        return J.O("plugged", Hid.Present(ScreenId), "showing", now, "slots", (known ?? new object[0]).OfType<Dictionary<string, object>>()
            .Select(s => (object)J.O("slot", (int)J.N(s, "slot"), "empty", J.B(s, "empty"), "name", J.S(s, "name"), "showing", (int)J.N(s, "slot") == now)).ToArray(),
            "built", library, "note", known == null ? "The slots have not been read yet: open Keyboard skins in the app once." : "The slot showing now cannot be replaced; choose another.");
    }

    Dictionary<string, object> askView;
    string askId;

    object MakerInstallAsk(string libId, int slot)
    {
        if (slot < 1 || slot > 5) throw new ArgumentException("Choose a skin slot from 1 to 5.");
        if (!MadeByMaker(libId)) throw new ArgumentException("Only skins the skin maker built on this PC can be put on from Claude. Others go on from the app.");
        var item = Find(libId);
        if (item == null) throw new ArgumentException("That skin is no longer in the library.");
        Dictionary<string, object> there = null; int now;
        lock (gate) { now = active; there = (slots ?? new object[0]).OfType<Dictionary<string, object>>().FirstOrDefault(s => (int)J.N(s, "slot") == slot); }
        if (now == slot) throw new ArgumentException("Skin " + slot + " is the one on the keyboard now. Choose another slot.");
        var replacing = there == null || J.B(there, "empty") ? "" : J.S(there, "name");
        var replacingId = there == null ? "" : J.S(there, "id");
        var id = Guid.NewGuid().ToString("N").Substring(0, 10);
        lock (makerGate)
        {
            askId = id;
            askView = J.O("id", id, "state", "waiting", "skin", J.S(item, "name"), "slot", slot, "note", "Waiting for you to tap Install in the window on this PC.");
        }
        var shown = Program.OnUi(() => InstallWindow(id, libId, J.S(item, "name"), slot, replacing, replacingId));
        if (!shown) throw new InvalidOperationException("The app is still starting. Try again in a moment.");
        Program.Notify("Claude wants to put a skin on your keyboard", "\"" + J.S(item, "name") + "\" into skin slot " + slot + ". Tap Install in the window on your PC if you want it.");
        return askView;
    }

    void AskDone(string id, string state, string note)
    {
        lock (makerGate) if (askId == id) askView = J.O("id", id, "state", state, "skin", J.S(askView, "skin"), "slot", J.N(askView, "slot"), "note", note);
        Changes.Bump();
    }

    // These windows open on top while the person may be typing: start on "Not now" and keep "Install" off for a moment,
    // so a key press or click that was meant for something else cannot say yes.
    internal static void ArmLater(Form f, Button yes, Button no)
    {
        yes.Enabled = false;
        f.Shown += (s, e) =>
        {
            no.Focus();
            var arm = new System.Windows.Forms.Timer { Interval = 1200 };
            arm.Tick += (s2, e2) => { arm.Dispose(); if (!f.IsDisposed) yes.Enabled = true; };
            arm.Start();
        };
    }

    void InstallWindow(string id, string libId, string name, int slot, string replacing, string replacingId)
    {
        Color back = Color.FromArgb(24, 26, 31), dim = Color.FromArgb(160, 166, 178);
        var f = new Form
        {
            Text = "Put a skin on the keyboard - Xeneon Control Center", FormBorderStyle = FormBorderStyle.FixedDialog, MaximizeBox = false, MinimizeBox = false, TopMost = true,
            StartPosition = FormStartPosition.CenterScreen, BackColor = back, ForeColor = Color.White, Font = new Font("Segoe UI", 10f), AutoScaleMode = AutoScaleMode.Dpi,
            Icon = Icon.ExtractAssociatedIcon(Application.ExecutablePath), Padding = new Padding(24, 20, 24, 16), AutoSize = true, AutoSizeMode = AutoSizeMode.GrowAndShrink
        };
        var list = new FlowLayoutPanel { FlowDirection = FlowDirection.TopDown, WrapContents = false, AutoSize = true, Dock = DockStyle.Fill, BackColor = back };
        f.Controls.Add(list);
        list.Controls.Add(new Label { Text = "Claude asks to put a skin on your keyboard", Font = new Font("Segoe UI Semibold", 15f), AutoSize = true });
        list.Controls.Add(new Label { Text = "\"" + name + "\" into skin slot " + slot + (replacing != "" ? ", replacing \"" + replacing + "\"." : " (empty).") +
            "\n\nIt was built on this PC by the skin maker. Only install it if you asked Claude for this.", ForeColor = dim, AutoSize = true, MaximumSize = new Size(480, 0), Margin = new Padding(0, 6, 0, 14) });
        var row = new FlowLayoutPanel { AutoSize = true, BackColor = back };
        var yes = new Button { Text = "Install", AutoSize = true, FlatStyle = FlatStyle.Flat, BackColor = Color.FromArgb(255, 122, 69), ForeColor = Color.Black, Padding = new Padding(12, 4, 12, 4) };
        var no = new Button { Text = "Not now", AutoSize = true, FlatStyle = FlatStyle.Flat, BackColor = Color.FromArgb(48, 52, 61), Padding = new Padding(12, 4, 12, 4) };
        yes.FlatAppearance.BorderSize = 0; no.FlatAppearance.BorderSize = 0;
        row.Controls.Add(yes); row.Controls.Add(no);
        list.Controls.Add(row);
        f.CancelButton = no;
        ArmLater(f, yes, no);
        var answered = false;
        yes.Click += (s, e) =>
        {
            answered = true; f.Close();
            AskDone(id, "installing", "You tapped Install. Sending it to the keyboard now.");
            try
            {
                Install(libId, slot, true, replacingId);
                // Install runs in the background; watch it finish.
                new Thread(() =>
                {
                    var until = DateTime.UtcNow.AddMinutes(3);
                    Thread.Sleep(1500);
                    while (DateTime.UtcNow < until) { string d; lock (gate) d = doing; if (d == "") break; Thread.Sleep(500); }
                    string err; lock (gate) err = error;
                    AskDone(id, err != "" ? "failed" : "done", err != "" ? err : "Installed in slot " + slot + " and shown on the keyboard.");
                }) { IsBackground = true }.Start();
            }
            catch (Exception ex) { AskDone(id, "failed", ex.Message); }
        };
        no.Click += (s, e) => f.Close();
        f.FormClosed += (s, e) => { if (!answered) AskDone(id, "declined", "You chose Not now on the PC. Nothing was sent to the keyboard."); };
        var timer = new System.Windows.Forms.Timer { Interval = 120000 };
        timer.Tick += (s, e) => { timer.Dispose(); if (!f.IsDisposed) f.Close(); };
        timer.Start();
        f.Show(); f.Activate();
    }

    // ---------- Setting up Claude, and asking it ----------

    static string ClaudeCli()
    {
        var names = new[] { "claude.exe", "claude.cmd" };
        foreach (var d in (Environment.GetEnvironmentVariable("PATH") ?? "").Split(';'))
            foreach (var n in names)
                try { var p = Path.Combine(d.Trim().Trim('"'), n); if (d.Trim() != "" && File.Exists(p)) return p; } catch (Exception) { }
        var home = Environment.GetFolderPath(Environment.SpecialFolder.UserProfile);
        foreach (var p in new[] { Path.Combine(home, @".local\bin\claude.exe"), Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.ApplicationData), @"npm\claude.cmd") })
            if (File.Exists(p)) return p;
        return null;
    }
    static bool HasNode()
    {
        foreach (var d in (Environment.GetEnvironmentVariable("PATH") ?? "").Split(';'))
            try { if (d.Trim() != "" && File.Exists(Path.Combine(d.Trim().Trim('"'), "node.exe"))) return true; } catch (Exception) { }
        return false;
    }
    // Claude Desktop: its claude:// link handler, or its usual install folders (all read only).
    static bool ClaudeDesktop()
    {
        try { using (var k = Registry.ClassesRoot.OpenSubKey("claude")) if (k != null) return true; } catch (Exception) { }
        var local = Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData);
        try
        {
            if (File.Exists(Path.Combine(local, @"AnthropicClaude\claude.exe")) || File.Exists(Path.Combine(local, @"Programs\Claude\Claude.exe"))) return true;
            var packages = Path.Combine(local, "Packages");
            if (Directory.Exists(packages) && (Directory.GetDirectories(packages, "Claude_*").Length > 0 || Directory.GetDirectories(packages, "AnthropicPBC.Claude*").Length > 0)) return true;
        }
        catch (Exception) { }
        return false;
    }
    // Anthropic's official download page (claude.ai/download redirects here). Only opened in the browser: nothing is downloaded or run for the person.
    const string ClaudeDownload = "https://claude.com/download";
    static string AppRoot() { return AppDomain.CurrentDomain.BaseDirectory.TrimEnd('\\'); }
    // Two add-ons for Claude, each with its own name, guide and connector (the same server, started for skins or for plugins).
    static string MakerKind(string kind) { return kind == "plugin" ? "plugin" : "skin"; }
    static string MakerSlug(string kind) { return MakerKind(kind) == "plugin" ? "xeneon-plugin-skill" : "centerpiece-skin-skill"; }
    static string MakerName(string kind) { return MakerKind(kind) == "plugin" ? "Xeneon Control Center Plugin Skill" : "Centerpiece Skin Skill"; }
    static string BundleFile(string kind) { return Path.Combine(AppRoot(), @"claude\" + MakerSlug(kind) + ".mcpb"); }

    string codeState = "", codeNote = "", desktopHow = "";

    // Read only: does anything on this PC open .mcpb files (a per-user choice or a registered type)?
    static bool McpbOpens()
    {
        try
        {
            using (var uc = Microsoft.Win32.Registry.CurrentUser.OpenSubKey(@"Software\Microsoft\Windows\CurrentVersion\Explorer\FileExts\.mcpb\UserChoice"))
                if (uc != null && Convert.ToString(uc.GetValue("ProgId")) != "") return true;
            using (var k = Microsoft.Win32.Registry.ClassesRoot.OpenSubKey(".mcpb"))
            {
                if (k == null) return false;
                if (Convert.ToString(k.GetValue("")) != "") return true;
                using (var p = k.OpenSubKey("OpenWithProgids")) if (p != null && p.GetValueNames().Length > 0) return true;
            }
        }
        catch (Exception) { }
        return false;
    }

    object MakerState(string kind)
    {
        kind = MakerKind(kind);
        object setup = null;
        try { var f = Path.Combine(makerDir, "setup.json"); if (File.Exists(f)) setup = J.Get(J.Parse(File.ReadAllText(f)), kind); } catch (Exception) { }
        var ready = MakerKeyNoCache() != null && setup != null;
        return J.O("kind", kind, "name", MakerName(kind), "file", MakerSlug(kind) + ".mcpb", "ready", ready, "setup", setup,
            "desktop", ClaudeDesktop(), "code", ClaudeCli() != null, "node", HasNode(), "bundle", File.Exists(BundleFile(kind)),
            "codeState", codeState, "codeNote", codeNote, "desktopHow", desktopHow, "designs", MakerDesigns(), "folder", makerDir);
    }

    void MarkSetup(string kind, string target)
    {
        Directory.CreateDirectory(makerDir);
        var f = Path.Combine(makerDir, "setup.json");
        Dictionary<string, object> s = null;
        try { if (File.Exists(f)) s = J.Parse(File.ReadAllText(f)) as Dictionary<string, object>; } catch (Exception) { }
        if (s == null) s = new Dictionary<string, object>();
        var one = J.Get(s, kind) as Dictionary<string, object>;
        if (one == null) s[kind] = one = new Dictionary<string, object>();
        one[target] = DateTime.UtcNow.ToString("o");
        File.WriteAllText(f, J.Text(s));
    }

    object MakerSetup(string target, string kind)
    {
        kind = MakerKind(kind);
        if (target != "desktop" && target != "code") target = ClaudeDesktop() ? "desktop" : ClaudeCli() != null ? "code" : "";
        if (target == "") throw new ArgumentException("Neither Claude Desktop nor Claude Code is on this PC. Get Claude from claude.com/download, then tap this again.");
        MakeMakerKey();
        if (target == "desktop")
        {
            var bundle = BundleFile(kind);
            if (!File.Exists(bundle)) throw new InvalidOperationException(MakerName(kind) + "'s package (claude\\" + MakerSlug(kind) + ".mcpb) is missing from the app's folder. Reinstall the app.");
            // Where Claude Desktop is set to open .mcpb files, it shows its own install window; the person checks it and taps
            // Install there. Some Claude installs (the Microsoft Store one) don't open .mcpb files: then show the file in
            // Explorer and say where Claude's own Install Extension button is. Nothing is changed in Windows either way.
            var opens = McpbOpens();
            if (opens)
            {
                try { Process.Start(new ProcessStartInfo(bundle) { UseShellExecute = true }); }
                catch (Exception) { opens = false; }
            }
            // The folder also holds <slug>.zip, the guide as a skill, which Claude Desktop takes on its Plugins > Upload a plugin page.
            var skillZip = Path.ChangeExtension(bundle, ".zip");
            if (!opens) Process.Start("explorer.exe", "/select,\"" + bundle + "\"");
            else if (File.Exists(skillZip)) Process.Start("explorer.exe", "/select,\"" + skillZip + "\"");
            desktopHow = opens ? "dialog" : "manual";
            MarkSetup(kind, "desktop");
            Log.Write("skin maker: " + (opens ? "opened the Claude Desktop extension " : "showed the Claude Desktop extension file (no app opens .mcpb files here) ") + MakerSlug(kind));
            return MakerState(kind);
        }
        var cli = ClaudeCli();
        if (cli == null) throw new ArgumentException("Claude Code is not on this PC.");
        lock (makerGate) { if (codeState == "running") return MakerState(kind); codeState = "running"; codeNote = "Adding " + MakerName(kind) + " to Claude Code..."; }
        new Thread(() =>
        {
            try
            {
                // The marketplace is this app's own folder (its .claude-plugin\marketplace.json), so it matches this version and needs no download.
                var a = RunCli(cli, "plugin marketplace add \"" + AppRoot() + "\"");
                var b = RunCli(cli, "plugin install " + MakerSlug(kind) + "@xeneon-control-center --scope user");
                if (b.Item1 != 0 && !b.Item2.ToLowerInvariant().Contains("already")) throw new InvalidOperationException(Short(b.Item2 != "" ? b.Item2 : a.Item2));
                MarkSetup(kind, "code");
                codeState = "done";
                codeNote = MakerName(kind) + " is added to Claude Code." + (HasNode() ? "" : " Claude Code runs the connector with Node.js, which is not on this PC: install it from nodejs.org (LTS).");
                Log.Write("skin maker: added to Claude Code");
            }
            catch (Exception e) { codeState = "failed"; codeNote = "Claude Code could not add it: " + e.Message; Log.Write("skin maker: Claude Code: " + e.Message); }
            Changes.Bump();
        }) { IsBackground = true, Name = "skin maker setup" }.Start();
        return MakerState(kind);
    }

    static string Short(string s) { s = (s ?? "").Trim(); return s.Length > 300 ? s.Substring(0, 300) : s; }

    static Tuple<int, string> RunCli(string cli, string args)
    {
        var cmd = cli.EndsWith(".cmd", StringComparison.OrdinalIgnoreCase);
        var psi = new ProcessStartInfo(cmd ? "cmd.exe" : cli, cmd ? "/d /c \"\"" + cli + "\" " + args + "\"" : args)
        { UseShellExecute = false, CreateNoWindow = true, RedirectStandardOutput = true, RedirectStandardError = true, StandardOutputEncoding = Encoding.UTF8, StandardErrorEncoding = Encoding.UTF8 };
        using (var p = Process.Start(psi))
        {
            var err = p.StandardError.ReadToEndAsync();
            var output = p.StandardOutput.ReadToEnd();
            if (!p.WaitForExit(120000)) { try { p.Kill(); } catch (Exception) { } throw new InvalidOperationException("Claude Code took too long."); }
            return Tuple.Create(p.ExitCode, (output + "\n" + err.Result).Trim());
        }
    }

    // Opens Claude with the request written in (not sent: the person reads it and presses Enter).
    object MakerAsk(string text, string target, bool plugin)
    {
        text = new string((text ?? "").Where(ch => !char.IsControl(ch) || ch == '\n').ToArray()).Trim();
        if (text == "") throw new ArgumentException(plugin ? "Describe the plugin first." : "Describe the skin first.");
        if (text.Length > 2000) text = text.Substring(0, 2000);
        if (MakerKeyNoCache() == null) throw new ArgumentException("Tap Add to Claude first.");
        var prompt = plugin
            ? "Use the xeneon-plugin-skill skill (Xeneon Control Center Plugin Skill) and its tools (call get_plugin_guide first if you don't have the skill) to write a plugin tile for Xeneon Control Center. "
              + "Follow its security rules and ask only for the permissions it needs. Save it as a draft, run the check, and ask me before installing it. My idea: " + text
            : "Use the centerpiece-skin-skill skill (Centerpiece Skin Skill) and its tools (call get_design_guide first if you don't have the skill) to design an interactive skin for my Centerpiece keyboard's 1920x550 screen. "
              + "Save it, show me the preview, and build it when I'm happy. Ask me before putting it on the keyboard. My idea: " + text;
        if (target != "desktop" && target != "code") target = ClaudeDesktop() ? "desktop" : "code";
        string link;
        if (target == "desktop") link = "claude://claude.ai/new?q=" + Uri.EscapeDataString(prompt);
        else
        {
            Directory.CreateDirectory(makerWork);
            link = "claude://code/new?q=" + Uri.EscapeDataString(prompt) + "&folder=" + Uri.EscapeDataString(makerWork);
        }
        try { Program.OnUi(() => { try { Clipboard.SetText(prompt); } catch (Exception) { } }); } catch (Exception) { }
        Process.Start(new ProcessStartInfo(link) { UseShellExecute = true });
        return J.O("opened", target, "prompt", prompt);
    }

    // ---------- Pictures: SVG drawings turned into PNGs, and previews, in a hidden Edge on this PC ----------

    Devtools MakerBrowser(out Process browser)
    {
        if (studioEdge == null) throw new InvalidOperationException("Microsoft Edge is needed on this PC to draw previews.");
        KillMakerBrowsers();
        Directory.CreateDirectory(makerBrowserDir);
        foreach (var lockFile in new[] { "lockfile", "SingletonLock" }) try { File.Delete(Path.Combine(makerBrowserDir, lockFile)); } catch (Exception) { }
        browser = Process.Start(new ProcessStartInfo(studioEdge, "--headless=new --user-data-dir=\"" + makerBrowserDir + "\" --remote-debugging-address=127.0.0.1 --remote-debugging-port=" + MakerDebugPort +
            " --no-first-run --no-default-browser-check --disable-extensions --disable-sync --mute-audio --disable-background-networking about:blank") { UseShellExecute = false, CreateNoWindow = true });
        return Devtools.Attach(MakerDebugPort);
    }

    static void KillMakerBrowsers()
    {
        try
        {
            using (var s = new System.Management.ManagementObjectSearcher("SELECT ProcessId, CommandLine FROM Win32_Process WHERE Name = 'msedge.exe'"))
                foreach (System.Management.ManagementObject p in s.Get())
                    if (Convert.ToString(p["CommandLine"]).Contains(makerBrowserDir))
                        try { using (var gone = Process.GetProcessById(Convert.ToInt32(p["ProcessId"]))) { gone.Kill(); gone.WaitForExit(3000); } } catch (Exception) { }
        }
        catch (Exception) { }
    }

    static string WaitPage(Devtools tab, int seconds)
    {
        Dictionary<string, object> st = null;
        var until = DateTime.UtcNow.AddSeconds(seconds);
        while (DateTime.UtcNow < until)
        {
            Thread.Sleep(250);
            st = J.Parse(StudioEval(tab, "JSON.stringify({state: __mk.state, error: __mk.error || ''})")) as Dictionary<string, object>;
            if (st == null || J.S(st, "state") != "running") break;
        }
        if (st == null || J.S(st, "state") != "done") throw new InvalidOperationException(st == null ? "The drawing page stopped." : J.S(st, "state") == "running" ? "Drawing took too long." : J.S(st, "error"));
        return StudioEval(tab, "__mk.data");
    }

    static readonly object browserGate = new object();

    void RasterSvgs(List<Tuple<Dictionary<string, object>, string>> svgs)
    {
        lock (browserGate)
        {
            Process browser = null;
            try
            {
                using (var tab = MakerBrowser(out browser))
                    foreach (var s in svgs)
                    {
                        var l = s.Item1;
                        int w = (int)Math.Min(4096, Math.Max(1, Math.Round(J.N(l, "width")))), h = (int)Math.Min(4096, Math.Max(1, Math.Round(J.N(l, "height"))));
                        var src = "data:image/svg+xml;base64," + Convert.ToBase64String(Encoding.UTF8.GetBytes(s.Item2));
                        StudioEval(tab, "(async () => { const st = window.__mk = { state: 'running' }; try { const im = new Image(); im.src = " + J.Text(src) + "; await im.decode();" +
                            " const cv = document.createElement('canvas'); cv.width = " + w + "; cv.height = " + h + "; cv.getContext('2d').drawImage(im, 0, 0, " + w + ", " + h + ");" +
                            " st.data = cv.toDataURL('image/png').split(',')[1]; st.state = 'done'; } catch (e) { st.error = 'The SVG could not be drawn: ' + (e && e.message || e); st.state = 'failed'; } })(); 0");
                        var png = WaitPage(tab, 30);
                        if (png.Length * 3L / 4 > 8 << 20) throw new ArgumentException("A drawn SVG came out over 8 MB; make the layer smaller.");
                        l["image"] = "data:image/png;base64," + png;
                    }
            }
            finally
            {
                try { if (browser != null && !browser.HasExited) browser.Kill(); } catch (Exception) { }
                KillMakerBrowsers();
            }
        }
    }

    // Four moments of the design, drawn as the editor's preview draws them: idle, a few taps, fast typing, and Space and
    // Enter (big keys). One 1920 x 550 picture of four quarters (or each frame whole with full), kept in previews\.
    object MakerPreview(string id, bool full)
    {
        object effects; string name;
        var project = MakerBase(id, out effects, out name);
        var whole = WithEffects(project, effects);
        string scripts, skins;
        if (!StudioDirs(out scripts, out skins)) throw new InvalidOperationException("Skin Studio's renderer (studio\\) is missing from the app's folder.");
        var keyfx = Path.Combine(AppRoot(), @"widget\scripts\keyfx.js");
        var layout = Path.Combine(SdkDir() ?? "", "keyboard-layout.json");
        lock (browserGate)
        {
            Process browser = null;
            try
            {
                using (var tab = MakerBrowser(out browser))
                {
                    foreach (var f in studioScripts) StudioEval(tab, File.ReadAllText(Path.Combine(scripts, f)) + "\n;0");
                    // The editor's own drawing of this app's key effects and its cost meter (keyfx.js), with what it needs from the panel stubbed.
                    StudioEval(tab, "window.clamp = (v, a, b) => Math.max(a, Math.min(b, v)); window.h = () => document.createElement('i'); window.CP_NAMES = []; window.CP_KEYS = []; 0");
                    if (File.Exists(keyfx)) StudioEval(tab, "try { (0, eval)(" + J.Text(File.ReadAllText(keyfx) + "\n;window.kfDrawXcc = kfDrawXcc; window.kfBudget = typeof kfBudget === 'function' ? kfBudget : null; window.kfPressColour = kfPressColour;") + "); } catch (e) { window.__kfError = String(e); } 0");
                    StudioEval(tab, "window.__layout = " + (File.Exists(layout) ? File.ReadAllText(layout) : "{\"keys\":[]}") + "; window.__skin = " + J.Text(whole) + "; window.__fx = " + J.Text(effects ?? J.O()) + "; window.__full = " + (full ? "true" : "false") + "; 0");
                    StudioEval(tab, MakerPainter);
                    var data = WaitPage(tab, 90);
                    var meta = J.Parse(StudioEval(tab, "JSON.stringify(__mk.meta || {})"));
                    var bytes = Convert.FromBase64String(data);
                    Directory.CreateDirectory(makerPreviews);
                    var file = Path.Combine(makerPreviews, id + ".jpg");
                    File.WriteAllBytes(file, bytes);
                    Changes.Bump();
                    return J.O("jpeg", data, "file", file, "moments", J.Get(meta, "moments"), "budget", J.Get(meta, "budget"), "notes", J.Get(meta, "notes"));
                }
            }
            finally
            {
                try { if (browser != null && !browser.HasExited) browser.Kill(); } catch (Exception) { }
                KillMakerBrowsers();
            }
        }
    }

    const string MakerPainter = @"
(async () => {
  const st = window.__mk = { state: 'running' };
  try {
    const fx = window.__fx || {}, notes = [];
    if (window.__kfError) notes.push('The app\'s own key effects could not be drawn in this picture: ' + window.__kfError);
    // The keyboard's key centres, from Skin Studio's layout (1800 x 500 units onto 1920 x 550).
    const keys = {};
    for (const k of (window.__layout.keys || [])) keys[k.code] = [(k.x || 0) + (k.width || 100) / 2, (k.y || 0) + (k.height || 100) / 2];
    const at = (code) => { const k = keys[code]; return k ? [k[0] / 1800 * 1920, k[1] / 500 * 550] : [960, 275]; };
    // Effects this app adds are drawn by kfDrawXcc, as in the editor; the skin's own reactions by Skin Studio's renderer.
    // Take them out before Skin Studio checks the scene, since most of them are not Skin Studio effects.
    const mine = (r) => String(r.id).startsWith('fx-') && r.effect !== 'pulse';
    const raw = window.__skin; delete window.__skin;
    const all = StudioModel.validate({ ...raw, rules: (raw.rules || []).filter((r) => !mine(r)) });
    await StudioRender.prepareImages(all);
    const ours = (fx.rules || []).filter((r) => r.effect !== 'pulse');
    const project = all;
    const dur = project.duration > 0 ? project.duration : 12;
    const press = (code, time) => { const [x, y] = at(code); return { id: Math.random(), type: 'keyDown', key: code, x, y, time, strength: 1 }; };
    const moments = [
      { label: 'Idle (no keys)', t: 4, events: [] },
      { label: 'Taps on F and J', t: 6.35, events: [press('KeyF', 5.95), press('KeyJ', 6.15)] },
      { label: 'Fast typing', t: 8.4, events: ['KeyT', 'KeyY', 'KeyP', 'KeyI', 'KeyN', 'KeyG', 'Space', 'KeyF', 'KeyA', 'KeyS'].map((c, i) => press(c, 7.3 + i * 0.11)) },
      { label: 'Space and Enter', t: 10.45, events: [press('Space', 10.05), press('Enter', 10.2)] }
    ];
    const W = window.__full ? 1920 : 960, H = window.__full ? 550 : 275;
    const sheet = document.createElement('canvas'); sheet.width = window.__full ? 1920 : 1920; sheet.height = window.__full ? 550 * 4 : 550;
    const out = sheet.getContext('2d');
    const frame = document.createElement('canvas'); frame.width = 1920; frame.height = 550;
    const g = frame.getContext('2d');
    moments.forEach((m, i) => {
      for (let t = Math.max(0, m.t - 2); t <= m.t + 1e-6; t += 0.25) {
        const tt = Math.min(t, m.t), evs = m.events.filter((e) => e.time <= tt);
        g.setTransform(1, 0, 0, 1, 0, 0); g.globalAlpha = 1; g.globalCompositeOperation = 'source-over'; g.fillStyle = '#000'; g.fillRect(0, 0, 1920, 550);
        StudioRender.draw(g, project, tt % dur, evs, { rules: project.rules, motionTime: tt, duration: dur, loop: true, toggleBase: {}, gameTime: tt, gameEvents: evs });
      }
      if (window.kfDrawXcc) for (const e of m.events) for (const r of ours) {
        if ((r.trigger || 'keyDown') !== 'keyDown') continue;
        if (r.keys && r.keys.length && !r.keys.includes(e.key)) continue;
        const age = (m.t - e.time) / (r.duration || 1);
        if (age < 0 || age >= 1) continue;
        g.save(); g.setTransform(1, 0, 0, 1, 0, 0); g.translate(e.x, e.y); const sc = r.size || 1; g.scale(sc, sc);
        try { window.kfDrawXcc(g, r.effect, 0, 0, age, window.kfPressColour ? window.kfPressColour(r, e.x, e.time, e.time) : (r.color || '#ffffff'), r.strength || 1); } catch (err) { }
        g.restore();
      }
      const dx = window.__full ? 0 : (i % 2) * 960, dy = window.__full ? i * 550 : Math.floor(i / 2) * 275;
      out.drawImage(frame, 0, 0, 1920, 550, dx, dy, W, H);
      out.font = (window.__full ? 28 : 20) + 'px Segoe UI, sans-serif'; out.fillStyle = 'rgba(0,0,0,.55)';
      const tw = out.measureText(m.label).width; out.fillRect(dx + 8, dy + 8, tw + 16, window.__full ? 38 : 30); out.fillStyle = '#fff'; out.fillText(m.label, dx + 16, dy + (window.__full ? 36 : 30));
    });
    let budget = null;
    if (window.kfBudget) {
      try {
        const b = window.kfBudget([...(all.layers || []).filter((l) => !String(l.id).startsWith('fx-')), ...((fx.layers) || [])], (fx.rules || []).map((r) => ({ ...r, keys: r.keys || [] })),
          Math.max(1, Math.min(4, +fx.limit || 2)), fx.cap == null ? 10 : +fx.cap, fx.calm !== false);
        budget = { level: b.level, score: Math.round(b.score * 10) / 10, heaviest: b.top.map((p) => p[0] + ' (' + (Math.round(p[1] * 10) / 10) + ')'),
          meaning: 'light keeps ~30 fps; medium is fine; heavy risks dropping under 27 fps on the keyboard' };
      } catch (err) { }
    }
    notes.push('This is the editor\'s preview drawing, close to the keyboard but not identical (the keyboard draws at 0.4 scale and smooths it up). Sprites show as still pictures here.');
    st.meta = { moments: moments.map((m) => m.label), budget, notes };
    st.data = sheet.toDataURL('image/jpeg', 0.85).split(',')[1];
    st.state = 'done';
  } catch (e) { st.error = String(e && e.message || e); st.state = 'failed'; }
})(); 0";
}
