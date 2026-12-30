using System;
using System.Collections.Generic;
using System.IO;
using System.Linq;
using System.Text;
using System.Threading;

// More of what the keyboard and the mouse can do, with the same requests Finalmouse's XPANEL site sends.
// Keyboard: 28 the screen's brightness, 34 what its USB socket gives it, 25 a profile's name, 29 live key reports,
//   30/31 SOCD on or off, 32/33 its two keys (read/set).
// Mouse: 13 signal, 36 link, 37 charging, 62 a profile's name (63, which profiles are in use, is in Centerpiece.cs).
// Everything here is read or changed only when the panel asks, and read back after a change.
partial class CenterpieceService
{
    int bright = -1, usb = -1; // as last read, -1 = not yet

    // No value: only reads. The answer goes to the slider, and so does the next state.
    object Brightness(object value)
    {
        int wanted = value == null ? -1 : (int)Math.Round(Convert.ToDouble(value, System.Globalization.CultureInfo.InvariantCulture));
        if (value != null && (wanted < 0 || wanted > 100)) throw new ArgumentException("Brightness goes from 0 to 100.");
        RunKeys(link =>
        {
            int now = ScreenBrightness(link, wanted);
            int power = value == null ? UsbPower(link) : usb;
            lock (gate) { bright = now; usb = power; }
            if (value != null && dimFrom >= 0) { dimFrom = -1; DimSave(); } // chosen by the person: dimming no longer puts the old one back
        });
        return J.O("bright", bright, "usb", usb);
    }

    static int ScreenBrightness(Link link, int value)
    {
        if (value >= 0) KeyAsk(link, 28, (byte)value);
        var now = KeyAsk(link, 28);
        if (now.Length < 1 || now[0] > 100) throw new IOException("The keyboard did not report its brightness.");
        if (value >= 0 && now[0] != value) throw new IOException("The keyboard did not take the new brightness.");
        return now[0];
    }

    // 0 too little for the screen, 1 screen off, 2 brightness held down, 3 and 4 good. Older firmware may not say: -1.
    static int UsbPower(Link link)
    {
        try { var p = KeyAsk(link, 34); return p.Length > 0 && p[0] <= 4 ? p[0] : -1; }
        catch (TimeoutException) { return -1; }
    }

    // ---------- Profile names ----------

    // Without control characters, and never cut in the middle of a letter.
    static string ShortName(string name, int bytes)
    {
        name = new string((name ?? "").Where(ch => !char.IsControl(ch)).ToArray()).Trim();
        while (Encoding.UTF8.GetByteCount(name) > bytes) name = name.Substring(0, name.Length - (name.Length > 1 && char.IsLowSurrogate(name[name.Length - 1]) ? 2 : 1)).Trim();
        if (name == "") throw new ArgumentException("Give the profile a name.");
        return name;
    }

    object RenameKeys(int profile, string name)
    {
        name = ShortName(name, 20);
        if (OtherApp()) throw new ArgumentException("Close Centerpiece Companion first (right-click its tray icon, Quit companion), so only one app changes the keyboard.");
        RunKeys(link =>
        {
            NameKeys(link, profile - 1, name);
            var t = ReadTables(link);
            t.Profiles = ReadProfiles(link);
            lock (gate) tuning = t;
        });
        lock (gate) return TuningView(tuning);
    }

    static void NameKeys(Link link, int profile, string name)
    {
        var names = ReadProfiles(link);
        if (profile < 0 || profile >= names.Length) throw new ArgumentException("The keyboard has no such profile.");
        Action<string> send = n =>
        {
            link.Drain();
            link.Keys(25, new[] { (byte)profile }.Concat(Encoding.UTF8.GetBytes(n)).ToArray());
            link.Wait(x => x[2] == 241 && (x[3] == 25 || x[3] == 24), 1800);
            Thread.Sleep(100);
        };
        send(name);
        var kept = ReadProfiles(link)[profile];
        if (kept == name) return;
        Log.Write("centerpiece: a profile name of " + name.Length + " letters came back " + (kept == names[profile] ? "unchanged" : string.Equals(kept, name, StringComparison.OrdinalIgnoreCase) ? "in other capitals" : "different, " + kept.Length + " letters"));
        if (names[profile] != "") send(names[profile]);
        throw new IOException("The keyboard kept \"" + kept + "\" instead of that name, so the old one was put back. Try a shorter one.");
    }

    object RenameMouse(string which, int profile, string name)
    {
        name = ShortName(name, 31);
        return WithMouse(which, m =>
        {
            if (!m.Slx) throw new ArgumentException("Only the Starlight X has profiles.");
            int spare;
            if (!(Profiles(m, out spare) ?? new object[0]).Any(p => (int)J.N(p, "index") == profile)) throw new ArgumentException("Choose one of the mouse's profiles.");
            MouseAsk(m, 62, new[] { (byte)profile }.Concat(Encoding.UTF8.GetBytes(name)).ToArray());
            Thread.Sleep(200);
            mouseNow = MouseView(m);
            if (!Profiles(m, out spare).Any(p => (int)J.N(p, "index") == profile && J.S(p, "name") == name)) throw new IOException("The dongle did not keep that name.");
            return mouseNow;
        });
    }

    // ---------- SOCD: what the keyboard does when two opposite keys are held ----------

    // Some games ban it, which the page says beside the switch. Only the person's own tap on that page changes it: it is not
    // part of game set-ups, custom buttons or rules.
    int[] socd; // on, then its two keys as physical key numbers (-1 = none); null = not read, or firmware older than 0.6.0

    static int[] ReadSocd(Link link)
    {
        try
        {
            var on = KeyAsk(link, 30); var pair = KeyAsk(link, 32);
            return on.Length < 1 || pair.Length < 2 ? null : new[] { on[0] == 1 ? 1 : 0, Array.IndexOf(Codes, pair[0] + 1), Array.IndexOf(Codes, pair[1] + 1) };
        }
        catch (TimeoutException) { return null; }
    }

    object SetSocd(object on, int[] keys)
    {
        if (OtherApp()) throw new ArgumentException("Close Centerpiece Companion first (right-click its tray icon, Quit companion), so only one app changes the keyboard.");
        RunKeys(link => { var now = WriteSocd(link, on == null ? (bool?)null : Convert.ToBoolean(on), keys); lock (gate) socd = now; });
        Changes.Bump();
        lock (gate) return tuning == null ? null : TuningView(tuning);
    }

    // keys: two physical key numbers, or none to clear them. Saved with 18, as XPANEL does.
    static int[] WriteSocd(Link link, bool? on, int[] keys)
    {
        if (keys != null && (keys.Length != 0 && keys.Length != 2 || keys.Any(k => k < 0 || k > 67) || keys.Distinct().Count() != keys.Length)) throw new ArgumentException("Choose two different keys.");
        var before = ReadSocd(link);
        if (before == null) throw new ArgumentException("This keyboard's firmware has no SOCD. Finalmouse's XPANEL site can update it.");
        if (keys != null) KeyAsk(link, 33, keys.Length == 0 ? new byte[] { 255, 255 } : keys.Select(k => (byte)(Codes[k] - 1)).ToArray());
        if (on != null) KeyAsk(link, 31, (byte)(on.Value ? 1 : 0));
        KeyAsk(link, 18);
        var now = ReadSocd(link);
        if (now == null || on != null && now[0] == 1 != on.Value || keys != null && !now.Skip(1).Where(k => k >= 0).SequenceEqual(keys)) throw new IOException("The keyboard did not take that change.");
        Log.Write("centerpiece: SOCD " + (now[0] == 1 ? "on" : "off"));
        return now;
    }

    // ---------- Undo for the key settings, from the copies ApplyKeys keeps ----------

    class KeysCopy { public DateTime At; public List<int[]> Edits; }

    // The newest copy of this profile that differs from how it is now. Undoing keeps a copy first, so undoing again puts it back.
    static KeysCopy KeysBefore(Tables now, string folder)
    {
        if (!Directory.Exists(folder)) return null;
        foreach (var file in Directory.GetFiles(folder, "keys-before-*.json").OrderByDescending(f => f, StringComparer.Ordinal))
            try
            {
                var copy = J.Parse(File.ReadAllText(file));
                var tables = J.A(copy, "tables").Select(t => ((object[])t).Select(Convert.ToInt32).ToArray()).ToArray();
                if ((int)J.N(copy, "profile") != now.Profile || tables.Length != 3 || tables.Any(t => t.Length != 68)) continue;
                var edits = new List<int[]>();
                for (int k = 0; k < 3; k++) for (int i = 0; i < 68; i++) if (tables[k][i] != now.T[k][i]) edits.Add(new[] { k, i, tables[k][i], now.T[k][i] });
                if (edits.Count == 0 || edits.Any(e => e[0] == 0 ? e[2] < 2 || e[2] > 39 : e[0] == 1 ? e[2] < 0 || e[2] > 1 : e[2] < 2 || e[2] > 10)) continue;
                return new KeysCopy { At = File.GetLastWriteTimeUtc(file), Edits = edits };
            }
            catch (Exception) { } // a damaged copy: the one before it
        return null;
    }

    object UndoKeys()
    {
        ChangeKeys((link, now) =>
        {
            var copy = KeysBefore(now, dir);
            if (copy == null) throw new ArgumentException("There are no earlier key settings to put back.");
            return copy.Edits;
        });
        lock (gate) return TuningView(tuning);
    }

    // ---------- Keys as they are pressed, while the actuation page asks ----------

    // Only for that page: nothing is kept, sent on or logged, and the reading ends two seconds after the page stops asking.
    readonly object watchGate = new object();
    readonly HashSet<int> watchDown = new HashSet<int>(); // pressed since the last answer
    Thread watcher; DateTime watchAsked;
    // Keys on their way, by physical key: each stays until the panel has seen it let go, as a tap is over before it asks again.
    readonly Dictionary<int, WatchedKey> watchNow = new Dictionary<int, WatchedKey>();
    class WatchedKey { public int Depth, Deepest; public bool Held, Up; public DateTime At; }

    object WatchKeys()
    {
        if (!Hid.Present(KeysId)) throw new ArgumentException("The Centerpiece keyboard is not plugged in.");
        lock (watchGate)
        {
            watchAsked = DateTime.UtcNow;
            if (watcher == null) { watchDown.Clear(); watchNow.Clear(); watcher = new Thread(WatchLoop) { IsBackground = true, Name = "centerpiece key depth" }; watcher.Start(); }
            return WatchAnswer(DateTime.UtcNow);
        }
    }

    // keys: [physical key, depth in mm, deepest in mm, 1 when it was let go]
    object WatchAnswer(DateTime now)
    {
        // Its last report can be missed; a key that is not held and says nothing for half a second is up
        foreach (var k in watchNow.Values) if (!k.Held && (now - k.At).TotalMilliseconds > 500) k.Up = true;
        var answer = J.O("pressed", watchDown.ToArray(), "keys", watchNow.Select(k => (object)new object[] { k.Key, k.Value.Up ? 0 : k.Value.Depth / 10.0, k.Value.Deepest / 10.0, k.Value.Up ? 1 : 0 }).ToArray());
        watchDown.Clear();
        foreach (var k in watchNow.Where(x => x.Value.Up).Select(x => x.Key).ToList()) watchNow.Remove(k);
        return answer;
    }

    void WatchLoop()
    {
        try
        {
            using (var link = Link.Open(KeysId, 3, 4))
            {
                if (link == null) return;
                var asked = DateTime.MinValue;
                while (true)
                {
                    lock (watchGate) if ((DateTime.UtcNow - watchAsked).TotalSeconds > 2) return;
                    if ((DateTime.UtcNow - asked).TotalMilliseconds >= 2500) { link.Keys(29, new byte[0]); asked = DateTime.UtcNow; }
                    var r = link.Wait(IsKeyReport, 300);
                    if (r != null) lock (watchGate) WatchReport(r);
                }
            }
        }
        catch (Exception e) { Log.Write("centerpiece: key depth: " + e.Message); }
        finally { lock (watchGate) { watcher = null; watchNow.Clear(); watchDown.Clear(); } }
    }

    void WatchReport(byte[] r)
    {
        int key = Array.IndexOf(Codes, (int)r[3]);
        if (key < 0) return;
        bool down = r[4] != 0, moving = r[1] == 8;
        WatchedKey k;
        if (down || moving && r[5] > 0)
        {
            if (!watchNow.TryGetValue(key, out k) || k.Up) watchNow[key] = k = new WatchedKey();
            if (down && !k.Held) watchDown.Add(key); // the depth starts to come before it counts as pressed
            k.Held = down; k.At = DateTime.UtcNow;
            if (moving) { k.Depth = r[5]; k.Deepest = Math.Max(k.Deepest, k.Depth); }
        }
        else if (watchNow.TryGetValue(key, out k)) { k.Up = true; k.Held = false; }
    }

    // ---------- The mouse ----------

    // One signed byte of signal strength, in XPANEL's own steps.
    static string Signal(int? raw)
    {
        if (raw == null || raw == 0) return null;
        int v = Math.Abs((int)(sbyte)raw.Value);
        return v < 40 ? "Excellent" : v < 50 ? "Good" : v < 65 ? "Fair" : "Poor";
    }
}
