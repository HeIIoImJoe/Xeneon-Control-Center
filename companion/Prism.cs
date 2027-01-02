using System;
using System.Collections.Generic;
using System.Linq;

// ---------- SteelSeries Prism lighting ----------

// Prism's own local address, the one SteelSeries GG's window uses. Changes go into a look of our own called "TileDock",
// so the looks someone made in GG are never written to, and going back to them is only a switch.
class PrismService : Service
{
    const string Ours = "TileDock", Screen = "TileDock screen"; // the second is used only while PC screen sync runs
    internal static string Base; // found through GG; tests put a stand-in here
    static object[] presets;
    readonly object gate = new object();
    Dictionary<string, object> kept; // sync, light, mine (the look before ours), level, picks (device -> what was chosen), pc (join PC screen sync), back (the look to return to after it)
    object seen; DateTime seenAt;    // what the page shows
    string followed = "", note = "";

    public PrismService() : base("prism", 3000) { }
    // Asleep unless its page is open or it follows the lights.
    public override bool AlwaysOn { get { return J.B(Kept, "sync") || J.B(Kept, "pc") || J.S(Kept, "back") != ""; } }

    Dictionary<string, object> Kept { get { return kept ?? (kept = (J.Parse(Store.Secret("prism")) as Dictionary<string, object>) ?? new Dictionary<string, object>()); } }
    void Keep(string key, object value)
    {
        var next = new Dictionary<string, object>(Kept); // a copy: AlwaysOn reads it from another thread
        next[key] = value;
        kept = next;
        Store.SetSecret("prism", J.Text(Kept));
    }

    static object Call(string method, string path, object body = null)
    {
        if (Base == null)
        {
            var app = SteelSeries.App("encryptedAddress", "prismSyncV2");
            var at = J.S(app, "metadata.encryptedWebServerAddress");
            if (at == "") throw new InvalidOperationException("Prism is not running. Open SteelSeries GG.");
            Base = "https://" + at;
        }
        try
        {
            var said = Web.Send(method, Base + "/" + path, body == null ? null : J.Text(body));
            return said == "" ? null : J.Parse(said);
        }
        catch (System.Net.WebException) { Base = null; throw new InvalidOperationException("Prism is not answering. Is SteelSeries GG open?"); } // it moves port on restart
    }

    static object[] List(string path) { return (Call("GET", path) as object[]) ?? new object[0]; }

    protected override object Read()
    {
        lock (gate)
        {
            Join();
            if (J.B(Kept, "sync") && J.S(Kept, "back") == "") Follow();
            if (!Shown) return seen ?? J.O("devices", new object[0]);
            if (seen == null || (DateTime.Now - seenAt).TotalSeconds > 10) { seen = Look(); seenAt = DateTime.Now; }
            return seen;
        }
    }

    object Look()
    {
        var looks = List("configs");
        var now = looks.FirstOrDefault(c => J.B(c, "is_current"));
        if (presets == null) presets = List("presets").Where(p => !J.B(p, "requiresBitmapCoordinates") && J.A(p, "data").Any() && J.Get(J.A(p, "data").First(), "uniqueEffectType") == null).ToArray();
        var nano = Nano;
        return J.O("ours", IsOurs(now), "pc", J.B(Kept, "pc"), "screen", J.S(now, "name") == Screen, "level", Level, "sync", J.B(Kept, "sync"), "light", J.S(Kept, "light"), "note", note,
            "lights", nano == null ? new object[0] : nano.Followable(),
            "looks", looks.Select(c => J.O("id", J.S(c, "id"), "name", J.S(c, "name"), "active", J.B(c, "is_current"))).ToArray(),
            "presets", presets.Select(p => J.O("id", J.S(p, "id"), "name", Words(J.S(p, "nameLocaleKey")), "colours", Colours(J.A(J.A(p, "data").First(), "graphics").FirstOrDefault(), J.Get(J.A(p, "data").First(), "defaultColor")))).ToArray(),
            "devices", List("devices/connected").Select(d =>
            {
                var zone = J.Get(now, "zones." + J.S(J.A(d, "zones").FirstOrDefault(), "uniqueId"));
                return J.O("id", J.S(d, "id"), "name", J.S(d, "fullName"), "kind", J.S(zone, "baseMetadata.effectType"), "preset", J.S(zone, "baseMetadata.presetId"),
                    "colours", Colours(J.Get(now, "graphics." + J.A(zone, "baseFoundationGraphicIds").FirstOrDefault()), J.Get(zone, "baseDefaultColor")));
            }).ToArray());
    }

    // "bloom.presets.vaporDreams" -> "Vapor dreams"
    static string Words(string key)
    {
        var name = System.Text.RegularExpressions.Regex.Replace(key.Substring(key.LastIndexOf('.') + 1), "([A-Z])", " $1").ToLowerInvariant().Trim();
        return name == "" ? "Look" : char.ToUpperInvariant(name[0]) + name.Substring(1);
    }

    static object[] Colours(object graphic, object plain)
    {
        var all = J.A(graphic, "foreground.gradient.colors").Select(c => J.Get(c, "color")).ToArray();
        return (all.Length > 0 ? all : new[] { plain }).Where(c => c != null).Select(c => (object)Hex((int)J.N(c, "red"), (int)J.N(c, "green"), (int)J.N(c, "blue"))).ToArray();
    }
    internal static string Hex(int r, int g, int b) { return "#" + r.ToString("x2") + g.ToString("x2") + b.ToString("x2"); }

    double Level { get { return Kept.ContainsKey("level") ? J.N(Kept, "level") : 100; } }

    // The request GG's window makes for an effect. Prism has no brightness of its own, so the colours are dimmed instead.
    static object Effect(string kind, string[] colours, int speed, double level)
    {
        var rgb = colours.Select(c => { var v = System.Drawing.ColorTranslator.FromHtml(c); return J.O("red", (int)(v.R * level / 100), "green", (int)(v.G * level / 100), "blue", (int)(v.B * level / 100)); }).ToArray();
        // GG's own "Reflect" effect: Prism reads the screen itself, each device taking its usual part of it.
        if (kind == "screen") return J.O("metadata", J.O("effectType", "REFLECT"), "uniqueEffectType", 1, "uniqueEffectData", J.O("reflectData", J.O("samplingArea", 1)), "dimFactorOnMonitorSleep", 0);
        if (kind == "off") return J.O("defaultColor", J.O("red", 0, "green", 0, "blue", 0), "metadata", J.O("effectType", "OFF"), "dimFactorOnMonitorSleep", 0);
        if (kind == "solid" || rgb.Length == 1 && kind == "shift") return J.O("defaultColor", rgb[0], "metadata", J.O("effectType", "SINGLE_COLOR"), "dimFactorOnMonitorSleep", 0);
        bool breathe = kind == "breathe";
        var id = Guid.NewGuid().ToString();
        // Breathing goes dark between colours.
        var steps = breathe ? rgb.SelectMany(c => new object[] { c, J.O("red", 0, "green", 0, "blue", 0) }).ToArray() : rgb.Cast<object>().ToArray();
        var origin = J.O("x", 0, "y", 0);
        return J.O("graphics", new object[] { J.O("type", 0, "zIndex", 0, "uniqueId", id, "hasForeground", true, "hasAperture", false, "foreground", J.O(
                "duration", new[] { 12000, 6000, 2500 }[Math.Max(0, Math.Min(2, speed))], "spatialWavelength", breathe ? 0 : 64, "phaseMatrixShape", 0, "repetitions", 0, "origin", origin, "isOriginFixed", false,
                "gradient", J.O("colors", steps.Select((c, i) => J.O("position", i * 255 / steps.Length, "color", c)).ToArray()))) },
            "foundations", new object[] { J.O("origin", origin, "opacity", 255, "graphicId", id) },
            "metadata", J.O("effectType", breathe ? "BREATHE" : "COLOR_SHIFT"), "dimFactorOnMonitorSleep", 0);
    }

    static bool IsOurs(object look) { var n = J.S(look, "name"); return n == Ours || n == Screen; }

    // Our own look, made from theirs the first time, so devices not touched here keep what they had.
    void UseOurs(string name = Ours)
    {
        var looks = List("configs");
        var now = looks.FirstOrDefault(c => J.B(c, "is_current"));
        if (J.S(now, "name") == name) return;
        if (now == null) throw new InvalidOperationException("Prism has no look in use. Choose one in SteelSeries GG first.");
        if (!IsOurs(now)) Keep("mine", J.S(now, "id"));
        var from = looks.FirstOrDefault(c => J.S(c, "id") == J.S(Kept, "mine")) ?? now;
        var ours = looks.FirstOrDefault(c => J.S(c, "name") == name);
        if (ours == null)
        {
            Call("POST", "configs/duplicate/" + J.S(from, "id"), J.O("name", name));
            ours = List("configs").FirstOrDefault(c => J.S(c, "name") == name);
            if (ours == null) throw new InvalidOperationException("Prism did not make a look for TileDock.");
        }
        Call("PUT", "configs/current/" + J.S(ours, "id"));
        // Checked, as the next request writes into whichever look is current: never into theirs.
        if (J.S(Call("GET", "configs/current"), "name") != name) throw new InvalidOperationException("Prism did not switch to TileDock's look, so nothing was changed.");
    }

    static object Zones(object[] devices)
    {
        return J.O("deviceSelection", J.O("mode", "crossDevice"), "zoneSelection", J.O("mode", "ids", "zoneIds", devices.SelectMany(d => J.A(d, "zones")).Select(z => J.S(z, "uniqueId")).ToArray()));
    }

    static object[] Chosen(string device)
    {
        var all = List("devices/connected").Where(d => device == "" || J.S(d, "id") == device).ToArray();
        if (all.Length == 0) throw new InvalidOperationException(device == "" ? "No Prism devices are connected." : "That device is not connected.");
        return all;
    }

    void Pick(object[] devices, object pick)
    {
        var picks = new Dictionary<string, object>((J.Get(Kept, "picks") as IDictionary<string, object>) ?? new Dictionary<string, object>());
        foreach (var d in devices) picks[J.S(d, "id")] = pick;
        Keep("picks", picks);
    }

    void Paint(object[] devices, object pick)
    {
        Call("PUT", "configs/base", J.O("configurationUpdateData", Effect(J.S(pick, "kind"), J.A(pick, "colours").Select(c => (string)c).ToArray(), (int)J.N(pick, "speed"), Level), "selectionInfo", Zones(devices)));
    }

    public override object Do(string action, object a)
    {
        lock (gate)
        {
            switch (action)
            {
                case "set":
                    var kind = J.S(a, "kind");
                    var colours = J.A(a, "colours").Select(c => c as string).ToArray();
                    if (!new[] { "solid", "shift", "breathe", "off", "screen" }.Contains(kind)) throw new ArgumentException("Unknown effect.");
                    if (colours.Length > 8 || kind != "off" && kind != "screen" && colours.Length == 0 || colours.Any(c => c == null || !System.Text.RegularExpressions.Regex.IsMatch(c, "^#[0-9a-fA-F]{6}$"))) throw new ArgumentException("Choose one to eight colours.");
                    var pick = J.O("kind", kind, "colours", colours, "speed", (int)J.N(a, "speed"));
                    var devices = Chosen(J.S(a, "device"));
                    Keep("sync", false); // chosen by hand: the lights must not paint over it
                    UseOurs();
                    Paint(devices, pick);
                    Pick(devices, pick);
                    break;
                case "preset":
                    var preset = J.S(a, "id"); Guid safe;
                    if (!Guid.TryParse(preset, out safe)) throw new ArgumentException("Unknown look.");
                    var on = Chosen(J.S(a, "device"));
                    Keep("sync", false);
                    UseOurs();
                    Call("PUT", "presets/base/" + safe, J.O("selectionInfo", Zones(on), "presetUpdate", J.O("dimFactorOnMonitorSleep", 0)));
                    Pick(on, null); // its colours are Prism's own: brightness here does not reach it
                    break;
                case "level":
                    if (J.S(Call("GET", "configs/current"), "name") == Screen) throw new InvalidOperationException("Prism sets the brightness itself while it shows your screen.");
                    Keep("level", Math.Max(5, Math.Min(100, J.N(a, "value"))));
                    if (J.B(Kept, "sync")) { followed = ""; break; }
                    var dim = List("devices/connected").Where(d => J.Get(Kept, "picks." + J.S(d, "id")) != null).ToArray();
                    if (dim.Length == 0) break;
                    UseOurs();
                    foreach (var d in dim) Paint(new[] { d }, J.Get(Kept, "picks." + J.S(d, "id")));
                    break;
                case "look":
                    var id = J.S(a, "id"); Guid look;
                    if (!Guid.TryParse(id, out look)) throw new ArgumentException("Unknown look.");
                    Keep("sync", false);
                    Call("PUT", "configs/current/" + look);
                    break;
                case "mine":
                    Keep("sync", false);
                    if (J.S(Kept, "mine") != "") Call("PUT", "configs/current/" + J.S(Kept, "mine"));
                    break;
                case "pc":
                    if (J.B(a, "value")) Chosen("");
                    Keep("pc", J.B(a, "value"));
                    Join();
                    break;
                case "sync":
                    if (J.S(a, "light") != "") Keep("light", J.S(a, "light"));
                    if (J.B(a, "value")) Chosen(""); // says why if there is nothing to light
                    Keep("sync", J.B(a, "value"));
                    followed = ""; note = "";
                    break;
                default: return base.Do(action, a);
            }
            seen = null;
        }
        return null;
    }

    internal static LightService Nano { get { Service s; return Program.Services.TryGetValue("lights", out s) ? s as LightService : null; } }

    // While PC screen sync runs, the devices show the screen too, in a look of its own: ending it is only a switch back.
    // Something chosen by hand meanwhile stays, as then that look is no longer the one in use.
    void Join()
    {
        var back = J.S(Kept, "back");
        bool? on = J.B(Kept, "pc") ? (Nano == null ? null : Nano.PcSync) : false;
        if (on == null || on.Value == (back != "")) return;
        var now = Call("GET", "configs/current");
        if (on.Value)
        {
            var devices = Chosen("");
            UseOurs(Screen);
            Paint(devices, J.O("kind", "screen"));
            Keep("back", J.S(now, "name") == Screen ? J.S(Kept, "mine") : J.S(now, "id"));
        }
        else
        {
            if (J.S(now, "name") == Screen) Call("PUT", "configs/current/" + back);
            Keep("back", "");
            followed = "";
        }
        seen = null;
    }

    // Writes only when the light really changed: Prism runs the moving effect by itself.
    void Follow()
    {
        var nano = Nano;
        if (nano == null) return;
        string key; object pick;
        try { pick = nano.LookOf(J.S(Kept, "light"), followed, out key); }
        catch (Exception) { Say("The light is not answering"); return; } // Prism keeps what it has
        if (key == followed) return;
        if (pick == null) { followed = key; Say("This scene's colours can't be read"); return; }
        var devices = Chosen("");
        UseOurs();
        Paint(devices, pick);
        Pick(devices, pick);
        followed = key; Say(""); seen = null;
    }
    internal object Follower()
    {
        bool on = J.B(Kept, "sync");
        return on || System.IO.File.Exists(SteelSeries.PropsFile) ? J.O("id", "prism", "name", "SteelSeries Prism", "on", on, "light", J.S(Kept, "light"), "note", note) : null;
    }
    void Say(string words) { if (words != note) { note = words; seen = null; } }
}

partial class LightService
{
    // Whether Nanoleaf Desktop mirrors this PC's screen; null: not known just now. Started there instead of here, it is noticed within a minute.
    internal bool? PcSync { get { if (mirrorStarting) return true; var m = mirror; if (m == null) return appRunning || appListedAt == DateTime.MinValue ? (bool?)null : false; return J.S(m, "problem") != "" ? (bool?)null : J.B(m, "running"); } }

    internal object[] Followable() { return Saved.Select(d => J.O("id", J.S(d, "id"), "name", J.S(d, "name"))).ToArray(); }

    // What a Wi-Fi light shows, as an effect for Prism; key is the same while nothing changed. Null: it can't be told.
    // shortcut: Wi-Fi lights only, and not painted, music or screen-synced scenes; only those lights can say what is in a scene.
    internal object LookOf(string id, string known, out string key)
    {
        var d = Saved.FirstOrDefault(x => J.S(x, "id") == id) ?? Saved.FirstOrDefault();
        if (d == null) throw new InvalidOperationException("No Wi-Fi light is connected.");
        var s = J.Parse(Web.Send("GET", Base(d), null, "application/json", null, 2500));
        string mode = J.S(s, "state.colorMode"), effect = J.S(s, "effects.select");
        double level = J.N(s, "state.brightness.value");
        bool scene = mode == "effect";
        key = J.S(d, "id") + "|" + J.B(s, "state.on.value");
        if (!J.B(s, "state.on.value")) return J.O("kind", "off", "colours", new string[0], "speed", 0);
        key += "|" + mode + "|" + level + "|" + (scene ? effect : J.N(s, "state.hue.value") + "," + J.N(s, "state.sat.value") + "," + J.N(s, "state.ct.value"));
        if (!scene)
        {
            if (mode == "ct") { var k = J.N(s, "state.ct.value"); return AsPick(new[] { k < 3300 ? new[] { 30, 46 } : k < 5000 ? new[] { 32, 23 } : new[] { 219, 7 } }, level); }
            return AsPick(new[] { new[] { (int)J.N(s, "state.hue.value"), (int)J.N(s, "state.sat.value") } }, level);
        }
        // A scene played without being saved is always called *Dynamic*, so its colours tell one from the next.
        bool unsaved = effect.StartsWith("*");
        if (key == known && !unsaved) return null;
        int[][] tints;
        try { tints = Tints(AskScene(d, J.O("command", "request", "animName", effect))); }
        catch (HttpFail) { return null; }
        if (unsaved) key += "|" + string.Join(" ", tints.Select(t => t[0] + "," + t[1]));
        return tints.Length == 0 ? null : AsPick(tints.Take(8).ToArray(), level);
    }

    static object AsPick(int[][] tints, double level)
    {
        return J.O("kind", tints.Length > 1 ? "shift" : "solid", "speed", 0, "colours", tints.Select(t =>
        {
            // Hue, saturation and brightness to a screen colour.
            double v = Math.Max(3, level) / 100, c = v * t[1] / 100.0, x = c * (1 - Math.Abs(t[0] / 60.0 % 2 - 1)), m = v - c;
            var f = new[] { new[] { c, x, 0 }, new[] { x, c, 0 }, new[] { 0, c, x }, new[] { 0, x, c }, new[] { x, 0, c }, new[] { c, 0, x } }[t[0] / 60 % 6];
            return PrismService.Hex((int)Math.Round((f[0] + m) * 255), (int)Math.Round((f[1] + m) * 255), (int)Math.Round((f[2] + m) * 255));
        }).ToArray());
    }
}
