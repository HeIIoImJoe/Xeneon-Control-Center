using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Globalization;
using System.IO;
using System.IO.Compression;
using System.Linq;
using System.Net;
using System.Text;
using System.Text.RegularExpressions;
using System.Xml;

// World Watch (widget\scripts\worldwatch.js): a world map of hazards, unrest, warnings, headlines, markets, aircraft and
// satellites, from public sources. Earthquakes and the ISS come from their own services (Quakes.cs, Iss.cs); this one
// reads the rest. Each source is read only while something shows it: a World Watch tile on screen with that view, or a
// pop-up showing it (the panel says so with the "see" action). With pop-ups on, the light alert sources (GDACS, the
// newest GDELT file for watch areas) are read whatever page is up. The three optional keys (NASA FIRMS, FRED, Finnhub)
// are the user's own, typed in Connections and kept in signins.bin; each is sent only to its own service.
class WorldWatchService : Service
{
    public WorldWatchService() : base("worldwatch", 5000) { Load(); }

    readonly object gate = new object();
    int seenRevision = -1;
    // What the tiles on the layout ask for.
    HashSet<string> tileViews = new HashSet<string>(), tileLayers = new HashSet<string>(), tileFeeds = new HashSet<string>(), tileRegions = new HashSet<string>();
    bool tileWeek, alerts, areaAlerts, watchAlerts, wordAlerts; // wordAlerts: a feed tile pops up headlines with its words
    // What pop-ups showed lately ("see"): view or layer -> until.
    readonly Dictionary<string, DateTime> seen = new Dictionary<string, DateTime>();
    readonly Dictionary<string, DateTime> countryWanted = new Dictionary<string, DateTime>(); // country pages open: their ETF quotes
    public override bool AlwaysOn { get { return alerts || wordAlerts || seenRevision != Store.Revision; } }

    static readonly string[] OverviewLayers = { "quakes", "natural", "fires", "conflict", "protests", "weather" };
    static readonly Dictionary<string, string[]> ViewLayers = new Dictionary<string, string[]> {
        { "conflict", new[] { "conflict" } }, { "protests", new[] { "protests" } }, { "news", new[] { "news" } }, { "markets", new[] { "markets" } },
        { "resources", new string[0] }, { "military", new string[0] }, { "sky", new[] { "aircraft", "sats" } }, { "sea", new string[0] }, { "live", new string[0] },
        { "feed", new[] { "quakes", "natural", "conflict", "protests", "weather", "news" } } };

    // ---------- The sources ----------
    public static readonly string[][] Feeds = {
        new[] { "bbc", "BBC News", "https://feeds.bbci.co.uk/news/world/rss.xml" },
        new[] { "aljazeera", "Al Jazeera", "https://www.aljazeera.com/xml/rss/all.xml" },
        new[] { "dw", "DW", "https://rss.dw.com/xml/rss-en-world" },
        new[] { "france24", "France 24", "https://www.france24.com/en/rss" },
        new[] { "un", "UN News", "https://news.un.org/feed/subscribe/en/news/all/rss.xml" },
        new[] { "npr", "NPR", "https://feeds.npr.org/1004/rss.xml" },
        new[] { "sky", "Sky News", "https://feeds.skynews.com/feeds/rss/world.xml" },
        new[] { "guardian", "The Guardian", "https://www.theguardian.com/world/rss" },
        new[] { "cbc", "CBC", "https://www.cbc.ca/webfeed/rss/rss-world" },
        new[] { "abc", "ABC News (Australia)", "https://www.abc.net.au/news/feed/2942460/rss.xml" } };
    static readonly string[] DefaultFeeds = { "bbc", "aljazeera", "dw", "france24", "un" };
    // Aircraft regions: south, west, north, east.
    static readonly Dictionary<string, double[]> Regions = new Dictionary<string, double[]> {
        { "europe", new double[] { 35, -12, 62, 32 } }, { "mideast", new double[] { 12, 30, 42, 63 } }, { "eastasia", new double[] { 18, 100, 46, 146 } },
        { "southasia", new double[] { 5, 65, 36, 97 } }, { "namerica", new double[] { 24, -125, 50, -66 } }, { "africa", new double[] { -35, -18, 37, 52 } },
        { "samerica", new double[] { -40, -82, 12, -34 } }, { "oceania", new double[] { -47, 110, -10, 180 } } };
    // Country stock funds (iShares and others), quoted from Finnhub for country pages and watched countries.
    public static readonly Dictionary<string, string> CountryFunds = new Dictionary<string, string> {
        { "gb", "EWU" }, { "jp", "EWJ" }, { "de", "EWG" }, { "fr", "EWQ" }, { "br", "EWZ" }, { "in", "INDA" }, { "cn", "MCHI" }, { "kr", "EWY" }, { "tw", "EWT" },
        { "au", "EWA" }, { "ca", "EWC" }, { "mx", "EWW" }, { "ch", "EWL" }, { "es", "EWP" }, { "it", "EWI" }, { "se", "EWD" }, { "za", "EZA" }, { "tr", "TUR" },
        { "il", "EIS" }, { "sg", "EWS" }, { "hk", "EWH" }, { "pl", "EPOL" }, { "sa", "KSA" }, { "my", "EWM" }, { "th", "THD" }, { "ph", "EPHE" }, { "id", "EIDO" },
        { "nz", "ENZL" }, { "nl", "EWN" }, { "be", "EWK" }, { "at", "EWO" }, { "dk", "EDEN" }, { "no", "NORW" }, { "fi", "EFNL" }, { "ie", "EIRL" }, { "ar", "ARGT" },
        { "cl", "ECH" }, { "pe", "EPU" }, { "co", "GXG" }, { "vn", "VNM" }, { "qa", "QAT" }, { "ae", "UAE" }, { "us", "SPY" } };

    // Every reading, as the panel gets it.
    class Src { public object Data; public DateTime At, Next; public string Error; public int Fails; }
    readonly Dictionary<string, Src> src = new Dictionary<string, Src>();
    Src S_(string name) { Src s; if (!src.TryGetValue(name, out s)) src[name] = s = new Src(); return s; }

    // GDELT hotspots: 2-degree cells, counted in 6-hour buckets, kept on disk so they last through a restart.
    class Cell { public double Lat, Lon; public string Name = "", Country = "", Domain = "", Url = ""; public long Last; public int N; public Dictionary<long, int[]> Buckets = new Dictionary<long, int[]>(); }
    Dictionary<string, Cell> cells = new Dictionary<string, Cell>();
    List<long[]> done = new List<long[]>(); // read stretches of 15-minute files [from, to] in ms
    const long Step = 15 * 60000, Bucket = 6 * 3600000L, Keep = 7 * 24 * 3600000L;
    DateTime savedAt = DateTime.MinValue; bool dirty;
    static string StoreFile { get { return Path.Combine(Store.Dir, "worldwatch.json"); } }

    // ---------- What is wanted ----------
    void Sync()
    {
        if (seenRevision == Store.Revision) return;
        seenRevision = Store.Revision;
        var views = new HashSet<string>(); var layers = new HashSet<string>(); var feeds = new HashSet<string>(); var regions = new HashSet<string>();
        bool week = false, loud = false, areas = false, watching = false, words = false; var symbols = new List<string>();
        var panels = J.Get(Store.Config, "panels") as IDictionary<string, object>;
        var tiles = panels == null ? new List<object>() : panels.Values.SelectMany(p => J.A(p, "tiles")).ToList();
        foreach (var t in tiles)
        {
            var type = J.S(t, "type");
            if (type != "worldwatch" && type != "worldfeed" && type != "worldmarkets" && type != "worldlive") continue;
            var view = type == "worldfeed" ? "feed" : type == "worldmarkets" ? "markets" : type == "worldlive" ? "live" : J.S(t, "view");
            if (view == "") view = "overview";
            views.Add(view);
            if (view == "overview") { foreach (var l in OverviewLayers) if (l == "protests" ? J.B(t, "protests") : !J.B(t, "no" + char.ToUpper(l[0]) + l.Substring(1))) layers.Add(l); }
            else if (ViewLayers.ContainsKey(view)) foreach (var l in ViewLayers[view]) layers.Add(l);
            if (view == "news" || view == "feed" || type == "worldwatch") foreach (var f in TileFeeds(t)) feeds.Add(f);
            regions.Add(Regions.ContainsKey(J.S(t, "region")) ? J.S(t, "region") : "europe");
            if (J.S(t, "range") == "7d") week = true;
            if (type == "worldmarkets") symbols.AddRange(Symbols(J.S(t, "symbols")));
            // A feed's pop-ups are off unless turned on: red alerts, and its own watch list.
            if (type == "worldfeed")
            {
                if (J.B(t, "popRed")) loud = true;
                if (J.S(t, "words").Trim().Length > 1) words = true;
                if (Regex.IsMatch(J.S(t, "watch"), "[A-Za-z]{2}")) { loud = true; watching = true; }
            }
            if (type != "worldwatch") continue;
            // Pop-ups (on unless turned off): red alerts; a watch list; watch areas.
            if (!J.B(t, "noPopRed")) loud = true;
            if (!J.B(t, "noPopWatch") && Regex.IsMatch(J.S(t, "watch"), "[A-Za-z]{2}")) { loud = true; watching = true; }
            if (!J.B(t, "noPopAreas") && J.S(t, "areas").Trim().Length > 0) areas = true;
        }
        symbols = symbols.Distinct().Take(12).ToList();
        lock (gate)
        {
            if (symbols.Except(tileSymbols).Any()) S_("markets").Next = DateTime.MinValue;
            tileSymbols = symbols;
        }
        lock (gate) { tileViews = views; tileLayers = layers; tileFeeds = feeds; tileRegions = regions; tileWeek = week; alerts = loud || areas; wordAlerts = words; areaAlerts = areas || watching; watchAlerts = watching; }
    }
    // The user's own symbols on a Markets tile ("AAPL, MSFT").
    List<string> tileSymbols = new List<string>();
    internal static IEnumerable<string> Symbols(string text)
    {
        return Regex.Split((text ?? "").ToUpperInvariant(), @"[\s,;]+").Where(s => Regex.IsMatch(s, @"^[A-Z0-9][A-Z0-9.\-]{0,11}$")).Distinct().Take(12);
    }
    static IEnumerable<string> TileFeeds(object t)
    {
        var picked = J.A(t, "feeds").OfType<string>().ToArray();
        return picked.Length > 0 ? picked : DefaultFeeds;
    }
    bool Seen(string what) { DateTime until; lock (gate) return seen.TryGetValue(what, out until) && until > DateTime.UtcNow; }
    // A layer is wanted while a screen shows it: each World Watch tile, page and pop-up on screen says so once a minute
    // ("see"), and that lasts 3 minutes. The layout alone never starts a heavy source.
    bool Wants(string layer) { return Seen(layer); }
    bool WantsView(string view) { return Seen(view); }

    // ---------- Reading ----------
    protected override object Read()
    {
        Sync();
        // Earthquakes and the ISS are their own services: keep them reading while World Watch shows or watches them.
        if (Seen("quakes") || alerts) { Service q; if (Program.Services.TryGetValue("quakes", out q)) q.Want(); }
        if (Wants("sats")) { Service i; if (Program.Services.TryGetValue("iss", out i)) i.Want(); }

        bool natural = Wants("natural") || Wants("fires") || alerts;
        if (natural) Due("gdacs", 15, ReadGdacs);
        if (Wants("natural") || (Wants("fires") && Store.Secret("wwFirmsKey").Length == 0)) Due("eonet", 30, ReadEonet);
        if (Wants("fires") && Store.Secret("wwFirmsKey").Length > 0) Due("firms", 60, ReadFirms);
        if (Wants("weather") || (alerts && watchAlerts)) Due("weather", 30, ReadWeather);
        if (Wants("news") || wordAlerts) Due("news", 15, ReadNews);
        if (WantsView("markets") || Seen("country")) Due("markets", 15, ReadMarkets);
        if (Wants("aircraft")) Due("aircraft", 20, ReadAircraft);
        if (Wants("sats")) Due("sats", 120, ReadSats);
        bool unrest = Wants("conflict") || Wants("protests");
        if (unrest || (areaAlerts && alerts)) ReadGdelt(unrest);
        if (dirty && (DateTime.UtcNow - savedAt).TotalMinutes >= 10) Save();

        lock (gate)
        {
            var status = src.ToDictionary(kv => kv.Key, kv => (object)J.O("at", Ms(kv.Value.At), "error", kv.Value.Error));
            Func<string, object> data = name => src.ContainsKey(name) ? src[name].Data : null;
            return J.O("status", status, "gdacs", data("gdacs"), "eonet", data("eonet"), "firms", data("firms"), "weather", data("weather"),
                "news", data("news"), "markets", data("markets"), "aircraft", data("aircraft"), "sats", data("sats"),
                "gdelt", GdeltView(), "keys", J.O("firms", Store.Secret("wwFirmsKey").Length > 0, "fred", Store.Secret("wwFredKey").Length > 0, "finnhub", Store.Secret("wwFinnhubKey").Length > 0),
                "feeds", Feeds.Select(f => new object[] { f[0], f[1] }).ToArray());
        }
    }

    // Runs a source's reader when it is due (every few minutes; longer after failures, up to an hour).
    void Due(string name, int minutes, Func<object> read)
    {
        Src s;
        lock (gate) { s = S_(name); if (DateTime.UtcNow < s.Next) return; }
        object got = null; string error = null;
        try { got = read(); }
        catch (Exception e) { error = Why(e); Log.Write("worldwatch " + name + ": " + error); }
        lock (gate)
        {
            if (error == null) { s.Data = got; s.Error = null; s.Fails = 0; s.At = DateTime.UtcNow; s.Next = DateTime.UtcNow.AddMinutes(minutes); }
            else { s.Error = error; s.Fails++; s.Next = DateTime.UtcNow.AddMinutes(Math.Min(60, minutes * Math.Pow(2, Math.Min(3, s.Fails - 1)))); }
        }
    }
    static string Why(Exception e)
    {
        var w = e as WebException;
        if (w != null && w.Response is HttpWebResponse) return "HTTP " + (int)((HttpWebResponse)w.Response).StatusCode;
        if (w != null) return w.Status == WebExceptionStatus.Timeout ? "No answer" : "Not reachable";
        return e.Message.Length > 120 ? e.Message.Substring(0, 120) : e.Message;
    }
    static long Ms(DateTime d) { return d == DateTime.MinValue ? 0 : (long)(d.ToUniversalTime() - new DateTime(1970, 1, 1, 0, 0, 0, DateTimeKind.Utc)).TotalMilliseconds; }
    static long NowMs() { return Ms(DateTime.UtcNow); }
    static double R(double v, int d) { return Math.Round(v, d); }

    static byte[] GetBytes(string url, string accept, Dictionary<string, string> headers = null, int most = 16 << 20, int timeout = 20000)
    {
        var r = (HttpWebRequest)WebRequest.Create(url);
        r.Timeout = r.ReadWriteTimeout = timeout;
        r.UserAgent = "XeneonControlCenter/2 (World Watch)";
        r.Accept = accept;
        r.AutomaticDecompression = DecompressionMethods.GZip | DecompressionMethods.Deflate;
        r.AllowAutoRedirect = true; r.MaximumAutomaticRedirections = 3;
        if (headers != null) foreach (var kv in headers) r.Headers[kv.Key] = kv.Value;
        using (var res = (HttpWebResponse)r.GetResponse())
        using (var s = res.GetResponseStream())
        using (var ms = new MemoryStream())
        {
            var buffer = new byte[65536]; int n;
            while ((n = s.Read(buffer, 0, buffer.Length)) > 0) { ms.Write(buffer, 0, n); if (ms.Length > most) throw new InvalidDataException("The answer was too big."); }
            return ms.ToArray();
        }
    }
    static string GetText(string url, string accept = "application/json", Dictionary<string, string> headers = null) { return Encoding.UTF8.GetString(GetBytes(url, accept, headers)); }
    static object GetJson(string url, Dictionary<string, string> headers = null) { return J.Parse(GetText(url, "application/json", headers)); }
    static string Clean(string s, int most)
    {
        s = WebUtility.HtmlDecode(Regex.Replace(s ?? "", "<[^>]+>", " "));
        s = Regex.Replace(s, @"\s+", " ").Trim();
        return s.Length > most ? s.Substring(0, most - 1) + "\u2026" : s;
    }
    static long When(string text)
    {
        DateTime d;
        if (DateTime.TryParse(text ?? "", CultureInfo.InvariantCulture, DateTimeStyles.AdjustToUniversal | DateTimeStyles.AssumeUniversal, out d)) return Ms(d);
        // RSS dates: "Sat, 19 Dec 2026 23:10:00 GMT" or "+0000"
        var m = Regex.Match(text ?? "", @"(\d{1,2}) (\w{3}) (\d{4}) (\d{2}):(\d{2})(?::(\d{2}))?\s*(GMT|UTC|Z|[+-]\d{4})?");
        if (!m.Success) return 0;
        try
        {
            var mon = Array.IndexOf(new[] { "Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec" }, m.Groups[2].Value) + 1;
            var t = new DateTime(int.Parse(m.Groups[3].Value), mon, int.Parse(m.Groups[1].Value), int.Parse(m.Groups[4].Value), int.Parse(m.Groups[5].Value), m.Groups[6].Success ? int.Parse(m.Groups[6].Value) : 0, DateTimeKind.Utc);
            var z = m.Groups[7].Value;
            if (z.Length == 5) t = t.AddHours(-(z[0] == '-' ? -1 : 1) * int.Parse(z.Substring(1, 2))).AddMinutes(-(z[0] == '-' ? -1 : 1) * int.Parse(z.Substring(3, 2)));
            return Ms(t);
        }
        catch (Exception) { return 0; }
    }

    // GDACS (gdacs.org, EC Joint Research Centre and UN OCHA): cyclones, floods, volcanoes, droughts and wildfires with an
    // alert level. Every orange or red event, and green cyclones, floods and volcanoes (green wildfires run to hundreds).
    static readonly Dictionary<string, string> GdacsKind = new Dictionary<string, string> { { "TC", "storm" }, { "FL", "flood" }, { "VO", "volcano" }, { "DR", "drought" }, { "WF", "fire" } };
    object ReadGdacs()
    {
        var day = (Func<DateTime, string>)(d => d.ToString("yyyy-MM-dd", CultureInfo.InvariantCulture));
        var url = "https://www.gdacs.org/gdacsapi/api/events/geteventlist/SEARCH?fromdate=" + day(DateTime.UtcNow.AddDays(-8)) + "&todate=" + day(DateTime.UtcNow.AddDays(1));
        var out_ = new List<object>(); Exception failed = null; int answered = 0;
        foreach (var query in new[] { "&eventlist=TC;FL;VO;DR;WF&alertlevel=Orange;Red", "&eventlist=TC;FL;VO&alertlevel=Green" })
        {
            string text;
            // GDACS can take 40 seconds and now and then answers 400 to a good query: each query stands on its own.
            try { text = Encoding.UTF8.GetString(GetBytes(url + query, "*/*", null, 16 << 20, 50000)); answered++; }
            catch (WebException e) { var r = e.Response as HttpWebResponse; if (r != null && (int)r.StatusCode == 204) { answered++; continue; } failed = e; continue; }
            if (text.Trim().Length == 0) continue; // 204: nothing matched
            foreach (var f in J.A(J.Parse(text), "features"))
            {
                var p = J.Get(f, "properties");
                string kind;
                if (!GdacsKind.TryGetValue(J.S(p, "eventtype"), out kind) || J.S(f, "geometry.type") != "Point") continue;
                var c = J.A(f, "geometry.coordinates");
                var level = J.S(p, "alertlevel");
                var sev = J.S(p, "severitydata.severitytext").Trim();
                var from = When(J.S(p, "fromdate") + "Z"); var to = When(J.S(p, "todate") + "Z");
                out_.Add(J.O("id", "g:" + J.S(p, "eventtype") + J.S(p, "eventid"), "kind", kind, "lon", R(Convert.ToDouble(c[0]), 3), "lat", R(Convert.ToDouble(c[1]), 3),
                    "t", to > 0 ? to : from, "since", from, "name", Clean(J.S(p, "name"), 90), "alert", level, "severity", Regex.IsMatch(sev, @"^Magnitude 0\b") ? "" : Clean(sev, 120),
                    "country", Clean(J.S(p, "country"), 80), "iso3", J.S(p, "iso3"), "link", J.S(p, "url.report"), "episode", J.S(p, "episodeid")));
            }
        }
        if (answered == 0 && failed != null) throw failed;
        return out_.ToArray();
    }

    // NASA EONET v3: open natural events curated by NASA (sea and lake ice left out).
    static readonly Dictionary<string, string> EonetKind = new Dictionary<string, string> { { "severeStorms", "storm" }, { "volcanoes", "volcano" }, { "wildfires", "fire" },
        { "floods", "flood" }, { "landslides", "landslide" }, { "drought", "drought" }, { "dustHaze", "dust" }, { "snow", "snow" }, { "tempExtremes", "heat" } };
    object ReadEonet()
    {
        var out_ = new List<object>();
        foreach (var e in J.A(GetJson("https://eonet.gsfc.nasa.gov/api/v3/events?status=open&days=8"), "events"))
        {
            var cats = J.A(e, "categories"); var geo = J.A(e, "geometry");
            string kind;
            if (cats.Length == 0 || geo.Length == 0 || !EonetKind.TryGetValue(J.S(cats[0], "id"), out kind)) continue;
            var g = geo[geo.Length - 1];
            double lon, lat;
            var co = J.A(g, "coordinates");
            if (J.S(g, "type") == "Point" && co.Length >= 2) { lon = Convert.ToDouble(co[0]); lat = Convert.ToDouble(co[1]); }
            else if (J.S(g, "type") == "Polygon" && co.Length > 0 && co[0] is object[]) { var ring = ((object[])co[0]).OfType<object[]>().ToArray(); if (ring.Length == 0) continue; lon = ring.Average(x => Convert.ToDouble(x[0])); lat = ring.Average(x => Convert.ToDouble(x[1])); }
            else continue;
            var sources = J.A(e, "sources");
            // A storm's points make its track (the last 40, oldest first).
            object[] track = null;
            if (geo.Length > 1 && geo.All(x => J.S(x, "type") == "Point" && J.A(x, "coordinates").Length >= 2))
                track = geo.Skip(Math.Max(0, geo.Length - 40)).Select(x => (object)new object[] { R(Convert.ToDouble(J.A(x, "coordinates")[0]), 2), R(Convert.ToDouble(J.A(x, "coordinates")[1]), 2) }).ToArray();
            out_.Add(J.O("id", "e:" + J.S(e, "id"), "track", track, "kind", kind, "lon", R(lon, 3), "lat", R(lat, 3), "t", When(J.S(g, "date")), "since", When(J.S(geo[0], "date")),
                "name", Clean(J.S(e, "title"), 100), "cat", J.S(cats[0], "title"), "size", J.Get(g, "magnitudeValue") == null ? "" : Math.Round(J.N(g, "magnitudeValue")).ToString("N0", CultureInfo.InvariantCulture) + " " + J.S(g, "magnitudeUnit"),
                "link", sources.Length > 0 ? J.S(sources[0], "url") : ""));
        }
        return out_.ToArray();
    }

    // NASA FIRMS (the user's MAP_KEY): MODIS hot spots in the last day, the world in four parts, grouped on a 1-degree grid.
    object ReadFirms()
    {
        var key = Store.Secret("wwFirmsKey");
        var grid = new Dictionary<string, double[]>(); // n, lat sum, lon sum, newest, frp
        foreach (var box in new[] { "-180,0,0,90", "0,0,180,90", "-180,-90,0,0", "0,-90,180,0" })
        {
            string text;
            try { text = GetText("https://firms.modaps.eosdis.nasa.gov/api/area/csv/" + Uri.EscapeDataString(key) + "/MODIS_NRT/" + box + "/1", "text/csv"); }
            catch (WebException e) { var r = e.Response as HttpWebResponse; if (r != null && ((int)r.StatusCode == 400 || (int)r.StatusCode == 403)) throw new Exception("The FIRMS key was not accepted"); throw; }
            var rows = text.Split('\n');
            if (rows.Length < 1 || !rows[0].Contains("latitude")) { if (text.IndexOf("Invalid", StringComparison.OrdinalIgnoreCase) >= 0) throw new Exception("The FIRMS key was not accepted"); continue; }
            var head = rows[0].Split(',');
            int iLat = Array.IndexOf(head, "latitude"), iLon = Array.IndexOf(head, "longitude"), iDate = Array.IndexOf(head, "acq_date"), iTime = Array.IndexOf(head, "acq_time"), iFrp = Array.IndexOf(head, "frp");
            foreach (var row in rows.Skip(1))
            {
                var c = row.Split(',');
                double lat, lon, frp;
                if (c.Length < 5 || !double.TryParse(c[iLat], NumberStyles.Float, CultureInfo.InvariantCulture, out lat) || !double.TryParse(c[iLon], NumberStyles.Float, CultureInfo.InvariantCulture, out lon)) continue;
                double.TryParse(iFrp >= 0 ? c[iFrp] : "0", NumberStyles.Float, CultureInfo.InvariantCulture, out frp);
                var k = Math.Floor(lat) + "," + Math.Floor(lon);
                double[] cell;
                if (!grid.TryGetValue(k, out cell)) grid[k] = cell = new double[5];
                var hhmm = iTime >= 0 ? c[iTime].PadLeft(4, '0') : "0000";
                var t = When(c[iDate] + "T" + hhmm.Substring(0, 2) + ":" + hhmm.Substring(2, 2) + ":00Z");
                cell[0]++; cell[1] += lat; cell[2] += lon; cell[3] = Math.Max(cell[3], t); cell[4] += frp;
            }
        }
        return grid.Where(kv => kv.Value[0] >= 3).OrderByDescending(kv => kv.Value[4]).Take(200)
            .Select(kv => (object)new object[] { kv.Key, R(kv.Value[1] / kv.Value[0], 2), R(kv.Value[2] / kv.Value[0], 2), (int)kv.Value[0], (long)kv.Value[3], Math.Round(kv.Value[4]) }).ToArray();
    }

    // WMO Severe Weather Information Centre: warnings from national weather services, Severe (3) and Extreme (4) only,
    // grouped by country (the first two letters of a warning's feed name are its country code).
    object ReadWeather()
    {
        var groups = new Dictionary<string, Dictionary<string, object>>();
        var now = NowMs();
        foreach (var w in J.A(GetJson("https://severeweather.wmo.int/json/wmo_all.json"), "items"))
        {
            var s = (int)J.N(w, "s");
            if (s < 3) continue;
            var ends = When(J.S(w, "expires").Replace(" ", "T") + "Z");
            if (ends > 0 && ends < now) continue;
            var feed = J.S(w, "capURL"); if (feed.Length == 0) feed = J.S(w, "url");
            if (feed.Length < 3 || feed[2] != '-') continue;
            var iso = feed.Substring(0, 2).ToLowerInvariant();
            var sent = When(J.S(w, "sent").Replace(" ", "T") + "Z"); if (sent == 0) sent = now;
            Dictionary<string, object> g;
            if (!groups.TryGetValue(iso, out g)) groups[iso] = g = new Dictionary<string, object> { { "iso", iso }, { "n", 0 }, { "x", 0 }, { "s", 0 }, { "t", 0L }, { "items", new List<object>() } };
            g["n"] = (int)g["n"] + 1;
            if (s >= 4) g["x"] = (int)g["x"] + 1;
            g["s"] = Math.Max((int)g["s"], s); g["t"] = Math.Max((long)g["t"], sent);
            var items = (List<object>)g["items"];
            if (items.Count < 12) items.Add(J.O("s", s, "head", Clean(J.S(w, "headline").Length > 0 ? J.S(w, "headline") : J.S(w, "event"), 120), "area", Clean(J.S(w, "areaDesc"), 90), "t", sent, "ends", ends));
        }
        return groups.Values.OrderByDescending(g => (int)g["s"]).ThenByDescending(g => (int)g["n"]).Take(40).Select(g => { g["items"] = ((List<object>)g["items"]).ToArray(); return (object)g; }).ToArray();
    }

    // Headlines from the outlets' own RSS feeds: titles, links and times only, never article text.
    object ReadNews()
    {
        HashSet<string> want; lock (gate) want = new HashSet<string>(tileFeeds.Count > 0 ? tileFeeds : (IEnumerable<string>)DefaultFeeds);
        var all = new List<object[]>(); int ok = 0;
        foreach (var f in Feeds.Where(x => want.Contains(x[0])))
        {
            try
            {
                var doc = new XmlDocument { XmlResolver = null };
                using (var reader = XmlReader.Create(new MemoryStream(GetBytes(f[2], "application/rss+xml, application/xml, text/xml", null, 4 << 20)), new XmlReaderSettings { DtdProcessing = DtdProcessing.Ignore, XmlResolver = null }))
                    doc.Load(reader);
                var ns = new XmlNamespaceManager(doc.NameTable); ns.AddNamespace("a", "http://www.w3.org/2005/Atom"); ns.AddNamespace("dc", "http://purl.org/dc/elements/1.1/");
                var items = doc.SelectNodes("//item|//a:entry", ns);
                int n = 0;
                foreach (XmlNode it in items)
                {
                    if (n++ >= 30) break;
                    Func<string, string> get = x => { var node = it.SelectSingleNode(x, ns); return node == null ? "" : node.InnerText.Trim(); };
                    var title = Clean(get("title|a:title"), 160);
                    if (title.Length == 0) continue;
                    var linkNode = it.SelectSingleNode("link|a:link", ns);
                    var link = linkNode == null ? "" : (linkNode.Attributes != null && linkNode.Attributes["href"] != null ? linkNode.Attributes["href"].Value : linkNode.InnerText).Trim();
                    var t = When(get("pubDate"));
                    if (t == 0) t = When(get("a:updated|a:published|dc:date"));
                    all.Add(new object[] { title, link.StartsWith("https://") || link.StartsWith("http://") ? link : "", f[1], t, f[0] });
                }
                ok++;
            }
            catch (Exception e) { Log.Write("worldwatch news " + f[0] + ": " + Why(e)); }
        }
        if (ok == 0 && want.Count > 0) throw new Exception("No news feed answered");
        var seenTitles = new HashSet<string>();
        return all.Where(x => seenTitles.Add(((string)x[0]).ToLowerInvariant())).OrderByDescending(x => (long)x[3]).Take(240)
            .Select(x => (object)J.O("title", x[0], "link", x[1], "site", x[2], "t", x[3], "feed", x[4])).ToArray();
    }

    // Markets. Keyless: the ECB's euro reference rates (every currency it publishes, for the country pages too) and
    // Kraken's bitcoin and ether. With the user's keys: FRED (S&P 500, oil, the US 10-year yield, the dollar index) and
    // Finnhub (index funds, gold, and the stock fund of each watched country or open country page).
    // The ECB reference rates the panel uses (the markets and each country's page).
    public static readonly string[] EcbCurrencies = { "USD", "GBP", "JPY", "CHF", "CNY", "AUD", "CAD", "SEK", "NOK", "DKK", "PLN", "CZK", "HUF", "RON", "TRY", "INR", "BRL", "MXN", "ZAR", "KRW", "IDR", "SGD", "HKD", "NZD", "ILS", "THB", "MYR", "PHP", "ISK", "BGN" };
    string ecbText; DateTime ecbAt;
    object ReadMarkets()
    {
        var quotes = new List<object>(); var rates = new Dictionary<string, object>(); string ratesDay = "";
        try
        {
            // The ECB's reference rates file (one a working day, every currency it publishes): read again after 3 hours.
            if (ecbText == null || (DateTime.UtcNow - ecbAt).TotalHours >= 3)
            {
                try { ecbText = GetText("https://www.ecb.europa.eu/stats/eurofxref/eurofxref-hist-90d.xml", "application/xml"); ecbAt = DateTime.UtcNow; }
                catch (Exception) { if (ecbText == null) throw; ecbAt = DateTime.UtcNow.AddHours(-2); } // keep the last ones, try again in an hour
            }
            var days = Regex.Matches(ecbText, "<Cube time=['\"](\\d{4}-\\d{2}-\\d{2})['\"]>(.*?)</Cube>\\s*(?=<Cube time|</Cube>)", RegexOptions.Singleline);
            if (days.Count > 0) ratesDay = days[0].Groups[1].Value;
            Func<int, Dictionary<string, double>> day = i =>
            {
                var r = new Dictionary<string, double>();
                if (i < days.Count) foreach (Match m in Regex.Matches(days[i].Groups[2].Value, "currency=['\"]([A-Z]{3})['\"] rate=['\"]([0-9.]+)['\"]")) r[m.Groups[1].Value] = Num(m.Groups[2].Value);
                return r;
            };
            var last = day(0); var before = day(1);
            foreach (var kv in last) if (EcbCurrencies.Contains(kv.Key)) rates[kv.Key] = new object[] { kv.Value, before.ContainsKey(kv.Key) ? before[kv.Key] : 0.0 };
            foreach (var code in new[] { "USD", "GBP", "JPY", "CHF", "CNY" })
                if (rates.ContainsKey(code))
                {
                    var r = (object[])rates[code];
                    var q = Quote("EUR/" + code, "fx", (double)r[0], (double)r[1], "", code == "JPY" ? 2 : 4, "ECB, " + ratesDay);
                    quotes.Add(WithPast(q, EcbPast(ecbText, code)));
                }
        }
        catch (Exception e) { Log.Write("worldwatch ecb: " + Why(e)); }
        try
        {
            var k = J.Get(GetJson("https://api.kraken.com/0/public/Ticker?pair=XBTUSD,ETHUSD"), "result");
            foreach (var p in new[] { new[] { "XXBTZUSD", "Bitcoin" }, new[] { "XETHZUSD", "Ether" } })
            {
                var t = J.Get(k, p[0]);
                if (t == null) continue;
                quotes.Add(WithPast(Quote(p[1], "crypto", Num(J.A(t, "c")[0]), Num(J.Get(t, "o")), "$", 0, "Kraken, since the day's open"), KrakenPast(p[0])));
            }
        }
        catch (Exception e) { Log.Write("worldwatch kraken: " + Why(e)); }
        var fred = Store.Secret("wwFredKey");
        if (fred.Length > 0)
            foreach (var s in new[] { new[] { "SP500", "S&P 500", "" }, new[] { "DCOILBRENTEU", "Brent crude", "$" }, new[] { "DCOILWTICO", "WTI crude", "$" }, new[] { "DGS10", "US 10-year yield", "%" }, new[] { "DTWEXBGS", "Dollar index (broad)", "" } })
            {
                try
                {
                    var obs = J.A(GetJson("https://api.stlouisfed.org/fred/series/observations?series_id=" + s[0] + "&api_key=" + Uri.EscapeDataString(fred) + "&file_type=json&sort_order=desc&limit=90"), "observations")
                        .Where(o => J.S(o, "value") != ".").ToArray();
                    if (obs.Length == 0) continue;
                    var last = Num(J.Get(obs[0], "value")); var prev = obs.Length > 1 ? Num(J.Get(obs[1], "value")) : 0;
                    quotes.Add(WithPast(Quote(s[1], s[2] == "%" ? "yield" : "fred", last, prev, s[2], 2, "FRED, " + J.S(obs[0], "date")),
                        obs.Reverse().Select(o => new KeyValuePair<string, double>(J.S(o, "date"), Num(J.Get(o, "value")))).ToList()));
                }
                catch (Exception e) { Log.Write("worldwatch fred " + s[0] + ": " + Why(e)); if (e.Message.Contains("400")) break; }
            }
        var finnhub = Store.Secret("wwFinnhubKey");
        var funds = new Dictionary<string, object>();
        if (finnhub.Length > 0)
        {
            var symbols = new List<string[]> { new[] { "SPY", "S&P 500 fund (SPY)", "" }, new[] { "QQQ", "Nasdaq 100 fund (QQQ)", "" }, new[] { "DIA", "Dow fund (DIA)", "" }, new[] { "GLD", "Gold fund (GLD)", "" } };
            HashSet<string> countries;
            lock (gate) countries = new HashSet<string>(countryWanted.Where(kv => kv.Value > DateTime.UtcNow).Select(kv => kv.Key));
            foreach (var iso in WatchedCountries()) countries.Add(iso);
            foreach (var iso in countries.Take(12)) { string sym; if (CountryFunds.TryGetValue(iso, out sym) && !symbols.Any(x => x[0] == sym)) symbols.Add(new[] { sym, sym, iso }); }
            List<string> own;
            lock (gate) own = tileSymbols;
            foreach (var sym in own) if (!symbols.Any(x => x[0] == sym && x[2] == "")) symbols.Add(new[] { sym, sym, "", "own" });
            foreach (var s in symbols)
            {
                try
                {
                    var q = GetJson("https://finnhub.io/api/v1/quote?symbol=" + Uri.EscapeDataString(s[0]), new Dictionary<string, string> { { "X-Finnhub-Token", finnhub } });
                    if (J.N(q, "c") <= 0) continue;
                    var quote = Quote(s[1], "fund", J.N(q, "c"), J.N(q, "pc"), "$", 2, "Finnhub, can be delayed");
                    quote["symbol"] = s[0];
                    if (s.Length > 3) quote["own"] = true; // shown only on the tiles that list it
                    if (s[2].Length > 0) funds[s[2]] = quote; else quotes.Add(quote);
                }
                catch (Exception e) { Log.Write("worldwatch finnhub " + s[0] + ": " + Why(e)); if (e.Message.Contains("401") || e.Message.Contains("403")) break; }
            }
        }
        if (quotes.Count == 0 && rates.Count == 0) throw new Exception("No market source answered");
        return J.O("quotes", quotes.ToArray(), "rates", rates, "ratesDay", ratesDay, "funds", funds);
    }
    // The past 90 days of a price, oldest first, for its small chart: the values, and the first and last day.
    static Dictionary<string, object> WithPast(Dictionary<string, object> quote, List<KeyValuePair<string, double>> days)
    {
        days = days.Where(d => d.Value > 0 || (string)quote["unit"] == "%").ToList();
        if (days.Count >= 2) { quote["past"] = days.Select(d => (object)d.Value).ToArray(); quote["pastFrom"] = days[0].Key; quote["pastTo"] = days[days.Count - 1].Key; }
        return quote;
    }
    internal static List<KeyValuePair<string, double>> EcbPast(string xml, string code)
    {
        return Regex.Matches(xml ?? "", "<Cube time=['\"](\\d{4}-\\d{2}-\\d{2})['\"]>(.*?)(?=<Cube time|$)", RegexOptions.Singleline).Cast<Match>()
            .Select(d => new { day = d.Groups[1].Value, m = Regex.Match(d.Groups[2].Value, "currency=['\"]" + code + "['\"] rate=['\"]([0-9.]+)['\"]") })
            .Where(d => d.m.Success).Select(d => new KeyValuePair<string, double>(d.day, Num(d.m.Groups[1].Value))).OrderBy(d => d.Key, StringComparer.Ordinal).ToList();
    }
    // Kraken's daily prices, asked for again every 6 hours; without them the price simply has no chart.
    readonly Dictionary<string, List<KeyValuePair<string, double>>> krakenPast = new Dictionary<string, List<KeyValuePair<string, double>>>();
    readonly Dictionary<string, DateTime> krakenAt = new Dictionary<string, DateTime>();
    List<KeyValuePair<string, double>> KrakenPast(string pair)
    {
        DateTime at;
        if (!krakenAt.TryGetValue(pair, out at) || (DateTime.UtcNow - at).TotalHours >= 6)
        {
            krakenAt[pair] = DateTime.UtcNow;
            try { krakenPast[pair] = KrakenDays(GetJson("https://api.kraken.com/0/public/OHLC?pair=" + pair + "&interval=1440&since=" + (Ms(DateTime.UtcNow.AddDays(-90)) / 1000).ToString(CultureInfo.InvariantCulture)), pair); }
            catch (Exception e) { Log.Write("worldwatch kraken past: " + Why(e)); }
        }
        List<KeyValuePair<string, double>> got;
        return krakenPast.TryGetValue(pair, out got) ? got : new List<KeyValuePair<string, double>>();
    }
    internal static List<KeyValuePair<string, double>> KrakenDays(object data, string pair)
    {
        return J.A(J.Get(data, "result"), pair).OfType<object[]>().Where(r => r.Length > 4)
            .Select(r => new KeyValuePair<string, double>(new DateTime(1970, 1, 1).AddSeconds(Num(r[0])).ToString("yyyy-MM-dd", CultureInfo.InvariantCulture), Num(r[4]))).ToList();
    }
    static double Num(object o) { double v; return double.TryParse(Convert.ToString(o, CultureInfo.InvariantCulture), NumberStyles.Float, CultureInfo.InvariantCulture, out v) ? v : 0; }
    static Dictionary<string, object> Quote(string label, string kind, double now, double before, string unit, int places, string note)
    {
        double change = unit == "%" ? (before != 0 ? now - before : 0) : before > 0 ? (now / before - 1) * 100 : 0;
        return J.O("label", label, "kind", kind, "value", now, "before", before, "unit", unit, "places", places, "change", Math.Round(change, 2), "note", note);
    }
    IEnumerable<string> WatchedCountries()
    {
        var panels = J.Get(Store.Config, "panels") as IDictionary<string, object>;
        if (panels == null) return new string[0];
        return panels.Values.SelectMany(p => J.A(p, "tiles")).Where(t => J.S(t, "type") == "worldwatch")
            .SelectMany(t => Regex.Split(J.S(t, "watch").ToLowerInvariant(), "[^a-z]+")).Where(c => c.Length == 2).Distinct();
    }

    // Aircraft: the OpenSky Network, anonymous (one read every 20 minutes per region, well inside its daily credits). Only
    // how many aircraft are in the air in each 2-degree square: no flight details are kept.
    object ReadAircraft()
    {
        HashSet<string> regions; lock (gate) regions = new HashSet<string>(tileRegions.Count > 0 ? tileRegions : new HashSet<string> { "europe" });
        var out_ = new Dictionary<string, object>();
        foreach (var name in regions.Take(2))
        {
            var b = Regions[name];
            var d = GetJson(string.Format(CultureInfo.InvariantCulture, "https://opensky-network.org/api/states/all?lamin={0}&lomin={1}&lamax={2}&lomax={3}", b[0], b[1], b[2], b[3]));
            var grid = new Dictionary<string, int>(); int total = 0;
            foreach (var a in J.A(d, "states"))
            {
                var s = a as object[];
                if (s == null || s.Length < 9 || s[5] == null || s[6] == null || (s[8] is bool && (bool)s[8])) continue;
                total++;
                var k = (Math.Floor(Num(s[6]) / 2) * 2 + 1) + "," + (Math.Floor(Num(s[5]) / 2) * 2 + 1);
                int n; grid.TryGetValue(k, out n); grid[k] = n + 1;
            }
            out_[name] = J.O("total", total, "t", (long)(J.N(d, "time") * 1000), "cells", grid.Select(kv => (object)new object[] { Num(kv.Key.Split(',')[0]), Num(kv.Key.Split(',')[1]), kv.Value }).ToArray());
        }
        return out_;
    }

    // Satellites: CelesTrak's bright-satellite list, at most once per 2-hour update (it blocks repeats); positions are worked
    // out on the panel. The ISS itself comes from Iss.cs.
    object ReadSats()
    {
        var text = GetText("https://celestrak.org/NORAD/elements/gp.php?GROUP=visual&FORMAT=TLE", "text/plain");
        var lines = text.Replace("\r", "").Split('\n').Select(l => l.TrimEnd()).Where(l => l.Length > 0).ToArray();
        var list = new List<object>();
        for (int i = 0; i + 2 < lines.Length && list.Count < 160; i++)
            if (lines[i + 1].StartsWith("1 ") && lines[i + 2].StartsWith("2 ")) { list.Add(new object[] { lines[i].Trim(), lines[i + 1], lines[i + 2] }); i += 2; }
        if (list.Count == 0) throw new Exception("CelesTrak sent no orbits");
        return list.ToArray();
    }

    // ---------- GDELT: conflict and protest hotspots ----------
    // GDELT (gdeltproject.org; free to use, cite GDELT) publishes a zipped table of news-coded events every 15 minutes.
    // The newest file is read when it is out, then older ones one at a time (every 2 minutes while unrest is shown) to fill
    // the last 24 hours, and the last 7 days while a tile shows that range. Kept: protests (CAMEO root 14), assaults (18),
    // fights (19) and mass violence (20), located to a city or landmark.
    DateTime gdeltNext = DateTime.MinValue;
    void ReadGdelt(bool shown)
    {
        if (DateTime.UtcNow < gdeltNext) return;
        var now = NowMs();
        long newest = (now - 8 * 60000) / Step * Step - Step, ms = -1;
        for (long x = newest; x > newest - 3 * Step; x -= Step) if (!Covered(x)) { ms = x; break; }
        if (ms < 0 && shown)
        {
            // Back-fill from just before the stretch that reaches the newest file.
            long from = newest;
            foreach (var s in done.OrderByDescending(d => d[1])) if (s[1] >= from - Step && s[0] < from) from = s[0];
            var week = Seen("week"); // 7 days only while a screen shows that range
            var want = from - Step;
            if (want > now - (week ? Keep : 24 * 3600000L)) ms = want;
        }
        if (ms < 0) { gdeltNext = DateTime.UtcNow.AddMinutes(1); return; }
        Src st; lock (gate) st = S_("gdelt");
        try
        {
            var n = ReadGdeltFile(ms);
            if (n < 0 && ms < now - 45 * 60000) MarkDone(ms); // never published
            lock (gate) { st.At = DateTime.UtcNow; st.Error = null; st.Fails = 0; }
            gdeltNext = DateTime.UtcNow.AddMinutes(ms == newest ? 0.2 : 2);
        }
        catch (Exception e)
        {
            lock (gate) { st.Error = Why(e); st.Fails++; }
            gdeltNext = DateTime.UtcNow.AddMinutes(Math.Min(30, 2 * st.Fails));
        }
    }
    bool Covered(long ms) { lock (gate) return done.Any(s => ms >= s[0] && ms <= s[1]); }
    void MarkDone(long ms)
    {
        lock (gate)
        {
            var hit = done.FirstOrDefault(s => ms >= s[0] - Step && ms <= s[1] + Step);
            if (hit != null) { hit[0] = Math.Min(hit[0], ms); hit[1] = Math.Max(hit[1], ms); } else done.Add(new[] { ms, ms });
            done.Sort((a, b) => a[0].CompareTo(b[0]));
            for (int i = done.Count - 1; i > 0; i--) if (done[i][0] <= done[i - 1][1] + Step) { done[i - 1][1] = Math.Max(done[i - 1][1], done[i][1]); done.RemoveAt(i); }
            var oldest = NowMs() - Keep - Step;
            done = done.Where(s => s[1] >= oldest).ToList();
            gdeltVersion++;
            dirty = true;
        }
    }
    int ReadGdeltFile(long ms)
    {
        var stamp = new DateTime(1970, 1, 1, 0, 0, 0, DateTimeKind.Utc).AddMilliseconds(ms).ToString("yyyyMMddHHmm", CultureInfo.InvariantCulture) + "00";
        byte[] zip;
        try { zip = GetBytes("https://data.gdeltproject.org/gdeltv2/" + stamp + ".export.CSV.zip", "application/zip", null, 40 << 20); }
        catch (WebException e) { var r = e.Response as HttpWebResponse; if (r != null && (int)r.StatusCode == 404) return -1; throw; }
        string text;
        using (var archive = new ZipArchive(new MemoryStream(zip), ZipArchiveMode.Read))
        {
            var entry = archive.Entries.FirstOrDefault();
            if (entry == null) return -1;
            using (var reader = new StreamReader(entry.Open(), Encoding.UTF8)) text = reader.ReadToEnd();
        }
        long bucket = ms / Bucket; int counted = 0;
        lock (gate)
        {
            foreach (var line in text.Split('\n'))
            {
                var c = line.Split('\t');
                if (c.Length < 61) continue;
                var root = c[28];
                if (root != "14" && root != "18" && root != "19" && root != "20") continue;
                if (c[51] != "3" && c[51] != "4") continue; // a city or landmark: country-wide reports pile up in the middle of a country
                double lat, lon;
                if (!double.TryParse(c[56], NumberStyles.Float, CultureInfo.InvariantCulture, out lat) || !double.TryParse(c[57], NumberStyles.Float, CultureInfo.InvariantCulture, out lon)) continue;
                var key = Math.Floor(lat / 2) + "," + Math.Floor(lon / 2);
                Cell cell;
                if (!cells.TryGetValue(key, out cell)) cells[key] = cell = new Cell { Lat = lat, Lon = lon };
                int[] counts;
                if (!cell.Buckets.TryGetValue(bucket, out counts)) cell.Buckets[bucket] = counts = new int[2];
                counts[root == "14" ? 0 : 1]++;
                cell.N++;
                cell.Lat = Math.Round((cell.Lat * (cell.N - 1) + lat) / cell.N, 2); // the dot stays in the middle of its reports
                cell.Lon = Math.Round((cell.Lon * (cell.N - 1) + lon) / cell.N, 2);
                if (cell.Name.Length == 0 || ms >= cell.Last)
                {
                    cell.Name = PlaceName(c[52]); cell.Country = c[53]; cell.Last = ms;
                    var url = c[60].Trim();
                    cell.Url = url.Length <= 300 && (url.StartsWith("https://") || url.StartsWith("http://")) ? url : "";
                    var m = Regex.Match(url, @"^https?://(?:www\.)?([^/:?#]+)", RegexOptions.IgnoreCase);
                    cell.Domain = m.Success ? m.Groups[1].Value.ToLowerInvariant() : "";
                }
                counted++;
            }
            Trim();
        }
        MarkDone(ms);
        return counted;
    }
    static string PlaceName(string full)
    {
        var parts = (full ?? "").Split(',').Select(p => p.Trim()).Where(p => p.Length > 0).ToArray();
        if (parts.Length == 0) return "";
        var last = parts[parts.Length - 1];
        var s = parts.Length > 1 && last != parts[0] ? parts[0] + ", " + last : parts[0];
        return s.Length > 48 ? s.Substring(0, 48) : s;
    }
    void Trim()
    {
        var oldest = (NowMs() - Keep) / Bucket;
        foreach (var k in cells.Keys.ToList())
        {
            var c = cells[k];
            foreach (var b in c.Buckets.Keys.Where(b => b < oldest).ToList()) c.Buckets.Remove(b);
            if (c.Buckets.Count == 0) cells.Remove(k);
        }
        gdeltVersion++;
        if (cells.Count > 1500) foreach (var k in cells.OrderBy(kv => kv.Value.Buckets.Values.Sum(b => b[0] + b[1])).Take(cells.Count - 1200).Select(kv => kv.Key).ToList()) cells.Remove(k);
        dirty = true;
    }
    // The hotspots the panel draws: cells with at least 3 reports in the last 7 days, with their 6-hour counts, so the
    // timeline can show any part of the range. The 400 busiest.
    int gdeltVersion; object gdeltView; int gdeltViewVersion = -1; long gdeltViewAt;
    object GdeltView()
    {
        if (gdeltViewVersion == gdeltVersion && NowMs() - gdeltViewAt < 600000) return gdeltView;
        gdeltViewVersion = gdeltVersion; gdeltViewAt = NowMs();
        gdeltView = GdeltViewMake();
        return gdeltView;
    }
    object GdeltViewMake()
    {
        long from = (NowMs() - Keep) / Bucket;
        var list = cells.Select(kv => new { kv.Key, C = kv.Value, Total = kv.Value.Buckets.Where(b => b.Key >= from).Sum(b => b.Value[0] + b.Value[1]) })
            .Where(x => x.Total >= 3).OrderByDescending(x => x.Total).Take(400)
            .Select(x => (object)J.O("k", x.Key, "lat", x.C.Lat, "lon", x.C.Lon, "name", x.C.Name, "fips", x.C.Country, "last", x.C.Last, "domain", x.C.Domain, "url", x.C.Url,
                "b", x.C.Buckets.Where(b => b.Key >= from).OrderBy(b => b.Key).Select(b => (object)new object[] { b.Key, b.Value[0], b.Value[1] }).ToArray())).ToArray();
        // How much of the last day and week has been read, for the status line.
        long now = NowMs(); double day = 0, week = 0;
        foreach (var s in done) { day += Math.Max(0, s[1] + Step - Math.Max(s[0], now - 24 * 3600000L)); week += Math.Max(0, s[1] + Step - Math.Max(s[0], now - Keep)); }
        return J.O("cells", list, "bucket", Bucket, "hours24", Math.Round(Math.Min(24, day / 3600000.0), 1), "hours7d", Math.Round(Math.Min(168, week / 3600000.0), 1));
    }

    void Load()
    {
        try
        {
            if (!File.Exists(StoreFile)) return;
            var d = J.Parse(File.ReadAllText(StoreFile));
            foreach (var x in J.A(d, "done")) { var a = x as object[]; if (a != null && a.Length == 2) done.Add(new[] { Convert.ToInt64(a[0]), Convert.ToInt64(a[1]) }); }
            foreach (var x in J.A(d, "cells"))
            {
                var c = new Cell { Lat = J.N(x, "lat"), Lon = J.N(x, "lon"), Name = J.S(x, "name"), Country = J.S(x, "fips"), Domain = J.S(x, "domain"), Url = J.S(x, "url"), Last = (long)J.N(x, "last") };
                foreach (var b in J.A(x, "b")) { var a = b as object[]; if (a != null && a.Length == 3) c.Buckets[Convert.ToInt64(a[0])] = new[] { Convert.ToInt32(a[1]), Convert.ToInt32(a[2]) }; }
                c.N = c.Buckets.Values.Sum(v => v[0] + v[1]);
                cells[J.S(x, "k")] = c;
            }
            Trim(); dirty = false;
        }
        catch (Exception e) { Log.Write("worldwatch: the saved hotspots could not be read: " + e.Message); cells.Clear(); done.Clear(); }
    }
    void Save()
    {
        string text;
        lock (gate)
        {
            text = J.Text(J.O("done", done.Select(s => (object)new object[] { s[0], s[1] }).ToArray(),
                "cells", cells.Select(kv => (object)J.O("k", kv.Key, "lat", kv.Value.Lat, "lon", kv.Value.Lon, "name", kv.Value.Name, "fips", kv.Value.Country, "domain", kv.Value.Domain, "url", kv.Value.Url, "last", kv.Value.Last,
                    "b", kv.Value.Buckets.Select(b => (object)new object[] { b.Key, b.Value[0], b.Value[1] }).ToArray())).ToArray()));
            dirty = false; savedAt = DateTime.UtcNow;
        }
        try { var tmp = StoreFile + ".tmp"; File.WriteAllText(tmp, text); if (File.Exists(StoreFile)) File.Replace(tmp, StoreFile, null); else File.Move(tmp, StoreFile); }
        catch (Exception e) { Log.Write("worldwatch: saving hotspots: " + e.Message); }
    }

    // ---------- Live news channels: a YouTube channel's current live video ----------
    // Read when it was, the video ("" when not live), its title, and whether YouTube answered at all.
    readonly Dictionary<string, Tuple<DateTime, string, string, bool>> liveVideo = new Dictionary<string, Tuple<DateTime, string, string, bool>>();
    static string YouTube(string path)
    {
        // The consent cookie skips YouTube's cookie page in Europe.
        return GetText("https://www.youtube.com/channel/" + path, "text/html", new Dictionary<string, string> { { "Cookie", "CONSENT=YES+1; SOCS=CAI" }, { "Accept-Language", "en" } });
    }
    // keep: how many minutes an answer is good for. To play it, 10; to say what is on, 30.
    object LiveVideo(string channel, int keep)
    {
        Tuple<DateTime, string, string, bool> got;
        lock (gate) if (liveVideo.TryGetValue(channel, out got) && (DateTime.UtcNow - got.Item1).TotalMinutes < (got.Item4 ? keep : 2)) return J.O("video", got.Item2, "title", got.Item3, "known", got.Item4);
        string video = "", title = ""; bool known = false;
        try
        {
            // The channel's /live page names its live stream.
            var html = YouTube(channel + "/live");
            var m = Regex.Match(html, "<link rel=\"canonical\" href=\"https://www\\.youtube\\.com/watch\\?v=([A-Za-z0-9_-]{11})\"");
            if (m.Success && (html.Contains("\"isLiveNow\":true") || html.Contains("\"isLive\":true")))
            {
                video = m.Groups[1].Value;
                title = Clean(WebUtility.HtmlDecode(Regex.Match(html, "<meta name=\"title\" content=\"([^\"]*)\"").Groups[1].Value), 120);
            }
            known = html.Contains(channel); // a page about something else (a cookie or error page) says nothing either way
        }
        catch (Exception e) { Log.Write("worldwatch live " + channel + ": " + Why(e)); }
        lock (gate) liveVideo[channel] = Tuple.Create(DateTime.UtcNow, video, title, known);
        return J.O("video", video, "title", title, "known", known);
    }

    // NASA's camera on the space station: the live stream of that name among NASA's streams ("" when there is none).
    // Asked for by a tap on the ISS tile, kept 10 minutes.
    string issVideo = ""; DateTime issVideoAt = DateTime.MinValue;
    object IssCamera()
    {
        lock (gate) if ((DateTime.UtcNow - issVideoAt).TotalMinutes < 10) return J.O("video", issVideo);
        string video;
        try { video = StationStream(YouTube("UCLA_DiR1FfKNvjuUpBHmylQ/streams")); }
        catch (Exception e) { Log.Write("worldwatch iss camera: " + Why(e)); throw new InvalidOperationException("YouTube did not answer. Try again in a minute."); }
        lock (gate) { issVideo = video; issVideoAt = DateTime.UtcNow; }
        return J.O("video", video);
    }
    internal static string StationStream(string html)
    {
        foreach (Match m in Regex.Matches(html ?? "", "\"lockupMetadataViewModel\":\\{\"title\":\\{\"content\":\"(Live [^\"]*International Space Station[^\"]*)\""))
        {
            // Its picture (with the video's id) and its LIVE badge come just before the title.
            var before = html.Substring(Math.Max(0, m.Index - 9000), Math.Min(9000, m.Index));
            var ids = Regex.Matches(before, "/vi/([A-Za-z0-9_-]{11})/");
            if (ids.Count > 0 && before.IndexOf("BADGE_STYLE_LIVE", ids[ids.Count - 1].Index, StringComparison.Ordinal) > 0) return ids[ids.Count - 1].Groups[1].Value;
        }
        return "";
    }

    // ---------- Actions from the panel ----------
    public override object Do(string action, object a)
    {
        switch (action)
        {
            case "see":
            {
                // A pop-up shows these views or layers (and a country page): read them for the next 3 minutes.
                lock (gate)
                {
                    foreach (var v in J.A(a, "what").OfType<string>().Take(12)) if (Regex.IsMatch(v, "^[a-z0-9]{2,12}$")) seen[v] = DateTime.UtcNow.AddMinutes(3);
                    var iso = J.S(a, "country");
                    if (Regex.IsMatch(iso, "^[a-z]{2}$")) { seen["country"] = DateTime.UtcNow.AddMinutes(3); if (!countryWanted.ContainsKey(iso) || countryWanted[iso] < DateTime.UtcNow) { var m = S_("markets"); m.Next = DateTime.MinValue; } countryWanted[iso] = DateTime.UtcNow.AddMinutes(3); }
                }
                Refresh();
                return null;
            }
            case "live":
            {
                var id = J.S(a, "id");
                if (!Regex.IsMatch(id, "^UC[A-Za-z0-9_-]{22}$")) throw new ArgumentException("That is not a YouTube channel id.");
                return LiveVideo(id, J.B(a, "check") ? 30 : 10);
            }
            case "issLive": return IssCamera();
            case "qr":
            {
                Uri page;
                if (!Uri.TryCreate(J.S(a, "url"), UriKind.Absolute, out page) || (page.Scheme != "https" && page.Scheme != "http")) throw new ArgumentException("That is not a web address.");
                return J.O("rows", Qr.Make(page.AbsoluteUri));
            }
            case "open":
            {
                Uri u;
                if (!Uri.TryCreate(J.S(a, "url"), UriKind.Absolute, out u) || (u.Scheme != "https" && u.Scheme != "http")) throw new ArgumentException("That is not a web address.");
                Process.Start(new ProcessStartInfo(u.AbsoluteUri) { UseShellExecute = true });
                return null;
            }
            case "key":
            {
                // The user's own keys, typed in Connections: kept encrypted in signins.bin.
                var name = J.S(a, "name"); var value = J.S(a, "value").Trim();
                var secret = name == "firms" ? "wwFirmsKey" : name == "fred" ? "wwFredKey" : name == "finnhub" ? "wwFinnhubKey" : null;
                if (secret == null) throw new ArgumentException("Unknown key.");
                if (value.Length > 0 && !Regex.IsMatch(value, @"^[A-Za-z0-9_\-]{8,80}$")) throw new ArgumentException("That does not look like a key.");
                Store.SetSecret(secret, value);
                lock (gate) { var s = S_(name == "firms" ? "firms" : "markets"); s.Next = DateTime.MinValue; s.Error = null; s.Fails = 0; if (name == "firms" && value.Length == 0) { s.Data = null; } }
                Refresh();
                return null;
            }
        }
        return base.Do(action, a);
    }
}
