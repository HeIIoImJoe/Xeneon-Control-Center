using System;
using System.Collections.Generic;
using System.IO;
using System.Linq;
using System.Threading;

// The Starlight X dongle's light in the owner's own colour for each fifth of the battery (rules in CenterpieceMouseLedRule.cs).
// Kept per mouse profile, as the dongle keeps its light per profile. While it is on, the battery and the light are read
// every two minutes and the light is only written when the level moves to another fifth.
partial class CenterpieceService
{
    class LedLevels { public bool On; public int[] Colors = (int[])MouseLedRule.Default.Clone(); public int Applied = -1, Band = -1; public bool Pending; }

    static readonly string ledFile = Path.Combine(dir, "mouse-led.json");
    const int LedEvery = 120000, LedRetry = 15000;
    static readonly Dictionary<int, LedLevels> ledLevels = new Dictionary<int, LedLevels>(); // by mouse profile; used under the device lock
    Timer ledTimer;

    void LedInit()
    {
        try
        {
            var saved = File.Exists(ledFile) ? J.Parse(File.ReadAllText(ledFile)) as Dictionary<string, object> : null;
            foreach (var p in saved ?? new Dictionary<string, object>())
            {
                int profile;
                var colors = J.A(p.Value, "colors");
                if (!int.TryParse(p.Key, out profile) || colors.Length != MouseLedRule.Bands) continue;
                ledLevels[profile] = new LedLevels { On = J.B(p.Value, "on"), Applied = J.Get(p.Value, "applied") == null ? -1 : (int)J.N(p.Value, "applied"), Colors = colors.Select(c => Convert.ToInt32(c) & 0xFFFFFF).ToArray() };
            }
        }
        catch (Exception e) { Log.Write("centerpiece: mouse light settings: " + e.Message); }
        ledTimer = new Timer(_ => LedTick(), null, ledLevels.Values.Any(l => l.On) ? LedRetry : Timeout.Infinite, Timeout.Infinite);
    }

    void LedSave()
    {
        try
        {
            Directory.CreateDirectory(dir);
            File.WriteAllText(ledFile, J.Text(ledLevels.ToDictionary(l => l.Key.ToString(), l => (object)J.O("on", l.Value.On, "colors", l.Value.Colors, "applied", l.Value.Applied))));
        }
        catch (Exception e) { Log.Write("centerpiece: mouse light settings not saved: " + e.Message); }
    }

    void LedSchedule()
    {
        bool on = ledLevels.Values.Any(l => l.On);
        ledTimer.Change(!on ? Timeout.Infinite : ledLevels.Values.Any(l => l.On && l.Pending) ? LedRetry : LedEvery, Timeout.Infinite);
    }

    void LedTick()
    {
        // A skin upload can hold the devices for minutes: leave it alone and look again later.
        if (!Monitor.TryEnter(device)) { try { ledTimer.Change(LedRetry, Timeout.Infinite); } catch (ObjectDisposedException) { } return; }
        try
        {
            if (slx.Any(Hid.Present)) WithMouse("slx", m => { LedApply(m); return 0; });
        }
        catch (ArgumentException) { } // asleep or unplugged: next time
        catch (Exception e) { Log.Write("centerpiece: mouse light: " + e.Message); }
        finally { LedSchedule(); Monitor.Exit(device); }
    }

    // Puts the right colour on the active profile's light, if it isn't there already.
    void LedApply(Mouse m)
    {
        var d = LedRaw(m);
        LedLevels l;
        if (d == null || !ledLevels.TryGetValue(d[0], out l) || !l.On) return;
        var battery = MouseAsk(m, 38);
        if (battery == null || battery.Length < 1 || battery[0] == 0 || battery[0] > 100) return; // asleep
        var charging = MouseAsk(m, 37);
        int band = MouseLedRule.Band(battery[0], l.Band, charging != null && charging.Length > 0 && charging[0] == 1);
        int wanted = l.Colors[band], color = d[3] << 16 | d[4] << 8 | d[5];
        switch (MouseLedRule.Decide(d[1], color, l.Applied, wanted))
        {
            case MouseLedRule.Act.GiveUp:
                l.On = false; l.Pending = false; l.Applied = -1; l.Band = -1;
                LedSave();
                Log.Write("centerpiece: the mouse light was changed elsewhere, so its level colours are off");
                return;
            case MouseLedRule.Act.Write:
                d[1] = 2; d[3] = (byte)(wanted >> 16); d[4] = (byte)(wanted >> 8); d[5] = (byte)wanted;
                bool took = false;
                for (int i = 0; i < 3 && !took; i++)
                {
                    MouseAsk(m, 61, d);
                    Thread.Sleep(200);
                    var now = LedRaw(m);
                    took = now != null && now.SequenceEqual(d);
                }
                l.Pending = !took; // a sleeping mouse keeps its old light: tried again until it wakes
                if (!took) return;
                Log.Write("centerpiece: mouse light set for " + battery[0] + "% battery");
                break;
        }
        l.Pending = false; l.Band = band;
        if (l.Applied != wanted) { l.Applied = wanted; LedSave(); }
    }

    // The panel's switch and colours for the active profile.
    object MouseLevels(bool on, object[] colors)
    {
        if (colors.Length != MouseLedRule.Bands) throw new ArgumentException("Choose a colour for each level.");
        var picked = colors.Select(c => Convert.ToInt32(c)).ToArray();
        if (picked.Any(c => c < 0 || c > 0xFFFFFF)) throw new ArgumentException("Choose a colour.");
        return WithMouse("slx", m =>
        {
            var d = LedRaw(m);
            if (d == null) throw new IOException("The dongle did not report its light.");
            LedLevels l;
            if (!ledLevels.TryGetValue(d[0], out l)) l = ledLevels[d[0]] = new LedLevels();
            // Just turned on: whatever the light shows now is replaced
            if (on && !l.On) { l.Applied = -1; l.Band = -1; }
            l.On = on; l.Colors = picked; l.Pending = on;
            LedSave();
            Log.Write("centerpiece: mouse level colours " + (on ? "on" : "off"));
            LedApply(m);
            LedSchedule();
            return mouseNow = MouseView(m);
        });
    }

    // Any other light mode or a single colour chosen in the app turns the level colours off for that profile.
    void LedLevelsOff(int profile)
    {
        LedLevels l;
        if (!ledLevels.TryGetValue(profile, out l) || !l.On) return;
        l.On = false; l.Pending = false; l.Applied = -1; l.Band = -1;
        LedSave(); LedSchedule();
    }

    static object LedLevelsView(int profile)
    {
        LedLevels l;
        if (!ledLevels.TryGetValue(profile, out l)) l = new LedLevels();
        return J.O("on", l.On, "colors", l.Colors, "pending", l.On && l.Pending);
    }
}
