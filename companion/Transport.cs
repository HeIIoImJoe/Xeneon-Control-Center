using System;
using System.Collections.Generic;
using System.Globalization;
using System.IO;
using System.Linq;
using System.Net;
using System.Text;
using System.Text.RegularExpressions;

// ---------- UK transport (service "transport") ----------
// London: TfL's Unified API (line status for the tube, Overground, Elizabeth line and DLR; live arrivals at pinned stops).
// It needs no key; a free TfL key (optional) raises its limits.
// Trains: National Rail live departures through the Rail Data Marketplace (TransportRail.cs).
// Buses outside London: the Bus Open Data Service's live positions and timetables (TransportBus.cs).
// Driving time is its own service, "traffic" (TransportTraffic.cs).
//
// It reads only the stops and boards a screen shows (it names them: "look", below), and what pop-ups need whatever page is
// up: line status while a status tile has pop-ups on, a watched train's board from 90 minutes before it leaves, and a stop
// with a "time to leave" pop-up around that time.

partial class TransportService : Service
{
    public TransportService() : base("transport", 5000) { Instance = this; }
    public static TransportService Instance;

    readonly object gate = new object();

    // ---------- What the layout asks for ----------
    internal class Holders
    {
        public bool Status, StatusAlerts;                                    // line status may be shown / pop-ups on
        public HashSet<string> Stops = new HashSet<string>();                // TfL stop ids with an arrivals board
        public Dictionary<string, RailAsk> Boards = new Dictionary<string, RailAsk>(); // "CRS|TO" -> board
        public Dictionary<string, BusAsk> Buses = new Dictionary<string, BusAsk>();   // ATCO code -> stop
        public Dictionary<string, List<LeaveAsk>> StopLeaves = new Dictionary<string, List<LeaveAsk>>(); // TfL stop id -> "time to leave" pop-ups
    }
    internal class RailAsk { public string Crs, To, From = ""; public List<TimeSpan> Watch = new List<TimeSpan>(); } // From: "HH:mm", later trains
    // Second: the other stop of a tile.
    internal class BusAsk { public string Atco, Region; public bool Second; public List<LeaveAsk> Leaves = new List<LeaveAsk>(); }
    // A "time to leave" pop-up: the time to be at the stop, the walk there in minutes, and the days ("", "wd" or "we").
    internal class LeaveAsk { public TimeSpan At; public int Walk; public string Days; }
    Holders holders = new Holders();
    int holdersRev = -1;

    // Walks every panel's tiles (folders too) and top bar parts.
    internal static IEnumerable<object> LayoutItems()
    {
        var panels = J.Get(Store.Config, "panels") as IDictionary<string, object>;
        if (panels == null) yield break;
        var stack = new Stack<object>();
        foreach (var p in panels.Values)
        {
            foreach (var t in J.A(p, "tiles")) stack.Push(t);
            foreach (var b in J.A(p, "bar.parts")) stack.Push(b);
        }
        while (stack.Count > 0)
        {
            var t = stack.Pop();
            yield return t;
            foreach (var kid in J.A(t, "tiles")) stack.Push(kid);
        }
    }

    // A tile's "time to leave" pop-ups, off unless turned on ("leave").
    internal static List<LeaveAsk> Leaves(object t)
    {
        if (!J.B(t, "leave")) return new List<LeaveAsk>();
        int walk = Math.Max(0, Math.Min(60, (int)J.N(t, "walk")));
        return WatchTimes(J.S(t, "leaveTimes")).Select(at => new LeaveAsk { At = at, Walk = walk, Days = J.S(t, "leaveDays") }).ToList();
    }
    // Reads from 20 minutes before the time to set off until 30 minutes after the time to be there, on its days.
    internal static bool LeaveOpen(IEnumerable<LeaveAsk> list, DateTime now)
    {
        foreach (var l in list)
            for (int d = -1; d <= 1; d++)
            {
                var at = now.Date.AddDays(d) + l.At;
                bool weekend = at.DayOfWeek == DayOfWeek.Saturday || at.DayOfWeek == DayOfWeek.Sunday;
                if ((l.Days == "wd" && weekend) || (l.Days == "we" && !weekend)) continue;
                if (now >= at.AddMinutes(-l.Walk - 20) && now <= at.AddMinutes(30)) return true;
            }
        return false;
    }

    // What a screen shows now: the panel says so once a minute while it does, and it lasts 2.5 minutes. "lines",
    // "stop:<id>", "bus:<atco>" or "rail:<crs>|<to>[|HH:mm]" -> until. The keyboard's next train looks at "rail:*", every board.
    readonly Dictionary<string, DateTime> looks = new Dictionary<string, DateTime>();
    internal static bool LookOk(string key) { return Regex.IsMatch(key ?? "", @"^(lines|stop:[0-9A-Z]{4,16}|bus:[0-9A-Z]{6,14}|rail:[A-Z]{3}\|([A-Z]{3})?(\|([01]\d|2[0-3]):[0-5]\d)?)$"); }
    // follow: someone follows a departure there, so it is read whatever page shows, until the panel stops asking.
    readonly Dictionary<string, DateTime> follows = new Dictionary<string, DateTime>();
    bool Following(string key) { lock (gate) { DateTime until; return follows.TryGetValue(key, out until) && until > DateTime.UtcNow; } }
    bool Following() { lock (gate) return follows.Values.Any(u => u > DateTime.UtcNow); }
    internal void Look(string key, bool follow = false)
    {
        bool isNew;
        lock (gate)
        {
            foreach (var gone in follows.Where(p => p.Value < DateTime.UtcNow).Select(p => p.Key).ToList()) follows.Remove(gone);
            if (follow && (follows.ContainsKey(key) || follows.Count < 12)) follows[key] = DateTime.UtcNow.AddSeconds(150);
            isNew = !looks.ContainsKey(key) || looks[key] < DateTime.UtcNow;
            if (isNew && looks.Count >= 60) looks.Remove(looks.OrderBy(p => p.Value).First().Key);
            looks[key] = DateTime.UtcNow.AddSeconds(150);
        }
        if (isNew) Refresh();
    }
    List<string> Looked(string kind)
    {
        lock (gate)
        {
            foreach (var k in looks.Where(p => p.Value < DateTime.UtcNow).Select(p => p.Key).ToList()) looks.Remove(k);
            return looks.Keys.Where(k => k.StartsWith(kind + ":")).Select(k => k.Substring(kind.Length + 1)).ToList();
        }
    }

    Holders Sync()
    {
        if (holdersRev == Store.Revision) return holders;
        holdersRev = Store.Revision;
        var h = new Holders();
        foreach (var t in LayoutItems())
        {
            var kind = J.S(t, "type");
            if (kind == "") kind = J.S(t, "kind"); // a bar part
            switch (kind)
            {
                case "tflStatus":
                case "transportLines":
                    h.Status = true;
                    if (kind == "tflStatus" && !J.B(t, "noPopups")) h.StatusAlerts = true;
                    break;
                case "tflArrivals":
                {
                    var id = CleanStop(J.S(t, "stop"));
                    if (id != "" && h.Stops.Count < 12) h.Stops.Add(id);
                    if (J.B(t, "lineState")) h.Status = true; // read only while the tile shows and asks ("lines")
                    var leaves = Leaves(t);
                    if (leaves.Count > 0 && h.Stops.Contains(id))
                    {
                        if (!h.StopLeaves.ContainsKey(id)) h.StopLeaves[id] = new List<LeaveAsk>();
                        h.StopLeaves[id].AddRange(leaves);
                    }
                    break;
                }
                case "railBoard":
                case "transportTrain":
                {
                    var crs = J.S(t, "crs").ToUpperInvariant();
                    if (!Regex.IsMatch(crs, "^[A-Z]{3}$")) break;
                    var to = J.S(t, "to").ToUpperInvariant();
                    if (!Regex.IsMatch(to, "^[A-Z]{3}$")) to = "";
                    var key = crs + "|" + to;
                    RailAsk ask;
                    if (!h.Boards.TryGetValue(key, out ask))
                    {
                        if (h.Boards.Count >= 8) break;
                        h.Boards[key] = ask = new RailAsk { Crs = crs, To = to };
                    }
                    if (kind == "railBoard" && (!J.B(t, "noPopups") || J.B(t, "leave") || J.B(t, "platAlert"))) ask.Watch.AddRange(WatchTimes(J.S(t, "myTrains")));
                    break;
                }
                case "busStop":
                {
                    foreach (var key in new[] { "atco", "atco2" })
                    {
                        var atco = J.S(t, key).Trim().ToUpperInvariant();
                        if (!Regex.IsMatch(atco, "^[0-9A-Z]{6,14}$")) continue;
                        BusAsk ask;
                        if (!h.Buses.TryGetValue(atco, out ask))
                        {
                            if (h.Buses.Count >= 8) continue;
                            h.Buses[atco] = ask = new BusAsk { Atco = atco, Second = true };
                        }
                        if (key == "atco2" && !ask.Second) continue; // another tile's own stop
                        ask.Region = BusRegion(J.S(t, "region"), atco);
                        if (key == "atco") { ask.Second = false; ask.Leaves.AddRange(Leaves(t)); }
                    }
                    break;
                }
            }
        }
        lock (gate) holders = h;
        return h;
    }

    // "07:42, 17:15" -> the watched trains' times.
    internal static List<TimeSpan> WatchTimes(string text)
    {
        var list = new List<TimeSpan>();
        foreach (Match m in Regex.Matches(text ?? "", @"\b([01]?\d|2[0-3])[:.]?([0-5]\d)\b"))
            list.Add(new TimeSpan(int.Parse(m.Groups[1].Value), int.Parse(m.Groups[2].Value), 0));
        return list.Distinct().Take(8).ToList();
    }

    // Pop-ups need reading whatever page shows: line status with pop-ups on, or a watched train within 90 minutes.
    public override bool AlwaysOn
    {
        get
        {
            var h = Sync();
            if (h.StatusAlerts || Following()) return true;
            var clock = DateTime.Now;
            if (h.StopLeaves.Values.Any(l => LeaveOpen(l, clock)) || h.Buses.Values.Any(b => LeaveOpen(b.Leaves, clock))) return true;
            var now = clock.TimeOfDay;
            return h.Boards.Values.Any(b => b.Watch.Any(w => Near(w, now)));
        }
    }

    // From 90 minutes before a watched time to 30 minutes after it (across midnight too).
    internal static bool Near(TimeSpan watch, TimeSpan now, int ahead = 90)
    {
        var diff = (watch - now).TotalMinutes;
        if (diff < -720) diff += 1440;
        if (diff > 720) diff -= 1440;
        return diff <= ahead && diff >= -30;
    }

    static long Ms(DateTime utc) { return (long)(utc - new DateTime(1970, 1, 1, 0, 0, 0, DateTimeKind.Utc)).TotalMilliseconds; }

    // ---------- Reading: each source on its own clock ----------

    protected override object Read()
    {
        var h = Sync();
        bool shown = Shown;
        var now = DateTime.UtcNow;
        bool lineLook;
        lock (gate) { DateTime until; lineLook = shown && looks.TryGetValue("lines", out until) && until > now; }
        if (h.Status && (lineLook || h.StatusAlerts) && (now - statusAt).TotalSeconds >= (lineLook ? 60 : 120) && (now - statusTried).TotalSeconds >= 30) ReadStatus();
        var clock = DateTime.Now;
        // Every stop and board of the layout keeps its last reading; only those on a screen, or a pop-up's, are read again.
        var stopsNow = new HashSet<string>(h.Stops); var boardsNow = new Dictionary<string, RailAsk>(h.Boards);
        var stopLooks = Looked("stop"); var railLooks = Looked("rail"); var busLooks = Looked("bus");
        bool everyBoard = railLooks.Remove("*");
        stopsNow.UnionWith(stopLooks);
        foreach (var key in railLooks)
            if (!boardsNow.ContainsKey(key)) { var p = key.Split('|'); boardsNow[key] = new RailAsk { Crs = p[0], To = p[1], From = p.Length > 2 ? p[2] : "" }; }
        foreach (var id in stopsNow)
        {
            bool look = (shown && stopLooks.Contains(id)) || Following("stop:" + id);
            if (look || (h.StopLeaves.ContainsKey(id) && LeaveOpen(h.StopLeaves[id], clock))) ReadArrivals(id, look);
        }
        foreach (var b in boardsNow)
        {
            bool look = (shown && (railLooks.Contains(b.Key) || (everyBoard && h.Boards.ContainsKey(b.Key)))) || Following("rail:" + b.Key);
            // While any transport tile shows, a watched train on another page is followed from when it first joins its board (2 hours).
            if (look || b.Value.Watch.Any(w => Near(w, clock.TimeOfDay, shown ? 120 : 90))) ReadBoard(b.Value, look);
        }
        foreach (var b in h.Buses.Values)
            if ((shown && busLooks.Contains(b.Atco)) || Following("bus:" + b.Atco) || LeaveOpen(b.Leaves, clock)) ReadBus(b);
        if (h.Buses.Count > 0) TimetableWanted(h.Buses.Values.Select(b => b.Region).Distinct());

        lock (gate)
        {
            // Old boards no tile asks for any more are dropped.
            foreach (var gone in stops.Keys.Where(k => !stopsNow.Contains(k)).ToList()) stops.Remove(gone);
            foreach (var gone in boards.Keys.Where(k => !boardsNow.ContainsKey(k)).ToList()) boards.Remove(gone);
            foreach (var gone in buses.Keys.Where(k => !h.Buses.ContainsKey(k)).ToList()) buses.Remove(gone);
            return J.O(
                "tfl", J.O("lines", lines, "at", statusAt == DateTime.MinValue ? 0 : Ms(statusAt), "problem", statusProblem, "key", Store.Secret("tflKey") != ""),
                "stops", stops.ToDictionary(p => p.Key, p => p.Value),
                "rail", RailState(),
                "bus", BusState());
        }
    }

    // ---------- TfL ----------

    const string TflModes = "tube,overground,elizabeth-line,dlr";
    object[] lines = new object[0];
    DateTime statusAt = DateTime.MinValue, statusTried = DateTime.MinValue;
    string statusProblem = "";
    readonly Dictionary<string, object> stops = new Dictionary<string, object>();
    readonly Dictionary<string, DateTime> stopTried = new Dictionary<string, DateTime>();
    readonly Dictionary<string, string[]> stopParts = new Dictionary<string, string[]>(); // a hub or bus stop group -> its own stops

    static string Tfl(string path)
    {
        var key = Store.Secret("tflKey").Trim();
        var url = TransportWeb.Base("tfl", "https://api.tfl.gov.uk") + path;
        if (key != "") url += (url.Contains("?") ? "&" : "?") + "app_key=" + Uri.EscapeDataString(key);
        return TransportWeb.Send("GET", url, null, null, 12000);
    }

    static string CleanStop(string id) { id = (id ?? "").Trim().ToUpperInvariant(); return Regex.IsMatch(id, "^[0-9A-Z]{4,16}$") ? id : ""; }

    static string TflProblem(Exception e)
    {
        var f = e as HttpFail;
        if (f != null && f.Status == 429) return "TfL is busy (too many requests). A free TfL key raises the limit.";
        if (f != null && (f.Status == 401 || f.Status == 403)) return "TfL did not accept the key.";
        if (f != null) return "TfL answered with an error (" + f.Status + ").";
        return "Could not reach TfL.";
    }

    void ReadStatus()
    {
        statusTried = DateTime.UtcNow;
        try
        {
            var data = TransportWeb.Arr(J.Parse(Tfl("/Line/Mode/" + TflModes + "/Status")));
            var list = new List<object>();
            foreach (var l in data)
            {
                var statuses = J.A(l, "lineStatuses");
                // The worst status first (TfL's codes are not in order: see SevRank).
                var worst = statuses.OrderBy(s => SevRank((int)J.N(s, "statusSeverity"))).FirstOrDefault();
                var reasons = statuses.Select(s => Regex.Replace(J.S(s, "reason"), @"\s+", " ").Trim()).Where(r => r != "").Distinct().ToArray();
                list.Add(J.O("id", J.S(l, "id"), "name", J.S(l, "name"), "mode", J.S(l, "modeName"),
                    "sev", worst == null ? 10 : (int)J.N(worst, "statusSeverity"),
                    "status", worst == null ? "Good Service" : J.S(worst, "statusSeverityDescription"),
                    "also", statuses.Select(s => J.S(s, "statusSeverityDescription")).Distinct().Where(x => worst == null || x != J.S(worst, "statusSeverityDescription")).ToArray(),
                    "reason", string.Join(" ", reasons)));
            }
            lock (gate) { lines = list.ToArray(); statusAt = DateTime.UtcNow; statusProblem = ""; }
        }
        catch (Exception e)
        {
            lock (gate) statusProblem = TflProblem(e);
            if (!(e is WebException || e is HttpFail)) Log.Write("transport: TfL status " + e.Message);
        }
    }

    // 0 worst ... 4 fine, the same as the panel's TR_SEV_RANK (transport.js): 16 Not Running is as bad as 1 Closed,
    // 13 No Step Free Access and 19 Information are notes, 20 Service Closed is a line shut for the night.
    internal static int SevRank(int sev)
    {
        switch (sev)
        {
            case 1: case 2: case 16: return 0;
            case 3: case 4: case 5: case 6: case 11: return 1;
            case 13: case 19: return 3;
            case 10: case 18: case 20: return 4;
            default: return 2;
        }
    }

    // A station hub (HUB...) or a bus stop group (490G...) has no arrivals of its own: its stations or stops do.
    string[] Parts(string id)
    {
        lock (gate) { string[] had; if (stopParts.TryGetValue(id, out had)) return had; }
        string[] parts = { id };
        if (id.StartsWith("HUB") || id.StartsWith("490G"))
        {
            var o = J.Parse(Tfl("/StopPoint/" + id));
            var found = new List<string>();
            Action<object> walk = null;
            walk = s =>
            {
                var type = J.S(s, "stopType");
                var modes = J.A(s, "modes").OfType<string>().ToArray();
                bool tflStation = (type == "NaptanMetroStation" || type == "NaptanRailStation") && modes.Any(m => TflModes.Split(',').Contains(m));
                bool busStop = id.StartsWith("490G") && type == "NaptanPublicBusCoachTram" && J.A(s, "lines").Length > 0;
                if (tflStation || busStop) { found.Add(J.S(s, "naptanId")); if (tflStation) return; }
                foreach (var kid in J.A(s, "children")) walk(kid);
            };
            walk(o);
            if (found.Count > 0) parts = found.Distinct().Take(6).ToArray();
        }
        lock (gate) stopParts[id] = parts;
        return parts;
    }

    static readonly Regex StationWords = new Regex(@"\s+(Underground|Rail|DLR|Elizabeth line|Overground)?\s*Station$|\s+\(.*?\)$", RegexOptions.IgnoreCase);
    internal static string ShortStation(string s) { return StationWords.Replace(s ?? "", "").Trim(); }

    // What TfL says is wrong at these stops in a stretch of time (closures, lifts, platforms): { text, from, to }, each
    // text once. The stops of one hub are asked for together.
    internal static object[] ParseStopNews(object data, DateTime from, DateTime to)
    {
        var list = new List<object>(); var had = new HashSet<string>();
        foreach (var x in TransportWeb.Arr(data))
        {
            var text = Regex.Replace(J.S(x, "description"), @"\s+", " ").Trim();
            DateTime a = Utc(J.S(x, "fromDate")), b = Utc(J.S(x, "toDate"));
            if (text == "" || (a != DateTime.MinValue && a > to) || (b != DateTime.MinValue && b < from) || !had.Add(text)) continue;
            list.Add(J.O("text", text.Length > 700 ? text.Substring(0, 700) + "..." : text, "place", ShortStation(J.S(x, "commonName")), "from", a == DateTime.MinValue ? 0 : Ms(a), "to", b == DateTime.MinValue ? 0 : Ms(b)));
        }
        return list.Take(6).ToArray();
    }
    static DateTime Utc(string s)
    {
        DateTime d;
        return DateTime.TryParse(s, CultureInfo.InvariantCulture, DateTimeStyles.AdjustToUniversal | DateTimeStyles.AssumeUniversal, out d) ? d : DateTime.MinValue;
    }

    readonly Dictionary<string, object[]> stopNews = new Dictionary<string, object[]>();
    readonly Dictionary<string, DateTime> stopNewsAt = new Dictionary<string, DateTime>();
    // Read again every 20 minutes at most, only while the board is on a screen.
    object[] StopNews(string id, bool shown)
    {
        object[] had; DateTime at;
        lock (gate) { stopNews.TryGetValue(id, out had); if (!shown || (stopNewsAt.TryGetValue(id, out at) && (DateTime.UtcNow - at).TotalMinutes < 20)) return had ?? new object[0]; stopNewsAt[id] = DateTime.UtcNow; }
        try
        {
            var got = ParseStopNews(J.Parse(Tfl("/StopPoint/" + string.Join(",", Parts(id)) + "/Disruption")), DateTime.UtcNow, DateTime.UtcNow);
            lock (gate) stopNews[id] = got;
            return got;
        }
        catch (Exception) { return had ?? new object[0]; } // the departures matter more: no notice, no problem shown
    }

    // Works on the lines over the next days, by date range, for the "Planned works" list. Kept half an hour.
    const string TflLineIds = "bakerloo,central,circle,district,hammersmith-city,jubilee,metropolitan,northern,piccadilly,victoria,waterloo-city,elizabeth,dlr,liberty,lioness,mildmay,suffragette,weaver,windrush";
    object[] planned; DateTime plannedAt = DateTime.MinValue;
    internal static object[] ParsePlanned(object data)
    {
        var list = new List<object>();
        foreach (var l in TransportWeb.Arr(data))
        {
            var had = new HashSet<string>();
            foreach (var s in J.A(l, "lineStatuses"))
            {
                int sev = (int)J.N(s, "statusSeverity");
                var reason = Regex.Replace(J.S(s, "reason"), @"\s+", " ").Trim();
                if (SevRank(sev) >= 4 || !had.Add(sev + reason)) continue;
                var periods = J.A(s, "validityPeriods").Select(p => new[] { Utc(J.S(p, "fromDate")), Utc(J.S(p, "toDate")) }).Where(p => p[0] != DateTime.MinValue && p[1] != DateTime.MinValue)
                    .Select(p => (object)new object[] { Ms(p[0]), Ms(p[1]) }).ToArray();
                list.Add(J.O("id", J.S(l, "id"), "name", J.S(l, "name"), "mode", J.S(l, "modeName"), "sev", sev, "status", J.S(s, "statusSeverityDescription"), "reason", reason, "periods", periods));
            }
        }
        return list.ToArray();
    }
    object Planned(object[] ids)
    {
        object[] works;
        lock (gate) works = (DateTime.UtcNow - plannedAt).TotalMinutes < 30 ? planned : null;
        if (works == null)
        {
            try
            {
                Func<int, string> day = n => DateTime.Now.AddDays(n).ToString("yyyy-MM-dd", CultureInfo.InvariantCulture);
                works = ParsePlanned(J.Parse(Tfl("/Line/" + TflLineIds + "/Status/" + day(0) + "/to/" + day(8))));
            }
            catch (Exception e) { throw new TransportProblem(TflProblem(e)); }
            lock (gate) { planned = works; plannedAt = DateTime.UtcNow; }
        }
        // Closures and lifts at the stops on this panel's tiles, now and over the same days.
        var stopsOut = new object[0]; bool stopsRead = true;
        var parts = new List<string>();
        try
        {
            foreach (var id in ids.OfType<string>().Select(CleanStop).Where(x => x != "").Distinct().Take(12)) parts.AddRange(Parts(id));
            if (parts.Count > 0) stopsOut = ParseStopNews(J.Parse(Tfl("/StopPoint/" + string.Join(",", parts.Distinct().Take(20)) + "/Disruption")), DateTime.UtcNow, DateTime.UtcNow.AddDays(8));
        }
        catch (Exception) { stopsRead = false; }
        return J.O("works", works, "stops", stopsOut, "asked", parts.Count, "stopsRead", stopsRead);
    }

    // The coming stops of one train or bus, soonest first. TfL's vehicle numbers repeat between lines, so the line counts too.
    internal static object[] ParseVehicle(object data, string line)
    {
        return TransportWeb.Arr(data).Where(x => J.S(x, "lineId") == line).Select(x => new { x, at = Utc(J.S(x, "expectedArrival")) }).Where(x => x.at != DateTime.MinValue)
            .OrderBy(x => x.at).GroupBy(x => J.S(x.x, "naptanId")).Select(g => g.First()).Take(30)
            .Select(x => (object)J.O("id", J.S(x.x, "naptanId"), "name", ShortStation(J.S(x.x, "stationName")), "platform", J.S(x.x, "platformName"), "at", Ms(x.at))).ToArray();
    }
    static object[] Vehicle(string id, string line)
    {
        if (!Regex.IsMatch(id, @"^[0-9A-Za-z_\-]{1,24}$")) return new object[0];
        try { return ParseVehicle(J.Parse(Tfl("/Vehicle/" + id + "/Arrivals")), line); }
        catch (Exception) { return new object[0]; } // not every train has one: the list is simply left out
    }

    void ReadArrivals(string id, bool shown)
    {
        lock (gate) { DateTime t; if (stopTried.TryGetValue(id, out t) && (DateTime.UtcNow - t).TotalSeconds < 30) return; stopTried[id] = DateTime.UtcNow; }
        try
        {
            var list = new List<Dictionary<string, object>>();
            string name = "";
            foreach (var part in Parts(id))
                foreach (var x in TransportWeb.Arr(J.Parse(Tfl("/StopPoint/" + part + "/Arrivals"))))
                {
                    if (name == "") name = ShortStation(J.S(x, "stationName"));
                    DateTime when;
                    if (!DateTime.TryParse(J.S(x, "expectedArrival"), CultureInfo.InvariantCulture, DateTimeStyles.AdjustToUniversal | DateTimeStyles.AssumeUniversal, out when)) continue;
                    var dest = ShortStation(J.S(x, "destinationName"));
                    if (dest == "") dest = J.S(x, "towards");
                    list.Add(J.O("line", J.S(x, "lineName"), "lineId", J.S(x, "lineId"), "mode", J.S(x, "modeName"), "dest", dest,
                        "towards", J.S(x, "towards"), "platform", J.S(x, "platformName"), "at", Ms(when), "where", J.S(x, "currentLocation"),
                        "dir", J.S(x, "direction"), "vehicle", J.S(x, "vehicleId")));
                }
            // TfL sometimes lists the same train twice (once per platform view): one row each, soonest first.
            var rows = list.GroupBy(r => J.S(r, "lineId") + "|" + J.S(r, "vehicle") + "|" + J.S(r, "dest") + "|" + (J.S(r, "vehicle") == "" ? J.S(r, "at") : ""))
                .Select(g => g.OrderBy(r => J.N(r, "at")).First()).OrderBy(r => J.N(r, "at")).Take(40).Cast<object>().ToArray();
            var news = StopNews(id, shown);
            lock (gate) stops[id] = J.O("name", name, "at", Ms(DateTime.UtcNow), "problem", "", "arrivals", rows, "news", news);
        }
        catch (Exception e)
        {
            lock (gate)
            {
                object had;
                var d = stops.TryGetValue(id, out had) ? new Dictionary<string, object>((Dictionary<string, object>)had) : J.O("name", "", "at", 0, "arrivals", new object[0]);
                d["problem"] = TflProblem(e);
                stops[id] = d;
            }
            if (!(e is WebException || e is HttpFail)) Log.Write("transport: TfL arrivals " + e.Message);
        }
    }

    // TfL's stop search: stations and bus stops by name ("Liverpool Street", "Oxford Circus").
    object[] TflSearch(string q, string kind)
    {
        q = (q ?? "").Trim();
        if (q.Length < 2) return new object[0];
        var modes = kind == "bus" ? "bus" : TflModes + ",bus";
        var o = J.Parse(Tfl("/StopPoint/Search/" + Uri.EscapeDataString(q) + "?modes=" + modes + "&maxResults=20"));
        return J.A(o, "matches").Take(20).Select(m => (object)J.O("id", J.S(m, "id"), "name", J.S(m, "name"),
            "modes", J.A(m, "modes").OfType<string>().Where(x => x != "national-rail" && x != "national-rail-gb").ToArray(),
            "towards", J.S(m, "towards"), "indicator", J.S(m, "stopLetter"))).ToArray();
    }

    // ---------- What the panel asks for ----------

    public override object Do(string action, object a)
    {
        switch (action)
        {
            case "tflSearch": return TflSearch(J.S(a, "q"), J.S(a, "kind"));
            case "railSearch": return RailSearch(J.S(a, "q"));
            case "busSearch": return BusSearch(J.S(a, "q"), J.S(a, "area"));
            case "look":
            {
                var key = J.S(a, "key");
                if (!LookOk(key)) throw new ArgumentException("That is not a stop or station.");
                Look(key, J.B(a, "follow"));
                return null;
            }
            case "planned": return Planned(J.A(a, "stops"));
            case "vehicle": return Vehicle(J.S(a, "id"), J.S(a, "line"));
            case "busTrip": return BusTrip(J.S(a, "atco"), J.S(a, "trip"), (int)J.N(a, "day"));
            case "key":
            {
                var which = J.S(a, "which");
                var names = new Dictionary<string, string> { { "tfl", "tflKey" }, { "rail", "railKey" }, { "bods", "bodsKey" } };
                if (!names.ContainsKey(which)) throw new ArgumentException("Unknown service.");
                var key = J.S(a, "key").Trim();
                if (key.Length > 0 && !Regex.IsMatch(key, @"^[A-Za-z0-9_\-]{16,128}$")) throw new ArgumentException("That does not look like a key: copy it again, without spaces.");
                Store.SetSecret(names[which], key);
                lock (gate) { stopTried.Clear(); statusAt = DateTime.MinValue; boardTried.Clear(); busTried.Clear(); }
                Log.Write("transport: " + which + " key " + (key == "" ? "removed" : "saved"));
                Refresh();
                return null;
            }
            case "refresh":
                lock (gate) { stopTried.Clear(); statusAt = DateTime.MinValue; statusTried = DateTime.MinValue; boardTried.Clear(); busTried.Clear(); }
                Refresh();
                return null;
        }
        return base.Do(action, a);
    }
}

// ---------- Outgoing requests for transport: own headers, compressed answers, and a local mock for tests ----------

static class TransportWeb
{
    // A JSON array (J.A needs a path).
    public static object[] Arr(object o) { return o as object[] ?? new object[0]; }

    // Tests only: XCC_TRANSPORT_MOCK=http://127.0.0.1:<port> sends the APIs named in XCC_TRANSPORT_MOCK_APIS (by default
    // all but TfL and NaPTAN, which are free to call live) to a mock on this PC. Anything not on this PC is ignored.
    public static string Base(string api, string real)
    {
        var mock = Environment.GetEnvironmentVariable("XCC_TRANSPORT_MOCK");
        Uri u;
        if (string.IsNullOrEmpty(mock) || !Uri.TryCreate(mock, UriKind.Absolute, out u) || !u.IsLoopback) return real;
        var apis = Environment.GetEnvironmentVariable("XCC_TRANSPORT_MOCK_APIS");
        if (string.IsNullOrEmpty(apis)) apis = "rail,bods,gtfs,google,tomtom,ors";
        return apis.Split(',').Select(x => x.Trim()).Contains(api) ? mock.TrimEnd('/') + "/" + api : real;
    }

    public static string Send(string method, string url, string body = null, Dictionary<string, string> headers = null, int timeout = 12000)
    {
        var r = (HttpWebRequest)WebRequest.Create(url);
        r.Method = method;
        r.Timeout = r.ReadWriteTimeout = timeout;
        r.AutomaticDecompression = DecompressionMethods.GZip | DecompressionMethods.Deflate;
        r.UserAgent = "XeneonControlCenter/1.0";
        r.Accept = "application/json";
        if (r.RequestUri.IsLoopback) r.Proxy = null;
        // Accept is a property, not a free header (setting it through Headers throws): a caller's own Accept goes there.
        if (headers != null) foreach (var p in headers) { if (p.Key.Equals("Accept", StringComparison.OrdinalIgnoreCase)) r.Accept = p.Value; else r.Headers[p.Key] = p.Value; }
        if (body != null)
        {
            var data = Encoding.UTF8.GetBytes(body);
            r.ContentType = "application/json";
            r.ContentLength = data.Length;
            using (var s = r.GetRequestStream()) s.Write(data, 0, data.Length);
        }
        try
        {
            using (var res = r.GetResponse())
            using (var reader = new StreamReader(res.GetResponseStream(), Encoding.UTF8)) return reader.ReadToEnd();
        }
        catch (WebException e)
        {
            var res = e.Response as HttpWebResponse;
            if (res == null) throw;
            using (res)
            using (var reader = new StreamReader(res.GetResponseStream(), Encoding.UTF8))
            {
                var text = reader.ReadToEnd();
                throw new HttpFail((int)res.StatusCode, text.Length > 2000 ? text.Substring(0, 2000) : text);
            }
        }
    }

    // A large file straight to disk (bus timetables), through a ".part" file so a broken download never counts.
    public static void Download(string url, string file, int timeout = 600000)
    {
        var r = (HttpWebRequest)WebRequest.Create(url);
        r.Timeout = 30000;
        r.ReadWriteTimeout = timeout;
        r.UserAgent = "XeneonControlCenter/1.0";
        if (r.RequestUri.IsLoopback) r.Proxy = null;
        try
        {
            using (var res = r.GetResponse())
            using (var s = res.GetResponseStream())
            using (var f = File.Create(file + ".part")) s.CopyTo(f);
        }
        catch (WebException e)
        {
            var res = e.Response as HttpWebResponse;
            if (res == null) throw;
            using (res) throw new HttpFail((int)res.StatusCode, "");
        }
        if (File.Exists(file)) File.Delete(file);
        File.Move(file + ".part", file);
    }
}
