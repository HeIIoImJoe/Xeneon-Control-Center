using System;
using System.Linq;

// ---------- Keyboard add-in for World Watch ----------
// Reads the same snapshot as the panel's World Watch tiles (service "worldwatch": WorldWatch.cs). Counts the GDACS red
// and orange alerts of the last week and shows the most serious one. Its model changes only when those counts or that
// alert change, so the keyboard is sent nothing new otherwise.

partial class CenterpieceService
{
    static void RegisterWorldWatch()
    {
        Func<AddinContext, object[]> alerts = c => J.A(c.Snap("worldwatch"), "gdacs").Where(e => J.S(e, "alert") == "Red" || J.S(e, "alert") == "Orange")
            .OrderByDescending(e => J.S(e, "alert") == "Red").ThenByDescending(e => J.N(e, "t")).ToArray();
        OverlayAddins.Register(new OverlayAddin
        {
            Id = "worldwatch", Name = "World Watch: disaster alerts", Group = "World", W = 320, H = 104, Wants = new[] { "worldwatch" },
            Model = c =>
            {
                var list = alerts(c);
                var top = list.FirstOrDefault();
                return list.Count(e => J.S(e, "alert") == "Red") + "|" + list.Length + "|" + (top == null ? "" : J.S(top, "id") + J.S(top, "alert"))
                    + "|" + (c.Snap("worldwatch") == null ? "wait" : "");
            },
            Draw = (c, g, r) =>
            {
                var t = c.Theme;
                if (c.Snap("worldwatch") == null) { Placeholder(c, g, r, '\uE909', "WORLD WATCH", "Starting..."); return; }
                var list = alerts(c);
                var red = list.Count(e => J.S(e, "alert") == "Red");
                var top = list.FirstOrDefault();
                if (top == null) { c.Stat(g, r, "WORLD WATCH", "No major alerts", "GDACS, last 7 days", -1, t.Good); return; }
                var name = J.S(top, "name");
                if (name.Length == 0) name = J.S(top, "country");
                c.Stat(g, r, red > 0 ? red + " RED ALERT" + (red == 1 ? "" : "S") : list.Length + " ORANGE ALERT" + (list.Length == 1 ? "" : "S"), name,
                    J.S(top, "alert") + " alert" + (J.S(top, "country").Length > 0 && J.S(top, "country") != name ? ", " + J.S(top, "country") : "") + " \u00b7 GDACS", -1, red > 0 ? t.Hot : t.Accent);
            }
        });
    }
}
