using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.IO;
using System.Linq;
using System.Runtime.InteropServices;
using System.Security.Cryptography;
using System.Text;
using System.Text.RegularExpressions;
using System.Threading;

// ---------- Diagnostic report: plain text for a support request, copied to the clipboard ----------
// Versions, screens, helpers, which connections are up (yes or no only) and the last 200 log lines. Everything is redacted
// before it leaves the companion: every value from the sign-ins, the key and the private settings (found the same way
// publish.ps1 finds them), IP addresses, URLs (only the host stays), e-mail and MAC addresses, the Windows user and PC
// names, and file paths. A last check refuses to copy it if any known private value is still in it.

static class Diagnostics
{
    public static string Build()
    {
        var b = new StringBuilder();
        b.AppendLine("Xeneon Control Center diagnostic report, " + DateTime.Now.ToString("yyyy-MM-dd HH:mm"));
        b.AppendLine();
        b.AppendLine("== Versions");
        b.AppendLine("App: " + UpdateService.Current);
        b.AppendLine("scrapers.json: " + Scrapers.Version + " (" + Scrapers.Source + ")");
        b.AppendLine("Windows: " + Safe(WindowsVersion));
        b.AppendLine(".NET: " + Safe(DotNet));
        b.AppendLine("Edge: " + Safe(() => FileVersion(Program_Files(@"Microsoft\Edge\Application\msedge.exe"))));
        b.AppendLine("iCUE: " + Safe(() => FileVersion(Program_Files(@"Corsair\Corsair iCUE5 Software\iCUE.exe") ?? Program_Files(@"Corsair\CORSAIR iCUE 4 Software\iCUE.exe"))));
        b.AppendLine();
        b.AppendLine("== Panel");
        b.AppendLine("Mode: " + Safe(() => Standalone.On ? "without iCUE (" + (Standalone.Panel == "main" ? "main" : "a named") + " panel)" : "in iCUE or a browser") + (Safe(() => Standalone.Desktop ? "yes" : "no") == "yes" ? ", hidden (desktop mode)" : ""));
        b.AppendLine("A screen connected in the last 15 s: " + (Server.Active ? "yes" : "no"));
        b.AppendLine();
        b.AppendLine("== Screens");
        foreach (var s in Safe(ScreenLines).Split('\n')) b.AppendLine(s);
        b.AppendLine();
        b.AppendLine("== Helpers");
        var hw = Snap("hardware");
        b.AppendLine("Sensors task: " + (J.B(hw, "extras.installed") ? "set up" : "not set up") + ", helper " + (J.B(hw, "extras.running") ? "running" : "not running") + (J.S(hw, "extras.state") != "" ? ", " + J.S(hw, "extras.state") : ""));
        b.AppendLine("PawnIO driver: " + Safe(() => Has(Microsoft.Win32.Registry.LocalMachine, @"SYSTEM\CurrentControlSet\Services\PawnIO") ? "installed" : "not installed"));
        b.AppendLine("LibreHardwareMonitor: " + (Exists(Path.Combine(HardwareService.Dir, "LibreHardwareMonitor.zip")) || Directory.Exists(HardwareService.Dir) && Directory.GetFiles(HardwareService.Dir, "LibreHardwareMonitor*").Length > 0 ? "downloaded" : "not downloaded"));
        b.AppendLine("PresentMon: " + (Exists(HardwareService.File_("PresentMon.exe")) ? "downloaded" : "not downloaded"));
        b.AppendLine("NVIDIA (nvml): " + (J.B(hw, "nvidia") ? "found" : "not found"));
        b.AppendLine("go2rtc: " + (Exists(Path.Combine(AppDomain.CurrentDomain.BaseDirectory, @"go2rtc\go2rtc_windows_amd64.exe")) ? "present" : "missing") + ", " + (Running("go2rtc_windows_amd64") ? "running" : "not running"));
        b.AppendLine("VLC: " + (new[] { Environment.SpecialFolder.ProgramFiles, Environment.SpecialFolder.ProgramFilesX86 }.Any(f => Exists(Path.Combine(Environment.GetFolderPath(f), @"VideoLAN\VLC\libvlc.dll"))) ? "installed" : "not installed"));
        b.AppendLine("Phone Link: " + (Running("PhoneExperienceHost") ? "running" : "not running"));
        b.AppendLine();
        b.AppendLine("== Connections (connected or not; no names, addresses or accounts)");
        foreach (var line in Connections()) b.AppendLine(line);
        b.AppendLine();
        b.AppendLine(LogHeading);
        try
        {
            var log = Path.Combine(Store.Dir, "companion.log");
            string[] lines;
            using (var f = new FileStream(log, FileMode.Open, FileAccess.Read, FileShare.ReadWrite | FileShare.Delete))
            using (var r = new StreamReader(f)) lines = r.ReadToEnd().Replace("\r", "").Split('\n');
            foreach (var l in lines.Where(x => x != "").Reverse().Take(200).Reverse()) b.AppendLine(LogLine(l));
        }
        catch (Exception e) { b.AppendLine("(log unreadable: " + e.GetType().Name + ")"); }
        return b.ToString();
    }

    // Builds, redacts and checks the report. Throws, and copies nothing, if a private value is still in it.
    public static string Report()
    {
        var secrets = Secrets();
        var names = Names();
        var text = Redact(Build(), secrets, names);
        var left = Leaks(text, secrets, names);
        if (left != null) { Log.Write("diagnostic report refused: a value from " + left + " survived redaction"); throw new InvalidOperationException("The report was not copied: a private value (from " + left + ") was still in it after redaction."); }
        return text;
    }

    // Copies the report to the clipboard; returns how many lines it has.
    public static int Copy()
    {
        var text = Report();
        Exception failed = null;
        var t = new Thread(() => { try { System.Windows.Forms.Clipboard.SetText(text); } catch (Exception e) { failed = e; } });
        t.SetApartmentState(ApartmentState.STA);
        t.Start();
        if (!t.Join(5000)) throw new InvalidOperationException("Could not copy to the clipboard: another program is holding it. Try again.");
        if (failed != null) throw new InvalidOperationException("Could not copy to the clipboard: " + failed.Message);
        Log.Write("diagnostic report copied");
        return text.Split('\n').Length;
    }

    // ---------- Redaction ----------

    public const string LogHeading = "== Last 200 log lines";
    static readonly Regex logLine = new Regex(@"^(\d{4}-\d\d-\d\d \d\d:\d\d:\d\d )([\w.-]+): (.*)$");
    // A quoted name or text: 'Desk' or "Alex". Not an apostrophe inside a word (can't).
    static readonly Regex quoted = new Regex(@"(?<=^|[\s(=\[])(['""])(?!\[hidden\]\1)(?:(?!\1)[^\r\n]){1,500}?\1(?=$|[\s),.:;\]!?])");
    // The first line of an exception: "System.IO.IOException: message". The message can quote whatever the service read.
    static readonly Regex exception = new Regex(@"\b((?:[A-Za-z_]\w*\.)*[A-Za-z_]\w*(?:Exception|Error)(?: \(0x[0-9A-Fa-f]+\))?): (?!\(message hidden\)$).+$");

    // One log line with the free text people wrote or named taken out, keeping where it came from and what kind of
    // problem it was: messages the panel sent (panel:), Discord notification titles and bodies, anything quoted
    // (panel, pack and device names) and exception messages. Running it again changes nothing.
    public static string Scrub(string line)
    {
        var m = logLine.Match(line);
        if (m.Success)
        {
            var source = m.Groups[2].Value;
            var rest = m.Groups[3].Value;
            if (source == "panel")
            {
                var kind = Regex.Match(rest, @"^[A-Za-z]*(?:Error|Exception|Rejection)\b");
                return m.Groups[1].Value + "panel: " + (kind.Success ? kind.Value + ": " : "") + "(message hidden)";
            }
            if (source == "discord")
            {
                var colon = rest.IndexOf(": ", StringComparison.Ordinal);
                if (colon >= 0 && rest.Substring(colon + 2) != "(hidden)") return m.Groups[1].Value + "discord: " + rest.Substring(0, colon) + ": (hidden)";
            }
        }
        // A line without a time is the rest of a log entry that ran onto more lines (a message or panel text with a line
        // break in it). Only a stack trace's own lines are kept: anything else could be what someone wrote.
        else if (line.Trim() != "" && !Regex.IsMatch(line, @"^\s+(at |--- )|^\(log unreadable: \w+\)$") && line != "(more lines hidden)") return "(more lines hidden)";
        line = quoted.Replace(line, q => q.Groups[1].Value + "[hidden]" + q.Groups[1].Value);
        return exception.Replace(line, "$1: (message hidden)");
    }

    // A log line for the report: scrubbed, and at most 400 characters. When cut short, a quote opened before the cut
    // and not closed would show its start, so everything from that quote on is hidden.
    public static string LogLine(string l)
    {
        var s = Scrub(l);
        if (s.Length <= 400) return s;
        s = Scrub(s.Substring(0, 400));
        var open = Regex.Match(s, @"(?<=^|[\s(=\[])(['""])(?!\[hidden\]\1)(?:(?!\1)[^\r\n])*$");
        if (open.Success) s = s.Substring(0, open.Index) + open.Groups[1].Value + "[hidden]";
        return s + "...";
    }

    // Names people chose that are often short (so Secrets() would skip them): panel names and Discord contacts.
    public static List<string> Names()
    {
        var list = new List<string>();
        try
        {
            var panels = J.Get(Store.Config, "panels") as IDictionary<string, object>;
            if (panels != null) list.AddRange(panels.Keys.Where(k => k != "main"));
        }
        catch (Exception) { }
        Action<object, string> walk = null;
        walk = (o, key) =>
        {
            var d = o as IDictionary<string, object>;
            if (d != null) { foreach (var p in d) walk(p.Value, p.Key); return; }
            var a = o as object[];
            if (a != null) { foreach (var x in a) walk(x, key); return; }
            if (o is string && Regex.IsMatch(key, @"(?i)name$")) list.Add((string)o);
        };
        try { var f = Path.Combine(Store.Dir, "discord-dms.json"); if (File.Exists(f)) walk(J.Parse(File.ReadAllText(f)), ""); } catch (Exception) { }
        try { list.AddRange(CalendarService.PrivateWords()); } catch (Exception) { } // meeting titles and places (companion\Calendar.cs)
        try { list.AddRange(StreamsService.PrivateWords()); } catch (Exception) { } // Twitch and Kick sign-in names (companion\Streams.cs)
        try { list.AddRange(TrafficService.PrivateWords()); } catch (Exception) { } // trip addresses and postcodes (companion\TransportTraffic.cs)
        try { list.AddRange(IssService.PrivateWords()); } catch (Exception) { } // the home place (companion\Iss.cs)
        return list.Select(n => n.Trim()).Where(n => n.Length >= 3).Distinct().ToList();
    }

    // Private values with where each came from: the key, every sign-in, and the private fields of the settings files.
    // The same files and the same rules as publish.ps1's check.
    public static List<KeyValuePair<string, string>> Secrets()
    {
        var list = new List<KeyValuePair<string, string>>();
        Action<string, object> add = (from, v) =>
        {
            var s = v as string;
            if (s == null) return;
            s = s.Trim();
            if (s.Length >= 6 && !Regex.IsMatch(s, @"^(true|false|null|https?://[a-z0-9.-]+/?|[a-z]+)$") && !Regex.IsMatch(s, @"\$\{CC_|^\[/|^""?127\.0\.0\.1"))
                list.Add(new KeyValuePair<string, string>(from, s));
        };
        Action<string, object, string, bool> walk = null;
        walk = (from, o, path, all) =>
        {
            var d = o as IDictionary<string, object>;
            if (d != null) { foreach (var p in d) walk(from, p.Value, path + "." + p.Key, all); return; }
            var a = o as object[];
            if (a != null) { foreach (var x in a) walk(from, x, path, all); return; }
            if (all || Regex.IsMatch(path, @"(?i)token|key|secret|pass|code|auth|cookie|serial|\bip\b|host|address|url|rtsp|user|account|id$|xuid|steam|email|name$")) add(from + path, o);
        };
        try { add("token.txt", Store.Token); } catch (Exception) { }
        try
        {
            var bin = Path.Combine(Store.Dir, "signins.bin");
            if (File.Exists(bin)) walk("signins.bin", J.Parse(Encoding.UTF8.GetString(ProtectedData.Unprotect(File.ReadAllBytes(bin), null, DataProtectionScope.CurrentUser))), "", true);
        }
        catch (Exception) { }
        // Parcels: every value (tracking numbers and labels are under "number" and "label", which the path rule misses).
        try { var pf = Path.Combine(Store.Dir, "parcels.json"); if (File.Exists(pf)) walk("parcels.json", J.Parse(File.ReadAllText(pf)), "", true); } catch (Exception) { }
        foreach (var f in new[] { "config.json", "discord-dms.json", "doorbell.json", "games.json", "notes.json", "photos.json" })
            try { var file = Path.Combine(Store.Dir, f); if (File.Exists(file)) walk(f, J.Parse(File.ReadAllText(file)), "", false); } catch (Exception) { }
        // The home place's position (Settings, Your location: companion\Iss.cs); numbers, so the path rule above skips them.
        try { var hm = IssService.Home(); if (hm != null) { add("config.json home", J.Num(J.N(hm, "lat"))); add("config.json home", J.Num(J.N(hm, "lon"))); } } catch (Exception) { }
        foreach (var f in new[] { "go2rtc.yaml", "go2rtc-cameras.yaml" })
            try
            {
                var file = Path.Combine(Store.Dir, f);
                if (File.Exists(file)) foreach (Match m in Regex.Matches(File.ReadAllText(file), @"(?:rtsp|https?)://\S+|(?<=:\s)\S{8,}")) add(f, m.Value);
            }
            catch (Exception) { }
        add("Windows user name", Environment.UserName);
        add("PC name", Environment.MachineName);
        return list;
    }

    static readonly Regex url = new Regex(@"\b([a-z][a-z0-9+.-]{1,15})://(?:[^\s/@""'<>]*@)?(\[[0-9a-f:.]+\]|[^\s/:?#""'<>]+)(?::\d+)?[^\s""'<>]*", RegexOptions.IgnoreCase);
    static readonly Regex email = new Regex(@"[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}", RegexOptions.IgnoreCase);
    static readonly Regex mac = new Regex(@"\b[0-9A-F]{2}(?:[:-][0-9A-F]{2}){5}\b|\b[0-9A-F]{4}\.[0-9A-F]{4}\.[0-9A-F]{4}\b", RegexOptions.IgnoreCase);
    static readonly Regex ipv4 = new Regex(@"(?<![\d.])(?:(?:25[0-5]|2[0-4]\d|1?\d?\d)\.){3}(?:25[0-5]|2[0-4]\d|1?\d?\d)(?![\d.])");
    // Runs of hex and colons with at least two colons; IsIpv6 then keeps only real addresses (not times like 19:05:22).
    static readonly Regex ipv6 = new Regex(@"(?<![0-9A-F:.])(?=[0-9A-F]*:[0-9A-F]*:)[0-9A-F:]{3,}(?:%\w+)?(?![0-9A-F:])", RegexOptions.IgnoreCase);
    static bool IsIpv6(string v)
    {
        var a = v.Split('%')[0];
        if (a == "::1" || Regex.IsMatch(a, @"^\d{1,2}:\d{2}(:\d{2})?$")) return false;
        var parts = a.Split(':');
        return parts.Length >= 3 && parts.Length <= 8 && parts.All(p => p.Length <= 4) && (a.Contains("::") ? parts.Length >= 3 : parts.Length == 8);
    }
    static readonly Regex path = new Regex(@"(?<![\w%])(?:[A-Z]:\\|\\\\(?![.?]\\))[^\r\n""'<>|*?]*", RegexOptions.IgnoreCase); // not \\.\DISPLAY5 (a screen's name)

    public static string Redact(string text, List<KeyValuePair<string, string>> secrets, List<string> names = null)
    {
        // Paths first (they hold the user name, which the known values below would cut out of the middle):the profile becomes %USERPROFILE%, the app folder %APP%, anything else keeps only its last part.
        var profile = Environment.GetFolderPath(Environment.SpecialFolder.UserProfile).TrimEnd('\\');
        var app = AppDomain.CurrentDomain.BaseDirectory.TrimEnd('\\');
        text = path.Replace(text, m =>
        {
            var p = m.Value;
            // A path ends where the sentence goes on: keep any ": message" or ", detail" after it.
            var tail = "";
            var cut = Regex.Match(p, @"(?:[:,;]\s|\s[-(])");
            if (cut.Success) { tail = p.Substring(cut.Index); p = p.Substring(0, cut.Index); }
            if (p.StartsWith(app, StringComparison.OrdinalIgnoreCase)) return "%APP%" + p.Substring(app.Length) + tail;
            if (profile != "" && p.StartsWith(profile, StringComparison.OrdinalIgnoreCase)) return "%USERPROFILE%" + p.Substring(profile.Length) + tail;
            var parts = p.TrimEnd('\\', ' ').Split('\\');
            return (p.StartsWith(@"\\") ? @"\\[host]\" : parts[0] + @"\") + (parts.Length > 2 ? @"...\" : "") + (parts.Length > 1 ? parts[parts.Length - 1] : "") + tail;
        });
        // Known values, longest first, so a value inside a longer one does not leave the rest behind.
        foreach (var s in secrets.Select(x => x.Value).Distinct().OrderByDescending(x => x.Length))
            text = Regex.Replace(text, Regex.Escape(s), "[private]", RegexOptions.IgnoreCase);
        text = url.Replace(text, m =>
        {
            var host = m.Groups[2].Value.ToLowerInvariant();
            var local = ipv4.IsMatch(host) && !host.StartsWith("127.") || host.StartsWith("[") || !host.Contains(".") && host != "localhost" || host.EndsWith(".local") || host.EndsWith(".lan") || host.EndsWith(".home");
            return m.Groups[1].Value.ToLowerInvariant() + "://" + (local && host != "127.0.0.1" ? "[private host]" : host);
        });
        text = email.Replace(text, "[email]");
        text = mac.Replace(text, "[mac]");
        text = ipv4.Replace(text, m => m.Value.StartsWith("127.") || m.Value == "0.0.0.0" ? m.Value : "[ip]");
        text = ipv6.Replace(text, m => IsIpv6(m.Value) ? "[ip]" : m.Value);
        foreach (var n in new[] { Environment.UserName, Environment.MachineName }.Where(n => !string.IsNullOrEmpty(n) && n.Length >= 3))
            text = Regex.Replace(text, @"(?<![A-Za-z0-9])" + Regex.Escape(n) + @"(?![A-Za-z0-9])", "[name]", RegexOptions.IgnoreCase);
        // Panel and contact names can be ordinary words ("Games", "Edge"), so only the log part, where they turn up, is searched.
        var at = text.IndexOf(LogHeading, StringComparison.Ordinal);
        if (at >= 0)
        {
            var log = text.Substring(at);
            foreach (var n in (names ?? new List<string>()).OrderByDescending(x => x.Length))
                log = Regex.Replace(log, @"(?<![A-Za-z0-9])" + Regex.Escape(n) + @"(?![A-Za-z0-9])", "[name]", RegexOptions.IgnoreCase);
            text = text.Substring(0, at) + log;
        }
        return text;
    }

    // Where a private value still in the text came from, or null. The same test as publish.ps1: the value anywhere, any case.
    public static string Leaks(string text, List<KeyValuePair<string, string>> secrets, List<string> names = null)
    {
        foreach (var s in secrets) if (text.IndexOf(s.Value, StringComparison.OrdinalIgnoreCase) >= 0) return s.Key;
        // The user and PC names, however short (Secrets() skips values under 6 letters).
        foreach (var n in new[] { Environment.UserName, Environment.MachineName }.Where(n => !string.IsNullOrEmpty(n) && n.Length >= 3))
            if (Regex.IsMatch(text, @"(?<![A-Za-z0-9])" + Regex.Escape(n) + @"(?![A-Za-z0-9])", RegexOptions.IgnoreCase)) return n == Environment.UserName ? "the Windows user name" : "the PC name";
        if (email.IsMatch(text)) return "an e-mail address";
        if (mac.IsMatch(text)) return "a MAC address";
        foreach (Match m in ipv6.Matches(text)) if (IsIpv6(m.Value)) return "an IP address";
        foreach (Match m in ipv4.Matches(text)) if (!m.Value.StartsWith("127.") && m.Value != "0.0.0.0") return "an IP address";
        var logPart = text.IndexOf(LogHeading, StringComparison.Ordinal) >= 0 ? text.Substring(text.IndexOf(LogHeading, StringComparison.Ordinal)) : "";
        foreach (var n in names ?? new List<string>())
            if (Regex.IsMatch(logPart,@"(?<![A-Za-z0-9])" + Regex.Escape(n) + @"(?![A-Za-z0-9])", RegexOptions.IgnoreCase)) return "a panel or contact name";
        // Free text in the log part: a line that Scrub would still change (a message, a quoted name, an exception message).
        var start = text.IndexOf(LogHeading, StringComparison.Ordinal);
        if (start >= 0)
            foreach (var l in text.Substring(start + LogHeading.Length).Replace("\r", "").Split('\n'))
                if (Scrub(l) != l) return "free text in the log";
        return null;
    }

    // ---------- Parts of the report ----------

    static string Safe(Func<string> f) { try { return f() ?? "unknown"; } catch (Exception e) { return "unknown (" + e.GetType().Name + ")"; } }
    static bool Exists(string f) { try { return File.Exists(f); } catch (Exception) { return false; } }
    static bool Has(Microsoft.Win32.RegistryKey root, string key) { using (var k = root.OpenSubKey(key)) return k != null; }
    static object Snap(string service) { Service s; return Program.Services.TryGetValue(service, out s) ? s.Snapshot : null; }
    static bool Running(string name) { var all = Process.GetProcessesByName(name); foreach (var p in all) p.Dispose(); return all.Length > 0; }

    static string Program_Files(string rel)
    {
        foreach (var f in new[] { Environment.SpecialFolder.ProgramFiles, Environment.SpecialFolder.ProgramFilesX86 })
        {
            var p = Path.Combine(Environment.GetFolderPath(f), rel);
            if (File.Exists(p)) return p;
        }
        return null;
    }

    static string FileVersion(string file) { return file == null ? "not installed" : FileVersionInfo.GetVersionInfo(file).ProductVersion; }

    static string WindowsVersion()
    {
        using (var k = Microsoft.Win32.Registry.LocalMachine.OpenSubKey(@"SOFTWARE\Microsoft\Windows NT\CurrentVersion"))
        {
            var build = Convert.ToString(k.GetValue("CurrentBuild"));
            var name = Convert.ToString(k.GetValue("ProductName"));
            int n; if (int.TryParse(build, out n) && n >= 22000) name = name.Replace("Windows 10", "Windows 11"); // Windows 11 still says 10 here
            return name + " " + k.GetValue("DisplayVersion") + ", build " + build + "." + k.GetValue("UBR") + (Environment.Is64BitOperatingSystem ? ", 64-bit" : "");
        }
    }

    static string DotNet()
    {
        using (var k = Microsoft.Win32.Registry.LocalMachine.OpenSubKey(@"SOFTWARE\Microsoft\NET Framework Setup\NDP\v4\Full"))
            return "Framework " + Convert.ToString(k.GetValue("Version")) + " (release " + k.GetValue("Release") + "), CLR " + Environment.Version;
    }

    // Each monitor at its real size and scaling (read with per-monitor DPI on this thread only), and which is the Edge.
    static string ScreenLines()
    {
        var old = IntPtr.Zero;
        try { old = SetThreadDpiAwarenessContext(new IntPtr(-4)); } catch (Exception) { } // per-monitor v2, this thread only
        try
        {
            var lines = new List<string>();
            EnumDisplayMonitors(IntPtr.Zero, IntPtr.Zero, (m, dc, r, l) =>
            {
                var info = new MONITORINFOEX { cbSize = Marshal.SizeOf(typeof(MONITORINFOEX)) };
                if (!GetMonitorInfo(m, ref info)) return true;
                uint dx, dy;
                var scale = GetDpiForMonitor(m, 0, out dx, out dy) == 0 ? Math.Round(dx / 96.0 * 100) + "%" : "?";
                int w = info.rcMonitor.Right - info.rcMonitor.Left, h = info.rcMonitor.Bottom - info.rcMonitor.Top;
                var mode = new DEVMODE { dmSize = (short)Marshal.SizeOf(typeof(DEVMODE)) };
                var hz = EnumDisplaySettings(info.szDevice, -1, ref mode) ? ", " + mode.dmDisplayFrequency + " Hz" : "";
                var edge = h > 0 && w >= h * 3 ? ", looks like the Xeneon Edge" : "";
                lines.Add(info.szDevice.Replace(@"\\.\", "") + ": " + w + " x " + h + " at " + info.rcMonitor.Left + "," + info.rcMonitor.Top + ", scaling " + scale + hz + ((info.dwFlags & 1) != 0 ? ", main" : "") + edge);
                return true;
            }, IntPtr.Zero);
            return string.Join("\n", lines);
        }
        finally { if (old != IntPtr.Zero) try { SetThreadDpiAwarenessContext(old); } catch (Exception) { } }
    }

    // For every service: whether it read without error, and yes/no fields that say whether something is connected.
    // Only true/false and a few known state words are shown, never names, addresses or other text.
    static IEnumerable<string> Connections()
    {
        var flag = new Regex(@"^(connected|signedIn|loggedIn|paired|linked|ready|running|available|online|reachable|found|authorized|authorised|on|active|playing|installed|enabled)$", RegexOptions.IgnoreCase);
        var states = new Regex(@"^(on|off|ok|connected|disconnected|signedOut|signing|checking|stopped|error|idle|offline|online|ready|missing|denied|allowed)$", RegexOptions.IgnoreCase);
        foreach (var p in Program.Services.OrderBy(x => x.Key))
        {
            var snap = p.Value.Snapshot as IDictionary<string, object>;
            if (snap == null) { yield return p.Key + ": not read yet"; continue; }
            var parts = new List<string>();
            if (snap.ContainsKey("error")) parts.Add("error");
            foreach (var kv in snap.Where(kv => kv.Value is bool && flag.IsMatch(kv.Key))) parts.Add(kv.Key + " " + ((bool)kv.Value ? "yes" : "no"));
            foreach (var kv in snap.Where(kv => (kv.Key == "state" || kv.Key == "status" || kv.Key == "access") && kv.Value is string && states.IsMatch((string)kv.Value))) parts.Add(kv.Key + " " + kv.Value);
            // Sites the food and parcel readers follow: connected (on) or not.
            foreach (var s in J.A(snap, "sites")) parts.Add(J.S(s, "id") + " " + (J.S(s, "state") == "on" ? "connected" : "not connected"));
            foreach (var s in J.A(snap, "web.sites")) parts.Add(J.S(s, "id") + " " + (J.S(s, "state") == "on" ? "connected" : "not connected"));
            yield return p.Key + ": " + (parts.Count > 0 ? string.Join(", ", parts) : "ok");
        }
    }

    delegate bool MonitorEnum(IntPtr monitor, IntPtr dc, IntPtr rect, IntPtr data);
    [StructLayout(LayoutKind.Sequential)] struct RECT { public int Left, Top, Right, Bottom; }
    [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
    struct MONITORINFOEX { public int cbSize; public RECT rcMonitor, rcWork; public uint dwFlags; [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 32)] public string szDevice; }
    [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
    struct DEVMODE
    {
        [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 32)] public string dmDeviceName;
        public short dmSpecVersion, dmDriverVersion, dmSize, dmDriverExtra; public int dmFields, dmPositionX, dmPositionY, dmDisplayOrientation, dmDisplayFixedOutput;
        public short dmColor, dmDuplex, dmYResolution, dmTTOption, dmCollate;
        [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 32)] public string dmFormName;
        public short dmLogPixels; public int dmBitsPerPel, dmPelsWidth, dmPelsHeight, dmDisplayFlags, dmDisplayFrequency;
        public int dmICMMethod, dmICMIntent, dmMediaType, dmDitherType, dmReserved1, dmReserved2, dmPanningWidth, dmPanningHeight;
    }
    [DllImport("user32.dll")] static extern bool EnumDisplayMonitors(IntPtr dc, IntPtr clip, MonitorEnum f, IntPtr data);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern bool GetMonitorInfo(IntPtr monitor, ref MONITORINFOEX info);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern bool EnumDisplaySettings(string device, int mode, ref DEVMODE dm);
    [DllImport("shcore.dll")] static extern int GetDpiForMonitor(IntPtr monitor, int type, out uint x, out uint y);
    [DllImport("user32.dll")] static extern IntPtr SetThreadDpiAwarenessContext(IntPtr context);
}

// The report on demand, from the editor's Updates page (the tray has its own item).
class DiagnosticsService : Service
{
    public DiagnosticsService() : base("diagnostics", 600000) { }
    protected override object Read() { return J.O("ready", true); }
    public override object Do(string action, object a)
    {
        if (action == "copy") return J.O("lines", Diagnostics.Copy());
        return base.Do(action, a);
    }
}
