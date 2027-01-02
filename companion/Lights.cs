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
    // The three ranges home routers hand out, the usual one first; 0 for anything else.
    internal static int HomeRank(string ip)
    {
        return ip.StartsWith("192.168.") ? 1 : ip.StartsWith("10.") ? 2 : System.Text.RegularExpressions.Regex.IsMatch(ip, @"^172\.(1[6-9]|2\d|3[01])\.") ? 3 : 0;
    }

    // Every other address on this PC's home network.
    public static string[] Hosts()
    {
        var home = NetworkInterface.GetAllNetworkInterfaces()
            .Where(n => n.OperationalStatus == OperationalStatus.Up && n.NetworkInterfaceType != NetworkInterfaceType.Tunnel && n.NetworkInterfaceType != NetworkInterfaceType.Ppp
                && !System.Text.RegularExpressions.Regex.IsMatch(n.Name + " " + n.Description, "VPN|NordLynx|WireGuard|Tailscale|Hyper-V|VirtualBox|VMware", System.Text.RegularExpressions.RegexOptions.IgnoreCase)
                && n.GetIPProperties().GatewayAddresses.Count > 0)
            .SelectMany(n => n.GetIPProperties().UnicastAddresses).Select(a => a.Address.ToString())
            .Where(a => HomeRank(a) > 0).OrderBy(HomeRank).FirstOrDefault();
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
    internal static string Url = "http://127.0.0.1:15765/mcp"; // tests point this at a stand-in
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

partial class LightService : Service // its sleep timer and saved looks are in LightLooks.cs
{
    const int Port = 16021;
    const string Usb = "usb", Refused = "It was reset, so pair it again in Connections";
    volatile HashSet<string> refusing = new HashSet<string>(); // ids of lights that turned our key down: they can be paired again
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

    // One room per name, whichever way its lights are reached: a Wi-Fi light put in "Desk" here and the Thread lights in
    // Nanoleaf Desktop's "Desk" room are one Desk, switched together. Names match without regard to capitals ("Living Room"
    // here, "Living room" in Nanoleaf). Older ids ("nlroom:Desk") still work.
    static bool SameRoom(string id, string room)
    {
        return room != "" && room != "Default Room" &&
            (id.Equals("room:" + room, StringComparison.OrdinalIgnoreCase) || id.Equals("nlroom:" + room, StringComparison.OrdinalIgnoreCase));
    }

    volatile HashSet<string> coveredIds = new HashSet<string>();

    bool Covered(object lamp, object[] app)
    {
        var serial = J.S(lamp, "serial");
        if (serial == "") { var s = Saved.FirstOrDefault(x => J.S(x, "id") == J.S(lamp, "id")); if (s != null) serial = J.S(s, "serial"); }
        var room = LampRoom(lamp);
        return app.Any(a => serial != "" && J.S(a, "serial") == serial ||
            J.S(a, "name").Equals(J.S(lamp, "name"), StringComparison.OrdinalIgnoreCase) && J.S(a, "room").Equals(room, StringComparison.OrdinalIgnoreCase));
    }

    // The room a Wi-Fi light is in: its Nanoleaf Desktop room when Nanoleaf knows it (by serial number), else the one set here.
    string LampRoom(object d)
    {
        var serial = J.S(d, "serial");
        if (serial != "")
            foreach (var x in Known())
                if (J.S(x, "serial") == serial && J.S(x, "room") != "" && J.S(x, "room") != "Default Room") return J.S(x, "room");
        return J.S(d, "room");
    }

    static string Base(object d) { return "http://" + J.S(d, "ip") + ":" + Port + "/api/v1/" + J.S(d, "token") + "/"; }

    // One request to the lightstrip: type, two length bytes, then the data, split over 64-byte reports.
    internal static bool NoUsb; // tests: leaves a real lightstrip alone
    internal static Func<byte, byte[], byte[]> UsbStandIn; // tests: answers in place of a lightstrip

    // The PC lightstrip as Nanoleaf knows it, with its name and room. While Nanoleaf Desktop runs it paints this strip itself
    // and covers anything written over USB, so then it is changed through Nanoleaf Desktop, like its other lights.
    static bool IsStrip(object d) { return J.S(d, "model").StartsWith("NL82"); }
    bool StripByDesk() { return appRunning && appDevices.Any(IsStrip); }
    bool StripByUsb { get { return usbSeen && !StripByDesk(); } }

    byte[] Strip(byte command, params byte[] data)
    {
        if (UsbStandIn != null) return UsbStandIn(command, data);
        if (NoUsb) return null;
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

    object ReadLamp(object d)
    {
        try
        {
            var s = J.Parse(Web.Send("GET", Base(d), null, "application/json", null, 2500));
            if (J.S(s, "serialNo") != "") lock (direct) direct.Add(J.S(s, "serialNo"));
            return J.O("id", J.S(d, "id"), "room", J.S(d, "room"), "group", RoomId(d), "name", J.S(d, "name"), "on", J.B(s, "state.on.value"), "brightness", J.N(s, "state.brightness.value"),
                "effect", J.S(s, "effects.select"), "effects", J.A(s, "effects.effectsList").Length, "offline", false, "serial", J.S(s, "serialNo"));
        }
        catch (Exception e)
        {
            // Reset or set up again (for Matter, say), a light forgets every key it gave out: it answers, and refuses ours.
            var f = e as HttpFail;
            return J.O("id", J.S(d, "id"), "room", J.S(d, "room"), "group", RoomId(d), "name", J.S(d, "name"), "offline", true, "problem", f != null && (f.Status == 401 || f.Status == 403) ? Refused : "");
        }
    }

    // A missed answer or two is not a light gone: its last reading stays for 15 seconds, long enough for the next few tries.
    // Forgotten when a light is changed, so an old reading never undoes a tap.
    readonly Dictionary<string, Tuple<object, DateTime>> held = new Dictionary<string, Tuple<object, DateTime>>();
    static bool Recent(DateTime at) { return (DateTime.Now - at).TotalSeconds < 15; }
    object Hold(string id, object got)
    {
        lock (held)
        {
            if (got != null) { held[id] = Tuple.Create(got, DateTime.Now); return got; }
            Tuple<object, DateTime> last;
            return held.TryGetValue(id, out last) && Recent(last.Item2) ? last.Item1 : null;
        }
    }

    protected override object Read()
    {
        var deskStrip = StripByDesk(); var known = StripDevice();
        var on = deskStrip ? null : Strip(0x06);
        var level = on == null ? null : Strip(0x08);
        var usb = deskStrip ? null : Hold(Usb, level == null ? null : J.O("id", Usb, "serial", J.S(known, "serial"), "room", J.S(known, "room"), "name", known == null ? "Lightstrip" : J.S(known, "name"), "strip", true, "on", on[0] == 1, "brightness", Math.Round(level[0] / 2.55), "effect", "", "effects", 0));
        usbSeen = usb != null;
        var lamps = Saved.Select(d => Task.Run(() => ReadLamp(d))).ToArray().Select(t => t.Result)
            .Select(l => J.S(l, "problem") == Refused ? l : Hold(J.S(l, "id"), J.B(l, "offline") ? null : l) ?? l).ToArray();

        // Remember each light's serial number, so a moved light is never mistaken for another.
        var serials = lamps.Where(l => J.S(l, "serial") != "").ToDictionary(l => J.S(l, "id"), l => J.S(l, "serial"));
        if (Saved.Any(s => J.S(s, "serial") == "" && serials.ContainsKey(J.S(s, "id"))))
            Save(Saved.Select(s => J.S(s, "serial") == "" && serials.ContainsKey(J.S(s, "id")) ? With(s, "serial", serials[J.S(s, "id")]) : s));

        refusing = new HashSet<string>(lamps.Where(l => J.S(l, "problem") == Refused).Select(l => J.S(l, "id")));
        var lost = lamps.FirstOrDefault(l => J.B(l, "offline") && J.S(l, "problem") != Refused);
        if (lost != null && (DateTime.Now - searchedAt).TotalMinutes > 5)
        {
            searchedAt = DateTime.Now;
            var d = Saved.FirstOrDefault(s => J.S(s, "id") == J.S(lost, "id"));
            if (d != null) ThreadPool.QueueUserWorkItem(_ => Follow(d));
        }

        // A room of lights appears as one light: its Wi-Fi lights and its Nanoleaf Desktop lights together.
        var app = ReadApp();
        // A Wi-Fi light that does not answer, when Nanoleaf Desktop reaches the same light (same serial number, or the same name
        // in the same room), is left out: the light shows once, through Nanoleaf Desktop.
        var covered = new HashSet<string>(lamps.Where(l => J.B(l, "offline") && Covered(l, app)).Select(l => J.S(l, "id")));
        coveredIds = covered;
        var allLamps = lamps; // the Wi-Fi list under Connections still shows every one, so old ones can be removed
        lamps = lamps.Where(l => !covered.Contains(J.S(l, "id"))).ToArray();
        var roomed = new List<Tuple<string, object, bool>>(); // room, light, is Wi-Fi
        var list = new List<object>();
        foreach (var l in lamps) { var r = LampRoom(l); if (r == "" || r == "Default Room") list.Add(l); else roomed.Add(Tuple.Create(r, (object)l, true)); }
        var appSingles = new List<object>();
        foreach (var l in app) { if (J.S(l, "group").StartsWith("nlroom:")) roomed.Add(Tuple.Create(J.S(l, "room"), (object)l, false)); else appSingles.Add(With(l, "id", J.S(l, "group"))); }
        if (usb != null) { var r = J.S(usb, "room"); if (r == "" || r == "Default Room") appSingles.Add(usb); else roomed.Add(Tuple.Create(r, usb, false)); }
        // Nanoleaf Desktop's spelling of a room's name wins (it is what the Nanoleaf app shows).
        foreach (var g in roomed.GroupBy(x => x.Item1, StringComparer.OrdinalIgnoreCase))
        {
            var name = (g.FirstOrDefault(x => !x.Item3) ?? g.First()).Item1;
            var members = g.Select(x => x.Item2).ToArray();
            var lit = members.Where(l => J.B(l, "on")).ToArray();
            var up = members.Where(l => !J.B(l, "offline")).ToArray();
            var wifi = g.Where(x => x.Item3 && !J.B(x.Item2, "offline")).Select(x => x.Item2).FirstOrDefault();
            list.Add(J.O("id", "room:" + name, "name", name, "on", lit.Length > 0, "brightness", Math.Round((lit.Length > 0 ? lit : up).Select(l => J.N(l, "brightness")).DefaultIfEmpty(0).Average()),
                "effect", J.S(wifi, "effect"), "effects", wifi != null ? (int)J.N(wifi, "effects") : up.Any(l => J.N(l, "effects") > 0) ? 1 : 0,
                "offline", up.Length == 0, "count", members.Length, "problem", up.Length == 0 ? J.S(members[0], "problem") : ""));
        }
        list.AddRange(appSingles);
        var nanoleaf = ExtrasState();
        var rooms = Rooms(lamps, app, usb);
        return J.O("list", list.ToArray(), "rooms", rooms, "groups", GroupStates(rooms.SelectMany(r => J.A(r, "lights")).ToArray()), "lamps", allLamps, "app", app.Select(l => J.O("name", J.S(l, "name"), "room", J.S(l, "room"), "problem", J.S(l, "problem"))).ToArray(),
            "account", AccountState(), "appRunning", appRunning, "mirror", mirror, "pairing", pairing == 1, "waiting", waiting,
            "nanoleaf", nanoleaf, "power", PowerState(nanoleaf), "playlists", playlists, "screenSync", ScreenSyncState(),
            "sleep", SleepState(), "looks", LookNames(), "followers", Followers());
    }

    // Every light on its own, in the same rooms as Nanoleaf Desktop and in its order, for the lights menu.
    // A Wi-Fi light takes its Nanoleaf Desktop room, unless that is the default room and it has a room of its own here.
    // Each room has an id that switches all of it, when one exists.
    object[] Rooms(object[] lamps, object[] app, object usb)
    {
        const string Default = "Default Room";
        var listed = Known();
        var known = listed.Where(d => J.S(d, "serial") != "").GroupBy(d => J.S(d, "serial")).ToDictionary(g => g.Key, g => J.S(g.First(), "room"));
        Func<string, string> name = r => r == "" ? Default : r;
        var each = new List<Tuple<string, string, object>>();
        foreach (var l in lamps)
        {
            string theirs, room = J.S(l, "room");
            if (known.TryGetValue(J.S(l, "serial"), out theirs) && theirs != "" && theirs != Default) room = theirs;
            each.Add(Tuple.Create(name(room), room != "" && room != Default ? "room:" + room : null, l));
        }
        foreach (var l in app) each.Add(Tuple.Create(name(J.S(l, "room")), J.S(l, "group").StartsWith("nlroom:") ? "room:" + J.S(l, "room") : null, l));
        if (usb != null) { var r = name(J.S(usb, "room")); each.Add(Tuple.Create(r, r == Default ? null : "room:" + r, usb)); }
        // Rooms with the same name in another case are one room, under Nanoleaf Desktop's spelling.
        var spelling = new Dictionary<string, string>(StringComparer.OrdinalIgnoreCase);
        foreach (var d in listed) if (!spelling.ContainsKey(name(J.S(d, "room")))) spelling[name(J.S(d, "room"))] = name(J.S(d, "room"));
        foreach (var e in each) if (!spelling.ContainsKey(e.Item1)) spelling[e.Item1] = e.Item1;
        each = each.Select(e => Tuple.Create(spelling[e.Item1], e.Item2 == null ? null : "room:" + spelling[e.Item1], e.Item3)).ToList();
        var order = listed.Select(d => name(J.S(d, "room"))).Concat(each.Select(e => e.Item1)).Distinct().ToList();
        return order.Where(n => each.Any(e => e.Item1 == n)).Select(n =>
        {
            var members = each.Where(e => e.Item1 == n).ToList();
            var ids = members.Select(e => e.Item2).Distinct().ToList();
            return (object)J.O("name", n, "id", ids.Count == 1 ? ids[0] : null, "lights", members.Select(e => Moves().ContainsKey(J.S(e.Item3, "serial")) ? With(e.Item3, "moved", true) : e.Item3).ToArray());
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
        public DateTime NextAt, AskedAt, GoodAt; // GoodAt: when it last answered
        public bool Busy, Answered;
        public bool Ui;          // switched through Nanoleaf Desktop's window (its control interface refuses this light's firmware)
        public bool ByThread;    // answered this PC directly, without Nanoleaf Desktop
        public string Direct;    // how the last direct try went, for the log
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
        // An account light that is neither a Thread light nor in Nanoleaf Desktop is a Wi-Fi one still to be paired.
        return Known().Where(d => (!NanoleafAccount.On || ByThread(d) || J.B(d, "desk")) && !known.Contains(J.S(d, "serial")) && !(IsStrip(d) && StripByUsb)).ToArray();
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
                TendAccount();
                // With the account signed in, Nanoleaf Desktop is only an extra, so it is looked for less often.
                // Its program opening or closing is acted on within seconds, not at the next minute.
                var age = (DateTime.Now - appListedAt).TotalSeconds;
                if (age > 60 || age > 8 && (!appRunning && !NanoleafAccount.On || AppOpen() != appRunning))
                {
                    appListedAt = DateTime.Now;
                    var found = NanoleafApp.Call("list_devices", J.O(), 5000);
                    var was = appRunning;
                    appRunning = found != null;
                    appDevices = found == null ? new object[0] : found.Select(x => (object)J.O("serial", J.S(x, "id"), "name", J.S(x, "name"), "room", J.S(x, "room"), "model", J.S(x, "model"),
                        "scenes", J.A(x, "fixtures").Any(f => J.B(f, "supportsScenes")), "firmware", J.S(x, "firmwareVersion"),
                        "fixtures", J.A(x, "fixtures").Select(f => (object)J.O("id", (int)J.N(f, "id"), "name", J.S(f, "name"))).ToArray())).ToArray();
                    RememberStrip();
                    if (found == null && was) { lock (appLights) foreach (var s in appLights.Keys.ToArray()) if (!appLights[s].ByThread) appLights.Remove(s); }
                    if (found == null) { lock (extras) extras.Clear(); mirror = null; }
                    if (was != appRunning) { Log.Write(appRunning ? "nanoleaf desktop found, " + appDevices.Length + " lights" : "nanoleaf desktop closed"); Refresh(); }
                }
                // Read() publishes all this only while a screen shows lights, so with none showing once a minute is plenty: it
                // keeps knowing which lights answer (for taps from elsewhere). Coming on screen, everything due is asked at once.
                bool shown = Wanted;
                if (!shown) UnlinkAll(); // no sessions with Thread lights are kept while nothing shows them
                if (appRunning && (DateTime.Now - mirrorAt).TotalSeconds > (shown ? 5 : 60)) ReadMirror();
                // The TV controller's 4D mode is the TV mirror's switch state.
                if (appRunning && !tvReading && (DateTime.Now - tvAt).TotalSeconds > (shown ? 10 : 60)) { tvReading = true; tvAt = DateTime.Now; ThreadPool.QueueUserWorkItem(_ => ReadTv()); }
                if (appRunning || NanoleafAccount.On && shown)
                    foreach (var d in Mine())
                    {
                        var serial = J.S(d, "serial");
                        if (ByThread(d) && !shown && !J.B(d, "desk")) continue;
                        if (ByThread(d) && !Found(serial) && lookedAt == DateTime.MinValue && J.S(d, "key") != "") continue; // looked for first
                        var l = LightOf(serial);
                        lock (appLights) { if (l.Busy || DateTime.Now < l.NextAt || (!shown && (DateTime.Now - l.AskedAt).TotalSeconds < 60)) continue; l.Busy = true; l.AskedAt = DateTime.Now; }
                        ThreadPool.QueueUserWorkItem(_ => AskLight(serial, l));
                    }
                // The rest of what Nanoleaf Desktop offers (layouts, power, circadian, 4D), only while a screen shows lights.
                if (appRunning && Wanted)
                {
                    foreach (var d in appDevices)
                    {
                        var serial = J.S(d, "serial");
                        var x = ExtraOf(serial);
                        lock (extras) { if (asking >= 3 || x.Busy || DateTime.Now < x.PauseUntil || !Due(x).Any()) continue; x.Busy = true; asking++; }
                        var dev = d;
                        ThreadPool.QueueUserWorkItem(_ => AskExtras(dev, x));
                    }
                    if ((DateTime.Now - playlistsAt).TotalMinutes > 5) { playlistsAt = DateTime.Now; ThreadPool.QueueUserWorkItem(_ => ReadPlaylists()); }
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
        var light = KnownBy(serial);
        bool straight = false;
        if (ByThread(light))
        {
            // A Thread light answers this PC directly; Nanoleaf Desktop is only asked when it does not and is open.
            string direct;
            try { fixture = ReadThread(light); straight = true; direct = "answers directly"; }
            catch (Exception e) { problem = ThreadProblem(e); wait = 30; direct = problem + (e is NotThere ? "" : " (" + e.GetType().Name + ")"); }
            if (l.Direct != direct) { l.Direct = direct; Log.Write("nanoleaf thread: " + name + " (" + J.S(light, "model") + "): " + direct); }
            if (!straight && !(appRunning && J.B(light, "desk"))) straight = true;
        }
        if (!straight) problem = "";
        if (!straight) try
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
            l.ByThread = straight;
            if (!firmware) l.UiUntil = DateTime.MinValue;
            if (fixture != null) l.GoodAt = DateTime.Now;
            else if (l.Problem == "" && l.Fixture != null && Recent(l.GoodAt)) { problem = ""; fixture = l.Fixture; wait = 3; } // see Hold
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
        lock (appLights)
            if (watcher == null)
            {
                watcher = new Thread(Watch) { IsBackground = true, Name = "nanoleaf-app" };
                watcher.Start();
            }
        return Mine().Select(d =>
        {
            var l = LightOf(J.S(d, "serial"));
            var basics = new object[] { "id", "nl:" + J.S(d, "serial"), "serial", J.S(d, "serial"), "room", J.S(d, "room"), "group", AppGroup(d), "name", J.S(d, "name"), "strip", IsStrip(d) };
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
        return Mine().Where(d => id == "" || "nl:" + J.S(d, "serial") == id || AppGroup(d) == id || SameRoom(id, J.S(d, "room")) || Grouped(id, d)).ToArray();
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

    // The only way this service touches Nanoleaf Desktop's window, and only for a tap. Tests give their own.
    internal static Action<string, bool> WindowSet = NanoleafWindow.Set;

    static readonly HashSet<string> setsLights = new HashSet<string> { "power", "brightness", "color", "effect", "sharedScene", "flash", "playlist" };

    // Nobody tapped (a rule, a timer, something going back by itself): the lights an action names that only change through
    // Nanoleaf Desktop's window are left alone, as that window can come to the front, in a game too.
    object[] WindowOnly(string action, string id) { return setsLights.Contains(action) ? AppChosen(id).Where(IsUi).ToArray() : new object[0]; }

    // Sends one change to every chosen app light at once, and shows it straight away. tapped: false leaves the window lights out.
    void AppSet(string id, Func<object, Dictionary<string, object>> change, bool tapped)
    {
        var chosen = AppChosen(id);
        if (chosen.Length == 0) return;
        bool one = chosen.Length == 1;
        chosen = SetThread(chosen, id != "", (d, link) => link.Set(change(d)), d => change(d).Where(k => k.Key == "power" || k.Key == "brightness").ToDictionary(k => k.Key, k => k.Value));
        if (chosen.Length == 0) return;
        var all = Reachable(chosen, tapped);
        if (all.Length == 0)
        {
            if (id == "" || !tapped && chosen.Any(IsUi)) return;
            var l = LightOf(J.S(chosen[0], "serial"));
            throw new InvalidOperationException(J.S(chosen[0], "name") + ": " + (l.Problem == "" ? "still connecting" : l.Problem.StartsWith("Nanoleaf") ? l.Problem : l.Problem.ToLowerInvariant()) + ".");
        }
        var single = one;
        // Lights on old firmware: only their on/off switch in Nanoleaf Desktop's window, set through accessibility (no mouse or keyboard).
        foreach (var d in all.Where(x => tapped && IsUi(x)))
        {
            var c = change(d);
            if (single && c.Keys.Any(k => k != "power")) throw new InvalidOperationException(J.S(d, "name") + ": brightness and colour only in the Nanoleaf app (on/off works here).");
            if (!c.ContainsKey("power")) continue;
            try { WindowSet(J.S(d, "name"), (bool)c["power"]); }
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

    volatile bool mirrorStarting; // Prism joins on this, not after the wait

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
        if (on && !(running && J.S(mirror, "mode") == mode))
        {
            mirrorStarting = true;
            try { NanoleafApp.Raw("start_screen_mirror", J.O("mode", mode), 30000); }
            finally { mirrorStarting = false; }
        }
        ReadMirror();
        // The app can report the old state for a moment, so show what was asked for.
        if (J.S(mirror, "problem") == "") mirror = J.O("running", on, "mode", mode);
        mirrorAt = DateTime.Now.AddSeconds(5);
    }

    // ---------- Two screen syncs: the PC mirror (Nanoleaf Desktop, the Desk lights) and the TV mirror (the 4D controller with its Sync+ lights) ----------
    // The TV mirror keeps how the room's lights looked before it started in screen-sync.json, so off puts them back.
    static readonly string syncFile = Path.Combine(Store.Dir, "screen-sync.json");
    static readonly string[] fourDModes = { "1D", "2D", "3D", "4D" };
    readonly object syncGate = new object();

    Dictionary<string, object> SyncSettings()
    {
        lock (syncGate)
            try { return J.Parse(File.Exists(syncFile) ? File.ReadAllText(syncFile) : "") as Dictionary<string, object> ?? new Dictionary<string, object>(); }
            catch (Exception) { return new Dictionary<string, object>(); }
    }
    void SaveSync(Dictionary<string, object> s) { lock (syncGate) File.WriteAllText(syncFile, J.Text(s)); }
    static string SyncMode(Dictionary<string, object> s) { var m = J.S(s, "mode"); return fourDModes.Contains(m) ? m : "4D"; }

    volatile bool tvReading;
    DateTime tvAt;
    string tvError = ""; // logged once, not every ten seconds

    // Each TV controller's 4D mode, into the same place the other 4D reads go; its rhythm is kept from the last full read.
    void ReadTv()
    {
        bool changed = false;
        try
        {
            foreach (var c in TvControllers())
            {
                var serial = J.S(c, "serial");
                if (Unanswering(serial)) continue;
                var x = ExtraOf(serial);
                string mode;
                try { mode = J.S(One("get_4d_mode", "devices", J.O("device", serial), 15000), "mode"); }
                catch (NanoleafClosed) { return; }
                catch (Exception e) { lock (extras) { changed |= x.Got.Remove("fourD"); } if (tvError != e.Message) { tvError = e.Message; Log.Write("tv mirror: reading " + J.S(c, "name") + ": " + e.Message); } continue; }
                tvError = "";
                lock (extras)
                {
                    object was;
                    x.Got.TryGetValue("fourD", out was);
                    if (was != null && J.S(was, "mode") == mode) continue;
                    x.Got["fourD"] = J.O("mode", mode, "rhythm", was != null && J.B(was, "rhythm"));
                    changed = true;
                }
            }
        }
        catch (Exception e) { Log.Write("tv mirror: " + e.Message); }
        finally { tvReading = false; if (changed) Refresh(); }
    }

    object[] TvControllers() { return appDevices.Where(d => J.S(d, "model") == "NL69").ToArray(); }
    string[] TvRooms() { return TvControllers().Select(d => J.S(d, "room")).Distinct().ToArray(); }

    // Why a light can't take part, or "" when it can.
    string WhyNot(object d)
    {
        var x = ExtraOf(J.S(d, "serial"));
        string why;
        lock (extras) if (x.Lacks.TryGetValue("caps", out why) && why.Contains("firmware")) return "firmware too old for Nanoleaf Desktop";
        if (Unanswering(J.S(d, "serial"))) return "not answering";
        if (!Answers(d)) return "not answering yet";
        return "";
    }

    // The room's lights that can't join the TV mirror, and why: not answering, old firmware, or not set up in Sync+.
    object[] TvLeftOut(string room, object controller)
    {
        var lights = appDevices.Where(d => J.S(d, "room") == room && J.S(d, "model") != "NL69").ToArray();
        var left = lights.Select(d => new { d, why = WhyNot(d) }).Where(p => p.why != "").Select(p => (object)J.O("name", J.S(p.d, "name"), "why", p.why)).ToList();
        var sync = ExtraValue(controller, "sync");
        if (sync != null)
        {
            // Sync+ names its lights by model only, so lights of a model it has fewer of are counted, not named.
            var receivers = J.A(sync, "devices");
            foreach (var g in lights.Where(d => WhyNot(d) == "").GroupBy(d => J.S(d, "model")))
            {
                var model = g.Key.Length >= 4 ? g.Key.Substring(0, 4) : g.Key;
                var joined = receivers.Count(r => J.S(r, "modelNumber").StartsWith(model));
                var missing = g.Count() - joined;
                if (missing <= 0) continue;
                left.Add(J.O("name", missing == g.Count() ? string.Join(", ", g.Select(d => J.S(d, "name"))) : missing + " of the " + g.Count() + " " + g.Key + " lights",
                    "why", "not set up to follow the TV in Sync+"));
            }
        }
        return left.ToArray();
    }

    object ScreenSyncState()
    {
        var s = SyncSettings();
        var pcOn = mirror == null ? (object)null : J.B(mirror, "running");
        // The PC mirror covers the room its USB lightstrip is in (the Desk).
        var strip = appDevices.FirstOrDefault(d => J.S(d, "model").StartsWith("NL82"));
        var pcRoom = strip == null ? "Desk" : J.S(strip, "room");
        var desk = appDevices.Where(d => J.S(d, "room") == pcRoom).Select(d => new { d, why = WhyNot(d) }).Where(p => p.why != "")
            .Select(p => (object)J.O("name", J.S(p.d, "name"), "why", p.why)).ToArray();
        bool pcOpening, tvOpening; string pcSaid, tvSaid;
        lock (opening) { pcOpening = opening.ContainsKey("pc"); tvOpening = opening.ContainsKey("tv"); openSaid.TryGetValue("pc", out pcSaid); openSaid.TryGetValue("tv", out tvSaid); }
        var pc = J.O("opening", pcOpening, "said", pcSaid ?? "", "on", pcOn, "mode", mirror == null ? "" : J.S(mirror, "mode"), "problem", mirror == null ? (appRunning ? "" : "Nanoleaf Desktop is closed") : J.S(mirror, "problem"), "room", pcRoom, "left", desk);
        var tv = TvControllers().Select(c =>
        {
            var answering = Answers(c);
            var fourD = ExtraValue(c, "fourD");
            object on = !answering || fourD == null ? null : (object)(J.S(fourD, "mode") != "" && J.S(fourD, "mode") != "off");
            return (object)J.O("name", J.S(c, "name"), "room", J.S(c, "room"), "on", on, "mode", fourD == null ? "" : J.S(fourD, "mode"),
                "problem", answering ? "" : J.S(c, "name") + " is not answering in Nanoleaf Desktop. Check it is on the same network as this PC.",
                "left", TvLeftOut(J.S(c, "room"), c));
        }).ToArray();
        return J.O("pc", pc, "tv", tv, "tvMode", SyncMode(s), "tvStarted", s.ContainsKey("before"), "tvOpening", tvOpening, "tvSaid", tvSaid ?? "");
    }

    // Asked for while Nanoleaf Desktop is closed: it is opened once, and each sync starts as soon as the app takes it.
    // It answers before it has found its lights, so a refusal is tried again until the time is up.
    readonly Dictionary<string, Func<object>> opening = new Dictionary<string, Func<object>>(); // "pc" or "tv": how to start it
    readonly Dictionary<string, string> openSaid = new Dictionary<string, string>(); // why the last one did not start
    internal static Action OpenApp = () => Program.Services["apps"].Do("launch", J.O("app", "nanoleaf"));
    internal static int OpenSeconds = 75, OpenEvery = 2000;
    DateTime openUntil;

    // True when the app was closed and this is now being waited for (or, for off, no longer is).
    bool WhenOpen(string which, bool on, Func<object> start)
    {
        lock (opening) { openSaid.Remove(which); if (!on) return opening.Remove(which); }
        ReadMirror();
        if (mirror != null) return false;
        OpenApp(); // says so when it is not installed
        lock (opening)
        {
            openUntil = DateTime.UtcNow.AddSeconds(OpenSeconds);
            opening[which] = start;
            if (opening.Count > 1) return true; // the wait below is already running
        }
        new Thread(() =>
        {
            while (true)
            {
                Thread.Sleep(OpenEvery);
                KeyValuePair<string, Func<object>>[] todo;
                lock (opening) { if (opening.Count == 0) return; todo = opening.ToArray(); }
                foreach (var t in todo)
                {
                    string why = "";
                    bool done = true;
                    try { var r = t.Value(); if (r != null) why = string.Join(". ", J.A(r, "failed")); }
                    catch (Exception e) { why = e.Message.Replace("Nanoleaf app: ", ""); done = false; }
                    lock (opening)
                    {
                        if (!opening.ContainsKey(t.Key) || (!done && DateTime.UtcNow < openUntil)) continue;
                        opening.Remove(t.Key);
                        if (why != "") openSaid[t.Key] = why;
                    }
                    Log.Write("screen sync " + t.Key + " after opening Nanoleaf Desktop: " + (why == "" ? "started" : why));
                    Refresh();
                }
            }
        }) { IsBackground = true, Name = "nanoleaf-open" }.Start();
        Refresh();
        return true;
    }

    // Starts or stops one of the two. A light that fails is named; the rest still happen.
    object ScreenSync(string which, bool on)
    {
        if (which == "pc") { Mirror(on, ""); return null; }
        if (which != "tv") throw new ArgumentException("Pick the PC mirror or the TV mirror.");
        var s = SyncSettings();
        var controllers = TvControllers();
        if (controllers.Length == 0) throw new InvalidOperationException("No Nanoleaf 4D TV controller is in Nanoleaf Desktop.");
        var rooms = TvRooms();
        var failed = new List<object>();
        Action<string, Action> part = (who, run) =>
        {
            try { run(); }
            catch (Exception e) { failed.Add(e.Message.StartsWith(who) ? e.Message : who + ": " + e.Message); }
        };
        // The TV rooms' other lights that answer: Sync+ takes them over, so how they look now is kept for off.
        var roomLights = appDevices.Where(d => J.S(d, "model") != "NL69" && rooms.Contains(J.S(d, "room")) && Controllable(d)).ToArray();
        if (on)
        {
            foreach (var c in controllers) Usable(J.S(c, "serial"));
            if (!s.ContainsKey("before"))
            {
                var looks = J.O();
                foreach (var d in roomLights)
                    try { var f = J.A(One("get_light_state", "devices", J.O("device", J.S(d, "serial")), 15000), "fixtures").FirstOrDefault(); if (f != null) looks[J.S(d, "serial")] = f; }
                    catch (Exception e) { Log.Write("tv mirror: reading " + J.S(d, "name") + ": " + e.Message); }
                s["before"] = J.O("lights", looks);
                SaveSync(s);
            }
            foreach (var c in controllers)
            {
                var serial = J.S(c, "serial");
                part(J.S(c, "name"), () =>
                {
                    NanoleafApp.Check(NanoleafApp.Call("set_4d_mode", J.O("modes", new object[] { J.O("device", serial, "mode", SyncMode(s)) }), 20000));
                    var config = One("get_sync_plus_config", "devices", J.O("device", serial), 15000);
                    if (J.A(config, "devices").Length == 0)
                        throw new InvalidOperationException("the TV is mirroring, but no lights are set up to follow it. Add them to the 4D's Sync+ in the Nanoleaf app.");
                    NanoleafApp.Check(NanoleafApp.Call("set_sync_plus_device_enabled", J.O("settings", new object[] { J.O("device", serial, "enabled", true) }), 15000));
                });
                Soon(serial, "fourD", "sync");
            }
        }
        else
        {
            foreach (var c in controllers)
            {
                var serial = J.S(c, "serial");
                part(J.S(c, "name"), () =>
                {
                    Usable(serial);
                    NanoleafApp.Check(NanoleafApp.Call("set_sync_plus_device_enabled", J.O("settings", new object[] { J.O("device", serial, "enabled", false) }), 15000));
                    NanoleafApp.Check(NanoleafApp.Call("set_4d_mode", J.O("modes", new object[] { J.O("device", serial, "mode", "off") }), 20000));
                });
                Soon(serial, "fourD", "sync");
            }
            // The lights back as they were: their scene when it is one stored on the light, otherwise their colour, then on or off.
            var looks = J.Get(s, "before.lights") as Dictionary<string, object>;
            if (looks != null)
                foreach (var kv in looks)
                {
                    var d = appDevices.FirstOrDefault(x => J.S(x, "serial") == kv.Key);
                    if (d == null || !Controllable(d)) continue;
                    part(J.S(d, "name"), () => PutBack(kv.Key, kv.Value));
                }
            s.Remove("before");
            SaveSync(s);
        }
        Refresh();
        return failed.Count == 0 ? null : J.O("failed", failed.ToArray());
    }

    void PutBack(string serial, object f)
    {
        var scene = J.S(f, "scene");
        var mode = J.S(f, "colorMode");
        // Thread lights leave the mode out. Showing a colour they say 6535 K, the top of the range, so less than that is a white.
        double kelvin = J.N(f, "colourTemperature"), hue = J.N(f, "hue"), saturation = J.N(f, "saturation");
        if (mode == "") mode = scene != "" ? "effect" : kelvin > 0 && kelvin < 6500 ? "ct" : kelvin + hue + saturation > 0 ? "hs" : "";
        if (J.B(f, "power"))
        {
            if (mode == "effect" && scene != "" && !scene.StartsWith("*"))
                NanoleafApp.Check(NanoleafApp.Call("play_scene", J.O("scenes", new object[] { J.O("device", serial, "name", scene) }), 15000));
            else if (mode == "ct")
                NanoleafApp.Check(NanoleafApp.Call("set_light_state", J.O("states", new object[] { J.O("device", serial, "power", true, "colourTemperature", J.N(f, "colourTemperature")) }), 15000));
            else if (mode == "hs")
                NanoleafApp.Check(NanoleafApp.Call("set_light_state", J.O("states", new object[] { J.O("device", serial, "power", true, "hue", J.N(f, "hue"), "saturation", J.N(f, "saturation")) }), 15000));
        }
        NanoleafApp.Check(NanoleafApp.Call("set_light_state", J.O("states", new object[] { J.O("device", serial, "power", J.B(f, "power"), "brightness", J.N(f, "brightness")) }), 15000));
    }

    // The TV mirror's mode, used the next time it starts.
    void TvMode(object a)
    {
        if (!fourDModes.Contains(J.S(a, "mode"))) throw new ArgumentException("That is not a 4D mode.");
        var s = SyncSettings();
        s["mode"] = J.S(a, "mode");
        SaveSync(s);
        // A TV mirror already running changes mode now (the owner tapped it); one that is off uses it next time.
        var failed = new List<string>();
        foreach (var c in TvControllers())
        {
            var now = J.S(ExtraValue(c, "fourD"), "mode");
            if (now == "" || now == "off") continue;
            var serial = J.S(c, "serial");
            try
            {
                NanoleafApp.Check(NanoleafApp.Call("set_4d_mode", J.O("modes", new object[] { J.O("device", serial, "mode", J.S(a, "mode")) }), 20000));
                var was = ExtraValue(c, "fourD");
                lock (extras) ExtraOf(serial).Got["fourD"] = J.O("mode", J.S(a, "mode"), "rhythm", J.B(was, "rhythm"));
            }
            catch (Exception e) { failed.Add(J.S(c, "name") + ": " + e.Message.Replace("Nanoleaf app: ", "")); }
            tvAt = DateTime.MinValue; // read back on the next round
        }
        Refresh();
        if (failed.Count > 0) throw new InvalidOperationException(string.Join(". ", failed));
    }

    // ---------- Everything else Nanoleaf Desktop offers: layouts, scene making, power, circadian, 4D and Sync+ ----------
    // Each light is asked on its own in the background, like its state, so one that does not answer never holds up the rest.
    // What a light reports it lacks is hidden from the panel; Nanoleaf Desktop's own refusal says so ("does not support").

    class NanoleafClosed : InvalidOperationException { public NanoleafClosed() : base("Open Nanoleaf Desktop on this PC first.") { } }

    class Extra
    {
        public string Key = "";              // model and firmware: a change reads everything again
        public readonly Dictionary<string, object> Got = new Dictionary<string, object>();   // feature -> last answer
        public readonly Dictionary<string, string> Lacks = new Dictionary<string, string>(); // feature -> why it is not offered
        public readonly Dictionary<string, DateTime> At = new Dictionary<string, DateTime>(); // feature -> when to ask again
        public bool Busy;
        public DateTime PauseUntil;          // not answering: left alone until then
        public string Problem = "";
    }
    readonly Dictionary<string, Extra> extras = new Dictionary<string, Extra>();
    object[] playlists = new object[0];
    DateTime playlistsAt;
    int asking; // lights being asked right now: Nanoleaf Desktop slows down for everything when asked about many at once

    // Seconds between asks. Layout and scene options rarely change; power, 4D and Sync+ can change any time.
    static readonly string[] features = { "layout", "caps", "fourD", "camera", "sync", "circadian", "power" };
    static readonly Dictionary<string, int> every = new Dictionary<string, int> { { "layout", 21600 }, { "caps", 21600 }, { "fourD", 20 }, { "camera", 60 }, { "sync", 30 }, { "circadian", 120 }, { "power", 30 } };

    Extra ExtraOf(string serial)
    {
        lock (extras)
        {
            Extra x;
            if (!extras.TryGetValue(serial, out x)) extras[serial] = x = new Extra();
            return x;
        }
    }

    // Features due to be asked again; the camera and Sync+ only on a light that has 4D.
    IEnumerable<string> Due(Extra x)
    {
        var now = DateTime.Now;
        foreach (var f in features)
        {
            DateTime at;
            if (x.At.TryGetValue(f, out at) && now < at) continue;
            if ((f == "camera" || f == "sync") && !x.Got.ContainsKey("fourD")) continue;
            yield return f;
        }
    }

    // A light known not to answer (its state read waited a minute for nothing) is not asked for anything else either.
    bool Unanswering(string serial)
    {
        lock (appLights) { AppLight l; return appLights.TryGetValue(serial, out l) && l.Answered && l.Problem == "Not answering"; }
    }

    // One device's answer from a tool that takes a list of devices.
    static object One(string tool, string list, object entry, int timeout = 75000)
    {
        var r = NanoleafApp.Call(tool, J.O(list, new object[] { entry }), timeout);
        if (r == null) throw new NanoleafClosed();
        var s = r.FirstOrDefault();
        if (s == null) throw new InvalidOperationException("No answer.");
        if (!J.B(s, "ok")) throw new InvalidOperationException(J.S(s, "error"));
        return J.Get(s, "data") ?? J.O();
    }

    static object Ask(string feature, string serial)
    {
        var me = J.O("device", serial);
        switch (feature)
        {
            case "layout": return One("get_layout", "devices", me);
            case "caps":
                var raw = NanoleafApp.Raw("get_scene_capabilities", J.O("devices", new object[] { me }), 75000);
                if (raw == null) throw new NanoleafClosed();
                var mine = J.A(raw, "devices").FirstOrDefault();
                if (mine == null || !J.B(mine, "ok")) throw new InvalidOperationException(mine == null ? "No answer." : J.S(mine, "error"));
                return J.Get(mine, "data");
            case "power": return One("get_power_draw", "devices", me);
            case "circadian": 
                try { return One("get_circadian_lighting_config", "devices", me); }
                catch (InvalidOperationException e)
                {
                    // Supported, but never set up: shown with its switch off and the timing to fill in.
                    if (e is NanoleafClosed || !e.Message.Contains("no circadian lighting settings stored")) throw;
                    return J.O("config", null, "fixtures", new object[0]);
                }
            case "fourD": return J.O("mode", J.S(One("get_4d_mode", "devices", me), "mode"), "rhythm", J.B(One("get_4d_rhythm", "devices", me), "enabled"));
            case "camera": return One("get_4d_camera_parameters", "devices", me);
            case "sync": return One("get_sync_plus_config", "devices", me);
        }
        throw new ArgumentException(feature);
    }

    // Nanoleaf Desktop's words for "this light can't do that", as opposed to "this light did not answer".
    static bool Lacking(string why)
    {
        var s = why.ToLowerInvariant();
        return s.Contains("not support") || s.Contains("only supported") || s.Contains("only the nanoleaf") || s.Contains("firmware") || s.Contains("cannot display")
            || s.Contains("not available") || s.Contains("this device model");
    }

    void AskExtras(object d, Extra x)
    {
        var serial = J.S(d, "serial");
        bool changed = false;
        try
        {
            var key = J.S(d, "model") + "/" + J.S(d, "firmware");
            lock (extras) if (x.Key != key) { x.Key = key; x.Got.Clear(); x.Lacks.Clear(); x.At.Clear(); changed = true; }
            if (Unanswering(serial)) { lock (extras) x.PauseUntil = DateTime.Now.AddMinutes(2); return; }
            List<string> due;
            lock (extras) due = Due(x).ToList();
            foreach (var f in due)
            {
                object got;
                try { got = Ask(f, serial); }
                catch (NanoleafClosed) { throw; }
                catch (System.Net.WebException) { lock (extras) { x.Problem = "Not answering"; x.PauseUntil = DateTime.Now.AddMinutes(2); } changed = true; break; }
                catch (InvalidOperationException e)
                {
                    var why = e.Message.Replace("Nanoleaf app: ", "");
                    lock (extras)
                    {
                        if (Lacking(why))
                        {
                            // Asked again in an hour, in case the light was updated meanwhile.
                            changed |= !x.Lacks.ContainsKey(f) || x.Got.ContainsKey(f);
                            x.Lacks[f] = why; x.Got.Remove(f); x.At[f] = DateTime.Now.AddHours(1);
                            continue;
                        }
                        changed |= x.Problem != why;
                        x.Problem = why; x.PauseUntil = DateTime.Now.AddMinutes(2);
                    }
                    break;
                }
                lock (extras)
                {
                    object was;
                    changed |= !x.Got.TryGetValue(f, out was) || J.Text(was) != J.Text(got) || x.Problem != "";
                    x.Got[f] = got; x.Lacks.Remove(f); x.Problem = "";
                    x.At[f] = DateTime.Now.AddSeconds(every[f]);
                }
            }
        }
        catch (NanoleafClosed) { }
        catch (Exception e) { Log.Write("nanoleaf extras: " + e.Message); lock (extras) x.PauseUntil = DateTime.Now.AddMinutes(2); }
        finally { lock (extras) { x.Busy = false; asking--; } }
        if (changed) Refresh();
    }

    void ReadPlaylists()
    {
        try
        {
            var r = NanoleafApp.Call("get_playlists", J.O(), 20000);
            if (r == null) return;
            var next = r.Select(p => (object)J.O("uuid", J.S(p, "uuid"), "name", J.S(p, "name"), "type", (int)J.N(p, "type"), "count", J.A(p, "effectNames").Length)).ToArray();
            if (J.Text(next) != J.Text(playlists)) { playlists = next; Refresh(); }
        }
        // Nanoleaf Desktop can be slow while every light is asked at start-up: try again in half a minute.
        catch (Exception e) { Log.Write("nanoleaf playlists: " + e.Message); playlistsAt = DateTime.Now.AddMinutes(-4.5); }
    }

    // Every id the panel may use for this light: its own, its room's, the Wi-Fi pairing's and the USB lightstrip's.
    List<string> IdsOf(object d)
    {
        var serial = J.S(d, "serial");
        var ids = new List<string> { "nl:" + serial, AppGroup(Placed(d)) };
        foreach (var s in Saved.Where(s => J.S(s, "serial") == serial)) { ids.Add(J.S(s, "id")); ids.Add(RoomId(s)); }
        if (IsStrip(d)) ids.Add(Usb);
        ids.AddRange(GroupsNow().Where(g => Grouped(J.S(g, "id"), d)).Select(g => J.S(g, "id")));
        return ids.Distinct().ToList();
    }

    // What the panel needs to draw each light's extra controls. Big answers (layouts, scene options) come on request.
    object[] ExtrasState()
    {
        return appDevices.Select(d =>
        {
            var serial = J.S(d, "serial");
            var x = ExtraOf(serial);
            // A light that stopped answering shows none of its last readings, so nothing stale is counted or tapped.
            var gone = Unanswering(serial);
            bool windowOnly = IsUi(d), off;
            lock (appLights) { AppLight l; off = appLights.TryGetValue(serial, out l) && l.Fixture != null && l.Problem == "" && !J.B(l.Fixture, "power"); }
            lock (extras)
            {
                gone |= DateTime.Now < x.PauseUntil;
                Func<string, object> got = f => { object v; return !gone && x.Got.TryGetValue(f, out v) ? v : null; };
                var layout = got("layout");
                var geometry = J.S(layout, "geometry");
                var circadian = got("circadian");
                var power = got("power");
                // Nanoleaf's estimate is a fixed figure for the model, so a light that is off counts as nothing.
                var estimated = J.S(power, "source") != "measured";
                var watts = estimated && off ? 0 : Math.Round(J.N(power, "powerDraw_W"), 1);
                // Lights Nanoleaf Desktop refuses (old firmware) or cannot reach get no controls here.
                string refused;
                var controllable = !gone && !windowOnly && !(x.Lacks.TryGetValue("caps", out refused) && refused.Contains("firmware"));
                var fixtures = J.A(d, "fixtures").Select(f =>
                {
                    var c = J.A(circadian, "fixtures").FirstOrDefault(cf => (int)J.N(cf, "id") == (int)J.N(f, "id"));
                    return (object)J.O("id", (int)J.N(f, "id"), "name", J.S(f, "name"), "circadian", circadian == null ? null : (object)(c != null && J.B(c, "enabled")));
                }).ToArray();
                var sync = got("sync");
                return (object)J.O("serial", serial, "name", J.S(d, "name"), "room", J.S(Placed(d), "room"), "model", J.S(d, "model"), "ids", IdsOf(d).ToArray(),
                    "geometry", geometry, "parts", geometry == "panels" ? J.A(layout, "panels").Length : geometry == "zones" ? (int)J.N(layout, "zoneCount") : 0,
                    "paint", J.B(layout, "supportsStaticScenes"), "shape", Shape(layout),
                    "make", J.A(got("caps"), "motions").Length > 0, "palette", (int)J.N(got("caps"), "maxPaletteSize"),
                    "fixtures", fixtures, "circadian", circadian != null, "circadianConfig", J.Get(circadian, "config"),
                    "power", power == null ? null : J.O("watts", watts, "estimated", estimated), "controllable", controllable,
                    "fourD", got("fourD"), "camera", got("camera"),
                    "sync", sync == null ? null : J.A(sync, "devices").Select(r => (object)J.O("id", J.S(r, "deviceId"), "model", J.S(r, "modelNumber"), "enabled", J.B(r, "enabled"),
                        "name", SyncName(d, r))).ToArray(),
                    "problem", DateTime.Now < x.PauseUntil ? x.Problem : "");
            }
        }).ToArray();
    }

    // The layout, small enough to send with every update: each panel as [id, x, y, rotation, shape], or a strip's zone count.
    static object Shape(object layout)
    {
        switch (J.S(layout, "geometry"))
        {
            case "panels":
                return J.O("side", J.N(layout, "sideLength"), "bounds", J.Get(layout, "bounds"),
                    "panels", J.A(layout, "panels").Select(p => (object)new object[] { (int)J.N(p, "id"), J.N(p, "x"), J.N(p, "y"), J.N(p, "orientation"), J.S(p, "shape") }).ToArray());
            case "zones": return J.O("zones", (int)J.N(layout, "zoneCount"));
        }
        return null;
    }

    // A Sync+ receiver only gives its model and address; it is named after the one light of that model in the controller's room.
    string SyncName(object controller, object receiver)
    {
        var same = appDevices.Where(d => J.S(d, "room") == J.S(controller, "room") && J.S(d, "model") == J.S(receiver, "modelNumber")).ToArray();
        return same.Length == 1 ? J.S(same[0], "name") : J.S(receiver, "modelNumber") == "" ? "Light" : J.S(receiver, "modelNumber");
    }

    // Power readings for the PC readings list: the total and each light. Nanoleaf only measures light panels; the rest are its estimates.
    object[] PowerState(object[] state)
    {
        var known = state.Where(e => J.Get(e, "power") != null).ToArray();
        if (known.Length == 0) return new object[0];
        var each = known.Select(e => (object)J.O("id", "nl:power:" + J.S(e, "serial"), "name", J.S(e, "name") + " power" + (J.B(e, "power.estimated") ? " (estimated)" : ""),
            "value", J.N(e, "power.watts"), "unit", "W", "max", 50, "estimated", J.B(e, "power.estimated")));
        var total = Math.Round(known.Sum(e => J.N(e, "power.watts")), 1);
        var guessed = known.Any(e => J.B(e, "power.estimated"));
        return new object[] { J.O("id", "nl:power", "name", "Nanoleaf power" + (guessed ? " (estimated)" : ""), "value", total, "unit", "W", "max", known.Length * 25, "estimated", guessed) }
            .Concat(each).ToArray();
    }

    // Lights in Nanoleaf Desktop that an id names: one light, a room, or all of them.
    object[] DevicesFor(string id)
    {
        return appDevices.Where(d => id == "" || IdsOf(d).Contains(id)).ToArray();
    }

    object DeviceOf(string serial)
    {
        var d = appDevices.FirstOrDefault(x => J.S(x, "serial") == serial);
        if (d == null) throw new InvalidOperationException(appRunning ? "That light is not in Nanoleaf Desktop." : "Open Nanoleaf Desktop on this PC first.");
        return d;
    }

    // Changes go only to lights that answer: a light that does not answer would hold the change up for a minute.
    bool Answers(object d)
    {
        var serial = J.S(d, "serial");
        if (Unanswering(serial)) return false;
        lock (extras) { Extra x; return !(extras.TryGetValue(serial, out x) && DateTime.Now < x.PauseUntil); }
    }

    // Answers, and Nanoleaf Desktop takes its commands (not refused for old firmware, not only switchable through its window).
    bool Controllable(object d)
    {
        if (!Answers(d) || IsUi(d)) return false;
        var x = ExtraOf(J.S(d, "serial"));
        lock (extras) { string why; return !(x.Lacks.TryGetValue("caps", out why) && why.Contains("firmware")); }
    }

    object Usable(string serial)
    {
        var d = DeviceOf(serial);
        if (!Answers(d)) throw new InvalidOperationException(J.S(d, "name") + " is not answering, so nothing was sent to it.");
        if (!Controllable(d)) throw new InvalidOperationException(J.S(d, "name") + ": Nanoleaf Desktop can't control this light (its firmware is too old). Use the Nanoleaf app.");
        return d;
    }

    // Per-device results: throws when every device failed; otherwise names the ones that did.
    object Outcome(object[] results)
    {
        NanoleafApp.Check(results);
        var failed = results.Where(r => !J.B(r, "ok")).Select(r =>
        {
            var d = appDevices.FirstOrDefault(x => J.S(x, "serial") == J.S(r, "device"));
            return (object)((d == null ? "A light" : J.S(d, "name")) + ": " + J.S(r, "error"));
        }).ToArray();
        return failed.Length == 0 ? null : J.O("failed", failed);
    }

    // Ask a feature again soon, so the panel shows the change.
    void Soon(string serial, params string[] which)
    {
        var x = ExtraOf(serial);
        lock (extras) foreach (var f in which) x.At[f] = DateTime.Now.AddSeconds(1);
    }

    // Scenes made on this panel: only these can be renamed or deleted here.
    static readonly string madeFile = Path.Combine(Store.Dir, "nanoleaf-scenes.json");
    readonly object madeGate = new object();
    List<object> Made()
    {
        lock (madeGate)
            try { return ((J.Parse(File.Exists(madeFile) ? File.ReadAllText(madeFile) : "") as object[]) ?? new object[0]).ToList(); }
            catch (Exception) { return new List<object>(); }
    }
    void SetMade(IEnumerable<object> list) { lock (madeGate) File.WriteAllText(madeFile, J.Text(list.ToArray())); }
    bool IsMade(string serial, string name) { return Made().Any(m => J.S(m, "serial") == serial && J.S(m, "name") == name); }

    static object Hsv(string hex)
    {
        hex = (hex ?? "").TrimStart('#');
        int n;
        if (hex.Length != 6 || !int.TryParse(hex, System.Globalization.NumberStyles.HexNumber, null, out n)) throw new ArgumentException("That is not a colour.");
        var c = System.Drawing.Color.FromArgb(n >> 16, (n >> 8) & 255, n & 255);
        int top = Math.Max(c.R, Math.Max(c.G, c.B)), low = Math.Min(c.R, Math.Min(c.G, c.B));
        return J.O("h", Math.Round(c.GetHue()), "s", top == 0 ? 0 : Math.Round(100.0 * (top - low) / top), "v", Math.Round(100.0 * top / 255));
    }

    object DoExtra(string action, object a)
    {
        var serial = J.S(a, "serial");
        switch (action)
        {
            // Layout, scene options, circadian ramp and the scenes stored on one light, for the scene maker and paint mode.
            case "nlInfo":
            {
                var d = Usable(serial);
                var x = ExtraOf(serial);
                Func<string, object> fresh = f =>
                {
                    lock (extras) { object v; if (x.Got.TryGetValue(f, out v)) return v; if (x.Lacks.ContainsKey(f)) return null; }
                    try { var v = Ask(f, serial); lock (extras) { x.Got[f] = v; x.At[f] = DateTime.Now.AddSeconds(every[f]); } return v; }
                    catch (InvalidOperationException e) { if (!Lacking(e.Message)) throw; return null; }
                };
                var stored = One("list_scenes", "devices", J.O("device", serial), 15000);
                return J.O("name", J.S(d, "name"), "layout", fresh("layout"), "caps", fresh("caps"),
                    "scenes", J.A(stored, "effects").Select(e => J.S(e, "name")).Where(n => n != "").ToArray(),
                    "made", Made().Where(m => J.S(m, "serial") == serial).Select(m => J.S(m, "name")).ToArray());
            }
            // Motions and palette size every chosen light shares.
            case "sceneCaps":
            {
                var chosen = DevicesFor(J.S(a, "id")).Where(Controllable).ToArray();
                if (chosen.Length == 0) throw new InvalidOperationException("None of those lights is answering in Nanoleaf Desktop.");
                var raw = NanoleafApp.Raw("get_scene_capabilities", J.O("devices", chosen.Select(d => (object)J.O("device", J.S(d, "serial"))).ToArray()), 20000);
                if (raw == null) throw new NanoleafClosed();
                var ok = J.A(raw, "devices").Where(r => J.B(r, "ok") && J.A(r, "data.motions").Length > 0).Select(r => J.S(r, "device")).ToArray();
                if (ok.Length == 0) throw new InvalidOperationException("Those lights can't make scenes here.");
                return J.O("serials", ok, "names", chosen.Where(d => ok.Contains(J.S(d, "serial"))).Select(d => (object)J.S(d, "name")).ToArray(),
                    "caps", ok.Length == 1 ? J.Get(J.A(raw, "devices").First(r => J.S(r, "device") == ok[0]), "data") : J.Get(raw, "common"));
            }
            case "preview":
            case "saveScene":
            {
                var scenes = J.A(a, "scenes");
                if (scenes.Length == 0) throw new ArgumentException("Nothing to show.");
                foreach (var s in scenes) Usable(J.S(s, "device"));
                if (action == "preview")
                    return Outcome(NanoleafApp.Call("display_scene", J.O("scenes", scenes), 20000));
                // Never overwrite a scene this panel did not make.
                foreach (var s in scenes)
                {
                    var name = J.S(s, "effect.name").Trim();
                    if (name == "") throw new ArgumentException("Give the scene a name.");
                    var stored = One("list_scenes", "devices", J.O("device", J.S(s, "device")), 15000);
                    if (J.A(stored, "effects").Any(e => J.S(e, "name") == name) && !IsMade(J.S(s, "device"), name))
                        throw new InvalidOperationException(J.S(DeviceOf(J.S(s, "device")), "name") + " already has a scene called " + name + ". Pick another name.");
                }
                var results = NanoleafApp.Call("save_scene", J.O("scenes", scenes), 20000);
                var outcome = Outcome(results);
                var saved = results.Where(r => J.B(r, "ok")).Select(r => J.S(r, "device")).ToList();
                SetMade(Made().Concat(scenes.Where(s => saved.Contains(J.S(s, "device"))).Select(s => (object)J.O("serial", J.S(s, "device"), "name", J.S(s, "effect.name").Trim())))
                    .GroupBy(m => J.S(m, "serial") + "\n" + J.S(m, "name")).Select(g => g.First()));
                return outcome;
            }
            case "renameScene":
            case "deleteScene":
            {
                Usable(serial);
                var name = J.S(a, "name");
                if (!IsMade(serial, name)) throw new InvalidOperationException("Only scenes made on this panel can be changed here.");
                if (action == "deleteScene")
                {
                    NanoleafApp.Check(NanoleafApp.Call("delete_scene", J.O("scenes", new object[] { J.O("device", serial, "name", name) }), 15000));
                    SetMade(Made().Where(m => !(J.S(m, "serial") == serial && J.S(m, "name") == name)));
                    return null;
                }
                var to = J.S(a, "newName").Trim();
                if (to == "") throw new ArgumentException("Give the scene a name.");
                NanoleafApp.Check(NanoleafApp.Call("rename_scene", J.O("scenes", new object[] { J.O("device", serial, "name", name, "newName", to) }), 15000));
                SetMade(Made().Select(m => J.S(m, "serial") == serial && J.S(m, "name") == name ? J.O("serial", serial, "name", to) : m));
                return null;
            }
            case "playlists": ReadPlaylists(); return playlists;
            case "playlist":
            {
                // Only light panels play playlists; other lights are skipped.
                var chosen = DevicesFor(J.S(a, "id")).Where(Controllable).Where(d => { var g = J.S(ExtraValue(d, "layout"), "geometry"); return g == "panels"; }).ToArray();
                if (chosen.Length == 0) throw new InvalidOperationException("None of those lights can play a playlist right now.");
                return Outcome(NanoleafApp.Call("play_playlist", J.O("devices", chosen.Select(d => (object)J.S(d, "serial")).ToArray(), "uuid", J.S(a, "uuid")), 20000));
            }
            case "identify":
            {
                var chosen = (serial != "" ? new[] { Usable(serial) } : DevicesFor(J.S(a, "id")).Where(Controllable).ToArray());
                if (chosen.Length == 0) throw new InvalidOperationException("None of those lights is answering in Nanoleaf Desktop.");
                return Outcome(NanoleafApp.Call("identify_device", J.O("targets", chosen.Select(d => (object)J.O("device", J.S(d, "serial"))).ToArray()), 15000));
            }
            // A colour for a few seconds, then each light goes back to what it was showing by itself.
            case "flash":
            {
                var colour = Hsv(J.S(a, "color"));
                var seconds = (int)Math.Max(1, Math.Min(3600, J.N(a, "seconds") == 0 ? 3 : J.N(a, "seconds")));
                var colours = J.S(a, "style") == "hold" ? new object[] { colour } : new object[] { colour, J.O("h", 0, "s", 0, "v", 0) };
                var chosen = DevicesFor(J.S(a, "id")).Where(Controllable).Where(d => J.A(d, "fixtures").Length == 0 || J.B(d, "scenes")).ToArray();
                if (chosen.Length == 0) { if (J.S(a, "id") == "") return null; throw new InvalidOperationException("None of those lights is answering in Nanoleaf Desktop."); }
                return Outcome(NanoleafApp.Call("show_temporary_colour", J.O("requests", chosen.Select(d => (object)J.O("device", J.S(d, "serial"), "colours", colours, "seconds", seconds,
                    "secondsPerColour", Math.Max(0.1, J.N(a, "every") == 0 ? 0.5 : J.N(a, "every")))).ToArray()), 20000));
            }
            case "circadian":
            {
                Usable(serial);
                var entry = J.O("device", serial, "enabled", J.B(a, "value"));
                if (J.Get(a, "fixture") != null) entry["fixtureIds"] = new object[] { (int)J.N(a, "fixture") };
                NanoleafApp.Check(NanoleafApp.Call("set_circadian_lighting", J.O("settings", new object[] { entry }), 15000));
                Soon(serial, "circadian");
                return null;
            }
            case "circadianConfig":
            {
                Usable(serial);
                var c = J.Get(a, "config") as Dictionary<string, object>;
                if (c == null) throw new ArgumentException("No settings.");
                // The light refuses a ramp until it knows the time.
                var offset = (long)TimeZoneInfo.Local.GetUtcOffset(DateTime.Now).TotalSeconds;
                NanoleafApp.Check(NanoleafApp.Call("set_device_time", J.O("times", new object[] { J.O("device", serial, "timezoneOffsetSeconds", offset) }), 15000));
                var config = new Dictionary<string, object>();
                foreach (var k in new[] { "daylightTargetK", "eveningTargetK", "morningTargetK", "riseRampMinutes", "fallRampMinutes", "morningRampMinutes", "sunriseOffsetMinutes", "sunsetOffsetMinutes", "riseTimeOfDayMinutes", "fallTimeOfDayMinutes" })
                    if (c.ContainsKey(k) && c[k] != null) config[k] = (int)J.N(c, k);
                var r = NanoleafApp.Call("set_circadian_lighting_config", J.O("settings", new object[] { J.O("device", serial, "config", config) }), 15000);
                NanoleafApp.Check(r);
                Soon(serial, "circadian");
                var clamped = J.Get(r, "0.data") as Dictionary<string, object>;
                return clamped != null && clamped.Count > 0 ? J.O("clamped", clamped) : null;
            }
            case "fourD":
                Usable(serial);
                NanoleafApp.Check(NanoleafApp.Call("set_4d_mode", J.O("modes", new object[] { J.O("device", serial, "mode", J.S(a, "mode")) }), 20000));
                Soon(serial, "fourD");
                return null;
            case "rhythm":
                Usable(serial);
                NanoleafApp.Check(NanoleafApp.Call("set_4d_rhythm", J.O("settings", new object[] { J.O("device", serial, "enabled", J.B(a, "value")) }), 15000));
                Soon(serial, "fourD");
                return null;
            case "camera":
            {
                Usable(serial);
                if (J.B(a, "reset")) NanoleafApp.Check(NanoleafApp.Call("reset_4d_camera_parameters", J.O("devices", new object[] { J.O("device", serial) }), 15000));
                else
                {
                    var entry = J.O("device", serial);
                    if (J.S(a, "preset") != "") entry["preset"] = J.S(a, "preset");
                    else entry["parameters"] = J.Get(a, "parameters") ?? J.O();
                    NanoleafApp.Check(NanoleafApp.Call("set_4d_camera_parameters", J.O("settings", new object[] { entry }), 15000));
                }
                Soon(serial, "camera");
                return null;
            }
            case "syncPlus":
            {
                Usable(serial);
                var entry = J.O("device", serial, "enabled", J.B(a, "value"));
                if (J.S(a, "receiver") != "") entry["deviceIds"] = new object[] { J.S(a, "receiver") };
                NanoleafApp.Check(NanoleafApp.Call("set_sync_plus_device_enabled", J.O("settings", new object[] { entry }), 15000));
                Soon(serial, "sync");
                return null;
            }
        }
        return null;
    }

    object ExtraValue(object d, string feature)
    {
        var x = ExtraOf(J.S(d, "serial"));
        lock (extras) { object v; return x.Got.TryGetValue(feature, out v) ? v : null; }
    }

    static readonly HashSet<string> extraActions = new HashSet<string> { "nlInfo", "sceneCaps", "preview", "saveScene", "renameScene", "deleteScene", "playlists", "playlist", "identify", "flash",
        "circadian", "circadianConfig", "fourD", "rhythm", "camera", "syncPlus" };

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
        var skip = coveredIds;
        var chosen = Saved.Where(s => J.S(s, "id") == id || (id == "" || RoomId(s) == id || SameRoom(id, LampRoom(s)) || Grouped(id, s)) && !skip.Contains(J.S(s, "id"))).ToArray();
        var failed = chosen.Select(d => Task.Run(() =>
        {
            try { lamp(d); return ""; }
            catch (System.Net.WebException) { return J.S(d, "name"); }
            catch (HttpFail) { return J.S(d, "name"); } // it answered with an error: the other lights still change
        })).ToArray().Select(t => t.Result).Where(n => n != "").ToArray();
        if (!StripByDesk() && (id == "" || id == Usb || SameRoom(id, J.S(StripDevice(), "room")) || Grouped(id, J.O("id", Usb)))) usb();
        if (id != "" && chosen.Length > 0 && failed.Length == chosen.Length) throw new InvalidOperationException(string.Join(", ", failed) + " did not answer.");
    }

    Dictionary<string, string> Unpaired()
    {
        var found = Mdns.Find("_nanoleafapi._tcp.local");
        foreach (var o in Lan.Open(Lan.Hosts(), Port)) if (!found.ContainsKey(o.Key)) found[o.Key] = o.Key;
        return found.Where(f => !Saved.Any(s => J.S(s, "ip") == f.Key && !refusing.Contains(J.S(s, "id")))).ToDictionary(f => f.Key, f => f.Value);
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
        // Paired again: it keeps its place on every tile, its name and its room.
        var before = Saved.FirstOrDefault(s => J.S(s, "ip") == ip);
        if (before != null) foreach (var k in new[] { "id", "name", "room" }) fresh[k] = J.S(before, k);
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

    bool Meant(object lamp, string id) { return id == "" || J.S(lamp, "id") == id || RoomId(lamp) == id || SameRoom(id, LampRoom(lamp)) || Grouped(id, lamp); }

    static object AskScene(object lamp, object what) { return J.Parse(Web.Send("PUT", Base(lamp) + "effects", J.Text(J.O("write", what)), "application/json", null, 5000)); }

    // Scenes on the other Wi-Fi lights that these could play too. Not ones painted panel by panel, which only fit their own
    // light, and not ones that follow music, which need that light's microphone.
    object[] SharedScenes(string id)
    {
        return Saved.Where(d => !Meant(d, id) && !refusing.Contains(J.S(d, "id"))).Select(d => Task.Run(() =>
        {
            try
            {
                return J.A(AskScene(d, J.O("command", "requestAll")), "animations")
                    .Where(x => J.S(x, "animName") != "" && !painted.Contains(J.S(x, "animType")) && J.S(x, "pluginType") != "rhythm")
                    .Select(x => (object)J.O("from", J.S(d, "id"), "light", J.S(d, "name"), "name", J.S(x, "animName"))).ToArray();
            }
            catch (Exception) { return new object[0]; } // that light is off or has none
        })).ToArray().SelectMany(t => t.Result).GroupBy(x => J.S(x, "name")).Select(g => g.First()).ToArray();
    }

    // Shown, not saved: the lights play it until something else is chosen, and keep nothing.
    void PlayShared(string id, string from, string name)
    {
        var source = Saved.FirstOrDefault(d => J.S(d, "id") == from);
        if (source == null) throw new InvalidOperationException("The light that scene is on is no longer here.");
        var scene = AskScene(source, J.O("command", "request", "animName", name)) as Dictionary<string, object>;
        if (scene == null || J.S(scene, "animType") == "") throw new InvalidOperationException("That scene is no longer on " + J.S(source, "name") + ".");
        scene["command"] = "display";
        var refused = new System.Collections.Concurrent.ConcurrentBag<string>();
        Each(id, d =>
        {
            try { State(d, J.O("on", J.O("value", true))); AskScene(d, scene); }
            catch (HttpFail f) { Log.Write("lights: a shared scene was refused, HTTP " + f.Status); refused.Add(J.S(d, "name")); }
        }, () => { });
        Tint(AppChosen(id), Tints(scene), 0);
        if (refused.Count > 0) throw new InvalidOperationException("Can't play this scene: " + string.Join(", ", refused.OrderBy(n => n)) + ".");
    }

    // A scene on one light, or on a room or every light: those that have it play their own, the rest take it from one that does.
    void PlayScene(string id, string name)
    {
        bool group = !id.StartsWith("nl:") && !Saved.Any(s => J.S(s, "id") == id);
        var lack = new System.Collections.Concurrent.ConcurrentBag<object>();
        object source = null;
        Each(id, d =>
        {
            if (group && !J.A(J.Parse(Web.Send("GET", Base(d), null, "application/json", null, 4000)), "effects.effectsList").Contains(name)) { lack.Add(d); return; }
            Web.Send("PUT", Base(d) + "effects", J.Text(J.O("select", name)));
            source = d;
        }, () => { });
        bool must = id != "" && source == null;
        var able = AppChosen(id).Where(d => J.B(d, "scenes") && (!ByThread(d) || StoredScenes(d).Any(s => J.S(s, "name") == name))).ToArray();
        var without = AppChosen(id).Except(able).ToList();
        able = SetThread(able, must, (d, link) => link.Scene((int)J.N(StoredScenes(d).First(s => J.S(s, "name") == name), "id")), d => J.O("power", true, "scene", name));
        var players = Reachable(able);
        if (players.Length > 0)
        {
            var played = NanoleafApp.Call("play_scene", J.O("scenes", players.Select(d => J.O("device", J.S(d, "serial"), "name", name)).ToArray()));
            if (must) NanoleafApp.Check(played);
            without.AddRange(players.Where(d => !(played ?? new object[0]).Any(r => J.B(r, "ok") && J.S(r, "device") == J.S(d, "serial"))));
        }
        // shortcut: only a Wi-Fi light can say what is in its scene, so one that only Thread lights have is not passed on.
        if (!group || source == null || lack.IsEmpty && without.Count == 0) return;
        var scene = AskScene(source, J.O("command", "request", "animName", name)) as Dictionary<string, object>;
        if (scene == null) return;
        var tints = Tints(scene);
        bool moves = !painted.Contains(J.S(scene, "animType")) && J.S(scene, "pluginType") != "rhythm";
        scene["command"] = "display";
        var lamps = lack.OrderBy(d => J.S(d, "name")).ToArray();
        Task.WaitAll(lamps.Select((d, i) => Task.Run(() =>
        {
            try
            {
                State(d, J.O("on", J.O("value", true)));
                if (moves) try { AskScene(d, scene); return; } catch (HttpFail) { } // it can't play it: its colours then
                if (tints.Length > 0) State(d, J.O("hue", J.O("value", tints[i % tints.Length][0]), "sat", J.O("value", tints[i % tints.Length][1])));
            }
            catch (Exception e) { Log.Write("lights: a scene's colours did not reach a light: " + e.Message); }
        })).ToArray());
        Tint(without.ToArray(), tints, lamps.Length);
    }

    static readonly string[] painted = { "static", "custom", "solid", "extControl" };

    // The colours in a scene, as hue and saturation; dark ones only when there is nothing else.
    static int[][] Tints(object scene)
    {
        var all = J.A(scene, "palette");
        var bright = all.Where(c => J.N(c, "brightness") >= 20).ToArray();
        return (bright.Length > 0 ? bright : all).Select(c => new[] { (int)J.N(c, "hue"), (int)J.N(c, "saturation") }).GroupBy(c => c[0] + "," + c[1]).Select(g => g.First()).ToArray();
    }

    // Thread and Desktop lights can't be handed a moving scene, so each holds one of its colours, the next light the next one.
    void Tint(object[] lights, int[][] tints, int from)
    {
        if (tints.Length == 0) return;
        Task.WaitAll(Reachable(lights).Select((d, i) => Task.Run(() =>
        {
            var c = tints[(from + i) % tints.Length];
            try { AppSet("nl:" + J.S(d, "serial"), x => J.O("power", true, "hue", c[0], "saturation", c[1]), false); }
            catch (Exception e) { Log.Write("lights: a scene's colours did not reach a light: " + e.Message); }
        })).ToArray());
    }

    static void State(object d, object state) { Web.Send("PUT", Base(d) + "state", J.Text(state)); }

    // byItself: the panel says nobody tapped (a switch going back after a while). Steps nobody tapped are known by themselves.
    public override object Do(string action, object a)
    {
        try { return DoIt(action, a); }
        finally { if (!OnlyAsks(action)) lock (held) held.Clear(); }
    }
    object DoIt(string action, object a)
    {
        if (!ActionService.Untapped && !J.B(a, "byItself")) return Change(action, a, true);
        var id = J.S(a, "id");
        var left = WindowOnly(action, id);
        if (left.Length == 0) return Change(action, a, false);
        Log.Write("lights: nobody tapped, so left alone as they need Nanoleaf Desktop's window: " + left.Length);
        // Nothing else is meant: some actions would call that an error, and the other steps should still run.
        var others = id == "" || AppChosen(id).Length > left.Length || Saved.Any(s => Meant(s, id));
        if (others) Change(action, a, false);
        return J.O("skipped", left.Select(d => (object)J.S(d, "name")).ToArray());
    }

    object Change(string action, object a, bool tapped)
    {
        var id = J.S(a, "id"); // empty means every light
        // A button made while the strip was reached the other way still means the same strip.
        if (id == Usb && StripByDesk()) id = "nl:" + J.S(StripDevice(), "serial");
        else if (id.StartsWith("nl:") && StripByUsb && id == "nl:" + J.S(StripDevice(), "serial")) id = Usb;
        if (id.StartsWith("group:") && !GroupsNow().Any(g => J.S(g, "id") == id)) throw new ArgumentException("That group of lights has been deleted.");
        if (lookActions.Contains(action)) { var said = LooksDo(action, a); Refresh(); return said; }
        if (extraActions.Contains(action))
        {
            var answer = DoExtra(action, a);
            Refresh();
            return answer;
        }
        if (action.StartsWith("account")) return AccountDo(action, a);
        switch (action)
        {
            case "power":
                var on = J.B(a, "value");
                Each(id, d => State(d, J.O("on", J.O("value", on))), () => Strip(0x07, (byte)(on ? 1 : 0)));
                AppSet(id, d => J.O("power", on), tapped);
                return null;
            case "brightness":
                var level = Math.Max(0, Math.Min(100, J.N(a, "value")));
                Each(id, d => State(d, level < 1 ? J.O("on", J.O("value", false)) : J.O("on", J.O("value", true), "brightness", J.O("value", (int)level))), () =>
                {
                    Strip(0x07, (byte)(level < 1 ? 0 : 1));
                    if (level >= 1) Strip(0x09, (byte)Math.Round(level * 2.55));
                });
                AppSet(id, d => level < 1 ? J.O("power", false) : J.O("power", true, "brightness", (int)level), tapped);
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
                    : J.O("power", true, "hue", (int)tint.GetHue(), "saturation", most == 0 ? 0 : 100 * (most - least) / most), tapped);
                return null;
            case "effects":
                var lamp1 = id == "" ? null : Saved.FirstOrDefault(s => Meant(s, id));
                if (lamp1 == null)
                {
                    var first = Reachable(AppChosen(id)).FirstOrDefault(d => J.B(d, "scenes"));
                    if (first == null) return new object[0];
                    if (ByThread(first))
                    {
                        string playing;
                        lock (appLights) playing = J.S(LightOf(J.S(first, "serial")).Fixture, "scene");
                        return StoredScenes(first).Select(s => J.O("name", J.S(s, "name"), "active", J.S(s, "name") == playing)).ToArray();
                    }
                    var stored = NanoleafApp.Call("list_scenes", J.O("devices", new object[] { J.O("device", J.S(first, "serial")) }), 15000);
                    NanoleafApp.Check(stored);
                    return J.A(stored[0], "data.effects").Select(e => J.O("name", J.S(e, "name"), "active", false)).ToArray();
                }
                var now = J.Parse(Web.Send("GET", Base(lamp1), null, "application/json", null, 4000));
                return J.A(now, "effects.effectsList").Select(e => J.O("name", e, "active", J.S(now, "effects.select") == (string)e)).ToArray();
            case "sharedScenes": return SharedScenes(id);
            case "sharedScene": PlayShared(id, J.S(a, "from"), J.S(a, "name")); return null;
            case "effect":
                PlayScene(id, J.S(a, "name"));
                return null;
            case "mirror":
                if (!WhenOpen("pc", J.B(a, "value"), () => { Mirror(true, J.S(a, "mode")); return null; })) Mirror(J.B(a, "value"), J.S(a, "mode"));
                return null;
            case "screenSync":
                var which = J.S(a, "which") == "" ? "pc" : J.S(a, "which");
                return WhenOpen(which, J.B(a, "value"), () => ScreenSync(which, true)) ? null : ScreenSync(which, J.B(a, "value"));
            case "tvMode": TvMode(a); return null;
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
            case "room": MoveRoom(id, J.S(a, "name")); Refresh(); return null;
            case "follow": FollowSwitch(id, a); Refresh(); return null;
            case "pairAll":
                pairUntil = DateTime.UtcNow.AddMinutes(10);
                if (Interlocked.Exchange(ref pairing, 1) == 0)
                    new Thread(() => { try { PairAll(); } catch (Exception e) { Log.Write("pairing lights: " + e.Message); } finally { waiting = new string[0]; pairing = 0; } }) { IsBackground = true, Name = "pair-lights" }.Start();
                return null;
            case "stopPairing": pairUntil = DateTime.MinValue; return null;
            case "remove":
                foreach (var s in Saved.Where(s => J.S(s, "id") == id)) NanoleafAccount.Remove(J.S(s, "serial"));
                Save(Saved.Where(s => J.S(s, "id") != id)); return null;
        }
        return base.Do(action, a);
    }
}
