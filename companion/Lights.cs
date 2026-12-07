using System;
using System.Collections.Generic;
using System.IO;
using System.Linq;
using System.Net.NetworkInformation;
using System.Net.Sockets;
using System.Threading;
using System.Threading.Tasks;

// ---------- Finding things on the home network ----------

static class Lan
{
    // Every other address on this PC's home network.
    public static string[] Hosts()
    {
        var home = NetworkInterface.GetAllNetworkInterfaces()
            .Where(n => n.OperationalStatus == OperationalStatus.Up && n.GetIPProperties().GatewayAddresses.Count > 0)
            .SelectMany(n => n.GetIPProperties().UnicastAddresses).Select(a => a.Address.ToString())
            .FirstOrDefault(a => a.StartsWith("192.168."));
        if (home == null) return new string[0];
        var prefix = home.Substring(0, home.LastIndexOf('.') + 1);
        return Enumerable.Range(2, 253).Select(i => prefix + i).ToArray();
    }

    public static List<KeyValuePair<string, int>> Open(IEnumerable<string> hosts, params int[] ports)
    {
        var tries = hosts.SelectMany(ip => ports.Select(port => new { ip, port, client = new TcpClient() })).Select(x => new { x.ip, x.port, x.client, task = x.client.ConnectAsync(x.ip, x.port) }).ToList();
        Thread.Sleep(2000);
        var open = tries.Where(x => x.task.Status == TaskStatus.RanToCompletion).Select(x => new KeyValuePair<string, int>(x.ip, x.port)).ToList();
        foreach (var x in tries) { x.task.ContinueWith(t => { var seen = t.Exception; }); x.client.Close(); }
        return open;
    }
}

// ---------- Announcements: devices that publish a service by name ----------

static class Mdns
{
    static string Name(byte[] b, ref int at)
    {
        var parts = new List<string>();
        int p = at; bool jumped = false;
        for (int guard = 0; guard < 60 && p < b.Length; guard++)
        {
            int n = b[p];
            if (n == 0) { p++; if (!jumped) at = p; break; }
            if ((n & 0xC0) == 0xC0) { if (!jumped) at = p + 2; p = (n & 63) << 8 | b[p + 1]; jumped = true; continue; }
            parts.Add(System.Text.Encoding.UTF8.GetString(b, p + 1, n));
            p += n + 1;
        }
        return string.Join(".", parts);
    }

    // Address and name of everything announcing a service such as "_nanoleafapi._tcp.local".
    public static Dictionary<string, string> Find(string service)
    {
        var found = new Dictionary<string, string>();
        var q = new List<byte> { 0, 1, 0, 0, 0, 1, 0, 0, 0, 0, 0, 0 };
        foreach (var part in service.Split('.')) { q.Add((byte)part.Length); q.AddRange(System.Text.Encoding.ASCII.GetBytes(part)); }
        q.AddRange(new byte[] { 0, 0, 12, 0x80, 1 });
        using (var u = new UdpClient())
        {
            u.Client.ReceiveTimeout = 400;
            var until = DateTime.UtcNow.AddSeconds(4);
            for (int round = 0; DateTime.UtcNow < until; round++)
            {
                if (round < 3) u.Send(q.ToArray(), q.Count, "224.0.0.251", 5353);
                try
                {
                    while (true)
                    {
                        var from = new System.Net.IPEndPoint(System.Net.IPAddress.Any, 0);
                        var b = u.Receive(ref from);
                        if (b.Length < 12) continue;
                        int at = 12, questions = b[4] << 8 | b[5], answers = b[6] << 8 | b[7];
                        for (int i = 0; i < questions; i++) { Name(b, ref at); at += 4; }
                        for (int i = 0; i < answers; i++)
                        {
                            var owner = Name(b, ref at);
                            int type = b[at] << 8 | b[at + 1], end = at + 10 + (b[at + 8] << 8 | b[at + 9]);
                            at += 10;
                            if (type == 12 && owner == service) { var name = Name(b, ref at); found[from.Address.ToString()] = name.Substring(0, Math.Max(0, name.Length - service.Length - 1)); }
                            at = end;
                        }
                    }
                }
                catch (SocketException) { }
                catch (IndexOutOfRangeException) { }
                catch (ArgumentException) { }
            }
        }
        return found;
    }
}

// ---------- Nanoleaf Desktop: its local control service reaches the Thread lights for us ----------

static class NanoleafApp
{
    const string Url = "http://127.0.0.1:15765/mcp";
    static int next;

    // Calls one of the app's tools and returns its "results" list; null when the app is not running.
    public static object[] Call(string tool, object arguments, int timeout = 8000)
    {
        var content = Raw(tool, arguments, timeout);
        return content == null ? null : J.A(content, "results");
    }

    // The tool's whole answer; null when the app is not running.
    public static object Raw(string tool, object arguments, int timeout = 8000)
    {
        var r = (System.Net.HttpWebRequest)System.Net.WebRequest.Create(Url);
        r.Method = "POST";
        r.Proxy = null;
        r.Timeout = r.ReadWriteTimeout = timeout;
        r.Accept = "application/json, text/event-stream";
        r.ContentType = "application/json";
        var data = System.Text.Encoding.UTF8.GetBytes(J.Text(J.O("jsonrpc", "2.0", "id", Interlocked.Increment(ref next), "method", "tools/call", "params", J.O("name", tool, "arguments", arguments))));
        string text;
        try
        {
            using (var s = r.GetRequestStream()) s.Write(data, 0, data.Length);
            using (var res = r.GetResponse())
            using (var reader = new StreamReader(res.GetResponseStream(), System.Text.Encoding.UTF8)) text = reader.ReadToEnd();
        }
        catch (System.Net.WebException e)
        {
            if (e.Status == System.Net.WebExceptionStatus.ConnectFailure) return null;
            throw;
        }
        // The answer comes as one server-sent event.
        var line = text.Split('\n').Select(l => l.Trim()).FirstOrDefault(l => l.StartsWith("data:"));
        var reply = J.Parse(line == null ? text : line.Substring(5));
        if (J.Get(reply, "error") != null) throw new InvalidOperationException("Nanoleaf app: " + J.S(reply, "error.message"));
        if (J.B(reply, "result.isError")) throw new InvalidOperationException("Nanoleaf app: " + J.S(reply, "result.content.0.text"));
        return J.Get(reply, "result.structuredContent") ?? J.O();
    }

    // Per-device answers; throws with the app's reason when every device failed.
    public static void Check(object[] results)
    {
        if (results == null) throw new InvalidOperationException("Nanoleaf Desktop is not running.");
        if (results.Length > 0 && results.All(x => !J.B(x, "ok"))) throw new InvalidOperationException(J.S(results[0], "error"));
    }
}

// ---------- Nanoleaf: panels and Wi-Fi lights over the network, the screen mirror lightstrip over USB ----------

class LightService : Service
{
    const int Port = 16021;
    const string Usb = "usb";
    static readonly string[] strip = { "vid_37fa&pid_8202", "vid_37fa&pid_8201" };
    readonly object gate = new object(), usbGate = new object();
    List<object> saved; // { id, ip, token, name, room }, stored encrypted; lights in one room act as one
    DateTime searchedAt, pairUntil;
    int pairing;
    volatile string[] waiting = new string[0];
    // Lights reached through Nanoleaf Desktop: { serial, name, room, model, scenes }, refreshed each minute.
    object[] appDevices = new object[0];
    DateTime appListedAt;
    readonly HashSet<string> direct = new HashSet<string>(); // serials already controlled over Wi-Fi

    public LightService() : base("lights", 3000) { }

    List<object> Saved
    {
        get { lock (gate) return saved ?? (saved = ((J.Parse(Store.Secret("nanoleaf")) as object[]) ?? new object[0]).ToList()); }
    }

    void Save(IEnumerable<object> list)
    {
        lock (gate) { saved = list.ToList(); Store.SetSecret("nanoleaf", J.Text(saved)); }
    }

    static object With(object d, string key, object value)
    {
        var copy = new Dictionary<string, object>((IDictionary<string, object>)d);
        copy[key] = value;
        return copy;
    }

    static string RoomId(object d) { return J.S(d, "room") == "" ? J.S(d, "id") : "room:" + J.S(d, "room"); }

    static string Base(object d) { return "http://" + J.S(d, "ip") + ":" + Port + "/api/v1/" + J.S(d, "token") + "/"; }

    // One request to the lightstrip: type, two length bytes, then the data, split over 64-byte reports.
    byte[] Strip(byte command, params byte[] data)
    {
        lock (usbGate)
        {
            int input, output;
            using (var s = Hid.Open(strip, out input, out output))
            {
                if (s == null) return null;
                var message = new byte[] { command, (byte)(data.Length >> 8), (byte)data.Length }.Concat(data).ToArray();
                for (int at = 0; at < message.Length; at += output - 1)
                {
                    var report = new byte[output];
                    Array.Copy(message, at, report, 1, Math.Min(output - 1, message.Length - at));
                    s.Write(report, 0, report.Length);
                }
                s.Flush();
                var until = DateTime.UtcNow.AddMilliseconds(900);
                while (DateTime.UtcNow < until)
                {
                    var reply = new byte[input];
                    var read = s.ReadAsync(reply, 0, reply.Length);
                    if (!read.Wait(Math.Max(1, (int)(until - DateTime.UtcNow).TotalMilliseconds)))
                    {
                        read.ContinueWith(t => { var seen = t.Exception; }, TaskContinuationOptions.OnlyOnFaulted);
                        break;
                    }
                    if (reply[1] == (command | 0x80)) return reply.Skip(5).ToArray();
                }
                return null;
            }
        }
    }

    protected override object Read()
    {
        var lamps = Saved.Select(d => Task.Run(() =>
        {
            try
            {
                var s = J.Parse(Web.Send("GET", Base(d), null, "application/json", null, 2500));
                if (J.S(s, "serialNo") != "") lock (direct) direct.Add(J.S(s, "serialNo"));
                return J.O("id", J.S(d, "id"), "room", J.S(d, "room"), "group", RoomId(d), "name", J.S(d, "name"), "on", J.B(s, "state.on.value"), "brightness", J.N(s, "state.brightness.value"),
                    "effect", J.S(s, "effects.select"), "effects", J.A(s, "effects.effectsList").Length, "offline", false, "serial", J.S(s, "serialNo"));
            }
            catch (Exception) { return J.O("id", J.S(d, "id"), "room", J.S(d, "room"), "group", RoomId(d), "name", J.S(d, "name"), "offline", true); }
        })).ToArray().Select(t => t.Result).ToArray();

        // Remember each light's serial number, so a moved light is never mistaken for another.
        var serials = lamps.Where(l => J.S(l, "serial") != "").ToDictionary(l => J.S(l, "id"), l => J.S(l, "serial"));
        if (Saved.Any(s => J.S(s, "serial") == "" && serials.ContainsKey(J.S(s, "id"))))
            Save(Saved.Select(s => J.S(s, "serial") == "" && serials.ContainsKey(J.S(s, "id")) ? With(s, "serial", serials[J.S(s, "id")]) : s));

        var lost = lamps.FirstOrDefault(l => J.B(l, "offline"));
        if (lost != null && (DateTime.Now - searchedAt).TotalMinutes > 5)
        {
            searchedAt = DateTime.Now;
            var d = Saved.FirstOrDefault(s => J.S(s, "id") == J.S(lost, "id"));
            if (d != null) ThreadPool.QueueUserWorkItem(_ => Follow(d));
        }

        // A room of lights appears as one light.
        var list = lamps.GroupBy(l => J.S(l, "group")).Select(g =>
        {
            if (J.S(g.First(), "room") == "") return g.First();
            var lit = g.Where(l => J.B(l, "on")).ToArray();
            var up = g.Where(l => !J.B(l, "offline")).ToArray();
            return J.O("id", g.Key, "name", J.S(g.First(), "room"), "on", lit.Length > 0, "brightness", Math.Round((lit.Length > 0 ? lit : up).Select(l => J.N(l, "brightness")).DefaultIfEmpty(0).Average()),
                "effect", J.S(up.FirstOrDefault(), "effect"), "effects", (int)J.N(up.FirstOrDefault(), "effects"), "offline", up.Length == 0, "count", g.Count());
        }).Cast<object>().ToList();
        var app = ReadApp();
        list.AddRange(app.GroupBy(l => J.S(l, "group")).Select(g => g.Count() == 1 ? With(g.First(), "id", g.Key) : Room(g.Key, J.S(g.First(), "room"), g.ToArray())));
        var on = Strip(0x06);
        var level = on == null ? null : Strip(0x08);
        usbSeen = level != null;
        var usb = level == null ? null : J.O("id", Usb, "name", "Lightstrip", "on", on[0] == 1, "brightness", Math.Round(level[0] / 2.55), "effect", "", "effects", 0);
        if (usb != null) list.Add(usb);
        return J.O("list", list.ToArray(), "rooms", Rooms(lamps, app, usb), "lamps", lamps, "app", app.Select(l => J.O("name", J.S(l, "name"), "room", J.S(l, "room"), "problem", J.S(l, "problem"))).ToArray(),
            "appRunning", appRunning, "mirror", mirror, "pairing", pairing == 1, "waiting", waiting);
    }

    // Every light on its own, in the same rooms as Nanoleaf Desktop and in its order, for the lights menu.
    // A Wi-Fi light takes its Nanoleaf Desktop room, unless that is the default room and it has a room of its own here.
    // Each room has an id that switches all of it, when one exists.
    object[] Rooms(object[] lamps, object[] app, object usb)
    {
        const string Default = "Default Room";
        var known = appDevices.Where(d => J.S(d, "serial") != "").GroupBy(d => J.S(d, "serial")).ToDictionary(g => g.Key, g => J.S(g.First(), "room"));
        Func<string, string> name = r => r == "" ? Default : r;
        var each = new List<Tuple<string, string, object>>();
        foreach (var l in lamps)
        {
            string theirs, room = J.S(l, "room");
            if (known.TryGetValue(J.S(l, "serial"), out theirs) && theirs != "" && theirs != Default) room = theirs;
            each.Add(Tuple.Create(name(room), room != "" && room == J.S(l, "room") ? "room:" + room : null, l));
        }
        foreach (var l in app) each.Add(Tuple.Create(name(J.S(l, "room")), J.S(l, "group").StartsWith("nlroom:") ? J.S(l, "group") : null, l));
        if (usb != null) each.Add(Tuple.Create(Default, (string)null, usb));
        var order = appDevices.Select(d => name(J.S(d, "room"))).Concat(each.Select(e => e.Item1)).Distinct().ToList();
        return order.Where(n => each.Any(e => e.Item1 == n)).Select(n =>
        {
            var members = each.Where(e => e.Item1 == n).ToList();
            var ids = members.Select(e => e.Item2).Distinct().ToList();
            return (object)J.O("name", n, "id", ids.Count == 1 ? ids[0] : null, "lights", members.Select(e => e.Item3).ToArray());
        }).ToArray();
    }

    static object Room(string id, string name, object[] members)
    {
        var lit = members.Where(l => J.B(l, "on")).ToArray();
        var up = members.Where(l => !J.B(l, "offline")).ToArray();
        return J.O("id", id, "name", name, "on", lit.Length > 0, "brightness", Math.Round((lit.Length > 0 ? lit : up).Select(l => J.N(l, "brightness")).DefaultIfEmpty(0).Average()),
            "effect", "", "effects", up.Any(l => J.N(l, "effects") > 0) ? 1 : 0, "offline", up.Length == 0, "count", members.Length, "problem", up.Length == 0 ? J.S(members[0], "problem") : "");
    }

    volatile bool appRunning, usbSeen;
    object mirror; // { running, mode } of Nanoleaf Desktop's screen mirror
    DateTime mirrorAt;
    Thread watcher;

    // What is known about each light reached through Nanoleaf Desktop.
    class AppLight
    {
        public Dictionary<string, object> Fixture; // last state that came back
        public string Problem = "";
        public DateTime NextAt;
        public bool Busy, Answered;
        public bool Ui;          // switched through Nanoleaf Desktop's window (its control interface refuses this light's firmware)
        public DateTime UiUntil; // when to ask the control interface again, in case the light was updated
    }
    readonly Dictionary<string, AppLight> appLights = new Dictionary<string, AppLight>();

    static string AppGroup(object d)
    {
        var room = J.S(d, "room");
        return room == "" || room == "Default Room" ? "nl:" + J.S(d, "serial") : "nlroom:" + room;
    }

    // App lights not already controlled another way: over Wi-Fi, or the screen mirror lightstrip over USB.
    object[] Mine()
    {
        string[] known;
        lock (direct) known = direct.Concat(Saved.Select(s => J.S(s, "serial")).Where(s => s != "")).ToArray();
        return appDevices.Where(d => !known.Contains(J.S(d, "serial")) && !(usbSeen && J.S(d, "model").StartsWith("NL82"))).ToArray();
    }

    AppLight LightOf(string serial)
    {
        lock (appLights)
        {
            AppLight l;
            if (!appLights.TryGetValue(serial, out l)) appLights[serial] = l = new AppLight();
            return l;
        }
    }

    // Keeps the app lights up to date in the background. Each light is asked on its own, because the app waits
    // about a minute on a light it cannot reach and would hold up all the others; such a light is asked again later.
    void Watch()
    {
        while (true)
        {
            try
            {
                if ((DateTime.Now - appListedAt).TotalSeconds > (appRunning ? 60 : 8))
                {
                    appListedAt = DateTime.Now;
                    var found = NanoleafApp.Call("list_devices", J.O(), 5000);
                    var was = appRunning;
                    appRunning = found != null;
                    appDevices = found == null ? new object[0] : found.Select(x => (object)J.O("serial", J.S(x, "id"), "name", J.S(x, "name"), "room", J.S(x, "room"), "model", J.S(x, "model"),
                        "scenes", J.A(x, "fixtures").Any(f => J.B(f, "supportsScenes")))).ToArray();
                    if (found == null) { lock (appLights) appLights.Clear(); mirror = null; }
                    if (was != appRunning) { Log.Write(appRunning ? "nanoleaf desktop found, " + appDevices.Length + " lights" : "nanoleaf desktop closed"); Refresh(); }
                }
                if (appRunning && (DateTime.Now - mirrorAt).TotalSeconds > 5) ReadMirror();
                if (appRunning)
                    foreach (var d in Mine())
                    {
                        var serial = J.S(d, "serial");
                        var l = LightOf(serial);
                        lock (appLights) { if (l.Busy || DateTime.Now < l.NextAt) continue; l.Busy = true; }
                        ThreadPool.QueueUserWorkItem(_ => AskLight(serial, l));
                    }
            }
            catch (Exception e) { Log.Write("nanoleaf app: " + e.Message); }
            Thread.Sleep(1500);
        }
    }

    void AskLight(string serial, AppLight l)
    {
        string problem = "";
        Dictionary<string, object> fixture = null;
        double wait = 3;
        bool firmware = false;
        string version = "";
        var name = J.S(Mine().FirstOrDefault(d => J.S(d, "serial") == serial), "name");
        try
        {
            if (l.Ui && DateTime.Now < l.UiUntil) firmware = true; // known: read it from the window, not the control interface
            else
            {
                var r = NanoleafApp.Call("get_light_state", J.O("devices", new object[] { J.O("device", serial) }), 75000);
                var s = r == null ? null : r.FirstOrDefault();
                var f = J.Get(s, "data.fixtures.0") as Dictionary<string, object>;
                if (r == null) { problem = "Nanoleaf Desktop is not running"; wait = 10; }
                else if (s == null || !J.B(s, "ok") || f == null)
                {
                    var why = J.S(s, "error");
                    // Nanoleaf Desktop's control interface only takes lights on firmware 3.0.2 or newer; some never get it.
                    version = System.Text.RegularExpressions.Regex.Match(why, @"firmware (\d[\d.]*\d)").Groups[1].Value;
                    if (why.Contains("firmware")) firmware = true;
                    else { problem = "Not answering"; wait = 120; }
                }
                else fixture = f;
            }
            if (firmware)
            {
                // Its switch in Nanoleaf Desktop's own window still works.
                var seen = name == "" ? null : NanoleafWindow.Read(name) as Dictionary<string, object>;
                if (seen != null) { fixture = seen; wait = 4; }
                else
                {
                    problem = "Nanoleaf Desktop's control interface can't take firmware " + (version == "" ? "this old" : version) + ". " + (name == "" ? "" : NanoleafWindow.Problem);
                    wait = 20;
                }
            }
        }
        catch (Exception) { problem = "Not answering"; wait = 120; }
        bool changed;
        lock (appLights)
        {
            if (firmware && !(l.Ui && DateTime.Now < l.UiUntil)) l.UiUntil = DateTime.Now.AddMinutes(30);
            l.Ui = firmware;
            if (!firmware) l.UiUntil = DateTime.MinValue;
            changed = !l.Answered || l.Problem != problem || J.Text(l.Fixture) != J.Text(fixture);
            l.Problem = problem;
            if (fixture != null) l.Fixture = fixture;
            l.Answered = true;
            l.Busy = false;
            l.NextAt = DateTime.Now.AddSeconds(wait);
        }
        if (changed) Refresh();
    }

    void ReadMirror()
    {
        mirrorAt = DateTime.Now;
        try
        {
            var s = NanoleafApp.Raw("get_screen_mirror_status", J.O(), 4000);
            mirror = s == null ? null : J.O("running", J.B(s, "isRunning"), "mode", J.S(s, "mode"));
        }
        catch (Exception e) { mirror = J.O("running", false, "mode", "", "problem", e.Message.Replace("Nanoleaf app: ", "")); }
    }

    // Thread and other lights that only Nanoleaf Desktop can reach, as last heard.
    object[] ReadApp()
    {
        if (watcher == null)
        {
            watcher = new Thread(Watch) { IsBackground = true, Name = "nanoleaf-app" };
            watcher.Start();
        }
        return Mine().Select(d =>
        {
            var l = LightOf(J.S(d, "serial"));
            var basics = new object[] { "id", "nl:" + J.S(d, "serial"), "serial", J.S(d, "serial"), "room", J.S(d, "room"), "group", AppGroup(d), "name", J.S(d, "name") };
            lock (appLights)
            {
                if (!l.Answered) return J.O(basics.Concat(new object[] { "offline", true, "problem", "Connecting" }).ToArray());
                if (l.Problem != "" || l.Fixture == null) return J.O(basics.Concat(new object[] { "offline", true, "problem", l.Problem }).ToArray());
                var f = l.Fixture;
                return J.O(basics.Concat(new object[] { "on", J.B(f, "power"), "brightness", J.N(f, "brightness"), "effect", J.S(f, "scene"), "effects", J.B(d, "scenes") && !l.Ui ? 1 : 0, "offline", false, "windowOnly", l.Ui }).ToArray());
            }
        }).ToArray();
    }

    // The app lights an id names: one light, a room, or all of them.
    object[] AppChosen(string id)
    {
        return Mine().Where(d => id == "" || "nl:" + J.S(d, "serial") == id || AppGroup(d) == id).ToArray();
    }

    // Lights that answered last time; asking one that does not answer would hold everything up for a minute.
    // Lights switched through Nanoleaf Desktop's window are left out unless ui is set.
    object[] Reachable(object[] chosen, bool ui = false)
    {
        lock (appLights) return chosen.Where(d => { AppLight l; return appLights.TryGetValue(J.S(d, "serial"), out l) && l.Answered && l.Problem == "" && (ui || !l.Ui); }).ToArray();
    }

    bool IsUi(object d)
    {
        lock (appLights) { AppLight l; return appLights.TryGetValue(J.S(d, "serial"), out l) && l.Ui; }
    }

    // Sends one change to every chosen app light at once, and shows it straight away.
    void AppSet(string id, Func<object, Dictionary<string, object>> change)
    {
        var chosen = AppChosen(id);
        if (chosen.Length == 0) return;
        var all = Reachable(chosen, true);
        if (all.Length == 0)
        {
            if (id == "") return;
            var l = LightOf(J.S(chosen[0], "serial"));
            throw new InvalidOperationException(J.S(chosen[0], "name") + ": " + (l.Problem == "" ? "still connecting" : l.Problem.StartsWith("Nanoleaf") ? l.Problem : l.Problem.ToLowerInvariant()) + ".");
        }
        var single = chosen.Length == 1;        // Lights on old firmware: only their on/off switch in Nanoleaf Desktop's window, set through accessibility (no mouse or keyboard).
        foreach (var d in all.Where(IsUi))
        {
            var c = change(d);
            if (single && c.Keys.Any(k => k != "power")) throw new InvalidOperationException(J.S(d, "name") + ": brightness and colour only in the Nanoleaf app (on/off works here).");
            if (!c.ContainsKey("power")) continue;
            try { NanoleafWindow.Set(J.S(d, "name"), (bool)c["power"]); }
            catch (Exception e) { if (single) throw; Log.Write("lights: " + e.Message); continue; }
            lock (appLights)
            {
                var l = appLights[J.S(d, "serial")];
                if (l.Fixture != null) { var f = new Dictionary<string, object>(l.Fixture); f["power"] = c["power"]; l.Fixture = f; }
                l.NextAt = DateTime.Now.AddSeconds(2);
            }
        }
        var live = all.Where(d => !IsUi(d)).ToArray();
        if (live.Length == 0) return;
        var changes = live.Select(d => { var c = change(d); c["device"] = J.S(d, "serial"); return c; }).ToArray();
        var results = NanoleafApp.Call("set_light_state", J.O("states", changes.Cast<object>().ToArray()), 15000);
        if (id != "") NanoleafApp.Check(results);
        lock (appLights)
            foreach (var c in changes)
            {
                var l = appLights[(string)c["device"]];
                if (l.Fixture == null) continue;
                var f = new Dictionary<string, object>(l.Fixture);
                foreach (var k in new[] { "power", "brightness" }) if (c.ContainsKey(k)) f[k] = c[k];
                l.Fixture = f;
                l.NextAt = DateTime.Now.AddSeconds(2);
            }
    }

    // Starts, changes or stops Nanoleaf Desktop's screen mirror.
    void Mirror(bool on, string mode)
    {
        ReadMirror();
        if (mirror == null) throw new InvalidOperationException("Open Nanoleaf Desktop on this PC first.");
        if (J.S(mirror, "problem") != "") throw new InvalidOperationException(J.S(mirror, "problem"));
        var running = J.B(mirror, "running");
        if (mode == "") mode = J.S(mirror, "mode") == "" ? "4D" : J.S(mirror, "mode");
        if (running && (!on || J.S(mirror, "mode") != mode)) NanoleafApp.Raw("stop_screen_mirror", J.O(), 10000);
        // Starting can take Nanoleaf Desktop ten seconds or more.
        if (on && !(running && J.S(mirror, "mode") == mode)) NanoleafApp.Raw("start_screen_mirror", J.O("mode", mode), 30000);
        ReadMirror();
        // The app can report the old state for a moment, so show what was asked for.
        if (J.S(mirror, "problem") == "") mirror = J.O("running", on, "mode", mode);
        mirrorAt = DateTime.Now.AddSeconds(5);
    }

    // The router may have given a light a new address.
    void Follow(object d)
    {
        try
        {
            var taken = Saved.Where(s => J.S(s, "id") != J.S(d, "id")).Select(s => J.S(s, "ip")).ToArray();
            foreach (var found in Lan.Open(Lan.Hosts().Except(taken), Port))
            {
                var moved = With(d, "ip", found.Key);
                // Some lights answer any key, so the serial number has to match too.
                try
                {
                    var info = J.Parse(Web.Send("GET", Base(moved), null, "application/json", null, 2500));
                    if (J.S(d, "serial") != "" && J.S(info, "serialNo") != J.S(d, "serial")) continue;
                }
                catch (Exception) { continue; }
                Save(Saved.Select(s => J.S(s, "id") == J.S(d, "id") ? moved : s));
                return;
            }
        }
        catch (Exception e) { Log.Write("lights: " + e.Message); }
    }

    void Each(string id, Action<object> lamp, Action usb)
    {
        // All at once, so a room changes together.
        var chosen = Saved.Where(s => id == "" || J.S(s, "id") == id || RoomId(s) == id).ToArray();
        var failed = chosen.Select(d => Task.Run(() =>
        {
            try { lamp(d); return ""; }
            catch (System.Net.WebException) { return J.S(d, "name"); }
        })).ToArray().Select(t => t.Result).Where(n => n != "").ToArray();
        if (id == "" || id == Usb) usb();
        if (id != "" && chosen.Length > 0 && failed.Length == chosen.Length) throw new InvalidOperationException(string.Join(", ", failed) + " did not answer.");
    }

    Dictionary<string, string> Unpaired()
    {
        var found = Mdns.Find("_nanoleafapi._tcp.local");
        foreach (var o in Lan.Open(Lan.Hosts(), Port)) if (!found.ContainsKey(o.Key)) found[o.Key] = o.Key;
        return found.Where(f => !Saved.Any(s => J.S(s, "ip") == f.Key)).ToDictionary(f => f.Key, f => f.Value);
    }

    void Pair(string ip, string known)
    {
        var token = J.S(J.Parse(Web.Send("POST", "http://" + ip + ":" + Port + "/api/v1/new", null, "application/json", null, 3000)), "auth_token");
        if (token == "") throw new HttpFail(403, "");
        var fresh = J.O("id", Guid.NewGuid().ToString("N").Substring(0, 8), "ip", ip, "token", token, "name", known == "" ? "Nanoleaf" : known, "room", "");
        try
        {
            var info = J.Parse(Web.Send("GET", Base(fresh)));
            if (J.S(info, "name") != "") fresh["name"] = J.S(info, "name");
            if (J.S(info, "model") == "NL75K4") fresh["room"] = "Downlights";
        }
        catch (Exception e) { Log.Write("light details: " + e.Message); }
        lock (gate) Save(Saved.Where(s => J.S(s, "ip") != ip).Concat(new object[] { fresh }));
        Log.Write("paired light " + fresh["name"]);
    }

    // Keeps asking every unpaired light, so each one joins the moment it is opened for pairing in the Nanoleaf app.
    void PairAll()
    {
        var left = new Dictionary<string, string>();
        for (int round = 0; DateTime.UtcNow < pairUntil; round++)
        {
            // A light can miss a search, so ones already seen stay on the list.
            if (round % 12 == 0) foreach (var f in Unpaired()) left[f.Key] = f.Value;
            waiting = left.Values.OrderBy(n => n).ToArray();
            if (left.Count == 0 && round > 24) return;
            var joined = left.Select(f => Task.Run(() => { try { Pair(f.Key, f.Value); return f.Key; } catch (Exception) { return null; } })).ToArray().Select(t => t.Result).Where(ip => ip != null).ToArray();
            foreach (var ip in joined) left.Remove(ip);
            if (joined.Length > 0) { waiting = left.Values.OrderBy(n => n).ToArray(); Refresh(); }
            Thread.Sleep(3000);
        }
    }

    static void State(object d, object state) { Web.Send("PUT", Base(d) + "state", J.Text(state)); }

    public override object Do(string action, object a)
    {
        var id = J.S(a, "id"); // empty means every light
        switch (action)
        {
            case "power":
                var on = J.B(a, "value");
                Each(id, d => State(d, J.O("on", J.O("value", on))), () => Strip(0x07, (byte)(on ? 1 : 0)));
                AppSet(id, d => J.O("power", on));
                return null;
            case "brightness":
                var level = Math.Max(0, Math.Min(100, J.N(a, "value")));
                Each(id, d => State(d, level < 1 ? J.O("on", J.O("value", false)) : J.O("on", J.O("value", true), "brightness", J.O("value", (int)level))), () =>
                {
                    Strip(0x07, (byte)(level < 1 ? 0 : 1));
                    if (level >= 1) Strip(0x09, (byte)Math.Round(level * 2.55));
                });
                AppSet(id, d => level < 1 ? J.O("power", false) : J.O("power", true, "brightness", (int)level));
                return null;
            case "color":
                int red = (int)J.N(a, "r"), green = (int)J.N(a, "g"), blue = (int)J.N(a, "b"), warmth = (int)J.N(a, "kelvin");
                Each(id, d =>
                {
                    var c = System.Drawing.Color.FromArgb(red, green, blue);
                    int top = Math.Max(red, Math.Max(green, blue)), low = Math.Min(red, Math.Min(green, blue));
                    State(d, warmth > 0 ? J.O("on", J.O("value", true), "ct", J.O("value", warmth))
                        : J.O("on", J.O("value", true), "hue", J.O("value", (int)c.GetHue()), "sat", J.O("value", top == 0 ? 0 : 100 * (top - low) / top)));
                }, () =>
                {
                    var zones = Strip(0x03);
                    if (zones == null) return;
                    Strip(0x07, 1);
                    // The strip wants green first, and treats 15 as dark.
                    var zone = new[] { green, red, blue }.Select(c => (byte)(15 + 240 * c / 255)).ToArray();
                    Strip(0x02, Enumerable.Range(0, zones[0]).SelectMany(i => zone).ToArray());
                });
                var tint = System.Drawing.Color.FromArgb(red, green, blue);
                int most = Math.Max(red, Math.Max(green, blue)), least = Math.Min(red, Math.Min(green, blue));
                AppSet(id, d => warmth > 0 ? J.O("power", true, "colourTemperature", warmth)
                    : J.O("power", true, "hue", (int)tint.GetHue(), "saturation", most == 0 ? 0 : 100 * (most - least) / most));
                return null;
            case "effects":
                var lamp1 = Saved.FirstOrDefault(s => J.S(s, "id") == id || RoomId(s) == id);
                if (lamp1 == null)
                {
                    var first = Reachable(AppChosen(id)).FirstOrDefault(d => J.B(d, "scenes"));
                    if (first == null) return new object[0];
                    var stored = NanoleafApp.Call("list_scenes", J.O("devices", new object[] { J.O("device", J.S(first, "serial")) }));
                    NanoleafApp.Check(stored);
                    return J.A(stored[0], "data.effects").Select(e => J.O("name", J.S(e, "name"), "active", false)).ToArray();
                }
                var now = J.Parse(Web.Send("GET", Base(lamp1), null, "application/json", null, 4000));
                return J.A(now, "effects.effectsList").Select(e => J.O("name", e, "active", J.S(now, "effects.select") == (string)e)).ToArray();
            case "effect":
                Each(id, d => Web.Send("PUT", Base(d) + "effects", J.Text(J.O("select", J.S(a, "name")))), () => { });
                var players = Reachable(AppChosen(id)).Where(d => J.B(d, "scenes")).ToArray();
                if (players.Length > 0)
                {
                    var played = NanoleafApp.Call("play_scene", J.O("scenes", players.Select(d => J.O("device", J.S(d, "serial"), "name", J.S(a, "name"))).ToArray()));
                    if (id != "") NanoleafApp.Check(played);
                }
                return null;
            case "mirror": Mirror(J.B(a, "value"), J.S(a, "mode")); return null;
            case "find":
                return Unpaired().Select(f => J.O("ip", f.Key, "name", f.Value)).ToArray();
            case "pair":
                var target = J.S(a, "ip");
                System.Net.IPAddress address;
                if (!System.Net.IPAddress.TryParse(target, out address)) throw new ArgumentException("That is not an address.");
                try { Pair(target, ""); }
                catch (HttpFail) { throw new InvalidOperationException("The light is not in pairing mode yet. Hold its power button for 5 to 7 seconds until it flashes, or choose Connect to API in the Nanoleaf app, then press Pair within 30 seconds."); }
                return null;
            case "rename": Save(Saved.Select(s => J.S(s, "id") == id ? With(s, "name", J.S(a, "name")) : s)); return null;
            case "room": Save(Saved.Select(s => J.S(s, "id") == id ? With(s, "room", J.S(a, "name").Trim()) : s)); return null;
            case "pairAll":
                pairUntil = DateTime.UtcNow.AddMinutes(10);
                if (Interlocked.Exchange(ref pairing, 1) == 0)
                    new Thread(() => { try { PairAll(); } catch (Exception e) { Log.Write("pairing lights: " + e.Message); } finally { waiting = new string[0]; pairing = 0; } }) { IsBackground = true, Name = "pair-lights" }.Start();
                return null;
            case "stopPairing": pairUntil = DateTime.MinValue; return null;
            case "remove": Save(Saved.Where(s => J.S(s, "id") != id)); return null;
        }
        return base.Do(action, a);
    }
}
