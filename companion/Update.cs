using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.IO;
using System.IO.Compression;
using System.Linq;
using System.Net;
using System.Security.Cryptography;
using System.Text;
using System.Text.RegularExpressions;
using System.Threading;
using System.Windows.Forms;

// ---------- Updates from GitHub ----------
// Checks the project's GitHub releases now and then. A newer one is offered in the tray, the editor and on the panel, and is
// installed only when you choose to: the zip is checked against GitHub's fingerprint for it, unpacked next to this app
// (your data folder is never touched), and the app restarts itself. It also tells the panel when the widget in iCUE is
// older than the one this app came with, so you know to import the new Control Center.icuewidget.

class UpdateService : Service
{
    public const string Repo = "HeIIoImJoe/Xeneon-Control-Center";
    static readonly string appDir = AppDomain.CurrentDomain.BaseDirectory.TrimEnd('\\');
    public static readonly string Current = ReadVersion(Path.Combine(appDir, @"widget\manifest.json"));
    // The fingerprint of the widget files this app shipped with; the build puts the same one inside the widget package.
    public static readonly string WidgetPrint = WidgetFingerprint(Path.Combine(appDir, "widget"));

    readonly object gate = new object();
    string latest, notes, page, zipUrl, zipDigest, state = "idle", problem;
    long zipSize, progress;
    DateTime checkedAt = DateTime.MinValue, nextCheck = DateTime.UtcNow.AddSeconds(40);
    string toldAbout;

    public UpdateService() : base("update", 60000) { }
    public override bool AlwaysOn { get { return true; } }

    protected override object Read()
    {
        if (DateTime.UtcNow >= nextCheck && state != "installing") Check(false);
        lock (gate)
            return J.O("current", Current, "latest", latest, "available", Newer(latest, Current), "notes", notes, "page", page, "state", state, "problem", problem,
                "progress", zipSize > 0 ? Math.Round(100.0 * progress / zipSize) : 0, "checked", checkedAt == DateTime.MinValue ? (object)null : FoodService.Ms(checkedAt),
                "widget", WidgetPrint, "widgetFile", Path.Combine(appDir, "Control Center.icuewidget"));
    }

    public override object Do(string action, object a)
    {
        switch (action)
        {
            case "check": Check(true); return Read();
            case "install":
                lock (gate) { if (state == "installing") return null; if (!Newer(latest, Current)) throw new InvalidOperationException("There is no newer version to install."); state = "installing"; progress = 0; problem = null; }
                new Thread(Install) { IsBackground = true, Name = "update" }.Start();
                Refresh();
                return null;
            case "showWidget":
                // Opens the app's folder with the widget file selected, ready to drag into iCUE.
                var file = Path.Combine(appDir, "Control Center.icuewidget");
                Process.Start("explorer.exe", File.Exists(file) ? "/select,\"" + file + "\"" : "\"" + appDir + "\"");
                return null;
            case "page":
                Process.Start(new ProcessStartInfo(page ?? "https://github.com/" + Repo + "/releases") { UseShellExecute = true });
                return null;
        }
        return base.Do(action, a);
    }

    // ---------- Checking ----------

    void Check(bool asked)
    {
        nextCheck = DateTime.UtcNow.AddHours(6);
        try
        {
            var r = J.Parse(Get("https://api.github.com/repos/" + Repo + "/releases/latest"));
            var tag = J.S(r, "tag_name").TrimStart('v', 'V');
            object zip = J.A(r, "assets").FirstOrDefault(x => Regex.IsMatch(J.S(x, "name"), @"^Xeneon-Control-Center-[\d.]+\.zip$"));
            lock (gate)
            {
                latest = tag; notes = J.S(r, "body"); page = J.S(r, "html_url"); checkedAt = DateTime.Now;
                zipUrl = zip == null ? null : J.S(zip, "browser_download_url"); zipSize = zip == null ? 0 : (long)J.N(zip, "size");
                zipDigest = zip == null ? null : J.S(zip, "digest");
                if (state != "installing") { state = "idle"; problem = null; }
            }
            if (Newer(tag, Current) && toldAbout != tag)
            {
                toldAbout = tag;
                Program.Notify("Update available: " + tag, "Version " + tag + " of Xeneon Control Center is ready. Open the editor, or right-click the tray icon, to install it.");
                Program.UpdateMenu(tag);
            }
        }
        catch (Exception e)
        {
            Log.Write("update check: " + e.Message);
            lock (gate) if (asked) { problem = "Could not reach GitHub: " + e.Message; }
            nextCheck = DateTime.UtcNow.AddHours(1);
        }
        Refresh();
    }

    static string Get(string url)
    {
        var w = (HttpWebRequest)WebRequest.Create(url);
        w.UserAgent = "XeneonControlCenter/" + Current;
        w.Accept = "application/vnd.github+json";
        w.Timeout = 20000;
        using (var resp = w.GetResponse())
        using (var s = new StreamReader(resp.GetResponseStream(), Encoding.UTF8)) return s.ReadToEnd();
    }

    // ---------- Installing ----------

    void Install()
    {
        var temp = Path.Combine(Path.GetTempPath(), "XeneonControlCenterUpdate");
        try
        {
            string url, digest, version; long size;
            lock (gate) { url = zipUrl; digest = zipDigest; version = latest; size = zipSize; }
            if (url == null || !url.StartsWith("https://github.com/" + Repo + "/releases/download/", StringComparison.OrdinalIgnoreCase)) throw new InvalidOperationException("The release has no download for this app.");
            if (Directory.Exists(temp)) Directory.Delete(temp, true);
            Directory.CreateDirectory(temp);
            var zipFile = Path.Combine(temp, "update.zip");

            // Download, then check it is exactly the file GitHub lists for this release.
            var w = (HttpWebRequest)WebRequest.Create(url);
            w.UserAgent = "XeneonControlCenter/" + Current;
            w.Timeout = 30000;
            using (var resp = w.GetResponse())
            using (var input = resp.GetResponseStream())
            using (var output = File.Create(zipFile))
            {
                var buffer = new byte[81920]; int n;
                while ((n = input.Read(buffer, 0, buffer.Length)) > 0) { output.Write(buffer, 0, n); lock (gate) progress += n; }
            }
            var bytes = new FileInfo(zipFile).Length;
            if (size > 0 && bytes != size) throw new InvalidOperationException("The download was incomplete. Try again.");
            if (!string.IsNullOrEmpty(digest))
            {
                string hash;
                using (var sha = SHA256.Create()) using (var f = File.OpenRead(zipFile)) hash = BitConverter.ToString(sha.ComputeHash(f)).Replace("-", "").ToLowerInvariant();
                if (!digest.Equals("sha256:" + hash, StringComparison.OrdinalIgnoreCase)) throw new InvalidOperationException("The download does not match GitHub's fingerprint for it, so it was not installed.");
            }

            // Unpack and check it is this app, at the version promised.
            var unpacked = Path.Combine(temp, "files");
            ZipFile.ExtractToDirectory(zipFile, unpacked);
            var top = Directory.GetFiles(unpacked, "Xeneon Control Center.exe", SearchOption.AllDirectories).Select(Path.GetDirectoryName).FirstOrDefault();
            if (top == null || ReadVersion(Path.Combine(top, @"widget\manifest.json")) != version) throw new InvalidOperationException("The download is not the expected version of this app.");
            if (Directory.Exists(Path.Combine(top, "data"))) throw new InvalidOperationException("The download contains a data folder, so it was not installed.");

            // Swap the files in. A running program can be renamed but not overwritten, so the old ones step aside first.
            Go2Rtc.Stop();
            // The sensor helper (Hardware.cs) runs this program too; stop it so it comes back on the new version. The new
            // companion starts its task again.
            HardwareService.Run("schtasks", "/end /tn \"" + HardwareService.TaskName + "\"");
            foreach (var file in Directory.GetFiles(top, "*", SearchOption.AllDirectories))
            {
                var rel = file.Substring(top.Length + 1);
                var dest = Path.Combine(appDir, rel);
                Directory.CreateDirectory(Path.GetDirectoryName(dest));
                if (File.Exists(dest))
                {
                    try { File.Copy(file, dest, true); continue; }
                    catch (IOException)
                    {
                        // An older ".old" can still be in use (the sensor helper runs with admin rights): step aside under another name.
                        var old = dest + ".old";
                        if (File.Exists(old)) try { File.Delete(old); } catch (Exception) { old = dest + "." + DateTime.Now.Ticks + ".old"; }
                        File.Move(dest, old);
                    }
                }
                File.Copy(file, dest, true);
            }
            // Widget files the new version no longer has would make the panel's widget look out of date, so they go.
            var widgetNew = new HashSet<string>(Directory.GetFiles(Path.Combine(top, "widget"), "*", SearchOption.AllDirectories).Select(f => f.Substring(top.Length + 1)), StringComparer.OrdinalIgnoreCase);
            foreach (var f in Directory.GetFiles(Path.Combine(appDir, "widget"), "*", SearchOption.AllDirectories))
            {
                var rel = f.Substring(appDir.Length + 1);
                if (!widgetNew.Contains(rel) && !rel.EndsWith(@"\key.js", StringComparison.OrdinalIgnoreCase) && !rel.EndsWith(".old")) try { File.Delete(f); } catch (Exception) { }
            }
            Log.Write("updated to " + version);

            // Start the new version once this one has closed, then close.
            Process.Start(new ProcessStartInfo(Path.Combine(appDir, "Xeneon Control Center.exe"), "--after " + Process.GetCurrentProcess().Id) { UseShellExecute = false, WorkingDirectory = appDir });
            lock (gate) state = "restarting";
            Refresh();
            Thread.Sleep(1500);
            Program.Quit();
        }
        catch (Exception e)
        {
            Log.Write("update: " + e);
            lock (gate) { state = "failed"; problem = e.Message; }
            Refresh();
        }
        finally { try { if (Directory.Exists(temp)) Directory.Delete(temp, true); } catch (Exception) { } }
    }

    // The downloaded widget file carries no key, as it is public. On this PC the app writes its own key into its copy, so
    // importing it after an update connects straight away instead of asking for a pairing code. The file never leaves the PC.
    public static void KeyWidget()
    {
        var file = Path.Combine(appDir, "Control Center.icuewidget");
        try
        {
            if (!File.Exists(file) || string.IsNullOrEmpty(Store.Token) || !Regex.IsMatch(Store.Token, "^[A-Za-z0-9_-]+$")) return;
            using (var zip = ZipFile.Open(file, ZipArchiveMode.Update))
            {
                var entry = zip.GetEntry("scripts/key.js");
                if (entry == null) return;
                string text;
                using (var r = new StreamReader(entry.Open())) text = r.ReadToEnd();
                if (!text.Contains("window.CC_KEY='';")) return; // already keyed
                text = text.Replace("window.CC_KEY='';", "window.CC_KEY='" + Store.Token + "';");
                entry.Delete();
                using (var w = new StreamWriter(zip.CreateEntry("scripts/key.js", CompressionLevel.NoCompression).Open())) w.Write(text);
            }
            Log.Write("widget file keyed for this PC");
        }
        catch (Exception e) { Log.Write("keying the widget file: " + e.Message); }
    }

    // Files left behind by an update (the old program, renamed while it was running).
    public static void Tidy()
    {
        // Not in data: browser profiles there keep their own LOG.old files.
        var data = Path.Combine(appDir, "data") + Path.DirectorySeparatorChar;
        try { foreach (var f in Directory.GetFiles(appDir, "*.old", SearchOption.AllDirectories)) if (!f.StartsWith(data, StringComparison.OrdinalIgnoreCase)) try { File.Delete(f); } catch (Exception) { } } catch (Exception) { }
    }

    // ---------- Versions and fingerprints ----------

    static string ReadVersion(string manifest)
    {
        try { return J.S(J.Parse(File.ReadAllText(manifest)), "version"); } catch (Exception) { return "0.0.0"; }
    }

    public static bool Newer(string a, string b)
    {
        if (string.IsNullOrEmpty(a) || string.IsNullOrEmpty(b)) return false;
        var x = a.Split('.').Select(s => { int n; return int.TryParse(s, out n) ? n : 0; }).ToArray();
        var y = b.Split('.').Select(s => { int n; return int.TryParse(s, out n) ? n : 0; }).ToArray();
        for (int i = 0; i < Math.Max(x.Length, y.Length); i++)
        {
            int p = i < x.Length ? x[i] : 0, q = i < y.Length ? y[i] : 0;
            if (p != q) return p > q;
        }
        return false;
    }

    // SHA-256 over "path:sha256-of-file" lines for every widget file except key.js, paths with / in ordinal order.
    // build.ps1 works it out the same way and bakes it into the widget package.
    public static string WidgetFingerprint(string dir)
    {
        try
        {
            using (var sha = SHA256.Create())
            {
                var lines = new StringBuilder();
                foreach (var f in Directory.GetFiles(dir, "*", SearchOption.AllDirectories)
                    .Select(f => new { Full = f, Rel = f.Substring(dir.Length + 1).Replace('\\', '/') })
                    .Where(f => f.Rel != "scripts/key.js" && !f.Rel.EndsWith(".old")).OrderBy(f => f.Rel, StringComparer.Ordinal))
                    lines.Append(f.Rel).Append(':').Append(Hex(sha.ComputeHash(File.ReadAllBytes(f.Full)))).Append('\n');
                return Hex(sha.ComputeHash(Encoding.UTF8.GetBytes(lines.ToString())));
            }
        }
        catch (Exception) { return ""; }
    }

    static string Hex(byte[] b) { return BitConverter.ToString(b).Replace("-", "").ToLowerInvariant(); }
}
