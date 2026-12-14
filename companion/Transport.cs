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
// It reads only while a screen shows a transport tile or bar part (Service.Shown), except what pop-ups need: line
// status while a status tile has pop-ups on, and a watched train's board from 90 minutes before it leaves.

partial class TransportService : Service
{
    public TransportService() : base("transport", 5000) { Instance = this; }
    public static TransportService Instance;

    readonly object gate = new object();

    // ---------- What the layout asks for ----------
    internal class Holders
    {
        public bool Status, StatusAlerts;                                    // line status shown / pop-ups on
        public HashSet<string> Stops = new HashSet<string>();                // TfL stop ids with an arrivals board
        public Dictionary<string, RailAsk> Boards = new Dictionary<string, RailAsk>(); // "CRS|TO" -> board
        public Dictionary<string, BusAsk> Buses = new Dictionary<string, BusAsk>();   // ATCO code -> stop
    }
    internal class RailAsk { public string Crs, To; public List<TimeSpan> Watch = new List<TimeSpan>(); }
    internal class BusAsk { public string Atco, Region; }
    Holders holders = new Holders();
    int holdersRev = -1;

    // Walks every panel's tiles (folders too) and top bar parts.
    static IEnumerable<object> LayoutItems()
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
                    if (kind == "railBoard" && !J.B(t, "noPopups")) ask.Watch.AddRange(WatchTimes(J.S(t, "myTrains")));
                    break;
                }
                case "busStop":
                {
                    var atco = J.S(t, "atco").Trim().ToUpperInvariant();
                    if (!Regex.IsMatch(atco, "^[0-9A-Z]{6,14}$") || h.Buses.Count >= 8) break;
                    h.Buses[atco] = new BusAsk { Atco = atco, Region = BusRegion(J.S(t, "region"), atco) };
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
            if (h.StatusAlerts) return true;
            var now = DateTime.Now.TimeOfDay;
            return h.Boards.Values.Any(b => b.Watch.Any(w => Near(w, now)));
        }
    }

    // From 90 minutes before a watched time to 30 minutes after it (across midnight too).
    internal static bool Near(TimeSpan watch, TimeSpan now)
    {
        var diff = (watch - now).TotalMinutes;
        if (diff < -720) diff += 1440;
        if (diff > 720) diff -= 1440;
        return diff <= 90 && diff >= -30;
    }

    static long Ms(DateTime utc) { return (long)(utc - new DateTime(1970, 1, 1, 0, 0, 0, DateTimeKind.Utc)).TotalMilliseconds; }

    // ---------- Reading: each source on its own clock ----------

    protected override object Read()
    {
        var h = Sync();
        bool shown = Shown;
        var now = DateTime.UtcNow;
        if (h.Status && (shown || h.StatusAlerts) && (now - statusAt).TotalSeconds >= (shown ? 60 : 120) && (now - statusTried).TotalSeconds >= 30) ReadStatus();
        if (shown) foreach (var id in h.Stops) ReadArrivals(id);
        foreach (var b in h.Boards.Values)
            if (shown || b.Watch.Any(w => Near(w, DateTime.Now.TimeOfDay))) ReadBoard(b);
        if (shown) foreach (var b in h.Buses.Values) ReadBus(b);
        if (h.Buses.Count > 0) TimetableWanted(h.Buses.Values.Select(b => b.Region).Distinct());

        lock (gate)
        {
            // Old boards no tile asks for any more are dropped.
            foreach (var gone in stops.Keys.Where(k => !h.Stops.Contains(k)).ToList()) stops.Remove(gone);
            foreach (var gone in boards.Keys.Where(k => !h.Boards.ContainsKey(k)).ToList()) boards.Remove(gone);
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

    void ReadArrivals(string id)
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
            lock (gate) stops[id] = J.O("name", name, "at", Ms(DateTime.UtcNow), "problem", "", "arrivals", rows);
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
