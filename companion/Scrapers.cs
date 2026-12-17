using System;
using System.Collections.Generic;
using System.IO;
using System.Linq;
using System.Net;
using System.Security.Cryptography;
using System.Text;
using System.Text.RegularExpressions;
using System.Threading;

// ---------- What the food and parcel readers look for on each website (scrapers.json) ----------
// Websites change their pages now and then. The URLs, page scripts, regexes and stage words the readers use (FoodWeb.cs,
// Food.cs, Parcels.cs) live in scrapers.json, built into this app. A fixed copy can be put on GitHub without a release:
// the app looks for it every 6 hours and takes it only if it is signed with the project's private key (the public half
// is below) and its version is higher than the one in use. Anything else is refused and the built-in copy stays.

static class Scrapers
{
    // The public half of the key sign-scrapers.ps1 signs with. The private half never leaves the owner's PC.
    internal const string PublicKey = "<RSAKeyValue><Modulus>miW4OZbdZjR/vESa7cwo5prnmK//JvDt2cBP5lWwhn7YCAtF/1HfERKPKyHy8m71vBXGra1HkMydNLd5Y0/jZ7ohee73b5WBT+zfXQi/Bg7re33qBkInW/TpMnxS51jGlnFd+MX6bMdIiBa2XRT/WfyQhgG7kCKqzUCPu7VOFznwFcso2p8s1sFHORRgtHh6Oi152RuMCmwvKTYQ2tHWBBzufftxwOrL5Nl1+eqrlmzzaAJEToRVuiSR7VXDME39Sg0ppx4HI4LF+IwjE79OzTviXjyAuNeVNTUKkNyyXVKhSy9ICEYAsNX2RJkwcH4TB5xyadA1scBe5EfyJuUzVCQJB4Q3Glix1Bs1Fy+PmQSy5kYR3+ie6HEYOtzrKqwYMeka9hNYtFfR+7KnB2isDcSn4KCDp49nxr08pbnTSp2z4uEWTwZqadK6cEKM0PJShtoGqbFOvuwzyg7A6SoNk8vE6ZjjM5vLqbCS32evO2FaLwHXiUnxtlxIBCy/qodh</Modulus><Exponent>AQAB</Exponent></RSAKeyValue>";
    static readonly string Raw = "https://raw.githubusercontent.com/" + UpdateService.Repo + "/main/companion/scrapers.json";
    static readonly string file = Path.Combine(Store.Dir, "scrapers.json");

    static readonly object gate = new object();
    static object builtIn, active;
    static int builtInVersion, activeVersion;
    static string source = "built-in", problem;
    static DateTime checkedAt = DateTime.MinValue;
    static readonly Dictionary<string, Regex> regexes = new Dictionary<string, Regex>();
    static readonly AutoResetEvent wake = new AutoResetEvent(false);

    static Scrapers() { Load(); }

    public static int Version { get { lock (gate) return activeVersion; } }
    public static string Source { get { lock (gate) return source; } }

    public static object State()
    {
        lock (gate)
            return J.O("version", activeVersion, "builtIn", builtInVersion, "source", source, "problem", problem,
                "checked", checkedAt == DateTime.MinValue ? (object)null : FoodService.Ms(checkedAt));
    }

    // The built-in copy, then data\scrapers.json if it is newer and correctly signed.
    static void Load()
    {
        var res = typeof(Scrapers).Assembly.GetManifestResourceStream("scrapers.json");
        if (res == null) throw new InvalidOperationException("This build has no scrapers.json inside: build it with build.ps1.");
        using (var s = res)
        using (var r = new StreamReader(s, Encoding.UTF8))
            builtIn = J.Parse(r.ReadToEnd());
        builtInVersion = VersionOf(builtIn);
        active = builtIn; activeVersion = builtInVersion;
        try
        {
            if (!File.Exists(file)) return;
            var why = Accept(File.ReadAllBytes(file), File.Exists(file + ".sig") ? File.ReadAllText(file + ".sig") : "", builtInVersion);
            if (why != null) { problem = "Kept the built-in copy: the downloaded one " + why; Log.Write("scrapers.json: " + problem); }
        }
        catch (Exception e) { problem = e.Message; Log.Write("scrapers.json: " + e.Message); }
    }

    // Takes a downloaded copy into use if it is signed and newer than `above`. Returns null, or why it was refused.
    static string Accept(byte[] bytes, string sig, int above)
    {
        string text;
        if (!Verify(bytes, sig, out text)) return "is not signed with the project's key";
        object parsed;
        try { parsed = J.Parse(text); } catch (Exception) { return "is not valid JSON"; }
        int v = VersionOf(parsed);
        if (v <= above) return "is version " + v + ", not newer than " + above;
        var app = J.S(parsed, "minApp");
        if (app != "" && UpdateService.Newer(app, UpdateService.Current)) return "needs app version " + app;
        lock (gate) { active = parsed; activeVersion = v; source = "downloaded"; problem = null; regexes.Clear(); }
        return null;
    }

    static int VersionOf(object o) { var v = J.Get(o, "version"); return v is int ? (int)v : 0; }

    // What is signed: the text as UTF-8 without a byte-order mark and with \n line ends (Git may change line ends).
    public static bool Verify(byte[] bytes, string sigBase64, out string text)
    {
        text = Encoding.UTF8.GetString(bytes).TrimStart('﻿').Replace("\r", "");
        try
        {
            var sig = Convert.FromBase64String((sigBase64 ?? "").Trim());
            using (var rsa = new RSACryptoServiceProvider())
            {
                rsa.PersistKeyInCsp = false;
                rsa.FromXmlString(PublicKey);
                return rsa.VerifyData(Encoding.UTF8.GetBytes(text), "SHA256", sig);
            }
        }
        catch (Exception) { return false; }
    }

    // ---------- Checking GitHub every 6 hours ----------

    public static void Start() { new Thread(Loop) { IsBackground = true, Name = "scrapers" }.Start(); }

    public static void CheckNow() { wake.Set(); }

    static void Loop()
    {
        wake.WaitOne(90000); // not while the app is starting
        while (true)
        {
            var ok = Fetch();
            wake.WaitOne(ok ? TimeSpan.FromHours(6) : TimeSpan.FromHours(1));
        }
    }

    static bool Fetch()
    {
        lock (gate) checkedAt = DateTime.Now; // when GitHub was last asked, whatever the answer
        try
        {
            var json = Download(Raw);
            var sig = Encoding.ASCII.GetString(Download(Raw + ".sig"));
            int now; lock (gate) now = activeVersion;
            string text;
            if (!Verify(json, sig, out text)) { lock (gate) problem = "The copy on GitHub is not correctly signed, so it was not used"; Log.Write("scrapers.json: GitHub copy refused (signature)"); return true; }
            if (VersionOf(J.Parse(text)) <= now) { lock (gate) if (problem != null && (problem.StartsWith("Could not") || problem.StartsWith("The copy on GitHub"))) problem = null; return true; }
            var why = Accept(json, sig, now);
            if (why != null) { lock (gate) problem = "The copy on GitHub " + why; return true; }
            // Kept for the next start. A file and signature that do not match are refused then, so a half-written pair is harmless.
            try
            {
                Directory.CreateDirectory(Store.Dir);
                File.WriteAllBytes(file + ".new", json);
                File.WriteAllText(file + ".sig", sig.Trim());
                if (File.Exists(file)) File.Delete(file);
                File.Move(file + ".new", file);
            }
            catch (Exception e) { lock (gate) problem = "In use, but could not be saved for next time: " + e.Message; }
            Log.Write("scrapers.json: now version " + Version + " from GitHub");
            return true;
        }
        catch (Exception e)
        {
            lock (gate) problem = "Could not check GitHub: " + e.Message;
            return false;
        }
    }

    static byte[] Download(string url)
    {
        var w = (HttpWebRequest)WebRequest.Create(url + "?t=" + DateTime.UtcNow.Ticks / TimeSpan.TicksPerMinute);
        w.UserAgent = "XeneonControlCenter/" + UpdateService.Current;
        w.Timeout = 20000;
        using (var resp = w.GetResponse())
        using (var s = resp.GetResponseStream())
        using (var m = new MemoryStream())
        {
            var buffer = new byte[16384]; int n, total = 0;
            while ((n = s.Read(buffer, 0, buffer.Length)) > 0) { m.Write(buffer, 0, n); if ((total += n) > 2000000) throw new InvalidOperationException("too large"); }
            return m.ToArray();
        }
    }

    // ---------- Reading values: the copy in use, then the built-in one for anything it lacks ----------

    public static object Get(string path)
    {
        object a, b;
        lock (gate) { a = active; b = builtIn; }
        return J.Get(a, path) ?? J.Get(b, path);
    }

    public static string S(string path) { var v = Get(path); return v == null ? "" : Convert.ToString(v, System.Globalization.CultureInfo.InvariantCulture); }
    public static int N(string path) { var v = Get(path); return v == null ? 0 : Convert.ToInt32(v, System.Globalization.CultureInfo.InvariantCulture); }
    public static object[] A(string path) { return Get(path) as object[] ?? new object[0]; }
    public static string[] Strings(string path) { return A(path).Select(x => Convert.ToString(x)).ToArray(); }

    // A page script, kept in the file as a list of lines.
    public static string Js(string path)
    {
        var v = Get(path);
        return v is object[] ? string.Join("\n", ((object[])v).Select(Convert.ToString)) : Convert.ToString(v);
    }

    // A regex from the file ((?i) inside makes it case-insensitive), compiled once per copy in use.
    public static Regex Rx(string path) { return Rx(path, S(path)); }
    public static Regex Rx(string key, string pattern)
    {
        lock (gate)
        {
            Regex r;
            if (!regexes.TryGetValue(key + "\n" + pattern, out r)) regexes[key + "\n" + pattern] = r = new Regex(pattern);
            return r;
        }
    }

    // A list of [name, regex] pairs, in order.
    public static List<Tuple<string, Regex>> Pairs(string path)
    {
        return A(path).Select(p => p as object[]).Where(p => p != null && p.Length >= 2)
            .Select(p => Tuple.Create(Convert.ToString(p[0]), Rx(path, Convert.ToString(p[1])))).ToList();
    }
}

// The scrapers.json in use, for the Updates page, and a check on demand.
class ScrapersService : Service
{
    public ScrapersService() : base("scrapers", 60000) { Scrapers.Start(); }
    public override bool AlwaysOn { get { return false; } }
    protected override object Read() { return Scrapers.State(); }
    public override object Do(string action, object a)
    {
        if (action == "check") { Scrapers.CheckNow(); return null; }
        return base.Do(action, a);
    }
}
