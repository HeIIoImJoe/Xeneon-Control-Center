using System;
using System.Collections.Generic;
using System.IO;
using System.Linq;
using System.Net;
using System.Net.Security;
using System.Net.Sockets;
using System.Security.Authentication;
using System.Text;
using System.Threading;

// ---------- Bambu Lab printers ----------
// Printers announce themselves on the home network (UDP 2021). Each one added with its LAN access code is watched
// over the printer's own local MQTT connection (TLS, port 8883, user "bblp"), which also takes print controls.
// No Bambu account or cloud is involved.

class BambuService : Service
{
    public static BambuService Instance;
    readonly object gate = new object();
    readonly Dictionary<string, Dictionary<string, object>> found = new Dictionary<string, Dictionary<string, object>>();
    readonly Dictionary<string, BambuPrinter> printers = new Dictionary<string, BambuPrinter>();
    List<object> saved; // { serial, ip, code, name, model }, stored encrypted because of the access codes

    public BambuService() : base("bambu", 1000)
    {
        Instance = this;
        if (Discovery) new Thread(Listen) { IsBackground = true, Name = "bambu discovery" }.Start();
    }

    // Pop-ups work whatever page is up: when a printer whose tile has one switched on starts, stops, finishes or has
    // trouble, the panel is told once, from the report that came anyway. Nothing is read in between.
    volatile bool news;
    public override bool AlwaysOn { get { return news; } }
    int popsRev = -1;
    HashSet<string> pops = new HashSet<string>(); // printers with a pop-up on; "" is the first printer
    Dictionary<string, double> cools = new Dictionary<string, double>(); // printers whose tile tells when the plate has cooled: to what
    HashSet<string> lows = new HashSet<string>(); // printers whose tile tells of a spool running low

    // Under gate: what the layout's printer tiles ask for, worked out again when it changes.
    void ReadPops()
    {
        if (popsRev == Store.Revision) return;
        popsRev = Store.Revision;
        var tiles = TransportService.LayoutItems().Where(t => J.S(t, "type").StartsWith("bambu")).ToArray();
        cools = new Dictionary<string, double>();
        foreach (var t in tiles.Where(t => J.B(t, "popCool")))
        {
            double at; if (!double.TryParse(J.S(t, "coolAt"), System.Globalization.NumberStyles.Float, System.Globalization.CultureInfo.InvariantCulture, out at) || at < 15 || at > 60) at = 30;
            double had; cools[J.S(t, "serial")] = cools.TryGetValue(J.S(t, "serial"), out had) ? Math.Max(had, at) : at;
        }
        lows = new HashSet<string>(tiles.Where(t => J.B(t, "popLow")).Select(t => J.S(t, "serial")));
        pops = new HashSet<string>(tiles.Where(t => J.B(t, "popDone") || J.B(t, "popFailed") || J.B(t, "popAttention")).Select(t => J.S(t, "serial")).Concat(cools.Keys).Concat(lows));
        // A rule for when a print starts or ends (happens.js), for one printer or any.
        foreach (var r in J.A(Store.Config, "rules").Where(r => J.B(r, "on") && J.S(r, "event").StartsWith("bambu:")))
            if (J.S(r, "only") != "") pops.Add(J.S(r, "only")); else foreach (var s in Saved) pops.Add(J.S(s, "serial"));
    }
    bool First(string serial) { return Saved.Count > 0 && J.S(Saved[0], "serial") == serial; }

    // Off in the tests: listening for printers uses the real network, and makes Windows Firewall ask about a new program.
    internal static bool Discovery = true;

    // What a printer watches for on top of its state: how cool its plate should get (0: nobody asks), and spools running low.
    internal void Watches(string serial, out double cool, out bool low)
    {
        lock (gate)
        {
            ReadPops();
            double a, b = 0;
            if (!cools.TryGetValue(serial, out a)) a = 0;
            if (First(serial)) cools.TryGetValue("", out b);
            cool = Math.Max(a, b);
            low = lows.Contains(serial) || (lows.Contains("") && First(serial));
        }
    }

    internal void Changed(string serial)
    {
        lock (gate)
        {
            ReadPops();
            if (!pops.Contains(serial) && !(pops.Contains("") && First(serial))) return;
        }
        news = true;
        Refresh();
    }

    // Printers announce themselves anyway; asking is for the Connections page and for a printer that has gone quiet.
    bool Searching() { lock (gate) return Shown || printers.Values.Any(p => p.Status != "online"); }

    List<object> Saved
    {
        get
        {
            if (saved == null) saved = ((J.Parse(Store.Secret("bambu")) as object[]) ?? new object[0]).ToList();
            return saved;
        }
    }

    void Save() { Store.SetSecret("bambu", J.Text(Saved)); }

    // Printers send "NOTIFY" announcements every few seconds; asking with M-SEARCH speeds the first one up.
    void Listen()
    {
        while (true)
        {
            try
            {
                using (var u = new UdpClient())
                {
                    u.Client.SetSocketOption(SocketOptionLevel.Socket, SocketOptionName.ReuseAddress, true);
                    u.Client.Bind(new IPEndPoint(IPAddress.Any, 2021));
                    u.EnableBroadcast = true;
                    u.Client.ReceiveTimeout = 5000;
                    var ask = Encoding.ASCII.GetBytes("M-SEARCH * HTTP/1.1\r\nHOST: 239.255.255.250:1990\r\nMAN: \"ssdp:discover\"\r\nMX: 1\r\nST: urn:bambulab-com:device:3dprinter:1\r\n\r\n");
                    var askedAt = DateTime.MinValue;
                    while (true)
                    {
                        if ((DateTime.UtcNow - askedAt).TotalSeconds > 60 && Server.Active && Searching())
                        {
                            askedAt = DateTime.UtcNow;
                            try { u.Send(ask, ask.Length, new IPEndPoint(IPAddress.Parse("239.255.255.250"), 1990)); } catch (SocketException) { }
                            try { u.Send(ask, ask.Length, new IPEndPoint(IPAddress.Broadcast, 2021)); } catch (SocketException) { }
                        }
                        var from = new IPEndPoint(IPAddress.Any, 0);
                        byte[] b;
                        try { b = u.Receive(ref from); } catch (SocketException) { continue; }
                        Heard(Encoding.UTF8.GetString(b), from.Address.ToString());
                    }
                }
            }
            catch (Exception e) { Log.Write("bambu discovery: " + e.Message); Thread.Sleep(30000); }
        }
    }

    void Heard(string text, string from)
    {
        if (!text.Contains("bambulab")) return;
        var head = new Dictionary<string, string>(StringComparer.OrdinalIgnoreCase);
        foreach (var line in text.Split('\n'))
        {
            int colon = line.IndexOf(':');
            if (colon > 0) head[line.Substring(0, colon).Trim()] = line.Substring(colon + 1).Trim();
        }
        string serial, ip, model, name, mode;
        if (!head.TryGetValue("USN", out serial) || serial == "") return;
        if (!head.TryGetValue("Location", out ip) || ip == "") ip = from;
        head.TryGetValue("DevModel.bambu.com", out model);
        head.TryGetValue("DevName.bambu.com", out name);
        head.TryGetValue("DevConnect.bambu.com", out mode);
        lock (gate)
        {
            found[serial] = J.O("serial", serial, "ip", ip, "model", BambuPrinter.ModelName(model), "name", name ?? "", "mode", mode ?? "", "seen", DateTime.UtcNow);
            // A printer that moved to another address is followed there.
            var mine = Saved.FirstOrDefault(s => J.S(s, "serial") == serial);
            // Anything on the network can send this, so the address is only saved once the printer there has proved itself (Proved).
            BambuPrinter p;
            if (mine != null && J.S(mine, "ip") != ip && printers.TryGetValue(serial, out p)) p.Move(ip);
        }
    }

    // The printer at this address showed its own certificate and took the access code: remember both.
    internal void Proved(BambuPrinter printer, string ip, string cert)
    {
        lock (gate)
        {
            BambuPrinter now;
            if (!printers.TryGetValue(printer.Serial, out now) || now != printer) return; // removed, or added again, meanwhile
            var mine = Saved.FirstOrDefault(s => J.S(s, "serial") == printer.Serial) as Dictionary<string, object>;
            if (mine == null || (J.S(mine, "ip") == ip && J.S(mine, "cert") == cert)) return;
            mine["ip"] = ip;
            mine["cert"] = cert;
            Save();
        }
    }

    // Starts a connection for every saved printer that has none yet.
    void Ensure()
    {
        foreach (var s in Saved)
        {
            var serial = J.S(s, "serial");
            if (printers.ContainsKey(serial)) continue;
            var p = printers[serial] = new BambuPrinter(serial, J.S(s, "ip"), J.S(s, "code"), J.S(s, "cert"));
            new Thread(p.Run) { IsBackground = true, Name = "bambu " + serial }.Start();
        }
    }

    protected override object Read()
    {
        news = false; // before reading, so news that comes meanwhile is read again
        lock (gate)
        {
            Ensure();
            var list = Saved.Select(s =>
            {
                var d = printers[J.S(s, "serial")].Describe();
                d["name"] = J.S(s, "name");
                d["model"] = J.S(s, "model");
                return (object)d;
            }).ToArray();
            var fresh = found.Values.Where(f => (DateTime.UtcNow - (DateTime)f["seen"]).TotalMinutes < 3 && !Saved.Any(s => J.S(s, "serial") == (string)f["serial"]))
                .Select(f => (object)J.O("serial", f["serial"], "ip", f["ip"], "model", f["model"], "name", f["name"], "mode", f["mode"])).ToArray();
            return J.O("printers", list, "found", fresh);
        }
    }

    // The printer's camera address for the camera relay, or null with the reason it cannot be shown.
    public string CameraFor(string serial, out string why)
    {
        BambuPrinter p;
        lock (gate) printers.TryGetValue(serial, out p);
        why = p == null ? "This printer was removed" : p.Status != "online" ? "The printer is not connected" : "";
        if (p == null || p.Status != "online") return null;
        var url = p.CameraUrl;
        if (url == null) why = p.HasCamera ? "Turn on LAN Only Liveview on the printer (Settings, Network)" : "This printer's camera cannot be shared on the network";
        return url;
    }

    BambuPrinter Pick(object a)
    {
        var serial = J.S(a, "serial");
        lock (gate)
        {
            Ensure();
            BambuPrinter p;
            if (serial == "" && printers.Count > 0) serial = J.S(Saved[0], "serial");
            if (!printers.TryGetValue(serial, out p)) throw new ArgumentException("Add your printer in Connections first.");
            return p;
        }
    }

    public override object Do(string action, object a)
    {
        switch (action)
        {
            case "add":
            {
                var serial = J.S(a, "serial").Trim().ToUpperInvariant();
                var code = J.S(a, "code").Trim();
                var ip = J.S(a, "ip").Trim();
                Dictionary<string, object> seen;
                lock (gate) found.TryGetValue(serial, out seen);
                if (ip == "" && seen != null) ip = (string)seen["ip"];
                if (serial == "") throw new ArgumentException("Type the printer's serial number. It is on the printer's screen under Settings, Device.");
                if (ip == "") throw new ArgumentException("Type the printer's IP address. It is on the printer's screen under Settings, Network.");
                if (code == "") throw new ArgumentException("Type the access code from the printer's screen.");
                var cert = BambuPrinter.Check(ip, serial, code); // says what is wrong before anything is saved
                lock (gate)
                {
                    Saved.RemoveAll(s => J.S(s, "serial") == serial);
                    var name = J.S(a, "name").Trim();
                    if (name == "") name = seen != null && (string)seen["name"] != "" ? (string)seen["name"] : "Printer " + (Saved.Count + 1);
                    Saved.Add(J.O("serial", serial, "ip", ip, "code", code, "cert", cert, "name", name, "model", seen != null ? seen["model"] : ""));
                    Save();
                    BambuPrinter old;
                    if (printers.TryGetValue(serial, out old)) { old.Stop(); printers.Remove(serial); }
                    Ensure();
                }
                Log.Write("bambu: added printer at " + ip);
                Refresh();
                return null;
            }
            case "remove":
            case "rename":
            {
                var serial = J.S(a, "serial");
                lock (gate)
                {
                    if (action == "remove")
                    {
                        Saved.RemoveAll(s => J.S(s, "serial") == serial);
                        BambuPrinter p;
                        if (printers.TryGetValue(serial, out p)) { p.Stop(); printers.Remove(serial); }
                    }
                    else
                    {
                        var mine = Saved.FirstOrDefault(s => J.S(s, "serial") == serial) as Dictionary<string, object>;
                        if (mine != null) mine["name"] = J.S(a, "name").Trim();
                    }
                    Save();
                }
                Refresh();
                return null;
            }
            case "pause":
            case "resume":
            case "stop":
                Pick(a).Command("print", J.O("command", action, "param", ""));
                break;
            case "speed":
            {
                var level = (int)J.N(a, "value");
                if (level < 1 || level > 4) throw new ArgumentException("Speed is 1 (silent) to 4 (ludicrous).");
                Pick(a).Command("print", J.O("command", "print_speed", "param", level.ToString()));
                break;
            }
            case "light":
            {
                var p = Pick(a);
                bool on = J.Get(a, "on") is bool ? J.B(a, "on") : !p.LightOn;
                foreach (var node in p.LightNodes)
                    p.Command("system", J.O("command", "ledctrl", "led_node", node, "led_mode", on ? "on" : "off", "led_on_time", 500, "led_off_time", 500, "loop_times", 0, "interval_time", 0));
                break;
            }
            case "refresh": Pick(a).PushAll(); break;
            case "report": return Pick(a).Report(); // the printer's whole report, for working out what a new model sends
            default: return base.Do(action, a);
        }
        Refresh();
        return null;
    }
}

class BambuPrinter
{
    public readonly string Serial;
    volatile string ip, home; // home: where it last proved to be this printer
    readonly string code;
    string cert; // its own certificate's fingerprint; "" until the first connection
    readonly object gate = new object(), writing = new object();
    Dictionary<string, object> state = new Dictionary<string, object>(); // the printer's "print" report, kept whole
    readonly Dictionary<string, object> replies = new Dictionary<string, object>();
    volatile string status = "connecting", problem = "";
    volatile bool stopped;
    string told; // the state, stage and error the service last heard of
    TcpClient tcp;
    Stream stream;
    int sequence;
    DateTime activeAt = DateTime.UtcNow, dataAt;

    public BambuPrinter(string serial, string ip, string code, string cert) { Serial = serial; this.ip = home = ip; this.code = code; this.cert = cert; }

    // Model codes the printers announce.
    public static string ModelName(string code)
    {
        switch ((code ?? "").ToUpperInvariant())
        {
            case "BL-P001": return "X1 Carbon";
            case "BL-P002": return "X1";
            case "C13": return "X1E";
            case "C11": return "P1P";
            case "C12": return "P1S";
            case "N7": return "P2S";
            case "N1": return "A1 mini";
            case "N2S": return "A1";
            case "O1D": return "H2D";
            case "O1S": return "H2S";
            case "N6": return "X2D";
            default: return code ?? "";
        }
    }

    // An announcement gave another address. A working connection is kept; otherwise that address is tried next.
    public void Move(string to) { if (status != "online") ip = to; }
    public void Stop() { stopped = true; Drop(); }

    void Drop()
    {
        var t = tcp;
        if (t != null) try { t.Close(); } catch { }
    }

    // ---------- The connection ----------

    public void Run()
    {
        while (!stopped)
        {
            if (Server.Active) activeAt = DateTime.UtcNow;
            // Only stay connected while a dashboard is open: printers allow few connections at once.
            if ((DateTime.UtcNow - activeAt).TotalSeconds > 90) { status = "sleeping"; Thread.Sleep(1000); continue; }
            int wait = 10000;
            try { Session(); }
            catch (BambuStranger e)
            {
                if (problem != e.Message) Log.Write("bambu " + ip + ": another device answered, so the access code was not sent");
                status = "refused"; problem = e.Message; ip = home;
            }
            catch (BambuRefused e) { status = "refused"; problem = e.Message; wait = 60000; }
            catch (Exception e)
            {
                if (stopped) return;
                if ((DateTime.UtcNow - activeAt).TotalSeconds > 90) continue; // closed because nobody is watching
                status = "offline";
                var text = e is SocketException || e is IOException || e is TimeoutException || e is AuthenticationException ? "Cannot reach the printer at " + ip + ". Check it is on and on the same network." : e.Message;
                if (text != problem) Log.Write("bambu " + ip + ": " + e.Message);
                problem = text;
                ip = home; // an announced address that did not answer is not kept
            }
            finally { stream = null; tcp = null; }
            for (int i = 0; i < wait / 250 && !stopped && status != "connecting"; i++) Thread.Sleep(250);
        }
    }

    // known: the fingerprint this printer had before, or "" the first time. Checked before anything is sent.
    static Stream Open(string ip, string serial, string known, out TcpClient tcp, out string seen)
    {
        tcp = new TcpClient { NoDelay = true };
        var connecting = tcp.ConnectAsync(ip, 8883);
        if (!connecting.Wait(5000)) { tcp.Close(); throw new TimeoutException("No answer from " + ip); }
        tcp.ReceiveTimeout = tcp.SendTimeout = 8000; // or something that takes the call and says nothing holds this up for good
        // Printers use their own certificate, signed by Bambu Lab rather than a public authority.
        var ssl = new SslStream(tcp.GetStream(), false, delegate { return true; });
        ssl.AuthenticateAsClient(serial, null, SslProtocols.Tls12, false);
        using (var sha = System.Security.Cryptography.SHA256.Create())
            seen = BitConverter.ToString(sha.ComputeHash(ssl.RemoteCertificate.GetRawCertData())).Replace("-", "");
        if (known != "" && seen != known)
        {
            ssl.Close(); tcp.Close();
            throw new BambuStranger("Another device answered at " + ip + ", so the access code was not sent. If you reset or replaced the printer, remove it in Connections and add it again.");
        }
        return ssl;
    }

    static void Login(Stream s, string code)
    {
        Mqtt.Write(s, 0x10, Mqtt.Join(Mqtt.Str("MQTT"), new byte[] { 4, 0xC2, 0, 60 },
            Mqtt.Str("xcc" + Guid.NewGuid().ToString("N").Substring(0, 10)), Mqtt.Str("bblp"), Mqtt.Str(code)));
        int type;
        var body = Mqtt.Read(s, out type);
        if (type >> 4 != 2 || body.Length < 2) throw new IOException("The printer answered in a way this app does not understand.");
        if (body[1] == 4 || body[1] == 5) throw new BambuRefused("The printer did not accept that access code. Check it on the printer's screen: it changes when LAN mode is turned off and on.");
        if (body[1] != 0) throw new BambuRefused("The printer refused the connection (code " + body[1] + ").");
    }

    // Used before saving a printer, so a wrong code or address is reported straight away.
    // Returns its certificate's fingerprint, to know it by from then on.
    public static string Check(string ip, string serial, string code)
    {
        TcpClient t = null;
        try
        {
            string seen;
            using (var s = Open(ip, serial, "", out t, out seen)) { s.ReadTimeout = 6000; Login(s, code); }
            return seen;
        }
        catch (BambuRefused e) { throw new InvalidOperationException(e.Message); }
        catch (Exception) { throw new InvalidOperationException("Could not reach a printer at " + ip + ". Check the address and that the printer is on."); }
        finally { if (t != null) t.Close(); }
    }

    void Session()
    {
        status = "connecting";
        TcpClient t;
        string at = ip, seen;
        var s = Open(at, Serial, cert, out t, out seen);
        tcp = t;
        using (t)
        using (s)
        {
            s.ReadTimeout = 8000;
            Login(s, code);
            cert = seen; home = at;
            BambuService.Instance.Proved(this, at, seen);
            s.ReadTimeout = 90000; // pings below keep data coming well inside this
            stream = s;
            Write(0x82, Mqtt.Join(new byte[] { 0, 1 }, Mqtt.Str("device/" + Serial + "/report"), new byte[] { 0 }));
            PushAll();
            status = "online"; problem = "";
            Log.Write("bambu " + ip + ": connected");
            DateTime pinged = DateTime.UtcNow, pushed = DateTime.UtcNow;
            using (new Timer(_ =>
            {
                try
                {
                    if (Server.Active) activeAt = DateTime.UtcNow;
                    if ((DateTime.UtcNow - activeAt).TotalSeconds > 90) { Drop(); return; }
                    if ((DateTime.UtcNow - pinged).TotalSeconds >= 30) { pinged = DateTime.UtcNow; Write(0xC0, new byte[0]); }
                    // P1 and A1 printers only send what changed, so ask for everything now and then.
                    if ((DateTime.UtcNow - pushed).TotalMinutes >= 10) { pushed = DateTime.UtcNow; PushAll(); }
                }
                catch (Exception) { Drop(); }
            }, null, 5000, 5000))
            {
                while (!stopped)
                {
                    int type;
                    var body = Mqtt.Read(s, out type);
                    if (type >> 4 != 3) continue;
                    int from = 2 + (body[0] << 8 | body[1]);
                    if (((type >> 1) & 3) > 0) from += 2;
                    Handle(Encoding.UTF8.GetString(body, from, body.Length - from));
                }
            }
        }
    }

    void Write(int type, byte[] body)
    {
        var s = stream;
        if (s == null) throw new InvalidOperationException("The printer is not connected right now.");
        lock (writing) Mqtt.Write(s, type, body);
    }

    void Publish(object message)
    {
        Write(0x30, Mqtt.Join(Mqtt.Str("device/" + Serial + "/request"), Encoding.UTF8.GetBytes(J.Text(message))));
    }

    public void PushAll() { Publish(J.O("pushing", J.O("sequence_id", "0", "command", "pushall", "version", 1, "push_target", 1))); }

    void Handle(string text)
    {
        var message = J.Parse(text) as Dictionary<string, object>;
        if (message == null) return;
        foreach (var group in message)
        {
            var body = group.Value as Dictionary<string, object>;
            if (body == null) continue;
            var command = J.S(body, "command");
            if (group.Key == "print" && command == "push_status")
            {
                string now;
                double cool; bool low;
                BambuService.Instance.Watches(Serial, out cool, out low);
                lock (gate) { Merge(state, body); dataAt = DateTime.UtcNow; now = J.S(state, "gcode_state") + "|" + J.S(state, "stg_cur") + "|" + J.S(state, "print_error") + (cool > 0 && Over() ? Bed() > cool ? "|hot" : "|cool" : "") + (low ? "|" + LowSpools() : ""); }
                if (now != told) { told = now; BambuService.Instance.Changed(Serial); }
                continue;
            }
            var id = J.S(body, "sequence_id");
            if (id == "") continue;
            lock (replies) { replies[id] = body; Monitor.PulseAll(replies); }
        }
    }

    // A spool the printer recognises by its tag. For any other, "0% left" only means that it does not know.
    static bool Tagged(object tray) { var tag = J.S(tray, "tag_uid"); return tag == "" || tag.Trim('0') != ""; }
    // Under gate. The print is over, one way or the other.
    bool Over() { var s = J.S(state, "gcode_state"); return s == "FINISH" || s == "FAILED"; }
    double Bed() { return state.ContainsKey("bed_temper") ? J.N(state, "bed_temper") : (long)J.N(state, "device.bed.info.temp") & 0xFFFF; }
    // Slots with 10% or less left, of the spools the printer can judge.
    string LowSpools()
    {
        return string.Join(",", J.A(state, "ams.ams").SelectMany(u => J.A(u, "tray").Where(t => J.S(t, "tray_type") != "" && J.Get(t, "remain") != null && Tagged(t) && J.N(t, "remain") >= 0 && J.N(t, "remain") <= 10)
            .Select(t => J.S(u, "id") + "." + J.S(t, "id"))));
    }

    // Reports often carry only what changed: fold them into what is known. Lists of things with ids merge by id.
    static void Merge(Dictionary<string, object> into, Dictionary<string, object> from)
    {
        foreach (var kv in from)
        {
            object had;
            into.TryGetValue(kv.Key, out had);
            var a = had as Dictionary<string, object>;
            var b = kv.Value as Dictionary<string, object>;
            if (a != null && b != null) { Merge(a, b); continue; }
            var la = had as object[];
            var lb = kv.Value as object[];
            Func<object, bool> hasId = x => x is Dictionary<string, object> && ((Dictionary<string, object>)x).ContainsKey("id");
            if (la != null && lb != null && lb.Length > 0 && lb.All(hasId) && la.All(hasId))
            {
                var list = la.ToList();
                foreach (Dictionary<string, object> item in lb)
                {
                    var same = list.FirstOrDefault(x => J.S(x, "id") == J.S(item, "id")) as Dictionary<string, object>;
                    if (same != null) Merge(same, item); else list.Add(item);
                }
                into[kv.Key] = list.ToArray();
                continue;
            }
            into[kv.Key] = kv.Value;
        }
    }

    // Sends a control and waits briefly for the printer's answer; a refusal comes back as an error.
    public void Command(string group, Dictionary<string, object> body)
    {
        var id = Interlocked.Increment(ref sequence).ToString();
        body["sequence_id"] = id;
        Publish(J.O(group, body));
        object reply;
        var until = DateTime.UtcNow.AddSeconds(5);
        lock (replies)
        {
            while (!replies.TryGetValue(id, out reply))
            {
                var left = (int)(until - DateTime.UtcNow).TotalMilliseconds;
                if (left <= 0 || !Monitor.Wait(replies, left)) break;
            }
            replies.Remove(id);
        }
        if (reply == null) return; // some printers do not answer every control; the next report shows what happened
        var result = J.S(reply, "result").ToLowerInvariant();
        if (result == "fail" || result == "failed" || result == "error")
        {
            var reason = J.S(reply, "reason");
            throw new InvalidOperationException("The printer refused" + (reason != "" && reason != "0" ? " (" + reason + ")" : "") +
                ". Newer printer software only takes controls from other apps with LAN only mode and Developer mode turned on in the printer's network settings.");
        }
    }

    // ---------- What the dashboard sees ----------

    public object Report() { lock (gate) return J.Parse(J.Text(state)); }
    public string Status { get { return status; } }
    public bool HasCamera { get { lock (gate) return J.S(state, "ipcam.ipcam_dev") == "1"; } }

    public string CameraUrl
    {
        get
        {
            string url;
            lock (gate) url = J.S(state, "ipcam.rtsp_url");
            if (!url.StartsWith("rtsp", StringComparison.OrdinalIgnoreCase)) return null;
            // The stream wants the same user and access code as everything else.
            var at = url.IndexOf("://") + 3;
            return url.Substring(0, at) + "bblp:" + Uri.EscapeDataString(code) + "@" + url.Substring(at);
        }
    }

    public IEnumerable<string> LightNodes
    {
        get
        {
            List<string> nodes;
            lock (gate) nodes = J.A(state, "lights_report").Select(l => J.S(l, "node")).Where(n => n.StartsWith("chamber_light")).ToList();
            return nodes.Count > 0 ? nodes : new List<string> { "chamber_light" };
        }
    }

    public bool LightOn
    {
        get { lock (gate) return J.A(state, "lights_report").Any(l => J.S(l, "node").StartsWith("chamber_light") && J.S(l, "mode") == "on"); }
    }

    static object Temp(double current, double target) { return J.O("now", Math.Round(current), "target", Math.Round(target)); }
    // Newer printers pack a reading into one number: the current value below, the target above.
    static object Packed(object o, string path) { var v = (long)J.N(o, path); return Temp(v & 0xFFFF, (v >> 16) & 0xFFFF); }
    static int FanPercent(object o, string key) { return (int)Math.Round(J.N(o, key) / 15 * 10) * 10; }

    public Dictionary<string, object> Describe()
    {
        var d = J.O("serial", Serial, "ip", ip, "status", status, "problem", problem);
        lock (gate)
        {
            var p = state;
            if (!p.ContainsKey("gcode_state")) return d;
            d["state"] = J.S(p, "gcode_state").ToLowerInvariant();
            if (status != "online") d["heard"] = Math.Round((dataAt - new DateTime(1970, 1, 1)).TotalMilliseconds); // what follows is from then
            d["percent"] = J.N(p, "mc_percent");
            d["remaining"] = J.N(p, "mc_remaining_time"); // minutes
            d["layer"] = J.N(p, "layer_num");
            d["layers"] = J.N(p, "total_layer_num");
            var job = J.S(p, "subtask_name");
            if (job == "") job = Path.GetFileNameWithoutExtension(J.S(p, "gcode_file"));
            d["job"] = job.Replace(".gcode", "").Replace(".3mf", "");
            d["stage"] = J.Get(p, "stg_cur") == null ? -1 : J.N(p, "stg_cur");
            d["speed"] = J.N(p, "spd_lvl");
            d["speedPercent"] = J.N(p, "spd_mag");

            var extruders = J.A(p, "device.extruder.info");
            d["nozzles"] = extruders.Length > 0
                ? extruders.OrderBy(e => J.N(e, "id")).Select(e => Packed(e, "temp")).ToArray()
                : new[] { Temp(J.N(p, "nozzle_temper"), J.N(p, "nozzle_target_temper")) };
            d["bed"] = p.ContainsKey("bed_temper") ? Temp(J.N(p, "bed_temper"), J.N(p, "bed_target_temper")) : J.Get(p, "device.bed.info.temp") != null ? Packed(p, "device.bed.info.temp") : null;
            d["chamber"] = p.ContainsKey("chamber_temper") ? Temp(J.N(p, "chamber_temper"), 0) : J.Get(p, "device.ctc.info.temp") != null ? Packed(p, "device.ctc.info.temp") : null;
            d["fans"] = J.O("part", FanPercent(p, "cooling_fan_speed"), "aux", FanPercent(p, "big_fan1_speed"), "chamber", FanPercent(p, "big_fan2_speed"));
            d["light"] = J.A(p, "lights_report").Any(l => J.S(l, "node").StartsWith("chamber_light") && J.S(l, "mode") == "on");
            d["hasLight"] = J.A(p, "lights_report").Any(l => J.S(l, "node").StartsWith("chamber_light"));
            d["wifi"] = J.S(p, "wifi_signal");
            d["camera"] = J.S(p, "ipcam.rtsp_url").StartsWith("rtsp", StringComparison.OrdinalIgnoreCase);
            // Has a camera, but its stream over the network is switched off on the printer.
            d["cameraOff"] = !(bool)d["camera"] && J.S(p, "ipcam.rtsp_url") == "disable" && J.S(p, "ipcam.ipcam_dev") == "1";

            var error = (long)J.N(p, "print_error");
            d["error"] = error == 0 ? "" : ((error >> 16) & 0xFFFF).ToString("X4") + "-" + (error & 0xFFFF).ToString("X4");
            d["alerts"] = J.A(p, "hms").Select(x =>
            {
                long attr = (long)J.N(x, "attr"), c = (long)J.N(x, "code");
                return (object)string.Format("{0:X4}-{1:X4}-{2:X4}-{3:X4}", (attr >> 16) & 0xFFFF, attr & 0xFFFF, (c >> 16) & 0xFFFF, c & 0xFFFF);
            }).ToArray();

            // Filament: every AMS slot, then the spool on the back.
            var now = J.S(p, "ams.tray_now");
            var spools = new List<object>();
            foreach (var unit in J.A(p, "ams.ams"))
            {
                var u = (int)J.N(unit, "id");
                foreach (var tray in J.A(unit, "tray"))
                {
                    var slot = (int)J.N(tray, "id");
                    var type = J.S(tray, "tray_type");
                    spools.Add(J.O("unit", u + 1, "slot", slot + 1, "type", type, "name", J.S(tray, "tray_sub_brands"), "color", Color(J.S(tray, "tray_color")),
                        "remain", J.Get(tray, "remain") == null ? -1 : J.N(tray, "remain"), "active", now == (u * 4 + slot).ToString(), "empty", type == "", "tagged", Tagged(tray)));
                }
            }
            var spool = J.Get(p, "vt_tray") as Dictionary<string, object>;
            if (spool != null && J.S(spool, "tray_type") != "")
                spools.Add(J.O("unit", 0, "slot", 0, "type", J.S(spool, "tray_type"), "name", J.S(spool, "tray_sub_brands"), "color", Color(J.S(spool, "tray_color")), "remain", -1, "active", now == "254", "empty", false));
            d["spools"] = spools.ToArray();
            d["humidity"] = J.A(p, "ams.ams").Select(unit => (object)J.N(unit, "humidity")).ToArray();
        }
        return d;
    }

    // "FF6A13FF" (RGBA) to "#ff6a13".
    static string Color(string rgba) { return rgba.Length >= 6 ? "#" + rgba.Substring(0, 6).ToLowerInvariant() : ""; }
}

class BambuRefused : Exception { public BambuRefused(string m) : base(m) { } }
class BambuStranger : Exception { public BambuStranger(string m) : base(m) { } } // not the printer that was added

// ---------- Just enough MQTT 3.1.1 for one subscription ----------

static class Mqtt
{
    public static byte[] Str(string s)
    {
        var b = Encoding.UTF8.GetBytes(s);
        return Join(new[] { (byte)(b.Length >> 8), (byte)b.Length }, b);
    }

    public static byte[] Join(params byte[][] parts) { return parts.SelectMany(p => p).ToArray(); }

    public static void Write(Stream s, int type, byte[] body)
    {
        var packet = new List<byte> { (byte)type };
        int n = body.Length;
        do { byte b = (byte)(n % 128); n /= 128; if (n > 0) b |= 128; packet.Add(b); } while (n > 0);
        packet.AddRange(body);
        var bytes = packet.ToArray();
        s.Write(bytes, 0, bytes.Length);
        s.Flush();
    }

    static int Byte(Stream s)
    {
        int b = s.ReadByte();
        if (b < 0) throw new IOException("The printer closed the connection.");
        return b;
    }

    public static byte[] Read(Stream s, out int type)
    {
        type = Byte(s);
        int length = 0, scale = 1, b;
        do { b = Byte(s); length += (b & 127) * scale; scale *= 128; } while ((b & 128) != 0 && scale < 128 * 128 * 128 * 128);
        var body = new byte[length];
        for (int at = 0; at < length;)
        {
            int got = s.Read(body, at, length - at);
            if (got <= 0) throw new IOException("The printer closed the connection.");
            at += got;
        }
        return body;
    }
}
