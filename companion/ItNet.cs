using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Globalization;
using System.IO;
using System.Linq;
using System.Net;
using System.Net.NetworkInformation;
using System.Net.Security;
using System.Net.Sockets;
using System.Runtime.InteropServices;
using System.Security.Authentication;
using System.Security.Cryptography.X509Certificates;
using System.Text;
using System.Text.RegularExpressions;
using System.Threading;
using Microsoft.Win32;
using Windows.Networking.Connectivity;

// ---------- Troubleshooting tools for the IT tools tile ----------
// Each runs once, when tapped, and answers with rows the panel lists. Nothing is kept or logged: host names,
// mailboxes and passwords are used for the one test and forgotten.
static class ItNet
{
    class Report
    {
        readonly List<object> rows = new List<object>();
        public void Add(string level, string name, string detail) { rows.Add(J.O("level", level, "name", name, "detail", detail ?? "")); }
        public void Ok(string name, string detail) { Add("ok", name, detail); }
        public void Warn(string name, string detail) { Add("warn", name, detail); }
        public void Bad(string name, string detail) { Add("bad", name, detail); }
        public void Info(string name, string detail) { Add("", name, detail); }
        public object Done(string note = null) { return J.O("rows", rows.ToArray(), "note", note); }
    }

    static object Error(string text) { return J.O("error", text); }

    static bool Host(string host) { return host.Length > 0 && host.Length <= 253 && Regex.IsMatch(host, @"^[A-Za-z0-9._:\-]+$") && !host.StartsWith("-"); }

    // "https://name/path", "name:443" or "name" down to the name.
    static string Bare(string text)
    {
        text = (text ?? "").Trim();
        Uri u;
        if (text.Contains("://") && Uri.TryCreate(text, UriKind.Absolute, out u)) return u.Host;
        var slash = text.IndexOf('/');
        if (slash >= 0) text = text.Substring(0, slash);
        var at = text.LastIndexOf('@');
        if (at >= 0) text = text.Substring(at + 1);
        return text.TrimEnd('.');
    }

    public static bool Handles(string action) { return action.StartsWith("net."); }

    public static object Do(string action, object a)
    {
        var host = Bare(J.S(a, "host"));
        // "name:443" is the name; Remote Desktop keeps its port. An IPv6 address has more than one colon.
        if (J.S(a, "tool") != "rdp") host = Regex.Replace(host, @"^([^:]+):\d{1,5}$", "$1");
        try
        {
            switch (action)
            {
                case "net.connect": return Connection();
                case "net.pc": return Pc();
                case "net.wifi": return Wifi();
                case "net.trace": return Host(host) ? Trace(host) : Error("Type a host name or an IP address.");
                case "net.ports": return Host(host) ? Ports(host) : Error("Type a host name or an IP address.");
                case "net.web": return Web(J.S(a, "host").Trim());
                case "net.cert": return Host(host) ? Certificate(host) : Error("Type a host name.");
                case "net.mail": return Host(host) && host.Contains(".") ? Mail(host) : Error("Type a domain, like example.com.");
                case "net.tenant": return Host(host) && host.Contains(".") ? Tenant(host) : Error("Type a domain, like example.com.");
                case "net.find": return Find();
                case "net.wakeSave": return Host(host) ? ItMore.Remember(host, J.S(a, "name").Trim()) : Error("Type a host name or an IP address.");
                case "net.wake": return ItMore.Wake(host);
                case "net.awake": return ItMore.Awake(host);
                case "net.wakeForget": return ItMore.Forget(host);
                case "net.smtp": return Smtp(a);
                case "net.open": return Open(J.S(a, "tool"), host);
            }
        }
        catch (Exception e)
        {
            while (e.InnerException != null) e = e.InnerException;
            var socket = e as SocketException;
            return Error(socket != null && socket.SocketErrorCode == SocketError.HostNotFound ? "That name was not found." : e is TimeoutException ? "No answer in time." : e.Message);
        }
        return Error("Unknown tool.");
    }

    // ---------- This PC ----------
    static IEnumerable<NetworkInterface> Adapters()
    {
        return NetworkInterface.GetAllNetworkInterfaces().Where(n => n.OperationalStatus == OperationalStatus.Up
            && n.NetworkInterfaceType != NetworkInterfaceType.Loopback && n.NetworkInterfaceType != NetworkInterfaceType.Tunnel);
    }

    static UnicastIPAddressInformation V4(NetworkInterface n) { return n.GetIPProperties().UnicastAddresses.FirstOrDefault(x => x.Address.AddressFamily == AddressFamily.InterNetwork); }

    static long Ping1(string target, int timeout)
    {
        try { using (var p = new Ping()) { var r = p.Send(target, timeout); return r.Status == IPStatus.Success ? r.RoundtripTime : -1; } }
        catch (PingException) { return -1; }
    }

    static bool Tcp(string host, int port, int timeout)
    {
        try
        {
            var addresses = Dns.GetHostAddresses(host);
            if (addresses.Length == 0) return false;
            using (var c = new TcpClient(addresses[0].AddressFamily))
            {
                var go = c.BeginConnect(addresses[0], port, null, null);
                if (!go.AsyncWaitHandle.WaitOne(timeout)) return false;
                c.EndConnect(go);
                return true;
            }
        }
        catch (SocketException) { return false; }
    }

    static object Connection()
    {
        var r = new Report();
        var up = Adapters().Where(n => n.GetIPProperties().GatewayAddresses.Any(g => !g.Address.Equals(IPAddress.Any))).ToList();
        if (up.Count == 0)
        {
            r.Bad("Network adapter", "No adapter has a gateway: check the cable or Wi-Fi, then DHCP.");
            return r.Done();
        }
        foreach (var n in up.Take(3))
        {
            var v4 = V4(n);
            var ip = v4 == null ? "" : v4.Address.ToString();
            if (ip.StartsWith("169.254.")) r.Bad(n.Name, ip + ": no address from DHCP");
            else r.Ok(n.Name, ip + " · " + (n.Speed > 0 ? n.Speed / 1000000 + " Mbps" : "speed unknown"));
        }
        var gateway = up[0].GetIPProperties().GatewayAddresses.Select(g => g.Address).FirstOrDefault(x => x.AddressFamily == AddressFamily.InterNetwork && !x.Equals(IPAddress.Any));
        if (gateway != null)
        {
            var ms = Ping1(gateway.ToString(), 1500);
            if (ms < 0) r.Warn("Gateway " + gateway, "No ping reply (some routers ignore ping)");
            else r.Ok("Gateway " + gateway, "Replies in " + ms + " ms");
        }
        var online = Ping1("1.1.1.1", 2000);
        if (online < 0) r.Warn("Internet by address", "No ping reply from 1.1.1.1"); else r.Ok("Internet by address", "1.1.1.1 replies in " + online + " ms");
        var dns = string.Join(", ", up[0].GetIPProperties().DnsAddresses.Where(x => x.AddressFamily == AddressFamily.InterNetwork).Take(3).Select(x => x.ToString()));
        string error;
        var found = Dns_.Query("www.microsoft.com", "A", true, out error);
        if (found.Count == 0) r.Bad("DNS", (error ?? "No answer") + " Servers: " + dns); else r.Ok("DNS", "Resolves names using " + dns);
        try
        {
            var request = (HttpWebRequest)WebRequest.Create("http://www.msftconnecttest.com/connecttest.txt");
            request.Timeout = 6000;
            request.AllowAutoRedirect = false;
            using (var res = (HttpWebResponse)request.GetResponse())
            using (var reader = new StreamReader(res.GetResponseStream()))
            {
                if (reader.ReadToEnd().Trim() == "Microsoft Connect Test") r.Ok("Web access", "Plain web traffic gets through");
                else r.Warn("Web access", "Something answers in Microsoft's place: a sign-in page or a proxy");
                DateTime server;
                if (DateTime.TryParse(res.Headers["Date"], CultureInfo.InvariantCulture, DateTimeStyles.AdjustToUniversal, out server))
                {
                    var off = Math.Abs((DateTime.UtcNow - server).TotalSeconds);
                    if (off > 120) r.Bad("PC clock", "Out by " + Math.Round(off / 60) + " minutes: sign-ins and certificates will fail");
                    else r.Ok("PC clock", "Matches the server's time");
                }
            }
        }
        catch (WebException) { r.Bad("Web access", "Could not fetch a test page"); }
        foreach (var target in new[] { "login.microsoftonline.com", "outlook.office365.com" })
            if (Tcp(target, 443, 4000)) r.Ok(target, "Port 443 reachable"); else r.Bad(target, "Port 443 blocked or not reachable");
        return r.Done();
    }

    // How strong the Wi-Fi is, once, when tapped. Windows only tells the details while its Location setting is on;
    // without it there are still the signal bars.
    static object Wifi()
    {
        string text = "";
        try
        {
            using (var p = Process.Start(new ProcessStartInfo("netsh", "wlan show interfaces") { UseShellExecute = false, CreateNoWindow = true, RedirectStandardOutput = true, StandardOutputEncoding = Encoding.UTF8 }))
            {
                text = p.StandardOutput.ReadToEnd();
                p.WaitForExit();
            }
        }
        catch (System.ComponentModel.Win32Exception) { }
        var r = WifiRows(text);
        if (r != null) return r;
        var bars = NetworkInformation.GetConnectionProfiles().Where(p => p.IsWlanConnectionProfile && p.GetNetworkConnectivityLevel() != NetworkConnectivityLevel.None).Select(p => p.GetSignalBars()).FirstOrDefault(b => b != null);
        var report = new Report();
        if (bars == null) { report.Info("Wi-Fi", "This PC is not connected by Wi-Fi."); return report.Done(); }
        report.Add(bars.Value >= 3 ? "ok" : "warn", "Wi-Fi signal", bars.Value + " of 5 bars");
        return report.Done("Turn on Location in Windows' privacy settings to see the exact strength.");
    }

    // netsh's words follow Windows' language, but the first percentage is always the signal. Null when there is none.
    internal static object WifiRows(string text)
    {
        var signal = Regex.Match(text ?? "", @":\s*(\d{1,3})\s*%");
        if (!signal.Success) return null;
        var r = new Report();
        var strength = int.Parse(signal.Groups[1].Value);
        r.Add(strength >= 60 ? "ok" : strength >= 35 ? "warn" : "bad", "Wi-Fi signal", strength + "% · " + (strength >= 80 ? "very good" : strength >= 60 ? "good" : strength >= 35 ? "weak" : "very weak"));
        Func<string, string> line = name => { var m = Regex.Match(text, @"(?m)^\s*" + name + @"\s*:\s*(.+?)\s*$"); return m.Success ? m.Groups[1].Value : ""; };
        if (line("SSID") != "") r.Info("Network", line("SSID"));
        if (line("Band") != "" || line("Channel") != "") r.Info("Band", string.Join(" · ", new[] { line("Band"), line("Channel") == "" ? "" : "channel " + line("Channel"), line("Radio type") }.Where(x => x != "")));
        if (line(@"Receive rate \(Mbps\)") != "") r.Info("Link speed", line(@"Receive rate \(Mbps\)") + " Mbps down, " + line(@"Transmit rate \(Mbps\)") + " Mbps up");
        return r.Done();
    }

    static object Pc()
    {
        var r = new Report();
        r.Info("Computer", Environment.MachineName + " · " + Environment.UserDomainName + "\\" + Environment.UserName);
        using (var key = Registry.LocalMachine.OpenSubKey(@"SOFTWARE\Microsoft\Windows NT\CurrentVersion"))
            if (key != null) r.Info("Windows", key.GetValue("DisplayVersion") + " · build " + key.GetValue("CurrentBuild") + "." + key.GetValue("UBR"));
        var up = TimeSpan.FromMilliseconds(GetTickCount64());
        var uptime = (int)up.TotalDays + " days " + up.Hours + " h";
        if (up.TotalDays > 7) r.Warn("Since last restart", uptime + ": restart before digging further"); else r.Ok("Since last restart", uptime);
        foreach (var d in DriveInfo.GetDrives().Where(d => d.DriveType == DriveType.Fixed && d.IsReady).Take(6))
        {
            var free = d.AvailableFreeSpace / 1073741824.0;
            var text = free.ToString("0.0", CultureInfo.InvariantCulture) + " GB free of " + (d.TotalSize / 1073741824.0).ToString("0", CultureInfo.InvariantCulture) + " GB";
            if (free < 10 || d.AvailableFreeSpace < d.TotalSize / 20) r.Warn("Drive " + d.Name, text); else r.Ok("Drive " + d.Name, text);
        }
        var pending = false;
        foreach (var path in new[] { @"SOFTWARE\Microsoft\Windows\CurrentVersion\WindowsUpdate\Auto Update\RebootRequired", @"SOFTWARE\Microsoft\Windows\CurrentVersion\Component Based Servicing\RebootPending" })
            using (var key = Registry.LocalMachine.OpenSubKey(path)) pending |= key != null;
        if (pending) r.Warn("Updates", "A restart is waiting to finish an update"); else r.Ok("Updates", "No restart waiting");
        return r.Done();
    }

    [DllImport("kernel32.dll")]
    static extern ulong GetTickCount64();

    // ---------- Another host ----------
    static object Trace(string host)
    {
        var target = Dns.GetHostAddresses(host).FirstOrDefault(x => x.AddressFamily == AddressFamily.InterNetwork);
        if (target == null) return Error("That name has no IPv4 address.");
        const int most = 30;
        var replies = new IPAddress[most];
        var times = new long[most];
        var done = new bool[most];
        // Every distance is asked at once, so the whole route takes about one timeout.
        var threads = Enumerable.Range(0, most).Select(i => new Thread(() =>
        {
            try
            {
                using (var ping = new Ping())
                {
                    var watch = Stopwatch.StartNew();
                    var reply = ping.Send(target, 2500, new byte[32], new PingOptions(i + 1, true));
                    if (reply.Status == IPStatus.TtlExpired || reply.Status == IPStatus.Success)
                    {
                        replies[i] = reply.Address;
                        times[i] = watch.ElapsedMilliseconds;
                        done[i] = reply.Status == IPStatus.Success;
                    }
                }
            }
            catch (PingException) { }
        }) { IsBackground = true }).ToList();
        threads.ForEach(t => t.Start());
        threads.ForEach(t => t.Join(6000));
        var r = new Report();
        var end = Array.IndexOf(done, true);
        var last = end >= 0 ? end : Array.FindLastIndex(replies, x => x != null);
        for (int i = 0; i <= last; i++)
        {
            if (replies[i] == null) r.Info("Hop " + (i + 1), "No answer");
            else r.Add(done[i] ? "ok" : times[i] > 150 ? "warn" : "", "Hop " + (i + 1) + " · " + replies[i], times[i] + " ms");
        }
        if (end < 0) r.Bad(host, "The route stops before the host (or it ignores ping)");
        return r.Done("To " + target);
    }

    static readonly string[][] commonPorts = {
        new[] { "21", "FTP" }, new[] { "22", "SSH" }, new[] { "23", "Telnet" }, new[] { "25", "SMTP" }, new[] { "53", "DNS" }, new[] { "80", "Web" },
        new[] { "110", "POP3" }, new[] { "135", "Windows RPC" }, new[] { "139", "NetBIOS" }, new[] { "143", "IMAP" }, new[] { "389", "LDAP" }, new[] { "443", "Secure web" },
        new[] { "445", "File sharing" }, new[] { "465", "SMTP over TLS" }, new[] { "587", "SMTP submission" }, new[] { "636", "LDAPS" }, new[] { "993", "IMAPS" },
        new[] { "995", "POP3S" }, new[] { "1433", "SQL Server" }, new[] { "3306", "MySQL" }, new[] { "3389", "Remote Desktop" }, new[] { "5985", "PowerShell remoting" },
        new[] { "8080", "Web (other)" }, new[] { "8443", "Secure web (other)" }, new[] { "9100", "Printing" }
    };

    static object Ports(string host)
    {
        var address = Dns.GetHostAddresses(host).FirstOrDefault();
        if (address == null) return Error("That name was not found.");
        var open = new bool[commonPorts.Length];
        var clients = commonPorts.Select(p => new TcpClient(address.AddressFamily)).ToArray();
        var waits = new IAsyncResult[commonPorts.Length];
        for (int i = 0; i < commonPorts.Length; i++)
        {
            try { waits[i] = clients[i].BeginConnect(address, int.Parse(commonPorts[i][0]), null, null); }
            catch (SocketException) { }
        }
        var watch = Stopwatch.StartNew();
        for (int i = 0; i < commonPorts.Length; i++)
        {
            if (waits[i] != null && waits[i].AsyncWaitHandle.WaitOne((int)Math.Max(1, 2000 - watch.ElapsedMilliseconds)))
            {
                try { clients[i].EndConnect(waits[i]); open[i] = true; }
                catch (SocketException) { }
            }
            clients[i].Close();
        }
        var r = new Report();
        for (int i = 0; i < commonPorts.Length; i++) if (open[i]) r.Ok("Port " + commonPorts[i][0], commonPorts[i][1]);
        var count = open.Count(x => x);
        if (count == 0) r.Warn(host, "None of the common ports answered");
        return r.Done(count + " of " + commonPorts.Length + " common ports open on " + address);
    }

    static object Web(string text)
    {
        if (!text.Contains("://")) text = "https://" + text;
        Uri u;
        if (!Uri.TryCreate(text, UriKind.Absolute, out u) || (u.Scheme != "http" && u.Scheme != "https")) return Error("Type a web address.");
        var r = new Report();
        for (int hop = 0; hop < 6; hop++)
        {
            var request = (HttpWebRequest)WebRequest.Create(u);
            request.Timeout = 10000;
            request.AllowAutoRedirect = false;
            request.UserAgent = "XeneonControlCenter/1.0";
            var watch = Stopwatch.StartNew();
            HttpWebResponse res;
            try { res = (HttpWebResponse)request.GetResponse(); }
            catch (WebException e)
            {
                res = e.Response as HttpWebResponse;
                if (res == null)
                {
                    r.Bad(u.Host, e.Status == WebExceptionStatus.TrustFailure || e.Status == WebExceptionStatus.SecureChannelFailure ? "Certificate or TLS problem" : e.Status == WebExceptionStatus.NameResolutionFailure ? "Name not found" : "Could not connect");
                    return r.Done();
                }
            }
            using (res)
            {
                var code = (int)res.StatusCode;
                r.Add(code < 300 ? "ok" : code < 400 ? "" : "bad", code + " " + res.StatusDescription, u.Scheme + "://" + u.Host + u.AbsolutePath + " · " + watch.ElapsedMilliseconds + " ms");
                var next = res.Headers["Location"];
                if (code >= 300 && code < 400 && next != null) { u = new Uri(u, next); continue; }
                if (res.Headers["Server"] != null) r.Info("Server", res.Headers["Server"]);
                if (u.Scheme == "https" && res.Headers["Strict-Transport-Security"] == null) r.Warn("HSTS", "Not set");
                return r.Done();
            }
        }
        r.Bad("Redirects", "Still redirecting after 6 steps");
        return r.Done();
    }

    static object Certificate(string host)
    {
        var r = new Report();
        using (var c = new TcpClient())
        {
            var go = c.BeginConnect(host, 443, null, null);
            if (!go.AsyncWaitHandle.WaitOne(6000)) return Error("Port 443 did not answer.");
            c.EndConnect(go);
            c.ReceiveTimeout = c.SendTimeout = 8000;
            var errors = SslPolicyErrors.None;
            X509Certificate2 cert = null;
            // Any certificate is accepted here so it can be described; nothing is sent over the connection.
            using (var ssl = new SslStream(c.GetStream(), false, (o, x, chain, e) => { errors = e; if (x != null) cert = new X509Certificate2(x); return true; }))
            {
                ssl.AuthenticateAsClient(host, null, SslProtocols.None, false);
                r.Info("Protocol", ssl.SslProtocol.ToString().Replace("Tls12", "TLS 1.2").Replace("Tls13", "TLS 1.3"));
            }
            if (cert == null) return Error("No certificate was sent.");
            var days = (int)Math.Floor((cert.NotAfter - DateTime.Now).TotalDays);
            r.Info("Issued to", cert.GetNameInfo(X509NameType.SimpleName, false));
            r.Info("Issued by", cert.GetNameInfo(X509NameType.SimpleName, true));
            r.Add(days < 0 ? "bad" : days < 14 ? "warn" : "ok", "Expires", cert.NotAfter.ToString("d MMM yyyy", CultureInfo.InvariantCulture) + " (" + days + " days)");
            var names = cert.Extensions.Cast<X509Extension>().Where(x => x.Oid.Value == "2.5.29.17").Select(x => x.Format(false)).FirstOrDefault();
            if (names != null) r.Info("Names", names.Replace("DNS Name=", ""));
            if ((errors & SslPolicyErrors.RemoteCertificateNameMismatch) != 0) r.Bad("Name", "The certificate is not for " + host);
            if ((errors & SslPolicyErrors.RemoteCertificateChainErrors) != 0) r.Bad("Trust", "This PC does not trust the chain: check for a missing intermediate");
            if (errors == SslPolicyErrors.None) r.Ok("Trust", "Trusted by this PC");
        }
        return r.Done();
    }

    // ---------- Mail and Microsoft 365 ----------
    static List<string> Records(string name, string type)
    {
        string error;
        return Dns_.Query(name, type, false, out error);
    }

    static object Mail(string domain)
    {
        var r = new Report();
        var mx = Records(domain, "MX").OrderBy(x => int.Parse(x.Split(' ')[0])).ToList();
        if (mx.Count == 0) r.Bad("MX", "No MX record: this domain cannot receive mail");
        else r.Ok("MX", string.Join(", ", mx.Take(3)) + (mx.Any(x => x.EndsWith(".mail.protection.outlook.com", StringComparison.OrdinalIgnoreCase)) ? " · Microsoft 365" : ""));
        var spf = Records(domain, "TXT").Where(x => x.StartsWith("v=spf1", StringComparison.OrdinalIgnoreCase)).ToList();
        if (spf.Count == 0) r.Bad("SPF", "Missing: others cannot tell which servers may send for this domain");
        else if (spf.Count > 1) r.Bad("SPF", "More than one record: SPF fails until they are merged");
        else r.Add(spf[0].Contains("-all") || spf[0].Contains("~all") || spf[0].Contains("redirect=") ? "ok" : "warn", "SPF", spf[0]);
        var dmarc = Records("_dmarc." + domain, "TXT").FirstOrDefault(x => x.StartsWith("v=DMARC1", StringComparison.OrdinalIgnoreCase));
        if (dmarc == null) r.Warn("DMARC", "Missing"); else r.Add(Regex.IsMatch(dmarc, @"(^|;)\s*p=none", RegexOptions.IgnoreCase) ? "warn" : "ok", "DMARC", dmarc);
        var dkim = new[] { "selector1", "selector2", "google", "default" }.Where(s => Records(s + "._domainkey." + domain, "CNAME").Count > 0 || Records(s + "._domainkey." + domain, "TXT").Count > 0).ToList();
        if (dkim.Count == 0) r.Warn("DKIM", "Nothing under the usual selectors (selector1, selector2, google, default)"); else r.Ok("DKIM", "Published: " + string.Join(", ", dkim));
        var auto = Records("autodiscover." + domain, "CNAME").FirstOrDefault();
        if (auto == null) r.Info("Autodiscover", "No CNAME record");
        else r.Add(auto.TrimEnd('.').Equals("autodiscover.outlook.com", StringComparison.OrdinalIgnoreCase) ? "ok" : "", "Autodiscover", auto);
        var id = TenantId(domain);
        r.Info("Microsoft 365 tenant", id ?? "None for this domain");
        return r.Done();
    }

    // Public: the sign-in service says which tenant a domain belongs to.
    public static string TenantId(string domain)
    {
        try
        {
            var request = (HttpWebRequest)WebRequest.Create("https://login.microsoftonline.com/" + Uri.EscapeDataString(domain) + "/v2.0/.well-known/openid-configuration");
            request.Timeout = 8000;
            using (var res = request.GetResponse())
            using (var reader = new StreamReader(res.GetResponseStream()))
            {
                var m = Regex.Match(J.S(J.Parse(reader.ReadToEnd()), "issuer"), @"[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}");
                return m.Success ? m.Value : null;
            }
        }
        catch (WebException) { return null; }
    }

    static object Tenant(string domain)
    {
        var id = TenantId(domain);
        var r = new Report();
        if (id == null) r.Warn(domain, "No Microsoft 365 tenant found for this domain");
        else r.Ok("Tenant ID", id);
        return r.Done();
    }

    // ---------- The network ----------
    [DllImport("iphlpapi.dll")]
    static extern int SendARP(int destination, int source, byte[] mac, ref int length);

    // The hardware address of a device on this network that is on, or "".
    internal static string Hardware(IPAddress ip)
    {
        var mac = new byte[6];
        var length = 6;
        return SendARP(BitConverter.ToInt32(ip.GetAddressBytes(), 0), 0, mac, ref length) == 0 && length == 6 ? BitConverter.ToString(mac, 0, 6).Replace('-', ':') : "";
    }

    static object Find()
    {
        var mine = Adapters().Where(n => n.GetIPProperties().GatewayAddresses.Any(g => !g.Address.Equals(IPAddress.Any))).Select(V4).FirstOrDefault(x => x != null);
        if (mine == null) return Error("This PC is not on a network.");
        var own = mine.Address.GetAddressBytes();
        // Never more than the 254 addresses around this PC, however wide the network is.
        var seen = new IPAddress[255];
        var waiting = new CountdownEvent(254);
        for (int i = 1; i <= 254; i++)
        {
            var address = new IPAddress(new byte[] { own[0], own[1], own[2], (byte)i });
            var at = i;
            var ping = new Ping();
            ping.PingCompleted += (o, e) =>
            {
                if (e.Error == null && !e.Cancelled && e.Reply.Status == IPStatus.Success) seen[at] = address;
                ((Ping)o).Dispose();
                waiting.Signal();
            };
            ping.SendAsync(address, 900, null);
        }
        waiting.Wait(5000);
        var found = seen.Where(x => x != null).ToList();
        var names = found.Select(x => { try { return Dns.BeginGetHostEntry(x, null, null); } catch (SocketException) { return null; } }).ToList();
        var watch = Stopwatch.StartNew();
        var r = new Report();
        for (int i = 0; i < found.Count; i++)
        {
            var name = "";
            if (names[i] != null && names[i].AsyncWaitHandle.WaitOne((int)Math.Max(1, 2500 - watch.ElapsedMilliseconds)))
            {
                try { name = Dns.EndGetHostEntry(names[i]).HostName; }
                catch (SocketException) { }
            }
            var hardware = Hardware(found[i]);
            var self = found[i].Equals(mine.Address);
            r.Info(found[i].ToString(), string.Join(" · ", new[] { name == found[i].ToString() ? "" : name, hardware, self ? "this PC" : "" }.Where(x => x != "")));
        }
        return r.Done(found.Count + " answered ping on " + own[0] + "." + own[1] + "." + own[2] + ".x (devices that ignore ping are not listed)");
    }

    // ---------- Scan-to-email and SMTP test ----------
    static readonly Regex mailbox = new Regex(@"^[^\s<>()\[\],;:""@]{1,64}@[A-Za-z0-9\-]+(\.[A-Za-z0-9\-]+)+$");

    class Talk : IDisposable
    {
        public readonly List<object> Lines = new List<object>();
        public Stream Stream;
        public void Say(string from, string text) { Lines.Add(J.O("from", from, "text", text.Length > 400 ? text.Substring(0, 400) : text)); }

        string Line()
        {
            var bytes = new List<byte>();
            int b;
            while ((b = Stream.ReadByte()) >= 0 && b != '\n') { bytes.Add((byte)b); if (bytes.Count > 2000) break; }
            if (b < 0 && bytes.Count == 0) throw new IOException("The server closed the connection.");
            return Encoding.UTF8.GetString(bytes.ToArray()).TrimEnd('\r');
        }

        // One answer, which may run over several lines ("250-..." then "250 ...").
        public int Answer(out string text)
        {
            var all = new List<string>();
            for (int i = 0; i < 40; i++)
            {
                var line = Line();
                Say("server", line);
                all.Add(line);
                if (line.Length < 4 || line[3] != '-') break;
            }
            text = string.Join("\n", all);
            int code;
            return all.Count > 0 && all[0].Length >= 3 && int.TryParse(all[all.Count - 1].Substring(0, 3), out code) ? code : 0;
        }

        public int Send(string command, out string text, string shown = null)
        {
            Say("you", shown ?? command);
            var bytes = Encoding.UTF8.GetBytes(command + "\r\n");
            Stream.Write(bytes, 0, bytes.Length);
            Stream.Flush();
            return Answer(out text);
        }

        public void Dispose() { if (Stream != null) Stream.Dispose(); }
    }

    // What the usual refusals mean.
    static string Hint(int code, string text)
    {
        if (text.Contains("5.7.57") || text.Contains("5.7.3 ") || code == 530) return "The server wants a sign-in first: use port 587 with a user name and password, or an allowed relay.";
        if (code == 535 || text.Contains("5.7.139")) return "Sign-in refused. In Microsoft 365, SMTP AUTH must be turned on for the mailbox, and multi-factor accounts need an app password or another method.";
        if (text.Contains("5.7.68")) return "This Microsoft 365 tenant rejects direct send: use a connector for your public IP, or sign in.";
        if (text.Contains("5.7.60")) return "The signed-in account may not send as that From address.";
        if (text.Contains("5.1.1") || text.Contains("5.1.10") || text.Contains("5.4.1")) return "The receiving mailbox does not exist there (check the spelling).";
        if (text.Contains("5.7.606") || text.Contains("5.7.511")) return "Your public IP address is on Microsoft's block list: ask for it to be removed at sender.office.com.";
        if (text.Contains("5.7.64") || text.Contains("5.7.54")) return "The server will not relay for you: send to its own domain, or set up a connector for your public IP.";
        if (text.Contains("5.7.1")) return "Refused by policy: check SPF, the sender address and any relay rule.";
        if (code >= 400 && code < 500) return "A temporary refusal (often greylisting): try again in a few minutes.";
        return "See the server's words above.";
    }

    static object Smtp(object a)
    {
        var from = J.S(a, "from").Trim();
        var to = J.S(a, "to").Trim();
        var server = J.S(a, "server").Trim();
        var user = J.S(a, "user").Trim();
        var password = J.S(a, "password");
        var send = J.B(a, "send");
        var port = (int)J.N(a, "port");
        if (port <= 0) port = user.Length > 0 ? 587 : 25;
        if (port > 65535) return Error("That port number is too high.");
        if (!mailbox.IsMatch(from) || !mailbox.IsMatch(to)) return Error("Type both mailboxes as name@domain.com.");
        if (server.Length > 0 && !Host(server)) return Error("That server name is not valid.");
        var domain = to.Substring(to.IndexOf('@') + 1);
        var found = false;
        if (server.Length == 0)
        {
            var mx = Records(domain, "MX").OrderBy(x => int.Parse(x.Split(' ')[0])).FirstOrDefault();
            if (mx == null) return Error(domain + " has no mail server (no MX record).");
            server = mx.Substring(mx.IndexOf(' ') + 1).TrimEnd('.');
            found = true;
        }
        using (var talk = new Talk())
        {
            talk.Say("note", "Connecting to " + server + " port " + port + (found ? " (mail server for " + domain + ")" : ""));
            var ok = false;
            var verdict = "";
            var connected = false;
            try
            {
                using (var client = new TcpClient())
                {
                    var go = client.BeginConnect(server, port, null, null);
                    if (!go.AsyncWaitHandle.WaitOne(10000)) throw new TimeoutException();
                    client.EndConnect(go);
                    connected = true;
                    client.ReceiveTimeout = client.SendTimeout = 20000;
                    var errors = SslPolicyErrors.None;
                    // A diagnosis carries on past a bad certificate and says so, unless there is a password to protect.
                    RemoteCertificateValidationCallback check = (o, cert, chain, e) => { errors = e; return user.Length == 0 || e == SslPolicyErrors.None; };
                    Stream plain = client.GetStream();
                    var secure = false;
                    Action encrypt = () =>
                    {
                        var ssl = new SslStream(plain, false, check);
                        ssl.AuthenticateAsClient(server, null, SslProtocols.None, false);
                        talk.Stream = ssl;
                        secure = true;
                        talk.Say("note", "Encrypted with " + ssl.SslProtocol + (errors == SslPolicyErrors.None ? "" : " (certificate problem: " + errors + ")"));
                    };
                    talk.Stream = plain;
                    if (port == 465) encrypt();
                    string text;
                    var code = talk.Answer(out text);
                    var name = Dns.GetHostName();
                    if (code == 220) code = talk.Send("EHLO " + name, out text);
                    if (code == 250 && !secure && Regex.IsMatch(text, @"(?m)^250[ -]STARTTLS\s*$", RegexOptions.IgnoreCase))
                    {
                        code = talk.Send("STARTTLS", out text);
                        if (code == 220) { encrypt(); code = talk.Send("EHLO " + name, out text); }
                    }
                    if (code == 250 && user.Length > 0)
                    {
                        if (!secure) return J.O("lines", talk.Lines.ToArray(), "ok", false, "verdict", "Stopped: this server offers no encryption, so the password was not sent.");
                        code = talk.Send("AUTH LOGIN", out text);
                        if (code == 334) code = talk.Send(Convert.ToBase64String(Encoding.UTF8.GetBytes(user)), out text, "(user name)");
                        if (code == 334) code = talk.Send(Convert.ToBase64String(Encoding.UTF8.GetBytes(password)), out text, "(password)");
                        if (code == 235) code = 250;
                    }
                    if (code == 250) code = talk.Send("MAIL FROM:<" + from + ">", out text);
                    if (code == 250) code = talk.Send("RCPT TO:<" + to + ">", out text);
                    if ((code == 250 || code == 251) && !send)
                    {
                        ok = true;
                        verdict = "The server would accept this message. Nothing was sent.";
                    }
                    else if (code == 250 || code == 251)
                    {
                        code = talk.Send("DATA", out text);
                        if (code == 354)
                        {
                            var message = "From: <" + from + ">\r\nTo: <" + to + ">\r\nSubject: SMTP test from the control panel\r\nDate: "
                                + DateTime.Now.ToString("ddd, d MMM yyyy HH:mm:ss ", CultureInfo.InvariantCulture) + DateTime.Now.ToString("zzz", CultureInfo.InvariantCulture).Replace(":", "")
                                + "\r\nMessage-ID: <" + Guid.NewGuid().ToString("N") + "@" + from.Substring(from.IndexOf('@') + 1) + ">\r\nMIME-Version: 1.0\r\nContent-Type: text/plain; charset=utf-8\r\n\r\n"
                                + "This is a test message to check that mail from " + from + " reaches this mailbox.\r\nSent through " + server + " port " + port + ".\r\n.";
                            code = talk.Send(message, out text, "(test message)");
                            ok = code == 250;
                            verdict = ok ? "Accepted for delivery. Check the inbox and the junk folder." : "";
                        }
                    }
                    if (!ok) verdict = Hint(code, text);
                    try { talk.Send("QUIT", out text); }
                    catch (IOException) { }
                }
            }
            catch (Exception e)
            {
                while (e.InnerException != null) e = e.InnerException;
                var socket = e as SocketException;
                if (!ok)
                {
                    verdict = connected && (e is IOException || socket != null)
                        ? "The server stopped answering part way through."
                        : e is TimeoutException || (socket != null && socket.SocketErrorCode == SocketError.TimedOut)
                        ? "No answer on port " + port + (port == 25 ? ". Many internet providers block port 25: try from the site's own network, or use 587 with a sign-in." : ".")
                        : e is AuthenticationException ? "The secure connection failed (certificate or TLS version)."
                        : socket != null && socket.SocketErrorCode == SocketError.ConnectionRefused ? "The server refused the connection on port " + port + "."
                        : socket != null && socket.SocketErrorCode == SocketError.HostNotFound ? "The server name was not found." : e.Message;
                    talk.Say("note", verdict);
                }
            }
            return J.O("lines", talk.Lines.ToArray(), "ok", ok, "verdict", verdict, "server", server, "port", port);
        }
    }

    // ---------- Windows' own tools ----------
    static readonly Dictionary<string, string[]> tools = new Dictionary<string, string[]> {
        { "events", new[] { "eventvwr.msc", "" } }, { "services", new[] { "services.msc", "" } }, { "devices", new[] { "devmgmt.msc", "" } },
        { "network", new[] { "ncpa.cpl", "" } }, { "tasks", new[] { "taskmgr.exe", "" } }, { "reliability", new[] { "perfmon.exe", "/rel" } },
        { "disks", new[] { "diskmgmt.msc", "" } }, { "printers", new[] { "control.exe", "printers" } }, { "programs", new[] { "appwiz.cpl", "" } },
        { "credentials", new[] { "control.exe", "/name Microsoft.CredentialManager" } }, { "updates", new[] { "ms-settings:windowsupdate", "" } },
        { "flushdns", new[] { "ipconfig.exe", "/flushdns" } }
    };

    static object Open(string tool, string host)
    {
        var system = Environment.GetFolderPath(Environment.SpecialFolder.System);
        ProcessStartInfo start;
        if (tool == "rdp")
        {
            if (!Host(host)) return Error("Type a computer name or address.");
            start = new ProcessStartInfo(Path.Combine(system, "mstsc.exe"), "/v:" + host);
        }
        else
        {
            string[] what;
            if (!tools.TryGetValue(tool, out what)) return Error("Unknown tool.");
            var file = what[0].EndsWith(".exe") || what[0].EndsWith(".msc") || what[0].EndsWith(".cpl") ? Path.Combine(system, what[0]) : what[0];
            start = new ProcessStartInfo(file, what[1]);
            if (tool == "flushdns") { start.UseShellExecute = false; start.CreateNoWindow = true; }
        }
        try { Process.Start(start); }
        catch (System.ComponentModel.Win32Exception) { return Error("Windows would not open it."); }
        return J.O("done", true);
    }
}
