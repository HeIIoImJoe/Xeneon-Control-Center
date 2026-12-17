using System;
using System.Collections.Generic;
using System.IO;
using System.Linq;
using System.Net;
using System.Security.Cryptography;
using System.Text.RegularExpressions;
using System.Threading;

// The included skins and games are not in the app's zip any more (they were over half of it): each one is a file in the
// project's long-lived "skins-library" GitHub release, named with its version (cipher-six-1.0.0.pak) so every version of the
// app finds the file its own list names. skins\included.json still comes with each update (it is in the signed file list), with
// each file's SHA-256 and size; a download is saved only when it has exactly that size and hash. Downloads live in the data
// folder (skins-downloads), so updating the app never touches them.
partial class CenterpieceService
{
    // Never "latest" on GitHub (the updater reads releases/latest), and only ever read by file name.
    const string LibraryUrl = "https://github.com/" + UpdateService.Repo + "/releases/download/skins-library/";
    const string AssetPattern = @"^[a-z0-9][a-z0-9_-]*(\.[0-9]+)*\.pak$";
    static readonly string downloadsDir = Path.Combine(Store.Dir, "skins-downloads");
    static readonly string adoptedFile = Path.Combine(dir, "included-adopted.json");

    class IncDownload { public long Done, Total; public string Error; public bool Running; }
    static readonly Dictionary<string, IncDownload> incDownloads = new Dictionary<string, IncDownload>();
    static readonly object incGate = new object();
    static bool adoptTried;

    // The name of one entry's file on the library release and in the downloads folder.
    static string IncludedAsset(Dictionary<string, object> x)
    {
        var asset = J.S(x, "asset");
        return asset != "" ? asset : J.S(x, "file");
    }

    static string DownloadedPath(Dictionary<string, object> x) { return Path.Combine(downloadsDir, IncludedAsset(x)); }

    static bool IncludedDownloaded(Dictionary<string, object> x)
    {
        try { return new FileInfo(DownloadedPath(x)).Exists && new FileInfo(DownloadedPath(x)).Length == (long)J.N(x, "size"); }
        catch (Exception) { return false; }
    }

    // An older version of this skin that was downloaded before: the list now names a newer one.
    static bool IncludedOldDownload(Dictionary<string, object> x)
    {
        try
        {
            if (!Directory.Exists(downloadsDir)) return false;
            var old = new Regex("^" + Regex.Escape(J.S(x, "id")) + @"-[0-9]+(\.[0-9]+)*\.pak$");
            return Directory.GetFiles(downloadsDir, "*.pak").Select(Path.GetFileName).Any(n => old.IsMatch(n) && n != IncludedAsset(x));
        }
        catch (Exception) { return false; }
    }

    object IncludedDownload(string id)
    {
        var x = IncludedItem(id);
        if (x == null) throw new ArgumentException("That included skin is not in this version of the app.");
        if (IncludedDownloaded(x)) return null;
        IncDownload d;
        lock (incGate)
        {
            if (incDownloads.TryGetValue(id, out d) && d.Running) return null;
            d = new IncDownload { Running = true, Total = (long)J.N(x, "size") };
            incDownloads[id] = d;
        }
        Changes.Bump();
        new Thread(() =>
        {
            try
            {
                long last = 0;
                DownloadIncluded(x, LibraryUrl, (done, total) =>
                {
                    lock (incGate) { d.Done = done; d.Total = total; }
                    if (done - last > total / 50) { last = done; Changes.Bump(); }
                });
                lock (incGate) { d.Error = null; d.Running = false; }
                Log.Write("centerpiece: downloaded " + IncludedAsset(x));
            }
            catch (Exception e)
            {
                lock (incGate) { d.Error = e is ArgumentException ? e.Message : "The download did not finish. Try again."; d.Running = false; }
                Log.Write("centerpiece: download of " + IncludedAsset(x) + " failed: " + e.Message);
            }
            Changes.Bump();
        }) { IsBackground = true, Name = "skin-download" }.Start();
        return null;
    }

    // Downloads one file to the downloads folder: exactly the listed size, exactly the listed SHA-256, or nothing is kept.
    // Errors are ArgumentExceptions whose text is shown as it is.
    // folder: where it goes (the included skins' downloads folder unless another is given, as community skins do).
    static void DownloadIncluded(Dictionary<string, object> x, string baseUrl, Action<long, long> progress, string folder = null)
    {
        var into = folder ?? downloadsDir;
        var asset = IncludedAsset(x);
        if (!Regex.IsMatch(asset, AssetPattern)) throw new ArgumentException("That skin's file name is not valid.");
        long size = (long)J.N(x, "size");
        string want = J.S(x, "sha256");
        if (size <= 0 || size > MaxFile || !Regex.IsMatch(want, "^[0-9a-f]{64}$")) throw new ArgumentException("That skin's entry in the list is not valid.");
        Directory.CreateDirectory(into);
        var part = Path.Combine(into, asset + ".part");
        var dest = Path.Combine(into, asset);
        try
        {
            string got;
            long total = 0;
            try
            {
                var w = (HttpWebRequest)WebRequest.Create(baseUrl + asset);
                w.UserAgent = "XeneonControlCenter/" + UpdateService.Current;
                w.Timeout = 30000; w.ReadWriteTimeout = 30000;
                using (var resp = w.GetResponse())
                using (var input = resp.GetResponseStream())
                using (var output = File.Create(part))
                using (var sha = SHA256.Create())
                {
                    var buffer = new byte[81920]; int n;
                    while ((n = input.Read(buffer, 0, buffer.Length)) > 0)
                    {
                        total += n;
                        if (total > size) throw new ArgumentException("The download is bigger than the list says, so it was not saved.");
                        output.Write(buffer, 0, n); sha.TransformBlock(buffer, 0, n, null, 0);
                        progress(total, size);
                    }
                    sha.TransformFinalBlock(new byte[0], 0, 0);
                    got = string.Concat(sha.Hash.Select(b => b.ToString("x2")));
                }
            }
            catch (WebException e)
            {
                var status = e.Response as HttpWebResponse;
                if (status != null && status.StatusCode == HttpStatusCode.NotFound)
                    throw new ArgumentException("This skin is not on the download server yet. Update the app, or try again later.");
                if (status != null) throw new ArgumentException("GitHub answered " + (int)status.StatusCode + ". Try again later.");
                throw new ArgumentException("Could not reach GitHub. Downloads need an internet connection.");
            }
            catch (IOException) { throw new ArgumentException("The download stopped (the connection dropped, or the file could not be saved). Try again."); }
            if (total != size) throw new ArgumentException("The download was incomplete, so it was not saved. Try again.");
            if (got != want) throw new ArgumentException("The download does not match the app's list (its SHA-256 differs), so it was not saved.");
            if (File.Exists(dest)) File.Delete(dest);
            File.Move(part, dest);
            // An older version of the same skin is not needed any more.
            var older = new Regex("^" + Regex.Escape(J.S(x, "id")) + @"-[0-9]+(\.[0-9]+)*\.pak$");
            foreach (var f in Directory.GetFiles(into, "*.pak")) if (older.IsMatch(Path.GetFileName(f)) && Path.GetFileName(f) != asset) try { File.Delete(f); } catch (Exception) { }
        }
        finally { try { if (File.Exists(part)) File.Delete(part); } catch (Exception) { } }
    }

    object IncludedRemove(string id)
    {
        var x = IncludedItem(id);
        if (x == null) throw new ArgumentException("That included skin is not in this version of the app.");
        lock (incGate) { IncDownload d; if (incDownloads.TryGetValue(id, out d) && d.Running) throw new ArgumentException("It is still downloading."); incDownloads.Remove(id); }
        var any = new Regex("^" + Regex.Escape(id) + @"-[0-9]+(\.[0-9]+)*\.pak$");
        if (Directory.Exists(downloadsDir))
            foreach (var f in Directory.GetFiles(downloadsDir, "*.pak"))
                if (any.IsMatch(Path.GetFileName(f))) try { File.Delete(f); } catch (Exception e) { throw new ArgumentException("The file could not be removed: " + e.Message); }
        Changes.Bump();
        return null;
    }

    // Copies in the files an older app version shipped (skins\*.pak beside the program): the ones the list names, with the
    // hash it gives, so they show as downloaded. Once per file, so removing a download is not undone at the next start.
    // (The update calls it before it clears the skins folder.)
    public static void AdoptShipped()
    {
        try
        {
            var from = Path.Combine(includedDir);
            if (!Directory.Exists(from)) return;
            var done = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
            try { if (File.Exists(adoptedFile)) foreach (var n in J.A(J.Parse(File.ReadAllText(adoptedFile)), "done").Select(Convert.ToString)) done.Add(n); } catch (Exception) { }
            bool changed = false;
            foreach (var x in IncludedItems())
            {
                var asset = IncludedAsset(x);
                if (done.Contains(asset) || IncludedDownloaded(x)) continue;
                var source = Path.Combine(from, J.S(x, "file"));
                if (!File.Exists(source) || new FileInfo(source).Length != (long)J.N(x, "size")) continue;
                string sum;
                using (var sha = SHA256.Create()) using (var f = File.OpenRead(source)) sum = string.Concat(sha.ComputeHash(f).Select(b => b.ToString("x2")));
                if (sum != J.S(x, "sha256")) continue;
                Directory.CreateDirectory(downloadsDir);
                var part = Path.Combine(downloadsDir, asset + ".part");
                File.Copy(source, part, true);
                if (File.Exists(DownloadedPath(x))) File.Delete(DownloadedPath(x));
                File.Move(part, DownloadedPath(x));
                done.Add(asset); changed = true;
            }
            if (changed)
            {
                Directory.CreateDirectory(dir);
                File.WriteAllText(adoptedFile, J.Text(J.O("done", done.OrderBy(n => n).Cast<object>().ToArray())));
                Log.Write("centerpiece: the skins that came with the app are now in the downloads folder");
            }
        }
        catch (Exception e) { Log.Write("centerpiece: could not adopt the shipped skins: " + e.Message); }
    }

    // What the panel shows for one entry's download.
    static object[] IncludedDownloadState(string id, Dictionary<string, object> x)
    {
        IncDownload d;
        lock (incGate)
        {
            incDownloads.TryGetValue(id, out d);
            if (d != null) return new object[] { d.Running, d.Total > 0 ? (int)(100 * d.Done / d.Total) : 0, d.Error ?? "" };
        }
        return new object[] { false, 0, "" };
    }
}
