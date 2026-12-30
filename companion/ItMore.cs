using System;
using System.Collections.Generic;
using System.Globalization;
using System.IO;
using System.Linq;
using System.Net;
using System.Net.NetworkInformation;
using System.Net.Sockets;
using System.Text.RegularExpressions;
using System.Threading.Tasks;

// ---------- More for the IT tiles: when a domain or a product's support runs out, one plain answer about a host that
// is down, and switching on another PC on this network ----------
static class ItMore
{
    // ---------- Dates ----------
    // Read: false when nobody answered, so the last known date stays up. Days: until it runs out, -1 when that is not known.
    public class Date { public bool Read = true, Warn; public int Days = -1; public string Detail; }

    static readonly object gate = new object();
    static Dictionary<string, string> registries; // "com" -> the address of its registry's public record
    static DateTime registriesRead;

    static string Registry(string ending)
    {
        lock (gate)
        {
            if (registries == null || (DateTime.UtcNow - registriesRead).TotalDays > 7)
            {
                registries = Registries(ItService.Get("https://data.iana.org/rdap/dns.json"));
                registriesRead = DateTime.UtcNow;
            }
            string url;
            return registries.TryGetValue(ending, out url) ? url : null;
        }
    }

    internal static Dictionary<string, string> Registries(string json)
    {
        var all = new Dictionary<string, string>(StringComparer.OrdinalIgnoreCase);
        foreach (var s in J.A(J.Parse(json), "services"))
        {
            var url = J.A(s, "1").OfType<string>().FirstOrDefault(x => x.StartsWith("https://"));
            if (url != null) foreach (var name in J.A(s, "0").OfType<string>()) all[name] = url.EndsWith("/") ? url : url + "/";
        }
        return all;
    }

    static string Ending(string domain) { return domain.Substring(domain.LastIndexOf('.') + 1).ToLowerInvariant(); }

    public static Date Domain(string domain)
    {
        try
        {
            var registry = Registry(Ending(domain));
            if (registry == null) return new Date { Warn = true, Detail = "The registry for ." + Ending(domain) + " does not publish this" };
            return DomainFrom(ItService.Get(registry + "domain/" + domain.ToLowerInvariant()), domain, DateTime.Now);
        }
        catch (Exception e)
        {
            return Missing(e) ? new Date { Warn = true, Detail = "The registry has no record of it. Use the domain itself, like example.com" } : new Date { Read = false, Detail = "The registry did not answer" };
        }
    }

    static bool Missing(Exception e)
    {
        var w = e as WebException;
        var res = w == null ? null : w.Response as HttpWebResponse;
        return res != null && res.StatusCode == HttpStatusCode.NotFound;
    }

    internal static Date DomainFrom(string json, string domain, DateTime now)
    {
        var at = J.A(J.Parse(json), "events").Where(x => J.S(x, "eventAction") == "expiration").Select(x => When(J.S(x, "eventDate"))).FirstOrDefault(x => x != DateTime.MinValue);
        if (at == DateTime.MinValue) return new Date { Warn = true, Detail = "The registry for ." + Ending(domain) + " does not say when a domain runs out" };
        return Until(at, now, "Runs out in ", "Ran out ", 30);
    }

    public static Date Support(string product, string version)
    {
        try { return SupportFrom(ItService.Get("https://endoflife.date/api/v1/products/" + Uri.EscapeDataString(product.ToLowerInvariant()) + "/"), version, DateTime.Now); }
        catch (Exception e)
        {
            return Missing(e) ? new Date { Warn = true, Detail = "endoflife.date has no product called " + product } : new Date { Read = false, Detail = "endoflife.date did not answer" };
        }
    }

    internal static Date SupportFrom(string json, string version, DateTime now)
    {
        var all = J.A(J.Parse(json), "result.releases");
        var one = all.FirstOrDefault(x => string.Equals(J.S(x, "name"), version, StringComparison.OrdinalIgnoreCase));
        if (one == null) return new Date { Warn = true, Detail = "No version " + version + ". It knows " + string.Join(", ", all.Take(6).Select(x => J.S(x, "name"))) };
        var at = When(J.S(one, "eolFrom"));
        if (at == DateTime.MinValue) return J.B(one, "isEol") ? new Date { Warn = true, Detail = "Support has ended" } : new Date { Detail = "Supported, with no end date announced" };
        return Until(at, now, "Support ends in ", "Support ended ", 90);
    }

    static Date Until(DateTime at, DateTime now, string before, string after, int soon)
    {
        var days = (int)Math.Floor((at - now).TotalDays);
        var day = at.ToString("d MMM yyyy", CultureInfo.InvariantCulture);
        if (at <= now) return new Date { Warn = true, Detail = after + day };
        return new Date { Warn = days < soon, Days = days, Detail = before + days + " day" + (days == 1 ? "" : "s") + " (" + day + ")" };
    }

    static DateTime When(string text)
    {
        DateTime d;
        return DateTime.TryParse(text, CultureInfo.InvariantCulture, DateTimeStyles.AdjustToUniversal | DateTimeStyles.AssumeUniversal, out d) ? d : DateTime.MinValue;
    }

    // ---------- What is wrong here? ----------
    // What was seen, never a cause: a firewall that drops ping looks just like a server that is off.
    internal class Facts
    {
        public string Host, NameError, Port = "", Check; // Port: "open", "refused", "silent" or "" when there is none to try
        public bool Address, Private, Works, Online;
        public long Ping = -1;
        public int PortNumber;
    }

    internal static string Answer(Facts f)
    {
        var said = new List<string>();
        if (f.Works) said.Add("It answers now: " + f.Check + ".");
        else
        {
            if (f.NameError != null) said.Add("The name " + f.Host + " does not resolve.");
            else
            {
                if (!f.Address) said.Add("The name resolves.");
                var ping = f.Ping >= 0 ? "It answers ping" : "It did not answer ping";
                var port = f.Port == "open" ? "port " + f.PortNumber + " is open" : f.Port == "refused" ? "port " + f.PortNumber + " refused the connection" : f.Port == "silent" ? "port " + f.PortNumber + " did not answer" : "";
                said.Add(ping + (port == "" ? "" : (f.Ping >= 0) == (f.Port == "open") ? " and " + port : ", but " + port) + ".");
                if (f.Port == "open") said.Add("The check itself says: " + f.Check + ".");
            }
        }
        if (!f.Online) said.Add(f.Private ? "This PC has no internet either." : "This PC could not reach the internet at all, so start there.");
        else if (!f.Works && !f.Private) said.Add("This PC's own internet is fine.");
        return string.Join(" ", said);
    }

    static bool PrivateAddress(IPAddress ip)
    {
        var b = ip.GetAddressBytes();
        return b.Length == 4 ? b[0] == 10 || b[0] == 127 || (b[0] == 192 && b[1] == 168) || (b[0] == 172 && b[1] >= 16 && b[1] <= 31) || (b[0] == 169 && b[1] == 254) : ip.IsIPv6LinkLocal || (b[0] & 0xfe) == 0xfc;
    }

    static string Knock(IPAddress ip, int port, int timeout)
    {
        using (var c = new TcpClient(ip.AddressFamily))
        {
            try
            {
                var go = c.BeginConnect(ip, port, null, null);
                if (!go.AsyncWaitHandle.WaitOne(timeout)) return "silent";
                c.EndConnect(go);
                return "open";
            }
            catch (SocketException e) { return e.SocketErrorCode == SocketError.ConnectionRefused ? "refused" : "silent"; }
        }
    }

    static long Ping(IPAddress ip, int timeout)
    {
        try { using (var p = new Ping()) { var r = p.Send(ip, timeout); return r.Status == IPStatus.Success ? r.RoundtripTime : -1; } }
        catch (PingException) { return -1; }
    }

    // One burst of checks at the host the person already watches. check: the monitor's own check, run once more.
    public static object Diagnose(string host, int port, Func<KeyValuePair<bool, string>> check)
    {
        var f = new Facts { Host = host, PortNumber = port };
        IPAddress ip;
        f.Address = IPAddress.TryParse(host, out ip);
        if (!f.Address)
        {
            try { ip = Dns.GetHostAddresses(host).OrderBy(x => x.AddressFamily == AddressFamily.InterNetwork ? 0 : 1).First(); }
            catch (Exception) { f.NameError = "Not found"; }
        }
        f.Private = ip != null && PrivateAddress(ip);
        var cloudflare = IPAddress.Parse("1.1.1.1");
        var work = new List<Task> { Task.Factory.StartNew(() => { f.Online = Ping(cloudflare, 2000) >= 0 || Knock(cloudflare, 443, 3000) == "open"; }),
            Task.Factory.StartNew(() => { var r = check(); f.Works = r.Key; f.Check = r.Value; }) };
        if (ip != null)
        {
            work.Add(Task.Factory.StartNew(() => { f.Ping = Ping(ip, 3000); }));
            if (port > 0) work.Add(Task.Factory.StartNew(() => { f.Port = Knock(ip, port, 4000); }));
        }
        Task.WaitAll(work.ToArray());
        var rows = new List<object>();
        Action<string, string, string> add = (level, name, detail) => rows.Add(J.O("level", level, "name", name, "detail", detail));
        add(f.Works ? "ok" : "bad", "This check", f.Check);
        if (!f.Address) add(f.NameError == null ? "ok" : "bad", "Name", f.NameError ?? "Resolves to " + ip);
        if (ip != null) add(f.Ping >= 0 ? "ok" : "warn", "Ping", f.Ping >= 0 ? "Answered in " + f.Ping + " ms" : "No answer (some servers ignore ping)");
        if (f.Port != "") add(f.Port == "open" ? "ok" : "bad", "Port " + port, f.Port == "open" ? "Open" : f.Port == "refused" ? "Refused: nothing is listening there" : "No answer");
        add(f.Online ? "ok" : "bad", "This PC's internet", f.Online ? "Working" : "1.1.1.1 did not answer");
        return J.O("answer", Answer(f), "rows", rows.ToArray());
    }

    // ---------- Wake a device ----------
    // Its network address can only be read while it is on, so it is saved then, when asked: name, address and hardware
    // address, in data\wake.json on this PC.
    static readonly string file = Path.Combine(Store.Dir, "wake.json");
    static List<object> saved;
    static object[] shown = new object[0]; // for the panel: without the hardware address

    static bool said;

    // Null while the list is there but cannot be read: nothing is saved then, so it is never written over.
    static List<object> Saved()
    {
        if (saved != null) return saved;
        try { saved = J.A(KeptFile.Read(file), "devices").ToList(); said = false; }
        catch (Exception e)
        {
            if (!said) Log.Write("wake: the list could not be read: " + e.GetType().Name);
            said = true;
            return null;
        }
        Show();
        return saved;
    }
    static object Unread() { return J.O("error", "The list of saved devices could not be read just now. Try again in a moment."); }

    static void Show() { shown = saved.Select(x => (object)J.O("name", J.S(x, "name"), "ip", J.S(x, "ip"))).ToArray(); }

    static void Keep()
    {
        Show();
        File.WriteAllText(file + ".new", J.Text(J.O("devices", saved.ToArray())));
        if (File.Exists(file)) File.Replace(file + ".new", file, null); else File.Move(file + ".new", file);
    }

    public static object[] Devices() { lock (gate) { Saved(); return shown; } }

    internal static Func<IPAddress, string> Hardware = ItNet.Hardware; // replaced in the tests
    internal static Action<byte[]> Send = Broadcast;

    public static object Remember(string host, string name)
    {
        IPAddress ip;
        if (!IPAddress.TryParse(host, out ip))
        {
            try { ip = Dns.GetHostAddresses(host).FirstOrDefault(x => x.AddressFamily == AddressFamily.InterNetwork); }
            catch (SocketException) { ip = null; }
        }
        if (ip == null || ip.AddressFamily != AddressFamily.InterNetwork || !PrivateAddress(ip)) return J.O("error", "Only devices on your own network can be woken.");
        var mac = Hardware(ip);
        if (mac == "") return J.O("error", "It did not answer. It has to be on, and on the same network as this PC, the first time.");
        lock (gate)
        {
            if (Saved() == null) return Unread();
            saved.RemoveAll(x => J.S(x, "ip") == ip.ToString());
            if (saved.Count >= 20) return J.O("error", "Twenty devices are saved already. Forget one first.");
            saved.Add(J.O("name", name == "" ? host : name.Length > 60 ? name.Substring(0, 60) : name, "ip", ip.ToString(), "mac", mac));
            Keep();
        }
        return J.O("done", true, "ip", ip.ToString());
    }

    public static object Forget(string ip) { lock (gate) { if (Saved() == null) return Unread(); saved.RemoveAll(x => J.S(x, "ip") == ip); Keep(); } return J.O("done", true); }

    public static object Wake(string ip)
    {
        string mac;
        lock (gate) { if (Saved() == null) return Unread(); mac = saved.Where(x => J.S(x, "ip") == ip).Select(x => J.S(x, "mac")).FirstOrDefault(); }
        if (mac == null) return J.O("error", "That device is not saved.");
        Send(Packet(mac));
        return J.O("done", true);
    }

    // Whether it answers yet: asked while the panel is waiting for it.
    public static object Awake(string ip)
    {
        IPAddress a;
        lock (gate) { if (Saved() == null) return Unread(); if (!saved.Any(x => J.S(x, "ip") == ip)) return J.O("error", "That device is not saved."); }
        return J.O("ms", IPAddress.TryParse(ip, out a) ? Ping(a, 1500) : -1);
    }

    // Six FF bytes, then the hardware address sixteen times.
    internal static byte[] Packet(string mac)
    {
        var m = Regex.Replace(mac, "[^0-9A-Fa-f]", "");
        if (m.Length != 12) throw new ArgumentException("Not a hardware address.");
        var one = Enumerable.Range(0, 6).Select(i => Convert.ToByte(m.Substring(i * 2, 2), 16)).ToArray();
        return Enumerable.Repeat((byte)0xFF, 6).Concat(Enumerable.Repeat(one, 16).SelectMany(x => x)).ToArray();
    }

    // Out of every adapter that is up, to its own network only.
    static void Broadcast(byte[] packet)
    {
        foreach (var n in NetworkInterface.GetAllNetworkInterfaces().Where(x => x.OperationalStatus == OperationalStatus.Up && x.NetworkInterfaceType != NetworkInterfaceType.Loopback))
            foreach (var a in n.GetIPProperties().UnicastAddresses.Where(x => x.Address.AddressFamily == AddressFamily.InterNetwork && x.IPv4Mask != null))
                try
                {
                    byte[] ip = a.Address.GetAddressBytes(), mask = a.IPv4Mask.GetAddressBytes();
                    var all = new IPAddress(ip.Select((b, i) => (byte)(b | ~mask[i])).ToArray());
                    using (var u = new UdpClient(new IPEndPoint(a.Address, 0)))
                    {
                        u.EnableBroadcast = true;
                        for (int i = 0; i < 3; i++) u.Send(packet, packet.Length, new IPEndPoint(all, 9));
                    }
                }
                catch (SocketException) { } // an adapter that cannot broadcast (a VPN)
    }

    // ---------- Patch Tuesday ----------
    // The second Tuesday of the month, or last month's while this one's is still to come.
    internal static DateTime PatchDay(DateTime now)
    {
        Func<int, int, DateTime> second = (y, m) => { var first = new DateTime(y, m, 1); return first.AddDays((DayOfWeek.Tuesday - first.DayOfWeek + 7) % 7 + 7); };
        var day = second(now.Year, now.Month);
        if (now.Date >= day) return day;
        var before = now.AddMonths(-1);
        return second(before.Year, before.Month);
    }
}
