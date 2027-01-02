using System;
using System.Collections.Generic;
using System.Drawing;
using System.Linq;

// ---------- Keyboard add-ins for the apps (registered at start-up by RegisterAddins) ----------
// Each reads its service's snapshot, the same data the panel's tile shows. Models use whole seconds or minutes.

partial class CenterpieceService
{
    static void RegisterAppAddins()
    {
        RegisterObs(); RegisterHass(); RegisterPrinter(); RegisterHouse(); RegisterCalendar(); RegisterStreams(); RegisterPuffco(); RegisterPuffcoDabs(); RegisterWhatsApp(); RegisterIt();
        RegisterCooler(); // CenterpieceAddinCooler.cs (from the pump-lcd work)
        RegisterTransport(); // CenterpieceAddinTransport.cs (next train, trip time)
        RegisterWorld(); // CenterpieceAddinWorld.cs (where the ISS is, biggest earthquake today)
        RegisterWorldWatch(); // CenterpieceAddinWorldWatch.cs (disaster alerts)
        RegisterLoadouts(); // Loadouts.cs (a COD build and its attachments)
        RegisterWebcam(); // Webcam.cs (whether the webcam is on)
    }

    static string Duration(long seconds)
    {
        var t = TimeSpan.FromSeconds(Math.Max(0, seconds));
        return t.TotalHours >= 1 ? ((int)t.TotalHours) + ":" + t.Minutes.ToString("00") + ":" + t.Seconds.ToString("00") : t.Minutes + ":" + t.Seconds.ToString("00");
    }

    static void Dot(Graphics g, float x, float cy, float d, Color c) { using (var b = new SolidBrush(c)) g.FillEllipse(b, x, cy - d / 2, d, d); }

    // ----- OBS: a LIVE or REC dot with a timer -----
    static void RegisterObs()
    {
        // state, seconds (-1: no timer), for stream then recording
        Func<AddinContext, object[]> read = c =>
        {
            var s = c.Snap("obs");
            if (J.S(s, "status") != "connected") return null;
            Func<string, long> secs = k =>
            {
                var o = J.Get(s, k);
                bool on = J.B(o, "active") && !J.B(o, "paused");
                double ms = J.N(o, "ms") + (on && J.N(o, "at") > 0 ? Math.Max(0, c.NowMs - J.N(o, "at")) : 0);
                return (long)(ms / 1000);
            };
            return new object[] { J.S(J.Get(s, "stream"), "state"), secs("stream"), J.S(J.Get(s, "record"), "state"), secs("record") };
        };
        OverlayAddins.Register(new OverlayAddin
        {
            Id = "obs", Name = "OBS: live or recording", W = 300, H = 104, Wants = new[] { "obs" },
            Options = new[] { new[] { "timer", "Timer", "on", "Show", "off", "Hide" } },
            Model = c =>
            {
                var x = read(c);
                if (x == null) return "off";
                bool timer = c.Opt("timer") != "off";
                return x[0] + "," + (timer ? x[1] : 0) + "," + x[2] + "," + (timer ? x[3] : 0);
            },
            Draw = (c, g, r) =>
            {
                var t = c.Theme;
                var x = read(c);
                if (x == null) { c.Text(g, "OBS not connected", 12, FontStyle.Bold, t.Dim, r, StringAlignment.Center, true, StringAlignment.Center); return; }
                var rows = new List<object[]>(); // word, seconds, colour, paused
                string st = (string)x[0], rec = (string)x[2];
                if (st == "live" || st == "reconnecting") rows.Add(new object[] { st == "live" ? "LIVE" : "RECONNECTING", x[1], st == "live" ? t.Hot : t.Accent, false });
                if (rec == "recording" || rec == "paused") rows.Add(new object[] { "REC", x[3], t.Hot, rec == "paused" });
                if (rows.Count == 0) { c.Text(g, "OBS: not live or recording", 12, FontStyle.Bold, t.Dim, r, StringAlignment.Center, true, StringAlignment.Center); return; }
                var cells = Cells(r, rows.Count);
                for (int n = 0; n < rows.Count; n++)
                {
                    var cell = cells[n]; var row = rows[n];
                    float s = Math.Max(14, Math.Min(cell.Height * 0.36f, (cell.Width - 40) * 0.21f)), d = s * 0.6f, pad = 12;
                    bool paused = (bool)row[3];
                    Color col = paused ? t.Dim : (Color)row[2];
                    // The dot blinks with the timer's seconds (each second is a new frame anyway)
                    if (paused || c.Opt("timer") == "off" || (long)row[1] % 2 == 0) Dot(g, cell.X + pad, cell.Y + cell.Height / 2, d, col);
                    float tx = cell.X + pad + d + 10;
                    string word = (string)row[0] + (paused ? " ❚❚" : "");
                    if (c.Opt("timer") == "off") c.Text(g, word, s, FontStyle.Bold, col, new RectangleF(tx, cell.Y, cell.Right - tx - pad, cell.Height), StringAlignment.Near, false, StringAlignment.Center);
                    else
                    {
                        c.Text(g, word, s * 0.6f, FontStyle.Bold, col, new RectangleF(tx, cell.Y + cell.Height / 2 - s * 1.05f, cell.Right - tx - pad, s * 0.8f), StringAlignment.Near);
                        c.Text(g, Duration((long)row[1]), s, FontStyle.Bold, t.Text, new RectangleF(tx, cell.Y + cell.Height / 2 - s * 0.45f, cell.Right - tx - pad, s * 1.4f), StringAlignment.Near);
                    }
                }
            }
        });
    }

    // ----- Home Assistant: a chosen entity's state (from the entities the panel already shows) -----
    static void RegisterHass()
    {
        Func<AddinContext, string, object> entity = (c, id) => { var all = J.Get(c.Snap("hass"), "entities") as Dictionary<string, object>; object e; return all != null && id != "" && all.TryGetValue(id, out e) ? e : null; };
        OverlayAddins.Register(new OverlayAddin
        {
            Id = "hass", Name = "Home Assistant entity", W = 240, H = 104, Wants = new[] { "hass" },
            OptionsNow = () =>
            {
                var s = Svc("hass");
                var all = J.Get(s == null ? null : s.Snapshot, "entities") as Dictionary<string, object>;
                var o = new List<string> { "entity", "Entity", "", "Choose an entity" };
                if (all == null || all.Count == 0) o[3] = "Show an entity on a panel tile first";
                else foreach (var kv in all.OrderBy(kv => J.S(kv.Value, "n"), StringComparer.CurrentCultureIgnoreCase).Take(200)) { o.Add(kv.Key); o.Add(J.S(kv.Value, "n")); }
                return new[] { o.ToArray(), new[] { "name", "Name", "on", "Show", "off", "Hide" } };
            },
            Model = c => { var e = entity(c, c.Opt("entity")); return e == null ? "none" : J.S(e, "n") + "|" + J.S(e, "s") + "|" + J.S(e, "u") + "|" + J.S(e, "area") + "|" + c.Opt("name"); },
            Draw = (c, g, r) =>
            {
                var t = c.Theme;
                var e = entity(c, c.Opt("entity"));
                if (e == null) { c.Text(g, J.S(c.Snap("hass"), "status") == "connected" ? "Choose an entity in the add-in's settings" : "Home Assistant not connected", 12, FontStyle.Regular, t.Dim, r, StringAlignment.Center, true, StringAlignment.Center); return; }
                string state = J.S(e, "s"), unit = J.S(e, "u");
                if (state == "on" || state == "off" || state == "open" || state == "closed" || state == "home" || state == "unavailable")
                    state = char.ToUpper(state[0]) + state.Substring(1);
                Color tone = state == "On" || state == "Open" ? t.Accent : state == "Unavailable" ? t.Dim : t.Text;
                c.Stat(g, r, c.Opt("name") != "off" ? J.S(e, "n").ToUpperInvariant() : "", state + (unit != "" ? " " + unit : ""), J.S(e, "area"), -1, tone);
            }
        });
    }

    // ----- 3D printer: how far the print is; the printer that is printing first when there are more -----
    static void RegisterPrinter()
    {
        Func<AddinContext, object> pick = c =>
        {
            var all = J.A(c.Snap("bambu"), "printers");
            return all.FirstOrDefault(p => J.S(p, "status") == "online" && (J.S(p, "state") == "running" || J.S(p, "state") == "pause" || J.S(p, "state") == "prepare")) ?? all.FirstOrDefault(p => J.S(p, "status") == "online") ?? all.FirstOrDefault();
        };
        OverlayAddins.Register(new OverlayAddin
        {
            Id = "bambu", Name = "3D printer", W = 260, H = 104, Wants = new[] { "bambu" },
            Model = c => { var p = pick(c); return p == null ? "none" : J.S(p, "name") + "|" + J.S(p, "status") + "|" + J.S(p, "state") + "|" + (int)J.N(p, "percent") + "|" + (int)J.N(p, "remaining") + "|" + J.S(p, "job"); },
            Draw = (c, g, r) =>
            {
                var t = c.Theme; var p = pick(c);
                if (p == null) { c.Text(g, "Add a printer on the panel first", 12, FontStyle.Regular, t.Dim, r, StringAlignment.Center, true, StringAlignment.Center); return; }
                string state = J.S(p, "state"), name = J.S(p, "name").ToUpperInvariant(); int left = (int)J.N(p, "remaining");
                if (J.S(p, "status") != "online") { c.Stat(g, r, name, "Not connected", "", -1, t.Dim); return; }
                if (state == "running" || state == "pause")
                    c.Stat(g, r, name, (int)J.N(p, "percent") + "%", state == "pause" ? "Paused" : left <= 0 ? J.S(p, "job") : "Ready in " + (left >= 60 ? left / 60 + " h " : "") + left % 60 + " min", J.N(p, "percent") / 100, state == "pause" ? t.Hot : t.Accent);
                else c.Stat(g, r, name, state == "prepare" ? "Getting ready" : state == "finish" ? "Finished" : state == "failed" ? "Failed" : "Ready", state == "idle" ? "" : J.S(p, "job"), -1, state == "failed" ? t.Hot : state == "finish" ? t.Good : t.Text);
            }
        });
    }

    // ----- House check: what is open, unlocked or on in the whole home. Asking keeps Home Assistant's lists fresh for 20 seconds. -----
    static void RegisterHouse()
    {
        Func<AddinContext, object> house = c => { if (HassService.Instance != null) HassService.Instance.Do("house", J.O()); return J.S(c.Snap("hass"), "status") == "connected" ? J.Get(c.Snap("hass"), "house") : null; };
        Func<object, string, int> on = (h, kind) => J.A(h, "on." + kind).Length;
        OverlayAddins.Register(new OverlayAddin
        {
            Id = "hassHouse", Name = "House check", W = 260, H = 104, Wants = new[] { "hass" },
            Model = c => { var h = house(c); return h == null ? "none|" + J.S(c.Snap("hass"), "status") : string.Join("|", new[] { "alarm", "locks", "open", "lights" }.Select(k => on(h, k).ToString())) + "|" + J.A(h, "lost").Length; },
            Draw = (c, g, r) =>
            {
                var t = c.Theme; var h = house(c);
                if (h == null) { c.Text(g, J.S(c.Snap("hass"), "status") == "connected" ? "Looking round the house" : "Home Assistant not connected", 12, FontStyle.Regular, t.Dim, r, StringAlignment.Center, true, StringAlignment.Center); return; }
                int alarm = on(h, "alarm"), open = on(h, "open"), locks = on(h, "locks"), lights = on(h, "lights"), lost = J.A(h, "lost").Length;
                var words = new List<string>();
                if (open > 0) words.Add(open + " open");
                if (locks > 0) words.Add(locks + " unlocked");
                if (words.Count == 0 && lost > 0) words.Add(lost + (lost == 1 ? " does not answer" : " do not answer"));
                c.Stat(g, r, "HOUSE", alarm > 0 ? "Smoke, gas or leak" : words.Count > 0 ? string.Join(", ", words) : "All closed", lights == 0 ? "Lights off" : lights + (lights == 1 ? " light on" : " lights on"), -1, alarm > 0 ? t.Hot : words.Count > 0 ? t.Accent : t.Good);
            }
        });
    }

    // The entities the keyboard's Home Assistant add-ins show, for HassService.Pinned (so they stay read even when no panel
    // tile shows them any more). Sorted, comma-separated: it changes only when the choice does.
    public static string KeyboardEntities()
    {
        var me = Instance;
        if (me == null) return "";
        List<string> ids;
        lock (me.ovGate)
            ids = me.ovItems.Where(i => i.P == "hass").SelectMany(i => (i.S ?? "").Split(';')).Where(p => p.StartsWith("entity=")).Select(p => p.Substring(7))
                .Where(e => e != "" && !e.Contains(",")).Distinct().OrderBy(e => e, StringComparer.Ordinal).ToList();
        return string.Join(",", ids);
    }

    // ----- Calendar: the next meeting with a countdown; titles follow the calendar tiles' "Hide titles" -----
    static int calHideRev = -1; static bool calHide;
    static bool CalendarTilesHideTitles()
    {
        if (calHideRev == Store.Revision) return calHide;
        bool hide = false;
        Action<object> walk = null;
        walk = o =>
        {
            var d = o as IDictionary<string, object>;
            if (d != null)
            {
                if (J.S(d, "type") == "calendar" && J.B(d, "hideTitles")) hide = true;
                foreach (var v in d.Values) walk(v);
                return;
            }
            var a = o as object[];
            if (a != null) foreach (var v in a) walk(v);
        };
        walk(Store.Config);
        calHide = hide; calHideRev = Store.Revision;
        return hide;
    }

    static void RegisterCalendar()
    {
        // The meeting on now (earliest-ending) or else the next to start; all-day events are left out.
        Func<AddinContext, object> next = c =>
        {
            long now = c.NowMs;
            var list = J.A(c.Snap("calendar"), "events").Where(e => !J.B(e, "allDay") && J.N(e, "end") > now).ToList();
            var on = list.Where(e => J.N(e, "start") <= now).OrderBy(e => J.N(e, "end")).FirstOrDefault();
            return on ?? list.OrderBy(e => J.N(e, "start")).FirstOrDefault();
        };
        Func<AddinContext, object, string> title = (c, e) =>
        {
            var o = c.Opt("titles");
            bool hide = o == "hide" || (o == "cal" && CalendarTilesHideTitles());
            if (hide) return "Meeting";
            return J.B(e, "private") || J.S(e, "title") == "" ? "Private" : J.S(e, "title");
        };
        // Minutes to go, or minutes left while it is on (negative)
        Func<AddinContext, object, long> minutes = (c, e) =>
        {
            long now = c.NowMs;
            return J.N(e, "start") > now ? (long)Math.Ceiling((J.N(e, "start") - now) / 60000.0) : -(long)Math.Ceiling((J.N(e, "end") - now) / 60000.0);
        };
        OverlayAddins.Register(new OverlayAddin
        {
            Id = "calendar", Name = "Next meeting", W = 360, H = 104, Wants = new[] { "calendar" },
            Options = new[] { new[] { "titles", "Titles", "cal", "Like the calendar tiles", "hide", "Hide", "show", "Show" } },
            Model = c => { var e = next(c); return e == null ? "none" : J.S(e, "id") + "|" + title(c, e) + "|" + minutes(c, e); },
            Draw = (c, g, r) =>
            {
                var t = c.Theme;
                var e = next(c);
                if (e == null) { c.Stat(g, r, "CALENDAR", "Free", "No more meetings today", -1, t.Good); return; }
                long m = minutes(c, e);
                string when;
                if (m < 0) when = (-m) + " min left";
                else if (m < 60) when = "in " + m + " min";
                else if (m < 12 * 60) when = "in " + (m / 60) + " h " + (m % 60) + " m";
                else when = DateTime.SpecifyKind(new DateTime(1970, 1, 1).AddMilliseconds(J.N(e, "start")), DateTimeKind.Utc).ToLocalTime().ToString("ddd HH:mm");
                Color tone = m < 0 ? t.Hot : m <= 5 ? t.Accent : t.Text;
                double share = m < 0 ? (c.NowMs - J.N(e, "start")) / Math.Max(1.0, J.N(e, "end") - J.N(e, "start")) : -1;
                c.Stat(g, r, m < 0 ? "NOW" : "NEXT MEETING", when, title(c, e), share, tone);
            }
        });
    }

    // ----- Twitch and Kick: who's live, as a count and avatars -----
    static void RegisterStreams()
    {
        Func<AddinContext, List<object>> live = c =>
        {
            var who = c.Opt("who");
            return J.A(c.Snap("streams"), "live").Where(x => who == "both" || J.S(x, "p") == who)
                .Where(x => J.S(x, "p") == "twitch" || J.S(x, "p") == "kick").ToList();
        };
        OverlayAddins.Register(new OverlayAddin
        {
            Id = "streams", Name = "Twitch and Kick: who's live", W = 420, H = 104, Wants = new[] { "streams" },
            Options = new[] { new[] { "who", "Services", "both", "Twitch and Kick", "twitch", "Twitch", "kick", "Kick" },
                              new[] { "names", "Names", "on", "Show", "off", "Hide" } },
            Model = c => string.Join(",", live(c).Select(x => J.S(x, "p") + ":" + J.S(x, "name"))) + "|" + c.PicturesReady + "|" + c.Opt("names"),
            Draw = (c, g, r) =>
            {
                var t = c.Theme;
                var list = live(c);
                float pad = 10, head = Math.Min(r.Width * 0.3f, 96);
                c.Text(g, "LIVE", 11, FontStyle.Bold, list.Count > 0 ? t.Hot : t.Dim, new RectangleF(r.X + pad, r.Y + pad, head, 14), StringAlignment.Near);
                float s = Math.Min(r.Height * 0.42f, 40);
                c.Text(g, list.Count.ToString(), s, FontStyle.Bold, list.Count > 0 ? t.Text : t.Dim, new RectangleF(r.X + pad - 2, r.Y + pad + 14, head, s * 1.4f), StringAlignment.Near);
                if (list.Count == 0 || r.Width < 160) return;
                var area = new RectangleF(r.X + pad + head, r.Y + pad, r.Width - head - pad * 2, r.Height - pad * 2);
                bool names = c.Opt("names") != "off" && area.Height >= 70;
                float d = Math.Min(area.Height - (names ? 18 : 0), 72), gap = 8;
                int fits = Math.Max(1, (int)((area.Width + gap) / (d + gap)));
                for (int n = 0; n < Math.Min(fits, list.Count); n++)
                {
                    var x = list[n];
                    var box = new RectangleF(area.X + n * (d + gap), area.Y + (area.Height - d - (names ? 18 : 0)) / 2, d, d);
                    bool more = n == fits - 1 && list.Count > fits;
                    if (more) { c.Text(g, "+" + (list.Count - n), d * 0.36f, FontStyle.Bold, t.Dim, box, StringAlignment.Center, false, StringAlignment.Center); break; }
                    c.Round(g, c.Picture(J.S(x, "avatar")), box);
                    var ring = J.S(x, "p") == "kick" ? Color.FromArgb(255, 83, 252, 24) : Color.FromArgb(255, 145, 70, 255);
                    using (var pen = new Pen(ring, 3)) g.DrawEllipse(pen, box);
                    if (names) c.Text(g, J.S(x, "display"), 10, FontStyle.Bold, t.Dim, new RectangleF(box.X - gap / 2, box.Bottom + 2, d + gap, 16));
                }
            }
        });
    }

    // ----- Puffco: heat state, countdown and battery -----
    static void RegisterPuffco()
    {
        // Seconds of the dab left, counted on from when the device was last read (readAt, at most 3 s on), as the panel does:
        // the device is read about every 1-1.4 s while it heats, so the keyboard's countdown skipped seconds. -1: no countdown.
        Func<AddinContext, object, double> left = (c, d) =>
        {
            double total = J.N(d, "total");
            if ((int)J.N(d, "stateId") != 8 || total <= 0) return -1;
            double at = J.N(d, "readAt"), run = at > 0 ? Math.Max(0, Math.Min(3000, c.NowMs - at)) / 1000 : 0;
            return Math.Max(0, total - Math.Min(total, J.N(d, "elapsed") + run));
        };
        OverlayAddins.Register(new OverlayAddin
        {
            Id = "puffco", Name = "Puffco", W = 300, H = 104, Wants = new[] { "puffco" },
            Model = c =>
            {
                var d = J.Get(c.Snap("puffco"), "device");
                if (d == null) return "none";
                double l = left(c, d);
                return J.S(d, "state") + "|" + (l < 0 ? -1 : (long)l) + "|" + (int)J.N(d, "battery") + "|" + J.B(d, "charging") + "|" + ((int)J.N(d, "stateId") == 7 || (int)J.N(d, "stateId") == 8 ? (int)J.N(d, "heater") + "/" + (int)J.N(d, "target") + "/" + (int)J.N(d, "addedHeat") : "");
            },
            Draw = (c, g, r) =>
            {
                var t = c.Theme;
                var d = J.Get(c.Snap("puffco"), "device");
                if (d == null) { c.Text(g, "Puffco not connected", 12, FontStyle.Regular, t.Dim, r, StringAlignment.Center, true, StringAlignment.Center); return; }
                int id = (int)J.N(d, "stateId");
                double total = J.N(d, "total"), elapsed = J.N(d, "elapsed");
                string value = ""; double share = -1; Color tone = t.Text;
                double l = left(c, d);
                if (l >= 0) { value = Duration((long)l); share = (total - l) / total; tone = t.Accent; }
                // The tile's colours: blue on the way up, green at the target, red while boosted past the profile's heat.
                double aim = J.N(d, "target"), basis = J.N(d, "base"), now = J.N(d, "heater"), added = J.N(d, "addedHeat");
                if (basis > 0) aim = Math.Max(aim, basis + added);
                bool heating = id == 7 || id == 8, boosted = heating && basis > 0 && aim > basis + 0.5;
                if (id == 8 && l >= 0 && l < 8 && now > 0 && now < aim - 8) boosted = false; // cooling at the end
                Color glow = boosted ? Color.FromArgb(255, 255, 72, 60) : aim > 0 && now >= aim - 6 ? Color.FromArgb(255, 48, 209, 88) : Color.FromArgb(255, 56, 160, 255);
                if (l >= 0) { }
                else if (id == 7) { value = J.N(d, "heater") > 0 ? ((int)J.N(d, "heater")) + "°" : "Heating"; if (J.Get(d, "warm") != null) share = Math.Min(0.99, J.N(d, "warm")); }
                else value = J.S(d, "state");
                int bat = (int)J.N(d, "battery");
                if (heating && aim > 0) tone = glow;
                string sub = heating && aim > 0 ? (boosted ? "Boosted · " : "") + "Target " + (int)Math.Round(aim) + "°" + (id == 8 && now > 0 ? " · now " + (int)Math.Round(now) + "°" : "")
                    : (id == 7 ? "Preheating · " : id == 8 ? "Enjoy · " : "") + bat + "%" + (J.B(d, "charging") ? " charging" : "");
                c.Stat(g, r, "PUFFCO", value, sub, share, tone);
                if (share < 0 && r.Height >= 80) c.Bar(g, r.X + 10, r.Bottom - 15, r.Width - 20, bat / 100.0, bat <= 20 ? t.Hot : t.Good);
            }
        });
    }

    // ----- Puffco dabs: today's count and the cleaning reminder (PuffcoDabs.cs) -----
    static void RegisterPuffcoDabs()
    {
        OverlayAddins.Register(new OverlayAddin
        {
            Id = "puffcoDabs", Name = "Puffco dabs and cleaning", W = 260, H = 104, Wants = new[] { "puffco" },
            Model = c =>
            {
                var k = J.Get(c.Snap("puffco"), "tracker");
                if (k == null || J.Get(k, "total") == null) return "none";
                return (long)J.N(k, "today") + "|" + (long)J.N(k, "since") + "|" + (long)J.N(k, "every") + "|" + J.B(k, "due");
            },
            Draw = (c, g, r) =>
            {
                var t = c.Theme;
                var k = J.Get(c.Snap("puffco"), "tracker");
                if (k == null || J.Get(k, "total") == null) { c.Text(g, "Puffco dabs: connect once", 12, FontStyle.Regular, t.Dim, r, StringAlignment.Center, true, StringAlignment.Center); return; }
                long today = (long)J.N(k, "today"), since = (long)J.N(k, "since"), every = (long)J.N(k, "every");
                bool due = J.B(k, "due");
                string sub = due ? "Time to clean" : every > 0 ? since + "/" + every + " since cleaning" : since + " since cleaning";
                double share = every > 0 ? Math.Min(1.0, since / (double)every) : -1;
                c.Stat(g, r, "DABS TODAY", today.ToString(), sub, share, due ? t.Hot : share >= 0.9 ? t.Accent : t.Good);
                if (due) Dot(g, r.Right - 22, r.Y + 18, 10, t.Hot);
            }
        });
    }

    // ----- WhatsApp: the unread count (muted chats left out) and missed calls -----
    static void RegisterWhatsApp()
    {
        OverlayAddins.Register(new OverlayAddin
        {
            Id = "whatsapp", Name = "WhatsApp unread", W = 200, H = 104, Wants = new[] { "whatsapp" },
            Model = c => { var s = c.Snap("whatsapp"); return (int)J.N(s, "unread") + "|" + (int)J.N(s, "missed"); },
            Draw = (c, g, r) =>
            {
                var t = c.Theme;
                var s = c.Snap("whatsapp");
                int unread = (int)J.N(s, "unread"), missed = (int)J.N(s, "missed");
                c.Stat(g, r, "WHATSAPP", unread.ToString(), missed > 0 ? missed + " missed call" + (missed == 1 ? "" : "s") : unread == 1 ? "unread message" : "unread messages", -1,
                    unread > 0 ? Color.FromArgb(255, 37, 211, 102) : t.Dim);
                if (missed > 0) Dot(g, r.Right - 22, r.Y + 18, 10, t.Hot);
            }
        });
    }

    // ----- IT: monitors down and services with problems -----
    static void RegisterIt()
    {
        Func<AddinContext, int[]> counts = c =>
        {
            var s = c.Snap("it");
            var mon = J.Get(s, "monitors") as IDictionary<string, object>;
            var st = J.Get(s, "status") as IDictionary<string, object>;
            int down = mon == null ? 0 : mon.Values.Count(m => J.S(m, "state") == "down");
            int warn = mon == null ? 0 : mon.Values.Count(m => J.S(m, "state") == "warn");
            int bad = st == null ? 0 : st.Values.Count(x => J.S(x, "level") == "minor" || J.S(x, "level") == "major");
            return new[] { down, warn, bad, mon == null ? 0 : mon.Count, st == null ? 0 : st.Count };
        };
        OverlayAddins.Register(new OverlayAddin
        {
            Id = "it", Name = "IT: monitors and service status", W = 300, H = 104, Wants = new[] { "it" },
            Options = new[] { new[] { "show", "Show", "both", "Monitors and services", "monitors", "Monitors", "services", "Services" } },
            Model = c => string.Join(",", counts(c)) + "|" + c.Opt("show"),
            Draw = (c, g, r) =>
            {
                var t = c.Theme;
                var n = counts(c);
                var show = c.Opt("show");
                if (n[3] == 0 && n[4] == 0) { c.Text(g, "IT: no monitors or status pages set up", 12, FontStyle.Regular, t.Dim, r, StringAlignment.Center, true, StringAlignment.Center); return; }
                var parts = new List<Action<RectangleF>>();
                if (show != "services") parts.Add(cell => c.Stat(g, cell, cell.Width >= 170 ? "MONITORS DOWN" : "DOWN", n[0].ToString(),
                    n[3] == 0 ? "None set up" : "of " + n[3] + (n[1] > 0 ? ", " + n[1] + " slow" : ""), -1, n[0] > 0 ? t.Hot : n[3] == 0 ? t.Dim : t.Good));
                if (show != "monitors") parts.Add(cell => c.Stat(g, cell, cell.Width >= 170 ? "SERVICE ISSUES" : "SERVICES", n[2].ToString(),
                    n[4] == 0 ? "None set up" : "of " + n[4], -1, n[2] > 0 ? t.Accent : n[4] == 0 ? t.Dim : t.Good));
                var cells = Cells(r, parts.Count);
                for (int i = 0; i < parts.Count; i++) parts[i](cells[i]);
            }
        });
    }
}
