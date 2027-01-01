using System;
using System.Collections.Generic;
using System.IO;
using System.Linq;
using System.Security.Cryptography;
using System.Text;
using System.Threading;
using Windows.Devices.Bluetooth;
using Windows.Devices.Bluetooth.Advertisement;
using Windows.Devices.Bluetooth.GenericAttributeProfile;
using Windows.Devices.Enumeration;
using Windows.Foundation;
using Windows.Storage.Streams;

// ---------- Puffco Peak and Proxy: battery, state, heat profiles, stealth and lantern ----------
// Talks to the device the way puffco.app does over Web Bluetooth: the "Lorax" protocol (commands on one characteristic,
// replies and events as notifications), where every setting is a path such as /p/bat/soc. The command channel needs
// an encrypted link, which Windows only makes with a paired device, so each device is paired once, from the tile,
// while it is in pairing mode; after that the companion just connects (no setup and no phone app). Checked on a Peak
// Pro (firmware API 39) and a Proxy: pairing, unlock, reads, and profile, stealth, lantern and heat start/stop writes
// (heat on the Proxy). The Proxy sends scaled whole numbers instead of floats. Every write is made only when the owner taps.

partial class PuffcoService : Service
{
    const ushort CompanyId = 3075; // Puffco's Bluetooth company id
    static readonly HashSet<int> ProxyCodes = new HashSet<int> { 10, 11, 12, 13, 14, 17 }; // "toad" in puffco.app
    static readonly string[] States = { "Starting", "Starting", "Starting", "Off", "Asleep", "Ready", "Choosing temperature",
        "Preheating", "Enjoy", "Cooling down", "Showing version", "Showing battery", "Factory test", "Pairing" }; // 8 "Enjoy": the heat cycle, ready to use
    static readonly string[] Charge = { "Charging", "Topping up", "Full", "Too warm to charge", "Not charging" };
    static readonly string SettingsFile = Path.Combine(Store.Dir, "puffco.json");

    class Seen { public ulong Address; public string Name = ""; public int Product = -1; public bool Bondable; public int Rssi; public DateTime At, Checked; public bool? Paired; }

    readonly object gate = new object(), linkGate = new object();
    readonly Dictionary<ulong, Seen> seen = new Dictionary<ulong, Seen>();
    BluetoothLEAdvertisementWatcher watcher;
    string radio = "";
    Lorax link;
    ulong chosen, linkAddress, finishPairing;
    DateTime nextTry = DateTime.MinValue, profilesAt = DateTime.MinValue, lastRead = DateTime.Now;
    string linkError, pairing;
    volatile bool pairingNow; // no scanning while pairing: an active scan can make LE pairing fail
    Dictionary<string, object> live;
    object[] profiles;
    // Losing the link quietly: the last reading stays on the tile (marked reconnecting) for a short while, so one drop
    // does not flash "not connected". Profiles are refreshed one a poll rather than in a burst of twelve reads.
    DateTime lostAt = DateTime.MinValue, missLogAt = DateTime.MinValue;
    bool linkProxy;
    int profNext;
    int tries; // connection attempts, so the tile knows when one it asked for has failed
    // Links that die within five minutes, or attempts that fail, in a row. Each connect makes a Peak buzz, so a flapping link
    // is retried less and less often (30 s, 1, 2, 4, then 5 min) rather than every few seconds; a link that lasts five
    // minutes clears it.
    int flaps;
    DateTime Backoff() { return DateTime.Now.AddSeconds(flaps == 0 ? 15 : Math.Min(300, 15 << Math.Min(flaps, 5))); }
    void Ended(Lorax l) { if (l.Age.TotalMinutes < 5) flaps++; } // a Peak that drops every few minutes buzzes each reconnect: back off
    object[] profParts = new object[4];
    static readonly TimeSpan Grace = TimeSpan.FromSeconds(20);
    // Stay connected (on unless switched off): once the device has connected, the link is kept while no screen shows
    // Puffco, read every 30 seconds rather than every 2, so it is ready when its page comes back (reconnecting took a few
    // seconds, and sometimes failed). Off, the device is let go after two minutes off screen, so the phone app can have it.
    volatile bool stay = true, hadLink;
    DateTime quietAt = DateTime.MinValue;
    object quiet;
    public override bool AlwaysOn { get { return stay && (hadLink || Ruled()); } }
    // A rule that waits for the Puffco: read as off screen (every 30 seconds, and a small look every 3), never as if a screen
    // showed it, and only with Stay connected on. Off, a rule only hears a Puffco that is connected anyway.
    int ruledRev = -1; volatile bool ruled;
    bool Ruled()
    {
        if (ruledRev == Store.Revision) return ruled;
        ruledRev = Store.Revision;
        return ruled = J.A(Store.Config, "rules").Any(r => J.B(r, "on") && J.S(r, "when") == "event" && J.S(r, "event").StartsWith("puffco:") && J.A(r, "steps").Length > 0);
    }

    void SaveSettings()
    {
        try { File.WriteAllText(SettingsFile, J.Text(J.O("device", chosen == 0 ? "" : chosen.ToString("X12"), "stay", stay, "follow", following, "followLight", followId, "before", before))); } catch (Exception) { }
    }
    readonly Timer idle, fast;

    public PuffcoService() : base("puffco", 2000)
    {
        try { var saved = J.Parse(File.ReadAllText(SettingsFile)); following = J.B(saved, "follow"); followId = J.S(saved, "followLight"); before = J.Get(saved, "before") as Dictionary<string, object> ?? before; chosen = Convert.ToUInt64(J.S(saved, "device"), 16); if (J.Get(saved, "stay") is bool) stay = (bool)J.Get(saved, "stay"); } catch (Exception) { }
        LoadLibrary();
        FollowStart();
        // Off screen for two minutes: stop scanning and let go of the device, so the phone app can connect to it.
        idle = new Timer(_ => { if ((DateTime.Now - lastRead).TotalSeconds > 120) Sleep(); }, null, 30000, 30000);
        // While it heats, read every second (not every two), so the countdown and pop-ups keep up with the device.
        fast = new Timer(_ => { var v = live; if (v != null && v["state"] is int && (int)v["state"] >= 7 && (int)v["state"] <= 9) Refresh(); }, null, 1000, 1000);
    }

    protected override object Read()
    {
        // Off screen and kept connected: a read every 30 seconds keeps the link (and the Ready alert) alive; while it
        // heats it reads at full pace, for the pop-ups.
        if (!Shown)
        {
            var v = live;
            bool heating = v != null && v["state"] is int && (int)v["state"] >= 7 && (int)v["state"] <= 9;
            // Between the 30-second reads, one cheap read of the state every 3 seconds, so a heat started on the device
            // (or the phone) is seen within seconds: before, the whole preheat could pass as "Ready".
            if (!heating && quiet != null && (DateTime.Now - quietAt).TotalSeconds < 30 && !HeatStarted()) return quiet;
            quietAt = DateTime.Now;
        }
        quiet = ReadNow();
        lock (linkGate)
        {
            if (link != null) hadLink = true;
            // Gone (out of range, switched off) for ten minutes while off screen: stop holding on, so it is not looked for all day.
            // With Stay connected on, the app is how the device is used: keep looking (quietly, see Listen) until it is back.
            else if (!stay && !Shown && lostAt != DateTime.MinValue && (DateTime.Now - lostAt).TotalMinutes > 10) hadLink = false;
        }
        return quiet;
    }

    DateTime stateCheckAt = DateTime.MinValue;
    bool HeatStarted()
    {
        if ((DateTime.Now - stateCheckAt).TotalSeconds < 3) return false;
        stateCheckAt = DateTime.Now;
        lock (linkGate)
        {
            if (link == null || !link.Alive) return false;
            try { var st = link.U8("/p/app/stat/id"); return st is int && (int)st >= 7 && (int)st <= 9; }
            catch (Exception) { return false; }
        }
    }

    object ReadNow()
    {
        lastRead = DateTime.Now;
        Listen();
        CheckPaired();
        Seen target = Target();
        if (target != null && target.Paired == true) Connect(target);
        Poll();
        return Current();
    }

    // ---------- Adverts: which devices are near, which are in pairing mode ----------

    void Listen()
    {
        lock (gate)
        {
            // No scanning while a link is up: an active scan takes radio time from the link (and from Bluetooth audio
            // on the same adapter), which made the link drop every few minutes. It starts again once the link is gone.
            var up = link;
            if (up != null && up.Alive) { if (watcher != null) { try { watcher.Received -= OnAdvert; watcher.Stop(); } catch (Exception) { } watcher = null; } return; }
            // Off screen the scan is passive (it only listens, never asks): a search that can run for hours while the device is
            // away takes almost no radio time from Bluetooth audio. On screen it asks for names too, for the device list.
            var mode = Shown ? BluetoothLEScanningMode.Active : BluetoothLEScanningMode.Passive;
            if (watcher != null && watcher.ScanningMode != mode) { try { watcher.Received -= OnAdvert; watcher.Stop(); } catch (Exception) { } watcher = null; }
            if (pairingNow || watcher != null && watcher.Status == BluetoothLEAdvertisementWatcherStatus.Started) return;
            try
            {
                var w = new BluetoothLEAdvertisementWatcher { ScanningMode = mode };
                w.Received += OnAdvert;
                w.Start();
                watcher = w;
                radio = "";
            }
            catch (Exception e) { radio = "Bluetooth is off or missing"; watcher = null; Log.Write("puffco: scan: " + e.Message); }
        }
    }

    void OnAdvert(BluetoothLEAdvertisementWatcher s, BluetoothLEAdvertisementReceivedEventArgs e)
    {
        var a = e.Advertisement;
        byte[] data = null;
        foreach (var m in a.ManufacturerData) if (m.CompanyId == CompanyId) data = Bytes(m.Data);
        lock (gate)
        {
            Seen d;
            if (!seen.TryGetValue(e.BluetoothAddress, out d))
            {
                if (data == null) return; // a scan response carries the name only: wait for the advert that says Puffco
                d = seen[e.BluetoothAddress] = new Seen { Address = e.BluetoothAddress };
            }
            if (!string.IsNullOrEmpty(a.LocalName)) d.Name = a.LocalName;
            // Version 1 and 2 adverts: [version, connectability (2 = pairing mode), product code, ...].
            if (data != null && data.Length >= 3 && (data[0] == 1 || data[0] == 2)) { d.Bondable = data[1] == 2; d.Product = data[2]; }
            d.Rssi = e.RawSignalStrengthInDBm;
            d.At = DateTime.Now;
        }
    }

    void CheckPaired()
    {
        List<Seen> unknown;
        var now = DateTime.Now;
        // Asked again each minute, so pairing or removing it in Windows Settings shows too.
        lock (gate) unknown = seen.Values.Where(d => d.Paired == null || (now - d.Checked).TotalSeconds > 60).ToList();
        foreach (var d in unknown)
        {
            try
            {
                using (var dev = Rt.Wait(BluetoothLEDevice.FromBluetoothAddressAsync(d.Address), 10000))
                    lock (gate) { d.Paired = dev != null && dev.DeviceInformation.Pairing.IsPaired; d.Checked = now; }
            }
            catch (Exception) { }
        }
    }

    Seen Target()
    {
        lock (gate)
        {
            Seen d;
            if (chosen != 0 && seen.TryGetValue(chosen, out d)) return d;
            if (chosen != 0) return null; // the chosen one is not near (or asleep)
            // Any paired one: finish a fresh pairing, then keep a live link, then the strongest seen lately.
            if (finishPairing != 0 && seen.TryGetValue(finishPairing, out d) && d.Paired == true) return d;
            if (link != null && link.Alive && seen.TryGetValue(linkAddress, out d)) return d;
            var now = DateTime.Now;
            return seen.Values.Where(x => x.Paired == true && (now - x.At).TotalMinutes < 2).OrderByDescending(x => x.Rssi).FirstOrDefault();
        }
    }

    static bool IsProxy(Seen d) { return d != null && ProxyCodes.Contains(d.Product); }
    static string ProductName(Seen d) { return d.Product < 0 ? "Puffco" : IsProxy(d) ? "Proxy" : "Peak Pro"; }

    // ---------- The link ----------

    void Connect(Seen target)
    {
        lock (linkGate)
        {
            if (link != null && link.Alive && linkAddress == target.Address) return;
            if (link != null)
            {
                if (linkAddress == target.Address)
                {
                    // Lost between polls (Windows or the session said so): say why, keep the last reading a while.
                    Log.Write("puffco: lost the device: " + (link.Why ?? "it stopped answering") + " (" + link.Retries + " retries on this link, connected " + (int)link.Age.TotalMinutes + " min, " + (Shown ? "on screen" : "off screen") + ")");
                    lostAt = DateTime.Now;
                    Ended(link);
                    nextTry = Backoff();
                }
                link.Dispose(); link = null;
            }
            if (linkAddress != target.Address) { live = null; profiles = null; chamber = boostTemp = boostTime = null; lostAt = DateTime.MinValue; } // another device: nothing of the last one stays
            if (DateTime.Now < nextTry) return;
            nextTry = Backoff();
            tries++;
            try
            {
                link = Lorax.Open(target.Address, IsProxy(target));
                Log.Write("puffco: connected to " + ProductName(target) + " (signal " + target.Rssi + " dBm" + link.LinkInfo() + ")");
                linkAddress = target.Address;
                linkProxy = link.Proxy;
                linkError = null;
                lostAt = DateTime.MinValue;
                profilesAt = lightsAt = DateTime.MinValue;
                if (finishPairing == target.Address)
                {
                    // Pairing done: tell it to stop the pairing animation, as puffco.app does.
                    finishPairing = 0;
                    try { link.Write("/p/app/bt/tba", new byte[] { 1 }); } catch (Exception) { }
                }
            }
            catch (Exception e)
            {
                if (link != null) link.Dispose();
                link = null;
                if (e.Message != linkError) Log.Write("puffco: connect: " + e.Message);
                linkError = e.Message;
                flaps++;
                nextTry = Backoff();
            }
        }
    }

    // The temperature Puffco's own app shows ("userHeaterTemp"). The Peak also has the bare heater sensor, which reads
    // tens of degrees lower during a session (seen live 2026-12-25: 174-190 on a 229 profile); it only stands in when
    // the device gives no user temperature, and never part-way through a heat, where it would make the ring jump.
    static object HeaterTemp(Lorax l, bool heating, object last)
    {
        var t = Finite(l.Num("/p/app/htr/temp", 10));
        if (t is double && (double)t > 0) return t;
        if (heating && Finite(last) is double) return last;
        return l.Proxy ? t : l.Num("/p/htr/temp", 10);
    }

    // How far the preheat has come, 0 to 1, from the device's own numbers as Puffco's app does it: the climb from the
    // first temperature of this preheat to the heat being run. Never goes back; null when it is not preheating.
    double warmFrom = -1, warmTarget = -1, warmShare;
    int warmState = -1;

    void Warmth(Lorax l, Dictionary<string, object> v)
    {
        int st = v["state"] is int ? (int)v["state"] : -1;
        if (st < 0) return; // unanswered: nothing new to say
        var h = Finite(v["heater"]);
        // Also when it is first seen already part-way through a session (the app started or reconnected during one).
        if (st == 7 && warmState != 7 || st >= 7 && st <= 9 && !(warmState >= 7 && warmState <= 9))
        {
            warmFrom = -1; warmShare = 0; warmTarget = -1;
            var p = l.I8("/p/app/hcs");
            if (p is int)
            {
                // The heat being run: the chosen profile's, or the temporary one's (-1) for quick heats and extra profiles.
                var t = Finite(l.Num((int)p >= 0 ? "/u/app/hc/" + (int)p + "/temp" : "/p/app/thc/temp", 10));
                if (t is double && (double)t > 0) warmTarget = (double)t;
            }
        }
        // The heat the device is aiming for right now: a boost, an added heat or a vapour setting can move it part-way, and
        // each model does it its own way, so it is asked every time. Below the profile's heat it is only a step on the way up.
        object command = st >= 7 && st <= 9 ? Finite(l.Num("/p/app/htr/tcmd", 10)) : null;
        double target = command is double ? Math.Max(warmTarget, (double)command) : warmTarget;
        if (st != warmState && (st >= 7 && st <= 9 || warmState >= 7 && warmState <= 9))
            Log.Write("puffco heat: state " + st + ", shown " + v["heater"] + ", sensor " + (l.Proxy ? "-" : "" + l.Num("/p/htr/temp", 10)) + ", target " + warmTarget +
                ", command " + command + ", time " + v["elapsed"] + " of " + v["total"]);
        warmState = st;
        if (st == 7 && h is double)
        {
            if (warmFrom < 0) warmFrom = (double)h;
            if (target > 0) warmShare = Math.Max(warmShare, target <= warmFrom ? 1 : Math.Min(1, ((double)h - warmFrom) / (target - warmFrom)));
        }
        v["warm"] = st == 7 && target > 0 && warmFrom >= 0 ? (object)warmShare : null;
        v["base"] = st >= 7 && st <= 9 && warmTarget > 0 ? (object)warmTarget : null; // the heat before any boost
        v["target"] = st >= 7 && st <= 9 && target > 0 ? (object)target : null;
    }

    void Poll()
    {
        lock (linkGate)
        {
            if (link == null) return;
            try
            {
                var l = link;
                if (flaps != 0 && l.Age.TotalMinutes >= 5) flaps = 0;
                // While it heats, only what the countdown and temperature need (four reads, not ten), so each reading is
                // fresh; the rest stays from the last full read. The heater and timer are stamped with when they were read,
                // and the panel counts on from that moment rather than from when it noticed the change.
                var was = live;
                int st = was != null && was["state"] is int ? (int)was["state"] : -1;
                if (was != null && st >= 7 && st <= 9)
                {
                    var hot = new Dictionary<string, object>(was);
                    hot["state"] = l.U8("/p/app/stat/id");
                    if (st != 7 && hot["state"] is int && (int)hot["state"] == 7) addedTemp = addedTime = 0; // a new session straight after the last
                    hot["elapsed"] = l.Num("/p/app/stat/elap", 200);
                    hot["readAt"] = (DateTime.UtcNow - new DateTime(1970, 1, 1)).TotalMilliseconds;
                    hot["heater"] = HeaterTemp(l, true, was["heater"]);
                    hot["total"] = l.Num("/p/app/stat/tott", 200);
                    Warmth(l, hot);
                    live = hot;
                    NoteHeat(hot); // PuffcoDabs.cs: kept only while heat notes are on
                    return;
                }
                var v = J.O(
                    "readAt", (DateTime.UtcNow - new DateTime(1970, 1, 1)).TotalMilliseconds,
                    "state", l.U8("/p/app/stat/id"),
                    "battery", l.Num("/p/bat/soc", 100),
                    "charge", l.U8("/p/bat/chg/stat"),
                    "heater", HeaterTemp(l, false, null),
                    "elapsed", l.Num("/p/app/stat/elap", 200),
                    "total", l.Num("/p/app/stat/tott", 200),
                    "dabs", l.Num("/p/app/info/drem", 256),
                    "profile", l.I8("/p/app/hcs"),
                    "stealth", l.U8("/u/app/ui/stlm"),
                    "lantern", l.Num("/p/app/ltrn/remt", 200));
                Warmth(l, v);
                live = v;
                if (!(v["state"] is int && (int)v["state"] >= 7 && (int)v["state"] <= 9)) addedTemp = addedTime = 0; // the next session starts from nothing added
                try { TrackDabs(l, v["state"] is int ? (int)v["state"] : -1); } // PuffcoDabs.cs: the odometer for the dab tracker
                catch (Exception e) { Log.Write("puffco dabs: " + e.Message); }
                // All four at once when first connected or just changed; otherwise one profile a poll every 30 seconds.
                if (profiles == null || profilesAt == DateTime.MinValue)
                {
                    for (int i = 0; i < 4; i++) profParts[i] = ReadProfile(l, i);
                    profiles = (object[])profParts.Clone(); profNext = 0; profilesAt = DateTime.Now;
                }
                else if ((DateTime.Now - profilesAt).TotalSeconds > 30)
                {
                    profParts[profNext] = ReadProfile(l, profNext);
                    if (++profNext == 4) { profiles = (object[])profParts.Clone(); profNext = 0; profilesAt = DateTime.Now; }
                }
                // Lights are long reads: all at once after a change, otherwise one a poll every five minutes.
                if (lightsAt == DateTime.MinValue) { ReadLights(l); lightsAt = DateTime.Now; lightNext = 0; }
                else if ((DateTime.Now - lightsAt).TotalMinutes > 5 && ReadLightStep(l)) lightsAt = DateTime.Now;
            }
            catch (Exception e)
            {
                if (link.Alive)
                {
                    // One unanswered read (after its retries) is not a lost device: keep the link and the last reading.
                    if ((DateTime.Now - missLogAt).TotalMinutes >= 1) { Log.Write("puffco: a read went unanswered (" + e.Message + "); kept the link, " + link.Retries + " retries so far"); missLogAt = DateTime.Now; }
                    return;
                }
                Log.Write("puffco: lost the device: " + (link.Why ?? e.Message) + " (" + link.Retries + " retries on this link, connected " + (int)link.Age.TotalMinutes + " min, " + (Shown ? "on screen" : "off screen") + ")");
                Ended(link);
                link.Dispose(); link = null;
                lostAt = DateTime.Now; // the tile keeps the last reading, marked reconnecting, for a while
                nextTry = Backoff();
            }
        }
    }

    void Sleep()
    {
        lock (gate)
        {
            if (watcher != null) { try { watcher.Received -= OnAdvert; watcher.Stop(); } catch (Exception) { } watcher = null; }
        }
        lock (linkGate)
        {
            if (link != null)
            {
                if (link.Retries > 0) Log.Write("puffco: let go after " + (int)link.Age.TotalMinutes + " min; " + link.Retries + " reads were asked again on this link");
                link.Dispose(); link = null;
            }
            live = null; lostAt = DateTime.MinValue;
        }
    }

    // Read with profile 0: the chamber (vapour control needs a 3D or 3DXL one on the Peak) and the boost, which
    // puffco.app keeps the same on all four profiles and reads from profile 0.
    object chamber, boostTemp, boostTime;

    object ReadProfile(Lorax l, int i)
    {
        var p = "/u/app/hc/" + i + "/";
        if (i == 0) { chamber = l.U8("/p/htr/chmt"); boostTemp = l.Num(p + "btmp", 10); boostTime = l.Num(p + "btim", 200); }
        return J.O("name", l.Text(p + "name"), "temp", l.Num(p + "temp", 10), "time", l.Num(p + "time", 200), "vapor", Vapor(l.Num(p + "intn", 256)));
    }

    // Vapour setting (puffco.app's Vapor enum, /u/app/hc/N/intn): 0 Smooth, 0.5 Bold, 1 Intense, 1.5 Extreme (3DXL only).
    // Older firmware without the path reads as null.
    static object Vapor(object v)
    {
        if (!(v is double) || double.IsNaN((double)v) || double.IsInfinity((double)v)) return null;
        return Math.Max(0, Math.Min(1.5, Math.Round((double)v * 2) / 2));
    }

    // puffco.app: the Peak needs a 3D (3) or 3DXL (2) chamber for vapour control; Extreme needs the 3DXL. The Proxy always has it.
    bool VaporOk() { return profiles != null && profiles.Any(f => f is Dictionary<string, object> && ((Dictionary<string, object>)f)["vapor"] != null) && (linkProxy || chamber is int && ((int)chamber == 2 || (int)chamber == 3)); }
    bool ExtremeOk() { return !linkProxy && chamber is int && (int)chamber == 2; }

    object SetVapor(object args)
    {
        int i = J.S(args, "index") == "" ? -1 : (int)J.N(args, "index"); // no index: the selected profile
        var level = J.N(args, "level");
        if (level != 0 && level != 0.5 && level != 1 && level != 1.5) throw new ArgumentException("No such vapour setting.");
        object back = null;
        WithLink(l =>
        {
            if (i < 0) { var sel = l.I8("/p/app/hcs"); i = sel is int ? (int)sel : -1; }
            if (i < 0 || i > 3) throw new InvalidOperationException("Pick one of the device's four profiles first.");
            // Extreme is for the 3DXL chamber only: read the chamber again, since it can be swapped at any time.
            if (level > 1) { chamber = l.U8("/p/htr/chmt"); if (!ExtremeOk()) throw new InvalidOperationException("Extreme needs the 3DXL chamber."); }
            var path = "/u/app/hc/" + i + "/intn";
            l.Write(path, l.Encode(level, 256));
            back = Vapor(l.Num(path, 256)); // read back: the tile shows what the device holds, not what was asked
            profParts[i] = ReadProfile(l, i);
            if (profiles != null) { var copy = (object[])profiles.Clone(); copy[i] = profParts[i]; profiles = copy; }
        });
        Log.Write("puffco: vapour on profile " + (i + 1) + " set to " + level + ", reads back " + (back ?? "nothing"));
        Refresh();
        if (!(back is double) || (double)back != level) throw new InvalidOperationException("The device kept a different setting.");
        return J.O("index", i, "vapor", back);
    }

    // A vapour setting from the panel for an extra profile or quick heat: 0, 0.5, 1 or 1.5, or -1 when none was given.
    static double VaporArg(object args)
    {
        if (J.S(args, "vapor") == "") return -1;
        var v = J.N(args, "vapor");
        return v == 0 || v == 0.5 || v == 1 || v == 1.5 ? v : -1;
    }

    // Puts the vapour setting on the temporary profile before it runs (as puffco.app does for its extra profiles).
    // Devices without vapour control (no path, or a Peak without a 3D chamber) just run without it; Extreme runs as Intense unless the 3DXL chamber is on.
    void RunVapor(Lorax l, double v)
    {
        if (!VaporOk()) return;
        if (v < 0) v = 0; // none chosen: Smooth, as the tile and the editor show it, not whatever ran last
        if (v > 1) { chamber = l.U8("/p/htr/chmt"); if (!ExtremeOk()) v = 1; }
        try { l.Write("/p/app/thc/intn", l.Encode(v, 256)); } catch (Lorax.LoraxError e) { Log.Write("puffco: vapour on the temporary profile: error " + e.Code); }
    }

    // During a session (state 8), as puffco.app's two boost buttons: more heat (/p/app/tmpo) or more time (/p/app/timo).
    // Both hold the total added this session, so each tap writes the running total plus the Boost amount.
    double addedTemp, addedTime;

    object AddToSession(bool heat)
    {
        double total = 0;
        WithLink(l =>
        {
            var st = l.U8("/p/app/stat/id");
            if (!(st is int) || (int)st != 8) throw new InvalidOperationException("That works once the session has started.");
            if (heat)
            {
                var step = boostTemp is double && (double)boostTemp > 0 ? (double)boostTemp : 5;
                var sel = l.I8("/p/app/hcs");
                var baseTemp = sel is int && (int)sel >= 0 && (int)sel <= 3 ? l.Num("/u/app/hc/" + sel + "/temp", 10) : l.Num("/p/app/thc/temp", 10);
                var room = baseTemp is double ? 340 - (double)baseTemp : 60; // puffco.app stops at its top temperature, 644 °F
                total = Math.Min(addedTemp + step, Math.Max(0, room));
                if (total <= addedTemp) throw new InvalidOperationException("It is already at the hottest setting.");
                l.Write("/p/app/tmpo", l.Encode(total, 10));
                addedTemp = total;
            }
            else
            {
                var step = boostTime is double && (double)boostTime > 0 ? (double)boostTime : 10;
                total = Math.Min(addedTime + step, 120); // puffco.app's longest time
                if (total <= addedTime) throw new InvalidOperationException("It is already at the longest time.");
                l.Write("/p/app/timo", l.Encode(total, 200));
                addedTime = total;
            }
        });
        Log.Write("puffco: added " + (heat ? "heat, " + addedTemp + " C" : "time, " + addedTime + " s") + " this session");
        Refresh();
        return J.O("heat", addedTemp, "time", addedTime);
    }

    // Boost (a double press while heating): puffco.app writes the same extra heat and time to all four profiles and the temporary one.
    object SetBoost(object args)
    {
        var temp = Math.Max(1, Math.Min(20, J.N(args, "temp"))); // °C added: puffco.app's limits, 1-20 °C and 1-60 s
        var time = Math.Max(1, Math.Min(60, J.N(args, "time")));
        WithLink(l =>
        {
            for (int i = 0; i < 4; i++) { l.Write("/u/app/hc/" + i + "/btmp", l.Encode(temp, 10)); l.Write("/u/app/hc/" + i + "/btim", l.Encode(time, 200)); }
            try { l.Write("/p/app/thc/btmp", l.Encode(temp, 10)); l.Write("/p/app/thc/btim", l.Encode(time, 200)); } catch (Lorax.LoraxError) { }
            boostTemp = l.Num("/u/app/hc/0/btmp", 10); boostTime = l.Num("/u/app/hc/0/btim", 200);
        });
        Refresh();
        return J.O("temp", boostTemp, "time", boostTime);
    }


    object Current()
    {
        lock (gate) lock (linkGate)
        {
            var now = DateTime.Now;
            var devices = seen.Values.Where(d => (now - d.At).TotalMinutes < 2 || d.Address == linkAddress && link != null)
                .OrderByDescending(d => d.Paired == true).ThenByDescending(d => d.Rssi)
                .Select(d => (object)J.O("address", d.Address.ToString("X12"), "name", d.Name, "product", ProductName(d), "pairingMode", d.Bondable,
                    "paired", d.Paired == true, "active", link != null && d.Address == linkAddress)).ToArray();
            Dictionary<string, object> device = null;
            var reconnecting = live != null && link == null && now - lostAt < Grace; // only once the link is really dropped
            if (link == null && !reconnecting) live = null;
            if (live != null)
            {
                Seen d; seen.TryGetValue(linkAddress, out d);
                var state = live["state"] is int ? (int)live["state"] : -1;
                var charge = live["charge"] is int ? (int)live["charge"] : -1;
                var lantern = LanternOn();
                device = J.O("address", linkAddress.ToString("X12"), "name", d != null ? d.Name : "", "product", d != null ? ProductName(d) : "Puffco",
                    "state", state >= 0 && state < States.Length ? States[state] : "", "heating", state >= 7 && state <= 9, "stateId", state,
                    "battery", Finite(live["battery"]), "charging", charge >= 0 && charge <= 3, "chargeText", charge >= 0 && charge < Charge.Length ? Charge[charge] : "",
                    "heater", Finite(live["heater"]), "elapsed", Finite(live["elapsed"]), "total", Finite(live["total"]), "readAt", live.ContainsKey("readAt") ? live["readAt"] : null, "dabs", Finite(live["dabs"]),
                    "warm", live.ContainsKey("warm") ? live["warm"] : null, "target", live.ContainsKey("target") ? live["target"] : null, "base", live.ContainsKey("base") ? live["base"] : null,
                    "profile", live["profile"], "stealth", live["stealth"] is int && (int)live["stealth"] == 1, "lantern", lantern, "profiles", profiles, "reconnecting", reconnecting,
                    "chamber", chamber, "vaporOk", VaporOk(), "extremeOk", ExtremeOk(), "boostTemp", Finite(boostTemp), "boostTime", Finite(boostTime), "addedHeat", addedTemp, "addedTime", addedTime);
            }
            var snapshot = J.O("devices", devices, "device", device, "chosen", chosen == 0 ? "" : chosen.ToString("X12"),
                "radio", radio, "stay", stay, "error", link == null && !reconnecting ? linkError : null, "pairing", pairing, "tries", tries);
            snapshot["follow"] = FollowState();
            AddLibrary(snapshot, device, linkProxy, live != null ? live["profile"] : null);
            AddDabs(snapshot, device != null && link != null);
            return snapshot;
        }
    }

    static object Finite(object v) { return v is double && (double.IsInfinity((double)v) || double.IsNaN((double)v)) ? null : v; }

    // ---------- Taps ----------

    public override object Do(string action, object args)
    {
        switch (action)
        {
            case "state": return Current();
            case "stay":
                stay = J.B(args, "on");
                SaveSettings();
                Refresh();
                return Current();
            case "follow": return Follow(args);
            case "use":
            {
                var a = J.S(args, "address");
                lock (gate) chosen = a == "" ? 0 : Convert.ToUInt64(a, 16);
                hadLink = false;
                SaveSettings();
                lock (linkGate) { if (link != null) { link.Dispose(); link = null; live = null; } nextTry = DateTime.MinValue; }
                Refresh();
                return true;
            }
            case "dabsCleaned":
            case "dabsSnooze":
            case "dabsSettings":
            case "heatLike":
            case "heatForget":
                DabsDo(action, args); // app-side only, as in puffco.app: nothing is written to the device
                Refresh();
                return Current();
            case "reconnect":
                // The tile's Reconnect button: try again now, not after the 15-second wait. Connects only.
                lock (linkGate) { nextTry = DateTime.MinValue; flaps = 0; }
                Want();
                Refresh();
                return true;
            case "pair": return Pair(Convert.ToUInt64(J.S(args, "address"), 16));
            case "profile": return Write("/p/app/hcs", new[] { (byte)(sbyte)Math.Max(0, Math.Min(3, (int)J.N(args, "index"))) });
            case "stealth": return Write("/u/app/ui/stlm", new[] { (byte)(J.B(args, "on") ? 1 : 0) });
            case "vapor": return SetVapor(args);
            case "boost": return SetBoost(args);
            case "addHeat": return AddToSession(true);
            case "addTime": return AddToSession(false);
            case "heat":
                // Start uses the selected profile; stop aborts and returns to ready, as puffco.app does.
                if (J.B(args, "on"))
                {
                    // Heating from now: the fast reads start at once rather than on the next full read.
                    lock (linkGate) { if (live != null) { var h = new Dictionary<string, object>(live); h["state"] = 7; live = h; } }
                    return Write("/p/app/mc", new byte[] { 7 });
                }
                Write("/p/app/mc", new byte[] { 8 });
                return Write("/p/app/mc", new byte[] { 2 });
            case "lantern":
                if (!J.B(args, "on")) FollowEnd();
                if (!J.B(args, "on")) return Write("/p/app/ltrn/cmd", new byte[] { 0 });
                Write("/p/app/ltrn/cmd", new byte[] { 1 });
                lock (linkGate) return link == null ? (object)false : Write("/p/app/ltrn/time", link.Encode(7200, 200));
        }
        object more;
        if (DoLibrary(action, args, out more)) return more;
        return base.Do(action, args);
    }

    object Write(string path, byte[] data)
    {
        lock (linkGate)
        {
            if (link == null) throw new InvalidOperationException("Your Puffco is not connected.");
            link.Write(path, data);
        }
        Refresh();
        return true;
    }

    // Pairs with Windows once, with no Windows dialog: the device must be in pairing mode (its advert says so).
    object Pair(ulong address)
    {
        lock (gate)
        {
            if (pairingNow) return "Already pairing";
            pairing = "Pairing...";
            pairingNow = true;
            if (watcher != null) { try { watcher.Received -= OnAdvert; watcher.Stop(); } catch (Exception) { } watcher = null; }
        }
        Refresh();
        string result = "Pairing failed";
        try
        {
            using (var dev = Rt.Wait(BluetoothLEDevice.FromBluetoothAddressAsync(address), 15000))
            {
                if (dev == null) throw new InvalidOperationException("The device is not in range.");
                if (dev.DeviceInformation.Pairing.IsPaired) result = "Already paired";
                else
                {
                    var custom = dev.DeviceInformation.Pairing.Custom;
                    TypedEventHandler<DeviceInformationCustomPairing, DevicePairingRequestedEventArgs> accept = (s, a) => a.Accept();
                    custom.PairingRequested += accept;
                    try
                    {
                        // Some devices refuse one protection level and take another; try the usual one first.
                        foreach (var level in new[] { DevicePairingProtectionLevel.Default, DevicePairingProtectionLevel.Encryption, DevicePairingProtectionLevel.None })
                        {
                            var r = Rt.Wait(custom.PairAsync(DevicePairingKinds.ConfirmOnly | DevicePairingKinds.ConfirmPinMatch | DevicePairingKinds.DisplayPin, level), 45000);
                            Log.Write("puffco: pair (" + level + "): " + r.Status);
                            if (r.Status == DevicePairingResultStatus.Paired || r.Status == DevicePairingResultStatus.AlreadyPaired) { result = "Paired"; break; }
                            result = "Pairing failed: " + r.Status;
                            if (r.Status == DevicePairingResultStatus.PairingCanceled || r.Status == DevicePairingResultStatus.RejectedByHandler) break;
                        }
                    }
                    finally { custom.PairingRequested -= accept; }
                }
            }
        }
        catch (Exception e) { result = "Pairing failed: " + e.Message; }
        finally { pairingNow = false; }
        Log.Write("puffco: " + result);
        lock (gate)
        {
            pairing = result;
            Seen d;
            if (seen.TryGetValue(address, out d)) d.Paired = null; // read again
            if (result == "Paired") finishPairing = address; // connect to it once to end its pairing animation; the choice of device stays as it was
        }
        lock (linkGate) nextTry = DateTime.MinValue;
        Refresh();
        return result;
    }

    static byte[] Bytes(IBuffer b)
    {
        if (b == null) return new byte[0];
        var a = new byte[b.Length];
        DataReader.FromBuffer(b).ReadBytes(a);
        return a;
    }

    // ---------- Lorax: one connection to one device ----------

    sealed class Lorax : IDisposable
    {
        static readonly Guid Service = new Guid("e276967f-ea8a-478a-a92e-d78f5dd15dd5"), Command = new Guid("60133d5c-5727-4f2c-9697-d842c5292a3c"),
            Reply = new Guid("8dc5ec05-8f7d-45ad-99db-3fbde65dbd9c");
        // AccessUnlocker.userKeys.lorax in puffco.app's public code: unlock key = SHA-256(this + 16-byte seed), first 16 bytes.
        static readonly byte[] AppKey = Convert.FromBase64String("ZMZFYlbyb1scoSc3pd1x+w==");

        BluetoothLEDevice dev;
        GattSession session;
        GattDeviceService service;
        GattCharacteristic command, reply;
        readonly Dictionary<ushort, byte[]> replies = new Dictionary<ushort, byte[]>();
        readonly HashSet<ushort> waiting = new HashSet<ushort>(); // replies nobody waits for any more are dropped
        ushort seq;
        volatile bool broken;
        int failures; // requests in a row that got no reply, retries included
        readonly DateTime opened = DateTime.Now;
        public int Retries; // reads asked again after a missed reply, on this link
        public string Why; // why the link counts as lost
        public TimeSpan Age { get { return DateTime.Now - opened; } }
        // The link's timing as Windows set it up (Windows 11 only), for the log: a short link timeout with a busy radio
        // (Bluetooth audio on the same adapter) is what makes a link drop every few minutes.
        public string LinkInfo() { try { return Timing(); } catch (Exception) { return ""; } }
        [System.Runtime.CompilerServices.MethodImpl(System.Runtime.CompilerServices.MethodImplOptions.NoInlining)]
        string Timing()
        {
            var p = dev.GetConnectionParameters();
            return ", every " + (p.ConnectionInterval * 1.25).ToString("0.#") + " ms, latency " + p.ConnectionLatency + ", gives up after " + (p.LinkTimeout * 10) + " ms";
        }

        void Break(string why) { if (!broken) Why = why; broken = true; }
        int maxPayload = 64;
        public bool Proxy;

        public bool Alive { get { return !broken && dev != null && dev.ConnectionStatus == BluetoothConnectionStatus.Connected; } }

        public static Lorax Open(ulong address, bool proxy)
        {
            var l = new Lorax { Proxy = proxy };
            try { l.Start(address); return l; }
            catch { l.Dispose(); throw; }
        }

        void Start(ulong address)
        {
            dev = Rt.Wait(BluetoothLEDevice.FromBluetoothAddressAsync(address), 15000);
            if (dev == null) throw new InvalidOperationException("not in range");
            dev.ConnectionStatusChanged += OnStatus;
            session = Rt.Wait(GattSession.FromDeviceIdAsync(dev.BluetoothDeviceId), 15000);
            session.MaintainConnection = true;
            session.SessionStatusChanged += OnSession;
            var services = Rt.Wait(dev.GetGattServicesForUuidAsync(Service, BluetoothCacheMode.Uncached), 20000);
            if (services.Status != GattCommunicationStatus.Success || services.Services.Count == 0) throw new InvalidOperationException("no Lorax service (" + services.Status + ")");
            service = services.Services[0];
            for (int i = 1; i < services.Services.Count; i++) services.Services[i].Dispose();
            var s = service;
            command = Char(s, Command);
            reply = Char(s, Reply);
            reply.ValueChanged += OnReply;
            var sub = Rt.Wait(reply.WriteClientCharacteristicConfigurationDescriptorAsync(GattClientCharacteristicConfigurationDescriptorValue.Notify), 10000);
            if (sub != GattCommunicationStatus.Success) throw new InvalidOperationException("could not subscribe (" + sub + ")");
            var limits = Send(2, new byte[0]);
            if (limits.Length >= 2) maxPayload = BitConverter.ToUInt16(limits, 0);
            var seed = Send(0, new byte[0]);
            if (seed.Length != 16) throw new InvalidOperationException("bad access seed");
            var both = AppKey.Concat(seed).ToArray();
            byte[] hash;
            using (var sha = SHA256.Create()) hash = sha.ComputeHash(both);
            Send(1, hash.Take(16).ToArray());
        }

        static GattCharacteristic Char(GattDeviceService s, Guid id)
        {
            var r = Rt.Wait(s.GetCharacteristicsForUuidAsync(id, BluetoothCacheMode.Uncached), 10000);
            if (r.Status != GattCommunicationStatus.Success || r.Characteristics.Count == 0) throw new InvalidOperationException("characteristic missing (" + r.Status + ")");
            return r.Characteristics[0];
        }

        void OnStatus(BluetoothLEDevice d, object o) { if (d.ConnectionStatus != BluetoothConnectionStatus.Connected) Break("Windows says it disconnected"); }

        void OnSession(GattSession s, GattSessionStatusChangedEventArgs a) { if (a.Status == GattSessionStatus.Closed) Break("the Bluetooth session closed (" + a.Error + ")"); }

        void OnReply(GattCharacteristic c, GattValueChangedEventArgs a)
        {
            var b = Bytes(a.CharacteristicValue);
            if (b.Length < 3) return;
            var id = (ushort)(b[0] | b[1] << 8);
            lock (replies) { if (!waiting.Contains(id)) return; replies[id] = b; Monitor.PulseAll(replies); }
        }

        // A reply's error code: 2 = no such path (this model or firmware does not have it).
        public class LoraxError : Exception { public readonly int Code; public LoraxError(int code) : base("Lorax error " + code) { Code = code; } }

        // A BLE packet now and then goes missing. Requests that change nothing (limits 2, seed 0, unlock 1, reads 16,
        // stat 18) are asked again once, with a new id; writes are never sent twice. The link only counts as lost after
        // two requests in a row get no reply, or when Windows or the GATT session says it is gone.
        public byte[] Send(byte op, byte[] payload)
        {
            bool again = op == 0 || op == 1 || op == 2 || op == 16 || op == 18;
            for (int attempt = 0; ; attempt++)
            {
                try { return SendOnce(op, payload); }
                catch (TimeoutException)
                {
                    if (broken) throw;
                    if (again && attempt < 1) { Interlocked.Increment(ref Retries); continue; }
                    if (Interlocked.Increment(ref failures) >= 2) Break(failures + " requests in a row got no reply");
                    throw;
                }
            }
        }

        byte[] SendOnce(byte op, byte[] payload)
        {
            ushort id;
            lock (replies) { id = seq++; waiting.Add(id); }
            try
            {
            var pkt = new byte[3 + payload.Length];
            pkt[0] = (byte)id; pkt[1] = (byte)(id >> 8); pkt[2] = op;
            Array.Copy(payload, 0, pkt, 3, payload.Length);
            var w = new DataWriter();
            w.WriteBytes(pkt);
            var status = Rt.Wait(command.WriteValueWithResultAsync(w.DetachBuffer(), GattWriteOption.WriteWithoutResponse), 5000);
            if (status.Status != GattCommunicationStatus.Success) { Break("sending failed (" + status.Status + ")"); throw new InvalidOperationException("write " + status.Status); }
            byte[] r = null;
            lock (replies)
            {
                var until = DateTime.UtcNow.AddMilliseconds(3000);
                while (!replies.TryGetValue(id, out r))
                {
                    var left = until - DateTime.UtcNow;
                    if (left <= TimeSpan.Zero) break;
                    Monitor.Wait(replies, left);
                }
            }
            if (r == null) throw new TimeoutException("no reply");
            failures = 0;
            if (r[2] != 0) throw new LoraxError(r[2]);
            return r.Skip(3).ToArray();
            }
            finally { lock (replies) { waiting.Remove(id); replies.Remove(id); } }
        }

        // ReadShort (16): offset u16, size u16, path.
        public byte[] Read(string path, int size)
        {
            size = Math.Min(size, maxPayload);
            var p = Encoding.UTF8.GetBytes(path);
            var payload = new byte[4 + p.Length];
            payload[2] = (byte)size; payload[3] = (byte)(size >> 8);
            Array.Copy(p, 0, payload, 4, p.Length);
            return Send(16, payload);
        }

        // A value longer than one reply (a light program): read on from where the last part ended until a short part.
        public byte[] ReadAll(string path)
        {
            var all = new List<byte>();
            while (all.Count < 4096)
            {
                var p = Encoding.UTF8.GetBytes(path);
                var payload = new byte[4 + p.Length];
                payload[0] = (byte)all.Count; payload[1] = (byte)(all.Count >> 8);
                payload[2] = (byte)maxPayload; payload[3] = (byte)(maxPayload >> 8);
                Array.Copy(p, 0, payload, 4, p.Length);
                var part = Maybe(() => Send(16, payload));
                if (part == null) return all.Count > 0 ? all.ToArray() : null;
                all.AddRange(part);
                if (part.Length < maxPayload || part.Length == 0) break;
            }
            return all.ToArray();
        }

        public byte[] Raw(string path, int size) { return Maybe(() => Read(path, size)); }

        // WriteShort flag: replace the whole value (strings and light programs), as puffco.app does.
        public const byte Truncate = 4;

        // A whole value of any length (a mood light is ~700 bytes): one WriteShort when it fits, otherwise as puffco.app
        // does: Stat (18) for the old size, Open (32) the path (truncating when the old one was longer), Write (34) the
        // parts at their offsets, Close (38).
        public void WriteLong(string path, byte[] data)
        {
            var p = Encoding.UTF8.GetBytes(path);
            if (3 + p.Length + 1 + data.Length <= maxPayload) { Write(path, data, Truncate); return; }
            var stat = Send(18, p);
            var old = stat.Length >= 4 ? BitConverter.ToUInt32(stat, 0) : uint.MaxValue;
            var open = Send(32, new[] { old > data.Length ? Truncate : (byte)0 }.Concat(p).ToArray());
            if (open.Length < 2) throw new InvalidOperationException("could not open " + path);
            var handle = BitConverter.ToUInt16(open, 0);
            try
            {
                var part = Math.Max(1, maxPayload - 4);
                for (int at = 0; at < data.Length; at += part)
                {
                    var n = Math.Min(part, data.Length - at);
                    var payload = new byte[4 + n];
                    payload[0] = (byte)handle; payload[1] = (byte)(handle >> 8);
                    payload[2] = (byte)at; payload[3] = (byte)(at >> 8);
                    Array.Copy(data, at, payload, 4, n);
                    Send(34, payload);
                }
            }
            finally { try { Send(38, new[] { (byte)handle, (byte)(handle >> 8) }); } catch (Exception) { } }
        }

        // WriteShort (17): offset u16, flags u8, path, 0, data.
        public void Write(string path, byte[] data) { Write(path, data, 0); }

        public void Write(string path, byte[] data, byte flags)
        {
            var p = Encoding.UTF8.GetBytes(path);
            var payload = new byte[3 + p.Length + 1 + data.Length];
            payload[2] = flags;
            Array.Copy(p, 0, payload, 3, p.Length);
            Array.Copy(data, 0, payload, 4 + p.Length, data.Length);
            Send(17, payload);
        }

        // A path this device does not have reads as null; anything else wrong is a lost link.
        T Maybe<T>(Func<T> read) where T : class
        {
            try { return read(); }
            catch (LoraxError e) { if (e.Code == 2 || e.Code == 22 || e.Code == 1) return null; throw; }
        }

        public object U8(string path) { var b = Maybe(() => Read(path, 1)); return b != null && b.Length >= 1 ? (object)(int)b[0] : null; }
        public object I8(string path) { var b = Maybe(() => Read(path, 1)); return b != null && b.Length >= 1 ? (object)(int)(sbyte)b[0] : null; }
        public string Text(string path) { var b = Maybe(() => Read(path, 32)); return b == null ? "" : Encoding.UTF8.GetString(b).TrimEnd('\0'); }

        // The Peak family sends floats; the Proxy sends whole numbers multiplied by a per-value scale.
        public object Num(string path, double proxyScale)
        {
            var b = Maybe(() => Read(path, 4));
            if (b == null || b.Length < 4) return null;
            if (!Proxy) return (double)BitConverter.ToSingle(b, 0);
            var n = BitConverter.ToInt32(b, 0);
            return n == int.MinValue || n == int.MaxValue ? null : (object)(n / proxyScale); // the Proxy sends int.MinValue for "not set"
        }

        public byte[] Encode(double value, double proxyScale)
        {
            return Proxy ? BitConverter.GetBytes((int)Math.Round(value * proxyScale)) : BitConverter.GetBytes((float)value);
        }

        public void Dispose()
        {
            broken = true;
            try { if (reply != null) { reply.ValueChanged -= OnReply; Rt.Wait(reply.WriteClientCharacteristicConfigurationDescriptorAsync(GattClientCharacteristicConfigurationDescriptorValue.None), 2000); } } catch (Exception) { }
            try { if (dev != null) dev.ConnectionStatusChanged -= OnStatus; } catch (Exception) { }
            try { if (session != null) session.SessionStatusChanged -= OnSession; } catch (Exception) { }
            try { if (service != null) service.Dispose(); } catch (Exception) { }
            try { if (session != null) session.Dispose(); } catch (Exception) { }
            try { if (dev != null) dev.Dispose(); } catch (Exception) { }
            session = null; dev = null; service = null; command = null; reply = null;
        }
    }
}
