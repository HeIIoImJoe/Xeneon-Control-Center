using System;
using System.Collections.Generic;
using System.Globalization;
using System.IO;
using System.IO.Compression;
using System.Linq;
using System.Net;
using System.Text;
using System.Text.RegularExpressions;
using System.Threading;
using System.Xml;

// ---------- Buses outside London (part of service "transport") ----------
// The Bus Open Data Service (Department for Transport):
//  - Timetables: its regional GTFS files, which download without a key. Only the trips that call at pinned stops are kept
//    (data\transport-bus-<region>.json); the big file is deleted after reading, and read again weekly or when a stop is added.
//  - Live positions (SIRI-VM): needs a free BODS key. Arrival estimates are worked out from where each bus is on its
//    trip compared with its timetable, so they are less exact than TfL's countdowns.
// Stops are found by name in NaPTAN (open data, no key), by area (Essex is 150, Southend 158, Thurrock 159).

partial class TransportService
{
    static readonly string[] BusRegions = { "south_east", "east_anglia", "east_midlands", "london", "north_east", "north_west", "south_west", "west_midlands", "yorkshire", "wales", "scotland" };

    internal static string BusRegion(string chosen, string atco)
    {
        if (BusRegions.Contains(chosen)) return chosen;
        if (atco.StartsWith("490")) return "london";
        return "south_east"; // Essex, Southend and Thurrock (150, 158, 159) are in BODS's South East file
    }

    readonly Dictionary<string, object> buses = new Dictionary<string, object>();
    readonly Dictionary<string, DateTime> busTried = new Dictionary<string, DateTime>();

    // ---------- Timetables ----------

    internal class TTrip { public string Id, Route, Headsign, Service; public int Dir; public List<string> Stops = new List<string>(); public List<int> Secs = new List<int>(); }
    internal class TService { public bool[] Days = new bool[7]; public int Start, End; public HashSet<int> Add = new HashSet<int>(), Remove = new HashSet<int>(); }
    internal class Timetable
    {
        public string Region; public DateTime Built; public HashSet<string> Covers = new HashSet<string>();
        public Dictionary<string, double[]> Where = new Dictionary<string, double[]>(); // stop -> lat, lon
        public Dictionary<string, string> Names = new Dictionary<string, string>();
        public List<TTrip> Trips = new List<TTrip>();
        public Dictionary<string, TService> Services = new Dictionary<string, TService>();
    }
    readonly Dictionary<string, Timetable> timetables = new Dictionary<string, Timetable>();
    readonly Dictionary<string, string> timetableState = new Dictionary<string, string>(); // region -> "building", "ready" or a problem
    readonly Dictionary<string, DateTime> timetableTried = new Dictionary<string, DateTime>();
    readonly HashSet<string> unreadable = new HashSet<string>(); // regions whose saved copy is missing or broken (until rebuilt)
    Thread builder;

    static string TimetableFile(string region) { return Path.Combine(Store.Dir, "transport-bus-" + region + ".json"); }

    // Starts a (re)build in the background when a region's copy is missing, a week old, or lacks a pinned stop.
    void TimetableWanted(IEnumerable<string> regions)
    {
        var h = holders;
        foreach (var region in regions)
        {
            var want = new HashSet<string>(h.Buses.Values.Where(b => b.Region == region).Select(b => b.Atco));
            Timetable t;
            lock (gate)
            {
                if (!timetables.TryGetValue(region, out t) && !unreadable.Contains(region))
                {
                    t = LoadTimetable(region);
                    if (t != null) timetables[region] = t; else unreadable.Add(region); // read once: a rebuild replaces it
                }
                bool fresh = t != null && (DateTime.Now - t.Built).TotalDays < 7 && want.All(s => t.Covers.Contains(s));
                if (fresh) continue;
                if (builder != null && builder.IsAlive) return;
                DateTime last;
                // After a failure, wait 30 minutes; for a new stop, 2 minutes between builds.
                bool failed = timetableState.ContainsKey(region) && timetableState[region] != "ready" && timetableState[region] != "building";
                if (timetableTried.TryGetValue(region, out last) && (DateTime.UtcNow - last).TotalMinutes < (failed ? 30 : 2)) continue;
                timetableTried[region] = DateTime.UtcNow;
                timetableState[region] = "building";
                var r = region;
                builder = new Thread(() => BuildTimetable(r, want)) { IsBackground = true, Name = "transport timetable", Priority = ThreadPriority.BelowNormal };
                builder.Start();
                return;
            }
        }
    }

    Timetable LoadTimetable(string region)
    {
        try
        {
            var file = TimetableFile(region);
            if (!File.Exists(file)) return null;
            var o = J.Parse(File.ReadAllText(file));
            var t = new Timetable { Region = region, Built = DateTime.Parse(J.S(o, "built"), CultureInfo.InvariantCulture, DateTimeStyles.RoundtripKind) };
            foreach (var s in J.A(o, "covers")) t.Covers.Add((string)s);
            var where = J.Get(o, "where") as IDictionary<string, object>;
            if (where != null) foreach (var p in where) { var a = (object[])p.Value; t.Where[p.Key] = new[] { Convert.ToDouble(a[0], CultureInfo.InvariantCulture), Convert.ToDouble(a[1], CultureInfo.InvariantCulture) }; }
            var names = J.Get(o, "names") as IDictionary<string, object>;
            if (names != null) foreach (var p in names) t.Names[p.Key] = Convert.ToString(p.Value);
            foreach (var x in J.A(o, "trips"))
                t.Trips.Add(new TTrip { Id = J.S(x, "id"), Route = J.S(x, "r"), Headsign = J.S(x, "h"), Service = J.S(x, "s"), Dir = (int)J.N(x, "d"),
                    Stops = J.A(x, "st").Select(v => (string)v).ToList(), Secs = J.A(x, "t").Select(v => Convert.ToInt32(v, CultureInfo.InvariantCulture)).ToList() });
            var services = J.Get(o, "services") as IDictionary<string, object>;
            if (services != null)
                foreach (var p in services)
                    t.Services[p.Key] = new TService { Days = J.A(p.Value, "days").Select(v => (bool)v).ToArray(), Start = (int)J.N(p.Value, "start"), End = (int)J.N(p.Value, "end"),
                        Add = new HashSet<int>(J.A(p.Value, "add").Select(v => Convert.ToInt32(v, CultureInfo.InvariantCulture))), Remove = new HashSet<int>(J.A(p.Value, "remove").Select(v => Convert.ToInt32(v, CultureInfo.InvariantCulture))) };
            lock (gate) timetableState[region] = "ready";
            return t;
        }
        catch (Exception e) { Log.Write("transport: bus timetable copy unreadable: " + e.Message); return null; }
    }

    void BuildTimetable(string region, HashSet<string> want)
    {
        var zip = Path.Combine(Store.Dir, "transport-gtfs-" + region + ".zip");
        try
        {
            var watch = System.Diagnostics.Stopwatch.StartNew();
            TransportWeb.Download(TransportWeb.Base("gtfs", "https://data.bus-data.dft.gov.uk") + "/timetable/download/gtfs-file/" + region + "/", zip, 1800000);
            var t = ReadGtfs(zip, region, want);
            File.WriteAllText(TimetableFile(region), J.Text(J.O("built", t.Built.ToString("o"), "covers", t.Covers.ToArray(),
                "where", t.Where.ToDictionary(p => p.Key, p => (object)new object[] { p.Value[0], p.Value[1] }),
                "names", t.Names.ToDictionary(p => p.Key, p => (object)p.Value),
                "trips", t.Trips.Select(x => (object)J.O("id", x.Id, "r", x.Route, "h", x.Headsign, "s", x.Service, "d", x.Dir, "st", x.Stops.ToArray(), "t", x.Secs.Cast<object>().ToArray())).ToArray(),
                "services", t.Services.ToDictionary(p => p.Key, p => (object)J.O("days", p.Value.Days.Cast<object>().ToArray(), "start", p.Value.Start, "end", p.Value.End,
                    "add", p.Value.Add.Cast<object>().ToArray(), "remove", p.Value.Remove.Cast<object>().ToArray())))));
            lock (gate) { timetables[region] = t; timetableState[region] = "ready"; unreadable.Remove(region); }
            Log.Write("transport: bus timetable " + region + " read in " + (int)watch.Elapsed.TotalSeconds + " s (" + t.Trips.Count + " trips)");
        }
        catch (Exception e)
        {
            lock (gate) timetableState[region] = e is WebException || e is HttpFail ? "The bus timetable did not download. Trying again later." : "The bus timetable could not be read.";
            Log.Write("transport: bus timetable " + region + ": " + e.Message);
        }
        finally
        {
            try { if (File.Exists(zip)) File.Delete(zip); if (File.Exists(zip + ".part")) File.Delete(zip + ".part"); } catch (IOException) { }
            Refresh();
        }
    }

    // Reads only what the pinned stops need from a GTFS zip.
    internal static Timetable ReadGtfs(string zip, string region, HashSet<string> want)
    {
        var t = new Timetable { Region = region, Built = DateTime.Now };
        using (var z = ZipFile.OpenRead(zip))
        {
            Func<string, IEnumerable<string>> lines = name =>
            {
                var e = z.GetEntry(name);
                return e == null ? Enumerable.Empty<string>() : ReadLines(e);
            };
            // 1. Every trip that calls at a pinned stop, with all its stops (its timetable is how a live bus's lateness is worked out).
            var kept = new Dictionary<string, TTrip>();
            string curId = null; var cur = new List<KeyValuePair<string, int>>(); bool hits = false;
            Action flush = () =>
            {
                if (curId != null && hits)
                {
                    TTrip had;
                    if (!kept.TryGetValue(curId, out had)) kept[curId] = had = new TTrip { Id = curId };
                    foreach (var p in cur) { had.Stops.Add(p.Key); had.Secs.Add(p.Value); }
                }
                cur.Clear(); hits = false;
            };
            Dictionary<string, int> col = null;
            foreach (var line in lines("stop_times.txt"))
            {
                if (col == null) { col = Header(line); continue; }
                var f = FirstFields(line, 6);
                if (f == null) continue;
                var trip = f[col["trip_id"]];
                if (trip != curId)
                {

                    flush(); curId = trip;
                }
                var stop = f[col["stop_id"]];
                int secs = Secs(f[col["departure_time"]]);
                if (secs < 0) secs = Secs(f[col["arrival_time"]]);
                if (secs < 0) continue;
                int seq; int.TryParse(f[col["stop_sequence"]], out seq);
                cur.Add(new KeyValuePair<string, int>(stop, secs));
                if (want.Contains(stop)) hits = true;
            }
            flush();
            // In stop order, whichever order the file had.
            foreach (var x in kept.Values)
            {
                var order = Enumerable.Range(0, x.Stops.Count).OrderBy(i => x.Secs[i]).ToList();
                x.Stops = order.Select(i => x.Stops[i]).ToList();
                x.Secs = order.Select(i => x.Secs[i]).ToList();
            }

            // 2. Their routes, headsigns and services.
            var routes = new Dictionary<string, string>();
            col = null;
            foreach (var line in lines("trips.txt"))
            {
                if (col == null) { col = Header(line); continue; }
                var f = Csv(line);
                TTrip x;
                if (f.Count < col.Count || !kept.TryGetValue(f[col["trip_id"]], out x)) continue;
                x.Route = f[col["route_id"]]; x.Service = f[col["service_id"]];
                x.Headsign = col.ContainsKey("trip_headsign") ? f[col["trip_headsign"]] : "";
                int d; x.Dir = col.ContainsKey("direction_id") && int.TryParse(f[col["direction_id"]], out d) ? d : 0;
                routes[x.Route] = "";
            }
            col = null;
            foreach (var line in lines("routes.txt"))
            {
                if (col == null) { col = Header(line); continue; }
                var f = Csv(line);
                if (f.Count < col.Count || !routes.ContainsKey(f[col["route_id"]])) continue;
                var name = f[col["route_short_name"]];
                routes[f[col["route_id"]]] = name != "" ? name : col.ContainsKey("route_long_name") ? f[col["route_long_name"]] : "";
            }
            foreach (var x in kept.Values) x.Route = x.Route != null && routes.ContainsKey(x.Route) ? routes[x.Route] : "";
            t.Trips = kept.Values.Where(x => x.Service != null).ToList();

            var services = new HashSet<string>(t.Trips.Select(x => x.Service));
            col = null;
            foreach (var line in lines("calendar.txt"))
            {
                if (col == null) { col = Header(line); continue; }
                var f = Csv(line);
                if (f.Count < col.Count || !services.Contains(f[col["service_id"]])) continue;
                var s = new TService { Start = DateNum(f[col["start_date"]]), End = DateNum(f[col["end_date"]]) };
                var names = new[] { "monday", "tuesday", "wednesday", "thursday", "friday", "saturday", "sunday" };
                for (int i = 0; i < 7; i++) s.Days[i] = f[col[names[i]]] == "1";
                t.Services[f[col["service_id"]]] = s;
            }
            col = null;
            foreach (var line in lines("calendar_dates.txt"))
            {
                if (col == null) { col = Header(line); continue; }
                var f = Csv(line);
                if (f.Count < col.Count || !services.Contains(f[col["service_id"]])) continue;
                TService s;
                if (!t.Services.TryGetValue(f[col["service_id"]], out s)) t.Services[f[col["service_id"]]] = s = new TService { Start = 0, End = 0 };
                (f[col["exception_type"]] == "2" ? s.Remove : s.Add).Add(DateNum(f[col["date"]]));
            }

            // 3. Where the stops on those trips are, and the pinned stops' names.
            var needed = new HashSet<string>(t.Trips.SelectMany(x => x.Stops));
            needed.UnionWith(want);
            col = null;
            foreach (var line in lines("stops.txt"))
            {
                if (col == null) { col = Header(line); continue; }
                var f = Csv(line);
                if (f.Count < col.Count) continue;
                var id = f[col["stop_id"]];
                if (!needed.Contains(id)) continue;
                double lat, lon;
                if (double.TryParse(f[col["stop_lat"]], NumberStyles.Float, CultureInfo.InvariantCulture, out lat) && double.TryParse(f[col["stop_lon"]], NumberStyles.Float, CultureInfo.InvariantCulture, out lon))
                    t.Where[id] = new[] { lat, lon };
                t.Names[id] = f[col["stop_name"]]; // every stop on these trips, for a bus's next stops
                if (want.Contains(id)) t.Covers.Add(id);
            }
            // A pinned stop the file does not have still counts as looked for, so it is not downloaded again and again.
            foreach (var s in want) t.Covers.Add(s);
        }
        return t;
    }

    static IEnumerable<string> ReadLines(ZipArchiveEntry e)
    {
        using (var r = new StreamReader(e.Open(), Encoding.UTF8, true, 1 << 16))
        {
            string line;
            while ((line = r.ReadLine()) != null) yield return line;
        }
    }

    static Dictionary<string, int> Header(string line)
    {
        var d = new Dictionary<string, int>();
        var f = Csv(line.TrimStart('﻿'));
        for (int i = 0; i < f.Count; i++) d[f[i].Trim()] = i;
        return d;
    }

    // The first n plain fields (stop_times.txt's leading columns are never quoted in practice; quotes are stripped).
    static string[] FirstFields(string line, int n)
    {
        var result = new string[n];
        int start = 0;
        for (int i = 0; i < n; i++)
        {
            int comma = line.IndexOf(',', start);
            if (comma < 0) { if (i < 5) return null; result[i] = line.Substring(start).Trim('"'); for (int k = i + 1; k < n; k++) result[k] = ""; return result; }
            result[i] = line.Substring(start, comma - start).Trim('"');
            start = comma + 1;
        }
        return result;
    }

    internal static List<string> Csv(string line)
    {
        var result = new List<string>();
        var b = new StringBuilder();
        bool quoted = false;
        for (int i = 0; i < line.Length; i++)
        {
            var c = line[i];
            if (quoted)
            {
                if (c == '"' && i + 1 < line.Length && line[i + 1] == '"') { b.Append('"'); i++; }
                else if (c == '"') quoted = false;
                else b.Append(c);
            }
            else if (c == '"') quoted = true;
            else if (c == ',') { result.Add(b.ToString()); b.Clear(); }
            else b.Append(c);
        }
        result.Add(b.ToString());
        return result;
    }

    // "25:10:00" -> seconds after the service day's midnight (GTFS times can pass 24:00).
    internal static int Secs(string s)
    {
        var p = (s ?? "").Split(':');
        int h, m, sec;
        if (p.Length < 2 || !int.TryParse(p[0], out h) || !int.TryParse(p[1], out m)) return -1;
        if (p.Length < 3 || !int.TryParse(p[2], out sec)) sec = 0;
        return h * 3600 + m * 60 + sec;
    }

    static int DateNum(string s) { int v; return int.TryParse(s, out v) ? v : 0; }
    static int DateNum(DateTime d) { return d.Year * 10000 + d.Month * 100 + d.Day; }

    static bool Runs(TService s, DateTime day)
    {
        int n = DateNum(day);
        if (s.Remove.Contains(n)) return false;
        if (s.Add.Contains(n)) return true;
        int dow = ((int)day.DayOfWeek + 6) % 7; // Monday = 0
        return n >= s.Start && n <= s.End && s.Days[dow];
    }

    // ---------- Live positions and the board for one stop ----------

    internal class Bus { public string Line, Dir, Dest, Vehicle; public double Lat, Lon; public DateTime Origin; public DateTime At; }

    string lastBusWhy; // the last reason live bus positions failed, logged once per kind
    // The live feed answers XML only: asked for JSON (TransportWeb.Send's default) it says 406 to every request, whatever the key.
    static readonly Dictionary<string, string> BodsXml = new Dictionary<string, string> { { "Accept", "text/xml, application/xml" } };

    void ReadBus(BusAsk ask)
    {
        Timetable tt;
        string state;
        lock (gate) { timetables.TryGetValue(ask.Region, out tt); timetableState.TryGetValue(ask.Region, out state); }
        var key = Store.Secret("bodsKey").Trim();
        List<Bus> live = null;
        string problem = "";
        bool due;
        lock (gate) { DateTime t; due = !busTried.TryGetValue(ask.Atco, out t) || (DateTime.UtcNow - t).TotalSeconds >= 30; if (due) busTried[ask.Atco] = DateTime.UtcNow; }
        if (!due) return;
        double[] at = null;
        if (tt != null) tt.Where.TryGetValue(ask.Atco, out at);
        if (key != "" && at != null)
        {
            try
            {
                // About 12 km around the stop.
                var box = string.Join(",", new[] { at[1] - 0.18, at[0] - 0.11, at[1] + 0.18, at[0] + 0.11 }.Select(v => v.ToString("0.####", CultureInfo.InvariantCulture)));
                var xml = TransportWeb.Send("GET", TransportWeb.Base("bods", "https://data.bus-data.dft.gov.uk") + "/api/v1/datafeed/?boundingBox=" + box + "&api_key=" + Uri.EscapeDataString(key), null, BodsXml, 40000);
                lastBusWhy = null;
                live = ParseSiri(xml);
            }
            catch (Exception e)
            {
                var f = e as HttpFail;
                problem = f != null && (f.Status == 401 || f.Status == 403) ? "The Bus Open Data Service did not accept the key. Check it is the API key from its Account settings page (a new one can take a few minutes to work)." : f != null && f.Status == 429 ? "The Bus Open Data Service is busy (too many requests); trying again shortly." : f != null ? "Live bus positions answered with an error (" + f.Status + ")." : e is WebException && ((WebException)e).Status == WebExceptionStatus.Timeout ? "Live bus positions took too long to answer." : e is WebException ? "Could not reach live bus positions." : "Live bus positions were not understood.";
                // Why, once per kind (never the key): so "Can't reach" can be told apart from a refused key or a slow answer.
                var why = f != null ? "HTTP " + f.Status : e is WebException ? ((WebException)e).Status.ToString() : e.GetType().Name;
                lock (gate) { if (lastBusWhy != why) { lastBusWhy = why; Log.Write("transport: live bus positions failed (" + why + "): " + problem); } }
            }
        }
        var rows = tt == null ? new List<object>() : Departures(tt, ask.Atco, live, DateTime.Now);
        string name = "";
        if (tt != null) tt.Names.TryGetValue(ask.Atco, out name);
        var tstate = tt != null && tt.Covers.Contains(ask.Atco) && at == null ? "missing" : state ?? "";
        lock (gate)
            buses[ask.Atco] = J.O("atco", ask.Atco, "name", name ?? "", "region", ask.Region, "timetable", tstate, "liveOn", key != "", "live", live == null ? -1 : rows.Count(r => J.B(r, "live")),
                "at", Ms(DateTime.UtcNow), "problem", problem, "departures", rows.ToArray());
    }

    internal static List<Bus> ParseSiri(string xml)
    {
        var list = new List<Bus>();
        var doc = new XmlDocument { XmlResolver = null };
        doc.LoadXml(xml);
        var ns = new XmlNamespaceManager(doc.NameTable);
        ns.AddNamespace("s", "http://www.siri.org.uk/siri");
        foreach (XmlNode a in doc.SelectNodes("//s:VehicleActivity", ns))
        {
            var j = a.SelectSingleNode("s:MonitoredVehicleJourney", ns);
            if (j == null) continue;
            Func<XmlNode, string, string> text = (n, path) => { var x = n.SelectSingleNode(path, ns); return x == null ? "" : x.InnerText.Trim(); };
            double lat, lon;
            if (!double.TryParse(text(j, "s:VehicleLocation/s:Latitude"), NumberStyles.Float, CultureInfo.InvariantCulture, out lat)) continue;
            if (!double.TryParse(text(j, "s:VehicleLocation/s:Longitude"), NumberStyles.Float, CultureInfo.InvariantCulture, out lon)) continue;
            DateTime origin, rec;
            DateTime.TryParse(text(j, "s:OriginAimedDepartureTime"), CultureInfo.InvariantCulture, DateTimeStyles.AdjustToUniversal, out origin);
            DateTime.TryParse(text(a, "s:RecordedAtTime"), CultureInfo.InvariantCulture, DateTimeStyles.AdjustToUniversal, out rec);
            var line = text(j, "s:PublishedLineName");
            if (line == "") line = text(j, "s:LineRef");
            list.Add(new Bus { Line = line, Dir = text(j, "s:DirectionRef"), Dest = text(j, "s:DestinationName"), Vehicle = text(j, "s:VehicleRef"), Lat = lat, Lon = lon, Origin = origin, At = rec });
        }
        return list;
    }

    static double Metres(double lat1, double lon1, double lat2, double lon2)
    {
        double r = 6371000, p = Math.PI / 180;
        double dLat = (lat2 - lat1) * p, dLon = (lon2 - lon1) * p;
        double a = Math.Sin(dLat / 2) * Math.Sin(dLat / 2) + Math.Cos(lat1 * p) * Math.Cos(lat2 * p) * Math.Sin(dLon / 2) * Math.Sin(dLon / 2);
        return 2 * r * Math.Asin(Math.Min(1, Math.Sqrt(a)));
    }

    // The next departures at a stop, from the timetable, each with a live estimate when its bus is seen.
    internal static List<object> Departures(Timetable tt, string atco, List<Bus> live, DateTime now)
    {
        var rows = new List<Dictionary<string, object>>();
        var used = new HashSet<Bus>();
        // Yesterday's service day too, for trips after midnight (times past 24:00).
        foreach (var day in new[] { now.Date.AddDays(-1), now.Date })
            foreach (var x in tt.Trips)
            {
                TService s;
                if (!tt.Services.TryGetValue(x.Service, out s) || !Runs(s, day)) continue;
                for (int i = 0; i < x.Stops.Count; i++)
                {
                    if (x.Stops[i] != atco) continue;
                    if (i == x.Stops.Count - 1) continue; // the bus ends here: nothing to catch
                    var sched = day.AddSeconds(x.Secs[i]);
                    if (sched < now.AddMinutes(-30) || sched > now.AddHours(3)) continue;
                    DateTime est = DateTime.MinValue; bool seen = false, gone = false; string vehicle = ""; int nearAt = -1; double metres = -1;
                    if (live != null)
                    {
                        var start = day.AddSeconds(x.Secs[0]);
                        var bus = live.FirstOrDefault(b => !used.Contains(b) && string.Equals(b.Line, x.Route, StringComparison.OrdinalIgnoreCase)
                            && b.Origin != DateTime.MinValue && Math.Abs((b.Origin.ToLocalTime() - start).TotalMinutes) < 1.5);
                        if (bus != null)
                        {
                            used.Add(bus);
                            // The nearest stop on its trip says where it is; its timetable there says how late it is.
                            int near = -1; double best = double.MaxValue;
                            for (int k = 0; k < x.Stops.Count; k++)
                            {
                                double[] w;
                                if (!tt.Where.TryGetValue(x.Stops[k], out w)) continue;
                                var m = Metres(bus.Lat, bus.Lon, w[0], w[1]);
                                if (m < best) { best = m; near = k; }
                            }
                            if (near >= 0 && best < 3000)
                            {
                                seen = true; nearAt = near;
                                double[] here;
                                if (tt.Where.TryGetValue(atco, out here)) metres = Metres(bus.Lat, bus.Lon, here[0], here[1]);
                                vehicle = bus.Vehicle;
                                if (near > i) gone = true;
                                else
                                {
                                    var late = (now - day.AddSeconds(x.Secs[near])).TotalMinutes;
                                    // At its first stop a bus waits for its time (a layover is not running early);
                                    // on the way, a bus may run a little early.
                                    late = Math.Max(near == 0 ? 0 : -3, Math.Min(90, late));
                                    est = sched.AddMinutes(near == i ? Math.Max(0, late) : late);
                                    if (est < now) est = now;
                                }
                            }
                        }
                    }
                    if (gone) continue;
                    // Without a live bus, a scheduled time more than two minutes ago has most likely gone.
                    if (!seen && sched < now.AddMinutes(-2)) continue;
                    rows.Add(J.O("line", x.Route, "dest", x.Headsign != "" ? x.Headsign : StopName(tt, x.Stops[x.Stops.Count - 1]), "sched", Ms(sched.ToUniversalTime()),
                        "est", seen ? Ms(est.ToUniversalTime()) : 0, "live", seen, "dir", x.Dir, "vehicle", vehicle,
                        "trip", x.Id, "day", DateNum(day), "stopsAway", nearAt < 0 ? -1 : i - nearAt, "metres", Math.Round(metres)));
                }
            }
        return rows.OrderBy(r => J.B(r, "live") ? J.N(r, "est") : J.N(r, "sched")).Take(20).Cast<object>().ToList();
    }

    // One bus's stops: from where it is now (seen live) or from the pinned stop (timetable only) to the end of its trip.
    object BusTrip(string atco, string trip, int day)
    {
        Timetable tt = null; object row = null;
        lock (gate)
        {
            object board;
            if (buses.TryGetValue(atco, out board)) row = J.A(board, "departures").FirstOrDefault(r => J.S(r, "trip") == trip && (int)J.N(r, "day") == day);
            if (row != null) timetables.TryGetValue(J.S(board, "region"), out tt);
        }
        var x = tt == null ? null : tt.Trips.FirstOrDefault(t => t.Id == trip);
        if (x == null) return J.O("stops", new object[0]);
        return J.O("stops", TripStops(tt, x, atco, day, J.B(row, "live") ? J.N(row, "est") - J.N(row, "sched") : 0, (int)J.N(row, "stopsAway"), NaptanName));
    }
    internal static object[] TripStops(Timetable tt, TTrip x, string atco, int day, double lateMs, int stopsAway, Func<string, string> otherName)
    {
        var midnight = new DateTime(day / 10000, day / 100 % 100, day % 100, 0, 0, 0, DateTimeKind.Local);
        int mine = x.Stops.IndexOf(atco), from = Math.Max(0, mine - Math.Max(0, stopsAway));
        if (mine < 0) return new object[0];
        return Enumerable.Range(from, x.Stops.Count - from).Select(i =>
        {
            var name = StopName(tt, x.Stops[i]);
            var sched = Ms(midnight.AddSeconds(x.Secs[i]).ToUniversalTime());
            return (object)J.O("name", name != "" ? name : otherName(x.Stops[i]), "sched", sched, "at", sched + lateMs, "mine", i == mine);
        }).ToArray();
    }
    // Names missing from a timetable saved by an older version: from the stop list already on this PC, if it is there.
    string NaptanName(string atco)
    {
        lock (naptan)
        {
            if (naptan.Count == 0)
                foreach (var file in Directory.GetFiles(Store.Dir, "transport-naptan-*.csv"))
                    try { NaptanRows(Path.GetFileNameWithoutExtension(file).Substring(17).Replace("-", ","), file); } catch (Exception) { }
            foreach (var rows in naptan.Values) { var r = rows.FirstOrDefault(v => v[0] == atco); if (r != null) return r[1]; }
        }
        return "";
    }

    static string StopName(Timetable tt, string id) { string n; return tt.Names.TryGetValue(id, out n) ? n : ""; }

    object BusState()
    {
        return J.O("key", Store.Secret("bodsKey") != "", "stops", buses.ToDictionary(p => p.Key, p => p.Value),
            "timetables", timetableState.ToDictionary(p => p.Key, p => (object)p.Value));
    }

    // ---------- Stop search (NaPTAN, by area) ----------

    readonly Dictionary<string, List<string[]>> naptan = new Dictionary<string, List<string[]>>();

    List<string[]> NaptanRows(string area, string file)
    {
        var all = File.ReadAllLines(file, Encoding.UTF8);
        var col = Header(all[0]);
        return naptan[area] = all.Skip(1).Select(Csv).Where(f => f.Count >= col.Count && new[] { "BCT", "BCS", "BCQ" }.Contains(f[col["StopType"]]) && f[col["Status"]] != "inactive")
            .Select(f => new[] { f[col["ATCOCode"]], f[col["CommonName"]], f[col["Indicator"]], f[col["LocalityName"]], f[col["Street"]], f[col["Bearing"]] }).ToList();
    }

    object[] BusSearch(string q, string area)
    {
        q = (q ?? "").Trim();
        if (q.Length < 2) return new object[0];
        area = Regex.IsMatch(area ?? "", @"^\d{3}(,\d{3}){0,5}$") ? area : "150,158,159";
        List<string[]> rows;
        lock (naptan)
        {
            if (!naptan.TryGetValue(area, out rows))
            {
                var file = Path.Combine(Store.Dir, "transport-naptan-" + area.Replace(",", "-") + ".csv");
                if (!File.Exists(file) || (DateTime.Now - File.GetLastWriteTime(file)).TotalDays > 30)
                {
                    // An old copy still answers when the new one cannot be had.
                    try { TransportWeb.Download(TransportWeb.Base("naptan", "https://naptan.api.dft.gov.uk") + "/v1/access-nodes?dataFormat=csv&atcoAreaCodes=" + area, file, 120000); }
                    catch (Exception) { if (!File.Exists(file)) throw; }
                }
                rows = NaptanRows(area, file);
            }
        }
        var words = q.ToLowerInvariant().Split(new[] { ' ', ',' }, StringSplitOptions.RemoveEmptyEntries);
        return rows.Where(r => r[0].Equals(q, StringComparison.OrdinalIgnoreCase) || words.All(w => (r[1] + " " + r[3] + " " + r[4]).ToLowerInvariant().Contains(w)))
            .OrderBy(r => r[1].StartsWith(q, StringComparison.OrdinalIgnoreCase) ? 0 : 1).ThenBy(r => r[3]).ThenBy(r => r[1]).Take(25)
            .Select(r => (object)J.O("atco", r[0], "name", r[1], "indicator", r[2], "locality", r[3], "bearing", r[5])).ToArray();
    }
}
