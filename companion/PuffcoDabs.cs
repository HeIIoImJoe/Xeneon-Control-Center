using System;
using System.Collections.Generic;
using System.IO;
using System.Linq;
using System.Security.Cryptography;
using System.Text;

// ---------- Puffco dab tracker and cleaning reminder ----------
// What puffco.app does (its public bundle, read 2026-12-13): the device keeps only running totals. Total dabs is the
// heat-cycle odometer /p/app/odom/0/nc ("hits"), /p/app/info/dpd is the device's own dabs-per-day average and
// /p/app/info/drem the dabs left on this charge. The cleaning reminder is the app's own: dabs since cleaning = hits minus
// the hits saved at the last reset (default every 100 dabs, a snooze adds 10). "Reset" only saves the count: no device
// write. So here too: a per-device daily history is kept in data\puffco-dabs.json, keyed by a hash of the device's
// address (no name or address in the file), and "Mark as cleaned" only saves the current total.

partial class PuffcoService
{
    static readonly string DabsFile = Path.Combine(Store.Dir, "puffco-dabs.json");
    const int DefaultEvery = 100, SnoozeDabs = 10, KeepDays = 400;
    readonly object dabsGate = new object();
    Dictionary<string, object> dabs; // { every, days, last, devices: { key: { hits, base, cleanedAt, snooze, snoozeUntil, firstAt, dpd, days: { "yyyy-MM-dd": n } } } }
    DateTime hitsAt = DateTime.MinValue, dpdAt = DateTime.MinValue;
    int lastState = -1;
    ulong rawLogged; // the device whose raw counter bytes were logged (once per connection), to check each model's scaling

    static long NowMs() { return (long)(DateTime.UtcNow - new DateTime(1970, 1, 1)).TotalMilliseconds; }
    static string DayKey(DateTime local) { return local.ToString("yyyy-MM-dd", System.Globalization.CultureInfo.InvariantCulture); }

    static string DeviceKey(ulong address)
    {
        using (var sha = SHA256.Create())
            return BitConverter.ToString(sha.ComputeHash(Encoding.UTF8.GetBytes("puffco-dabs:" + address.ToString("X12")))).Replace("-", "").Substring(0, 12).ToLowerInvariant();
    }

    Dictionary<string, object> Dabs()
    {
        if (dabs != null) return dabs;
        try { if (File.Exists(DabsFile)) dabs = J.Parse(File.ReadAllText(DabsFile)) as Dictionary<string, object>; }
        catch (Exception e) { Log.Write("puffco dabs: unreadable, starting afresh: " + e.Message); }
        if (dabs == null) dabs = J.O("every", (double)DefaultEvery, "days", 0.0, "last", "", "devices", J.O());
        if (!(J.Get(dabs, "devices") is Dictionary<string, object>)) dabs["devices"] = J.O();
        return dabs;
    }

    void SaveDabs()
    {
        try
        {
            File.WriteAllText(DabsFile + ".new", J.Text(dabs));
            if (File.Exists(DabsFile)) File.Replace(DabsFile + ".new", DabsFile, null); else File.Move(DabsFile + ".new", DabsFile);
        }
        catch (Exception e) { Log.Write("puffco dabs: could not save: " + e.Message); }
    }

    Dictionary<string, object> Record(string key, bool make)
    {
        var all = (Dictionary<string, object>)Dabs()["devices"];
        object r;
        if (all.TryGetValue(key, out r) && r is Dictionary<string, object>) return (Dictionary<string, object>)r;
        if (!make) return null;
        var fresh = J.O("hits", -1.0, "base", -1.0, "cleanedAt", (double)NowMs(), "snooze", 0.0, "snoozeUntil", 0.0, "firstAt", (double)NowMs(), "dpd", -1.0, "days", J.O());
        all[key] = fresh;
        return fresh;
    }

    // The odometer as a whole number: the Peak sends a float, the Proxy a whole number.
    static double? Hits(Lorax l)
    {
        var b = l.Raw("/p/app/odom/0/nc", 4);
        if (b == null || b.Length < 4) return null;
        double n = l.Proxy ? BitConverter.ToUInt32(b, 0) : BitConverter.ToSingle(b, 0);
        if (double.IsNaN(n) || double.IsInfinity(n) || n < 0 || n > 10000000 || (l.Proxy && BitConverter.ToUInt32(b, 0) == uint.MaxValue)) return null;
        return Math.Round(n);
    }

    // From Poll (under linkGate): the odometer every 15 seconds and as soon as a heat cycle ends; the average every 10 minutes.
    void TrackDabs(Lorax l, int state)
    {
        bool ended = lastState >= 7 && lastState <= 9 && !(state >= 7 && state <= 9);
        lastState = state;
        var now = DateTime.Now;
        if (!ended && (now - hitsAt).TotalSeconds < 15) return;
        hitsAt = now;
        if (rawLogged != linkAddress)
        {
            rawLogged = linkAddress;
            // Which readings the device answers, not their values: the log goes into diagnostic reports, and dab counts are personal.
            Func<byte[], string> has = b => b == null ? "none" : "yes";
            Log.Write("puffco dabs: " + (l.Proxy ? "Proxy" : "Peak") + " odom0 " + has(l.Raw("/p/app/odom/0/nc", 4)) + ", odom1 " + has(l.Raw("/p/app/odom/1/nc", 4))
                + ", dpd " + has(l.Raw("/p/app/info/dpd", 4)));
        }
        var hits = Hits(l);
        if (hits == null) return;
        double? dpd = null;
        if ((now - dpdAt).TotalMinutes >= 10)
        {
            dpdAt = now;
            var v = l.Num("/p/app/info/dpd", 256) as double?;
            if (v != null && !double.IsNaN(v.Value) && !double.IsInfinity(v.Value) && v.Value >= 0 && v.Value < 1000) dpd = Math.Round(v.Value, 1);
        }
        lock (dabsGate)
        {
            var key = DeviceKey(linkAddress);
            var r = Record(key, true);
            bool changed = J.S(Dabs(), "last") != key;
            Dabs()["last"] = key;
            double was = J.N(r, "hits");
            if (was < 0 || J.N(r, "base") < 0)
            {
                // First time here: count from now, as puffco.app does when it first sees a device.
                r["hits"] = hits.Value; r["base"] = hits.Value; changed = true;
                Log.Write("puffco dabs: tracking a " + (l.Proxy ? "Proxy" : "Peak")); // not the count: the log goes into diagnostic reports
            }
            else if (hits.Value > was)
            {
                double add = hits.Value - was;
                // Only dabs counted since a read earlier today go on today's bar. After a gap that crosses midnight
                // (phone app, PC off) nobody knows which days they were on: only the total and the cleaning count move.
                bool sameDay = J.S(r, "readDay") == DayKey(now);
                if (sameDay && add <= 200)
                {
                    var days = J.Get(r, "days") as Dictionary<string, object>;
                    if (days == null) r["days"] = days = J.O();
                    var today = DayKey(now);
                    days[today] = (days.ContainsKey(today) ? J.N(days, today) : 0) + add;
                    if (days.Count > KeepDays) foreach (var old in days.Keys.OrderBy(k => k).Take(days.Count - KeepDays).ToList()) days.Remove(old);
                }
                r["hits"] = hits.Value; changed = true;
            }
            else if (hits.Value < was)
            {
                // The counter went back (a reset device): start again from here.
                r["hits"] = hits.Value; r["base"] = Math.Min(J.N(r, "base"), hits.Value); changed = true;
            }
            if (J.S(r, "readDay") != DayKey(now)) { r["readDay"] = DayKey(now); changed = true; }
            if (dpd != null && dpd.Value != J.N(r, "dpd")) { r["dpd"] = dpd.Value; changed = true; }
            if (changed) SaveDabs();
        }
    }

    // ----- Which heats were used (off until switched on; kept in the same file, on this PC only) -----
    // One line for a session that got as far as Ready: { at, name, temp, time, liked }. Only sessions this PC was connected for.
    const int KeepHeats = 300;
    Dictionary<string, object> heatNow;

    void NoteHeat(Dictionary<string, object> v)
    {
        int st = v["state"] is int ? (int)v["state"] : -1;
        if (st == 7) { heatNow = null; return; }
        if (st == 8)
        {
            if (heatNow == null)
            {
                int p = v["profile"] is int ? (int)v["profile"] : -2;
                var name = "";
                if (p >= 0 && profiles != null && p < profiles.Length) name = J.S(profiles[p], "name");
                else if (p == -1) lock (libGate) name = customs.Where(c => c.Id == runningCustom).Select(c => c.Name).FirstOrDefault() ?? "";
                heatNow = J.O("at", (double)NowMs(), "name", name, "temp", 0.0, "time", 0.0, "liked", false);
            }
            if (v.ContainsKey("base") && v["base"] is double) heatNow["temp"] = Math.Round((double)v["base"], 1);
            if (Finite(v["total"]) is double) heatNow["time"] = Math.Round((double)v["total"]);
            return;
        }
        if (st == 9 || heatNow == null || st < 0) return;
        var done = heatNow; heatNow = null;
        lock (dabsGate)
        {
            if (!J.B(Dabs(), "notes") || J.N(done, "temp") <= 0) return;
            var r = Record(DeviceKey(linkAddress), true);
            r["heats"] = J.A(r, "heats").Concat(new object[] { done }).Reverse().Take(KeepHeats).Reverse().ToArray();
            SaveDabs();
        }
    }

    // Counted by name and temperature together: a profile changed since is another heat.
    static object MostOf(IEnumerable<object> heats)
    {
        return heats.GroupBy(h => J.S(h, "name") + "|" + Math.Round(J.N(h, "temp"))).OrderByDescending(g => g.Count()).ThenByDescending(g => g.Max(h => J.N(h, "at")))
            .Select(g => (object)J.O("name", J.S(g.First(), "name"), "temp", J.N(g.First(), "temp"), "count", g.Count())).FirstOrDefault();
    }

    static object HeatNotes(object all, object r)
    {
        if (!J.B(all, "notes")) return null;
        var heats = J.A(r, "heats");
        return J.O("count", heats.Length, "used", MostOf(heats), "liked", MostOf(heats.Where(h => J.B(h, "liked"))), "list", heats.Reverse().Take(20).ToArray());
    }

    // The tracker for the connected device, else the last one seen: totals, the last 30 days and the reminder.
    void AddDabs(Dictionary<string, object> snapshot, bool connected)
    {
        lock (dabsGate)
        {
            var all = Dabs();
            var key = connected ? DeviceKey(linkAddress) : J.S(all, "last");
            var r = key == "" ? null : Record(key, false);
            if (r == null || J.N(r, "hits") < 0) { snapshot["tracker"] = J.O("every", J.N(all, "every"), "cleanDays", J.N(all, "days")); return; }
            var days = J.Get(r, "days") as Dictionary<string, object> ?? J.O();
            var now = DateTime.Now;
            var last30 = new object[30];
            for (int i = 0; i < 30; i++) { var k = DayKey(now.Date.AddDays(i - 29)); last30[i] = days.ContainsKey(k) ? J.N(days, k) : 0.0; }
            double today = (double)last30[29], week = last30.Skip(23).Sum(x => (double)x);
            double tracked = Math.Max(1, Math.Ceiling((NowMs() - J.N(r, "firstAt")) / 86400000.0));
            double counted = days.Values.Sum(x => Convert.ToDouble(x));
            double dpd = J.N(r, "dpd");
            double every = J.N(all, "every"), cleanDays = J.N(all, "days");
            double since = Math.Max(0, J.N(r, "hits") - J.N(r, "base"));
            double snooze = J.N(r, "snooze");
            double daysSince = Math.Floor((NowMs() - J.N(r, "cleanedAt")) / 86400000.0);
            bool snoozing = NowMs() < J.N(r, "snoozeUntil");
            bool dueDabs = every > 0 && since >= every + snooze;
            bool dueDays = cleanDays > 0 && daysSince >= cleanDays && !snoozing;
            snapshot["tracker"] = J.O("heats", HeatNotes(all, r), "connected", connected, "total", J.N(r, "hits"), "today", today, "week", week,
                // The device's own figure (a lifetime average: 0.13 a day on a Peak read live) until a week has been counted here.
                "average", dpd >= 0 && tracked < 7 ? dpd : Math.Round(counted / tracked, 1), "averageFrom", dpd >= 0 && tracked < 7 ? "device" : "here", "trackedDays", tracked,
                "days", last30, "since", since, "every", every, "cleanDays", cleanDays, "daysSince", daysSince, "cleanedAt", J.N(r, "cleanedAt"),
                "left", every > 0 ? every + snooze - since : -1, "due", dueDabs || dueDays, "dueWhy", dueDabs ? "dabs" : dueDays ? "days" : "",
                // Changes with each reset and snooze, so the panel pops once per reminder.
                "dueId", ((long)J.N(r, "cleanedAt")).ToString() + "-" + (long)snooze + "-" + (long)J.N(r, "snoozeUntil") + "-" + (long)every + "-" + (long)cleanDays);
        }
    }

    // Taps: mark as cleaned, snooze, and the reminder settings. None of these writes to the device.
    object DabsDo(string action, object args)
    {
        lock (dabsGate)
        {
            var all = Dabs();
            if (action == "dabsSettings")
            {
                if (J.Get(args, "every") != null) all["every"] = Math.Max(0, Math.Min(999, Math.Round(J.N(args, "every"))));
                if (J.Get(args, "notes") != null) all["notes"] = J.B(args, "notes");
                if (J.Get(args, "days") != null) all["days"] = Math.Max(0, Math.Min(365, Math.Round(J.N(args, "days"))));
                SaveDabs();
                return true;
            }
            var key = link != null ? DeviceKey(linkAddress) : J.S(all, "last");
            var r = key == "" ? null : Record(key, false);
            if (r == null || J.N(r, "hits") < 0) throw new ArgumentException("Connect your Puffco once so its dabs can be counted.");
            if (action == "dabsCleaned")
            {
                r["base"] = J.N(r, "hits"); r["cleanedAt"] = (double)NowMs(); r["snooze"] = 0.0; r["snoozeUntil"] = 0.0;
                Log.Write("puffco dabs: marked as cleaned");
            }
            else if (action == "dabsSnooze")
            {
                double since = Math.Max(0, J.N(r, "hits") - J.N(r, "base")), every = J.N(all, "every");
                // Ten more dabs from now (or from where it was due), and a day for a reminder by days.
                if (every > 0 && since >= every) r["snooze"] = Math.Max(J.N(r, "snooze"), since - every) + SnoozeDabs;
                r["snoozeUntil"] = (double)(NowMs() + 86400000L);
            }
            else if (action == "heatLike")
            {
                var heat = J.A(r, "heats").FirstOrDefault(h => J.N(h, "at") == J.N(args, "at")) as Dictionary<string, object>;
                if (heat == null) throw new ArgumentException("That session is no longer on the list.");
                heat["liked"] = J.B(args, "value");
            }
            else if (action == "heatForget") r.Remove("heats");
            else return null;
            SaveDabs();
            return true;
        }
    }
}
