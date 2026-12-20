using System;
using System.Drawing;
using System.Linq;

// ---------- Keyboard add-ins for the space station and earthquakes (iss-quakes session) ----------
// Both read the same snapshots as the panel's tiles (services "iss" and "quakes": Iss.cs, Quakes.cs). Their models
// change only when what they show changes: the station's place and the next visible pass in whole minutes; the biggest
// earthquake of the last 24 hours, its age in hours and the day's count.

partial class CenterpieceService
{
    static string IssClock(double ms) { return DateTime.SpecifyKind(new DateTime(1970, 1, 1).AddMilliseconds(ms), DateTimeKind.Utc).ToLocalTime().ToString("HH:mm"); }

    // "in 3 h 12 min", "in 42 min", "now" for a pass starting at ms.
    static string IssIn(double ms)
    {
        var mins = (int)Math.Ceiling((ms - IssService.Ms(DateTime.UtcNow)) / 60000);
        if (mins <= 0) return "now";
        if (mins < 60) return "in " + mins + " min";
        if (mins < 24 * 60) return "in " + mins / 60 + " h " + mins % 60 + " min";
        return "in " + mins / 1440 + " d " + (mins % 1440) / 60 + " h";
    }

    static object IssNextVisible(object snap)
    {
        var now = IssService.Ms(DateTime.UtcNow);
        return J.A(snap, "passes").FirstOrDefault(p => J.B(p, "visible") && J.N(p, "visEnd") > now);
    }

    static void RegisterWorld()
    {
        // ----- Where the ISS is -----
        OverlayAddins.Register(new OverlayAddin
        {
            Id = "issNow", Name = "Where the ISS is", Group = "Space and Earth", W = 320, H = 104, Wants = new[] { "iss" },
            Model = c =>
            {
                var s = c.Snap("iss");
                var now = J.Get(s, "now");
                var pass = IssNextVisible(s);
                return J.S(now, "place") + "|" + J.B(now, "sunlit") + "|" + (J.Get(s, "home") == null ? "nohome" : pass == null ? "none" : IssClock(J.N(pass, "visStart")) + IssIn(J.N(pass, "visStart")));
            },
            Draw = (c, g, r) =>
            {
                var t = c.Theme;
                var s = c.Snap("iss");
                var now = J.Get(s, "now");
                if (now == null) { Placeholder(c, g, r, '\uE909', "ISS", "Finding the station..."); return; }
                var pass = IssNextVisible(s);
                var sub = J.Get(s, "home") == null ? (J.B(now, "sunlit") ? "In sunlight" : "In Earth's shadow")
                    : pass == null ? "No visible pass in 5 days"
                    : J.N(pass, "visStart") <= IssService.Ms(DateTime.UtcNow) ? "Visible now: look up!" : "Visible " + IssIn(J.N(pass, "visStart")) + " (" + IssClock(J.N(pass, "visStart")) + ")";
                c.Stat(g, r, "ISS OVER", J.S(now, "place"), sub, -1, pass != null && J.N(pass, "visStart") <= IssService.Ms(DateTime.UtcNow) ? t.Good : t.Accent);
            }
        });

        // ----- Biggest earthquake today -----
        Func<AddinContext, object> biggest = c => J.A(c.Snap("quakes"), "list").OrderByDescending(q => J.N(q, "mag")).ThenByDescending(q => J.N(q, "t")).FirstOrDefault();
        Func<double, string> ago = ms => { var h = (int)Math.Floor((IssService.Ms(DateTime.UtcNow) - ms) / 3600000); return h < 1 ? "in the last hour" : h + " h ago"; };
        OverlayAddins.Register(new OverlayAddin
        {
            Id = "quakeBig", Name = "Biggest earthquake today", Group = "Space and Earth", W = 320, H = 104, Wants = new[] { "quakes" },
            Model = c =>
            {
                var q = biggest(c);
                return q == null ? "none" : J.S(q, "id") + "|" + J.N(q, "mag") + "|" + ago(J.N(q, "t")) + "|" + J.A(c.Snap("quakes"), "list").Length;
            },
            Draw = (c, g, r) =>
            {
                var t = c.Theme;
                var q = biggest(c);
                if (q == null) { Placeholder(c, g, r, '\uE7BA', "Earthquakes", J.B(c.Snap("quakes"), "ready") ? "None of 2.5+ in 24 h" : "Reading USGS..."); return; }
                var place = J.S(q, "place");
                var m = System.Text.RegularExpressions.Regex.Match(place, @"^\d+(\.\d+)? ?km [NSEW]{1,3} of (.+)$");
                if (m.Success) place = m.Groups[2].Value;
                var mag = J.N(q, "mag");
                c.Stat(g, r, "BIGGEST QUAKE · " + J.A(c.Snap("quakes"), "list").Length + " IN 24 H", "M" + mag.ToString("0.0", System.Globalization.CultureInfo.InvariantCulture),
                    place + " · " + ago(J.N(q, "t")), (float)Math.Min(1, mag / 9), mag >= 6 ? t.Hot : t.Accent);
            }
        });
    }
}
