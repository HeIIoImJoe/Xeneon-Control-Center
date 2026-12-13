using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.IO;
using System.Linq;
using System.Runtime.InteropServices;
using System.Text.RegularExpressions;
using System.Threading;

// "Record from Wallpaper Engine": a scene or web wallpaper only moves when Wallpaper Engine draws it (particles, rain,
// parallax), so its preview is a still or a short GIF. This asks Wallpaper Engine to play the wallpaper in a window of
// its own (its documented command line: -control openWallpaper -file <project.json> -playInWindow <name> -width -height),
// records only that window for a few seconds with ffmpeg, closes that window (-control closeWallpaper -location <name>),
// and makes the recording a loop by crossfading its last second into its first. The desktop wallpaper and Wallpaper
// Engine's settings are never touched; if Wallpaper Engine was not running it is started for the recording and closed
// again afterwards. The recording is kept in data\wallpapers\recordings, on this PC only (never in packs or diagnostics),
// and from then on the wallpaper is treated as a video: the crop tool, the panel, its background slots and the
// keyboard all use the recording.
partial class WallpaperService
{
    // A property, not a field: the other half of this class (Wallpapers.cs) sets dir, and C# does not order field
    // initialisers across the files of a partial class.
    static string recordings { get { return Path.Combine(dir, "recordings"); } }
    const int RecWidth = 1920, RecHeight = 1080; // the shape most wallpapers are made for; the crop tool cuts the panel's or the keyboard's part from it

    static string RecordingFile(string id)
    {
        foreach (var ext in new[] { ".mp4", ".webm" })
        {
            var f = Path.Combine(recordings, Slug(id) + ext);
            if (File.Exists(f)) return f;
        }
        return null;
    }

    // A wallpaper with a recording is shown from it. A new Paper, as the one read from project.json is kept for reuse.
    static Paper WithRecording(Paper p)
    {
        var rec = p.Kind == "video" ? null : RecordingFile(p.Id);
        if (rec == null) return p;
        long stamp;
        try { stamp = File.GetLastWriteTimeUtc(rec).Ticks % 100000000; } catch (Exception) { return p; }
        return new Paper { Id = p.Id, Title = p.Title, Type = p.Type, Kind = "video", Folder = p.Folder, Main = rec, Preview = p.Preview, Source = p.Source,
            Rating = p.Rating, Tags = p.Tags, At = p.At, Stamp = (p.Stamp + stamp) % 100000000, Was = p.Kind, Layered = p.Layered, SceneFile = p.SceneFile };
    }

    void ForgetRecording(string id)
    {
        var f = RecordingFile(id);
        if (f == null) return;
        File.Delete(f);
        Log.Write("wallpapers: a recording was removed");
        Scan();
        Changes.Bump();
    }

    // Wallpaper Engine's main program: distribution\wallpaper64.exe in current versions, the install folder in older ones.
    static string EngineExe()
    {
        foreach (var lib in Libraries())
        {
            var app = Path.Combine(lib, @"steamapps\common\wallpaper_engine");
            foreach (var f in new[] { @"distribution\wallpaper64.exe", "wallpaper64.exe", @"distribution\wallpaper32.exe", "wallpaper32.exe" })
                if (File.Exists(Path.Combine(app, f))) return Path.Combine(app, f);
        }
        return null;
    }

    static int[] EngineProcesses()
    {
        var ids = new List<int>();
        foreach (var name in new[] { "wallpaper64", "wallpaper32", "webwallpaper32", "wallpaperservice32", "ui32" })
            try { foreach (var p in Process.GetProcessesByName(name)) { ids.Add(p.Id); p.Dispose(); } } catch (Exception) { }
        return ids.ToArray();
    }

    [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern IntPtr FindWindow(string cls, string title);

    static void Engine(string exe, string args, int waitMs)
    {
        using (var p = Process.Start(new ProcessStartInfo(exe, args) { UseShellExecute = false, CreateNoWindow = true, WorkingDirectory = Path.GetDirectoryName(exe) }))
            if (waitMs > 0) p.WaitForExit(waitMs);
    }

    object Record(string id, double seconds)
    {
        var p = Find(id);
        if (p == null) throw new ArgumentException("That wallpaper is gone.");
        if (p.Type == "video" && p.Was == null) throw new ArgumentException("This wallpaper is a video already: it moves as it is.");
        if (p.Type == "application") throw new ArgumentException("This wallpaper is a program: Wallpaper Engine cannot play it in a window to record.");
        var project = Path.Combine(p.Folder, "project.json");
        if (!File.Exists(project)) throw new ArgumentException("This wallpaper has no project.json, so Wallpaper Engine cannot open it.");
        var exe = EngineExe();
        if (exe == null) throw new InvalidOperationException("Wallpaper Engine was not found in your Steam libraries.");
        var ff = ClipConvert.Tool();
        if (ff == null) throw new InvalidOperationException("Recording needs the converter (ffmpeg), which is not set up.");
        seconds = Math.Max(5, Math.Min(30, seconds <= 0 ? 10 : seconds));
        var key = "record:" + id;
        Job job;
        lock (gate)
        {
            if (jobs.TryGetValue(key, out job) && !job.Done) return JobView(job);
            if (jobs.Any(x => x.Key.StartsWith("record:") && !x.Value.Done)) throw new InvalidOperationException("Another wallpaper is being recorded. Wait for it to finish.");
            job = new Job { Stage = "Starting" };
            jobs[key] = job;
        }
        var j = job;
        var title = "XCC capture " + Slug(id);
        var mp4 = X264();
        new Thread(() => RecordNow(j, exe, ff, project, title, id, seconds, mp4)) { IsBackground = true, Name = "wallpaper recording" }.Start();
        return JobView(job);
    }

    void RecordNow(Job j, string exe, string ff, string project, string title, string id, double seconds, bool mp4)
    {
        Directory.CreateDirectory(recordings);
        Directory.CreateDirectory(cache);
        var raw = Path.Combine(cache, "rec-" + Guid.NewGuid().ToString("N").Substring(0, 8) + ".mkv");
        var output = Path.Combine(recordings, Slug(id) + (mp4 ? ".mp4" : ".webm"));
        int[] before = EngineProcesses();
        bool started = false, opened = false;
        // Wallpaper Engine's sound is silenced while it plays the wallpaper for the recording (only its own audio
        // sessions, each put back exactly as it was afterwards): a wallpaper with music would otherwise play out loud.
        var hushed = new Dictionary<string, bool>();
        var seen = new HashSet<int>();
        var hushing = true;
        var hush = new Thread(() =>
        {
            while (Volatile.Read(ref hushing))
            {
                try { var now = EngineProcesses(); lock (seen) seen.UnionWith(now); AudioService.Hush(now, hushed, false); } catch (Exception) { }
                Thread.Sleep(300);
            }
        }) { IsBackground = true, Name = "wallpaper recording hush" };
        hush.Start();
        try
        {
            // 1. Wallpaper Engine running (started here only if it was not, and closed again at the end).
            if (before.Length == 0)
            {
                j.Stage = "Starting Wallpaper Engine";
                Process.Start(new ProcessStartInfo(exe) { UseShellExecute = false, WorkingDirectory = Path.GetDirectoryName(exe) }).Dispose();
                started = true;
                for (int i = 0; i < 60 && !j.Cancel && EngineProcesses().Length == 0; i++) Thread.Sleep(500);
                if (EngineProcesses().Length == 0) throw new InvalidOperationException("Wallpaper Engine did not start.");
                for (int i = 0; i < 16 && !j.Cancel; i++) Thread.Sleep(500); // it reads its settings and wallpapers first
            }
            Check(j);
            j.Progress = 0.1;

            // 2. The wallpaper in a window of its own.
            j.Stage = "Opening the wallpaper";
            Engine(exe, "-control openWallpaper -file \"" + project + "\" -playInWindow \"" + title + "\" -width " + RecWidth + " -height " + RecHeight, 15000);
            opened = true;
            IntPtr window = IntPtr.Zero;
            for (int i = 0; i < 60 && !j.Cancel && window == IntPtr.Zero; i++) { Thread.Sleep(500); window = FindWindow(null, title); }
            Check(j);
            if (window == IntPtr.Zero) throw new InvalidOperationException("Wallpaper Engine did not open the wallpaper's window. Open Wallpaper Engine once to finish its setup, then try again.");
            for (int i = 0; i < 6 && !j.Cancel; i++) Thread.Sleep(500); // its first frames load
            Check(j);
            j.Progress = 0.2;

            // 3. That window only, for the length chosen plus one second (the second that gets crossfaded).
            j.Stage = "Recording";
            var length = seconds + 1;
            // Windows Graphics Capture (ffmpeg's gfxcapture) sees what the graphics card draws in that window, even when
            // other windows cover it; the older GDI grab (gdigrab) gets a black picture from Wallpaper Engine's window,
            // so it is only a fallback for ffmpeg builds without gfxcapture.
            var even = "scale=trunc(iw/2)*2:trunc(ih/2)*2,format=yuv420p";
            var input = GfxCapture(ff)
                ? "-filter_complex \"gfxcapture=window_title='^" + title + "$':capture_cursor=0:max_framerate=30,hwdownload,format=bgra,fps=30," + even + "\""
                : "-f gdigrab -framerate 30 -draw_mouse 0 -i \"title=" + title + "\" -vf \"" + even + "\"";
            var captured = Run(j, ff, "-hide_banner -nostdin -y " + input + " -t " + F(length)
                + " -c:v " + (mp4 ? "libx264 -preset ultrafast -crf 14" : "libvpx-vp9 -deadline realtime -cpu-used 8 -b:v 20M") + " \"" + raw + "\"",
                length, 0.2, 0.75);
            CloseWindow(exe, title, ref opened);
            Check(j);
            // A capture cut short (the window closed, Wallpaper Engine stopped) makes a shorter loop, or none.
            seconds = Math.Min(seconds, captured - 1);
            if (seconds < 3) throw new InvalidOperationException("Wallpaper Engine's window closed too soon to make a loop. Try again.");

            // 4. A loop: the last second fades into the first, so the end meets the start.
            j.Stage = "Making the loop";
            var filter = "[0:v]split[x][y];[x]trim=start=1:duration=" + F(seconds) + ",setpts=PTS-STARTPTS[a];[y]trim=end=1,setpts=PTS-STARTPTS[b];[a][b]xfade=transition=fade:duration=1:offset=" + F(seconds - 1) + ",format=yuv420p";
            Run(j, ff, "-hide_banner -nostdin -y -i \"" + raw + "\" -filter_complex \"" + filter + "\" -an -r 30 "
                + (mp4 ? "-c:v libx264 -preset medium -crf 18 -movflags +faststart -f mp4" : "-c:v libvpx-vp9 -deadline good -cpu-used 4 -row-mt 1 -b:v 8M -f webm") + " \"" + output + ".part\"",
                seconds, 0.75, 0.99);
            Check(j);
            foreach (var old in new[] { ".mp4", ".webm" }) { var f = Path.Combine(recordings, Slug(id) + old); if (f != output && File.Exists(f)) File.Delete(f); }
            if (File.Exists(output)) File.Delete(output);
            File.Move(output + ".part", output);
            j.Note = "A " + Math.Round(seconds) + " s loop recorded from Wallpaper Engine";
            j.Result = id;
            Log.Write("wallpapers: recorded a " + Math.Round(seconds) + " s loop (" + new FileInfo(output).Length / 1024 + " KB)");
            Scan();
        }
        catch (Exception e)
        {
            j.Error = j.Cancel ? "Stopped." : e is InvalidOperationException && !e.Message.StartsWith("ffmpeg") ? e.Message
                : j.Stage == "Recording" ? "The recording failed: Wallpaper Engine's window could not be recorded."
                : j.Stage == "Making the loop" ? "The recording was made, but turning it into a loop failed." : "The recording failed.";
            Log.Write("wallpapers: recording " + (j.Cancel ? "cancelled" : "failed: " + e.Message));
            try { File.Delete(output + ".part"); } catch (Exception) { }
        }
        finally
        {
            try { CloseWindow(exe, title, ref opened); } catch (Exception) { }
            // Put Wallpaper Engine back as it was: closed again if it was started here. Its wallpapers are closed first,
            // so it hands the desktop back to Windows' own wallpaper, then only the processes started here are ended.
            if (started)
            {
                try { Engine(exe, "-control closeWallpaper", 10000); Thread.Sleep(1500); } catch (Exception) { }
                foreach (var pid in EngineProcesses().Except(before))
                    try { using (var x = Process.GetProcessById(pid)) { x.Kill(); x.WaitForExit(5000); } } catch (Exception) { }
            }
            Volatile.Write(ref hushing, false);
            hush.Join(3000);
            try { int[] all; lock (seen) all = seen.ToArray(); AudioService.Hush(all, hushed, true); } catch (Exception) { }
            try { File.Delete(raw); } catch (Exception) { }
            j.Progress = 1; j.Done = true; j.At = DateTime.UtcNow; j.Stage = null;
            Changes.Bump();
        }
    }

    static void CloseWindow(string exe, string title, ref bool opened)
    {
        if (!opened) return;
        opened = false;
        Engine(exe, "-control closeWallpaper -location \"" + title + "\"", 10000);
    }

    static bool? gfx;
    static bool GfxCapture(string ff)
    {
        if (gfx.HasValue) return gfx.Value;
        try
        {
            using (var p = Process.Start(new ProcessStartInfo(ff, "-hide_banner -filters") { UseShellExecute = false, CreateNoWindow = true, RedirectStandardOutput = true }))
            {
                var text = p.StandardOutput.ReadToEnd();
                p.WaitForExit(10000);
                gfx = text.Contains(" gfxcapture ");
            }
        }
        catch (Exception) { gfx = false; }
        return gfx.Value;
    }

    static void Check(Job j) { if (j.Cancel) throw new OperationCanceledException(); }
    static string F(double x) { return x.ToString("0.###", System.Globalization.CultureInfo.InvariantCulture); }

    // One ffmpeg run, its progress mapped onto from..to of the job; stopped at once when the job is cancelled.
    static double Run(Job j, string ff, string args, double total, double from, double to)
    {
        double reached = 0;
        using (var p = Process.Start(new ProcessStartInfo(ff, args) { UseShellExecute = false, CreateNoWindow = true, RedirectStandardError = true }))
        {
            try { p.PriorityClass = ProcessPriorityClass.BelowNormal; } catch (Exception) { }
            string line, tail = "";
            var reader = new Thread(() =>
            {
                while ((line = p.StandardError.ReadLine()) != null)
                {
                    tail = line;
                    var t = Regex.Match(line, @"time=(\d+):(\d+):([\d.]+)");
                    if (t.Success) reached = Seconds(t);
                    if (t.Success && total > 0) j.Progress = from + (to - from) * Math.Min(1, reached / total);
                }
            }) { IsBackground = true };
            reader.Start();
            while (!p.WaitForExit(250))
                if (j.Cancel) { try { p.Kill(); } catch (Exception) { } p.WaitForExit(5000); throw new OperationCanceledException(); }
            reader.Join(2000);
            if (p.ExitCode != 0) throw new InvalidOperationException("ffmpeg stopped (" + p.ExitCode + "): " + tail);
        }
        return reached > 0 ? reached : total; // no progress read: taken as the whole length
    }
}
