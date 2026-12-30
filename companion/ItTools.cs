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
using System.Security.Cryptography;
using System.Security.Cryptography.X509Certificates;
using System.Text;
using System.Text.RegularExpressions;
using System.Threading;
using System.Xml;

// ---------- IT and security tiles: service status, monitors, threat feeds and network tools ----------
// What to watch is read from the layout's own tiles (itstatus, itmon, itthreats, ittools), so there is nothing to
// register and removing a tile stops its checks. Every request runs on its own background thread on a timer and the
// last answer is kept, so the panel never waits. Monitored hosts and URLs are the user's own data: nothing here is
// ever written to the log.
class ItService : Service
{
    public ItService() : base("it", 1000) { }

    // Anything that can raise a pop-up (monitors, pinned services, new exploited vulnerabilities) is checked whatever
    // page is up.
    volatile bool watching;
    // Also while a changed layout has not been read, so a monitor added to a page that is not showing starts too.
    public override bool AlwaysOn { get { return watching || seenRevision != Store.Revision; } }

    readonly object gate = new object();
    int seenRevision = -1;

    // ---------- What the tiles ask for ----------
    class StatusSource { public string Id, Name, Kind, Url, Link, Regions, Products; }
    class Monitor_ { public string Key, Past, Name, Kind, Target, Keyword, Expect, Type; public int Every; public bool Quiet, Certs; public bool Dated { get { return Kind == "domain" || Kind == "support"; } } }
    class ThreatTile { public string[] Sources, Vendors, Keywords; public bool Alerts, Patch; public double MinScore = 8.5; public string HighAlerts = "";
        public List<Threat> KevFrom, KevRows; } // CISA's list as last matched, and this tile's rows of it

    Dictionary<string, List<string>> statusTiles = new Dictionary<string, List<string>>();
    Dictionary<string, StatusSource> sources = new Dictionary<string, StatusSource>();
    Dictionary<string, List<string>> monitorTiles = new Dictionary<string, List<string>>();
    Dictionary<string, List<string>> monitorProblems = new Dictionary<string, List<string>>();
    Dictionary<string, Monitor_> monitors = new Dictionary<string, Monitor_>();
    Dictionary<string, ThreatTile> threatTiles = new Dictionary<string, ThreatTile>();
    bool wantTools, wantMetrics;
    HashSet<string> loudStatus = new HashSet<string>(); // services on at least one tile with pop-ups on
    readonly Dictionary<string, bool> statusBad = new Dictionary<string, bool>(); // each one's last known state

    const int MaxMonitors = 40, MaxCustom = 20, MaxKeywords = 6;

    static StatusSource Page(string id, string name, string url)
    {
        return new StatusSource { Id = id, Name = name, Kind = "statuspage", Url = url + "/api/v2/summary.json", Link = url };
    }

    static readonly StatusSource[] builtIn = {
        Page("github", "GitHub", "https://www.githubstatus.com"),
        Page("cloudflare", "Cloudflare", "https://www.cloudflarestatus.com"),
        Page("discord", "Discord", "https://discordstatus.com"),
        Page("atlassian", "Atlassian", "https://status.atlassian.com"),
        Page("openai", "OpenAI", "https://status.openai.com"),
        Page("claude", "Claude", "https://status.claude.com"),
        Page("dropbox", "Dropbox", "https://status.dropbox.com"),
        Page("zoom", "Zoom", "https://www.zoomstatus.com"),
        Page("figma", "Figma", "https://status.figma.com"),
        Page("reddit", "Reddit", "https://www.redditstatus.com"),
        Page("1password", "1Password", "https://status.1password.com"),
        Page("digitalocean", "DigitalOcean", "https://status.digitalocean.com"),
        Page("vercel", "Vercel", "https://www.vercel-status.com"),
        Page("npm", "npm", "https://status.npmjs.org"),
        Page("linear", "Linear", "https://linearstatus.com"),
        new StatusSource { Id = "slack", Name = "Slack", Kind = "slack", Url = "https://slack-status.com/api/v2.0.0/current", Link = "https://slack-status.com" },
        new StatusSource { Id = "m365", Name = "Microsoft 365", Kind = "m365", Url = "https://status.cloud.microsoft/api/posts/", Link = "https://status.cloud.microsoft" },
        new StatusSource { Id = "azure", Name = "Azure", Kind = "azure", Url = "https://azure.status.microsoft/en-us/status/feed/", Link = "https://azure.status.microsoft/en-us/status" },
        new StatusSource { Id = "aws", Name = "AWS", Kind = "aws", Url = "https://health.aws.amazon.com/public/currentevents", Link = "https://health.aws.amazon.com/health/status" },
        new StatusSource { Id = "gcloud", Name = "Google Cloud", Kind = "google", Url = "https://status.cloud.google.com/incidents.json", Link = "https://status.cloud.google.com" },
        new StatusSource { Id = "gworkspace", Name = "Google Workspace", Kind = "google", Url = "https://www.google.com/appsstatus/dashboard/incidents.json", Link = "https://www.google.com/appsstatus/dashboard" },
        // N-able's Services Status page (linked from status.n-able.com) is a StatusDashboard page: this reads the same
        // data the page itself loads, with no sign-in. It is not a published API, so it may change without notice.
        new StatusSource { Id = "nable", Name = "N-able", Kind = "statusdashboard", Url = "https://uptime.n-able.com/api/v1/private/dashboard/data/", Link = "https://uptime.n-able.com" }
    };

    static string Hash(string s)
    {
        using (var sha = SHA1.Create()) return BitConverter.ToString(sha.ComputeHash(Encoding.UTF8.GetBytes(s)), 0, 8).Replace("-", "").ToLowerInvariant();
    }

    static string[] Words(string text, int most)
    {
        return (text ?? "").Split(new[] { ',', '\n' }, StringSplitOptions.RemoveEmptyEntries).Select(x => x.Trim()).Where(x => x.Length > 0 && x.Length <= 60).Distinct().Take(most).ToArray();
    }

    static IEnumerable<string> Lines(string text)
    {
        return (text ?? "").Split('\n').Select(x => x.Trim()).Where(x => x.Length > 0 && !x.StartsWith("#"));
    }

    // Reads the tiles out of the layout when it changes.
    void Sync()
    {
        if (seenRevision == Store.Revision) return;
        seenRevision = Store.Revision;
        var newStatus = new Dictionary<string, List<string>>();
        var newSources = new Dictionary<string, StatusSource>();
        var newMonitorTiles = new Dictionary<string, List<string>>();
        var newProblems = new Dictionary<string, List<string>>();
        var newMonitors = new Dictionary<string, Monitor_>();
        var newThreats = new Dictionary<string, ThreatTile>();
        var loud = new HashSet<string>();
        bool tools = false, figures = false;
        var panels = J.Get(Store.Config, "panels") as IDictionary<string, object>;
        var tiles = panels == null ? new List<object>() : panels.Values.SelectMany(p => J.A(p, "tiles")).ToList();
        foreach (var t in tiles)
        {
            var id = J.S(t, "id");
            switch (J.S(t, "type"))
            {
                case "itstatus":
                {
                    var ids = new List<string>();
                    var chosen = J.A(t, "services").OfType<string>().ToArray();
                    // The editor shows an empty list as everything ticked, so it means that here too.
                    if (chosen.Length == 0) chosen = builtIn.Select(b => b.Id).ToArray();
                    foreach (var b in builtIn.Where(b => chosen.Contains(b.Id)))
                    {
                        var s = b;
                        // AWS and N-able can be narrowed to some regions (N-able to some products too).
                        var regions = J.S(t, b.Id + "Regions").Trim();
                        var products = b.Id == "nable" ? J.S(t, "nableProducts").Trim() : "";
                        if (regions.Length > 0 || products.Length > 0)
                            s = new StatusSource { Id = b.Id + "-" + Hash((products.Length > 0 ? regions + "|" + products : regions).ToLowerInvariant()), Name = b.Name, Kind = b.Kind, Url = b.Url, Link = b.Link, Regions = regions, Products = products };
                        newSources[s.Id] = s;
                        ids.Add(s.Id);
                    }
                    foreach (var whole in Lines(J.S(t, "custom")).Take(MaxCustom))
                    {
                        // "Name, https://status.example.com regions=UK,EU products=..." (the options last, before the comma split).
                        var line = whole;
                        string pickRegions = "", pickProducts = "";
                        var opt = Regex.Match(line, @"\s(regions|products)=.*$", RegexOptions.IgnoreCase);
                        if (opt.Success)
                        {
                            line = line.Substring(0, opt.Index).Trim();
                            foreach (Match o in Regex.Matches(opt.Value, @"(regions|products)=(.*?)(?=\s+(?:regions|products)=|$)", RegexOptions.IgnoreCase))
                                if (o.Groups[1].Value.ToLowerInvariant() == "regions") pickRegions = o.Groups[2].Value.Trim(); else pickProducts = o.Groups[2].Value.Trim();
                        }
                        var comma = line.IndexOf(',');
                        var name = comma > 0 && !line.Substring(0, comma).Contains("://") ? line.Substring(0, comma).Trim() : "";
                        var address = (name.Length > 0 ? line.Substring(comma + 1) : line).Trim();
                        if (address.IndexOf("://") < 0) address = "https://" + address;
                        Uri u;
                        if (!Uri.TryCreate(address, UriKind.Absolute, out u) || u.Scheme != "https") continue;
                        var origin = u.GetLeftPart(UriPartial.Authority);
                        // Which kind of page it is (Statuspage, status.io or StatusDashboard) is found on the first read.
                        var picks = pickRegions.Length > 0 || pickProducts.Length > 0 ? "|" + pickRegions.ToLowerInvariant() + "|" + pickProducts.ToLowerInvariant() : "";
                        var s = new StatusSource { Id = "c-" + Hash(name + "|" + origin + picks), Name = name.Length > 0 ? name : u.Host, Kind = "custom", Url = origin, Link = origin, Regions = pickRegions, Products = pickProducts };
                        newSources[s.Id] = s;
                        ids.Add(s.Id);
                    }
                    newStatus[id] = ids;
                    if (!J.B(t, "quiet")) loud.UnionWith(ids);
                    break;
                }
                case "itmon":
                {
                    var keys = new List<string>();
                    var bad = new List<string>();
                    int n = 0;
                    foreach (var line in Lines(J.S(t, "monitors")))
                    {
                        n++;
                        var m = Parse(line);
                        if (m == null) { bad.Add("Line " + n + " was not understood"); continue; }
                        Monitor_ had;
                        if (newMonitors.TryGetValue(m.Key, out had)) { had.Quiet &= J.B(t, "quiet"); had.Certs |= J.B(t, "certs") && !J.B(t, "quiet"); }
                        else
                        {
                            if (newMonitors.Count >= MaxMonitors) { bad.Add("Only " + MaxMonitors + " monitors are checked"); break; }
                            m.Quiet = J.B(t, "quiet"); m.Certs = J.B(t, "certs") && !m.Quiet;
                            newMonitors[m.Key] = m;
                        }
                        keys.Add(m.Key);
                    }
                    newMonitorTiles[id] = keys;
                    newProblems[id] = bad;
                    break;
                }
                case "itthreats":
                {
                    var chosen = J.A(t, "sources").OfType<string>().ToArray();
                    newThreats[id] = new ThreatTile
                    {
                        Sources = chosen.Length > 0 ? chosen : new[] { "kev", "high", "nvd", "sonicwall", "radar" },
                        Vendors = Words(J.S(t, "vendors"), 20),
                        Keywords = Words(J.S(t, "keywords"), MaxKeywords)
                    };
                    // Pop-ups for new exploited vulnerabilities: on by default only once vendors are chosen.
                    var tile = newThreats[id];
                    var alerts = J.S(t, "alerts");
                    tile.Alerts = tile.Sources.Contains("kev") && (alerts == "on" || (alerts == "" && tile.Vendors.Length > 0));
                    // High scores: every new CVE scored this or more. "" pops up when one becomes exploited, "new" for new ones too.
                    double least;
                    if (double.TryParse(J.S(t, "minScore"), NumberStyles.Float, CultureInfo.InvariantCulture, out least)) tile.MinScore = Math.Max(4, Math.Min(10, least));
                    tile.HighAlerts = J.S(t, "highAlerts");
                    tile.Patch = J.B(t, "patch");
                    break;
                }
                case "ittools": tools = true; break;
                case "itmetrics": figures = true; break;
            }
        }
        lock (gate)
        {
            statusTiles = newStatus; sources = newSources; monitorTiles = newMonitorTiles; monitorProblems = newProblems;
            monitors = newMonitors; threatTiles = newThreats; wantTools = tools; wantMetrics = figures; loudStatus = loud;
            foreach (var gone in statusBad.Keys.Where(k => !loud.Contains(k)).ToList()) statusBad.Remove(gone); // turned on again, it starts afresh
            foreach (var gone in history.Keys.Where(k => !newMonitors.ContainsKey(k)).ToList())
            {
                history.Remove(gone);
                lock (jobs) jobs.Remove("m:" + gone); // put back later, it is checked at once
            }
        }
        watching = newMonitors.Count > 0 || loud.Count > 0 || newThreats.Values.Any(t => t.Alerts || (t.Sources.Contains("high") && t.HighAlerts != "off"));
    }

    // "Name, ping host every=30s" | "tcp host:443" | "https://site keyword=Welcome" | "dns example.com MX [expected]" | "tls host"
    static Monitor_ Parse(string line)
    {
        var name = "";
        var comma = line.IndexOf(',');
        if (comma > 0)
        {
            var left = line.Substring(0, comma).Trim();
            if (!left.Contains("://") && !Regex.IsMatch(left, @"^(ping|tcp|http|https|dns|tls|snmp|domain|support)\s", RegexOptions.IgnoreCase)) { name = left; line = line.Substring(comma + 1).Trim(); }
        }
        var keyword = "";
        var k = Regex.Match(line, @"(^|\s)keyword=(.+)$", RegexOptions.IgnoreCase);
        if (k.Success) { keyword = k.Groups[2].Value.Trim().Trim('"'); line = line.Substring(0, k.Index).Trim(); }
        int every = 0;
        var e = Regex.Match(line, @"(^|\s)every=(\d{1,5})(s|m|h)?(?=\s|$)", RegexOptions.IgnoreCase);
        if (e.Success)
        {
            var unit = e.Groups[3].Value.ToLowerInvariant();
            every = int.Parse(e.Groups[2].Value) * (unit == "m" ? 60 : unit == "h" ? 3600 : 1);
            line = line.Remove(e.Index, e.Length).Trim();
        }
        // SNMP only: which saved sign-in to use, and a single OID to show instead of the usual summary.
        var profile = "";
        var oid = "";
        var p = Regex.Match(line, @"(^|\s)profile=([\w\-]{1,40})(?=\s|$)", RegexOptions.IgnoreCase);
        if (p.Success) { profile = p.Groups[2].Value.ToLowerInvariant(); line = line.Remove(p.Index, p.Length).Trim(); }
        var o = Regex.Match(line, @"(^|\s)oid=\.?([0-2](\.\d{1,9}){2,60})(?=\s|$)", RegexOptions.IgnoreCase);
        if (o.Success) { oid = o.Groups[2].Value; line = line.Remove(o.Index, o.Length).Trim(); }
        var parts = line.Split(new[] { ' ', '\t' }, StringSplitOptions.RemoveEmptyEntries).ToList();
        if (parts.Count == 0) return null;
        var kind = parts[0].ToLowerInvariant();
        if (kind.StartsWith("http://") || kind.StartsWith("https://")) kind = "http";
        else if (kind == "ping" || kind == "tcp" || kind == "http" || kind == "https" || kind == "dns" || kind == "tls" || kind == "snmp" || kind == "domain" || kind == "support") { parts.RemoveAt(0); if (kind == "https") kind = "http"; }
        else return null;
        if (parts.Count == 0) return null;
        var target = parts[0];
        var m = new Monitor_ { Kind = kind, Keyword = "", Expect = "", Type = "", Target = target };
        if (kind == "http")
        {
            if (target.IndexOf("://") < 0) target = "https://" + target;
            Uri u;
            if (!Uri.TryCreate(target, UriKind.Absolute, out u) || (u.Scheme != "http" && u.Scheme != "https")) return null;
            m.Target = u.AbsoluteUri;
            m.Keyword = keyword;
        }
        else if (kind == "tcp" || kind == "tls")
        {
            string host; int port;
            if (!HostPort(target, kind == "tls" ? 443 : 0, out host, out port)) return null;
            m.Target = (host.Contains(":") ? "[" + host + "]" : host) + ":" + port;
        }
        else if (!ValidHost(target)) return null;
        if (kind == "domain" && !Regex.IsMatch(target, @"^[A-Za-z0-9\-]+(\.[A-Za-z0-9\-]+)+$")) return null;
        if (kind == "support") { if (parts.Count < 2 || !ValidHost(parts[1])) return null; m.Type = parts[1]; }
        if (kind == "snmp") { m.Type = profile; m.Expect = oid; }
        if (kind == "dns")
        {
            m.Type = parts.Count > 1 ? parts[1].ToUpperInvariant() : "A";
            if (!Dns_.Types.ContainsKey(m.Type)) return null;
            m.Expect = string.Join(" ", parts.Skip(2));
        }
        // A date is looked up once a day, whatever the line says.
        m.Every = m.Dated ? 86400 : Math.Max(10, Math.Min(86400, every > 0 ? every : kind == "tls" ? 3600 : 60));
        var shown = kind == "http" ? new Uri(m.Target).Host : kind == "support" ? m.Target + " " + m.Type : m.Target;
        m.Name = name.Length > 0 ? (name.Length > 60 ? name.Substring(0, 60) : name) : shown;
        m.Past = Hash(string.Join("|", new[] { m.Kind, m.Target, m.Type, m.Expect, m.Keyword })); // its history: kept when it is renamed or checked at another pace
        m.Key = Hash(string.Join("|", new[] { m.Kind, m.Target, m.Type, m.Expect, m.Keyword, m.Every.ToString(), m.Name }));
        return m;
    }

    static bool ValidHost(string host) { return host.Length > 0 && host.Length <= 253 && Regex.IsMatch(host, @"^[A-Za-z0-9._:\-%]+$") && !host.StartsWith("-"); }

    static bool HostPort(string text, int fallback, out string host, out int port)
    {
        port = fallback; host = text;
        var m = Regex.Match(text, @"^\[([^\]]+)\](?::(\d+))?$");
        if (m.Success) { host = m.Groups[1].Value; if (m.Groups[2].Success) int.TryParse(m.Groups[2].Value, out port); }
        else if (text.Count(c => c == ':') == 1)
        {
            var at = text.IndexOf(':');
            host = text.Substring(0, at);
            if (!int.TryParse(text.Substring(at + 1), out port)) return false;
        }
        return ValidHost(host) && port > 0 && port < 65536;
    }

    // ---------- Timers ----------
    class Job { public DateTime Next; public bool Busy; }
    readonly Dictionary<string, Job> jobs = new Dictionary<string, Job>();
    int running;

    // Starts work on its own thread when it is due. The work returns how many seconds until the next turn.
    void Due(string key, Func<int> work)
    {
        Job job;
        lock (jobs)
        {
            if (!jobs.TryGetValue(key, out job)) jobs[key] = job = new Job();
            if (job.Busy || DateTime.UtcNow < job.Next || running >= 8) return;
            job.Busy = true;
            running++;
        }
        new Thread(() =>
        {
            int wait = 60;
            try { wait = work(); }
            catch (Exception) { } // each job keeps its own error for the tile; messages can name hosts, so none are logged
            finally
            {
                lock (jobs) { job.Busy = false; job.Next = DateTime.UtcNow.AddSeconds(wait); running--; }
                Refresh();
            }
        }) { IsBackground = true, Name = "it check" }.Start();
    }

    // For what no pop-up needs: asked for while a screen shows an IT tile, and once at the start so the first look has it.
    bool Look(string key) { if (Shown) return true; lock (jobs) return !jobs.ContainsKey(key); }

    void Again(string key) { lock (jobs) { Job j; if (jobs.TryGetValue(key, out j)) j.Next = DateTime.MinValue; } }

    // ---------- The snapshot ----------
    protected override object Read()
    {
        Sync();
        List<Monitor_> mons; List<StatusSource> pages; List<ThreatTile> threats; bool tools, figures;
        lock (gate) { mons = monitors.Values.ToList(); pages = sources.Values.ToList(); threats = threatTiles.Values.ToList(); tools = wantTools; figures = wantMetrics; }
        foreach (var m in mons) { var one = m; Due("m:" + m.Key, () => Check(one)); }
        foreach (var s in pages) { var one = s; Due("s:" + s.Id, () => FetchStatus(one)); }
        var use = new HashSet<string>(threats.SelectMany(t => t.Sources));
        if (use.Contains("kev") || use.Contains("high")) Due("kev", FetchKev); // high scores show which are exploited
        if (use.Contains("high")) Due("high", FetchHigh);
        if (use.Contains("sonicwall") && Look("sonicwall")) Due("sonicwall", FetchSonicWall);
        var token = Store.Secret("radarToken");
        if (use.Contains("radar") && token.Length > 0 && Look("radar")) Due("radar", FetchRadar);
        // NVD allows five requests in half a minute without a key: one keyword at a time.
        foreach (var word in threats.Where(t => t.Sources.Contains("nvd")).SelectMany(t => t.Keywords).Distinct(StringComparer.OrdinalIgnoreCase))
        { var one = word; if (Look("nvd:" + word.ToLowerInvariant())) Due("nvd:" + word.ToLowerInvariant(), () => FetchNvd(one)); }
        if (threats.Any(t => t.Patch) && Shown) Due("msrc", FetchPatches);
        if (threats.Count > 0 && Shown) Due("epss", FetchEpss);
        if (tools && Look("ip")) Due("ip", FetchIp);
        if (figures && Look("metrics")) Due("metrics", FetchMetrics);

        lock (gate)
        {
            PausesOver(DateTime.UtcNow);
            var status = sources.Keys.ToDictionary(id => id, id => (object)(statuses.ContainsKey(id) ? statuses[id].View : J.O("id", id, "name", sources[id].Name, "level", "wait", "text", "Checking...", "items", new object[0], "link", sources[id].Link)));
            var mon = new Dictionary<string, object>();
            foreach (var m in monitors.Values)
            {
                History h;
                history.TryGetValue(m.Key, out h);
                mon[m.Key] = J.O("name", m.Name, "kind", m.Kind, "target", m.Target, "every", m.Every,
                    "state", h == null ? "wait" : h.State, "ms", h == null ? -1 : h.Ms, "detail", h == null ? "Checking..." : h.Detail,
                    "since", h == null ? null : (object)h.Since, "at", h == null ? null : (object)h.At,
                    "history", h == null ? new int[0] : h.Recent.ToArray(), "rows", h == null ? null : h.Rows, "quiet", m.Quiet, "paused", ItHistory.Paused("m:" + m.Past), "uptime", ItHistory.Uptime(m.Past, DateTime.UtcNow));
            }
            return J.O("status", status, "statusTiles", statusTiles, "monitors", mon, "monitorTiles", monitorTiles, "problems", monitorProblems,
                "past", sources.Keys.ToDictionary(id => id, id => (object)ItHistory.Incidents(id)), "events", events.ToArray(), "snmpProfiles", SnmpProfiles().Keys.ToArray(), "threats", threatTiles.ToDictionary(kv => kv.Key, kv => Threats(kv.Value)),
                "radarConnected", token.Length > 0, "tools", tools ? ToolsView() : null,
                "metrics", figures ? MetricsView() : null, "loud", loudStatus.ToArray(), "wakes", mons.Count > 0 || tools ? ItMore.Devices() : null,
                "paused", sources.Keys.Where(id => ItHistory.Paused("s:" + id) != null).ToDictionary(id => id, id => ItHistory.Paused("s:" + id)));
        }
    }

    // ---------- Fetching ----------
    internal static string Get(string url, string bearer = null)
    {
        var r = (HttpWebRequest)WebRequest.Create(url);
        r.Timeout = r.ReadWriteTimeout = 15000;
        r.UserAgent = "XeneonControlCenter/1.0";
        r.AutomaticDecompression = DecompressionMethods.GZip | DecompressionMethods.Deflate;
        if (bearer != null) r.Headers["Authorization"] = "Bearer " + bearer;
        using (var res = r.GetResponse())
        using (var s = res.GetResponseStream())
        using (var ms = new MemoryStream())
        {
            var buffer = new byte[65536];
            int n;
            while ((n = s.Read(buffer, 0, buffer.Length)) > 0)
            {
                ms.Write(buffer, 0, n);
                if (ms.Length > 12 << 20) throw new InvalidDataException("The answer was too big.");
            }
            ms.Position = 0;
            using (var reader = new StreamReader(ms, Encoding.UTF8, true)) return reader.ReadToEnd(); // AWS answers in UTF-16
        }
    }

    static string Short(string s, int most)
    {
        s = WebUtility.HtmlDecode(Regex.Replace(s ?? "", "<[^>]+>", " "));
        s = Regex.Replace(s, @"\s+", " ").Trim();
        return s.Length > most ? s.Substring(0, most - 1) + "…" : s;
    }

    static DateTime When(string text)
    {
        DateTime d;
        return DateTime.TryParse(text, CultureInfo.InvariantCulture, DateTimeStyles.AdjustToUniversal | DateTimeStyles.AssumeUniversal, out d) ? d : DateTime.MinValue;
    }

    static string Day(DateTime d) { return d == DateTime.MinValue ? "" : d.ToLocalTime().ToString("d MMM", CultureInfo.InvariantCulture); }
    static long UnixMs(DateTime d) { return (long)(d.ToUniversalTime() - new DateTime(1970, 1, 1)).TotalMilliseconds; }

    // ---------- Service status ----------
    class Status_ { public object View; public DateTime Good; }
    readonly Dictionary<string, Status_> statuses = new Dictionary<string, Status_>();
    static readonly string[] levels = { "ok", "maint", "minor", "major" };
    static string Worse(string a, string b) { return Array.IndexOf(levels, b) > Array.IndexOf(levels, a) ? b : a; }

    static object Item(string title, string sub, string link) { return J.O("title", Short(title, 140), "sub", Short(sub, 200), "link", link != null && link.StartsWith("https://") ? link : null); }

    int FetchStatus(StatusSource s)
    {
        var items = new List<object>();
        string level = "ok", text = "All systems operational";
        try
        {
            if (s.Kind == "custom") s = Resolve(s);
            switch (s.Kind)
            {
                case "statuspage":
                {
                    var j = J.Parse(Get(s.Url));
                    var indicator = J.S(j, "status.indicator");
                    if (indicator == "") throw new InvalidDataException("Not a status page.");
                    level = indicator == "none" ? "ok" : indicator == "maintenance" ? "maint" : indicator == "minor" ? "minor" : "major";
                    text = J.S(j, "status.description");
                    foreach (var i in J.A(j, "incidents").Take(8))
                        items.Add(Item(J.S(i, "name"), J.S(i, "status").Replace('_', ' ') + " · " + Day(When(J.S(i, "created_at"))), J.S(i, "shortlink")));
                    foreach (var c in J.A(j, "components").Where(c => J.S(c, "status") != "operational" && !J.B(c, "group")).Take(8))
                        items.Add(Item(J.S(c, "name"), J.S(c, "status").Replace('_', ' '), null));
                    break;
                }
                case "slack":
                {
                    var j = J.Parse(Get(s.Url));
                    if (J.S(j, "status") == "") throw new InvalidDataException("Not Slack's status.");
                    foreach (var i in J.A(j, "active_incidents").Take(8))
                    {
                        var type = J.S(i, "type");
                        level = Worse(level, type == "outage" ? "major" : type == "incident" ? "minor" : "ok");
                        items.Add(Item(J.S(i, "title"), type + " · " + Day(When(J.S(i, "date_created"))), J.S(i, "url")));
                    }
                    if (level != "ok") text = level == "major" ? "Outage" : "Incident";
                    else if (items.Count > 0) text = "Running, with a notice";
                    break;
                }
                case "m365":
                {
                    // The public page covers the consumer services and whether the admin center is up, not a company's own tenant.
                    var home = J.Parse(Get(s.Url + "m365Consumer")) as object[];
                    var admin = J.Parse(Get(s.Url + "mac"));
                    if (home == null) throw new InvalidDataException("Not Microsoft's status.");
                    foreach (var x in home.Where(x => J.S(x, "Status") != "Operational"))
                    { level = "minor"; items.Add(Item(J.S(x, "ServiceDisplayName"), J.S(x, "Status") + " " + J.S(x, "Title"), null)); }
                    if (J.S(admin, "Status") != "Available") { level = "major"; items.Add(Item("Microsoft 365 admin center", J.S(admin, "Status") + " · " + J.S(admin, "Message"), null)); }
                    text = level == "ok" ? "No public incidents" : items.Count + " service" + (items.Count == 1 ? "" : "s") + " with problems";
                    break;
                }
                case "azure":
                {
                    foreach (XmlNode i in Rss(Get(s.Url)).Take(8))
                    { level = "minor"; items.Add(Item(Child(i, "title"), Child(i, "description"), Child(i, "link"))); }
                    text = items.Count == 0 ? "No active events" : items.Count + " active event" + (items.Count == 1 ? "" : "s");
                    break;
                }
                case "aws":
                {
                    var list = J.Parse(Get(s.Url)) as object[];
                    if (list == null) throw new InvalidDataException("Not AWS's events.");
                    var regions = Words(s.Regions, 20);
                    foreach (var e in list.Where(e => J.S(e, "status") != "0"
                        && (regions.Length == 0 || regions.Any(r => J.S(e, "region_name").IndexOf(r, StringComparison.OrdinalIgnoreCase) >= 0 || J.S(e, "region_name") == ""))))
                    {
                        var code = J.S(e, "status");
                        level = Worse(level, code == "3" ? "major" : code == "2" ? "minor" : "ok");
                        long at;
                        items.Add(Item(J.S(e, "summary"), J.S(e, "region_name") + " · " + J.S(e, "service_name") + (long.TryParse(J.S(e, "date"), out at) ? " · since " + Day(new DateTime(1970, 1, 1, 0, 0, 0, DateTimeKind.Utc).AddSeconds(at)) : ""), null));
                    }
                    text = items.Count == 0 ? "No open events" : items.Count + " open event" + (items.Count == 1 ? "" : "s");
                    items = items.Take(10).ToList();
                    break;
                }
                case "google":
                {
                    var list = J.Parse(Get(s.Url)) as object[];
                    if (list == null) throw new InvalidDataException("Not Google's incidents.");
                    var root = s.Id == "gcloud" ? "https://status.cloud.google.com/" : "https://www.google.com/appsstatus/dashboard/";
                    foreach (var i in list.Where(i => J.S(i, "end") == "").Take(8))
                    {
                        var impact = J.S(i, "status_impact");
                        level = Worse(level, impact == "SERVICE_OUTAGE" ? "major" : impact == "SERVICE_INFORMATION" ? "ok" : "minor");
                        var affected = string.Join(", ", J.A(i, "affected_products").Take(4).Select(p => J.S(p, "title")));
                        items.Add(Item(Regex.Replace(J.S(i, "external_desc"), @"[*#_`]|^\s*Title\s*", " "), (affected == "" ? J.S(i, "service_name") : affected) + " · since " + Day(When(J.S(i, "begin"))), root + J.S(i, "uri")));
                    }
                    text = items.Count == 0 ? "No open incidents" : items.Count + " open incident" + (items.Count == 1 ? "" : "s");
                    break;
                }
                case "statusio": text = StatusIo(s, items, ref level); break;
                case "statusdashboard": text = StatusDashboard(s, items, ref level); break;
            }
        }
        catch (Exception e)
        {
            lock (gate)
            {
                Status_ old;
                // One missed answer is not news; after a quarter of an hour the old state is no longer trusted.
                if (statuses.TryGetValue(s.Id, out old) && (DateTime.UtcNow - old.Good).TotalMinutes < 15) return 60;
                statuses[s.Id] = new Status_ { View = J.O("id", s.Id, "name", s.Name, "level", "unknown", "text", e is InvalidDataException || e is ArgumentException ? "That is not a status page this can read" : "Could not reach the status page", "items", new object[0], "link", s.Link) };
            }
            return 90;
        }
        lock (gate) Notice(s.Id, s.Name, level, text);
        ItHistory.Service(s.Id, level == "minor" || level == "major", Short(text, 80), DateTime.UtcNow);
        lock (gate) statuses[s.Id] = new Status_ { Good = DateTime.UtcNow, View = J.O("id", s.Id, "name", s.Name, "level", level, "text", Short(text, 80), "items", items.ToArray(), "link", s.Link) };
        return 150;
    }

    // A page added by hand: a Statuspage site answers /api/v2/summary.json; a status.io page names its id in its HTML;
    // a StatusDashboard page loads its data from /api/v1/private/dashboard/data/ (what the page itself reads, no sign-in).
    // Found once per page and kept.
    readonly Dictionary<string, StatusSource> resolved = new Dictionary<string, StatusSource>();

    StatusSource Resolve(StatusSource s)
    {
        StatusSource r;
        lock (gate) if (resolved.TryGetValue(s.Id, out r)) return r;
        string kind = null, url = null;
        try
        {
            if (J.S(J.Parse(Get(s.Link + "/api/v2/summary.json")), "status.indicator") != "") { kind = "statuspage"; url = s.Link + "/api/v2/summary.json"; }
        }
        catch (Exception) { } // not a Statuspage site (or not reachable: the page itself is tried next)
        if (kind == null)
        {
            var html = Get(s.Link + "/");
            var id = Regex.Match(html, @"statuspage_id:\s*""([0-9a-f]{24})""");
            if (id.Success) { kind = "statusio"; url = "https://api.status.io/1.0/status/" + id.Groups[1].Value; }
            else if (html.Contains("static-assets/react/dashboards")) { kind = "statusdashboard"; url = s.Link + "/api/v1/private/dashboard/data/"; }
            else throw new InvalidDataException("Not a status page this can read.");
        }
        r = new StatusSource { Id = s.Id, Name = s.Name, Kind = kind, Url = url, Link = s.Link, Regions = s.Regions, Products = s.Products };
        lock (gate) resolved[s.Id] = r;
        return r;
    }

    // A region or product typed in the tile's settings, matched anywhere in a name ("EU", "UK", "N-central").
    static bool Picked(string[] words, string name)
    {
        return words.Length == 0 || words.Any(w => name.IndexOf(w, StringComparison.OrdinalIgnoreCase) >= 0);
    }

    // Planned work starting within this many hours is listed, without changing the level.
    const int SoonHours = 48;

    // status.io: components, each in several regions ("containers"), with status codes 100 operational, 200 planned
    // maintenance, 300 degraded performance, 400 partial disruption, 500 disruption and 600 security event.
    static string StatusIo(StatusSource s, List<object> items, ref string level)
    {
        var j = J.Get(J.Parse(Get(s.Url)), "result");
        if (J.Get(j, "status_overall") == null) throw new InvalidDataException("Not a status.io page.");
        var regions = Words(s.Regions, 10);
        Func<string, string> grade = c => c == "200" ? "maint" : c == "300" || c == "400" ? "minor" : c == "500" || c == "600" ? "major" : "ok";
        var covered = new HashSet<string>(); // "component|region" an incident already names
        foreach (var i in J.A(j, "incidents"))
        {
            var where = J.A(i, "containers_affected").Select(c => J.S(c, "name")).Where(x => x != "").ToList();
            if (regions.Length > 0 && where.Count > 0 && !where.Any(w => Picked(regions, w))) continue;
            var last = J.A(i, "messages").LastOrDefault();
            var state = J.S(last, "state"); // 100 investigating, 200 identified, 300 monitoring
            level = Worse(level, last == null ? "minor" : grade(J.S(last, "status")));
            var parts = J.A(i, "components_affected").Select(c => J.S(c, "name")).Where(x => x != "").ToList();
            foreach (var p in parts) foreach (var w in where) covered.Add(p + "|" + w);
            var what = string.Join(", ", parts.Take(3));
            items.Add(Item(J.S(i, "name"), string.Join(" · ", new[] { what, string.Join(", ", where.Take(4)), state == "300" ? "monitoring" : state == "200" ? "identified" : "investigating", "since " + Day(When(J.S(i, "datetime_open"))) }.Where(x => x != "")), s.Link));
        }
        // Components not running, region by region (an incident above may already cover them).
        foreach (var c in J.A(j, "status"))
            foreach (var r in J.A(c, "containers").Where(r => J.S(r, "status_code") != "100" && Picked(regions, J.S(r, "name"))))
            {
                var g = grade(J.S(r, "status_code"));
                level = Worse(level, g);
                if (items.Count < 12 && !covered.Contains(J.S(c, "name") + "|" + J.S(r, "name"))) items.Add(Item(J.S(c, "name") + " (" + J.S(r, "name") + ")", J.S(r, "status"), null));
            }
        // Maintenance names its regions the same way as incidents.
        Func<object, bool> here = m => { var w = J.A(m, "containers_affected").Select(c => J.S(c, "name")).Where(x => x != "").ToList(); return regions.Length == 0 || w.Count == 0 || w.Any(x => Picked(regions, x)); };
        foreach (var m in J.A(j, "maintenance.active").Where(here))
        {
            level = Worse(level, "maint");
            items.Add(Item(J.S(m, "name"), "Maintenance under way", s.Link));
        }
        foreach (var m in J.A(j, "maintenance.upcoming").Where(here))
        {
            var start = When(J.S(m, "datetime_planned_start"));
            var end = When(J.S(m, "datetime_planned_end"));
            if ((start != DateTime.MinValue && (start - DateTime.UtcNow).TotalHours > SoonHours) || (end != DateTime.MinValue && end < DateTime.UtcNow)) continue;
            items.Add(Item(J.S(m, "name"), "Planned · " + (start == DateTime.MinValue ? "soon" : start.ToLocalTime().ToString("ddd d MMM HH:mm", CultureInfo.InvariantCulture)), s.Link));
        }
        // The page's own words ("Partial Service Disruption") when it covers every region; they can be about other regions.
        var overall = J.S(j, "status_overall.status");
        return regions.Length == 0 && (level == "minor" || level == "major") && overall != "" && overall != "Operational" ? overall : Summary(level, items.Count);
    }

    // StatusDashboard (N-able): services named "Product (Region)" in region groups. Service status 0 operational,
    // 1 maintenance, 2 incident, 3 both. Events: incident, maintenance (under way) and maintenance_planned, with times in
    // UTC (the page's own setting).
    static string StatusDashboard(StatusSource s, List<object> items, ref string level)
    {
        var root = J.A(J.Parse(Get(s.Url)), "objects").FirstOrDefault();
        if (root == null || J.Get(root, "services") == null) throw new InvalidDataException("Not a StatusDashboard page.");
        var regions = Words(s.Regions, 10);
        var products = Words(s.Products, 10);
        // Global services (sign-in, billing, support) belong to every region.
        var mine = new HashSet<string>(J.A(root, "services")
            .Where(x => (J.S(x, "group") == "Global" || Picked(regions, J.S(x, "group"))) && Picked(products, J.S(x, "name")))
            .Select(x => J.S(x, "name")));
        var events = J.Get(root, "events");
        Func<object, bool> ours = e => J.A(e, "services").OfType<string>().Any(mine.Contains);
        Func<object, string> title = e =>
        {
            // Events carry no title: the first line of the description is the heading.
            var first = Regex.Replace(J.S(e, "description"), @"[*#_`\[\]]", "").Split('\n').Select(x => x.Trim()).FirstOrDefault(x => x != "") ?? "";
            return first != "" ? first : string.Join(", ", J.A(e, "services").OfType<string>().Take(2));
        };
        Func<object, string> what = e => { var list = J.A(e, "services").OfType<string>().Where(mine.Contains).ToList(); return list.Count <= 2 ? string.Join(", ", list) : list[0] + " and " + (list.Count - 1) + " more"; };
        foreach (var e in J.A(events, "incident").Where(ours))
        {
            var sev = J.S(e, "severity.sev_value");
            level = Worse(level, Regex.IsMatch(sev, "outage|major|critical|down", RegexOptions.IgnoreCase) ? "major" : "minor");
            items.Add(Item(title(e), string.Join(" · ", new[] { what(e), sev, J.S(e, "status"), "since " + Day(When(J.S(e, "start"))) }.Where(x => x != "")), s.Link));
        }
        foreach (var e in J.A(events, "maintenance").Where(ours))
        {
            level = Worse(level, "maint");
            items.Add(Item(title(e), what(e) + " · maintenance under way", s.Link));
        }
        foreach (var e in J.A(events, "maintenance_planned").Where(ours))
        {
            var start = When(J.S(e, "start"));
            var end = When(J.S(e, "end"));
            if (start == DateTime.MinValue || (start - DateTime.UtcNow).TotalHours > SoonHours || (end != DateTime.MinValue && end < DateTime.UtcNow)) continue;
            items.Add(Item(title(e), what(e) + " · planned " + start.ToLocalTime().ToString("ddd d MMM HH:mm", CultureInfo.InvariantCulture), s.Link));
        }
        // A service marked down with no event listed (the page can show either first).
        foreach (var x in J.A(root, "services").Where(x => mine.Contains(J.S(x, "name")) && J.S(x, "status") != "0"))
        {
            var code = J.S(x, "status");
            level = Worse(level, code == "1" ? "maint" : "minor");
            if (items.Count < 12 && !items.Any(i => J.S(i, "sub").Contains(J.S(x, "name")))) items.Add(Item(J.S(x, "name"), code == "1" ? "Maintenance" : code == "3" ? "Incident and maintenance" : "Incident", null));
        }
        if (mine.Count == 0) return "No services match this tile's N-able settings";
        return Summary(level, items.Count);
    }

    static string Summary(string level, int count)
    {
        if (level == "major") return "Outage";
        if (level == "minor") return "Incident";
        if (level == "maint") return "Maintenance under way";
        return count > 0 ? "Running · maintenance planned" : "All systems operational";
    }

    static List<XmlNode> Rss(string text)
    {
        var doc = new XmlDocument { XmlResolver = null };
        using (var reader = XmlReader.Create(new StringReader(text.TrimStart('\uFEFF')), new XmlReaderSettings { DtdProcessing = DtdProcessing.Prohibit, XmlResolver = null }))
            doc.Load(reader);
        if (doc.DocumentElement == null || doc.DocumentElement.Name != "rss") throw new InvalidDataException("Not a feed.");
        return doc.SelectNodes("/rss/channel/item").Cast<XmlNode>().ToList();
    }

    static string Child(XmlNode n, string name) { var c = n[name]; return c == null ? "" : c.InnerText; }

    // ---------- Monitors ----------
    class History { public string State = "wait", Detail = ""; public int Ms = -1, Fails; public long Since, At; public object[] Rows; public readonly Queue<int> Recent = new Queue<int>(); }
    readonly Dictionary<string, History> history = new Dictionary<string, History>();
    readonly List<object> events = new List<object>();
    long eventNumber = UnixMs(DateTime.UtcNow);

    // Pop-ups for the panel, numbered so each screen shows each one once. Called inside gate.
    void Alert(string kind, string key, bool bad, string word, string line, string sub, object[] items)
    {
        events.Add(J.O("seq", ++eventNumber, "kind", kind, "key", key, "bad", bad, "word", word, "line", line, "sub", sub, "items", items));
        if (events.Count > 20) events.RemoveAt(0);
    }

    // A pinned service going from running to an incident, or back. The first answer after a start only records where it
    // stands, and an answer that could not be read changes nothing. Called inside gate.
    void Notice(string id, string name, string level, string text)
    {
        if (!sources.ContainsKey(id) || !loudStatus.Contains(id)) return;
        bool bad = level == "minor" || level == "major", was;
        var pause = ItHistory.Paused("s:" + id);
        if (pause == 0 && !bad) ItHistory.Pause("s:" + id, null, DateTime.UtcNow); // paused until it is back, and it is
        if (statusBad.TryGetValue(id, out was) && was != bad && (pause == null || (pause == 0 && !bad)))
            Alert("status", id, bad, !bad ? "RECOVERED" : level == "major" ? "OUTAGE" : "INCIDENT", name, Short(text, 80), null);
        statusBad[id] = bad;
    }

    // A pause that has run out: pop-ups go on again, and one says so if it is still not right. Called inside gate.
    void PausesOver(DateTime now)
    {
        foreach (var id in ItHistory.PausesOver(now))
        {
            var m = monitors.Values.FirstOrDefault(x => "m:" + x.Past == id && !x.Quiet && history.ContainsKey(x.Key) && history[x.Key].State == "down");
            if (m != null) Alert("monitor", m.Key, true, "STILL DOWN", m.Name, history[m.Key].Detail, null);
            bool bad;
            var s = id.Substring(2);
            if (id.StartsWith("s:") && sources.ContainsKey(s) && statusBad.TryGetValue(s, out bad) && bad) Alert("status", s, true, "STILL IN TROUBLE", sources[s].Name, "The pause has ended", null);
        }
    }

    // Entries CISA has added since this run first read the list. Each is remembered, so it pops up once; what was
    // already listed at start-up never does. Called inside gate.
    HashSet<string> kevSeen;
    void NoticeKev(List<Threat> list)
    {
        if (kevSeen == null) { kevSeen = new HashSet<string>(list.Select(x => x.Id)); return; }
        var fresh = list.Where(x => kevSeen.Add(x.Id)).ToList();
        var wanted = fresh.Where(x => threatTiles.Values.Any(t => t.Alerts && Matches(x, t.Vendors))).ToList();
        NoticeExploited(fresh.Except(wanted).ToList());
        if (wanted.Count == 0) return;
        Alert("threat", wanted[0].Id, true, "NEW EXPLOITED", wanted.Count == 1 ? wanted[0].Title : wanted.Count + " new vulnerabilities",
            wanted.Count == 1 ? wanted[0].Id : string.Join(", ", wanted.Take(3).Select(x => x.Id)), wanted.Take(10).Select(x => Row(x, "kev")).ToArray());
    }

    // A watched high-score CVE that CISA has just listed as exploited. Called inside gate.
    void NoticeExploited(List<Threat> fresh)
    {
        Threat h;
        var hit = fresh.Where(x => high.TryGetValue(x.Id, out h) && threatTiles.Values.Any(t => t.Sources.Contains("high") && t.HighAlerts != "off" && h.Score >= t.MinScore)).ToList();
        if (hit.Count == 0) return;
        Alert("threat", hit[0].Id, true, "NOW EXPLOITED", hit.Count == 1 ? hit[0].Title : hit.Count + " high-score CVEs are now exploited",
            string.Join(", ", hit.Take(3).Select(x => x.Id + " · " + high[x.Id].Score.ToString("0.0", CultureInfo.InvariantCulture))),
            hit.Take(10).Select(x => Row(high[x.Id], "high", true)).ToArray());
    }

    // New CVEs at or above a tile's score, for tiles that asked for them: one pop-up for each check. Called inside gate.
    void NoticeHigh(List<Threat> fresh)
    {
        var tiles = threatTiles.Values.Where(t => t.Sources.Contains("high") && t.HighAlerts == "new").ToList();
        if (tiles.Count == 0) return;
        var wanted = fresh.Where(x => tiles.Any(t => x.Score >= t.MinScore)).OrderByDescending(x => x.Score).ToList();
        if (wanted.Count == 0) return;
        var least = tiles.Min(t => t.MinScore).ToString("0.0", CultureInfo.InvariantCulture);
        Alert("threat", wanted[0].Id, true, "NEW CVE", wanted.Count == 1 ? wanted[0].Title : wanted.Count + " new CVEs scored " + least + " or more",
            string.Join(", ", wanted.Take(3).Select(x => x.Id + " · " + x.Score.ToString("0.0", CultureInfo.InvariantCulture))),
            wanted.Take(10).Select(x => Row(x, "high", kevIds.Contains(x.Id))).ToArray());
    }

    // A certificate running out, for tiles that chose this pop-up. Called inside gate.
    void CertSoon(Monitor_ m, int days, string detail)
    {
        if (m.Certs && ItHistory.CertDue(m.Past, days, DateTime.UtcNow)) Alert("monitor", m.Key, true, "EXPIRES SOON", m.Name, detail, null);
    }

    static bool Matches(Threat x, string[] vendors)
    {
        return vendors.Length == 0 || vendors.Any(v => Regex.IsMatch(x.Vendor, @"(?i)(^|\W)" + Regex.Escape(v) + @"($|\W)"));
    }

    class Result { public bool Up, Warn; public int Ms, Days = -1; public string Detail; public object[] Rows; }

    static Result Fail(string why) { return new Result { Up = false, Ms = -1, Detail = why }; }

    // One try at a monitor. Nothing is remembered or said.
    static Result Try(Monitor_ m)
    {
        Result r;
        try
        {
            switch (m.Kind)
            {
                case "ping": r = PingCheck(m); break;
                case "tcp": r = TcpCheck(m); break;
                case "http": r = HttpCheck(m); break;
                case "dns": r = DnsCheck(m); break;
                case "snmp": r = SnmpCheck(m); break;
                default: r = TlsCheck(m); break;
            }
        }
        catch (Exception e)
        {
            while (e.InnerException != null) e = e.InnerException;
            var socket = e as SocketException;
            r = Fail(socket != null ? SocketWords(socket.SocketErrorCode) : e is TimeoutException ? "No answer in time" : "Check failed");
        }
        return r;
    }

    // A date that runs out (a domain, a product's support). Nobody answering is not an outage: what was known stays up.
    int Dated(Monitor_ m)
    {
        var d = m.Kind == "domain" ? ItMore.Domain(m.Target) : ItMore.Support(m.Target, m.Type);
        lock (gate)
        {
            if (!monitors.ContainsKey(m.Key)) return m.Every;
            History h;
            if (!history.TryGetValue(m.Key, out h)) history[m.Key] = h = new History();
            var now = UnixMs(DateTime.UtcNow);
            if (!d.Read) { if (h.State == "wait") { h.At = now; h.Detail = d.Detail + ", trying again in an hour"; } return 3600; }
            h.At = now;
            h.Detail = d.Detail;
            var state = d.Warn ? "warn" : "up";
            if (state != h.State) { h.State = state; h.Since = now; }
            if (d.Days >= 0 && ItHistory.Paused("m:" + m.Past) == null) CertSoon(monitors[m.Key], d.Days, d.Detail);
        }
        return m.Every;
    }

    object Diagnose(Monitor_ m)
    {
        string host = m.Target;
        int port = 0;
        if (m.Kind == "http") { var u = new Uri(m.Target); host = u.DnsSafeHost; port = u.Port; }
        else if (m.Kind == "tcp" || m.Kind == "tls") HostPort(m.Target, 0, out host, out port);
        return ItMore.Diagnose(host, port, () => { var r = Try(m); return new KeyValuePair<bool, string>(r.Up, r.Detail); });
    }

    int Check(Monitor_ m)
    {
        if (m.Dated) return Dated(m);
        var r = Try(m);
        int fails = 0;
        ItHistory.Check(m.Past, r.Up, DateTime.UtcNow);
        lock (gate)
        {
            if (!monitors.ContainsKey(m.Key)) return m.Every;
            History h;
            if (!history.TryGetValue(m.Key, out h)) history[m.Key] = h = new History();
            var now = UnixMs(DateTime.UtcNow);
            h.At = now;
            h.Rows = r.Rows ?? (r.Up ? null : h.Rows);
            h.Recent.Enqueue(r.Up ? Math.Max(0, r.Ms) : -1);
            while (h.Recent.Count > 60) h.Recent.Dequeue();
            h.Fails = r.Up ? 0 : h.Fails + 1;
            fails = h.Fails;
            h.Ms = r.Up ? r.Ms : -1;
            // A single lost reply is not an outage: down only after two in a row.
            var state = r.Up ? (r.Warn ? "warn" : "up") : h.Fails >= 2 ? "down" : h.State == "wait" ? "wait" : h.State;
            var pause = ItHistory.Paused("m:" + m.Past);
            if (pause == 0 && r.Up) ItHistory.Pause("m:" + m.Past, null, DateTime.UtcNow); // paused until it is back, and it is
            h.Detail = r.Up || state == "down" ? r.Detail : r.Detail + ", checking again";
            if (state != h.State)
            {
                bool down = state == "down", back = h.State == "down";
                if ((down || back) && !monitors[m.Key].Quiet && (pause == null || (pause == 0 && back)))
                {
                    Alert("monitor", m.Key, down, down ? "DOWN" : "BACK UP", m.Name, down ? r.Detail : "after " + Span(now - h.Since), null);
                }
                h.State = state;
                h.Since = now;
            }
            if (r.Up && r.Days >= 0 && pause == null) CertSoon(monitors[m.Key], r.Days, r.Detail);
        }
        // Look again soon after a first failure, so a real outage is confirmed quickly.
        return fails == 1 ? Math.Min(10, m.Every) : m.Every;
    }

    // ---------- SNMP ----------
    // Sign-ins are kept by name, encrypted (DPAPI), never in the layout. No profile means community "public".
    static Dictionary<string, object> SnmpProfiles()
    {
        var text = Store.Secret("snmp");
        var all = text.Length > 0 ? J.Parse(text) as IDictionary<string, object> : null;
        return all == null ? new Dictionary<string, object>() : new Dictionary<string, object>(all);
    }

    static SnmpLogin Login(string name)
    {
        var login = new SnmpLogin();
        object saved;
        if (!SnmpProfiles().TryGetValue(name.Length > 0 ? name : "default", out saved))
        {
            if (name.Length > 0) throw new SnmpException("No sign-in called \"" + name + "\": add it in the tile's settings");
            return login;
        }
        login.Version = J.S(saved, "version"); login.Community = J.S(saved, "community"); login.User = J.S(saved, "user");
        login.Auth = J.S(saved, "auth"); login.AuthPass = J.S(saved, "authPass"); login.Priv = J.S(saved, "priv"); login.PrivPass = J.S(saved, "privPass");
        return login;
    }

    static Result SnmpCheck(Monitor_ m)
    {
        try
        {
            var watch = Stopwatch.StartNew();
            using (var snmp = new Snmp(m.Target, Login(m.Type)))
            {
                var first = snmp.Get("1.3.6.1.2.1.1.3.0");
                var ms = (int)watch.ElapsedMilliseconds;
                var seen = snmp.Look(m.Expect);
                return new Result { Up = true, Warn = seen.Warn, Ms = ms, Detail = seen.Detail, Rows = seen.Rows.Select(x => J.O("name", x.Name, "value", x.Value, "level", x.Level)).ToArray() };
            }
        }
        catch (SnmpException e) { return Fail(e.Message); }
    }

    static object SaveSnmp(object a)
    {
        var name = J.S(a, "name").Trim().ToLowerInvariant();
        if (name.Length == 0) name = "default";
        if (!Regex.IsMatch(name, @"^[\w\-]{1,40}$")) throw new ArgumentException("Use letters, numbers and dashes for the name.");
        var all = SnmpProfiles();
        if (J.B(a, "remove")) all.Remove(name);
        else
        {
            var version = J.S(a, "version");
            var auth = J.S(a, "auth");
            var priv = J.S(a, "priv");
            if (version != "1" && version != "2c" && version != "3") throw new ArgumentException("Choose a version.");
            if (version == "3" && J.S(a, "user").Trim().Length == 0) throw new ArgumentException("Version 3 needs a user name.");
            if (version != "3" && J.S(a, "community").Length == 0) throw new ArgumentException("Type the community name.");
            if (version == "3" && auth.Length > 0 && J.S(a, "authPass").Length < 8) throw new ArgumentException("SNMP passwords are at least 8 characters.");
            if (version == "3" && priv.Length > 0 && (auth.Length == 0 || J.S(a, "privPass").Length < 8)) throw new ArgumentException("Encryption needs authentication and an 8 character password.");
            all[name] = J.O("version", version, "community", J.S(a, "community"), "user", J.S(a, "user").Trim(),
                "auth", version == "3" ? auth : "", "authPass", J.S(a, "authPass"), "priv", version == "3" ? priv : "", "privPass", J.S(a, "privPass"));
            if (all.Count > 20) throw new ArgumentException("That is more sign-ins than are kept.");
        }
        Store.SetSecret("snmp", J.Text(all));
        return null;
    }

    static string Span(long ms)
    {
        var t = TimeSpan.FromMilliseconds(Math.Max(0, ms));
        return t.TotalMinutes < 1 ? (int)t.TotalSeconds + " s" : t.TotalHours < 1 ? (int)t.TotalMinutes + " min" : (int)t.TotalHours + " h " + t.Minutes + " min";
    }

    static string SocketWords(SocketError e)
    {
        return e == SocketError.HostNotFound || e == SocketError.NoData ? "Name not found" : e == SocketError.ConnectionRefused ? "Connection refused"
            : e == SocketError.TimedOut ? "No answer in time" : e == SocketError.NetworkUnreachable || e == SocketError.HostUnreachable ? "No route to it" : "Could not connect";
    }

    static Result PingCheck(Monitor_ m)
    {
        using (var ping = new Ping())
        {
            var reply = ping.Send(m.Target, 3000);
            if (reply.Status != IPStatus.Success) return Fail(reply.Status == IPStatus.TimedOut ? "No reply" : "No route to it");
            return new Result { Up = true, Ms = (int)reply.RoundtripTime, Detail = "Reply in " + reply.RoundtripTime + " ms" };
        }
    }

    static TcpClient Connect(string target, out string host, out int port, Stopwatch watch)
    {
        HostPort(target, 0, out host, out port);
        IPAddress ip;
        var address = IPAddress.TryParse(host, out ip) ? ip : null;
        var addresses = address != null ? new[] { address } : Dns.GetHostAddresses(host);
        Exception last = new TimeoutException();
        watch.Start();
        foreach (var a in addresses.Take(4))
        {
            var client = new TcpClient(a.AddressFamily);
            try
            {
                var go = client.BeginConnect(a, port, null, null);
                if (!go.AsyncWaitHandle.WaitOne(5000)) throw new TimeoutException();
                client.EndConnect(go);
                client.ReceiveTimeout = client.SendTimeout = 8000;
                return client;
            }
            catch (Exception e) { client.Close(); last = e; }
        }
        throw last;
    }

    static Result TcpCheck(Monitor_ m)
    {
        string host; int port;
        var watch = new Stopwatch();
        using (Connect(m.Target, out host, out port, watch))
            return new Result { Up = true, Ms = (int)watch.ElapsedMilliseconds, Detail = "Port " + port + " open" };
    }

    static Result HttpCheck(Monitor_ m)
    {
        var watch = Stopwatch.StartNew();
        var r = (HttpWebRequest)WebRequest.Create(m.Target);
        r.Timeout = r.ReadWriteTimeout = 10000;
        r.UserAgent = "XeneonControlCenter/1.0";
        r.AutomaticDecompression = DecompressionMethods.GZip | DecompressionMethods.Deflate;
        r.KeepAlive = false; // each check is a fresh connection, so the time means something
        try
        {
            using (var res = (HttpWebResponse)r.GetResponse())
            {
                var code = (int)res.StatusCode;
                var ms = (int)watch.ElapsedMilliseconds;
                if (m.Keyword.Length > 0 && !Contains(res, m.Keyword, watch)) return Fail("HTTP " + code + ", but the keyword is missing");
                return new Result { Up = true, Ms = ms, Detail = "HTTP " + code + " in " + ms + " ms" };
            }
        }
        catch (WebException e)
        {
            var res = e.Response as HttpWebResponse;
            if (res != null) using (res) return Fail("HTTP " + (int)res.StatusCode);
            return Fail(e.Status == WebExceptionStatus.Timeout ? "No answer in time" : e.Status == WebExceptionStatus.NameResolutionFailure ? "Name not found"
                : e.Status == WebExceptionStatus.TrustFailure || e.Status == WebExceptionStatus.SecureChannelFailure ? "Certificate or TLS problem" : "Could not connect");
        }
    }

    static bool Contains(HttpWebResponse res, string keyword, Stopwatch watch)
    {
        using (var s = res.GetResponseStream())
        using (var reader = new StreamReader(s, Encoding.UTF8))
        {
            var text = new StringBuilder();
            var buffer = new char[16384];
            int n;
            // A page that never ends (a stream) is given up on.
            while (text.Length < 1 << 20 && watch.ElapsedMilliseconds < 15000 && (n = reader.Read(buffer, 0, buffer.Length)) > 0) text.Append(buffer, 0, n);
            return text.ToString().IndexOf(keyword, StringComparison.OrdinalIgnoreCase) >= 0;
        }
    }

    static Result DnsCheck(Monitor_ m)
    {
        var watch = Stopwatch.StartNew();
        string error;
        var records = Dns_.Query(m.Target, m.Type, true, out error);
        if (records.Count == 0) return Fail(error ?? "No " + m.Type + " record");
        if (m.Expect.Length > 0 && !records.Any(x => x.IndexOf(m.Expect, StringComparison.OrdinalIgnoreCase) >= 0)) return Fail("Answer changed: " + Short(records[0], 60));
        return new Result { Up = true, Ms = (int)watch.ElapsedMilliseconds, Detail = m.Type + " " + Short(records[0], 60) + (records.Count > 1 ? " +" + (records.Count - 1) : "") };
    }

    static Result TlsCheck(Monitor_ m)
    {
        string host; int port;
        var watch = new Stopwatch();
        using (var client = Connect(m.Target, out host, out port, watch))
        {
            var errors = SslPolicyErrors.None;
            DateTime expires = DateTime.MinValue;
            // Accepts any certificate here so its date can be read; nothing is sent over the connection.
            using (var ssl = new SslStream(client.GetStream(), false, (o, cert, chain, e) => { errors = e; if (cert != null) expires = new X509Certificate2(cert).NotAfter; return true; }))
            {
                ssl.AuthenticateAsClient(host, null, SslProtocols.None, false);
            }
            var ms = (int)watch.ElapsedMilliseconds;
            var days = (int)Math.Floor((expires - DateTime.Now).TotalDays);
            if (expires <= DateTime.Now) return Fail("Certificate expired " + expires.ToString("d MMM yyyy", CultureInfo.InvariantCulture));
            if ((errors & SslPolicyErrors.RemoteCertificateNameMismatch) != 0) return Fail("Certificate is for another name");
            if (errors != SslPolicyErrors.None) return Fail("Certificate is not trusted");
            return new Result { Up = true, Warn = days < 14, Ms = ms, Days = days, Detail = "Expires in " + days + " day" + (days == 1 ? "" : "s") + " (" + expires.ToString("d MMM yyyy", CultureInfo.InvariantCulture) + ")" };
        }
    }

    // ---------- Threat feeds ----------
    class Threat { public string Id, Title, Sub, Link, Vendor; public DateTime Date; public double Score; }
    List<Threat> kev, sonicwall;
    readonly Dictionary<string, List<Threat>> nvd = new Dictionary<string, List<Threat>>(StringComparer.OrdinalIgnoreCase);
    object radar;
    readonly Dictionary<string, string> feedProblems = new Dictionary<string, string>();

    void Problem(string feed, string text) { lock (gate) { if (text == null) feedProblems.Remove(feed); else feedProblems[feed] = text; } }

    int FetchKev()
    {
        try
        {
            var j = J.Parse(Get("https://www.cisa.gov/sites/default/files/feeds/known_exploited_vulnerabilities.json"));
            var list = J.A(j, "vulnerabilities").Select(v => new Threat
            {
                Id = J.S(v, "cveID"),
                Title = J.S(v, "vulnerabilityName"),
                Vendor = J.S(v, "vendorProject") + " " + J.S(v, "product"),
                Sub = J.S(v, "vendorProject") + (J.S(v, "knownRansomwareCampaignUse") == "Known" ? " · used by ransomware" : "") + " · fix by " + Day(When(J.S(v, "dueDate"))),
                Date = When(J.S(v, "dateAdded")),
                Link = "https://nvd.nist.gov/vuln/detail/" + Uri.EscapeDataString(J.S(v, "cveID"))
            }).OrderByDescending(t => t.Date).ToList();
            if (list.Count == 0) throw new InvalidDataException("empty");
            lock (gate) { kev = list; kevIds = new HashSet<string>(list.Select(x => x.Id), StringComparer.OrdinalIgnoreCase); NoticeKev(list); }
            Problem("kev", null);
            return 6 * 3600;
        }
        catch (Exception) { Problem("kev", "Could not reach CISA"); return 600; }
    }

    // Microsoft's flaws already being used when their fix came out, since the last Patch Tuesday. Its own update guide, asked
    // for just these; its monthly file is tens of megabytes.
    List<Threat> patches;
    DateTime patchDay;

    int FetchPatches()
    {
        try
        {
            var day = ItMore.PatchDay(DateTime.UtcNow);
            var list = PatchesFrom(Get("https://api.msrc.microsoft.com/sug/v2.0/en-US/vulnerability?%24filter=" + Uri.EscapeDataString("releaseDate ge " + day.ToString("yyyy-MM-dd", CultureInfo.InvariantCulture) + "T00:00:00Z and exploited eq 'Yes'") + "&%24top=50"));
            lock (gate) { patches = list; patchDay = day; }
            Problem("patch", null);
            return 6 * 3600;
        }
        catch (Exception) { Problem("patch", "Could not reach Microsoft's update guide"); return 1800; }
    }

    static List<Threat> PatchesFrom(string text)
    {
        var j = J.Parse(text);
        if (!(J.Get(j, "value") is object[])) throw new InvalidDataException("not the update guide");
        return J.A(j, "value").Where(v => J.S(v, "exploited") == "Yes" && J.S(v, "cveNumber").StartsWith("CVE-")).GroupBy(v => J.S(v, "cveNumber")).Select(g => g.First()).Select(v =>
        {
            double score;
            double.TryParse(J.S(v, "baseScore"), NumberStyles.Float, CultureInfo.InvariantCulture, out score);
            return new Threat { Id = J.S(v, "cveNumber"), Title = Short(J.S(v, "cveTitle"), 150), Vendor = "Microsoft", Score = score, Date = When(J.S(v, "releaseDate")),
                Sub = string.Join(" · ", new[] { J.S(v, "severity"), J.S(v, "impact") }.Where(x => x != "")), Link = "https://msrc.microsoft.com/update-guide/vulnerability/" + Uri.EscapeDataString(J.S(v, "cveNumber")) };
        }).OrderByDescending(x => x.Score).ToList();
    }

    DateTime nvdNext = DateTime.MinValue;
    readonly object nvdGate = new object();

    object NvdAsk(string word, int start, DateTime from, DateTime to)
    {
        return NvdQuery("keywordSearch=" + Uri.EscapeDataString(word) + "&pubStartDate=" + NvdDate(from) + "&pubEndDate=" + NvdDate(to)
            + "&resultsPerPage=200&startIndex=" + start);
    }

    object NvdQuery(string query)
    {
            var wait = nvdNext - DateTime.UtcNow;
            if (wait > TimeSpan.Zero) Thread.Sleep(wait);
            try { return J.Parse(Get("https://services.nvd.nist.gov/rest/json/cves/2.0?" + query)); }
            finally { nvdNext = DateTime.UtcNow.AddSeconds(7); }
    }

    static string NvdDate(DateTime d) { return d.ToString("yyyy-MM-dd'T'HH:mm:ss.000", CultureInfo.InvariantCulture); }

    // One keyword at a time, and none waits in a worker slot the monitors need: it comes back for its turn instead.
    int FetchNvd(string word)
    {
        if (!Monitor.TryEnter(nvdGate)) return 5;
        try
        {
            var soon = (int)Math.Ceiling((nvdNext - DateTime.UtcNow).TotalSeconds);
            return soon > 0 ? soon : AskNvd(word);
        }
        finally { Monitor.Exit(nvdGate); }
    }

    int AskNvd(string word)
    {
        try
        {
            // NVD lists oldest first, so for a busy keyword the last page is asked for.
            var to = DateTime.UtcNow;
            var from = to.AddDays(-90);
            var j = NvdAsk(word, 0, from, to);
            var total = (int)J.N(j, "totalResults");
            if (total > 200) j = NvdAsk(word, total - 200, from, to);
            var list = J.A(j, "vulnerabilities").Select(v => J.Get(v, "cve")).Where(c => J.S(c, "vulnStatus") != "Rejected").Select(c =>
            {
                var metric = J.Get(c, "metrics.cvssMetricV40.0") ?? J.Get(c, "metrics.cvssMetricV31.0") ?? J.Get(c, "metrics.cvssMetricV30.0") ?? J.Get(c, "metrics.cvssMetricV2.0");
                var severity = J.S(metric, "cvssData.baseSeverity");
                if (severity == "") severity = J.S(metric, "baseSeverity");
                var description = J.A(c, "descriptions").Where(d => J.S(d, "lang") == "en").Select(d => J.S(d, "value")).FirstOrDefault() ?? "";
                return new Threat
                {
                    Id = J.S(c, "id"),
                    Title = Short(description, 150),
                    Sub = word + (severity == "" ? " · not scored yet" : " · " + severity.ToLowerInvariant() + " " + J.S(metric, "cvssData.baseScore")),
                    Date = When(J.S(c, "published")),
                    Link = "https://nvd.nist.gov/vuln/detail/" + Uri.EscapeDataString(J.S(c, "id"))
                };
            }).OrderByDescending(t => t.Date).Take(30).ToList();
            lock (gate) nvd[word] = list;
            Problem("nvd", null);
            return 3600;
        }
        catch (Exception) { Problem("nvd", "NVD did not answer (it limits how often it can be asked)"); return 300; }
    }

    // ---------- High scores: every new CVE scored at or above a tile's score (8.5 unless changed) ----------
    // About 150 a day score 8.5 or more, so the last week is kept. The first check reads the week by publish date, a page
    // at a time; later checks read only what NVD changed since, which brings in newly scored CVEs and drops rescored ones.
    // Shares NVD's pace with the keyword search: each page waits its turn instead of holding a worker.
    const int HighDays = 7;
    readonly Dictionary<string, Threat> high = new Dictionary<string, Threat>(StringComparer.OrdinalIgnoreCase);
    HashSet<string> kevIds = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
    DateTime highChecked = DateTime.MinValue, highFrom, highTo;
    int highStart;
    bool highBusy;
    readonly List<Threat> highNew = new List<Threat>();

    int FetchHigh()
    {
        if (!Monitor.TryEnter(nvdGate)) return 5;
        try
        {
            var soon = (int)Math.Ceiling((nvdNext - DateTime.UtcNow).TotalSeconds);
            return soon > 0 ? soon : AskHigh();
        }
        finally { Monitor.Exit(nvdGate); }
    }

    // NVD's own score when it has one, otherwise the highest the reporter (CNA) gave.
    static double CveScore(object c, out string severity, out bool byNvd)
    {
        double primary = -1, other = -1; string pSev = "", oSev = "";
        foreach (var kind in new[] { "cvssMetricV40", "cvssMetricV31", "cvssMetricV30" })
            foreach (var m in J.A(c, "metrics." + kind))
            {
                var s = J.N(m, "cvssData.baseScore");
                var sev = J.S(m, "cvssData.baseSeverity");
                if (sev == "") sev = J.S(m, "baseSeverity");
                if (J.S(m, "type") == "Primary") { if (s > primary) { primary = s; pSev = sev; } }
                else if (s > other) { other = s; oSev = sev; }
            }
        byNvd = primary >= 0;
        severity = byNvd ? pSev : oSev;
        return byNvd ? primary : other;
    }

    int AskHigh()
    {
        var first = highChecked == DateTime.MinValue;
        try
        {
            if (!highBusy)
            {
                highTo = DateTime.UtcNow;
                highFrom = first ? highTo.AddDays(-HighDays) : highChecked.AddMinutes(-15);
                highStart = 0; highBusy = true; highNew.Clear();
            }
            var range = first ? "pubStartDate=" + NvdDate(highFrom) + "&pubEndDate=" + NvdDate(highTo)
                : "lastModStartDate=" + NvdDate(highFrom) + "&lastModEndDate=" + NvdDate(highTo);
            var j = NvdQuery(range + "&resultsPerPage=2000&startIndex=" + highStart);
            var total = (int)J.N(j, "totalResults");
            var got = J.A(j, "vulnerabilities");
            var oldest = DateTime.UtcNow.AddDays(-HighDays);
            lock (gate)
            {
                var floor = threatTiles.Values.Where(t => t.Sources.Contains("high")).Select(t => t.MinScore).DefaultIfEmpty(8.5).Min();
                foreach (var v in got)
                {
                    var c = J.Get(v, "cve");
                    var id = J.S(c, "id");
                    if (id == "") continue;
                    string severity; bool byNvd;
                    var score = CveScore(c, out severity, out byNvd);
                    var published = When(J.S(c, "published"));
                    if (J.S(c, "vulnStatus") == "Rejected" || score < floor || published < oldest) { high.Remove(id); continue; }
                    var description = J.A(c, "descriptions").Where(d => J.S(d, "lang") == "en").Select(d => J.S(d, "value")).FirstOrDefault() ?? "";
                    var known = high.ContainsKey(id);
                    var x = new Threat
                    {
                        Id = id, Score = score, Date = published,
                        Title = Short(description, 150),
                        Sub = severity.ToLowerInvariant() + (byNvd ? " · scored by NVD" : " · scored by the reporter, not NVD yet"),
                        Link = "https://nvd.nist.gov/vuln/detail/" + Uri.EscapeDataString(id)
                    };
                    high[id] = x;
                    if (!known && !first) highNew.Add(x);
                }
            }
            highStart += got.Length;
            if (got.Length > 0 && highStart < total) return 7; // the next page, in its turn
            highBusy = false;
            highChecked = highTo;
            lock (gate)
            {
                foreach (var gone in high.Where(kv => kv.Value.Date < oldest).Select(kv => kv.Key).ToList()) high.Remove(gone);
                NoticeHigh(highNew);
            }
            Problem("high", null);
            return 2 * 3600;
        }
        catch (Exception)
        {
            highBusy = false; // starts this check again; what was read stays
            Problem("high", "NVD did not answer (it limits how often it can be asked)");
            return 300;
        }
    }

    int FetchSonicWall()
    {
        try
        {
            var list = Rss(Get("https://psirtapi.global.sonicwall.com/api/v1/feed/rss.xml")).Select(i => new Threat
            {
                Id = Child(i, "advisory_id"),
                Title = Short(Child(i, "title"), 150),
                Sub = Child(i, "cve"),
                Date = When(Child(i, "pubDate")),
                Link = Child(i, "link").StartsWith("https://psirt.global.sonicwall.com/") ? Child(i, "link") : "https://psirt.global.sonicwall.com/"
            }).OrderByDescending(t => t.Date).Take(30).ToList();
            lock (gate) sonicwall = list;
            Problem("sonicwall", null);
            return 3 * 3600;
        }
        catch (Exception) { Problem("sonicwall", "Could not reach SonicWall"); return 900; }
    }

    int FetchRadar()
    {
        var token = Store.Secret("radarToken");
        if (token.Length == 0) return 60;
        try
        {
            const string root = "https://api.cloudflare.com/client/v4/radar/";
            var outages = J.A(J.Parse(Get(root + "annotations/outages?dateRange=7d&limit=10&format=json", token)), "result.annotations").Select(o => (object)Item(
                string.Join(", ", J.A(o, "locationsDetails").Select(l => J.S(l, "name")).Where(x => x != "").Take(4)) + " " + J.S(o, "scope"),
                J.S(o, "outage.outageCause").Replace('_', ' ').ToLowerInvariant() + " · from " + Day(When(J.S(o, "startDate"))) + (J.S(o, "endDate") == "" ? ", ongoing" : " to " + Day(When(J.S(o, "endDate")))),
                "https://radar.cloudflare.com/outage-center")).ToArray();
            var attacks = new List<object>();
            foreach (var what in new[] { Tuple.Create("Network attacks by protocol", "attacks/layer3/summary/protocol"), Tuple.Create("Web attacks stopped by", "attacks/layer7/summary/mitigation_product") })
            {
                try
                {
                    var summary = J.Get(J.Parse(Get(root + what.Item2 + "?dateRange=1d&format=json", token)), "result.summary_0") as IDictionary<string, object>;
                    if (summary == null) continue;
                    var parts = summary.Select(kv => new { kv.Key, Value = J.N(summary, kv.Key) }).OrderByDescending(x => x.Value).Take(4).Select(x => x.Key.Replace('_', ' ') + " " + Math.Round(x.Value) + "%");
                    attacks.Add(Item(what.Item1, string.Join(" · ", parts), "https://radar.cloudflare.com/security-and-attacks"));
                }
                catch (WebException) { }
            }
            lock (gate) radar = J.O("outages", outages, "attacks", attacks.ToArray());
            Problem("radar", null);
            return 900;
        }
        catch (WebException e)
        {
            var res = e.Response as HttpWebResponse;
            var refused = res != null && ((int)res.StatusCode == 400 || (int)res.StatusCode == 401 || (int)res.StatusCode == 403);
            Problem("radar", refused ? "Cloudflare did not accept the token" : "Could not reach Cloudflare");
            return refused ? 3600 : 600;
        }
        catch (Exception) { Problem("radar", "Could not read Cloudflare's answer"); return 900; }
    }

    // How likely each listed flaw is to be used in the next 30 days: EPSS scores from FIRST, free and without a key. Only
    // for the flaws the tiles list, up to 100 in one question, twice a day (or when a new one appears).
    readonly Dictionary<string, double> epss = new Dictionary<string, double>(StringComparer.OrdinalIgnoreCase);
    readonly Dictionary<string, DateTime> epssAsked = new Dictionary<string, DateTime>(StringComparer.OrdinalIgnoreCase);

    int FetchEpss()
    {
        string[] ask;
        lock (gate)
        {
            var listed = threatTiles.Values.Select(Threats).SelectMany(o => new[] { "kev", "high", "nvd" }.SelectMany(k => J.A(o, k))).Select(x => J.S(x, "id"))
                .Where(id => Regex.IsMatch(id, @"^CVE-\d{4}-\d{4,7}$")).Distinct(StringComparer.OrdinalIgnoreCase).ToList();
            foreach (var gone in epssAsked.Keys.Except(listed, StringComparer.OrdinalIgnoreCase).ToList()) { epssAsked.Remove(gone); epss.Remove(gone); }
            DateTime at;
            ask = listed.Where(id => !epssAsked.TryGetValue(id, out at) || (DateTime.UtcNow - at).TotalHours > 12).Take(100).ToArray();
        }
        if (ask.Length == 0) return 60; // nothing is sent: only a look at the lists
        try
        {
            var found = EpssOf(Get("https://api.first.org/data/v1/epss?cve=" + string.Join(",", ask)));
            lock (gate)
            {
                foreach (var id in ask) epssAsked[id] = DateTime.UtcNow;
                foreach (var kv in found) epss[kv.Key] = kv.Value;
            }
            return 30;
        }
        catch (Exception) { return 900; } // the rows simply do not show it
    }

    internal static Dictionary<string, double> EpssOf(string text)
    {
        var found = new Dictionary<string, double>();
        foreach (var x in J.A(J.Parse(text), "data"))
        {
            double d;
            if (J.S(x, "cve") != "" && double.TryParse(J.S(x, "epss"), NumberStyles.Float, CultureInfo.InvariantCulture, out d) && d >= 0 && d <= 1) found[J.S(x, "cve")] = d;
        }
        return found;
    }

    object Row(Threat t, string source, bool exploited = false)
    {
        double chance;
        return J.O("chance", epss.TryGetValue(t.Id, out chance) ? (object)Math.Round(chance * 100, 1) : null, "id", t.Id, "title", t.Title, "sub", t.Sub, "link", t.Link, "date", Day(t.Date), "fresh", (DateTime.UtcNow - t.Date).TotalDays < 7, "source", source,
            "score", t.Score > 0 ? (object)Math.Round(t.Score, 1) : null, "exploited", exploited);
    }

    // One tile's view, filtered by its vendors and keywords. Called inside gate.
    object Threats(ThreatTile t)
    {
        var o = new Dictionary<string, object>();
        if (t.Sources.Contains("kev") && kev != null)
        {
            // Matching the vendors against some 1,500 entries each second cost more than the rest of the service together.
            if (t.KevFrom != kev) { t.KevRows = kev.Where(x => Matches(x, t.Vendors)).Take(25).ToList(); t.KevFrom = kev; }
            o["kev"] = t.KevRows.Select(x => Row(x, "kev")).ToArray();
        }
        if (t.Sources.Contains("nvd"))
        {
            var found = t.Keywords.Where(nvd.ContainsKey).SelectMany(w => nvd[w]).GroupBy(x => x.Id).Select(g => g.First()).OrderByDescending(x => x.Date).Take(25).Select(x => Row(x, "nvd")).ToArray();
            if (t.Keywords.Length > 0 && t.Keywords.Any(nvd.ContainsKey)) o["nvd"] = found;
        }
        if (t.Sources.Contains("high") && highChecked != DateTime.MinValue)
        {
            // Exploited ones first, then the newest.
            var list = high.Values.Where(x => x.Score >= t.MinScore).ToList();
            o["high"] = list.OrderByDescending(x => kevIds.Contains(x.Id)).ThenByDescending(x => x.Date).Take(60).Select(x => Row(x, "high", kevIds.Contains(x.Id))).ToArray();
            o["highCount"] = list.Count;
            o["highExploited"] = list.Count(x => kevIds.Contains(x.Id));
        }
        if (t.Sources.Contains("high")) o["minScore"] = t.MinScore;
        if (t.Sources.Contains("sonicwall") && sonicwall != null) o["sonicwall"] = sonicwall.Take(20).Select(x => Row(x, "sonicwall")).ToArray();
        if (t.Sources.Contains("radar") && radar != null) o["radar"] = radar;
        if (t.Patch && patches != null) o["patch"] = J.O("day", UnixMs(patchDay), "items", patches.Select(x => Row(x, "patch", kevIds.Contains(x.Id))).ToArray());
        o["problems"] = feedProblems.Where(kv => t.Sources.Contains(kv.Key) || (kv.Key == "patch" && t.Patch)).Select(kv => (object)kv.Value).ToArray();
        o["keywords"] = t.Keywords.Length;
        return o;
    }

    // ---------- Threat metrics ----------
    // SonicWall Capture Labs' own monthly figures: the public JSON its Threat Metrics page reads. No account or key.
    // Category, then the name of its address under /api/.
    static readonly string[][] metricKinds = {
        new[] { "Malware", "Malware" }, new[] { "Intrusions", "Intrusions" }, new[] { "Ransomware", "Ransomware" },
        new[] { "Encrypted traffic", "https" }, new[] { "Malware using HTTPS", "MalwareusingHTTPS" }, new[] { "New threats", "NewThreatsCapture" },
        new[] { "Cryptojacking", "Cryptojacking" }, new[] { "Malware on non-standard ports", "Malwareonnonstdports" }, new[] { "IoT malware", "IoTMalware" }
    };
    // Region, its monthly series, its top countries and their shares.
    static readonly string[][] metricRegions = {
        new[] { "ww", "WW", "wworicountry", "wworipercent" }, new[] { "nam", "NorthAmerica", "namcountry", "nampercent" },
        new[] { "eur", "Europe", "eurcountry", "eurpercent" }, new[] { "apj", "Asia", "apjcountry", "apjpercent" }
    };
    readonly Dictionary<string, object> metrics = new Dictionary<string, object>(); // by category; kept when a fetch fails

    static double Figure(object value)
    {
        double d;
        return double.TryParse(Convert.ToString(value, CultureInfo.InvariantCulture), NumberStyles.Float, CultureInfo.InvariantCulture, out d) && d >= 0 ? d : -1;
    }

    static object Metric(string name, string api, string json)
    {
        var data = J.Get(J.Parse(json), api + ".data.data");
        var months = J.A(data, "mth").Select(m => Convert.ToString(m, CultureInfo.InvariantCulture)).ToArray();
        if (months.Length == 0 || !months.All(m => Regex.IsMatch(m, @"^\d{4}$"))) throw new InvalidDataException("No months.");
        var skip = Math.Max(0, months.Length - 24);
        var series = new Dictionary<string, object>();
        var origins = new Dictionary<string, object>();
        foreach (var r in metricRegions)
        {
            var values = J.A(data, r[1]).Select(Figure).ToArray();
            if (values.Length == months.Length) series[r[0]] = values.Skip(skip).ToArray();
            var names = J.A(data, r[2]);
            var shares = J.A(data, r[3]);
            origins[r[0]] = names.Zip(shares, (n, p) => (object)new object[] { Short(Convert.ToString(n), 40), Figure(p) })
                .Where(x => (string)((object[])x)[0] != "" && (double)((object[])x)[1] >= 0).Take(5).ToArray();
        }
        if (!series.ContainsKey("ww")) throw new InvalidDataException("No worldwide figures.");
        return J.O("name", name, "months", months.Skip(skip).ToArray(), "series", series, "origins", origins);
    }

    int FetchMetrics()
    {
        int failed = 0;
        foreach (var kind in metricKinds)
        {
            try
            {
                var one = Metric(kind[0], kind[1], Get("https://securitycenter.sonicwall.com/api/" + kind[1]));
                lock (gate) metrics[kind[0]] = one;
            }
            catch (Exception) { failed++; }
        }
        Problem("metrics", failed == 0 ? null : failed == metricKinds.Length ? "Could not reach SonicWall" : "Some figures could not be read");
        return failed == 0 ? 12 * 3600 : 1800; // monthly figures
    }

    // Called inside gate.
    object MetricsView()
    {
        string problem;
        feedProblems.TryGetValue("metrics", out problem);
        return J.O("kinds", metricKinds.Where(k => metrics.ContainsKey(k[0])).Select(k => metrics[k[0]]).ToArray(), "problem", problem);
    }

    // ---------- Tools ----------
    object publicAddress;

    int FetchIp()
    {
        try
        {
            var j = J.Parse(Get("https://ipinfo.io/json"));
            var org = Regex.Replace(J.S(j, "org"), @"^AS\d+\s+", "");
            var asn = Regex.Match(J.S(j, "org"), @"^AS\d+").Value;
            lock (gate) publicAddress = J.O("ip", J.S(j, "ip"), "isp", org, "asn", asn, "place", string.Join(", ", new[] { J.S(j, "city"), J.S(j, "country") }.Where(x => x != "")));
            return 900;
        }
        catch (Exception)
        {
            try { var ip = J.S(J.Parse(Get("https://api.ipify.org?format=json")), "ip"); lock (gate) publicAddress = J.O("ip", ip, "isp", "", "asn", "", "place", ""); }
            catch (Exception) { lock (gate) publicAddress = J.O("error", "Could not find the public address"); }
            return 300;
        }
    }

    DateTime localRead; object local;

    object ToolsView()
    {
        if (local == null || (Shown && (DateTime.UtcNow - localRead).TotalSeconds > 20))
        {
            localRead = DateTime.UtcNow;
            local = new object[0];
            try
            {
                local = NetworkInterface.GetAllNetworkInterfaces()
                    .Where(n => n.OperationalStatus == OperationalStatus.Up && n.NetworkInterfaceType != NetworkInterfaceType.Loopback)
                    .Select(n => new { n, p = n.GetIPProperties() })
                    .Where(x => x.p.GatewayAddresses.Any(g => !g.Address.Equals(IPAddress.Any)))
                    .Take(3)
                    .Select(x =>
                    {
                        var v4 = x.p.UnicastAddresses.FirstOrDefault(a => a.Address.AddressFamily == AddressFamily.InterNetwork);
                        return (object)J.O("name", x.n.Name,
                            "ip", v4 == null ? "" : v4.Address.ToString(),
                            "prefix", v4 == null ? 0 : v4.IPv4Mask.GetAddressBytes().Sum(b => Convert.ToString(b, 2).Count(c => c == '1')),
                            "gateway", string.Join(", ", x.p.GatewayAddresses.Where(g => g.Address.AddressFamily == AddressFamily.InterNetwork).Select(g => g.Address.ToString())),
                            "dns", string.Join(", ", x.p.DnsAddresses.Where(a => a.AddressFamily == AddressFamily.InterNetwork).Select(a => a.ToString()).Take(3)));
                    }).ToArray();
            }
            catch (NetworkInformationException) { }
        }
        return J.O("public", publicAddress, "local", local);
    }

    // ---------- Actions ----------
    public override object Do(string action, object a)
    {
        if (ItNet.Handles(action)) return ItNet.Do(action, a);
        switch (action)
        {
            case "snmpProfile":
            {
                SaveSnmp(a);
                lock (jobs) foreach (var kv in jobs) if (kv.Key.StartsWith("m:")) kv.Value.Next = DateTime.MinValue;
                return null;
            }
            case "open":
            {
                var url = J.S(a, "url");
                Uri u;
                // Only web addresses, handed to the default browser.
                if (!Uri.TryCreate(url, UriKind.Absolute, out u) || (u.Scheme != "https" && u.Scheme != "http")) throw new ArgumentException("That is not a web address.");
                Process.Start(u.AbsoluteUri);
                return null;
            }
            case "openMonitor":
            {
                Monitor_ m;
                lock (gate) monitors.TryGetValue(J.S(a, "key"), out m);
                if (m != null && m.Kind == "http") Process.Start(m.Target);
                return null;
            }
            case "diagnose":
            {
                Monitor_ m;
                lock (gate) monitors.TryGetValue(J.S(a, "key"), out m);
                return m == null || m.Dated ? J.O("error", "That monitor is not there any more.") : Diagnose(m);
            }
            case "pause": // minutes: 0 until it is back, -1 for pop-ups on again
            {
                var key = J.S(a, "key");
                string id = null;
                lock (gate)
                {
                    Monitor_ m;
                    if (monitors.TryGetValue(key, out m)) id = "m:" + m.Past; else if (sources.ContainsKey(key)) id = "s:" + key;
                }
                var minutes = (int)J.N(a, "minutes");
                if (id != null) ItHistory.Pause(id, minutes < 0 ? null : minutes == 0 ? (long?)0 : UnixMs(DateTime.UtcNow.AddMinutes(Math.Min(1440, minutes))), DateTime.UtcNow);
                Refresh();
                return null;
            }
            case "check":
            {
                var key = J.S(a, "key");
                List<string> some;
                if (key.Length > 0) Again("m:" + key);
                else if (J.S(a, "tile").Length > 0) // every monitor on one tile
                {
                    lock (gate) some = monitorTiles.TryGetValue(J.S(a, "tile"), out some) ? some.ToList() : new List<string>();
                    foreach (var one in some) Again("m:" + one);
                }
                else lock (jobs) foreach (var kv in jobs) if (!kv.Key.StartsWith("nvd:")) kv.Value.Next = DateTime.MinValue;
                return null;
            }
            case "dns":
            {
                var name = J.S(a, "name").Trim().TrimEnd('.');
                var type = J.S(a, "type").ToUpperInvariant();
                if (type == "") type = "A";
                IPAddress ip;
                if (IPAddress.TryParse(name, out ip)) { type = "PTR"; name = Reverse(ip); }
                if (!ValidHost(name) || !Dns_.Types.ContainsKey(type)) return J.O("error", "Type a host name or an IP address.");
                string error;
                var watch = Stopwatch.StartNew();
                var records = Dns_.Query(name, type, false, out error);
                return J.O("type", type, "records", records.Take(30).ToArray(), "ms", watch.ElapsedMilliseconds, "error", records.Count > 0 ? null : error ?? "No " + type + " record.");
            }
            case "radarToken":
            {
                var token = J.S(a, "token").Trim();
                if (token.Length > 0 && !Regex.IsMatch(token, @"^[A-Za-z0-9_\-\.]{20,200}$")) throw new ArgumentException("That does not look like a Cloudflare API token.");
                Store.SetSecret("radarToken", token);
                lock (gate) { radar = null; feedProblems.Remove("radar"); }
                Again("radar");
                return null;
            }
        }
        return base.Do(action, a);
    }

    static string Reverse(IPAddress ip)
    {
        var b = ip.GetAddressBytes();
        if (b.Length == 4) return b[3] + "." + b[2] + "." + b[1] + "." + b[0] + ".in-addr.arpa";
        return string.Join("", b.Reverse().Select(x => (x & 15).ToString("x") + "." + (x >> 4).ToString("x") + ".")) + "ip6.arpa";
    }
}

// ---------- What monitors and services did before, kept in data\it-history.json ----------
// Monitors: checks answered out of checks made, by hour (a day of them) and by day (30). Services: their last ten
// incidents. Monitors are named by their hash only, so no host or address is written down.
static class ItHistory
{
    class Count { public int Ok, All; }
    class Marks { public SortedDictionary<long, Count> Hours = new SortedDictionary<long, Count>(), Days = new SortedDictionary<long, Count>(); public int Told; } // Told: the certificate pop-up last shown (14 or 3 days), 0 for none
    class Incident { public long From, To, Seen; public bool AtLeast; public string Text; }
    static readonly object gate = new object();
    static readonly string file = Path.Combine(Store.Dir, "it-history.json");
    static Dictionary<string, Marks> monitors;
    static Dictionary<string, List<Incident>> services;
    static readonly Dictionary<string, long> pauses = new Dictionary<string, long>(); // "m:" or "s:" and its id -> until when, 0 until it is back
    static readonly HashSet<string> answered = new HashSet<string>(); // services heard from since the start
    static DateTime saved = DateTime.UtcNow;
    static bool unread; // the file is there but could not be read: tried again at the next use

    static long Ms(DateTime d) { return (long)(d - new DateTime(1970, 1, 1)).TotalMilliseconds; }

    static void Load()
    {
        if (monitors != null && !unread) return;
        object j;
        try { j = KeptFile.Read(file); unread = false; }
        catch (Exception e)
        {
            if (!unread) Log.Write("it: the history could not be read: " + e.GetType().Name);
            unread = true;
            if (monitors != null) return;
            j = null;
        }
        monitors = new Dictionary<string, Marks>();
        services = new Dictionary<string, List<Incident>>();
        pauses.Clear();
        try
        {
            foreach (var m in (J.Get(j, "monitors") as IDictionary<string, object>) ?? new Dictionary<string, object>())
                monitors[m.Key] = new Marks { Hours = Counts(J.A(m.Value, "h")), Days = Counts(J.A(m.Value, "d")), Told = (int)J.N(m.Value, "t") };
            foreach (var p in (J.Get(j, "pauses") as IDictionary<string, object>) ?? new Dictionary<string, object>()) pauses[p.Key] = Convert.ToInt64(p.Value);
            foreach (var s in (J.Get(j, "services") as IDictionary<string, object>) ?? new Dictionary<string, object>())
                services[s.Key] = ((s.Value as object[]) ?? new object[0]).Select(x => new Incident { From = (long)J.N(x, "from"), To = (long)J.N(x, "to"), Seen = (long)J.N(x, "seen"), AtLeast = J.B(x, "atLeast"), Text = J.S(x, "text") }).ToList();
        }
        catch (Exception e) { Log.Write("it: the history could not be read: " + e.GetType().Name); }
    }

    static SortedDictionary<long, Count> Counts(object[] list)
    {
        var all = new SortedDictionary<long, Count>();
        foreach (var x in list) all[(long)J.N(x, "0")] = new Count { Ok = (int)J.N(x, "1"), All = (int)J.N(x, "2") };
        return all;
    }

    static void Add(SortedDictionary<long, Count> all, long slot, int keep, bool ok)
    {
        Count c;
        if (!all.TryGetValue(slot, out c)) all[slot] = c = new Count();
        c.All++;
        if (ok) c.Ok++;
        foreach (var old in all.Keys.Where(k => k <= slot - keep).ToList()) all.Remove(old);
    }

    public static void Check(string key, bool ok, DateTime now)
    {
        lock (gate)
        {
            Load();
            Marks m;
            if (!monitors.TryGetValue(key, out m)) monitors[key] = m = new Marks();
            Add(m.Hours, Ms(now) / 3600000, 24, ok);
            Add(m.Days, Ms(now) / 86400000, 30, ok);
            Save(now, false);
        }
    }

    // Pop-ups held back while somebody is working on it. Kept over a restart; never for ever.
    public static long? Paused(string id) { lock (gate) { Load(); long until; return pauses.TryGetValue(id, out until) ? until : (long?)null; } }

    public static void Pause(string id, long? until, DateTime now)
    {
        lock (gate) { Load(); if (until == null) pauses.Remove(id); else pauses[id] = until.Value; Save(now, true); }
    }

    public static List<string> PausesOver(DateTime now)
    {
        lock (gate)
        {
            Load();
            if (pauses.Count == 0) return none;
            var over = pauses.Where(p => p.Value > 0 && p.Value <= Ms(now)).Select(p => p.Key).ToList();
            foreach (var id in over) pauses.Remove(id);
            if (over.Count > 0) Save(now, true);
            return over;
        }
    }
    static readonly List<string> none = new List<string>();

    // Whether to speak up about a certificate: once under 14 days and once at 3, kept so a restart does not repeat it. A
    // renewed certificate starts afresh.
    public static bool CertDue(string key, int days, DateTime now)
    {
        lock (gate)
        {
            Load();
            Marks m;
            if (!monitors.TryGetValue(key, out m)) monitors[key] = m = new Marks();
            int stage = days <= 3 ? 3 : days < 14 ? 14 : 0;
            if (stage == 0) { m.Told = 0; return false; }
            if (m.Told != 0 && m.Told <= stage) return false;
            m.Told = stage;
            Save(now, true);
            return true;
        }
    }

    // A service having trouble, or not. How long is only exact when both ends were seen here.
    public static void Service(string id, bool bad, string text, DateTime now)
    {
        lock (gate)
        {
            Load();
            List<Incident> list;
            if (!services.TryGetValue(id, out list)) services[id] = list = new List<Incident>();
            var open = list.FirstOrDefault(x => x.To == 0);
            var at = Ms(now);
            bool changed = false;
            // Not looked at for half an hour (the app was closed, or the tile off the panel): it may have ended in between.
            bool gap = open != null && at - open.Seen > 30 * 60000;
            if (bad && open == null) { list.Insert(0, new Incident { From = at, Seen = at, AtLeast = !answered.Contains(id), Text = text }); changed = true; }
            else if (bad) { if (gap) open.AtLeast = true; open.Seen = at; open.Text = text; }
            else if (open != null) { open.To = gap ? open.Seen : at; if (gap) open.AtLeast = true; changed = true; }
            answered.Add(id);
            while (list.Count > 10) list.RemoveAt(10);
            Save(now, changed);
        }
    }

    // Percentages with how many checks they stand on, so a short history is never shown as a full month.
    public static object Uptime(string key, DateTime now)
    {
        lock (gate)
        {
            Load();
            Marks m;
            if (!monitors.TryGetValue(key, out m)) return null;
            var hours = m.Hours.Where(x => x.Key > Ms(now) / 3600000 - 24).ToList();
            var days = m.Days.Where(x => x.Key > Ms(now) / 86400000 - 30).ToList();
            int all = hours.Sum(x => x.Value.All), long_ = days.Sum(x => x.Value.All);
            if (long_ == 0) return null;
            return J.O("day", all == 0 ? null : (object)Percent(hours.Sum(x => x.Value.Ok), all), "dayChecks", all, "hours", all == 0 ? 0 : Ms(now) / 3600000 - hours[0].Key + 1,
                "month", Percent(days.Sum(x => x.Value.Ok), long_), "monthChecks", long_, "days", Ms(now) / 86400000 - days[0].Key + 1);
        }
    }

    // Rounded down, so 100 means every check was answered.
    static double Percent(int ok, int all) { return Math.Floor(ok * 1000.0 / all) / 10; }

    public static object[] Incidents(string id)
    {
        lock (gate)
        {
            Load();
            List<Incident> list;
            return !services.TryGetValue(id, out list) ? new object[0] : list.Select(x => (object)J.O("from", x.From, "to", x.To == 0 ? null : (object)x.To, "atLeast", x.AtLeast, "text", x.Text)).ToArray();
        }
    }

    // Every ten minutes at most, or at once when an incident starts or ends.
    static void Save(DateTime now, bool atOnce)
    {
        if (!atOnce && (now - saved).TotalMinutes < 10) return;
        saved = now;
        if (unread) return; // what is on disk could not be read: never written over
        // Monitors not checked for 30 days are gone from the tiles. Domains and support dates have no checks, only what was told.
        foreach (var gone in monitors.Where(m => m.Value.Told == 0 && (m.Value.Days.Count == 0 || m.Value.Days.Keys.Last() < Ms(now) / 86400000 - 30)).Select(m => m.Key).ToList()) monitors.Remove(gone);
        Func<SortedDictionary<long, Count>, object[]> list = all => all.Select(x => (object)new object[] { x.Key, x.Value.Ok, x.Value.All }).ToArray();
        var text = J.Text(J.O("pauses", pauses.ToDictionary(p => p.Key, p => (object)p.Value), "monitors", monitors.ToDictionary(m => m.Key, m => (object)J.O("h", list(m.Value.Hours), "d", list(m.Value.Days), "t", m.Value.Told)),
            "services", services.ToDictionary(s => s.Key, s => (object)s.Value.Select(x => (object)J.O("from", x.From, "to", x.To, "seen", x.Seen, "atLeast", x.AtLeast, "text", x.Text)).ToArray())));
        try
        {
            File.WriteAllText(file + ".new", text);
            if (File.Exists(file)) File.Replace(file + ".new", file, null); else File.Move(file + ".new", file);
        }
        catch (Exception e) { Log.Write("it: the history could not be saved: " + e.GetType().Name); }
    }

    internal static void Reread(DateTime now) { lock (gate) { Load(); Save(now, true); monitors = null; answered.Clear(); } } // for the tests: as after a restart
}

// ---------- A file of the person's own, read so that a bad moment never costs them it ----------
// Null when there is none. Throws when it is there but cannot be read just now (in use, no rights): the caller must not
// save until it could. A file with nonsense in it (needs: a list it must hold) is kept beside it as .broken; the copy from
// the save before (.bak) is used then, or a new one may be started.
static class KeptFile
{
    internal static object Read(string file, string needs = null)
    {
        if (!File.Exists(file)) return null;
        var data = Parse(File.ReadAllText(file), needs);
        if (data != null) return data;
        File.Copy(file, file + ".broken", true);
        if (File.Exists(file + ".bak")) data = Parse(File.ReadAllText(file + ".bak"), needs);
        Log.Write(Path.GetFileName(file) + " could not be understood, kept as " + Path.GetFileName(file) + ".broken" + (data == null ? "" : "; the copy before it is used"));
        return data;
    }
    static object Parse(string text, string needs)
    {
        try { var d = J.Parse(text) as Dictionary<string, object>; return d == null || needs != null && J.Get(d, needs) == null ? null : d; }
        catch (Exception) { return null; }
    }
}

// ---------- DNS records, through Windows' own resolver (.NET 4.8 only looks up addresses) ----------
static class Dns_
{
    public static readonly Dictionary<string, ushort> Types = new Dictionary<string, ushort> {
        { "A", 1 }, { "NS", 2 }, { "CNAME", 5 }, { "PTR", 12 }, { "MX", 15 }, { "TXT", 16 }, { "AAAA", 28 } };

    [DllImport("dnsapi.dll", CharSet = CharSet.Unicode)]
    static extern int DnsQuery_W(string name, ushort type, uint options, IntPtr extra, out IntPtr results, IntPtr reserved);
    [DllImport("dnsapi.dll")]
    static extern void DnsRecordListFree(IntPtr list, int freeType);

    // TXT answers are often too long for one UDP packet, and some routers cut them short without saying so, so
    // this PC's DNS server is asked over TCP. Null when that cannot be done, and Windows is asked instead.
    static List<string> TxtOverTcp(string name)
    {
        try
        {
            var server = NetworkInterface.GetAllNetworkInterfaces()
                .Where(n => n.OperationalStatus == OperationalStatus.Up && n.GetIPProperties().GatewayAddresses.Count > 0)
                .SelectMany(n => n.GetIPProperties().DnsAddresses).FirstOrDefault(x => x.AddressFamily == AddressFamily.InterNetwork);
            if (server == null) return null;
            var id = (ushort)Guid.NewGuid().GetHashCode();
            var q = new List<byte> { 0, 0, (byte)(id >> 8), (byte)id, 1, 0, 0, 1, 0, 0, 0, 0, 0, 0 };
            foreach (var label in name.TrimEnd('.').Split('.'))
            {
                if (label.Length == 0 || label.Length > 63) return null;
                q.Add((byte)label.Length);
                q.AddRange(Encoding.ASCII.GetBytes(label));
            }
            q.AddRange(new byte[] { 0, 0, 16, 0, 1 });
            q[0] = (byte)((q.Count - 2) >> 8); q[1] = (byte)(q.Count - 2);
            using (var c = new TcpClient())
            {
                var go = c.BeginConnect(server, 53, null, null);
                if (!go.AsyncWaitHandle.WaitOne(2000)) return null;
                c.EndConnect(go);
                c.ReceiveTimeout = c.SendTimeout = 4000;
                var s = c.GetStream();
                s.Write(q.ToArray(), 0, q.Count);
                Func<int, byte[]> take = n =>
                {
                    var b = new byte[n];
                    for (int got = 0, more; got < n; got += more) if ((more = s.Read(b, got, n - got)) == 0) throw new IOException();
                    return b;
                };
                var size = take(2);
                var d = take(size[0] * 256 + size[1]);
                if (d.Length < 12 || d[0] != (byte)(id >> 8) || d[1] != (byte)id) return null;
                var code = d[3] & 15;
                if (code != 0 && code != 3) return null;
                var at = 12;
                Action skipName = () =>
                {
                    while (d[at] != 0 && (d[at] & 0xC0) == 0) at += d[at] + 1;
                    at += d[at] == 0 ? 1 : 2;
                };
                for (int i = d[4] * 256 + d[5]; i > 0; i--) { skipName(); at += 4; }
                var found = new List<string>();
                for (int i = d[6] * 256 + d[7]; i > 0; i--)
                {
                    skipName();
                    var type = d[at] * 256 + d[at + 1];
                    var length = d[at + 8] * 256 + d[at + 9];
                    at += 10;
                    if (type == 16)
                    {
                        var text = new StringBuilder();
                        for (int p = at; p < at + length; p += d[p] + 1) text.Append(Encoding.UTF8.GetString(d, p + 1, d[p]));
                        found.Add(text.ToString());
                    }
                    at += length;
                }
                return found;
            }
        }
        // A cut-off or malformed answer is the same as no answer.
        catch (Exception e) { if (e is SocketException || e is IOException || e is IndexOutOfRangeException || e is ArgumentException) return null; throw; }
    }

    // fresh: skip Windows' cache, so a monitor really asks.
    public static List<string> Query(string name, string type, bool fresh, out string error)
    {
        error = null;
        var found = new List<string>();
        var wanted = Types[type];
        IntPtr list;
        if (type == "TXT") { var whole = TxtOverTcp(name); if (whole != null && whole.Count > 0) return whole; } // nothing there: Windows has the last word (VPN and split DNS)
        var code = DnsQuery_W(name, wanted, fresh ? 8u : 0u, IntPtr.Zero, out list, IntPtr.Zero);
        if (code != 0)
        {
            error = code == 9003 ? "That name does not exist." : code == 9501 ? "No " + type + " record." : code == 1460 || code == 9002 ? "The DNS server did not answer." : "The lookup failed.";
            return found;
        }
        try
        {
            // DNS_RECORD: next, name, type, length, flags, ttl, reserved, then the data (64-bit layout).
            int p = IntPtr.Size, head = p * 2 + 16;
            for (var r = list; r != IntPtr.Zero; r = Marshal.ReadIntPtr(r))
            {
                if ((ushort)Marshal.ReadInt16(r, p * 2) != wanted || (Marshal.ReadInt32(r, p * 2 + 4) & 3) != 1) continue; // answers only
                var data = IntPtr.Add(r, head);
                if (type == "A" || type == "AAAA")
                {
                    var bytes = new byte[type == "A" ? 4 : 16];
                    Marshal.Copy(data, bytes, 0, bytes.Length);
                    found.Add(new IPAddress(bytes).ToString());
                }
                else if (type == "MX") found.Add((ushort)Marshal.ReadInt16(data, p) + " " + Marshal.PtrToStringUni(Marshal.ReadIntPtr(data)));
                else if (type == "TXT")
                {
                    var count = Marshal.ReadInt32(data);
                    var text = new StringBuilder();
                    for (int i = 0; i < count && i < 64; i++) text.Append(Marshal.PtrToStringUni(Marshal.ReadIntPtr(data, p + i * p)));
                    found.Add(text.ToString());
                }
                else found.Add(Marshal.PtrToStringUni(Marshal.ReadIntPtr(data)));
            }
        }
        finally { if (list != IntPtr.Zero) DnsRecordListFree(list, 1); }
        return found;
    }
}
