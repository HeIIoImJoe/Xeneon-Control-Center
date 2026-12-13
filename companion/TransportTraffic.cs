using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Globalization;
using System.IO;
using System.Linq;
using System.Text;
using System.Text.RegularExpressions;
using System.Threading;

// ---------- Driving time (service "traffic") ----------
// Pinned trips (home to work and the like) with a driving time read every 5 to 10 minutes, only while a trip tile or
// bar part is on a screen. Live traffic comes from Google's Routes API (your own key, billing on) or TomTom's free tier;
// without either, OpenRouteService gives a time without traffic. Waze has no public travel-time API, so "Open in Waze"
// and "Open in Google Maps" open the route on the PC, or on a phone through a QR code.
//
// Addresses are private: they are kept with the sign-ins (DPAPI, "transportTrips"), never in the layout, never sent to
// the screens' state, never logged, and the diagnostic report hides them (PrivateWords).

class TrafficService : Service
{
    public TrafficService() : base("traffic", 15000) { Instance = this; }

    class Trip
    {
        public string Id, Name, From, To, ArriveBy, Days;
        public double FromLat, FromLon, ToLat, ToLon; // worked out once, for TomTom and OpenRouteService
        public string GeoFor = ""; // which addresses the coordinates belong to
    }
    class Reading
    {
        public double Seconds, NoTraffic, Meters; public bool Live; public string Provider = "", Problem = "";
        public DateTime At = DateTime.MinValue, Tried = DateTime.MinValue;
    }

    readonly object gate = new object();
    List<Trip> trips;
    readonly Dictionary<string, Reading> readings = new Dictionary<string, Reading>();
    Dictionary<string, List<double>> history; // trip id -> recent minutes (no addresses), for "usual"
    int usageMonth; int googleCalls; // Google calls this month, so the free allowance is never passed by surprise

    // ---------- Keys and settings (all with the sign-ins, encrypted) ----------
    static string Key(string name) { return Store.Secret(name).Trim(); }
    static Dictionary<string, object> Settings()
    {
        try { return J.Parse(Store.Secret("trafficSettings")) as Dictionary<string, object> ?? new Dictionary<string, object>(); }
        catch (Exception) { return new Dictionary<string, object>(); }
    }
    // "auto": Google if it has a key, else TomTom, else OpenRouteService.
    static string Provider()
    {
        var chosen = J.S(Settings(), "provider");
        Func<string, bool> has = p => p == "google" ? Key("googleRoutesKey") != "" : p == "tomtom" ? Key("tomtomKey") != "" : p == "ors" && Key("orsKey") != "";
        if (chosen != "" && chosen != "auto" && has(chosen)) return chosen;
        foreach (var p in new[] { "google", "tomtom", "ors" }) if (has(p)) return p;
        return "";
    }
    static int EveryMinutes(string provider)
    {
        var n = (int)J.N(Settings(), "every");
        if (n < 5 || n > 30) n = provider == "google" ? 10 : 5;
        return n;
    }
    // Google's monthly cap for this app (calls). Defaults under the 5,000 free Compute Routes Pro calls a month.
    static int GoogleCap() { var n = (int)J.N(Settings(), "googleCap"); return n <= 0 ? 4500 : Math.Min(n, 100000); }

    List<Trip> Trips()
    {
        lock (gate)
        {
            if (trips != null) return trips;
            trips = new List<Trip>();
            var saved = Store.Secret("transportTrips");
            if (string.IsNullOrWhiteSpace(saved)) return trips; // none yet
            try
            {
                var all = J.Parse(saved);
                if (!(all is object[])) throw new FormatException("not a list");
                foreach (var o in (object[])all)
                    trips.Add(new Trip
                    {
                        Id = J.S(o, "id"), Name = J.S(o, "name"), From = J.S(o, "from"), To = J.S(o, "to"), ArriveBy = J.S(o, "arriveBy"), Days = J.S(o, "days"),
                        FromLat = J.N(o, "fromLat"), FromLon = J.N(o, "fromLon"), ToLat = J.N(o, "toLat"), ToLon = J.N(o, "toLon"), GeoFor = J.S(o, "geoFor")
                    });
            }
            catch (Exception) { tripsUnreadable = true; Log.Write("traffic: saved trips unreadable"); }
            return trips;
        }
    }

    bool tripsUnreadable; // the saved trips did not read: they are kept as they are, never saved over
    void SaveTrips()
    {
        List<Trip> list;
        lock (gate) { if (tripsUnreadable) return; list = trips.ToList(); }
        Store.SetSecret("transportTrips", J.Text(list.Select(t => (object)J.O("id", t.Id, "name", t.Name, "from", t.From, "to", t.To, "arriveBy", t.ArriveBy, "days", t.Days,
            "fromLat", t.FromLat, "fromLon", t.FromLon, "toLat", t.ToLat, "toLon", t.ToLon, "geoFor", t.GeoFor)).ToArray()));
    }

    // Addresses and their parts, for the diagnostic report's redaction (companion\Diagnostics.cs Names()).
    public static IEnumerable<string> PrivateWords()
    {
        var self = Instance;
        if (self == null) yield break;
        foreach (var t in self.Trips().ToList())
            foreach (var a in new[] { t.From, t.To, t.Name })
            {
                if (string.IsNullOrWhiteSpace(a)) continue;
                yield return a.Trim();
                foreach (var part in a.Split(',')) if (part.Trim().Length >= 3) yield return part.Trim();
                // A postcode on its own, with or without its space.
                foreach (Match m in Regex.Matches(a, @"\b[A-Z]{1,2}[0-9][A-Z0-9]? ?[0-9][A-Z]{2}\b", RegexOptions.IgnoreCase)) { yield return m.Value; yield return m.Value.Replace(" ", ""); }
            }
    }
    public static TrafficService Instance;

    // Removes the trip's addresses from a provider's message before it goes anywhere.
    static string Clean(string text, Trip t)
    {
        text = text ?? "";
        foreach (var a in new[] { t.From, t.To }.Where(x => !string.IsNullOrWhiteSpace(x)).OrderByDescending(x => x.Length))
        {
            text = text.Replace(a, "[address]");
            foreach (var part in a.Split(',').Select(p => p.Trim()).Where(p => p.Length >= 3)) text = text.Replace(part, "[address]");
        }
        return text.Length > 200 ? text.Substring(0, 200) + "..." : text;
    }

    // ---------- Reading ----------

    protected override object Read()
    {

        var provider = Provider();
        var list = Trips().ToList();
        LoadHistory();
        int every = EveryMinutes(provider);
        // Only while a screen shows a trip (Service.Shown), and one trip per turn, so a slow provider never piles up.
        if (Shown && provider != "")
        {
            var due = list.Where(t => t.From != "" && t.To != "").Select(t => new { t, r = ReadingOf(t.Id) })
                .Where(x => (DateTime.UtcNow - x.r.Tried).TotalMinutes >= (x.r.Problem != "" ? Math.Max(2, every / 2) : every) || x.r.Provider != provider)
                .OrderBy(x => x.r.Tried).FirstOrDefault();
            if (due != null) Measure(due.t, provider);
        }
        var now = DateTime.Now;
        object[] shown;
        lock (gate)
            shown = list.Select(t =>
            {
                Reading r;
                readings.TryGetValue(t.Id, out r);
                double usual = Usual(t.Id, r);
                double mins = r != null && r.At != DateTime.MinValue ? Math.Round(r.Seconds / 60.0) : -1;
                bool slow = mins > 0 && usual > 0 && mins >= usual * 1.25 && mins - usual >= 5;
                return (object)J.O("id", t.Id, "name", t.Name == "" ? "Trip" : t.Name, "ready", t.From != "" && t.To != "",
                    "mins", mins, "usual", usual > 0 ? Math.Round(usual) : -1,
                    "noTraffic", r != null && r.NoTraffic > 0 ? Math.Round(r.NoTraffic / 60.0) : -1,
                    "km", r != null && r.Meters > 0 ? Math.Round(r.Meters / 100.0) / 10.0 : -1,
                    "live", r != null && r.Live, "provider", r == null ? "" : r.Provider, "problem", r == null ? "" : r.Problem,
                    "at", r == null || r.At == DateTime.MinValue ? 0 : Ms(r.At), "slow", slow,
                    "arriveBy", t.ArriveBy, "days", t.Days, "leaveBy", LeaveBy(t, mins, now));
            }).ToArray();
        return J.O("provider", provider, "every", every, "trips", shown,
            "keys", J.O("google", Key("googleRoutesKey") != "", "tomtom", Key("tomtomKey") != "", "ors", Key("orsKey") != ""),
            "googleCalls", googleCalls, "googleCap", GoogleCap(), "choice", J.S(Settings(), "provider") == "" ? "auto" : J.S(Settings(), "provider"));
    }

    static long Ms(DateTime local) { return (long)(local.ToUniversalTime() - new DateTime(1970, 1, 1, 0, 0, 0, DateTimeKind.Utc)).TotalMilliseconds; }

    Reading ReadingOf(string id)
    {
        lock (gate)
        {
            Reading r;
            if (!readings.TryGetValue(id, out r)) readings[id] = r = new Reading();
            return r;
        }
    }

    // "Leave by": the next time the trip is due (its arrive-by time on one of its days), less the current driving time.
    static long LeaveBy(Trip t, double mins, DateTime now)
    {
        TimeSpan at;
        if (mins <= 0 || !TimeSpan.TryParseExact(t.ArriveBy ?? "", @"hh\:mm", CultureInfo.InvariantCulture, out at)) return 0;
        for (int d = 0; d < 8; d++)
        {
            var day = now.Date.AddDays(d);
            if (!OnDay(t.Days, day.DayOfWeek)) continue;
            var arrive = day + at;
            var leave = arrive.AddMinutes(-mins);
            if (arrive > now) return Ms(leave);
        }
        return 0;
    }

    // Days as "12345" (Monday = 1 ... Sunday = 7); empty means every day.
    static bool OnDay(string days, DayOfWeek d)
    {
        if (string.IsNullOrEmpty(days)) return true;
        int n = d == DayOfWeek.Sunday ? 7 : (int)d;
        return days.Contains(n.ToString(CultureInfo.InvariantCulture));
    }

    // "Usual": the middle of the last 60 readings once there are six, otherwise the provider's
    // time without traffic.
    double Usual(string id, Reading r)
    {
        List<double> h;
        if (history != null && history.TryGetValue(id, out h) && h.Count >= 6)
        {
            var sorted = h.OrderBy(x => x).ToList();
            return sorted[sorted.Count / 2];
        }
        return r != null && r.NoTraffic > 0 ? r.NoTraffic / 60.0 : 0;
    }

    void Measure(Trip t, string provider)
    {
        var r = ReadingOf(t.Id);
        r.Tried = DateTime.UtcNow;
        try
        {
            double seconds, noTraffic, meters; bool live;
            switch (provider)
            {
                case "google": Google(t, out seconds, out noTraffic, out meters); live = true; break;
                case "tomtom": TomTom(t, out seconds, out noTraffic, out meters); live = true; break;
                default: Ors(t, out seconds, out meters); noTraffic = seconds; live = false; break;
            }
            lock (gate)
            {
                r.Seconds = seconds; r.NoTraffic = noTraffic; r.Meters = meters; r.Live = live; r.Provider = provider; r.Problem = ""; r.At = DateTime.Now;
            }
            Remember(t.Id, seconds / 60.0);
        }
        catch (Exception e)
        {
            var text = e is TransportProblem ? e.Message : e is HttpFail ? Friendly((HttpFail)e, provider) : e is System.Net.WebException ? "Could not reach " + ProviderName(provider) + "." : "That did not work.";
            lock (gate) { r.Problem = Clean(text, t); r.Provider = provider; }
            Log.Write("traffic: " + ProviderName(provider) + " failed (" + e.GetType().Name + (e is HttpFail ? " " + ((HttpFail)e).Status : "") + ")");
        }
    }

    static string ProviderName(string p) { return p == "google" ? "Google" : p == "tomtom" ? "TomTom" : p == "ors" ? "OpenRouteService" : "the route service"; }

    static string Friendly(HttpFail e, string provider)
    {
        var name = ProviderName(provider);
        if (e.Status == 400 && provider == "google" && e.Body.Contains("API key")) return "Google did not accept the key.";
        if (e.Status == 401 || e.Status == 403)
        {
            if (provider == "google" && e.Body.Contains("BILLING")) return "Google needs billing turned on for this key's project.";
            if (provider == "google" && e.Body.Contains("SERVICE_DISABLED")) return "Turn on the Routes API in this key's Google Cloud project.";
            return name + " did not accept the key.";
        }
        if (e.Status == 429) return name + " says this key has used its allowance for now.";
        if (e.Status == 404 || e.Status == 400) return name + " could not find a route between these places.";
        return name + " answered with an error (" + e.Status + ").";
    }

    // ---------- Providers ----------

    void Google(Trip t, out double seconds, out double noTraffic, out double meters)
    {
        lock (gate)
        {
            var month = DateTime.Now.Year * 12 + DateTime.Now.Month;
            if (month != usageMonth) { usageMonth = month; googleCalls = 0; }
            if (googleCalls >= GoogleCap()) throw new TransportProblem("Paused: this month's Google limit (" + GoogleCap() + " checks) is used. It starts again next month.");
            googleCalls++;
        }
        SaveHistory();
        var body = J.Text(J.O("origin", J.O("address", t.From), "destination", J.O("address", t.To), "travelMode", "DRIVE",
            "routingPreference", "TRAFFIC_AWARE", "languageCode", "en-GB", "regionCode", "GB", "units", "METRIC"));
        var text = TransportWeb.Send("POST", TransportWeb.Base("google", "https://routes.googleapis.com") + "/directions/v2:computeRoutes", body,
            new Dictionary<string, string> { { "X-Goog-Api-Key", Key("googleRoutesKey") }, { "X-Goog-FieldMask", "routes.duration,routes.staticDuration,routes.distanceMeters" } });
        var route = J.Get(J.Parse(text), "routes.0");
        if (route == null) throw new TransportProblem("Google found no driving route between these places.");
        seconds = GoogleSeconds(J.S(route, "duration"));
        noTraffic = GoogleSeconds(J.S(route, "staticDuration"));
        meters = J.N(route, "distanceMeters");
        if (seconds <= 0) throw new TransportProblem("Google sent no driving time.");
    }

    static double GoogleSeconds(string s)
    {
        double v;
        return double.TryParse((s ?? "").TrimEnd('s'), NumberStyles.Float, CultureInfo.InvariantCulture, out v) ? v : 0;
    }

    // Coordinates for TomTom and OpenRouteService, worked out once per address and kept with the trip.
    void Locate(Trip t, string provider)
    {
        var geoFor = Hash(t.From + "|" + t.To);
        if (t.GeoFor == geoFor && t.FromLat != 0 && t.ToLat != 0) return;
        double[] a = Geocode(t.From, provider, "start"), b = Geocode(t.To, provider, "destination");
        lock (gate) { t.FromLat = a[0]; t.FromLon = a[1]; t.ToLat = b[0]; t.ToLon = b[1]; t.GeoFor = geoFor; }
        SaveTrips();
    }

    static double[] Geocode(string address, string provider, string which)
    {
        // Already coordinates ("51.5,-0.1")?
        var m = Regex.Match(address ?? "", @"^\s*(-?\d{1,2}\.\d+)\s*,\s*(-?\d{1,3}\.\d+)\s*$");
        if (m.Success) return new[] { double.Parse(m.Groups[1].Value, CultureInfo.InvariantCulture), double.Parse(m.Groups[2].Value, CultureInfo.InvariantCulture) };
        if (provider == "tomtom")
        {
            var text = TransportWeb.Send("GET", TransportWeb.Base("tomtom", "https://api.tomtom.com") + "/search/2/geocode/" + Uri.EscapeDataString(address) + ".json?limit=1&countrySet=GB&key=" + Uri.EscapeDataString(Key("tomtomKey")));
            var p = J.Get(J.Parse(text), "results.0.position");
            if (p == null) throw new TransportProblem("TomTom could not find the " + which + " address.");
            return new[] { J.N(p, "lat"), J.N(p, "lon") };
        }
        var ors = TransportWeb.Send("GET", TransportWeb.Base("ors", "https://api.openrouteservice.org") + "/geocode/search?size=1&boundary.country=GB&text=" + Uri.EscapeDataString(address),
            null, new Dictionary<string, string> { { "Authorization", Key("orsKey") } });
        var c = J.A(J.Parse(ors), "features.0.geometry.coordinates");
        if (c.Length < 2) throw new TransportProblem("OpenRouteService could not find the " + which + " address.");
        return new[] { Convert.ToDouble(c[1], CultureInfo.InvariantCulture), Convert.ToDouble(c[0], CultureInfo.InvariantCulture) };
    }

    static string LL(double a, double b) { return a.ToString("0.######", CultureInfo.InvariantCulture) + "," + b.ToString("0.######", CultureInfo.InvariantCulture); }

    void TomTom(Trip t, out double seconds, out double noTraffic, out double meters)
    {
        Locate(t, "tomtom");
        var text = TransportWeb.Send("GET", TransportWeb.Base("tomtom", "https://api.tomtom.com") + "/routing/1/calculateRoute/" + LL(t.FromLat, t.FromLon) + ":" + LL(t.ToLat, t.ToLon)
            + "/json?traffic=true&travelMode=car&computeTravelTimeFor=all&routeType=fastest&key=" + Uri.EscapeDataString(Key("tomtomKey")));
        var s = J.Get(J.Parse(text), "routes.0.summary");
        if (s == null) throw new TransportProblem("TomTom found no driving route between these places.");
        seconds = J.N(s, "travelTimeInSeconds");
        noTraffic = J.N(s, "noTrafficTravelTimeInSeconds");
        meters = J.N(s, "lengthInMeters");
    }

    void Ors(Trip t, out double seconds, out double meters)
    {
        Locate(t, "ors");
        var body = J.Text(J.O("coordinates", new object[] { new object[] { t.FromLon, t.FromLat }, new object[] { t.ToLon, t.ToLat } }));
        var text = TransportWeb.Send("POST", TransportWeb.Base("ors", "https://api.openrouteservice.org") + "/v2/directions/driving-car", body,
            new Dictionary<string, string> { { "Authorization", Key("orsKey") } });
        var s = J.Get(J.Parse(text), "routes.0.summary");
        if (s == null) throw new TransportProblem("OpenRouteService found no driving route between these places.");
        seconds = J.N(s, "duration");
        meters = J.N(s, "distance");
    }

    static string Hash(string s)
    {
        using (var sha = System.Security.Cryptography.SHA256.Create())
            return BitConverter.ToString(sha.ComputeHash(Encoding.UTF8.GetBytes(s ?? ""))).Replace("-", "").Substring(0, 16);
    }

    // ---------- "Usual" times: minutes only, kept beside the layout (no addresses) ----------

    static string HistoryFile { get { return Path.Combine(Store.Dir, "traffic-history.json"); } }

    void LoadHistory()
    {
        lock (gate)
        {
            if (history != null) return;
            history = new Dictionary<string, List<double>>();
            try
            {
                if (!File.Exists(HistoryFile)) return;
                var o = J.Parse(File.ReadAllText(HistoryFile));
                usageMonth = (int)J.N(o, "month");
                googleCalls = (int)J.N(o, "googleCalls");
                var trips_ = J.Get(o, "trips") as IDictionary<string, object>;
                if (trips_ != null)
                    foreach (var p in trips_) history[p.Key] = TransportWeb.Arr(p.Value).Select(v => Convert.ToDouble(v, CultureInfo.InvariantCulture)).ToList();
            }
            catch (Exception) { }
        }
    }

    void Remember(string id, double minutes)
    {
        lock (gate)
        {
            List<double> h;
            if (!history.TryGetValue(id, out h)) history[id] = h = new List<double>();
            h.Add(Math.Round(minutes, 1));
            if (h.Count > 60) h.RemoveRange(0, h.Count - 60);
        }
        SaveHistory();
    }

    void SaveHistory()
    {
        string text;
        lock (gate)
        {
            if (history == null) return;
            var ids = new HashSet<string>(Trips().Select(t => t.Id));
            text = J.Text(J.O("month", usageMonth, "googleCalls", googleCalls,
                "trips", history.Where(p => ids.Contains(p.Key)).ToDictionary(p => p.Key, p => (object)p.Value.Cast<object>().ToArray())));
        }
        try { File.WriteAllText(HistoryFile, text); } catch (IOException) { }
    }

    // ---------- Links for Waze and Google Maps ----------

    static string Link(Trip t, string app)
    {
        if (app == "waze") return "https://waze.com/ul?navigate=yes&q=" + Uri.EscapeDataString(t.To);
        return "https://www.google.com/maps/dir/?api=1&travelmode=driving&origin=" + Uri.EscapeDataString(t.From) + "&destination=" + Uri.EscapeDataString(t.To);
    }

    // ---------- What the panel asks for ----------

    public override object Do(string action, object a)
    {
        switch (action)
        {
            case "trips":
                // The editor's trip list, with addresses, for editing only (never in the shared state).
                return Trips().Select(t => (object)J.O("id", t.Id, "name", t.Name, "from", t.From, "to", t.To, "arriveBy", t.ArriveBy, "days", t.Days)).ToArray();
            case "saveTrip":
            {
                var id = J.S(a, "id");
                var name = Short(J.S(a, "name"), 40);
                var from = Short(J.S(a, "from"), 200);
                var to = Short(J.S(a, "to"), 200);
                var arrive = J.S(a, "arriveBy").Trim();
                var days = new string(J.S(a, "days").Where(c => c >= '1' && c <= '7').Distinct().OrderBy(c => c).ToArray());
                TimeSpan check;
                if (arrive != "" && !TimeSpan.TryParseExact(arrive, @"hh\:mm", CultureInfo.InvariantCulture, out check)) throw new ArgumentException("Arrive by is a time like 09:00.");
                if (from == "" || to == "") throw new ArgumentException("Type where the trip starts and where it ends.");
                Trip t;
                lock (gate)
                {
                    var list = Trips();
                    if (tripsUnreadable) throw new ArgumentException("Your saved trips could not be read, so they are left as they are. Ask for help before changing them.");
                    t = id == "" ? null : list.FirstOrDefault(x => x.Id == id);
                    if (t == null)
                    {
                        if (list.Count >= 12) throw new ArgumentException("Up to 12 trips can be pinned.");
                        t = new Trip { Id = Guid.NewGuid().ToString("N").Substring(0, 10) };
                        list.Add(t);
                    }
                    t.Name = name; t.ArriveBy = arrive; t.Days = days;
                    if (t.From != from || t.To != to) { t.From = from; t.To = to; t.GeoFor = ""; readings.Remove(t.Id); if (history != null) history.Remove(t.Id); }
                }
                SaveTrips();
                SaveHistory();
                Log.Write("traffic: trip saved");
                Refresh();
                return J.O("id", t.Id);
            }
            case "deleteTrip":
            {
                var id = J.S(a, "id");
                lock (gate)
                {
                    if (Trips() != null && tripsUnreadable) throw new ArgumentException("Your saved trips could not be read, so they are left as they are.");
                    Trips().RemoveAll(x => x.Id == id); readings.Remove(id); if (history != null) history.Remove(id); }
                SaveTrips();
                SaveHistory();
                Log.Write("traffic: trip removed");
                Refresh();
                return null;
            }
            case "key":
            {
                var which = J.S(a, "which");
                var names = new Dictionary<string, string> { { "google", "googleRoutesKey" }, { "tomtom", "tomtomKey" }, { "ors", "orsKey" } };
                if (!names.ContainsKey(which)) throw new ArgumentException("Unknown service.");
                var key = J.S(a, "key").Trim();
                if (key.Length > 0 && !Regex.IsMatch(key, @"^[A-Za-z0-9_\-=\.]{16,200}$")) throw new ArgumentException("That does not look like a " + ProviderName(which) + " key.");
                Store.SetSecret(names[which], key);
                lock (gate) foreach (var r in readings.Values) r.Tried = DateTime.MinValue;
                Log.Write("traffic: " + ProviderName(which) + " key " + (key == "" ? "removed" : "saved"));
                Refresh();
                return null;
            }
            case "settings":
            {
                var s = Settings();
                var provider = J.S(a, "provider");
                if (provider != "") { if (!new[] { "auto", "google", "tomtom", "ors" }.Contains(provider)) throw new ArgumentException("Unknown service."); s["provider"] = provider; }
                if (J.Get(a, "every") != null) { var n = (int)J.N(a, "every"); if (n < 5 || n > 30) throw new ArgumentException("Every 5 to 30 minutes."); s["every"] = n; }
                if (J.Get(a, "googleCap") != null) { var n = (int)J.N(a, "googleCap"); if (n < 100 || n > 100000) throw new ArgumentException("A monthly limit of 100 to 100,000 checks."); s["googleCap"] = n; }
                Store.SetSecret("trafficSettings", J.Text(s));
                Refresh();
                return null;
            }
            case "refresh":
            {
                // At most once a minute per trip, whatever is tapped.
                var id = J.S(a, "id");
                lock (gate)
                    foreach (var p in readings.Where(p => id == "" || p.Key == id))
                        if ((DateTime.UtcNow - p.Value.Tried).TotalSeconds > 60) p.Value.Tried = DateTime.MinValue;
                Refresh();
                return null;
            }
            case "open":
            case "qr":
            {
                var t = Trips().FirstOrDefault(x => x.Id == J.S(a, "id"));
                if (t == null || t.To == "") throw new ArgumentException("That trip is gone.");
                var app = J.S(a, "app") == "waze" ? "waze" : "google";
                var url = Link(t, app);
                if (action == "qr") return J.O("rows", Qr.Make(url));
                Process.Start(new ProcessStartInfo(url) { UseShellExecute = true });
                Log.Write("traffic: opened a trip in " + (app == "waze" ? "Waze" : "Google Maps"));
                return null;
            }
        }
        return base.Do(action, a);
    }

    static string Short(string s, int n) { s = Regex.Replace(s ?? "", @"\s+", " ").Trim(); return s.Length > n ? s.Substring(0, n) : s; }
}

// A problem worded for the screen.
class TransportProblem : Exception { public TransportProblem(string text) : base(text) { } }
