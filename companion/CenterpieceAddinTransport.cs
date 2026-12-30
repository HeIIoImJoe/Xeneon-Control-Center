using System;
using System.Collections.Generic;
using System.Drawing;
using System.Globalization;
using System.Linq;

// ---------- Keyboard add-ins for travel (transport session) ----------
// By default both sit on the space bar (train on its left, trip on its right), which has no legend to hide.
// Next train: the next departure on a pinned train board (a Train departures tile or Next train bar part sets the
// station). Trip time: a pinned trip's driving time, with leave-by. Both read the same snapshots as the panel's tiles;
// trips carry names and minutes only, never addresses. Models in whole minutes.

partial class CenterpieceService
{
    // A box covering whole keys of one row, its edges in the gaps between keys: row 0-4, and the keys' left and right
    // edges in KeyGrid units (1800 across, 500 down; most keys are 100 wide). 4 px in from each gap, 3 px from each row edge.
    static Rectangle Spot(int row, int left, int right)
    {
        int x = (int)Math.Ceiling(left * ScreenW / 1800.0) + 4, x2 = (int)Math.Floor(right * ScreenW / 1800.0) - 4;
        int y = (int)Math.Ceiling(row * 100 * ScreenH / 500.0) + 3;
        return new Rectangle(x, y, x2 - x, 104);
    }

    // What a travel add-in shows before it is set up: its icon, then what to do, in the theme's text colour.
    static void Placeholder(AddinContext c, Graphics g, RectangleF r, char glyph, string title, string sub)
    {
        var t = c.Theme;
        float pad = 10, icon = Math.Min(40, r.Height - pad * 2);
        var iconBox = new RectangleF(r.X + pad, r.Y + (r.Height - icon) / 2, icon, icon);
        using (var f = new Font("Segoe MDL2 Assets", icon * 0.8f, FontStyle.Regular, GraphicsUnit.Pixel))
        using (var b = new SolidBrush(t.Accent))
        using (var fmt = new StringFormat { Alignment = StringAlignment.Center, LineAlignment = StringAlignment.Center })
            g.DrawString(glyph.ToString(), f, b, iconBox, fmt);
        var text = new RectangleF(iconBox.Right + 10, r.Y + pad, r.Right - iconBox.Right - 10 - pad, r.Height - pad * 2);
        c.Text(g, title, 17, FontStyle.Bold, t.Text, new RectangleF(text.X, text.Y + text.Height * 0.12f, text.Width, text.Height * 0.42f), StringAlignment.Near, false, StringAlignment.Center);
        c.Text(g, sub, 13, FontStyle.Regular, t.Text, new RectangleF(text.X, text.Y + text.Height * 0.52f, text.Width, text.Height * 0.4f), StringAlignment.Near, true, StringAlignment.Near);
    }

    static void RegisterTransport()
    {
        // ----- Next train -----
        // Minutes from now to "HH:mm" (wrapped into -12 h ... +12 h, so after midnight works).
        Func<string, int?> fromNow = hhmm =>
        {
            TimeSpan t;
            if (!TimeSpan.TryParseExact((hhmm ?? "").TrimEnd('*'), @"hh\:mm", CultureInfo.InvariantCulture, out t)) return null;
            var d = (int)Math.Round((t - DateTime.Now.TimeOfDay).TotalMinutes);
            if (d < -720) d += 1440;
            if (d > 720) d -= 1440;
            return d;
        };
        Func<AddinContext, object[]> train = c =>
        {
            var boards = J.Get(J.Get(c.Snap("transport"), "rail"), "boards") as IDictionary<string, object>;
            if (boards == null) return null;
            foreach (var b in boards.Values)
            {
                var tr = J.A(b, "trains").FirstOrDefault(x =>
                {
                    var s = fromNow(J.S(x, "std")); var e = fromNow(J.S(x, "etd"));
                    return Math.Max(s ?? -9999, e ?? -9999) >= 0;
                });
                if (tr != null) return new[] { b, tr };
            }
            return new object[] { boards.Values.FirstOrDefault(), null };
        };
        Func<object, string> expected = tr => J.B(tr, "cancelled") ? "Cancelled" : J.N(tr, "delay") > 0 ? J.S(tr, "etd").TrimEnd('*') + " (+" + (int)J.N(tr, "delay") + ")" : J.S(tr, "etd");
        OverlayAddins.Register(new OverlayAddin
        {
            Id = "train", Name = "Next train", Group = "Travel", W = 360, H = 104, X = Spot(4, 375, 1000).X, Y = Spot(4, 375, 1000).Y, Wants = new[] { "transport" },
            Model = c =>
            {
                if (TransportService.Instance != null) TransportService.Instance.Look("rail:*"); // it shows the first board with a train
                var x = train(c);
                if (x == null || x[0] == null) return "none";
                if (x[1] == null) return J.B(x[0], "needsKey") ? "key" : "empty";
                return J.S(x[1], "std") + "|" + J.S(x[1], "dest") + "|" + J.S(x[1], "platform") + "|" + expected(x[1]);
            },
            Draw = (c, g, r) =>
            {
                var t = c.Theme;
                var x = train(c);
                if (x == null || x[0] == null) { Placeholder(c, g, r, '\uE7C0', "Set up trains", "Pin a station on a Train departures tile"); return; }
                if (x[1] == null)
                {
                    if (J.B(x[0], "needsKey")) Placeholder(c, g, r, '\uE7C0', "Add a National Rail key", "In Connections, under Travel");
                    else Placeholder(c, g, r, '\uE7C0', "No trains", "Nothing in the next two hours");
                    return;
                }
                var tr = x[1];
                bool cancelled = J.B(tr, "cancelled"), late = !cancelled && (J.N(tr, "delay") >= 5 || J.S(tr, "etd") == "Delayed");
                var sub = J.S(tr, "dest") + (J.S(tr, "platform") != "" ? " · P" + J.S(tr, "platform") : "") + " · " + expected(tr);
                c.Stat(g, r, cancelled ? "CANCELLED" : "NEXT TRAIN", J.S(tr, "std"), sub, -1, cancelled ? t.Hot : late ? t.Accent : t.Good);
            }
        });

        // ----- Trip time -----
        Func<AddinContext, object> trip = c =>
        {
            var all = J.A(c.Snap("traffic"), "trips");
            var id = c.Opt("trip");
            return (id != "" ? all.FirstOrDefault(x => J.S(x, "id") == id) : null) ?? all.FirstOrDefault(x => J.N(x, "mins") >= 0) ?? all.FirstOrDefault();
        };
        Func<double, string> clock = ms => ms <= 0 ? "" : DateTime.SpecifyKind(new DateTime(1970, 1, 1).AddMilliseconds(ms), DateTimeKind.Utc).ToLocalTime().ToString("HH:mm");
        OverlayAddins.Register(new OverlayAddin
        {
            Id = "trip", Name = "Trip time", Group = "Travel", W = Spot(4, 375, 1000).Right - (Spot(4, 375, 1000).X + 368), H = 104, X = Spot(4, 375, 1000).X + 368, Y = Spot(4, 375, 1000).Y, Wants = new[] { "traffic" },
            // The pinned trips by name (no addresses), from the traffic service.
            OptionsNow = () =>
            {
                var s = TrafficService.Instance == null ? null : TrafficService.Instance.Snapshot;
                var o = new List<string> { "trip", "Trip", "", "The first trip" };
                foreach (var x in J.A(s, "trips")) { o.Add(J.S(x, "id")); o.Add(J.S(x, "name")); }
                return new[] { o.ToArray() };
            },
            Model = c =>
            {
                var x = trip(c);
                if (TrafficService.Instance != null) TrafficService.Instance.Look(new[] { x != null && J.S(x, "id") == c.Opt("trip") ? J.S(x, "id") : "*" });
                return x == null ? "none" : J.S(x, "id") + "|" + J.N(x, "mins") + "|" + J.N(x, "usual") + "|" + J.B(x, "slow") + "|" + clock(J.N(x, "leaveBy")) + "|" + J.S(x, "problem");
            },
            Draw = (c, g, r) =>
            {
                var t = c.Theme;
                var x = trip(c);
                if (x == null) { Placeholder(c, g, r, '\uE804', "Set up a trip", "Add one on a Trip time tile"); return; }
                double mins = J.N(x, "mins"), usual = J.N(x, "usual");
                var leave = clock(J.N(x, "leaveBy"));
                var sub = J.S(x, "problem") != "" && mins < 0 ? J.S(x, "problem")
                    : string.Join(" · ", new[] { usual > 0 ? "usually " + usual + " min" : "", leave != "" ? "leave by " + leave : "" }.Where(p => p != ""));
                c.Stat(g, r, J.S(x, "name").ToUpperInvariant(), mins >= 0 ? mins + " min" : "...", sub, -1, J.B(x, "slow") ? t.Hot : t.Good);
            }
        });
    }
}
