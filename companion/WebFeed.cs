using System;
using System.Collections.Concurrent;
using System.IO;
using System.Linq;
using System.Net;
using System.Text;

// Public JSON feeds the panel reads (sports scores, F1 track maps). iCUE turns away the widget's own requests to
// other sites, so the companion fetches them instead. Only the listed hosts, and each answer is kept for 10 seconds
// so several tiles asking for the same scoreboard cost one request.
static class WebFeed
{
    static readonly string[] hosts = { "espn.com", "thesportsdb.com", "multiviewer.app", "openf1.org" };
    static readonly ConcurrentDictionary<string, Tuple<DateTime, int, byte[]>> recent = new ConcurrentDictionary<string, Tuple<DateTime, int, byte[]>>();

    public static void Serve(HttpListenerContext c)
    {
        var res = c.Response;
        res.Headers["Access-Control-Allow-Origin"] = "*";
        res.Headers["Access-Control-Allow-Private-Network"] = "true";
        res.Headers["Cache-Control"] = "no-store";
        Uri u;
        if (!Uri.TryCreate(c.Request.QueryString["u"] ?? "", UriKind.Absolute, out u) || u.Scheme != "https" || !hosts.Any(h => u.Host == h || u.Host.EndsWith("." + h)))
        { res.StatusCode = 400; return; }
        var url = u.AbsoluteUri;
        Tuple<DateTime, int, byte[]> got;
        if (!recent.TryGetValue(url, out got) || (DateTime.UtcNow - got.Item1).TotalSeconds > 10)
        {
            got = Fetch(url);
            recent[url] = got;
            if (recent.Count > 300) foreach (var old in recent.Where(kv => (DateTime.UtcNow - kv.Value.Item1).TotalMinutes > 5).ToList()) { Tuple<DateTime, int, byte[]> gone; recent.TryRemove(old.Key, out gone); }
        }
        res.StatusCode = got.Item2;
        res.ContentType = "application/json";
        res.ContentLength64 = got.Item3.Length;
        res.OutputStream.Write(got.Item3, 0, got.Item3.Length);
    }

    static Tuple<DateTime, int, byte[]> Fetch(string url)
    {
        ServicePointManager.SecurityProtocol |= SecurityProtocolType.Tls12;
        var r = (HttpWebRequest)WebRequest.Create(url);
        r.Timeout = r.ReadWriteTimeout = 12000;
        r.UserAgent = "XeneonControlCenter/1.0";
        r.Accept = "application/json";
        r.AutomaticDecompression = DecompressionMethods.GZip | DecompressionMethods.Deflate;
        try
        {
            using (var res = (HttpWebResponse)r.GetResponse())
                return Tuple.Create(DateTime.UtcNow, (int)res.StatusCode, Read(res));
        }
        catch (WebException e)
        {
            var bad = e.Response as HttpWebResponse;
            if (bad != null) using (bad) return Tuple.Create(DateTime.UtcNow, (int)bad.StatusCode, Read(bad));
            return Tuple.Create(DateTime.UtcNow, 502, Encoding.UTF8.GetBytes("{\"error\":\"" + e.Status + "\"}"));
        }
    }

    static byte[] Read(HttpWebResponse res)
    {
        using (var s = res.GetResponseStream())
        using (var ms = new MemoryStream()) { s.CopyTo(ms); return ms.ToArray(); }
    }
}
