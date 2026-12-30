using System;
using System.Collections.Concurrent;
using System.IO;
using System.Linq;
using System.Net;
using System.Net.Sockets;
using System.Text;
using System.Threading;

// Public JSON feeds the panel reads (sports scores, F1 track maps). iCUE turns away the widget's own requests to
// other sites, so the companion fetches them instead. Only the listed hosts, and each answer is kept for 10 seconds
// so several tiles asking for the same scoreboard cost one request.
static class WebFeed
{
    static readonly string[] hosts = { "espn.com", "thesportsdb.com", "multiviewer.app", "openf1.org", "en.wikipedia.org", "fantasy.premierleague.com" };
    const int MaxBytes = 4 * 1024 * 1024; // the largest ESPN scoreboards are well under 1 MB
    static readonly ConcurrentDictionary<string, Tuple<DateTime, int, byte[]>> recent = new ConcurrentDictionary<string, Tuple<DateTime, int, byte[]>>();

    public static void Serve(HttpListenerContext c)
    {
        var res = c.Response;
        if (!SafeWeb.Cors(c)) return;
        res.Headers["Cache-Control"] = "no-store";
        Uri u;
        if (!Uri.TryCreate(c.Request.QueryString["u"] ?? "", UriKind.Absolute, out u) || !SafeWeb.Listed(u, hosts))
        { res.StatusCode = 400; return; }
        var url = u.AbsoluteUri;
        Tuple<DateTime, int, byte[]> got;
        if (!recent.TryGetValue(url, out got) || (DateTime.UtcNow - got.Item1).TotalSeconds > 10)
        {
            got = Fetch(url);
            // Older answers are never served again, so drop them; and keep at most 200 (a page asking for many addresses at once).
            if (recent.Count > 50) foreach (var old in recent.Where(kv => (DateTime.UtcNow - kv.Value.Item1).TotalSeconds > 10).ToList()) { Tuple<DateTime, int, byte[]> gone; recent.TryRemove(old.Key, out gone); }
            if (recent.Count < 200) recent[url] = got;
        }
        res.StatusCode = got.Item2;
        res.ContentType = "application/json";
        res.ContentLength64 = got.Item3.Length;
        res.OutputStream.Write(got.Item3, 0, got.Item3.Length);
    }

    static Tuple<DateTime, int, byte[]> Fetch(string url)
    {
        try
        {
            byte[] body;
            var status = SafeWeb.Get(url, hosts, MaxBytes, "application/json", out body);
            return Tuple.Create(DateTime.UtcNow, status, body);
        }
        catch (Exception e)
        {
            var why = e is WebException ? ((WebException)e).Status.ToString() : e is SafeWeb.Refused ? "Refused" : e.GetType().Name;
            return Tuple.Create(DateTime.UtcNow, 502, Encoding.UTF8.GetBytes("{\"error\":\"" + why + "\"}"));
        }
    }
}

// Fetching for the two routes any web page on this PC can call without the key (/media/web, /media/art): only https
// to a listed host on its normal port, redirects followed by hand (at most 3) with every hop checked the same way,
// never an address on this PC or the home network, a size cap and an overall time limit.
static class SafeWeb
{
    public class Refused : Exception { public Refused(string m) : base(m) { } }

    static readonly Uri self = new Uri(Server.Url);
    static int warned, noted;

    // CORS for those routes. The panel's own page (same origin), iCUE's widget (a file, so origin "null") and other
    // non-web origins may read the answers; a web page from any other site gets a 403 and nothing to read.
    public static bool Cors(HttpListenerContext c)
    {
        var res = c.Response;
        var origin = c.Request.Headers["Origin"];
        if (!string.IsNullOrEmpty(origin))
        {
            Uri o;
            var web = Uri.TryCreate(origin, UriKind.Absolute, out o) && (o.Scheme == "http" || o.Scheme == "https");
            if (web && !(o.Host == self.Host && o.Port == self.Port))
            {
                if (Interlocked.Exchange(ref warned, 1) == 0) Log.Write("media: refused a request from a web page (" + o.Scheme + "://" + o.Host + ")");
                res.StatusCode = 403;
                return false;
            }
            // "null" is what a page opened from a file sends (iCUE's widget folder). A sandboxed frame on a web page sends it
            // too, so it could read these answers; the host, address and size checks in Get are what keep that harmless.
            if (Interlocked.Exchange(ref noted, 1) == 0) Log.Write("media: first request with an Origin header: " + (web ? o.Scheme + "://" + o.Host : origin));
            res.Headers["Access-Control-Allow-Origin"] = origin;
            res.Headers["Vary"] = "Origin";
        }
        else res.Headers["Access-Control-Allow-Origin"] = "*";
        res.Headers["Access-Control-Allow-Private-Network"] = "true";
        return true;
    }

    public static bool Listed(Uri u, string[] hosts)
    {
        var host = u.IdnHost.ToLowerInvariant();
        return u.Scheme == "https" && u.IsDefaultPort && u.UserInfo == "" && hosts.Any(h => host == h || host.EndsWith("." + h));
    }

    // The status and body of url (no exception for 4xx/5xx). Throws Refused for a host, address or size that is not allowed.
    public static int Get(string url, string[] hosts, int maxBytes, string accept, out byte[] body)
    {
        ServicePointManager.SecurityProtocol |= SecurityProtocolType.Tls12;
        var u = new Uri(url);
        var deadline = DateTime.UtcNow.AddSeconds(30);
        for (int hop = 0; ; hop++)
        {
            if (!Listed(u, hosts)) throw new Refused("not a listed https host: " + u.Host);
            IPAddress[] addresses;
            try { addresses = Dns.GetHostAddresses(u.IdnHost); }
            catch (SocketException) { throw new WebException("could not find " + u.Host, WebExceptionStatus.NameResolutionFailure); }
            // https keeps the name for its certificate, so a later answer pointing the name here cannot pass as the site.
            if (addresses.Length == 0 || !addresses.All(Public)) throw new Refused(u.Host + " points at this PC or the local network");

            var left = (int)(deadline - DateTime.UtcNow).TotalMilliseconds;
            if (left <= 0) throw new WebException("too slow", WebExceptionStatus.Timeout);
            var r = (HttpWebRequest)WebRequest.Create(u);
            r.AllowAutoRedirect = false;
            r.Timeout = r.ReadWriteTimeout = Math.Min(12000, left);
            r.UserAgent = "XeneonControlCenter/1.0";
            if (accept != null) r.Accept = accept;
            r.AutomaticDecompression = DecompressionMethods.GZip | DecompressionMethods.Deflate;
            HttpWebResponse res;
            try { res = (HttpWebResponse)r.GetResponse(); }
            catch (WebException e) { res = e.Response as HttpWebResponse; if (res == null) throw; }
            using (res)
            {
                var status = (int)res.StatusCode;
                var to = res.Headers["Location"];
                if (status >= 300 && status < 400 && !string.IsNullOrEmpty(to))
                {
                    if (hop >= 3) throw new Refused("too many redirects");
                    Uri next;
                    if (!Uri.TryCreate(u, to, out next)) throw new Refused("a redirect to a broken address");
                    u = next;
                    continue;
                }
                body = Read(res, maxBytes, deadline);
                return status;
            }
        }
    }

    static byte[] Read(HttpWebResponse res, int maxBytes, DateTime deadline)
    {
        // ContentLength is the compressed size (or -1); the cap below counts what is actually read, after decompression.
        if (res.ContentLength > maxBytes) throw new Refused("over " + maxBytes / 1024 + " KB");
        using (var s = res.GetResponseStream())
        using (var ms = new MemoryStream())
        {
            var buffer = new byte[65536];
            int n;
            while ((n = s.Read(buffer, 0, buffer.Length)) > 0)
            {
                ms.Write(buffer, 0, n);
                if (ms.Length > maxBytes) throw new Refused("over " + maxBytes / 1024 + " KB");
                if (DateTime.UtcNow > deadline) throw new WebException("too slow", WebExceptionStatus.Timeout);
            }
            return ms.ToArray();
        }
    }

    // Public internet addresses only: never this PC, the home network, link-local, carrier-grade NAT or multicast.
    public static bool Public(IPAddress ip)
    {
        if (ip.IsIPv4MappedToIPv6) ip = ip.MapToIPv4();
        if (IPAddress.IsLoopback(ip) || ip.Equals(IPAddress.Any) || ip.Equals(IPAddress.IPv6Any) || ip.Equals(IPAddress.Broadcast)) return false;
        var b = ip.GetAddressBytes();
        if (ip.AddressFamily == AddressFamily.InterNetwork)
            return !(b[0] == 0 || b[0] == 10 || b[0] == 127 || (b[0] == 169 && b[1] == 254) || (b[0] == 172 && b[1] >= 16 && b[1] <= 31)
                || (b[0] == 192 && b[1] == 168) || (b[0] == 100 && b[1] >= 64 && b[1] <= 127) || b[0] >= 224);
        if (ip.AddressFamily != AddressFamily.InterNetworkV6) return false;
        return !(ip.IsIPv6LinkLocal || ip.IsIPv6Multicast || ip.IsIPv6SiteLocal || (b[0] & 0xfe) == 0xfc);
    }
}
