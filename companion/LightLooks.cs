using System;
using System.Collections.Generic;
using System.IO;
using System.Linq;
using System.Threading;
using System.Threading.Tasks;

// ---------- Lights: a sleep timer, saved looks, and a light lent to something for a while ----------
// The timer runs here, so it needs this PC on; nothing is written to the lights beforehand. Saved looks are kept in
// data\light-looks.json. A lent light (a call, a Puffco session) shows one colour and then goes back to how it was.

// A small list kept in a file. A read that fails is tried again and then refused, so nothing is saved over a list that was not
// seen; a damaged file is put aside as .broken before starting afresh.
static class KeptList
{
    public static object[] Read(string file)
    {
        string text = null;
        for (int tries = 1; text == null; tries++)
        {
            if (!File.Exists(file)) return new object[0];
            try { text = File.ReadAllText(file); }
            catch (FileNotFoundException) { return new object[0]; }
            catch (Exception e)
            {
                if (!(e is IOException) && !(e is UnauthorizedAccessException)) throw;
                if (tries == 4) { Log.Write(Path.GetFileName(file) + ": " + e.Message); throw new InvalidOperationException("The saved list could not be read just now, so nothing was changed. Try again."); }
                Thread.Sleep(60 * tries);
            }
        }
        object[] list = null;
        try { list = J.Parse(text) as object[]; } catch (Exception) { }
        if (list != null) return list;
        Log.Write(Path.GetFileName(file) + " was damaged; kept as .broken");
        if (File.Exists(file + ".broken")) File.Delete(file + ".broken");
        File.Move(file, file + ".broken");
        return new object[0];
    }

    public static void Write(string file, object[] list)
    {
        File.WriteAllText(file + ".new", J.Text(list));
        if (File.Exists(file)) File.Replace(file + ".new", file, null); else File.Move(file + ".new", file);
    }
}

// Lights lent for a while, and how each was before. Kept in a file from before the colour shows until the light is really
// back, so neither a restart nor a light that does not answer leaves it in the lent colour.
class LentLights
{
    class Rec { public string Id, For; public object Look; public DateTime Until; public bool Ending; public int Tries; public Timer Next; }
    static int[] Again = { 5, 15, 60, 300 }; // seconds before each new try, after one that failed
    static int Wait = 30, First = 5;          // while the light cannot be reached yet; after this app starts
    readonly string file;
    readonly Func<string, object, bool> back; // puts one back: true when done, false when it cannot be reached yet; throws when it failed
    readonly bool own;                        // the light goes back by itself at the end (Nanoleaf's colour for a while)
    readonly object one = new object();
    Dictionary<string, Rec> recs;             // null: the file has not been read yet

    public LentLights(string file, bool own, Func<string, object, bool> back) { this.file = file; this.own = own; this.back = back; }

    static readonly DateTime epoch = new DateTime(1970, 1, 1);
    void Load()
    {
        if (recs != null) return;
        var list = KeptList.Read(file);
        recs = new Dictionary<string, Rec>();
        foreach (var x in list) if (J.S(x, "id") != "") recs[J.S(x, "id")] = new Rec { Id = J.S(x, "id"), For = J.S(x, "for"), Look = J.Get(x, "look"), Until = epoch.AddMilliseconds(J.N(x, "until")), Ending = true };
    }
    void Save()
    {
        KeptList.Write(file, recs.Values.Select(r => (object)J.O("id", r.Id, "for", r.For, "look", r.Look, "until", Math.Round((r.Until - epoch).TotalMilliseconds))).ToArray());
    }
    void After(Rec r, double seconds)
    {
        if (r.Next != null) r.Next.Dispose();
        r.Next = new Timer(_ =>
        {
            try { lock (one) { Rec now; if (recs.TryGetValue(r.Id, out now) && now == r && (r.Ending || DateTime.UtcNow >= r.Until)) { r.Ending = true; Try(r); } } }
            catch (Exception e) { Log.Write("lent light: " + e.Message); }
        }, null, (long)(seconds * 1000), Timeout.Infinite);
    }
    void Drop(Rec r) { if (r.Next != null) r.Next.Dispose(); recs.Remove(r.Id); Save(); }

    // Under one. True when the light is back.
    bool Try(Rec r)
    {
        if (own && DateTime.UtcNow >= r.Until) { Drop(r); return true; } // it has let go by itself
        bool done;
        try { done = back(r.Id, r.Look); }
        catch (Exception e)
        {
            Log.Write("lent light: not put back yet: " + e.Message);
            if (r.Tries < Again.Length) After(r, Again[r.Tries++]); // then left in the file for the next start, or the next time it is asked
            return false;
        }
        if (done) Drop(r); else After(r, Wait);
        return done;
    }

    // After a start: lights the last run left lent go back as they were.
    public void Begin()
    {
        if (!File.Exists(file)) return;
        new Thread(() =>
        {
            try { Thread.Sleep(First * 1000); lock (one) { Load(); foreach (var r in recs.Values.Where(x => x.Ending).ToArray()) Try(r); } }
            catch (Exception e) { Log.Write("lent light: " + e.Message); }
        }) { IsBackground = true, Name = "lent-lights" }.Start();
    }

    // id: the light; named: what the panel calls it. now() is only asked when it is not lent already, so the lent colour is
    // never taken for how it was.
    public void Lend(string id, string named, int seconds, Func<object> now, Action show)
    {
        lock (one)
        {
            Load();
            Rec r;
            if (recs.TryGetValue(id, out r) && own && DateTime.UtcNow >= r.Until.AddSeconds(5)) { Drop(r); r = null; }
            bool fresh = r == null;
            if (fresh) recs[id] = r = new Rec { Id = id, Look = now() };
            r.For = named; r.Ending = false; r.Tries = 0; r.Until = DateTime.UtcNow.AddSeconds(seconds);
            Save(); // before it changes
            try { show(); }
            catch (Exception) { if (fresh) { r.Ending = true; After(r, Again[0]); } else After(r, seconds); throw; } // it may have changed all the same
            After(r, seconds + (own ? 6 : 0));
        }
    }

    // True when none of these is lent any more.
    public bool End(Func<string, string, bool> which)
    {
        lock (one)
        {
            Load();
            bool all = true;
            foreach (var r in recs.Values.Where(x => which(x.Id, x.For)).ToArray()) { r.Ending = true; r.Tries = 0; all &= Try(r); }
            return all;
        }
    }
}

partial class LightService
{
    // ----- Sleep timer: off after so many minutes, dimmed over the last one -----
    static int SleepFade = 60; // seconds
    const int SleepSteps = 10;
    DateTime sleepAt = DateTime.MinValue;
    bool sleepHouse;            // Home Assistant's lights too
    ManualResetEvent sleepStop; // null: no timer
    readonly object sleepGate = new object();

    // Asked with every reading, so the first one also puts back lights the last run left lent.
    int lentBegun;
    object SleepState() { if (Interlocked.Exchange(ref lentBegun, 1) == 0) Lent.Begin(); lock (sleepGate) return sleepStop == null ? null : J.O("at", Math.Round((sleepAt - new DateTime(1970, 1, 1)).TotalMilliseconds), "house", sleepHouse); }

    void Sleep(double minutes, bool house, string[] leave)
    {
        SleepCancel();
        var stop = new ManualResetEvent(false);
        DateTime at;
        lock (sleepGate) { sleepAt = at = DateTime.UtcNow.AddMinutes(Math.Max(1, Math.Min(240, minutes))); sleepHouse = house; sleepStop = stop; }
        new Thread(() =>
        {
            try { SleepRun(at, house, leave, stop); }
            catch (Exception e) { Log.Write("lights: sleep timer: " + e.Message); }
            finally { lock (sleepGate) if (sleepStop == stop) sleepStop = null; Refresh(); }
        }) { IsBackground = true, Name = "lights-sleep" }.Start();
        Log.Write("lights: off in " + minutes + " minutes");
        Refresh();
    }

    void SleepCancel() { lock (sleepGate) { if (sleepStop != null) sleepStop.Set(); sleepStop = null; } Refresh(); }

    // One light being dimmed: how it was, and what it was last set to. Somebody changing it by hand leaves it alone from then on.
    class Fading { public string Name; public object Look; public double Start, Last; public bool Left; }

    void SleepRun(DateTime at, bool house, string[] leave, ManualResetEvent stop)
    {
        // Looked at every few seconds, not one long wait, so a PC that was asleep notices the time that has passed.
        var dim = at.AddSeconds(-SleepFade);
        while (DateTime.UtcNow < dim) if (stop.WaitOne(TimeSpan.FromSeconds(Math.Max(0.05, Math.Min(5, (dim - DateTime.UtcNow).TotalSeconds))))) return;
        if (DateTime.UtcNow > at.AddMinutes(5)) { Log.Write("lights: the sleep timer ran out while this PC was asleep, so nothing was turned off"); return; }
        var hass = HassService.Instance;
        var rooms = new object[0];
        if (house && hass != null) try { rooms = hass.FadeOut(leave, SleepFade); } catch (Exception e) { Log.Write("lights: sleep timer: " + e.Message); }
        var lights = LooksNow(null).Where(l => J.B(l, "on")).Select(l => new Fading { Name = J.S(l, "name"), Look = l, Start = J.N(l, "brightness"), Last = J.N(l, "brightness") }).ToArray();
        for (int step = 1; step <= SleepSteps; step++)
        {
            int n = step;
            Together(lights, l =>
            {
                if (n > 1 && ByHand(l)) { l.Left = true; return; }
                l.Last = Math.Max(1, Math.Round(l.Start * (SleepSteps + 1 - n) / (SleepSteps + 1)));
                SetLight(l.Look, true, l.Last);
            });
            if (!stop.WaitOne(SleepFade * 1000 / SleepSteps)) continue;
            // Cancelled while dimming: back as they were
            Together(lights, l => { if (!ByHand(l)) SetLight(l.Look, true, l.Start); });
            if (rooms.Length > 0) hass.WearLooks(rooms);
            return;
        }
        Together(lights, l => { if (ByHand(l)) l.Left = true; else SetLight(l.Look, false, 0); });
        Log.Write("lights: sleep timer done, " + lights.Count(l => !l.Left) + " turned off, " + lights.Count(l => l.Left) + " left alone");
    }

    bool ByHand(Fading l) { var now = LookOf(l.Look); return !J.B(now, "on") || Math.Abs(J.N(now, "brightness") - l.Last) > 3; }

    static void Together(Fading[] lights, Action<Fading> run)
    {
        Task.WaitAll(lights.Where(l => !l.Left).Select(l => Task.Run(() => { try { run(l); } catch (Exception e) { l.Left = true; Log.Write("lights: " + l.Name + ": " + e.Message); } })).ToArray());
    }

    // ----- How a light is now, and putting it back -----
    // A look: { id, name, on, brightness, mode, hue, saturation, ct, scene }. mode is the light's own word: "effect" (a scene), "hs" or "ct".

    // Every light that answers and does not need Nanoleaf Desktop's window. ids: only these (null: all).
    object[] LooksNow(string[] ids)
    {
        var skip = coveredIds;
        var refs = Saved.Where(s => !skip.Contains(J.S(s, "id"))).Select(s => (object)J.O("id", J.S(s, "id"), "name", J.S(s, "name")))
            .Concat(Reachable(Mine()).Select(d => (object)J.O("id", "nl:" + J.S(d, "serial"), "name", J.S(d, "name"))))
            .Concat(StripByUsb ? new object[] { J.O("id", Usb, "name", StripDevice() == null ? "Lightstrip" : J.S(StripDevice(), "name")) } : new object[0])
            .Where(r => ids == null || ids.Contains(J.S(r, "id"))).ToArray();
        return refs.Select(r => Task.Run(() => { try { return LookOf(r); } catch (Exception) { return null; } })).ToArray().Select(t => t.Result).Where(l => l != null).ToArray();
    }

    // Throws when the light does not answer.
    object LookOf(object light)
    {
        string id = J.S(light, "id"), name = J.S(light, "name");
        if (id == Usb)
        {
            byte[] on = Strip(0x06), level = on == null ? null : Strip(0x08);
            if (level == null) throw new InvalidOperationException("not answering");
            return J.O("id", id, "name", name, "on", on[0] == 1, "brightness", Math.Round(level[0] / 2.55), "mode", "", "scene", "");
        }
        if (id.StartsWith("nl:"))
        {
            var f = J.A(One("get_light_state", "devices", J.O("device", id.Substring(3)), 15000), "fixtures").FirstOrDefault();
            if (f == null) throw new InvalidOperationException("not answering");
            return J.O("id", id, "name", name, "on", J.B(f, "power"), "brightness", J.N(f, "brightness"), "mode", J.S(f, "colorMode"), "hue", J.N(f, "hue"), "saturation", J.N(f, "saturation"), "ct", J.N(f, "colourTemperature"), "scene", J.S(f, "scene"));
        }
        var x = J.Parse(Web.Send("GET", Base(SavedLight(id)), null, "application/json", null, 2500));
        return J.O("id", id, "name", name, "on", J.B(x, "state.on.value"), "brightness", J.N(x, "state.brightness.value"), "mode", J.S(x, "state.colorMode"),
            "hue", J.N(x, "state.hue.value"), "saturation", J.N(x, "state.sat.value"), "ct", J.N(x, "state.ct.value"), "scene", J.S(x, "effects.select"));
    }

    object SavedLight(string id)
    {
        var d = Saved.FirstOrDefault(s => J.S(s, "id") == id);
        if (d == null) throw new InvalidOperationException("no longer here");
        return d;
    }

    void SetLight(object light, bool on, double brightness)
    {
        var id = J.S(light, "id");
        if (id == Usb) { Strip(0x07, (byte)(on ? 1 : 0)); if (on) Strip(0x09, (byte)Math.Round(brightness * 2.55)); return; }
        if (id.StartsWith("nl:"))
        {
            var state = J.O("device", id.Substring(3), "power", on);
            if (on) state["brightness"] = brightness;
            NanoleafApp.Check(NanoleafApp.Call("set_light_state", J.O("states", new object[] { state }), 15000));
            return;
        }
        State(SavedLight(id), on ? J.O("on", J.O("value", true), "brightness", J.O("value", (int)brightness)) : J.O("on", J.O("value", false)));
    }

    // Its scene or colour, then brightness and on or off. A light that was off is only switched off.
    void Wear(object look)
    {
        if (J.S(look, "id") == Usb && StripByDesk()) look = With(look, "id", "nl:" + J.S(StripDevice(), "serial"));
        string id = J.S(look, "id"), mode = J.S(look, "mode"), scene = J.S(look, "scene");
        if (!J.B(look, "on") || id == Usb) { SetLight(look, J.B(look, "on"), J.N(look, "brightness")); return; }
        if (id.StartsWith("nl:"))
        {
            PutBack(id.Substring(3), J.O("power", true, "brightness", J.N(look, "brightness"), "colorMode", mode, "scene", scene, "hue", J.N(look, "hue"), "saturation", J.N(look, "saturation"), "colourTemperature", J.N(look, "ct")));
            return;
        }
        var d = SavedLight(id);
        if (mode == "effect" && scene != "" && !scene.StartsWith("*")) Web.Send("PUT", Base(d) + "effects", J.Text(J.O("select", scene)));
        else if (mode == "ct" && J.N(look, "ct") > 0) State(d, J.O("ct", J.O("value", (int)J.N(look, "ct"))));
        else if (mode == "hs") State(d, J.O("hue", J.O("value", (int)J.N(look, "hue")), "sat", J.O("value", (int)J.N(look, "saturation"))));
        SetLight(look, true, J.N(look, "brightness"));
    }

    // ----- Groups of lights made here, such as the ceiling lights of one room -----
    // Used like a room: "group:1a2b3c4d" is an id every light action takes. data\light-groups.json.
    const int MostGroups = 30;
    static readonly string groupsFile = Path.Combine(Store.Dir, "light-groups.json");
    readonly object groupsGate = new object();
    object[] groupsKept;

    object[] Groups() { lock (groupsGate) return groupsKept ?? (groupsKept = KeptList.Read(groupsFile)); } // throws when it cannot be read, so nothing is saved over it
    object[] GroupsNow() { try { return Groups(); } catch (Exception) { return new object[0]; } }
    void SaveGroups(object[] list) { lock (groupsGate) { KeptList.Write(groupsFile, list); groupsKept = list; } }

    // A light can be reached over Wi-Fi or through Nanoleaf (a different id for the same light), so its serial number counts too.
    bool Grouped(string id, object light)
    {
        if (!id.StartsWith("group:")) return false;
        var group = GroupsNow().FirstOrDefault(g => J.S(g, "id") == id);
        if (group == null) return false;
        var ids = J.A(group, "lights");
        var serial = J.S(light, "serial");
        var strip = StripDevice(); // over USB it has another id
        if (strip != null && (J.S(light, "id") == Usb || serial == J.S(strip, "serial")) && (ids.Contains(Usb) || ids.Contains("nl:" + J.S(strip, "serial")))) return true;
        return ids.Contains(J.S(light, "id")) || serial != "" && (ids.Contains("nl:" + serial) || Saved.Any(s => J.S(s, "serial") == serial && ids.Contains(J.S(s, "id"))));
    }

    object[] GroupStates(object[] lights)
    {
        return GroupsNow().Select(g =>
        {
            var id = J.S(g, "id");
            var mine = lights.Where(l => Grouped(id, l)).ToArray();
            var state = (Dictionary<string, object>)Room(id, J.S(g, "name"), mine.Length > 0 ? mine : new object[] { J.O("offline", true, "problem", "Its lights are no longer here") });
            state["lights"] = mine.Select(l => J.S(l, "id")).ToArray();
            return (object)state;
        }).ToArray();
    }

    object GroupSave(string id, string name, string[] lights)
    {
        name = name.Trim(); if (name.Length > 40) name = name.Substring(0, 40);
        if (name == "") throw new ArgumentException("Give the group a name first.");
        if (lights.Length == 0) throw new ArgumentException("Choose at least one light.");
        var all = Groups();
        if (id == "" && all.Length >= MostGroups) throw new InvalidOperationException("There are " + MostGroups + " groups already. Delete one first.");
        if (id == "") id = "group:" + Guid.NewGuid().ToString("N").Substring(0, 8);
        else if (!all.Any(g => J.S(g, "id") == id)) throw new ArgumentException("That group of lights has been deleted.");
        if (all.Any(g => J.S(g, "id") != id && J.S(g, "name").Equals(name, StringComparison.OrdinalIgnoreCase))) throw new ArgumentException("There is already a group called " + name + ".");
        SaveGroups(all.Where(g => J.S(g, "id") != id).Concat(new object[] { J.O("id", id, "name", name, "lights", lights) }).OrderBy(g => J.S(g, "name"), StringComparer.CurrentCultureIgnoreCase).ToArray());
        return J.O("id", id);
    }

    // ----- Saved looks -----
    const int MostLooks = 20;
    static readonly string looksFile = Path.Combine(Store.Dir, "light-looks.json");
    readonly object looksGate = new object();
    object[] looksKept;

    object[] Looks()
    {
        lock (looksGate)
        {
            return looksKept ?? (looksKept = KeptList.Read(looksFile)); // throws when it cannot be read, so nothing is saved over it
        }
    }

    void SaveLooks(object[] list)
    {
        lock (looksGate)
        {
            KeptList.Write(looksFile, list);
            looksKept = list;
        }
        Refresh();
    }

    object[] LookNames()
    {
        object[] looks;
        try { looks = Looks(); } catch (Exception) { return new object[0]; } // the lights still show; looked at again with the next reading
        return looks.Select(l => (object)J.O("id", J.S(l, "id"), "name", J.S(l, "name"), "lights", J.A(l, "lights").Length)).ToArray();
    }

    // ids: lights of this service, and Home Assistant's as "hass:light.x". The same name again replaces the old one.
    object LookSave(string name, string[] ids)
    {
        name = name.Trim(); if (name.Length > 40) name = name.Substring(0, 40);
        if (name == "") throw new ArgumentException("Give it a name first.");
        Func<object, bool> same = l => J.S(l, "name").Equals(name, StringComparison.OrdinalIgnoreCase);
        var others = Looks().Where(l => !same(l)).ToArray();
        if (others.Length >= MostLooks) throw new InvalidOperationException("There are " + MostLooks + " looks already. Delete one first.");
        var hass = HassService.Instance;
        var lights = LooksNow(ids).Concat(hass == null ? new object[0] : hass.LooksNow(ids.Where(i => i.StartsWith("hass:")).Select(i => i.Substring(5)).ToArray())).ToArray();
        if (lights.Length == 0) throw new InvalidOperationException("None of those lights is answering, so nothing was saved.");
        var old = Looks().FirstOrDefault(same);
        var id = old == null ? Guid.NewGuid().ToString("N").Substring(0, 8) : J.S(old, "id"); // a button that uses it keeps working
        SaveLooks(others.Concat(new object[] { J.O("id", id, "name", name, "lights", lights) }).OrderBy(l => J.S(l, "name"), StringComparer.CurrentCultureIgnoreCase).ToArray());
        return J.O("id", id, "saved", lights.Length, "missing", ids.Distinct().Count() - lights.Length);
    }

    // Puts every light back as saved, all at once. Those that could not be are named; the rest still change.
    object LookWear(string id)
    {
        var look = Looks().FirstOrDefault(l => J.S(l, "id") == id);
        if (look == null) throw new ArgumentException("That look has been deleted.");
        var lights = J.A(look, "lights");
        var failed = lights.Where(l => !J.S(l, "id").StartsWith("hass:")).Select(l => Task.Run(() =>
        {
            try
            {
                var light = J.S(l, "id");
                if (light.StartsWith("nl:") && Reachable(appDevices.Where(d => "nl:" + J.S(d, "serial") == light).ToArray()).Length == 0) return J.S(l, "name") + " is not answering";
                Wear(l);
                return "";
            }
            catch (Exception) { return J.S(l, "name") + (J.S(l, "mode") == "effect" ? ": the scene " + J.S(l, "scene") + " did not play" : " did not change"); }
        })).ToArray().Select(t => t.Result).Where(f => f != "").ToList();
        var rooms = lights.Where(l => J.S(l, "id").StartsWith("hass:")).ToArray();
        if (rooms.Length > 0) failed.AddRange(HassService.Instance == null ? new[] { "Home Assistant is not connected" } : HassService.Instance.WearLooks(rooms));
        Log.Write("lights: a saved look, " + lights.Length + " lights, " + failed.Count + " problems");
        return failed.Count == 0 ? null : J.O("failed", failed.ToArray());
    }

    // ----- A light lent for a while: one colour, then back to how it was -----
    LentLights lentKept;
    LentLights Lent { get { lock (looksGate) return lentKept ?? (lentKept = new LentLights(Path.Combine(Store.Dir, "light-lent.json"), true, LentBack)); } }

    bool LentBack(string serial, object look)
    {
        var d = appDevices.FirstOrDefault(x => J.S(x, "serial") == serial);
        if (!appRunning || d == null || Unanswering(serial)) return false;
        if (J.B(mirror, "running")) return true; // it follows the screen now, and is not taken from it
        if (J.B(look, "on") && !J.B(LookOf(look), "on")) return true; // switched off by hand meanwhile
        Wear(look);
        return true;
    }

    // Nanoleaf's own "colour for a while" is used, so the light lets go by itself even if this PC stops.
    object Lend(string id, string color, int seconds)
    {
        if (J.B(mirror, "running")) return J.O("skipped", "mirror"); // the lights are following the screen
        // The light's own last answer decides, not Controllable: that also says no for two minutes after any extra reading
        // (layout, power) failed, which happens to lights that work.
        var d = DevicesFor(id).FirstOrDefault(x => !Unanswering(J.S(x, "serial")) && !IsUi(x));
        if (d == null && DevicesFor(id).Any(IsUi)) return J.O("skipped", "window"); // only Nanoleaf Desktop's window can change it: left alone
        if (d == null) throw new InvalidOperationException(appRunning ? "That light is not answering in Nanoleaf Desktop." : "Open Nanoleaf Desktop on this PC first.");
        seconds = Math.Max(1, Math.Min(3600, seconds));
        var serial = J.S(d, "serial");
        Lent.Lend(serial, id, seconds, () => LookOf(J.O("id", "nl:" + serial, "name", J.S(d, "name"))),
            () => NanoleafApp.Check(NanoleafApp.Call("show_temporary_colour", J.O("requests", new object[] { J.O("device", serial, "colours", new object[] { Hsv(color) }, "seconds", seconds) }), 20000)));
        return null;
    }

    // Null when it is back as it was; { waiting: true } when it did not answer and is tried again.
    object LendEnd(string id)
    {
        var serials = DevicesFor(id).Select(d => J.S(d, "serial")).ToArray();
        return Lent.End((serial, named) => named == id || serials.Contains(serial)) ? null : J.O("waiting", true);
    }

    static readonly HashSet<string> lookActions = new HashSet<string> { "sleep", "sleepCancel", "lookSave", "look", "lookDelete", "lend", "lendEnd", "groupSave", "groupDelete" };
    object LooksDo(string action, object a)
    {
        switch (action)
        {
            case "sleep": Sleep(J.N(a, "minutes"), J.B(a, "house"), J.A(a, "leave").Select(x => x as string ?? "").ToArray()); return SleepState();
            case "sleepCancel": SleepCancel(); return null;
            case "lookSave": return LookSave(J.S(a, "name"), J.A(a, "ids").Select(x => x as string ?? "").ToArray());
            case "look": return LookWear(J.S(a, "id"));
            case "lookDelete": SaveLooks(Looks().Where(l => J.S(l, "id") != J.S(a, "id")).ToArray()); return null;
            case "groupSave": return GroupSave(J.S(a, "id"), J.S(a, "name"), J.A(a, "lights").Select(x => x as string ?? "").Where(x => x != "").Distinct().ToArray());
            case "groupDelete": SaveGroups(Groups().Where(g => J.S(g, "id") != J.S(a, "id")).ToArray()); return null;
            case "lend": return Lend(J.S(a, "id"), J.S(a, "color"), (int)J.N(a, "seconds"));
            default: return LendEnd(J.S(a, "id"));
        }
    }
}
