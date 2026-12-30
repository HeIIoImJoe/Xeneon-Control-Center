using System;
using System.Collections.Generic;
using System.Globalization;
using System.Linq;
using System.Text;
using System.Text.RegularExpressions;

// ---------- The International Space Station (service "iss", iss-quakes session) ----------
// Sources, all free and keyless:
// - CelesTrak (celestrak.org): the orbit as two-line elements. CelesTrak updates them about every 2 hours and answers a
//   repeat download before then with 403; 50 errors in 2 hours block the address. So: one read when the copy is 2 hours
//   old, nothing more after any answer but 200 until 2 hours have passed, and the last good copy is kept in data\.
// - wheretheiss.at: the live position, every 10 seconds, only while a screen or the keyboard shows the station.
//   Its /coordinates call names the country below (once a minute); over the sea the place comes from IssMath.Water.
// - corquaid's people-in-space list on GitHub (MIT licence): who is on board, every 6 hours.
// Passes over home (config "home": { name, lat, lon }, set in Settings and shared with World Watch) are worked out here
// from the elements, for the tile, its pop-up, the top bar and the keyboard add-in.
// The snapshot: { tle: [l1, l2], tleAt, now: { t, lat, lon, alt, speed, sunlit, place, land }, crew: { expedition, people },
//   home: { name, lat, lon }, passes: [{ start, end, maxEl, maxAt, fromAz, toAz, visible, visStart, visEnd, visFromAz, visToAz }],
//   error }

class IssService : Service
{
    static readonly string[] Hosts = { "celestrak.org", "api.wheretheiss.at", "corquaid.github.io" };
    public static IssService Instance;
    public IssService() : base("iss", 10000) { Instance = this; }

    // Pass pop-ups listen with no screen showing the tile: any ISS tile with pop-ups on, once home is set.
    public override bool AlwaysOn { get { return Home() != null && PopupTile(); } }
    static bool PopupTile()
    {
        return TransportService.LayoutItems().Any(t => J.S(t, "type") == "issTracker" && !J.B(t, "noPopups"));
    }

    // Home from the panel's settings (Settings, Your location), or null.
    public static object Home()
    {
        var h = J.Get(Store.Config, "home");
        if (h == null || J.Get(h, "lat") == null || J.Get(h, "lon") == null) return null;
        var lat = J.N(h, "lat"); var lon = J.N(h, "lon");
        if (Math.Abs(lat) > 90 || Math.Abs(lon) > 180) return null;
        return J.O("name", J.S(h, "name"), "lat", lat, "lon", lon);
    }

    // The home place name and its parts, for the diagnostic report's redaction (companion\Diagnostics.cs Names()).
    public static IEnumerable<string> PrivateWords()
    {
        var h = Home();
        var name = h == null ? "" : (J.S(h, "name") ?? "");
        foreach (var w in Regex.Split(name, @"\s*,\s*")) if (w.Trim().Length > 0) yield return w.Trim();
    }

    string[] tle; DateTime tleAt = DateTime.MinValue, tleTried = DateTime.MinValue;
    IssMath.Elements el;
    object now; DateTime nowTried = DateTime.MinValue, placeAt = DateTime.MinValue; string place = ""; bool land;
    object crew; DateTime crewAt = DateTime.MinValue;
    object[] passes = new object[0]; DateTime passesAt = DateTime.MinValue; string passesFor = "";
    readonly Dictionary<string, string> errors = new Dictionary<string, string>();
    string TleFile { get { return System.IO.Path.Combine(Store.Dir, "iss-tle.txt"); } }

    protected override object Read()
    {
        var utc = DateTime.UtcNow;
        if (tle == null) LoadSaved();
        // The orbit: when the copy is 2 hours old, and never sooner than 2 hours after a failed try.
        if ((utc - tleAt).TotalHours >= 2 && (utc - tleTried).TotalHours >= 2) ReadTle(utc);
        if (Shown)
        {
            // Once a minute: the tile works out the station's place itself from the orbit, and this keeps it honest. Sooner
            // after a failed try, and every turn while there is no orbit to work from.
            if ((utc - nowTried).TotalSeconds >= (el == null ? 5 : errors.ContainsKey("now") ? 30 : 55)) { nowTried = utc; Try("now", () => ReadNow(utc)); }
            if ((utc - crewAt).TotalHours >= 6) { crewAt = utc; Try("crew", ReadCrew); }
        }
        var home = Home();
        var key = home == null ? "" : J.Num(J.N(home, "lat")) + "," + J.Num(J.N(home, "lon"));
        if (el != null && home != null && (key != passesFor || (utc - passesAt).TotalMinutes >= 10 || PassOver(utc)))
        {
            passesFor = key; passesAt = utc;
            passes = IssMath.Passes(el, J.N(home, "lat"), J.N(home, "lon"), utc.AddMinutes(-15), 5).Take(12).ToArray();
        }
        if (home == null) { passes = new object[0]; passesFor = ""; }
        return J.O("tle", tle, "tleAt", Ms(tleAt), "now", now, "crew", crew, "home", home, "passes", passes,
            "error", errors.Count == 0 ? null : string.Join("; ", errors.Values.ToArray()));
    }

    // The first pass in the list has ended: work them out again.
    bool PassOver(DateTime utc) { return passes.Length > 0 && J.N(passes[0], "end") < Ms(utc) - 60000; }

    void Try(string what, Action job)
    {
        try { job(); errors.Remove(what); }
        catch (Exception e)
        {
            var fail = e as HttpFail;
            var who = what == "tle" ? "CelesTrak" : what == "crew" ? "The crew list" : "wheretheiss.at";
            errors[what] = who + (fail != null ? " answered " + fail.Status : " is unavailable");
        }
    }

    void LoadSaved()
    {
        try
        {
            var lines = System.IO.File.ReadAllLines(TleFile);
            if (lines.Length >= 3) { var e = IssMath.Parse(lines[1], lines[2]); tle = new[] { lines[1], lines[2] }; el = e; tleAt = DateTime.Parse(lines[0], CultureInfo.InvariantCulture, DateTimeStyles.AdjustToUniversal | DateTimeStyles.AssumeUniversal); }
        }
        catch (Exception) { /* none saved yet */ }
    }

    void ReadTle(DateTime utc)
    {
        tleTried = utc;
        Try("tle", () =>
        {
            var text = Get("https://celestrak.org/NORAD/elements/gp.php?CATNR=25544&FORMAT=TLE", "text/plain");
            var lines = text.Split('\n').Select(l => l.TrimEnd('\r', ' ')).Where(l => l.Length > 0).ToArray();
            var l1 = lines.FirstOrDefault(l => l.StartsWith("1 ")); var l2 = lines.FirstOrDefault(l => l.StartsWith("2 "));
            if (l1 == null || l2 == null) throw new Exception("no elements");
            el = IssMath.Parse(l1, l2);
            tle = new[] { l1, l2 }; tleAt = utc;
            passesAt = DateTime.MinValue;
            try { System.IO.File.WriteAllLines(TleFile, new[] { utc.ToString("o", CultureInfo.InvariantCulture), l1, l2 }); } catch (Exception) { }
        });
    }

    void ReadNow(DateTime utc)
    {
        var d = J.Parse(Get("https://api.wheretheiss.at/v1/satellites/25544", "application/json"));
        double lat = J.N(d, "latitude"), lon = J.N(d, "longitude");
        if ((utc - placeAt).TotalSeconds >= 60)
        {
            placeAt = utc;
            string code = "";
            try { code = J.S(J.Parse(Get("https://api.wheretheiss.at/v1/coordinates/" + J.Num(Math.Round(lat, 3)) + "," + J.Num(Math.Round(lon, 3)), "application/json")), "country_code"); }
            catch (Exception) { /* keep the sea or last name */ }
            land = code.Length == 2 && code != "??";
            place = land ? Country(code) : IssMath.Water(lat, lon);
        }
        now = J.O("t", J.N(d, "timestamp") * 1000, "lat", Math.Round(lat, 4), "lon", Math.Round(lon, 4), "alt", Math.Round(J.N(d, "altitude"), 1),
            "speed", Math.Round(J.N(d, "velocity")), "sunlit", J.S(d, "visibility") == "daylight", "place", place, "land", land);
    }

    static string Country(string code)
    {
        try { return new RegionInfo(code.ToUpperInvariant()).EnglishName; } catch (Exception) { return code.ToUpperInvariant(); }
    }

    void ReadCrew()
    {
        var d = J.Parse(Get("https://corquaid.github.io/international-space-station-APIs/JSON/people-in-space.json", "application/json"));
        var people = J.A(d, "people").Where(p => J.B(p, "iss")).Take(20).Select(p => (object)J.O(
            "name", Clip(J.S(p, "name")), "country", Clip(J.S(p, "country")), "agency", Clip(J.S(p, "agency")), "role", Clip(J.S(p, "position")),
            "craft", Clip(J.S(p, "spacecraft")), "launched", J.N(p, "launched") * 1000)).ToArray();
        crew = J.O("expedition", J.Get(d, "iss_expedition"), "people", people);
    }

    static string Clip(string s) { s = (s ?? "").Trim(); return s.Length > 60 ? s.Substring(0, 60) : s; }

    static string Get(string url, string accept)
    {
        byte[] body;
        var status = SafeWeb.Get(url, Hosts, 512 * 1024, accept, out body);
        if (status != 200) throw new HttpFail(status, "");
        return Encoding.UTF8.GetString(body);
    }

    public static double Ms(DateTime utc) { return Math.Round((utc - new DateTime(1970, 1, 1, 0, 0, 0, DateTimeKind.Utc)).TotalMilliseconds); }

    // Settings, Your location: a town looked up with Open-Meteo's place search (also used by World Watch).
    public override object Do(string action, object args)
    {
        if (action == "findPlace") return Places(J.S(args, "q"));
        return base.Do(action, args);
    }

    public static object Places(string q)
    {
        q = (q ?? "").Trim();
        if (q.Length < 2) return new object[0];
        byte[] body;
        var status = SafeWeb.Get("https://geocoding-api.open-meteo.com/v1/search?count=6&language=en&format=json&name=" + Uri.EscapeDataString(q.Length > 60 ? q.Substring(0, 60) : q),
            new[] { "geocoding-api.open-meteo.com" }, 256 * 1024, "application/json", out body);
        if (status != 200) throw new Exception("The place search is unavailable right now.");
        return J.A(J.Parse(Encoding.UTF8.GetString(body)), "results").Select(r => (object)J.O("name", J.S(r, "name"),
            "where", string.Join(", ", new[] { J.S(r, "admin1"), J.S(r, "country") }.Where(x => x.Length > 0).ToArray()),
            "lat", Math.Round(J.N(r, "latitude"), 4), "lon", Math.Round(J.N(r, "longitude"), 4))).ToArray();
    }
}

// The orbit and sky maths (the same as widget\scripts\iss.js): the TLE's mean elements with the Earth's flattening (J2)
// turning the orbit plane and perigee, plus the drag term. Within a few tens of km of SGP4 over a day or two: plenty
// for pass times to about a minute.
static class IssMath
{
    const double Mu = 398600.4418, Re = 6378.137, F = 1 / 298.257223563, J2 = 0.00108262998905, Deg = Math.PI / 180, Tau = 2 * Math.PI;

    public class Elements { public double Epoch, I, Raan, E, Argp, M, N, Ndot, A, RaanDot, ArgpDot, MDot; }

    public static Elements Parse(string l1, string l2)
    {
        Func<string, int, int, double> num = (s, a, n) => double.Parse(s.Substring(a, n).Trim(), CultureInfo.InvariantCulture);
        int yy = int.Parse(l1.Substring(18, 2), CultureInfo.InvariantCulture);
        double day = num(l1, 20, 12);
        var epoch = new DateTime(yy < 57 ? 2000 + yy : 1900 + yy, 1, 1, 0, 0, 0, DateTimeKind.Utc).AddDays(day - 1);
        var e = new Elements
        {
            Epoch = IssService.Ms(epoch), I = num(l2, 8, 8) * Deg, Raan = num(l2, 17, 8) * Deg,
            E = double.Parse("0." + l2.Substring(26, 7).Trim(), CultureInfo.InvariantCulture), Argp = num(l2, 34, 8) * Deg, M = num(l2, 43, 8) * Deg,
            N = num(l2, 52, 11) * Tau / 1440, Ndot = num(l1, 33, 10) * 2 * Tau / (1440.0 * 1440.0)
        };
        if (!(e.N > 0)) throw new Exception("bad elements");
        double nSec = e.N / 60;
        e.A = Math.Pow(Mu / (nSec * nSec), 1.0 / 3);
        double p = e.A * (1 - e.E * e.E), k = 1.5 * J2 * (Re / p) * (Re / p), c = Math.Cos(e.I);
        e.RaanDot = -k * e.N * c;
        e.ArgpDot = 0.5 * k * e.N * (5 * c * c - 1);
        e.MDot = e.N * (1 + 0.5 * k * Math.Sqrt(1 - e.E * e.E) * (3 * c * c - 1));
        return e;
    }

    static double Gmst(double ms)
    {
        double d = ms / 86400000 + 2440587.5 - 2451545.0, g = 280.46061837 + 360.98564736629 * d;
        return ((g % 360) + 360) % 360 * Deg;
    }

    // Inertial and Earth-fixed position (km) at a time in ms.
    public static void Position(Elements el, double ms, double[] eci, double[] ecef)
    {
        double t = (ms - el.Epoch) / 60000, n = el.N + el.Ndot * t, a = el.A * Math.Pow(el.N / n, 2.0 / 3);
        double m = el.M + el.MDot * t + 0.5 * el.Ndot * t * t;
        m = ((m % Tau) + Tau) % Tau;
        double E = m;
        for (int k = 0; k < 8; k++) E -= (E - el.E * Math.Sin(E) - m) / (1 - el.E * Math.Cos(E));
        double nu = 2 * Math.Atan2(Math.Sqrt(1 + el.E) * Math.Sin(E / 2), Math.Sqrt(1 - el.E) * Math.Cos(E / 2)), r = a * (1 - el.E * Math.Cos(E));
        double raan = el.Raan + el.RaanDot * t, u = el.Argp + el.ArgpDot * t + nu;
        double cO = Math.Cos(raan), sO = Math.Sin(raan), ci = Math.Cos(el.I), si = Math.Sin(el.I), cu = Math.Cos(u), su = Math.Sin(u);
        eci[0] = r * (cO * cu - sO * su * ci); eci[1] = r * (sO * cu + cO * su * ci); eci[2] = r * su * si;
        double g = Gmst(ms), cg = Math.Cos(g), sg = Math.Sin(g);
        ecef[0] = cg * eci[0] + sg * eci[1]; ecef[1] = -sg * eci[0] + cg * eci[1]; ecef[2] = eci[2];
    }

    static double[] Ground(double lat, double lon)
    {
        double e2 = F * (2 - F), la = lat * Deg, lo = lon * Deg, N = Re / Math.Sqrt(1 - e2 * Math.Sin(la) * Math.Sin(la));
        return new[] { N * Math.Cos(la) * Math.Cos(lo), N * Math.Cos(la) * Math.Sin(lo), N * (1 - e2) * Math.Sin(la) };
    }

    // Elevation and compass bearing (degrees) of an Earth-fixed point from a place.
    static void Look(double[] obs, double lat, double lon, double[] p, out double el, out double az)
    {
        double la = lat * Deg, lo = lon * Deg, dx = p[0] - obs[0], dy = p[1] - obs[1], dz = p[2] - obs[2];
        double sla = Math.Sin(la), cla = Math.Cos(la), slo = Math.Sin(lo), clo = Math.Cos(lo);
        double east = -slo * dx + clo * dy, north = -sla * clo * dx - sla * slo * dy + cla * dz, up = cla * clo * dx + cla * slo * dy + sla * dz;
        el = Math.Atan2(up, Math.Sqrt(east * east + north * north)) / Deg;
        az = (Math.Atan2(east, north) / Deg + 360) % 360;
    }

    // The Sun (Astronomical Almanac low-precision formula): an inertial unit vector, and its declination and the
    // longitude below it (degrees).
    static void Sun(double ms, double[] v, out double dec, out double lon)
    {
        double d = ms / 86400000 + 2440587.5 - 2451545.0, L = (280.460 + 0.9856474 * d) * Deg, g = (357.528 + 0.9856003 * d) * Deg;
        double lam = L + (1.915 * Math.Sin(g) + 0.020 * Math.Sin(2 * g)) * Deg, eps = (23.439 - 0.0000004 * d) * Deg;
        v[0] = Math.Cos(lam); v[1] = Math.Cos(eps) * Math.Sin(lam); v[2] = Math.Sin(eps) * Math.Sin(lam);
        dec = Math.Asin(v[2]) / Deg;
        lon = (Math.Atan2(v[1], v[0]) - Gmst(ms)) / Deg;
        lon = ((lon + 540) % 360) - 180;
    }

    static double SunElevation(double dec, double sunLon, double lat, double lon)
    {
        double la = lat * Deg, de = dec * Deg, h = (lon - sunLon) * Deg;
        return Math.Asin(Math.Sin(la) * Math.Sin(de) + Math.Cos(la) * Math.Cos(de) * Math.Cos(h)) / Deg;
    }

    static bool Sunlit(double[] eci, double[] s)
    {
        double dot = eci[0] * s[0] + eci[1] * s[1] + eci[2] * s[2];
        if (dot > 0) return true;
        double px = eci[0] - dot * s[0], py = eci[1] - dot * s[1], pz = eci[2] - dot * s[2];
        return Math.Sqrt(px * px + py * py + pz * pz) > Re;
    }

    // Passes over a place in the coming days: 10 degrees or more above the horizon. Visible while the sky is dark (Sun 6
    // degrees or more below the horizon) and the station is sunlit.
    public static List<object> Passes(Elements el, double lat, double lon, DateTime fromUtc, int days)
    {
        var list = new List<object>();
        double[] obs = Ground(lat, lon), eci = new double[3], ecef = new double[3], sun = new double[3];
        double from = IssService.Ms(fromUtc), until = from + days * 86400000.0;
        Dictionary<string, object> cur = null;
        for (double t = from; t <= until; t += 20000)
        {
            Position(el, t, eci, ecef);
            double elv, az; Look(obs, lat, lon, ecef, out elv, out az);
            if (elv >= 10)
            {
                if (cur == null) cur = J.O("start", t, "maxEl", 0.0, "maxAt", t, "fromAz", Math.Round(az), "visible", false, "visStart", null, "visEnd", null);
                if (elv > (double)cur["maxEl"]) { cur["maxEl"] = Math.Round(elv, 1); cur["maxAt"] = t; }
                cur["end"] = t; cur["toAz"] = Math.Round(az);
                double dec, sunLon; Sun(t, sun, out dec, out sunLon);
                if (SunElevation(dec, sunLon, lat, lon) <= -6 && Sunlit(eci, sun))
                {
                    if (!(bool)cur["visible"]) { cur["visible"] = true; cur["visStart"] = t; cur["visFromAz"] = Math.Round(az); }
                    cur["visEnd"] = t; cur["visToAz"] = Math.Round(az);
                }
            }
            else if (cur != null) { list.Add(cur); cur = null; }
        }
        if (cur != null) list.Add(cur);
        return list;
    }

    // The ocean or sea at a spot that is not over any country (rough boxes: enough to say where the station is).
    static readonly object[][] Seas = {
        new object[] { "Mediterranean Sea", 30, 46, -6, 36 }, new object[] { "Black Sea", 40.5, 47, 27, 42 }, new object[] { "Caspian Sea", 36, 47.5, 46, 55 },
        new object[] { "Red Sea", 12, 30, 32, 44 }, new object[] { "Persian Gulf", 23, 30.5, 47, 57 }, new object[] { "Gulf of Mexico", 18, 31, -98, -81 },
        new object[] { "Caribbean Sea", 9, 22, -88, -60 }, new object[] { "Baltic Sea", 53, 66, 9, 30 }, new object[] { "North Sea", 51, 61, -4, 9 },
        new object[] { "Bay of Bengal", 5, 23, 80, 95 }, new object[] { "South China Sea", 0, 23, 105, 121 }, new object[] { "Sea of Japan", 33, 52, 127, 142 },
        new object[] { "Hudson Bay", 51, 64, -95, -77 }, new object[] { "Sea of Okhotsk", 44, 62, 135, 162 }, new object[] { "Bering Sea", 52, 66, 162, 180 },
        new object[] { "Bering Sea", 52, 66, -180, -157 }, new object[] { "Tasman Sea", -47, -29, 147, 172 }, new object[] { "Coral Sea", -29, -9, 142, 165 },
        new object[] { "Arabian Sea", 5, 25, 50, 77 }, new object[] { "Gulf of Guinea", -5, 7, -8, 10 }, new object[] { "Philippine Sea", 5, 30, 121, 140 } };
    public static string Water(double lat, double lon)
    {
        foreach (var s in Seas)
        {
            Func<int, double> n = i => Convert.ToDouble(s[i], CultureInfo.InvariantCulture);
            if (lat >= n(1) && lat <= n(2) && lon >= n(3) && lon <= n(4)) return (string)s[0];
        }
        if (lat > 66) return "Arctic Ocean";
        if (lat < -60) return "Southern Ocean";
        if (lat >= 0)
        {
            if (lon >= 20 && lon < 100) return "Indian Ocean";
            if (lon >= -80 && lon < 20) return lat > 8 || lon > -77 ? "Atlantic Ocean" : "Pacific Ocean";
            if (lon >= -100 && lon < -80 && lat > 17) return "Atlantic Ocean";
            return "Pacific Ocean";
        }
        if (lon >= -70 && lon < 20) return "Atlantic Ocean";
        if (lon >= 20 && lon < 147) return "Indian Ocean";
        return "Pacific Ocean";
    }
}
