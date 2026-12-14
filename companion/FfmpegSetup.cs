using System;
using System.IO;
using System.IO.Compression;
using System.Linq;
using System.Net;
using System.Security.Cryptography;
using System.Threading;

// ---------- "Install FFmpeg extension": one tap puts ffmpeg.exe in data\tools ----------
// The video features (moving keyboard skins from wallpapers, video stills, clips the panel can play) need a full ffmpeg.
// It is not shipped in the release (about 170 MB). One pinned build is fetched instead: gyan.dev's release essentials build,
// which FFmpeg's own download page lists for Windows (GPLv3), from gyan.dev's GitHub releases. Its size and SHA-256 are fixed here, so only that exact file is used;
// nothing in it is run until it has matched. Only ffmpeg.exe is taken from the zip.

static class FfmpegSetup
{
    // gyan.dev's own GitHub copy of the same file (gyan.dev itself sends it at about 40 KB/s; GitHub is far quicker).
    const string Url = "https://github.com/GyanD/codexffmpeg/releases/download/9.1/ffmpeg-9.1-essentials_build.zip";
    const string Hash = "b9bbbb3acece000cbeec994f856649354e52c773807841e78908374b24d658fd";
    const long Size = 119467219;
    public const string Version = "9.1";

    static readonly object gate = new object();
    static string state = "", note = "";
    static double progress;

    public static object View()
    {
        lock (gate) return J.O("state", state, "note", note, "progress", Math.Round(progress, 3), "version", Version, "mb", Size >> 20);
    }

    public static void Start()
    {
        lock (gate)
        {
            if (state == "downloading" || state == "installing") return;
            state = "downloading"; note = "Downloading FFmpeg " + Version + " (" + (Size >> 20) + " MB)..."; progress = 0;
        }
        Changes.Bump();
        new Thread(Run) { IsBackground = true, Name = "ffmpeg setup" }.Start();
    }

    static void Run()
    {
        var tools = Path.Combine(Store.Dir, "tools");
        var zip = Path.Combine(tools, "ffmpeg-download-" + Guid.NewGuid().ToString("N").Substring(0, 8) + ".zip");
        var part = Path.Combine(tools, "ffmpeg.exe.part");
        try
        {
            Directory.CreateDirectory(tools);
            ServicePointManager.SecurityProtocol |= SecurityProtocolType.Tls12;
            var req = (HttpWebRequest)WebRequest.Create(Url);
            // GitHub hands the file over from its download host; the size and SHA-256 below decide whether it is used.
            req.AllowAutoRedirect = true; req.MaximumAutomaticRedirections = 3; req.Timeout = 60000; req.ReadWriteTimeout = 120000;
            req.UserAgent = "Xeneon Control Center";
            using (var resp = (HttpWebResponse)req.GetResponse())
            using (var s = resp.GetResponseStream())
            using (var f = File.Create(zip))
            using (var sha = SHA256.Create())
            {
                if (resp.StatusCode != HttpStatusCode.OK) throw new InvalidOperationException("The FFmpeg download did not answer. Check the connection and tap again.");
                var buf = new byte[1 << 16]; int n; long got = 0;
                while ((n = s.Read(buf, 0, buf.Length)) > 0)
                {
                    got += n;
                    if (got > Size) throw new InvalidOperationException("The download was larger than expected, so it was not used.");
                    f.Write(buf, 0, n); sha.TransformBlock(buf, 0, n, null, 0);
                    lock (gate) progress = (double)got / Size;
                    if (got % (4 << 20) < n) Changes.Bump();
                }
                sha.TransformFinalBlock(new byte[0], 0, 0);
                var hex = BitConverter.ToString(sha.Hash).Replace("-", "").ToLowerInvariant();
                if (got != Size || hex != Hash) throw new InvalidOperationException("The download did not match the known FFmpeg " + Version + " build, so it was not used.");
            }
            lock (gate) { state = "installing"; note = "Unpacking FFmpeg..."; }
            Changes.Bump();
            using (var archive = ZipFile.OpenRead(zip))
            {
                var entry = archive.Entries.FirstOrDefault(e => e.FullName.Replace('\\', '/').EndsWith("/bin/ffmpeg.exe", StringComparison.OrdinalIgnoreCase));
                if (entry == null) throw new InvalidOperationException("ffmpeg.exe was not in the download.");
                if (File.Exists(part)) File.Delete(part);
                entry.ExtractToFile(part);
            }
            var exe = Path.Combine(tools, "ffmpeg.exe");
            if (File.Exists(exe)) File.Delete(exe);
            File.Move(part, exe);
            ClipConvert.Forget(); WallpaperService.ForgetConverter();
            var ok = ClipConvert.Tool() != null;
            lock (gate)
            {
                state = ok ? "done" : "failed";
                note = ok ? "FFmpeg " + Version + " is installed. Moving skins, video stills and clip playback are ready." : "FFmpeg was installed but could not be started. Tap again to retry.";
            }
            Log.Write("ffmpeg setup: installed " + Version + (ok ? "" : " (not usable)"));
        }
        catch (Exception e)
        {
            lock (gate) { state = "failed"; note = e is InvalidOperationException ? e.Message : "Installing FFmpeg did not finish. Check the connection and tap again."; }
            Log.Write("ffmpeg setup: " + e.Message);
        }
        finally
        {
            try { if (File.Exists(zip)) File.Delete(zip); } catch (Exception) { }
            try { if (File.Exists(part)) File.Delete(part); } catch (Exception) { }
            Changes.Bump();
        }
    }
}
