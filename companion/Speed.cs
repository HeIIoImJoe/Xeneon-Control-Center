using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.IO;
using System.Linq;
using System.Net;
using System.Text.RegularExpressions;
using System.Threading;

// ---------- Speed test on Cloudflare's servers, measured the way speed.cloudflare.com does it ----------
// Same steps, sizes and maths as github.com/cloudflare/speedtest: requests grow until one takes over a second,
// the server's own processing time is taken off, and the result is the 90th percentile of every request.

class SpeedService : Service
{
    const string Host = "https://speed.cloudflare.com";

    struct Step
    {
        public char Kind; public long Bytes; public int Count; public bool Bypass;
        public Step(char kind, long bytes, int count, bool bypass = false) { Kind = kind; Bytes = bytes; Count = count; Bypass = bypass; }
    }

    // Cloudflare's default measurement list: l = latency pings, d = download, u = upload.
    static readonly Step[] Plan = {
        new Step('l', 0, 2), new Step('d', 100000, 1, true), new Step('l', 0, 20), new Step('d', 100000, 9), new Step('l', 0, 2),
        new Step('d', 1000000, 8), new Step('l', 0, 2), new Step('u', 100000, 8), new Step('l', 0, 2), new Step('u', 1000000, 6), new Step('l', 0, 2),
        new Step('d', 10000000, 6), new Step('l', 0, 2), new Step('u', 10000000, 4), new Step('l', 0, 2), new Step('d', 25000000, 4), new Step('l', 0, 2),
        new Step('u', 25000000, 4), new Step('l', 0, 2), new Step('d', 100000000, 3), new Step('l', 0, 2), new Step('u', 50000000, 3), new Step('l', 0, 2),
        new Step('d', 250000000, 2) };

    const double FinishDuration = 1000, MinDuration = 10, HeaderShare = 0.005;
    static readonly Regex serverTiming = new Regex(@"(?:^|,\s*)cfReq(?:uest)?Dur(?:ation)?;\s*dur=([0-9.]+)", RegexOptions.IgnoreCase);
    static readonly Regex speedTiming = new Regex(@"cfSpeed[a-zA-Z]*;\s*dur=([0-9.]+)", RegexOptions.IgnoreCase);
    static readonly byte[] zeros = Enumerable.Repeat((byte)'0', 65536).ToArray();

    readonly object gate = new object();
    readonly Stopwatch clock = Stopwatch.StartNew();
    readonly List<double> pings = new List<double>(), busyDown = new List<double>(), busyUp = new List<double>();
    readonly List<double[]> down = new List<double[]>(), up = new List<double[]>(); // [duration ms, bits per second]
    Thread worker;
    volatile bool cancel, testing;
    string state = "idle", phase = "", error, at, measId;
    double live, progress, loadSince, pushedAt;
    long used;

    public SpeedService() : base("speed", 5000)
    {
        try { if (File.Exists(pastFile)) past = ((object[])J.Parse(File.ReadAllText(pastFile))).ToList(); }
        catch (Exception e) { Log.Write("speed-tests.json could not be read: " + e.Message); }
    }

    // The last 20 finished tests, kept in data\\speed-tests.json, and who provided the connection in the last one.
    static readonly string pastFile = Path.Combine(Store.Dir, "speed-tests.json");
    List<object> past = new List<object>();
    string isp = "";
    internal static Func<string> AskProvider = () => Web.Send("GET", "https://ipinfo.io/json"); // the tests answer for themselves
    void Remember()
    {
        object now;
        lock (gate) if (state != "done") return;
        now = Read();
        if (J.Get(now, "down") == null) return;
        var provider = "";
        try { provider = Regex.Replace(J.S(J.Parse(AskProvider()), "org"), @"^AS\d+\s+", ""); } catch (Exception) { }
        lock (gate)
        {
            isp = provider;
            past.Insert(0, J.O("at", DateTime.Now.ToString("yyyy-MM-ddTHH:mm"), "down", J.Get(now, "down"), "up", J.Get(now, "up"), "latency", J.Get(now, "latency"), "jitter", J.Get(now, "jitter"), "isp", isp));
            if (past.Count > 20) past.RemoveRange(20, past.Count - 20);
            try { Store.WriteWhole(pastFile, System.Text.Encoding.UTF8.GetBytes(J.Text(past.ToArray()))); } catch (Exception e) { Log.Write("speed-tests.json: " + e.Message); }
        }
    }

    // The test runs in a hidden Edge when there is one: the browser times requests far more precisely than this app can,
    // and talks to Cloudflare over HTTP/2 or 3 exactly like speed.cloudflare.com does in your own browser.
    const int DebugPort = 47825;
    static readonly string edge = new[] {
        Environment.GetFolderPath(Environment.SpecialFolder.ProgramFilesX86) + @"\Microsoft\Edge\Application\msedge.exe",
        Environment.GetFolderPath(Environment.SpecialFolder.ProgramFiles) + @"\Microsoft\Edge\Application\msedge.exe" }.FirstOrDefault(File.Exists);
    static readonly string profile = Path.Combine(Store.Dir, "speedtest-browser");
    static readonly string engine = Path.Combine(AppDomain.CurrentDomain.BaseDirectory, "speed", "engine.js");
    Dictionary<string, object> remote; // the browser's latest numbers

    protected override object Read()
    {
        lock (gate)
        {
            if (remote != null)
            {
                var d = new Dictionary<string, object>(remote);
                d["state"] = state; d["error"] = error; d["at"] = at; d["past"] = past.ToArray(); d["isp"] = isp;
                if (state != "running") { d["phase"] = ""; d["live"] = 0; }
                return d;
            }
            return J.O("past", past.ToArray(), "isp", isp, "state", state, "phase", phase, "progress", Math.Round(progress, 3), "live", Math.Round(live, 1),
                "down", Mbps(down), "up", Mbps(up), "latency", Median(pings), "jitter", Jitter(pings),
                "busyDown", Median(busyDown), "busyUp", Median(busyUp), "usedMb", Math.Round(used / 1e6), "at", at, "error", error);
        }
    }

    void RunInBrowser()
    {
        Process browser = null;
        try
        {
            Devtools attached = null;
            // A browser left over from an earlier test can hold the profile, so the new one quits at once:
            // clear up and try again, and if Edge still will not start, measure without it.
            for (int attempt = 1; attached == null; attempt++)
            {
                KillBrowsers();
                Directory.CreateDirectory(profile);
                foreach (var lockFile in new[] { "lockfile", "SingletonLock" })
                    try { File.Delete(Path.Combine(profile, lockFile)); } catch (Exception) { }
                browser = Process.Start(new ProcessStartInfo(edge, "--headless=new --user-data-dir=\"" + profile + "\" --remote-debugging-address=127.0.0.1 --remote-debugging-port=" + DebugPort +
                    " --no-first-run --no-default-browser-check --disable-extensions --disable-sync --mute-audio about:blank") { UseShellExecute = false, CreateNoWindow = true });
                try { attached = Devtools.Attach(DebugPort); }
                catch (TimeoutException e)
                {
                    Log.Write("speed test: hidden browser try " + attempt + ": " + e.Message + (browser.HasExited ? " (it quit, code " + browser.ExitCode + ")" : ""));
                    try { if (!browser.HasExited) browser.Kill(); } catch (Exception) { }
                    browser = null;
                    if (attempt >= 2)
                    {
                        lock (gate) { remote = null; state = "running"; }
                        Run();
                        return;
                    }
                }
            }
            using (var tab = attached)
            {
                tab.Call("Page.enable");
                // Cloudflare's small plain-text status page on the test server, so every request after it is same-site, as on their own page.
                tab.Call("Page.navigate", J.O("url", Host + "/cdn-cgi/trace"));
                var until = DateTime.UtcNow.AddSeconds(20);
                while (Eval(tab, "location.host + ' ' + document.readyState") != "speed.cloudflare.com complete")
                {
                    if (DateTime.UtcNow > until) throw new TimeoutException("Cloudflare's test server did not load.");
                    Thread.Sleep(150);
                }
                Eval(tab, File.ReadAllText(engine));
                var started = DateTime.UtcNow;
                bool told = false;
                while (true)
                {
                    Thread.Sleep(120);
                    if ((cancel || (DateTime.UtcNow - started).TotalMinutes > 3) && !told) { Eval(tab, "window.__st.cancel = true"); told = true; }
                    var s = J.Parse(Eval(tab, "JSON.stringify(window.__st)")) as Dictionary<string, object>;
                    if (s == null) throw new InvalidOperationException("The test page stopped.");
                    var now = J.S(s, "state");
                    lock (gate)
                    {
                        remote = s;
                        phase = J.S(s, "phase");
                        if (now != "running") { state = now; error = J.Get(s, "error") as string; }
                    }
                    Push(false);
                    if (now != "running") break;
                }
                lock (gate) if (state == "done") at = DateTime.Now.ToString("HH:mm");
            }
        }
        catch (Exception e)
        {
            lock (gate) { state = cancel ? "stopped" : "error"; error = cancel ? null : e.Message; }
            if (!cancel) Log.Write("speed test: " + e.Message);
        }
        finally
        {
            try { if (browser != null && !browser.HasExited) browser.Kill(); } catch (Exception) { }
            KillBrowsers();
            Refresh();
        }
    }

    static string Eval(Devtools tab, string script)
    {
        var r = tab.Call("Runtime.evaluate", J.O("expression", script, "returnByValue", true));
        if (J.Get(r, "exceptionDetails") != null) throw new InvalidOperationException("Test page: " + J.S(r, "exceptionDetails.exception.description"));
        return J.S(r, "result.value");
    }

    // Hidden test browsers, from this run or one that ended badly.
    public static void KillBrowsers()
    {
        try
        {
            using (var s = new System.Management.ManagementObjectSearcher("SELECT ProcessId, CommandLine FROM Win32_Process WHERE Name = 'msedge.exe'"))
                foreach (System.Management.ManagementObject p in s.Get())
                    if (Convert.ToString(p["CommandLine"]).Contains(profile))
                        try { using (var gone = Process.GetProcessById(Convert.ToInt32(p["ProcessId"]))) { gone.Kill(); gone.WaitForExit(3000); } } catch (Exception) { }
        }
        catch (Exception e) { Log.Write("speed test cleanup: " + e.Message); }
    }

    public override object Do(string action, object a)
    {
        if (action == "stop") { cancel = true; return null; }
        if (action != "start") return base.Do(action, a);
        lock (gate)
        {
            if (worker != null && worker.IsAlive) return null;
            pings.Clear(); busyDown.Clear(); busyUp.Clear(); down.Clear(); up.Clear();
            state = "running"; phase = "latency"; error = null; live = 0; progress = 0; used = 0; remote = null;
            cancel = false;
            var inBrowser = edge != null && File.Exists(engine);
            worker = new Thread(() => { if (inBrowser) RunInBrowser(); else Run(); Remember(); Refresh(); }) { IsBackground = true, Name = "speed test" };
            worker.Start();
        }
        return null;
    }

    void Run()
    {
        Thread pinger = null;
        try
        {
            ServicePointManager.Expect100Continue = false;
            ServicePointManager.SecurityProtocol |= SecurityProtocolType.Tls12;
            var point = ServicePointManager.FindServicePoint(new Uri(Host));
            point.ConnectionLimit = Math.Max(point.ConnectionLimit, 8);
            measId = new Random().Next(100000000, 999999999).ToString() + new Random().Next(1000000, 9999999);

            // A browser's timings start after the connection is open, so open each one first and don't count it.
            Ping("ping"); Ping("load"); Ping("busy");

            testing = true;
            pinger = new Thread(BusyPings) { IsBackground = true, Name = "speed test pings" };
            pinger.Start();

            var finished = new HashSet<char>();
            for (int i = 0; i < Plan.Length; i++)
            {
                var step = Plan[i];
                lock (gate) progress = (double)i / Plan.Length;
                Push(true);
                if (step.Kind == 'l')
                {
                    for (int n = 0; n < step.Count; n++)
                    {
                        Check();
                        var p = Ping("ping");
                        lock (gate) pings.Add(p);
                        Push(false);
                    }
                    continue;
                }
                if (finished.Contains(step.Kind)) continue;
                lock (gate) { phase = step.Kind == 'd' ? "down" : "up"; }
                double shortest = double.MaxValue;
                for (int n = 0; n < step.Count; n++)
                {
                    Check();
                    double[] sample;
                    try { sample = step.Kind == 'd' ? Download(step.Bytes) : Upload(step.Bytes); }
                    catch (WebException e)
                    {
                        // Cloudflare turned this size away (it limits big requests from apps):
                        // keep what is measured so far and stop growing this direction.
                        var res = e.Response as HttpWebResponse;
                        if (res == null || ((int)res.StatusCode != 403 && (int)res.StatusCode != 429)) throw;
                        Log.Write("speed test: " + step.Bytes / 1000000 + " MB " + (step.Kind == 'd' ? "download" : "upload") + " refused (" + (int)res.StatusCode + "), using the smaller sizes");
                        res.Close();
                        shortest = double.MaxValue; finished.Add(step.Kind);
                        break;
                    }
                    shortest = Math.Min(shortest, sample[0]);
                    lock (gate) (step.Kind == 'd' ? down : up).Add(sample);
                    Push(false);
                }
                if (finished.Contains(step.Kind)) continue;
                // Big enough: once the quickest request of a size took over a second, that direction is measured.
                if (!step.Bypass && shortest > FinishDuration) finished.Add(step.Kind);
            }
            lock (gate) { state = "done"; at = DateTime.Now.ToString("HH:mm"); }
        }
        catch (OperationCanceledException) { lock (gate) state = "stopped"; }
        catch (Exception e)
        {
            lock (gate) { state = "error"; error = e.Message; }
            Log.Write("speed test: " + e.Message);
        }
        finally
        {
            testing = false;
            lock (gate) { phase = ""; live = 0; progress = state == "done" ? 1 : progress; }
            Refresh();
        }
    }

    void Check() { if (cancel) throw new OperationCanceledException(); }

    double Now { get { return clock.Elapsed.TotalMilliseconds; } }

    // Sends the newest numbers to the screen, at most ten times a second.
    void Push(bool now)
    {
        if (!now && Now - pushedAt < 100) return;
        pushedAt = Now;
        Refresh();
    }

    HttpWebRequest Make(string path, long bytes, string group, string during = null)
    {
        var r = (HttpWebRequest)WebRequest.Create(Host + path + "?bytes=" + bytes + (during != null ? "&during=" + during : "") + "&measId=" + measId);
        r.ConnectionGroupName = group;
        r.KeepAlive = true;
        r.Timeout = r.ReadWriteTimeout = 30000;
        r.UserAgent = "XeneonControlCenter";
        return r;
    }

    // Time the server spent on the request, which is not part of the network's time.
    static double ServerTime(WebResponse res)
    {
        var header = res.Headers["Server-Timing"];
        if (string.IsNullOrEmpty(header)) return 0;
        double v;
        var m = serverTiming.Match(header);
        if (m.Success && double.TryParse(m.Groups[1].Value, System.Globalization.NumberStyles.Float, System.Globalization.CultureInfo.InvariantCulture, out v) && v > 0.01) return v;
        double sum = 0;
        foreach (Match s in speedTiming.Matches(header))
            if (double.TryParse(s.Groups[1].Value, System.Globalization.NumberStyles.Float, System.Globalization.CultureInfo.InvariantCulture, out v)) sum += v;
        return sum > 0.01 ? sum : 0;
    }

    static void Drain(WebResponse res)
    {
        using (var s = res.GetResponseStream()) { var b = new byte[4096]; while (s.Read(b, 0, b.Length) > 0) { } }
    }

    // One empty request: time to the first byte, less the server's own time.
    double Ping(string group, string during = null)
    {
        var r = Make("/__down", 0, group, during);
        var t = Stopwatch.StartNew();
        using (var res = r.GetResponse())
        {
            double first = t.Elapsed.TotalMilliseconds;
            Drain(res);
            return Math.Max(0, first - ServerTime(res));
        }
    }

    double[] Download(long bytes)
    {
        var r = Make("/__down", bytes, "load");
        var t = Stopwatch.StartNew();
        Loading(true);
        try
        {
            using (var res = r.GetResponse())
            using (var s = res.GetResponseStream())
            {
                var serverTime = ServerTime(res);
                var buffer = new byte[1 << 17];
                long got = 0, markBytes = 0; int n;
                double mark = t.Elapsed.TotalMilliseconds;
                bool showed = false;
                while ((n = s.Read(buffer, 0, buffer.Length)) > 0)
                {
                    if (cancel) { r.Abort(); Check(); }
                    got += n;
                    var now = t.Elapsed.TotalMilliseconds;
                    if (now - mark >= 120) { Show((got - markBytes) * 8 / ((now - mark) / 1000)); mark = now; markBytes = got; showed = true; }
                }
                lock (gate) used += got;
                if (got < bytes) throw new IOException("The download was cut short.");
                var duration = t.Elapsed.TotalMilliseconds - serverTime;
                var bps = 8 * bytes * (1 + HeaderShare) / (duration / 1000);
                if (!showed) Show(bps);
                return new[] { duration, bps };
            }
        }
        finally { Loading(false); }
    }

    double[] Upload(long bytes)
    {
        var r = Make("/__up", bytes, "load");
        r.Method = "POST";
        r.ContentType = "text/plain;charset=UTF-8";
        r.ContentLength = bytes;
        r.AllowWriteStreamBuffering = false;
        var t = Stopwatch.StartNew();
        Loading(true);
        try
        {
            long sent = 0, markBytes = 0;
            double mark = 0;
            bool showed = false;
            using (var s = r.GetRequestStream())
                while (sent < bytes)
                {
                    if (cancel) { r.Abort(); Check(); }
                    var n = (int)Math.Min(zeros.Length, bytes - sent);
                    s.Write(zeros, 0, n);
                    sent += n;
                    var now = t.Elapsed.TotalMilliseconds;
                    if (now - mark >= 120 && mark > 0) { Show((sent - markBytes) * 8 / ((now - mark) / 1000)); mark = now; markBytes = sent; showed = true; }
                    else if (mark == 0) { mark = now; markBytes = sent; }
                }
            using (var res = r.GetResponse())
            {
                // Like Cloudflare: an upload ends when the server answers.
                var duration = t.Elapsed.TotalMilliseconds;
                Drain(res);
                lock (gate) used += bytes;
                var bps = 8 * bytes * (1 + HeaderShare) / (duration / 1000);
                if (!showed) Show(bps);
                return new[] { duration, bps };
            }
        }
        finally { Loading(false); }
    }

    void Show(double bps)
    {
        var mbps = bps / 1e6;
        lock (gate) live = live <= 0 ? mbps : live * 0.6 + mbps * 0.4;
        Push(false);
    }

    void Loading(bool on) { lock (gate) loadSince = on ? Now : 0; }

    // Latency while the line is busy: a ping every 400 ms during a transfer that has run for at least 250 ms.
    void BusyPings()
    {
        while (testing)
        {
            Thread.Sleep(400);
            string during;
            lock (gate) during = loadSince > 0 && Now - loadSince >= 250 ? phase : null;
            if (during != "down" && during != "up") continue;
            try
            {
                var p = Ping("busy", during == "down" ? "download" : "upload");
                lock (gate)
                {
                    var list = during == "down" ? busyDown : busyUp;
                    list.Add(p);
                    if (list.Count > 20) list.RemoveAt(0);
                }
            }
            catch (Exception) { }
        }
    }

    static double Percentile(IEnumerable<double> values, double p)
    {
        var s = values.OrderBy(x => x).ToList();
        if (s.Count == 0) return double.NaN;
        var pos = (s.Count - 1) * p;
        int lo = (int)Math.Floor(pos), hi = Math.Min(lo + 1, s.Count - 1);
        return s[lo] + (s[hi] - s[lo]) * (pos - lo);
    }

    // 90th percentile of every request long enough to measure.
    static object Mbps(List<double[]> samples)
    {
        var v = samples.Where(x => x[0] >= MinDuration && x[1] > 0 && !double.IsInfinity(x[1])).Select(x => x[1] / 1e6).ToList();
        return v.Count == 0 ? null : (object)Math.Round(Percentile(v, 0.9), 1);
    }

    static object Median(List<double> v) { return v.Count == 0 ? null : (object)Math.Round(Percentile(v, 0.5), 1); }

    // Average gap between one ping and the next.
    static object Jitter(List<double> v)
    {
        if (v.Count < 2) return null;
        double sum = 0;
        for (int i = 1; i < v.Count; i++) sum += Math.Abs(v[i] - v[i - 1]);
        return Math.Round(sum / (v.Count - 1), 1);
    }
}
