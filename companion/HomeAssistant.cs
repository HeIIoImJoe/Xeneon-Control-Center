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
    readonly HashSet<string> minor = new HashSet<string>(); // hidden, disabled and settings entities: left out of House check
    readonly HashSet<string> houseSeen = new HashSet<string>(); // what House check has listed while it is showing
    DateTime houseUntil = DateTime.MinValue; // House check is showing until then (Do, "house")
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

    // Read again when something it shows changes (OnEvent, Set, Stir), and every 10 seconds in case.
    public static HassService Instance;
    public HassService() : base("hass", 10000)
    {
        Instance = this;
        lent = new LentLights(System.IO.Path.Combine(Store.Dir, "hass-lent.json"), false, LentBack);
        lent.Begin();
        stir = new Timer(_ => Stir(), null, 1000, 1000);
        new Thread(Connection) { IsBackground = true, Name = "hass-connection" }.Start();
    }

    // Once a second at most: a change in a room the layout shows, or a layout or keyboard that uses other entities now.
    readonly Timer stir;
    volatile bool roomChanged;
    HashSet<string> inRooms = new HashSet<string>(); // the entities of the rooms last sent
    void Stir()
    {
        if (!Wanted) return;
        if (roomChanged || pinnedRev != Store.Revision || pinnedKeyboard != CenterpieceService.KeyboardEntities()) Refresh();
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
                minor.Clear();
                foreach (var e in entities ?? new object[0])
                {
                    if (J.S(e, "disabled_by") != "" || J.S(e, "hidden_by") != "" || J.S(e, "entity_category") != "") minor.Add(J.S(e, "entity_id"));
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
            bool room = inRooms.Contains(id);
            if (room || (DateTime.UtcNow < houseUntil && HouseKind(id, now) != "")) roomChanged = true;
            // A binary sensor the layout uses turning on (a door opening, motion, smoke, a leak): the panel decides whether to pop up.
            if ((wanted || room) && id.StartsWith("binary_sensor.") && J.S(now, "state") == "on" && before == "off")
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
                    foreach (var id in Pinned().Concat(inRooms).Distinct().Where(i => i.StartsWith("binary_sensor.")))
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
                    walk(kv.Value, mine && (key == "entity" || key == "entities" || key == "vacuum"));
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
        "current_position", "supported_features", "percentage", "state_class", "media_title", "media_artist", "app_name", "volume_level", "is_volume_muted", "battery_level" };

    // When it last changed, in ms, for what a tile counts from: how long a door has been open, when a machine went quiet.
    static object Since(string id, object x)
    {
        var d = id.Split('.')[0];
        DateTime t;
        if (d != "binary_sensor" && d != "cover" && d != "lock" && (d != "sensor" || !J.S(x, "attributes.unit_of_measurement").EndsWith("W"))) return null;
        return DateTime.TryParse(J.S(x, "last_changed"), CultureInfo.InvariantCulture, DateTimeStyles.AdjustToUniversal | DateTimeStyles.AssumeUniversal, out t)
            ? (object)(long)(t - new DateTime(1970, 1, 1)).TotalMilliseconds : null;
    }

    // What a tile needs of an entity, small.
    Dictionary<string, object> Compact(string id, object x)
    {
        var a = J.Get(x, "attributes") as IDictionary<string, object> ?? new Dictionary<string, object>();
        var attrs = new Dictionary<string, object>();
        foreach (var k in keep) if (a.ContainsKey(k) && a[k] != null) attrs[k] = a[k];
        string area;
        entityArea.TryGetValue(id, out area);
        var small = J.O("n", J.S(x, "attributes.friendly_name") != "" ? J.S(x, "attributes.friendly_name") : id, "s", J.S(x, "state"),
            "u", J.S(x, "attributes.unit_of_measurement"), "dc", J.S(x, "attributes.device_class"), "area", area ?? "", "a", attrs);
        var since = Since(id, x);
        if (since != null) small["t"] = since;
        return small;
    }

    /* ---------- House check: what is on, open or unlocked in the whole home ---------- */

    // Which of its lists an entity belongs to, or "". Blinds are not doors, and a light group would count its lights twice.
    string HouseKind(string id, object x)
    {
        var dc = J.S(x, "attributes.device_class");
        if (x == null || minor.Contains(id)) return "";
        switch (id.Split('.')[0])
        {
            case "light": return J.Get(x, "attributes.entity_id") == null ? "lights" : "";
            case "switch": return "plugs";
            case "lock": return "locks";
            case "cover": return dc == "garage" || dc == "gate" || dc == "door" || dc == "window" ? "open" : "";
            case "binary_sensor":
                return dc == "door" || dc == "window" || dc == "opening" || dc == "garage_door" ? "open" : dc == "lock" ? "locks"
                    : dc == "smoke" || dc == "gas" || dc == "carbon_monoxide" || dc == "moisture" ? "alarm" : "";
        }
        return "";
    }

    // Under gate. on: the ids that stand out, by list; has: how many the home has of each; lost: doors and locks that do not answer.
    object House()
    {
        var on = new Dictionary<string, List<object>>();
        var has = new Dictionary<string, object>();
        var lost = new List<object>();
        foreach (var kind in new[] { "alarm", "locks", "open", "lights", "plugs" }) { on[kind] = new List<object>(); has[kind] = 0; }
        foreach (var e in all.OrderBy(x => J.S(x.Value, "attributes.friendly_name"), StringComparer.CurrentCultureIgnoreCase))
        {
            var kind = HouseKind(e.Key, e.Value);
            if (kind == "") continue;
            var state = J.S(e.Value, "state");
            bool answers = state != "unavailable" && state != "unknown" && state != "";
            if (answers) has[kind] = (int)has[kind] + 1;
            else if (kind == "open" || kind == "locks" || kind == "alarm") lost.Add(e.Key);
            if (answers && (Domain(e.Key) == "lock" ? state != "locked" : Domain(e.Key) == "cover" ? state != "closed" : state == "on")) on[kind].Add(e.Key);
        }
        foreach (var id in on.Values.SelectMany(x => x).Concat(lost)) houseSeen.Add((string)id);
        return J.O("on", on.ToDictionary(x => x.Key, x => (object)x.Value.ToArray()), "has", has, "lost", lost.ToArray());
    }

    // Turns off exactly the lights House check listed, and any plugs the person chose in its settings. Nothing else, ever.
    object LightsOff(object a)
    {
        var ids = J.A(a, "ids").Select(x => x as string ?? "").Distinct().ToArray();
        lock (gate)
            if (ids.Length == 0 || ids.Any(id => (Domain(id) != "light" && Domain(id) != "switch") || !all.ContainsKey(id))) throw new ArgumentException("Only lights and plugs Home Assistant knows can be turned off together.");
        foreach (var group in ids.GroupBy(x => Domain(x))) Send(group.Key, "turn_off", new Dictionary<string, object>(), group.ToArray());
        Log.Write("hass: turned off " + ids.Length + " lights and plugs");
        return null;
    }

    /* ---------- Lights for LightLooks.cs: how they are now, putting them back, fading out, and one lent for a while ---------- */

    // How these lights are now, from what is already known: { id: "hass:light.x", name, on, brightness (0-255), mode, hs, ct, effect }.
    public object[] LooksNow(string[] ids)
    {
        lock (gate)
            return ids.Where(id => Domain(id) == "light" && all.ContainsKey(id) && J.S(all[id], "state") != "unavailable").Distinct().Select(id =>
            {
                var x = all[id];
                return (object)J.O("id", "hass:" + id, "name", J.S(x, "attributes.friendly_name") == "" ? id : J.S(x, "attributes.friendly_name"), "on", J.S(x, "state") == "on", "brightness", J.N(x, "attributes.brightness"),
                    "mode", J.S(x, "attributes.color_mode"), "hs", J.Get(x, "attributes.hs_color"), "ct", J.N(x, "attributes.color_temp_kelvin"), "effect", J.S(x, "attributes.effect"));
            }).ToArray();
    }

    // Puts lights back as LooksNow gave them. Returns what could not be, in words.
    public string[] WearLooks(object[] looks)
    {
        var failed = new List<string>();
        Func<object, string> id = l => J.S(l, "id").Substring(5);
        Func<object, bool> known = l => { lock (gate) return Domain(id(l)) == "light" && all.ContainsKey(id(l)); };
        foreach (var l in looks.Where(l => !known(l))) failed.Add(J.S(l, "name") + " is no longer in Home Assistant");
        Action<string, Action> part = (name, run) => { try { run(); } catch (Exception e) { failed.Add(name + ": " + e.Message); } };
        var off = looks.Where(l => !J.B(l, "on") && known(l)).ToArray();
        if (off.Length > 0) part(off.Length == 1 ? J.S(off[0], "name") : off.Length + " lights", () => Send("light", "turn_off", new Dictionary<string, object>(), off.Select(id).ToArray()));
        foreach (var l in looks.Where(l => J.B(l, "on") && known(l)))
            part(J.S(l, "name"), () =>
            {
                var data = new Dictionary<string, object>();
                if (J.N(l, "brightness") > 0) data["brightness"] = (int)J.N(l, "brightness");
                string mode = J.S(l, "mode"), effect = J.S(l, "effect");
                if (effect != "" && !effect.Equals("none", StringComparison.OrdinalIgnoreCase) && !effect.Equals("off", StringComparison.OrdinalIgnoreCase)) data["effect"] = effect;
                else if (mode == "color_temp") { if (J.N(l, "ct") > 0) data["color_temp_kelvin"] = (int)J.N(l, "ct"); }
                else if (J.A(l, "hs").Length == 2 && mode != "white" && mode != "brightness" && mode != "onoff") data["hs_color"] = J.A(l, "hs");
                Send("light", "turn_on", data, new[] { id(l) });
            });
        return failed.ToArray();
    }

    // Every light that is on, less those to leave: off, over so many seconds where the light can. Returns how they were.
    public object[] FadeOut(string[] leave, int seconds)
    {
        string[] ids;
        lock (gate) ids = all.Where(kv => Domain(kv.Key) == "light" && J.S(kv.Value, "state") == "on" && !leave.Contains(kv.Key)).Select(kv => kv.Key).ToArray();
        if (ids.Length == 0) return new object[0];
        var were = LooksNow(ids);
        Send("light", "turn_off", J.O("transition", seconds), ids);
        Log.Write("hass: fading " + ids.Length + " lights off");
        return were;
    }

    readonly LentLights lent;
    bool LentBack(string id, object look)
    {
        string state;
        lock (gate)
        {
            if (status != "connected" || all.Count == 0) return false;
            if (!all.ContainsKey(id)) return true; // no longer in Home Assistant
            state = J.S(all[id], "state");
        }
        if (state == "unavailable" || state == "unknown") return false; // Home Assistant would take the change and the light never get it
        if (state == "off" && J.B(look, "on")) return true; // switched off by hand meanwhile
        var failed = WearLooks(new[] { look });
        if (failed.Length > 0) throw new InvalidOperationException(failed[0]);
        return true;
    }

    // One light shows a colour, and goes back to how it was after so many seconds at the latest.
    object Lend(string id, string color, int seconds)
    {
        int n;
        if (color.Length != 7 || !int.TryParse(color.Substring(1), System.Globalization.NumberStyles.HexNumber, null, out n)) throw new ArgumentException("That is not a colour.");
        Func<object> now = () => { var look = LooksNow(new[] { id }).FirstOrDefault(); if (look == null) throw new InvalidOperationException("Home Assistant cannot reach that light just now."); return look; };
        now(); // also when it is lent already
        lent.Lend(id, id, Math.Max(1, Math.Min(3600, seconds)), now, () => Send("light", "turn_on", J.O("rgb_color", new object[] { n >> 16, (n >> 8) & 255, n & 255 }, "brightness_pct", 100), new[] { id }));
        return null;
    }

    // Null when it is back as it was; { waiting: true } when it is tried again.
    object LendEnd(string id) { return lent.End((light, named) => light == id) ? null : J.O("waiting", true); }

    /* ---------- To-do lists ---------- */

    // The list's items, finished ones too: { id, text, done, due }.
    object Todo(string id)
    {
        TodoCheck(id);
        object answer;
        if (rest)
        {
            var reply = Rest(Load(), "POST", "/api/services/todo/get_items?return_response", J.O("entity_id", id, "status", new[] { "needs_action", "completed" }));
            var lists = J.Get(reply, "service_response") as IDictionary<string, object>; // keyed by the entity's id, which has a dot in it
            answer = lists != null && lists.ContainsKey(id) ? J.Get(lists[id], "items") : null;
        }
        else answer = J.Get(Call("todo/item/list", J.O("entity_id", id)), "items");
        return J.O("items", (answer as object[] ?? new object[0]).Select(x => (object)J.O("id", J.S(x, "uid"), "text", J.S(x, "summary"), "done", J.S(x, "status") == "completed", "due", J.S(x, "due"))).ToArray());
    }
    void TodoCheck(string id)
    {
        lock (gate) if (Domain(id) != "todo" || !all.ContainsKey(id)) throw new ArgumentException("Home Assistant has no such list.");
    }

    /* ---------- What the panel is sent ---------- */

    protected override object Read()
    {
        var s = Load();
        lock (gate)
        {
            roomChanged = false;
            var ids = new HashSet<string>(Pinned());
            inRooms = new HashSet<string>();
            var rooms = new Dictionary<string, object>();
            foreach (var area in pinnedAreas)
            {
                // A room is chosen by its id; older or typed ones by name.
                var key = areaNames.ContainsKey(area) ? area : areaNames.Where(x => string.Equals(x.Value, area, StringComparison.OrdinalIgnoreCase)).Select(x => x.Key).FirstOrDefault();
                if (key == null) continue;
                var members = entityArea.Where(x => x.Value == key && all.ContainsKey(x.Key) && RoomDomain(x.Key)).Select(x => x.Key).OrderBy(x => x).ToArray();
                foreach (var m in members) { ids.Add(m); inRooms.Add(m); }
                rooms[area] = J.O("name", areaNames[key], "ids", members);
            }
            var entities = new Dictionary<string, object>();
            foreach (var id in ids) { object x; if (all.TryGetValue(id, out x)) entities[id] = Compact(id, x); }
            var answer = J.O("status", status, "problem", problem, "url", s.Url, "saved", s.Saved, "version", haVersion, "rest", rest,
                "count", all.Count, "entities", entities, "rooms", rooms, "events", events.ToArray());
            if (DateTime.UtcNow < houseUntil)
            {
                answer["house"] = House();
                // What it listed stays known while it shows, so a light just turned off does not vanish from an open card.
                foreach (var id in houseSeen) { object x; if (!entities.ContainsKey(id) && all.TryGetValue(id, out x)) entities[id] = Compact(id, x); }
            }
            else houseSeen.Clear();
            return answer;
        }
    }

    static bool RoomDomain(string id)
    {
        var d = id.Split('.')[0];
        return d == "light" || d == "switch" || d == "fan" || d == "climate" || d == "cover" || d == "scene" || d == "script" || d == "sensor" || d == "binary_sensor" || d == "input_boolean" || d == "media_player" || d == "lock";
    }
    static string Domain(string id) { return id.Split('.')[0]; }

    /* ---------- Controls ---------- */

    // What the panel may ask Home Assistant to do: no alarms or anything else that could open the house. A lock can be
    // locked, never unlocked or opened.
    static readonly Dictionary<string, string[]> allowed = new Dictionary<string, string[]> {
        { "light", new[] { "turn_on", "turn_off", "toggle" } }, { "switch", new[] { "turn_on", "turn_off", "toggle" } },
        { "input_boolean", new[] { "turn_on", "turn_off", "toggle" } }, { "fan", new[] { "turn_on", "turn_off", "toggle", "set_percentage" } },
        { "script", new[] { "turn_on", "toggle" } }, { "scene", new[] { "turn_on" } }, { "button", new[] { "press" } }, { "input_button", new[] { "press" } },
        { "climate", new[] { "set_temperature", "set_hvac_mode", "turn_on", "turn_off" } },
        { "cover", new[] { "open_cover", "close_cover", "stop_cover", "set_cover_position", "toggle" } }, { "lock", new[] { "lock" } },
        { "media_player", new[] { "media_play_pause", "media_next_track", "media_previous_track", "volume_set", "volume_mute", "turn_on", "turn_off" } },
        { "vacuum", new[] { "start", "pause", "return_to_base", "clean_area" } } };
    static readonly string[] dataKeys = { "brightness_pct", "rgb_color", "hs_color", "color_temp_kelvin", "temperature", "target_temp_low", "target_temp_high", "hvac_mode", "position", "percentage", "transition", "volume_level", "is_volume_muted" };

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
            case "house": // House check is on screen: its lists are kept fresh for the next 20 seconds
            {
                bool fresh = DateTime.UtcNow < houseUntil;
                houseUntil = DateTime.UtcNow.AddSeconds(20);
                if (!fresh) Refresh();
                return null;
            }
            case "lightsOff": return LightsOff(a);
            case "lend": return Lend(J.S(a, "entity"), J.S(a, "color"), (int)J.N(a, "seconds"));
            case "lendEnd": return LendEnd(J.S(a, "entity"));
            case "todo": return Todo(J.S(a, "entity"));
            case "todoSet":
                TodoCheck(J.S(a, "entity"));
                if (J.S(a, "id") == "") throw new ArgumentException("That item is not on the list any more.");
                Send("todo", "update_item", J.O("item", J.S(a, "id"), "status", J.B(a, "done") ? "completed" : "needs_action"), new[] { J.S(a, "entity") });
                return null;
            case "todoAdd":
            {
                TodoCheck(J.S(a, "entity"));
                var text = J.S(a, "text").Trim();
                if (text == "") throw new ArgumentException("Type what to add.");
                Send("todo", "add_item", J.O("item", text.Length > 200 ? text.Substring(0, 200) : text), new[] { J.S(a, "entity") });
                return null;
            }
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
        if (service == "clean_area") // one room, by its id
        {
            var area = J.S(a, "data.area");
            lock (gate) if (!areaNames.ContainsKey(area)) throw new ArgumentException("Home Assistant has no such room.");
            data["cleaning_area_id"] = new[] { area };
        }
        Send(domain, service, data, new[] { id });
        Log.Write("hass: " + domain + "." + service + " " + id);
        return null;
    }

    void Send(string domain, string service, Dictionary<string, object> data, string[] ids)
    {
        if (rest)
        {
            data["entity_id"] = ids;
            Rest(Load(), "POST", "/api/services/" + domain + "/" + service, data);
        }
        else Call("call_service", J.O("domain", domain, "service", service, "service_data", data, "target", J.O("entity_id", ids)));
    }

    /* ---------- Home Assistant's own cameras: the newest still picture, fetched only while one is being looked at ---------- */

    class Shot { public byte[] Jpeg, Small; public int SmallWidth; public long Number; public DateTime At = DateTime.MinValue; public bool Busy; public string Problem = ""; }
    readonly Dictionary<string, Shot> shots = new Dictionary<string, Shot>();

    // The newest picture, or null when the caller has it. every: seconds between fetches; the fetch itself never holds up the other cameras.
    public byte[] Picture(string id, long seen, int wide, int every, out long number, out string why)
    {
        number = 0;
        lock (gate)
        {
            if (Domain(id) != "camera" || !all.ContainsKey(id)) { why = status == "connected" ? "removed" : status == "connecting" ? "connecting" : "Home Assistant is not connected"; return null; }
            if (J.S(all[id], "state") == "unavailable") { why = "Not available in Home Assistant"; return null; }
        }
        Shot s;
        lock (shots) { if (!shots.TryGetValue(id, out s)) shots[id] = s = new Shot(); }
        lock (s)
        {
            if (!s.Busy && (DateTime.UtcNow - s.At).TotalSeconds >= every - 0.2)
            {
                s.Busy = true;
                ThreadPool.QueueUserWorkItem(_ =>
                {
                    byte[] got = null; string problem = "";
                    try { got = Fetch(id); } catch (Exception e) { problem = e.Message; }
                    lock (s)
                    {
                        if (got != null) { s.Jpeg = got; s.Small = null; s.Number++; }
                        s.Problem = problem; s.Busy = false; s.At = DateTime.UtcNow;
                    }
                });
            }
            number = s.Number;
            why = s.Problem != "" ? s.Problem : s.Jpeg == null ? "connecting" : "live";
            if (s.Jpeg == null || s.Number == seen) return null;
            if (s.Small == null || s.SmallWidth < wide) { s.Small = Shrink(s.Jpeg, wide); s.SmallWidth = wide; }
            return s.Small;
        }
    }
    public string NameOf(string id) { lock (gate) { object x; var n = all.TryGetValue(id, out x) ? J.S(x, "attributes.friendly_name") : ""; return n == "" ? "Camera" : n; } }
    public byte[] LastPicture(string id)
    {
        Shot s;
        lock (shots) if (!shots.TryGetValue(id, out s)) return null;
        lock (s) return s.Jpeg == null || (DateTime.UtcNow - s.At).TotalSeconds > 60 ? null : Shrink(s.Jpeg, 960);
    }

    byte[] Fetch(string id)
    {
        var s = Load();
        var r = (System.Net.HttpWebRequest)System.Net.WebRequest.Create(s.Url + "/api/camera_proxy/" + Uri.EscapeDataString(id));
        r.Timeout = r.ReadWriteTimeout = 10000;
        r.Proxy = r.RequestUri.IsLoopback ? null : r.Proxy;
        r.AllowAutoRedirect = false; // the token goes to Home Assistant and nowhere else
        r.Headers["Authorization"] = "Bearer " + s.Token;
        try
        {
            using (var res = (System.Net.HttpWebResponse)r.GetResponse())
            using (var from = res.GetResponseStream())
            using (var m = new System.IO.MemoryStream())
            {
                if (!res.ContentType.StartsWith("image/")) throw new InvalidOperationException("No picture from this camera");
                var part = new byte[65536]; int n;
                while ((n = from.Read(part, 0, part.Length)) > 0) { m.Write(part, 0, n); if (m.Length > 12000000) throw new InvalidOperationException("The picture is too big"); }
                return m.ToArray();
            }
        }
        catch (System.Net.WebException) { throw new InvalidOperationException("No picture from this camera just now"); }
    }

    // As a JPEG no wider than asked, in steps, so the panel is not sent megabytes for a small picture.
    static byte[] Shrink(byte[] picture, int wide)
    {
        int target = wide <= 0 ? 1280 : Math.Min(1280, (wide + 159) / 160 * 160);
        using (var from = new System.IO.MemoryStream(picture))
        {
            var frame = System.Windows.Media.Imaging.BitmapFrame.Create(from, System.Windows.Media.Imaging.BitmapCreateOptions.None, System.Windows.Media.Imaging.BitmapCacheOption.OnLoad);
            if (frame.PixelWidth <= target && frame.Decoder is System.Windows.Media.Imaging.JpegBitmapDecoder) return picture;
            double scale = Math.Min(1, (double)target / frame.PixelWidth);
            var encoder = new System.Windows.Media.Imaging.JpegBitmapEncoder { QualityLevel = 78 };
            encoder.Frames.Add(System.Windows.Media.Imaging.BitmapFrame.Create(new System.Windows.Media.Imaging.TransformedBitmap(frame, new System.Windows.Media.ScaleTransform(scale, scale))));
            using (var m = new System.IO.MemoryStream()) { encoder.Save(m); return m.ToArray(); }
        }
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
