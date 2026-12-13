using System;
using System.Collections.Generic;
using System.Globalization;
using System.Linq;
using System.Net.WebSockets;
using System.Threading;

// ---------- Home Assistant: its WebSocket API (auth, get_states, subscribe_events, call_service), REST as a fallback ----------
// The address and a Long-Lived Access Token (made on the person's profile page in Home Assistant) are kept with the other
// sign-ins (DPAPI). Every entity's state is held here, but the panel is only sent the ones its layout uses (tiles, rooms,
// top bar parts, readings, rules), so a big home does not flood it. The editor asks for the whole list when picking.

class HassService : Service
{
    readonly AutoResetEvent kick = new AutoResetEvent(false);
    readonly Waiting waiting = new Waiting();
    readonly object gate = new object();
    volatile JsonSocket sock;

    string status = "setup", problem = "", haVersion = "";
    bool rest; // connected by REST only: polled every few seconds
    readonly Dictionary<string, object> all = new Dictionary<string, object>(); // entity_id: Home Assistant's state object
    readonly Dictionary<string, string> areaNames = new Dictionary<string, string>();
    readonly Dictionary<string, string> entityArea = new Dictionary<string, string>();
    DateTime registryAt = DateTime.MinValue;
    readonly List<object> events = new List<object>();
    long seq;

    // What the layout uses, worked out again when the layout changes.
    int pinnedRev = -1;
    string pinnedKeyboard = ""; // the entities the keyboard's add-ins show (CenterpieceService.KeyboardEntities)
    HashSet<string> pinned = new HashSet<string>();
    HashSet<string> pinnedAreas = new HashSet<string>();

    public HassService() : base("hass", 1000)
    {
        new Thread(Connection) { IsBackground = true, Name = "hass-connection" }.Start();
    }

    class Settings { public string Url = "", Token = ""; public bool Saved { get { return Url != "" && Token != ""; } } }
    static Settings Load()
    {
        var s = J.Parse(Store.Secret("hass"));
        return s == null ? new Settings() : new Settings { Url = J.S(s, "url"), Token = J.S(s, "token") };
    }

    public override bool AlwaysOn { get { return Load().Saved; } } // its alerts pop up whatever page shows

    static string CleanUrl(string url)
    {
        url = (url ?? "").Trim().TrimEnd('/');
        if (url != "" && !url.Contains("://")) url = "http://" + url;
        Uri u;
        if (!Uri.TryCreate(url, UriKind.Absolute, out u) || (u.Scheme != "http" && u.Scheme != "https") || u.Host == "")
            throw new ArgumentException("Type Home Assistant's address, such as http://homeassistant.local:8123");
        return u.GetLeftPart(UriPartial.Authority);
    }

    /* ---------- Connection ---------- */

    void Connection()
    {
        int wait = 3000;
        while (true)
        {
            var s = Load();
            if (!s.Saved || !Server.Active) { kick.WaitOne(3000); continue; }
            try { Session(s); wait = 3000; }
            catch (HassAuth e) { Set("auth", e.Message); wait = 120000; }
            catch (Exception e)
            {
                // The WebSocket failed: REST may still work (a proxy that drops WebSockets). Polled until the WebSocket returns.
                if (!(e is HassAuth) && RestSession(s)) { wait = 3000; }
                else
                {
                    Set("off", "Home Assistant did not answer at " + s.Url + ". Check the address, and that this PC can reach it.");
                    wait = Math.Min(wait * 2, 30000);
                }
            }
            Ended();
            if (!Load().Saved) Set("setup", ""); // forgotten while connected
            kick.WaitOne(wait);
        }
    }

    void Set(string st, string why) { lock (gate) { status = st; problem = why; } Refresh(); }

    void Ended()
    {
        var old = sock;
        sock = null;
        waiting.FailAll("Home Assistant disconnected.");
        if (old != null) old.Dispose();
        rest = false;
    }

    void Session(Settings s)
    {
        if (status == "setup" || status == "connected") Set("connecting", "");
        var uri = new Uri(s.Url.Replace("https://", "wss://").Replace("http://", "ws://") + "/api/websocket");
        var ws = new JsonSocket();
        try { ws.Connect(uri, 5000); }
        catch (Exception) { ws.Dispose(); throw; }
        sock = ws;
        var first = ws.Receive(5000);
        if (J.S(first, "type") != "auth_required") throw new InvalidOperationException("That is not Home Assistant.");
        ws.Send(J.O("type", "auth", "access_token", s.Token));
        var answer = ws.Receive(5000);
        if (J.S(answer, "type") == "auth_invalid") throw new HassAuth("Home Assistant did not accept the token. Make a new Long-Lived Access Token on your profile page there.");
        if (J.S(answer, "type") != "auth_ok") throw new InvalidOperationException("Home Assistant did not sign in.");
        lock (gate) haVersion = J.S(answer, "ha_version");

        var setup = new Thread(() => Start(ws)) { IsBackground = true, Name = "hass-setup" };
        setup.Start();
        while (true)
        {
            var m = ws.Receive(0);
            if (m == null) break;
            var type = J.S(m, "type");
            if (type == "result")
                waiting.Answer(J.S(m, "id"), J.Get(m, "result"), J.B(m, "success") ? null : "Home Assistant: " + (J.S(m, "error.message") != "" ? J.S(m, "error.message") : "refused"));
            else if (type == "event") OnEvent(J.Get(m, "event"));
            else if (type == "pong") waiting.Answer(J.S(m, "id"), true, null);
        }
        Set("off", "Home Assistant closed the connection.");
    }

    // After signing in: the states, then the live changes, then the rooms.
    void Start(JsonSocket ws)
    {
        try
        {
            Call("subscribe_events", J.O("event_type", "state_changed"));
            var states = Call("get_states", null, 30000) as object[];
            lock (gate)
            {
                all.Clear();
                foreach (var x in states ?? new object[0]) all[J.S(x, "entity_id")] = x;
            }
            Set("connected", "");
            ReadRegistries(true);
            while (sock == ws && ws.Open)
            {
                Thread.Sleep(30000);
                ReadRegistries(false);
                if (sock == ws) Call("ping", null); // a quiet home sends nothing for a long time; this finds a dead link
            }
        }
        catch (Exception e)
        {
            if (sock == ws) { Log.Write("hass: " + e.Message); ws.Abort(); }
        }
    }

    object Call(string type, Dictionary<string, object> fields, int timeout = 8000)
    {
        var ws = sock;
        if (ws == null) throw new InvalidOperationException("Home Assistant is not connected.");
        return waiting.Wait(n =>
        {
            var m = fields == null ? new Dictionary<string, object>() : new Dictionary<string, object>(fields);
            m["id"] = n; m["type"] = type;
            ws.Send(m);
        }, timeout, "Home Assistant");
    }

    // Rooms: area names, and each entity's area (its own, or its device's). Every 10 minutes.
    void ReadRegistries(bool now)
    {
        if (!now && (DateTime.UtcNow - registryAt).TotalMinutes < 10) return;
        registryAt = DateTime.UtcNow;
        try
        {
            var areas = Call("config/area_registry/list", null, 30000) as object[];
            var devices = Call("config/device_registry/list", null, 30000) as object[];
            var entities = Call("config/entity_registry/list", null, 30000) as object[];
            var deviceArea = (devices ?? new object[0]).Where(d => J.S(d, "area_id") != "").ToDictionary(d => J.S(d, "id"), d => J.S(d, "area_id"));
            lock (gate)
            {
                areaNames.Clear();
                foreach (var a in areas ?? new object[0]) areaNames[J.S(a, "area_id")] = J.S(a, "name");
                entityArea.Clear();
                foreach (var e in entities ?? new object[0])
                {
                    if (J.S(e, "disabled_by") != "" || J.S(e, "hidden_by") != "") continue;
                    string area = J.S(e, "area_id");
                    if (area == "") deviceArea.TryGetValue(J.S(e, "device_id"), out area);
                    if (!string.IsNullOrEmpty(area)) entityArea[J.S(e, "entity_id")] = area;
                }
            }
            Refresh();
        }
        catch (InvalidOperationException e) { Log.Write("hass rooms: " + e.Message); } // a user without admin rights may not read them
        catch (TimeoutException e) { Log.Write("hass rooms: " + e.Message); } // a slow answer keeps the connection; tried again in 10 minutes
    }

    void OnEvent(object e)
    {
        if (J.S(e, "event_type") != "state_changed") return;
        var id = J.S(e, "data.entity_id");
        var now = J.Get(e, "data.new_state");
        bool wanted;
        lock (gate)
        {
            var before = all.ContainsKey(id) ? J.S(all[id], "state") : "";
            if (now == null) all.Remove(id); else all[id] = now;
            wanted = Pinned().Contains(id);
            // A binary sensor the layout uses turning on (a door opening, motion, smoke, a leak): the panel decides whether to pop up.
            if (wanted && id.StartsWith("binary_sensor.") && J.S(now, "state") == "on" && before == "off")
            {
                events.Add(J.O("seq", ++seq, "id", id, "to", "on", "at", (long)(DateTime.UtcNow - new DateTime(1970, 1, 1)).TotalMilliseconds));
                while (events.Count > 30) events.RemoveAt(0);
            }
        }
        if (wanted) Refresh();
    }

    /* ---------- REST, when the WebSocket does not work ---------- */

    static object Rest(Settings s, string method, string path, object body = null, int timeout = 8000)
    {
        try { return J.Parse(Web.Send(method, s.Url + path, body == null ? null : J.Text(body), "application/json", "Bearer " + s.Token, timeout)); }
        catch (HttpFail e)
        {
            if (e.Status == 401) throw new HassAuth("Home Assistant did not accept the token. Make a new Long-Lived Access Token on your profile page there.");
            throw new InvalidOperationException("Home Assistant answered " + e.Status + ".");
        }
    }

    bool RestSession(Settings s)
    {
        if (Load().Url != s.Url) return false; // forgotten or changed meanwhile
        try { Rest(s, "GET", "/api/"); }
        catch (HassAuth e) { Set("auth", e.Message); return true; }
        catch (Exception) { return false; }
        rest = true;
        Set("connected", "");
        var until = DateTime.UtcNow.AddSeconds(60); // then the WebSocket is tried again
        while (DateTime.UtcNow < until && Load().Url == s.Url)
        {
            try
            {
                var states = Rest(s, "GET", "/api/states", null, 15000) as object[];
                lock (gate)
                {
                    var before = all.ToDictionary(x => x.Key, x => J.S(x.Value, "state"));
                    all.Clear();
                    foreach (var x in states ?? new object[0]) all[J.S(x, "entity_id")] = x;
                    foreach (var id in Pinned().Where(i => i.StartsWith("binary_sensor.")))
                    {
                        string was;
                        if (all.ContainsKey(id) && J.S(all[id], "state") == "on" && before.TryGetValue(id, out was) && was == "off")
                        {
                            events.Add(J.O("seq", ++seq, "id", id, "to", "on", "at", (long)(DateTime.UtcNow - new DateTime(1970, 1, 1)).TotalMilliseconds));
                            while (events.Count > 30) events.RemoveAt(0);
                        }
                    }
                }
                Refresh();
            }
            catch (HassAuth e) { Set("auth", e.Message); return true; }
            catch (Exception) { return false; }
            if (kick.WaitOne(4000)) break;
        }
        return true;
    }

    /* ---------- What the layout uses ---------- */

    // Any string "hass:<entity>" in the layout (readings in sensor tiles, rules), and in Home Assistant tiles and bar parts
    // (type or kind starting with "hass"): entity, entities, area, and the entities in alerts.
    HashSet<string> Pinned()
    {
        var keyboard = CenterpieceService.KeyboardEntities();
        if (pinnedRev == Store.Revision && pinnedKeyboard == keyboard) return pinned;
        var ids = new HashSet<string>();
        var rooms = new HashSet<string>();
        Action<object, bool> walk = null;
        walk = (o, ours) =>
        {
            var s = o as string;
            if (s != null) { if (s.StartsWith("hass:")) ids.Add(s.Substring(5)); else if (ours && s.Contains(".") && !s.Contains(" ")) ids.Add(s); return; }
            var d = o as IDictionary<string, object>;
            if (d != null)
            {
                var mine = J.S(d, "type").StartsWith("hass") || J.S(d, "kind").StartsWith("hass");
                if (mine && J.S(d, "area") != "") rooms.Add(J.S(d, "area"));
                foreach (var kv in d)
                {
                    var key = kv.Key;
                    walk(kv.Value, mine && (key == "entity" || key == "entities"));
                }
                return;
            }
            var a = o as object[];
            if (a != null) foreach (var x in a) walk(x, ours);
            var list = o as System.Collections.ArrayList;
            if (list != null) foreach (var x in list) walk(x, ours);
        };
        walk(Store.Config, false);
        foreach (var e in keyboard.Split(new[] { ',' }, StringSplitOptions.RemoveEmptyEntries)) ids.Add(e);
        pinned = ids; pinnedAreas = rooms; pinnedRev = Store.Revision; pinnedKeyboard = keyboard;
        return pinned;
    }

    static readonly string[] keep = { "brightness", "color_mode", "supported_color_modes", "hs_color", "rgb_color", "color_temp_kelvin", "min_color_temp_kelvin", "max_color_temp_kelvin",
        "current_temperature", "temperature", "target_temp_high", "target_temp_low", "hvac_modes", "hvac_action", "min_temp", "max_temp", "target_temp_step", "current_humidity",
        "current_position", "supported_features", "percentage", "state_class" };

    // What a tile needs of an entity, small.
    Dictionary<string, object> Compact(string id, object x)
    {
        var a = J.Get(x, "attributes") as IDictionary<string, object> ?? new Dictionary<string, object>();
        var attrs = new Dictionary<string, object>();
        foreach (var k in keep) if (a.ContainsKey(k) && a[k] != null) attrs[k] = a[k];
        string area;
        entityArea.TryGetValue(id, out area);
        return J.O("n", J.S(x, "attributes.friendly_name") != "" ? J.S(x, "attributes.friendly_name") : id, "s", J.S(x, "state"),
            "u", J.S(x, "attributes.unit_of_measurement"), "dc", J.S(x, "attributes.device_class"), "area", area ?? "", "a", attrs);
    }

    protected override object Read()
    {
        var s = Load();
        lock (gate)
        {
            var ids = new HashSet<string>(Pinned());
            var rooms = new Dictionary<string, object>();
            foreach (var area in pinnedAreas)
            {
                // A room is chosen by its id; older or typed ones by name.
                var key = areaNames.ContainsKey(area) ? area : areaNames.Where(x => string.Equals(x.Value, area, StringComparison.OrdinalIgnoreCase)).Select(x => x.Key).FirstOrDefault();
                if (key == null) continue;
                var members = entityArea.Where(x => x.Value == key && all.ContainsKey(x.Key) && RoomDomain(x.Key)).Select(x => x.Key).OrderBy(x => x).ToArray();
                foreach (var m in members) ids.Add(m);
                rooms[area] = J.O("name", areaNames[key], "ids", members);
            }
            var entities = new Dictionary<string, object>();
            foreach (var id in ids) { object x; if (all.TryGetValue(id, out x)) entities[id] = Compact(id, x); }
            return J.O("status", status, "problem", problem, "url", s.Url, "saved", s.Saved, "version", haVersion, "rest", rest,
                "count", all.Count, "entities", entities, "rooms", rooms, "events", events.ToArray());
        }
    }

    static bool RoomDomain(string id)
    {
        var d = id.Split('.')[0];
        return d == "light" || d == "switch" || d == "fan" || d == "climate" || d == "cover" || d == "scene" || d == "script" || d == "sensor" || d == "binary_sensor" || d == "input_boolean";
    }

    /* ---------- Controls ---------- */

    // What the panel may ask Home Assistant to do: no locks, alarms or anything else that could open the house.
    static readonly Dictionary<string, string[]> allowed = new Dictionary<string, string[]> {
        { "light", new[] { "turn_on", "turn_off", "toggle" } }, { "switch", new[] { "turn_on", "turn_off", "toggle" } },
        { "input_boolean", new[] { "turn_on", "turn_off", "toggle" } }, { "fan", new[] { "turn_on", "turn_off", "toggle", "set_percentage" } },
        { "script", new[] { "turn_on", "toggle" } }, { "scene", new[] { "turn_on" } }, { "button", new[] { "press" } }, { "input_button", new[] { "press" } },
        { "climate", new[] { "set_temperature", "set_hvac_mode", "turn_on", "turn_off" } },
        { "cover", new[] { "open_cover", "close_cover", "stop_cover", "set_cover_position", "toggle" } } };
    static readonly string[] dataKeys = { "brightness_pct", "rgb_color", "hs_color", "color_temp_kelvin", "temperature", "hvac_mode", "position", "percentage", "transition" };

    public override object Do(string action, object a)
    {
        switch (action)
        {
            case "connect":
            {
                var url = CleanUrl(J.S(a, "url"));
                var old = Load();
                var token = J.S(a, "token").Trim();
                if (token == "") token = old.Url == url ? old.Token : ""; // never sent to another address
                if (token == "") throw new ArgumentException("Paste a Long-Lived Access Token from your profile page in Home Assistant.");
                // Checked first, so a typo is told at once and nothing is saved.
                Rest(new Settings { Url = url, Token = token }, "GET", "/api/", null, 6000);
                Store.SetSecret("hass", J.Text(J.O("url", url, "token", token)));
                var ws = sock;
                if (ws != null) ws.Abort();
                Set("connecting", "");
                kick.Set();
                for (int i = 0; i < 50 && status == "connecting"; i++) Thread.Sleep(150);
                return J.O("status", status, "problem", problem);
            }
            case "forget":
            {
                Store.SetSecret("hass", "");
                var ws = sock;
                if (ws != null) ws.Abort();
                lock (gate) { all.Clear(); events.Clear(); }
                Set("setup", "");
                return null;
            }
            case "entities": // the whole list, for the editor's pickers
                lock (gate)
                {
                    return J.O("entities", all.OrderBy(x => J.S(x.Value, "attributes.friendly_name"), StringComparer.CurrentCultureIgnoreCase).Select(x =>
                    {
                        string area; entityArea.TryGetValue(x.Key, out area);
                        return (object)J.O("id", x.Key, "n", J.S(x.Value, "attributes.friendly_name") != "" ? J.S(x.Value, "attributes.friendly_name") : x.Key,
                            "s", J.S(x.Value, "state"), "u", J.S(x.Value, "attributes.unit_of_measurement"), "dc", J.S(x.Value, "attributes.device_class"), "area", area ?? "");
                    }).ToArray(), "areas", areaNames.OrderBy(x => x.Value).Select(x => (object)J.O("id", x.Key, "name", x.Value)).ToArray());
                }
            case "call": return CallService(a);
            case "history": return History(J.S(a, "entity"), Math.Max(1, Math.Min(72, (int)J.N(a, "hours"))));
            case "refresh": kick.Set(); return null;
        }
        return base.Do(action, a);
    }

    object CallService(object a)
    {
        var id = J.S(a, "entity");
        var domain = J.S(a, "domain");
        var service = J.S(a, "service");
        string[] ok;
        if (id.Split('.')[0] != domain || !allowed.TryGetValue(domain, out ok) || !ok.Contains(service))
            throw new ArgumentException("The panel cannot do that in Home Assistant.");
        lock (gate)
        {
            if (!all.ContainsKey(id)) throw new ArgumentException("Home Assistant has no " + id + ".");
            // A garage door, gate or door is a way into the house, like a lock: the panel may close or stop it, never open it.
            var dc = J.S(all[id], "attributes.device_class");
            if (domain == "cover" && (dc == "garage" || dc == "gate" || dc == "door") && service != "close_cover" && service != "stop_cover")
                throw new ArgumentException("The panel does not open garage doors, gates or doors. It can close or stop them.");
        }
        var data = new Dictionary<string, object>();
        foreach (var k in dataKeys) { var v = J.Get(a, "data." + k); if (v != null) data[k] = v; }
        if (rest)
        {
            var s = Load();
            data["entity_id"] = id;
            Rest(s, "POST", "/api/services/" + domain + "/" + service, data);
        }
        else Call("call_service", J.O("domain", domain, "service", service, "service_data", data, "target", J.O("entity_id", id)));
        Log.Write("hass: " + domain + "." + service + " " + id);
        return null;
    }

    // A sensor's numbers over the last few hours, at most 120 points, for a sparkline. Cached for two minutes.
    readonly Dictionary<string, Tuple<DateTime, object>> histories = new Dictionary<string, Tuple<DateTime, object>>();
    object History(string id, int hours)
    {
        var key = id + "|" + hours;
        lock (histories)
        {
            Tuple<DateTime, object> c;
            if (histories.TryGetValue(key, out c) && (DateTime.UtcNow - c.Item1).TotalMinutes < 2) return c.Item2;
        }
        if (id == "" || !id.Contains(".") || id.Any(ch => !(char.IsLetterOrDigit(ch) || ch == '_' || ch == '.'))) throw new ArgumentException("That is not an entity.");
        var s = Load();
        if (!s.Saved) throw new InvalidOperationException("Home Assistant is not set up.");
        var from = DateTime.UtcNow.AddHours(-hours);
        var raw = Rest(s, "GET", "/api/history/period/" + Uri.EscapeDataString(from.ToString("yyyy-MM-ddTHH:mm:ss+00:00", CultureInfo.InvariantCulture)) +
            "?filter_entity_id=" + Uri.EscapeDataString(id) + "&minimal_response&no_attributes", null, 15000);
        var points = new List<double[]>();
        foreach (var x in J.A(raw, "0"))
        {
            double v; DateTime t;
            if (double.TryParse(J.S(x, "state"), NumberStyles.Float, CultureInfo.InvariantCulture, out v) &&
                DateTime.TryParse(J.S(x, "last_changed"), CultureInfo.InvariantCulture, DateTimeStyles.AdjustToUniversal | DateTimeStyles.AssumeUniversal, out t))
                points.Add(new[] { (t - new DateTime(1970, 1, 1)).TotalMilliseconds, v });
        }
        // Into 120 time slots: each the average of its readings.
        var slots = new List<object>();
        var span = hours * 3600000.0 / 120;
        var start = (from - new DateTime(1970, 1, 1)).TotalMilliseconds;
        foreach (var g in points.GroupBy(p => Math.Max(0, (int)((p[0] - start) / span))).OrderBy(g => g.Key))
            slots.Add(new object[] { Math.Round(start + g.Key * span), Math.Round(g.Average(p => p[1]), 2) });
        var result = J.O("points", slots.ToArray());
        lock (histories) histories[key] = Tuple.Create(DateTime.UtcNow, (object)result);
        return result;
    }
}

class HassAuth : Exception { public HassAuth(string m) : base(m) { } }
