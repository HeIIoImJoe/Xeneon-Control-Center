using System;
using System.Collections.Generic;
using System.IO;
using System.Linq;
using System.Text;

// ---------- Puffco: editing the device's heat profiles, extra profiles kept on this PC, and the lights ----------
// From puffco.app's public web code (read 2026-12-13):
// - Each heat profile is /u/app/hc/{0-3}/name, temp (°C), time (s) and colr (its light). The app's own extra profiles
//   never touch those: it writes a "temporary heat cycle" (/p/app/thc/temp, time, colr), selects profile -1 and starts.
// - Lights on current firmware (Peak "peach" and Proxy "toad") are small CBOR programs for the lamp. A plain colour is
//   the fixed program below with the colour's three bytes in it, for each family. Puffco's own moods are compiled by
//   puffco.app; the panel keeps copies of those from the device, and makes four simple moods of its own (PuffcoMoods.cs).
// - Brightness is /u/app/ui/lbrt: four bytes 38-255 on the Peak, a whole number /256 (0.15-1) on the Proxy.
// Every write is made only when the owner taps.

partial class PuffcoService
{
    static readonly string LibraryFile = Path.Combine(Store.Dir, "puffco-library.json");

    // A saved light: a program per family (base64) copied from a device, or a mood made here (Mode, Colors, Tempo).
    class Preset { public string Id, Name, Peach, Toad, Mode, Colors; public double Tempo; public bool Reverse; }
    class Custom { public string Id, Name, Color, Light; public double Temp, Time, Vapor = -1; public int Pin; } // an extra profile on this PC; Pin > 0 = on the tile, in that order; Vapor 0, 0.5, 1, 1.5 or -1 (none set)

    readonly object libGate = new object();
    List<Preset> presets = new List<Preset>();
    List<Custom> customs = new List<Custom>();
    string runningCustom;
    readonly Dictionary<string, byte[]> lights = new Dictionary<string, byte[]>(); // "lantern", "0".."3"
    object brightness; // percent
    DateTime lightsAt = DateTime.MinValue; // lights are long reads: every five minutes, and straight after a change

    const double MinTemp = 204.4, MaxTemp = 340, MinTime = 15, MaxTime = 120; // puffco.app's limits (400-644 °F, 15-120 s)

    void LoadLibrary()
    {
        try
        {
            var o = J.Parse(File.ReadAllText(LibraryFile));
            presets = J.A(o, "lights").Select(p => new Preset { Id = J.S(p, "id"), Name = J.S(p, "name"), Peach = J.S(p, "peach"), Toad = J.S(p, "toad"),
                Mode = J.S(p, "mode"), Colors = J.S(p, "colors"), Tempo = J.N(p, "tempo"), Reverse = J.B(p, "reverse") }).ToList();
            customs = J.A(o, "profiles").Select(p => new Custom { Id = J.S(p, "id"), Name = J.S(p, "name"), Temp = J.N(p, "temp"), Time = J.N(p, "time"),
                Color = J.S(p, "color"), Light = J.S(p, "light"), Pin = (int)J.N(p, "pin"), Vapor = J.S(p, "vapor") == "" ? -1 : J.N(p, "vapor") }).ToList();
        }
        catch (Exception) { }
    }

    void SaveLibrary()
    {
        lock (libGate)
        {
            var o = J.O("lights", presets.Select(p => (object)J.O("id", p.Id, "name", p.Name, "peach", p.Peach, "toad", p.Toad, "mode", p.Mode, "colors", p.Colors, "tempo", p.Tempo, "reverse", p.Reverse)).ToArray(),
                "profiles", customs.Select(c => (object)J.O("id", c.Id, "name", c.Name, "temp", c.Temp, "time", c.Time, "color", c.Color, "light", c.Light, "pin", c.Pin, "vapor", c.Vapor >= 0 ? (object)c.Vapor : null)).ToArray());
            File.WriteAllText(LibraryFile, J.Text(o));
        }
    }

    // ---------- Light programs ----------

    static readonly byte[] PeachHead = Hex("a1646c616d70a2646e616d656870696b616c65643265706172616da864616e696d0165636f6c6f7243");
    static readonly byte[] PeachTail = Hex("65706c4e756d0065737065656418406662726967687418ff666f666673657494000000000000000000000000000000001a000100001a000100001a000100000067706c44656e6f6d0168636f6c6f724c656e1820");
    static readonly byte[] ToadHead = Hex("a100a2000001a80018ff01190400020103000401058c0000000000000000000000000643");
    static readonly byte[] ToadTail = Hex("071820");

    static byte[] Hex(string s) { var b = new byte[s.Length / 2]; for (int i = 0; i < b.Length; i++) b[i] = Convert.ToByte(s.Substring(i * 2, 2), 16); return b; }

    static byte[] ParseColor(string c)
    {
        c = (c ?? "").Trim().TrimStart('#');
        if (c.Length != 6) throw new ArgumentException("Pick a colour.");
        return Hex(c);
    }

    // A steady colour as this family's lamp program.
    static byte[] Steady(bool proxy, string color)
    {
        var rgb = ParseColor(color);
        return (proxy ? ToadHead : PeachHead).Concat(rgb).Concat(proxy ? ToadTail : PeachTail).ToArray();
    }

    // "#rrggbb" when a program is a steady colour; null for a mood (or nothing).
    static string SteadyColor(bool proxy, byte[] b)
    {
        if (b == null) return null;
        var head = proxy ? ToadHead : PeachHead;
        var tail = proxy ? ToadTail : PeachTail;
        if (b.Length != head.Length + 3 + tail.Length) return null;
        for (int i = 0; i < head.Length; i++) if (b[i] != head[i]) return null;
        for (int i = 0; i < tail.Length; i++) if (b[head.Length + 3 + i] != tail[i]) return null;
        return "#" + b[head.Length].ToString("x2") + b[head.Length + 1].ToString("x2") + b[head.Length + 2].ToString("x2");
    }

    static string LightPath(string target)
    {
        if (target == "lantern") return "/p/app/ltrn/colr";
        if (target == "temp") return "/p/app/thc/colr";
        int i;
        if (int.TryParse(target, out i) && i >= 0 && i <= 3) return "/u/app/hc/" + i + "/colr";
        throw new ArgumentException("No such light.");
    }

    static readonly string[] LightTargets = { "lantern", "0", "1", "2", "3" };
    int lightNext; // the next step of a spread-out refresh: a light, or (after the five) the brightness

    // Called from Poll (link locked): every light and the brightness at once (on connecting, or after a change).
    void ReadLights(Lorax l)
    {
        var got = new Dictionary<string, byte[]>();
        foreach (var t in LightTargets) got[t] = l.ReadAll(LightPath(t));
        var bright = ReadBrightness(l);
        lock (libGate) { lights.Clear(); foreach (var kv in got) lights[kv.Key] = kv.Value; brightness = bright; }
    }

    // One step of the five-minute refresh, so a ~700-byte mood is never read in the same poll as another. True when done.
    bool ReadLightStep(Lorax l)
    {
        if (lightNext < LightTargets.Length)
        {
            var t = LightTargets[lightNext];
            var b = l.ReadAll(LightPath(t));
            lock (libGate) lights[t] = b;
            lightNext++;
            return false;
        }
        var bright = ReadBrightness(l);
        lock (libGate) brightness = bright;
        lightNext = 0;
        return true;
    }

    static object ReadBrightness(Lorax l)
    {
        if (l.Proxy) { var n = l.Num("/u/app/ui/lbrt", 256); return n is double ? (object)(int)Math.Round((double)n * 100) : null; }
        var b = l.Raw("/u/app/ui/lbrt", 4);
        return b != null && b.Length >= 3 ? (object)(int)Math.Round(b[2] * 100 / 255.0) : null;
    }

    // What Current() adds: the lights, the profiles with their light, and the library.
    void AddLibrary(Dictionary<string, object> snapshot, Dictionary<string, object> device, bool proxy, object liveProfile)
    {
        lock (libGate)
        {
            if (device != null)
            {
                byte[] lantern;
                lights.TryGetValue("lantern", out lantern);
                device["brightness"] = brightness;
                device["lanternColor"] = SteadyColor(proxy, lantern);
                device["lanternMood"] = lantern != null && lantern.Length > 0 && SteadyColor(proxy, lantern) == null;
                var list = device["profiles"] as object[];
                if (list != null)
                    device["profiles"] = list.Select((p, i) =>
                    {
                        var copy = new Dictionary<string, object>((Dictionary<string, object>)p);
                        byte[] b; lights.TryGetValue(i.ToString(), out b);
                        copy["color"] = SteadyColor(proxy, b);
                        copy["mood"] = b != null && b.Length > 0 && SteadyColor(proxy, b) == null;
                        return (object)copy;
                    }).ToArray();
                device["running"] = liveProfile is int && (int)liveProfile == -1 ? runningCustom : null;
            }
            snapshot["presets"] = presets.Select(p => (object)J.O("id", p.Id, "name", p.Name, "peak", Made(p) || !string.IsNullOrEmpty(p.Peach), "proxy", Made(p) || !string.IsNullOrEmpty(p.Toad),
                "mode", Made(p) ? p.Mode : null, "colors", Made(p) ? p.Colors.Split(',') : null, "tempo", p.Tempo, "reverse", p.Reverse)).ToArray();
            snapshot["custom"] = customs.Select(c => (object)J.O("id", c.Id, "name", c.Name, "temp", c.Temp, "time", c.Time,
                "color", string.IsNullOrEmpty(c.Color) ? null : c.Color, "light", string.IsNullOrEmpty(c.Light) ? null : c.Light, "pin", c.Pin, "vapor", c.Vapor >= 0 ? (object)c.Vapor : null)).ToArray();
        }
    }

    // The program for a colour or a saved light, for the connected family.
    byte[] LightFor(bool proxy, string color, string preset)
    {
        if (!string.IsNullOrEmpty(preset))
        {
            Preset p;
            lock (libGate) p = presets.FirstOrDefault(x => x.Id == preset);
            if (p == null) throw new ArgumentException("That saved light is gone.");
            if (Made(p)) return p.Mode == "lava" ? Lava(proxy, p.Colors.Split(',')) : Mood(proxy, p.Mode, p.Colors.Split(','), p.Tempo, p.Reverse);
            var b64 = proxy ? p.Toad : p.Peach;
            if (string.IsNullOrEmpty(b64)) throw new ArgumentException("\"" + p.Name + "\" was saved from a " + (proxy ? "Peak" : "Proxy") + ", so it only fits that one.");
            return Convert.FromBase64String(b64);
        }
        return string.IsNullOrEmpty(color) ? null : Steady(proxy, color);
    }

    // The temporary profile's light. None chosen: the light of the device profile in use, not the one that ran last.
    void RunLight(Lorax l, byte[] light)
    {
        if (light != null) { RequireCbor(l); l.WriteLong(LightPath("temp"), light); return; }
        var sel = l.I8("/p/app/hcs");
        lock (libGate) lights.TryGetValue(sel is int && (int)sel >= 0 && (int)sel <= 3 ? sel.ToString() : "0", out light);
        if (light == null || light.Length == 0) return;
        // Only a light: if the device will not take it, the heat still starts.
        try { RequireCbor(l); l.WriteLong(LightPath("temp"), light); } catch (InvalidOperationException e) { Log.Write("puffco: light on the temporary profile: " + e.Message); } catch (Lorax.LoraxError e) { Log.Write("puffco: light on the temporary profile: error " + e.Code); }
    }

    static bool Made(Preset p) { return !string.IsNullOrEmpty(p.Mode); }

    static string NewId() { return Guid.NewGuid().ToString("N").Substring(0, 10); }

    // ---------- Taps ----------

    bool DoLibrary(string action, object args, out object result)
    {
        result = true;
        switch (action)
        {
            case "editProfile":
            {
                int i = (int)J.N(args, "index");
                if (i < 0 || i > 3) throw new ArgumentException("No such profile.");
                var name = J.S(args, "name").Trim();
                if (name.Length == 0) throw new ArgumentException("Give the profile a name.");
                var temp = Math.Max(MinTemp, Math.Min(MaxTemp, J.N(args, "temp")));
                var time = Math.Max(MinTime, Math.Min(MaxTime, J.N(args, "time")));
                WithLink(l =>
                {
                    // The device keeps 31 bytes: shorten by whole characters so an emoji is not cut in half.
                    var keep = name;
                    while (Encoding.UTF8.GetByteCount(keep) > 31) keep = keep.Substring(0, keep.Length - 1);
                    if (keep.Length > 0 && char.IsHighSurrogate(keep[keep.Length - 1])) keep = keep.Substring(0, keep.Length - 1);
                    var bytes = Encoding.UTF8.GetBytes(keep);
                    l.Write("/u/app/hc/" + i + "/name", bytes, Lorax.Truncate);
                    l.Write("/u/app/hc/" + i + "/temp", l.Encode(temp, 10));
                    l.Write("/u/app/hc/" + i + "/time", l.Encode(time, 200));
                    var light = LightFor(l.Proxy, J.S(args, "color"), J.S(args, "light"));
                    if (light != null) { RequireCbor(l); l.WriteLong(LightPath(i.ToString()), light); }
                    profilesAt = lightsAt = DateTime.MinValue;
                });
                break;
            }
            case "light":
            {
                var target = J.S(args, "target");
                WithLink(l =>
                {
                    var light = LightFor(l.Proxy, J.S(args, "color"), J.S(args, "light"));
                    if (light == null) throw new ArgumentException("Pick a colour.");
                    RequireCbor(l);
                    l.WriteLong(LightPath(target), light);
                    profilesAt = lightsAt = DateTime.MinValue;
                });
                break;
            }
            case "show":
            {
                // One tap: put a light on the lantern and switch the lantern on, so trying lights needs no second step.
                // A mood can come along unsaved (ready-made, random, or "Try it" in the mood maker).
                var mode = J.S(args, "mode");
                WithLink(l =>
                {
                    byte[] light;
                    if (!string.IsNullOrEmpty(mode))
                    {
                        if (Array.IndexOf(MoodModes, mode) < 0) throw new ArgumentException("No such mood.");
                        var colors = J.A(args, "colors").Select(x => Convert.ToString(x)).Take(6).ToArray();
                        light = mode == "lava" ? Lava(l.Proxy, colors) : Mood(l.Proxy, mode, colors, Math.Max(0.1, Math.Min(1, J.N(args, "tempo"))), J.B(args, "reverse"));
                    }
                    else light = LightFor(l.Proxy, J.S(args, "color"), J.S(args, "light"));
                    if (light == null) throw new ArgumentException("Pick a light.");
                    RequireCbor(l);
                    l.WriteLong(LightPath("lantern"), light);
                    l.Write("/p/app/ltrn/cmd", new byte[] { 1 });
                    l.Write("/p/app/ltrn/time", l.Encode(7200, 200));
                    lightsAt = DateTime.MinValue;
                });
                break;
            }
            case "brightness":
            {
                var pct = Math.Max(15, Math.Min(100, J.N(args, "value")));
                WithLink(l =>
                {
                    if (l.Proxy) l.Write("/u/app/ui/lbrt", l.Encode(pct / 100.0, 256));
                    else { var b = (byte)Math.Round(pct * 2.55); l.Write("/u/app/ui/lbrt", new[] { b, b, b, b }); }
                });
                lock (libGate) brightness = (int)Math.Round(pct);
                break;
            }
            case "saveLight":
            {
                var target = J.S(args, "target");
                var name = J.S(args, "name").Trim();
                if (name.Length == 0) throw new ArgumentException("Give the light a name.");
                byte[] blob = null; bool proxy = false;
                WithLink(l => { blob = l.ReadAll(LightPath(target)); proxy = l.Proxy; });
                if (blob == null || blob.Length == 0) throw new InvalidOperationException("That light is empty on the device.");
                var p = new Preset { Id = NewId(), Name = name };
                if (proxy) p.Toad = Convert.ToBase64String(blob); else p.Peach = Convert.ToBase64String(blob);
                var color = SteadyColor(proxy, blob);
                if (color != null) { p.Peach = Convert.ToBase64String(Steady(false, color)); p.Toad = Convert.ToBase64String(Steady(true, color)); } // a plain colour fits both
                lock (libGate) presets.Add(p);
                SaveLibrary();
                result = p.Id;
                break;
            }
            case "deletePreset":
            {
                var id = J.S(args, "id");
                lock (libGate) { presets.RemoveAll(p => p.Id == id); foreach (var c in customs.Where(c => c.Light == id)) c.Light = null; }
                SaveLibrary();
                break;
            }
            case "saveCustom":
            {
                var name = J.S(args, "name").Trim();
                if (name.Length == 0) throw new ArgumentException("Give the profile a name.");
                var id = J.S(args, "id");
                lock (libGate)
                {
                    var c = customs.FirstOrDefault(x => x.Id == id);
                    if (c == null) { c = new Custom { Id = NewId() }; customs.Add(c); }
                    c.Name = name;
                    c.Temp = Math.Max(MinTemp, Math.Min(MaxTemp, J.N(args, "temp")));
                    c.Time = Math.Max(MinTime, Math.Min(MaxTime, J.N(args, "time")));
                    c.Color = J.S(args, "color");
                    c.Light = J.S(args, "light");
                    c.Vapor = VaporArg(args);
                    if (c.Color.Length > 0) ParseColor(c.Color);
                    result = c.Id;
                }
                SaveLibrary();
                break;
            }
            case "makeMood":
            {
                // A mood made here: saved like any light, so it can go on the lantern, a profile or an extra profile.
                var name = J.S(args, "name").Trim();
                if (name.Length == 0) throw new ArgumentException("Give the mood a name.");
                var mode = J.S(args, "mode");
                if (Array.IndexOf(MoodModes, mode) < 0) throw new ArgumentException("No such mood.");
                var colors = J.A(args, "colors").Select(x => Convert.ToString(x)).Take(6).ToArray();
                var tempo = Math.Max(0.1, Math.Min(1, J.N(args, "tempo")));
                var reverse = J.B(args, "reverse");
                if (mode == "lava") { if (colors.Length == 0) throw new ArgumentException("Pick a colour."); foreach (var x in colors) ParseColor(x); }
                else Mood(false, mode, colors, tempo, reverse); // checks the colours
                var id = J.S(args, "id");
                lock (libGate)
                {
                    var p = presets.FirstOrDefault(x => x.Id == id && Made(x));
                    if (p == null) { p = new Preset { Id = NewId() }; presets.Add(p); }
                    p.Name = name; p.Mode = mode; p.Colors = string.Join(",", colors); p.Tempo = tempo; p.Reverse = reverse;
                    result = p.Id;
                }
                SaveLibrary();
                break;
            }
            case "saveAllLights":
            {
                // Keeps a copy of every mood on the connected device (the lantern and the four profiles) in one tap.
                var got = new List<Preset>();
                WithLink(l =>
                {
                    foreach (var t in new[] { "lantern", "0", "1", "2", "3" })
                    {
                        var blob = l.ReadAll(LightPath(t));
                        if (blob == null || blob.Length == 0 || SteadyColor(l.Proxy, blob) != null) continue;
                        var b64 = Convert.ToBase64String(blob);
                        if (got.Any(x => (l.Proxy ? x.Toad : x.Peach) == b64)) continue; // the same mood twice on the device
                        lock (libGate) if (presets.Any(x => (l.Proxy ? x.Toad : x.Peach) == b64)) continue; // already kept
                        var label = t == "lantern" ? "Lantern" : l.Text("/u/app/hc/" + t + "/name");
                        var p = new Preset { Id = NewId(), Name = (string.IsNullOrEmpty(label) ? "Profile " + (int.Parse(t) + 1) : label) + " mood" };
                        if (l.Proxy) p.Toad = b64; else p.Peach = b64;
                        got.Add(p);
                    }
                });
                lock (libGate) presets.AddRange(got);
                SaveLibrary();
                result = got.Count;
                break;
            }
            case "pinCustom":
            {
                // Pinned extra profiles sit on the tile next to the device's four, in the order the owner sets.
                var id = J.S(args, "id");
                lock (libGate)
                {
                    var c = customs.FirstOrDefault(x => x.Id == id);
                    if (c == null) throw new ArgumentException("That profile is gone.");
                    c.Pin = J.B(args, "on") ? customs.Max(x => x.Pin) + 1 : 0;
                    Renumber();
                }
                SaveLibrary();
                break;
            }
            case "movePin":
            {
                var id = J.S(args, "id");
                var dir = J.N(args, "dir") < 0 ? -1 : 1;
                lock (libGate)
                {
                    var pinned = customs.Where(x => x.Pin > 0).OrderBy(x => x.Pin).ToList();
                    var i = pinned.FindIndex(x => x.Id == id);
                    var j = i + dir;
                    if (i >= 0 && j >= 0 && j < pinned.Count) { var t = pinned[i].Pin; pinned[i].Pin = pinned[j].Pin; pinned[j].Pin = t; }
                }
                SaveLibrary();
                break;
            }
            case "deleteCustom":
            {
                var id = J.S(args, "id");
                lock (libGate) { customs.RemoveAll(c => c.Id == id); Renumber(); }
                SaveLibrary();
                break;
            }
            case "copyProfile":
            {
                // One of the device's four, kept on this PC as an extra profile (its light too).
                int i = (int)J.N(args, "index");
                if (i < 0 || i > 3) throw new ArgumentException("No such profile.");
                var c = new Custom { Id = NewId() };
                WithLink(l =>
                {
                    c.Name = l.Text("/u/app/hc/" + i + "/name");
                    var t = l.Num("/u/app/hc/" + i + "/temp", 10); c.Temp = t is double ? (double)t : 230;
                    var d = l.Num("/u/app/hc/" + i + "/time", 200); c.Time = d is double ? (double)d : 45;
                    var vp = Vapor(l.Num("/u/app/hc/" + i + "/intn", 256)); c.Vapor = vp is double ? (double)vp : -1;
                    var blob = l.ReadAll(LightPath(i.ToString()));
                    var color = SteadyColor(l.Proxy, blob);
                    if (color != null) c.Color = color;
                    else if (blob != null && blob.Length > 0)
                    {
                        var p = new Preset { Id = NewId(), Name = c.Name + " light" };
                        if (l.Proxy) p.Toad = Convert.ToBase64String(blob); else p.Peach = Convert.ToBase64String(blob);
                        lock (libGate) presets.Add(p);
                        c.Light = p.Id;
                    }
                });
                if (string.IsNullOrEmpty(c.Name)) c.Name = "Profile " + (i + 1);
                c.Name += " (copy)";
                lock (libGate) customs.Add(c);
                SaveLibrary();
                result = c.Id;
                break;
            }
            case "runQuick":
            {
                // The tile's quick heat: a one-off temperature and time, run as the temporary profile. Nothing is saved.
                var temp = Math.Max(204.4, Math.Min(340, J.N(args, "temp")));
                var time = Math.Max(15, Math.Min(120, J.N(args, "time")));
                WithLink(l =>
                {
                    var state = l.U8("/p/app/stat/id");
                    if (state is int && (int)state >= 7 && (int)state <= 9) throw new InvalidOperationException("It is already heating.");
                    l.Write("/p/app/thc/temp", l.Encode(temp, 10));
                    l.Write("/p/app/thc/time", l.Encode(time, 200));
                    RunVapor(l, VaporArg(args));
                    RunLight(l, null);
                    l.Write("/p/app/hcs", new byte[] { 0xFF }); // -1: the temporary one
                    l.Write("/p/app/mc", new byte[] { 7 });
                });
                lock (libGate) runningCustom = null;
                break;
            }
            case "runCustom":
            {
                // Like puffco.app: the temporary heat cycle, profile -1, start. The four on the device stay as they are.
                var id = J.S(args, "id");
                Custom c;
                lock (libGate) c = customs.FirstOrDefault(x => x.Id == id);
                if (c == null) throw new ArgumentException("That profile is gone.");
                WithLink(l =>
                {
                    var state = l.U8("/p/app/stat/id");
                    if (state is int && (int)state >= 7 && (int)state <= 9) throw new InvalidOperationException("It is already heating.");
                    l.Write("/p/app/thc/temp", l.Encode(c.Temp, 10));
                    l.Write("/p/app/thc/time", l.Encode(c.Time, 200));
                    RunVapor(l, c.Vapor);
                    RunLight(l, LightFor(l.Proxy, c.Color, c.Light));
                    l.Write("/p/app/hcs", new byte[] { 0xFF }); // -1: the temporary one
                    l.Write("/p/app/mc", new byte[] { 7 });
                });
                lock (libGate) runningCustom = c.Id;
                break;
            }
            default:
                return false;
        }
        Refresh();
        return true;
    }

    // Pins stay 1, 2, 3... (under libGate).
    void Renumber()
    {
        int n = 0;
        foreach (var c in customs.Where(x => x.Pin > 0).OrderBy(x => x.Pin).ToList()) c.Pin = ++n;
    }

    // The panel only writes the newer lamp programs (CBOR maps, first byte 0xa0-0xbf). Older firmware keeps a short
    // fixed-size colour instead; writing a program there would set nonsense, so it asks for a firmware update.
    void RequireCbor(Lorax l)
    {
        var b = l.Raw("/p/app/ltrn/colr", 1);
        if (b == null || b.Length > 0 && (b[0] & 0xE0) != 0xA0) // empty is fine: the old format is never empty
            throw new InvalidOperationException("Changing lights here needs newer firmware on this Puffco. Update it in Puffco's app.");
    }

    void WithLink(Action<Lorax> run)
    {
        lock (linkGate)
        {
            if (link == null) throw new InvalidOperationException("Your Puffco is not connected.");
            try { run(link); }
            catch (Lorax.LoraxError e)
            {
                if (e.Code == 122) throw new InvalidOperationException("That is too long to send to this model.");
                if (e.Code == 22) throw new InvalidOperationException("The device did not accept that value.");
                throw new InvalidOperationException("The device said no (error " + e.Code + ").");
            }
        }
    }
}
