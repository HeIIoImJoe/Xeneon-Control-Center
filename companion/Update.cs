using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.IO;
using System.IO.Compression;
using System.Linq;
using System.Net;
using System.Runtime.InteropServices;
using System.Security.Cryptography;
using System.Security.Cryptography.X509Certificates;
using System.Text;
using System.Text.RegularExpressions;
using System.Threading;
using System.Windows.Forms;

// ---------- Updates from GitHub ----------
// Checks the project's GitHub releases now and then. A newer one is offered in the tray, the editor and on the panel, and is
// installed only when you choose to: the zip is checked against GitHub's fingerprint for it, unpacked next to this app
// (your data folder is never touched), and the app restarts itself. It also tells the panel when the widget in iCUE is
// older than the one this app came with, so you know to import the new Control Center.icuewidget.
// A release may also carry SHA256SUMS.txt (the zip must match it too), and once releases are code-signed, a signed app only
// swaps in a new program signed by the same publisher. Those come from GitHub like the zip does, so a release must also carry
// FILES.sha256, a list of every file in it, signed with the project's key (sign-release.ps1; the key stays on the owner's PC).

class UpdateService : Service
{
    public const string Repo = "HeIIoImJoe/Xeneon-Control-Center";
    // The project is moving to this name. GitHub sends the old address on to the new one, but its download links then carry
    // the new name, so both are accepted, before and after the move. No other address ever is.
    const string NextRepo = "HeIIoImJoe/TileDock";
    const string ZipPattern = @"^(Xeneon-Control-Center|TileDock)-[\d.]+\.zip$";
    static readonly string appDir = AppDomain.CurrentDomain.BaseDirectory.TrimEnd('\\');
    static readonly string widgetFile = Path.Combine(appDir, "Control Center.icuewidget"); // carries this PC's key once KeyWidget has run
    public static readonly string Current = ReadVersion(Path.Combine(appDir, @"widget\manifest.json"));
    // The fingerprint of the widget files this app shipped with; the build puts the same one inside the widget package.
    public static readonly string WidgetPrint = WidgetFingerprint(Path.Combine(appDir, "widget"));

    readonly object gate = new object();
    string latest, notes, page, zipUrl, zipName, zipDigest, sumsUrl, listUrl, listSigUrl, state = "idle", problem;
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
                "widget", WidgetPrint, "widgetFile", widgetFile);
    }

    public override object Do(string action, object a)
    {
        switch (action)
        {
            case "check": Check(true); return Read();
            case "install":
                lock (gate) { if (state == "installing") return null; if (!Newer(latest, Current)) throw new InvalidOperationException("There is no newer version to install."); state = "installing"; progress = 0; problem = null; }
                new Thread(DownloadAndSwap) { IsBackground = true, Name = "update" }.Start();
                Refresh();
                return null;
            case "showWidget":
                // Opens the folder with the widget file selected, ready to drag into iCUE.
                var file = widgetFile;
                Process.Start("explorer.exe", File.Exists(file) ? "/select,\"" + file + "\"" : "\"" + Path.GetDirectoryName(file) + "\"");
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
            // Only a version number is an app release (the skins-library release, which holds downloads only, is not one).
            if (!Regex.IsMatch(tag, @"^\d+(\.\d+)+$")) throw new InvalidOperationException("The latest GitHub release (" + tag + ") is not a version of the app.");
            object zip = J.A(r, "assets").FirstOrDefault(x => Regex.IsMatch(J.S(x, "name"), ZipPattern));
            object sums = J.A(r, "assets").FirstOrDefault(x => J.S(x, "name") == "SHA256SUMS.txt");
            object list = J.A(r, "assets").FirstOrDefault(x => J.S(x, "name") == "FILES.sha256");
            object listSig = J.A(r, "assets").FirstOrDefault(x => J.S(x, "name") == "FILES.sha256.sig");
            lock (gate)
            {
                latest = tag; notes = J.S(r, "body"); page = J.S(r, "html_url"); checkedAt = DateTime.Now;
                zipUrl = zip == null ? null : J.S(zip, "browser_download_url"); zipSize = zip == null ? 0 : (long)J.N(zip, "size");
                zipName = zip == null ? null : J.S(zip, "name");
                zipDigest = zip == null ? null : J.S(zip, "digest");
                sumsUrl = sums == null ? null : J.S(sums, "browser_download_url");
                listUrl = list == null ? null : J.S(list, "browser_download_url");
                listSigUrl = listSig == null ? null : J.S(listSig, "browser_download_url");
                if (state != "installing") { state = "idle"; problem = null; }
            }
            if (Newer(tag, Current) && toldAbout != tag)
            {
                toldAbout = tag;
                Program.Notify("Update available: " + tag, "Version " + tag + " of TileDock is ready. Open the editor, or right-click the tray icon, to install it.");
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

    void DownloadAndSwap()
    {
        var temp = Path.Combine(Path.GetTempPath(), "XeneonControlCenterUpdate");
        try
        {
            string url, name, digest, sums, list, listSig, version; long size;
            lock (gate) { url = zipUrl; name = zipName; digest = zipDigest; sums = sumsUrl; list = listUrl; listSig = listSigUrl; version = latest; size = zipSize; }
            if (!FromReleases(url)) throw new InvalidOperationException("The release has no download for this app.");
            // Only newer versions are ever installed, and each of those has the signed list, so none is accepted without it.
            if (!FromReleases(list) || !FromReleases(listSig)) throw new InvalidOperationException("This release has no signed list of its files, so it was not installed.");
            string files;
            if (!Scrapers.Verify(Encoding.UTF8.GetBytes(Get(list)), Get(listSig), out files))
                throw new InvalidOperationException("The release's list of files is not signed with the project's key, so nothing was installed.");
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
            string hash;
            using (var sha = SHA256.Create()) using (var f = File.OpenRead(zipFile)) hash = Hex(sha.ComputeHash(f));
            if (!string.IsNullOrEmpty(digest) && !digest.Equals("sha256:" + hash, StringComparison.OrdinalIgnoreCase))
                throw new InvalidOperationException("The download does not match GitHub's fingerprint for it, so it was not installed.");
            // Releases made before SHA256SUMS.txt don't have one; when there is one, it must list this zip and match.
            if (sums != null)
            {
                if (!FromReleases(sums)) throw new InvalidOperationException("The release's checksum file is not where it should be, so nothing was installed.");
                if (!hash.Equals(ListedHash(Get(sums), name), StringComparison.OrdinalIgnoreCase))
                    throw new InvalidOperationException("The download does not match the release's SHA256SUMS.txt, so it was not installed.");
            }

            // Unpack and check it is this app, at the version promised.
            var unpacked = Path.Combine(temp, "files");
            // No entry may point outside the folder it is unpacked into.
            using (var zip = ZipFile.OpenRead(zipFile))
                if (zip.Entries.Any(e => e.FullName.Contains(":") || e.FullName.StartsWith("/") || e.FullName.StartsWith("\\") || e.FullName.Split('/', '\\').Contains("..")))
                    throw new InvalidOperationException("The download has a file path that is not allowed, so it was not installed.");
            ZipFile.ExtractToDirectory(zipFile, unpacked);
            var top = Directory.GetFiles(unpacked, "Xeneon Control Center.exe", SearchOption.AllDirectories).Select(Path.GetDirectoryName).FirstOrDefault();
            if (top == null || ReadVersion(Path.Combine(top, @"widget\manifest.json")) != version) throw new InvalidOperationException("The download is not the expected version of this app.");
            if (Directory.Exists(Path.Combine(top, "data"))) throw new InvalidOperationException("The download contains a data folder, so it was not installed.");
            CheckFiles(unpacked, top, files, version);
            CheckPublisher(Path.Combine(top, "Xeneon Control Center.exe"));

            // Swap the files in. A running program can be renamed but not overwritten, so the old ones step aside first.
            StopHelpers();
            foreach (var file in Directory.GetFiles(top, "*", SearchOption.AllDirectories))
            {
                var rel = file.Substring(top.Length + 1);
                PutFile(file, Path.Combine(appDir, rel));
            }
            // Widget files the new version no longer has would make the panel's widget look out of date, so they go.
            DropOldWidgetFiles(top, appDir);
            // The skins an older version shipped beside the program are copied to the downloads folder first (the ones the new list
            // still names), so they stay "downloaded". Downloads live in the data folder, which an update never touches.
            CenterpieceService.AdoptShipped();
            // Included skins (skins\included.json) the new version no longer ships go too, so the list and its files match.
            var skinsDir = Path.Combine(appDir, "skins");
            if (Directory.Exists(skinsDir))
            {
                var skinsNew = Directory.Exists(Path.Combine(top, "skins")) ? new HashSet<string>(Directory.GetFiles(Path.Combine(top, "skins"), "*", SearchOption.AllDirectories).Select(f => f.Substring(top.Length + 1)), StringComparer.OrdinalIgnoreCase) : new HashSet<string>(StringComparer.OrdinalIgnoreCase);
                foreach (var f in OwnFiles(skinsDir))
                {
                    var rel = f.Substring(appDir.Length + 1);
                    if (!skinsNew.Contains(rel) && !rel.EndsWith(".old")) try { File.Delete(f); } catch (Exception) { }
                }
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

    internal static void PutFile(string file, string dest)
    {
        Directory.CreateDirectory(Path.GetDirectoryName(dest));
        if (File.Exists(dest))
        {
            try { File.Copy(file, dest, true); return; }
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

    internal static void DropOldWidgetFiles(string from, string to)
    {
        var widgetNew = new HashSet<string>(Directory.GetFiles(Path.Combine(from, "widget"), "*", SearchOption.AllDirectories).Select(f => f.Substring(from.Length + 1)), StringComparer.OrdinalIgnoreCase);
        foreach (var f in OwnFiles(Path.Combine(to, "widget")))
        {
            var rel = f.Substring(to.Length + 1);
            if (!widgetNew.Contains(rel) && !rel.EndsWith(@"\key.js", StringComparison.OrdinalIgnoreCase) && !rel.EndsWith(".old")) try { File.Delete(f); } catch (Exception) { }
        }
    }

    // The files under a folder of the app, for clean-up: a folder link (junction or symbolic link) is never followed, so
    // nothing outside the app's folder can be deleted, wherever a link inside it points.
    static List<string> OwnFiles(string folder)
    {
        var files = new List<string>();
        var root = Path.GetFullPath(folder).TrimEnd('\\') + "\\";
        var todo = new Stack<string>();
        todo.Push(folder);
        while (todo.Count > 0)
        {
            var d = todo.Pop();
            // Anything that cannot be read (gone, or locked) is skipped: the update's files are already in place.
            try
            {
                if ((File.GetAttributes(d) & FileAttributes.ReparsePoint) != 0) continue;
                foreach (var f in Directory.GetFiles(d))
                    try { if ((File.GetAttributes(f) & FileAttributes.ReparsePoint) == 0 && Path.GetFullPath(f).StartsWith(root, StringComparison.OrdinalIgnoreCase)) files.Add(f); }
                    catch (Exception) { }
                foreach (var sub in Directory.GetDirectories(d)) todo.Push(sub);
            }
            catch (Exception) { }
        }
        return files;
    }

    static bool FromReleases(string url)
    {
        return url != null && new[] { Repo, NextRepo }.Any(r => url.StartsWith("https://github.com/" + r + "/releases/download/", StringComparison.OrdinalIgnoreCase));
    }

    // The hash SHA256SUMS.txt gives for one file ("<64 hex digits>  <name>" per line, as sha256sum writes it), or "".
    static string ListedHash(string sums, string name)
    {
        foreach (var line in (sums ?? "").Split('\n'))
        {
            var m = Regex.Match(line.Trim(), @"^([0-9a-fA-F]{64})\s+\*?(.+)$");
            if (m.Success && m.Groups[2].Value == name) return m.Groups[1].Value;
        }
        return "";
    }

    // Every unpacked file must be in the signed list with the same SHA-256, and every listed file must be there.
    static void CheckFiles(string unpacked, string top, string list, string version)
    {
        var lines = list.Split(new[] { '\n' }, StringSplitOptions.RemoveEmptyEntries);
        if (lines.Length < 2 || lines[0] != "xcc-files " + version) throw new InvalidOperationException("The signed list of files is for another version, so nothing was installed.");
        var listed = new Dictionary<string, string>(StringComparer.OrdinalIgnoreCase);
        foreach (var line in lines.Skip(1))
        {
            var m = Regex.Match(line, @"^([0-9a-f]{64})  (.+)$");
            if (!m.Success || listed.ContainsKey(m.Groups[2].Value)) throw new InvalidOperationException("The signed list of files cannot be read, so nothing was installed.");
            listed.Add(m.Groups[2].Value, m.Groups[1].Value);
        }
        using (var sha = SHA256.Create())
            foreach (var file in Directory.GetFiles(unpacked, "*", SearchOption.AllDirectories))
            {
                var rel = file.StartsWith(top + "\\", StringComparison.OrdinalIgnoreCase) ? file.Substring(top.Length + 1).Replace('\\', '/') : "";
                string expected, actual;
                using (var f = File.OpenRead(file)) actual = Hex(sha.ComputeHash(f));
                if (!listed.TryGetValue(rel, out expected) || expected != actual)
                    throw new InvalidOperationException("The download's " + Path.GetFileName(file) + " does not match the signed list of files, so nothing was installed.");
                listed.Remove(rel);
            }
        if (listed.Count > 0) throw new InvalidOperationException("The download is missing " + listed.Keys.First() + ", so it was not installed.");
    }

    static void StopHelpers()
    {
        Go2Rtc.Stop();
        // The sensor helper (Hardware.cs) runs this program too; stop it so it comes back on the new version. The new
        // companion starts its task again.
        // Only when the task still runs this program (set up before 2.54.9): the helper's own program is not replaced.
        if (HardwareService.OldTask()) HardwareService.Run("schtasks", "/end /tn \"" + HardwareService.TaskName + "\"");
    }

    // ---------- Code signature ----------

    // Once this program is signed, only a program signed by the same publisher replaces it. An unsigned copy (every release
    // before signing, or one built from source) has nothing to compare with, so it relies on the checksums above.
    static void CheckPublisher(string newExe)
    {
        var mine = Publisher(Application.ExecutablePath);
        if (mine == null) return;
        if (!SignatureHolds(newExe) || Publisher(newExe) != mine)
            throw new InvalidOperationException("The new version is not signed by the same publisher as this one, so it was not installed.");
    }

    static string Publisher(string file)
    {
        try { return X509Certificate.CreateFromSignedFile(file).Subject; }
        catch (CryptographicException) { return null; }
    }

    [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
    struct WinTrustFile { public int Size; [MarshalAs(UnmanagedType.LPWStr)] public string Path; public IntPtr Handle, KnownSubject; }

    [StructLayout(LayoutKind.Sequential)]
    struct WinTrustData
    {
        public int Size; public IntPtr PolicyCallback, SipClient;
        public int UiChoice, RevocationChecks, UnionChoice; public IntPtr File;
        public int StateAction; public IntPtr StateData, UrlReference;
        public int ProvFlags, UiContext; public IntPtr SignatureSettings;
    }

    [DllImport("wintrust.dll")]
    static extern int WinVerifyTrust(IntPtr window, ref Guid action, ref WinTrustData data);

    // Windows' own Authenticode check: the file is unchanged since it was signed and the certificate chain is trusted.
    // Reading the certificate alone (as Publisher does) would not notice a changed file.
    static bool SignatureHolds(string file)
    {
        var info = new WinTrustFile { Size = Marshal.SizeOf(typeof(WinTrustFile)), Path = file };
        var pointer = Marshal.AllocHGlobal(info.Size);
        try
        {
            Marshal.StructureToPtr(info, pointer, false);
            var data = new WinTrustData { Size = Marshal.SizeOf(typeof(WinTrustData)), UiChoice = 2 /* none */, UnionChoice = 1 /* a file */, File = pointer };
            var verify = new Guid("00AAC56B-CD44-11d0-8CC2-00C04FC295EE"); // WINTRUST_ACTION_GENERIC_VERIFY_V2
            return WinVerifyTrust(new IntPtr(-1), ref verify, ref data) == 0;
        }
        finally { Marshal.DestroyStructure(pointer, typeof(WinTrustFile)); Marshal.FreeHGlobal(pointer); }
    }

    // The downloaded widget file carries no key, as it is public. On this PC the app writes its own key into its copy, so
    // importing it after an update connects straight away instead of asking for a pairing code. The file never leaves the PC.
    public static void KeyWidget()
    {
        var file = widgetFile;
        try
        {
            if (!File.Exists(file) || string.IsNullOrEmpty(Store.Token) || !Regex.IsMatch(Store.Token, "^[A-Za-z0-9_-]+$")) return;
            using (var zip = ZipFile.Open(file, ZipArchiveMode.Update))
            {
                var entry = zip.GetEntry("scripts/key.js");
                if (entry == null) return;
                string text;
                using (var r = new StreamReader(entry.Open())) text = r.ReadToEnd();
                var keyed = Regex.Replace(text, "window\\.CC_KEY='[^']*';", "window.CC_KEY='" + Store.Token + "';");
                if (keyed == text) return; // already has this setup's key (one from another setup is replaced)
                text = keyed;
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
        // OwnFiles never follows a folder link, so a link inside the app folder cannot lead this to files elsewhere.
        var data = Path.Combine(appDir, "data") + Path.DirectorySeparatorChar;
        try
        {
            var files = new List<string>(Directory.GetFiles(appDir, "*.old"));
            foreach (var d in Directory.GetDirectories(appDir))
                if (!(d + Path.DirectorySeparatorChar).StartsWith(data, StringComparison.OrdinalIgnoreCase)) files.AddRange(OwnFiles(d).Where(f => f.EndsWith(".old", StringComparison.OrdinalIgnoreCase)));
            foreach (var f in files) try { if ((File.GetAttributes(f) & FileAttributes.ReparsePoint) == 0) File.Delete(f); } catch (Exception) { }
        }
        catch (Exception) { }
    }

    // ---------- Versions and fingerprints ----------

    internal static string VersionIn(string dir) { return ReadVersion(Path.Combine(dir, @"widget\manifest.json")); }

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
