using System;
using System.Collections.Generic;
using System.Globalization;
using System.Linq;
using System.Text;

// ---------- Earthquakes (service "quakes", iss-quakes session) ----------
// USGS GeoJSON summary feeds (earthquake.usgs.gov, US public domain, refreshed every minute by USGS). Read only while a
// screen or the keyboard shows something that uses them, or while a Live Earthquakes tile has its alert on:
// - the past day, magnitude 2.5 and up, every 5 minutes (about 30 KB);
// - the past week, magnitude 4.5 and up, every 30 minutes (about 100 KB), for 7-day views (World Watch reads the same snapshot);
// - the past week, magnitude 2.5 and up, every 6 hours (about 330 KB), only for what a normal day looks like.
// The snapshot: { at, list: [{ id, mag, lat, lon, depth, t, place, tsunami, felt, sig, alert, url }] (24 h, newest first),
//   week: [same, magnitude 4.5 and up, 7 days, newest first], normal: { m25, m45 } (per day, the 6 days before the last 24 h),
//   ready, error }. alert is USGS PAGER's colour (green, yellow, orange, red) or null; sig is USGS significance (0-1000+);
//   url is the USGS event page.

class QuakeService : Service
{
    static readonly string[] Hosts = { "earthquake.usgs.gov" };
    const string Feed = "https://earthquake.usgs.gov/earthquakes/feed/v1.0/summary/";
    const int DayEvery = 5 * 60000, WeekEvery = 30 * 60000, NormalEvery = 6 * 3600000;

    public static QuakeService Instance;
    public QuakeService() : base("quakes", 60000) { Instance = this; }

    // Alerts listen even when no screen shows the tile (core.js checks the snapshot): any tile with its alert on.
    public override bool AlwaysOn { get { return AlertTile(); } }
    static bool AlertTile()
    {
        bool found = false;
        Action<object> walk = null;
        walk = t => { if (found || t == null) return; if (J.S(t, "type") == "liveQuakes" && J.B(t, "alert")) found = true; foreach (var c in J.A(t, "tiles")) walk(c); };
        foreach (var p in J.A(Store.Config, "panels")) foreach (var t in J.A(p, "tiles")) walk(t);
        return found;
    }

    object[] day = null, week = null;
    Dictionary<string, object> normal = null;
    DateTime dayAt = DateTime.MinValue, weekAt = DateTime.MinValue, normalAt = DateTime.MinValue;
    string dayError = null, weekError = null;

    protected override object Read()
    {
        var now = DateTime.UtcNow;
        if ((now - dayAt).TotalMilliseconds >= DayEvery)
        {
            dayAt = now;
            try { day = Load("2.5_day", 0); dayError = null; }
            catch (Exception e) { dayError = Why(e); }
        }
        if ((now - weekAt).TotalMilliseconds >= WeekEvery)
        {
            weekAt = now;
            try { week = Load("4.5_week", 4.5); weekError = null; }
            catch (Exception e) { weekError = Why(e); }
        }
        if ((now - normalAt).TotalMilliseconds >= NormalEvery)
        {
            normalAt = now;
            try
            {
                var all = Load("2.5_week", 0);
                var nowMs = Ms(now);
                Func<double, double> perDay = m => all.Count(q => J.N(q, "mag") >= m && J.N(q, "t") >= nowMs - 7 * 86400000.0 && J.N(q, "t") < nowMs - 86400000.0) / 6.0;
                normal = J.O("m25", Math.Round(perDay(2.5), 1), "m45", Math.Round(perDay(4.5), 1));
            }
            catch (Exception) { normalAt = now.AddMilliseconds(-NormalEvery + 15 * 60000); } // try again in 15 minutes (the tile just leaves out "normal day")
        }
        return J.O("at", Ms(dayAt), "list", day ?? new object[0], "week", week ?? new object[0], "normal", normal,
            "ready", day != null, "error", dayError ?? weekError);
    }

    static double Ms(DateTime utc) { return Math.Round((utc - new DateTime(1970, 1, 1, 0, 0, 0, DateTimeKind.Utc)).TotalMilliseconds); }

    static string Why(Exception e)
    {
        var fail = e as HttpFail;
        return fail != null ? "USGS answered " + fail.Status : e is SafeWeb.Refused ? "USGS could not be reached safely" : "USGS is unavailable";
    }

    // One feed as plain quakes, newest first.
    static object[] Load(string name, double minMag)
    {
        byte[] body;
        var status = SafeWeb.Get(Feed + name + ".geojson", Hosts, 2 * 1024 * 1024, "application/geo+json, application/json", out body);
        if (status != 200) throw new HttpFail(status, "");
        var data = J.Parse(Encoding.UTF8.GetString(body));
        var list = new List<object>();
        foreach (var f in J.A(data, "features"))
        {
            var p = J.Get(f, "properties");
            var c = J.A(f, "geometry.coordinates");
            if (p == null || c.Length < 2 || J.Get(p, "mag") == null) continue;
            var mag = Math.Round(J.N(p, "mag"), 1);
            if (mag < minMag) continue;
            list.Add(J.O("id", J.S(f, "id"), "mag", mag, "lon", Math.Round(Convert.ToDouble(c[0], CultureInfo.InvariantCulture), 3),
                "lat", Math.Round(Convert.ToDouble(c[1], CultureInfo.InvariantCulture), 3),
                "depth", c.Length > 2 && c[2] != null ? Math.Round(Convert.ToDouble(c[2], CultureInfo.InvariantCulture)) : 0,
                "t", J.N(p, "time"), "place", Clip(J.S(p, "place"), 120), "tsunami", J.N(p, "tsunami") > 0, "felt", (int)J.N(p, "felt"),
                "sig", (int)J.N(p, "sig"), "alert", Pager(J.S(p, "alert")), "url", Page(J.S(p, "url"))));
        }
        return list.OrderByDescending(q => J.N(q, "t")).ToArray();
    }

    static object Pager(string a) { return a == "green" || a == "yellow" || a == "orange" || a == "red" ? a : null; }
    // Only USGS's own event pages, so a tile never opens anything else.
    static object Page(string u) { return u.StartsWith("https://earthquake.usgs.gov/earthquakes/eventpage/", StringComparison.Ordinal) && u.Length < 200 ? u : null; }

    static string Clip(string s, int n) { s = (s ?? "").Trim(); return s.Length > n ? s.Substring(0, n) : s.Length == 0 ? "Unknown place" : s; }
}
