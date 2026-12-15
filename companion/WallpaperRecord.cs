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

    // A Wallpaper Engine program fit to start: wallpaper64/32.exe in a real install, with its assets folder beside it.
    // Never the copy in "distribution" (Wallpaper Engine 2.9 ships one with no assets or ui): started on its own it makes a
    // fresh setup there, opens a first-run page that cannot load (a 404), fails every shader and loses the graphics
    // device every few seconds, so the graphics driver resets again and again (the whole PC stutters) and the window
    // stays grey.
    static bool UsableEngine(string exe)
    {
        if (string.IsNullOrEmpty(exe) || !File.Exists(exe)) return false;
        var name = Path.GetFileName(exe).ToLowerInvariant();
        if (name != "wallpaper64.exe" && name != "wallpaper32.exe") return false;
        var folder = Path.GetDirectoryName(exe);
        if (string.Equals(Path.GetFileName(folder), "distribution", StringComparison.OrdinalIgnoreCase)) return false;
        return Directory.Exists(Path.Combine(folder, "assets"));
    }

    // The programs of the Wallpaper Engine running now (wallpaper64/32), where they can be read.
    static List<string> RunningEngines()
    {
        var files = new List<string>();
        foreach (var name in new[] { "wallpaper64", "wallpaper32" })
            try
            {
                foreach (var p in Process.GetProcessesByName(name))
                    using (p) { try { files.Add(p.MainModule.FileName); } catch (Exception) { } }
            }
            catch (Exception) { }
        return files;
    }

    // Which Wallpaper Engine to use: the one running already (if it is a real install), else the install in one of
    // Steam's libraries (wherever Steam keeps it). Null when there is none fit to start: then nothing is started.
    static string EngineExe()
    {
        foreach (var f in RunningEngines()) if (UsableEngine(f)) return f;
        var order = Environment.Is64BitOperatingSystem ? new[] { "wallpaper64.exe", "wallpaper32.exe" } : new[] { "wallpaper32.exe" };
        foreach (var lib in Libraries())
            foreach (var f in order)
            {
                var exe = Path.Combine(lib, @"steamapps\common\wallpaper_engine", f);
                if (UsableEngine(exe)) return exe;
            }
        return null;
    }

    // Wallpaper Engine breaking while it plays the wallpaper, from what it writes to its log since "from": the graphics
    // device lost (each loss resets the graphics driver, which stalls every screen), or its own built-in shaders missing.
    static string EngineTrouble(string log, ref long from)
    {
        try
        {
            if (!File.Exists(log)) return null;
            using (var s = new FileStream(log, FileMode.Open, FileAccess.Read, FileShare.ReadWrite | FileShare.Delete))
            {
                if (s.Length < from) from = 0; // started again
                if (s.Length == from) return null;
                s.Seek(from, SeekOrigin.Begin);
                var text = new StreamReader(s).ReadToEnd();
                from = s.Length;
                if (text.IndexOf("device lost", StringComparison.OrdinalIgnoreCase) >= 0)
                    return "Wallpaper Engine's graphics stopped working while it played this wallpaper (it lost the graphics device), so the recording was stopped to keep your PC responsive.";
                if (text.IndexOf("dx11fallback", StringComparison.OrdinalIgnoreCase) >= 0)
                    return "Wallpaper Engine could not load its own shaders, so it cannot draw this wallpaper. The recording was stopped. Repairing Wallpaper Engine in Steam (Properties, Installed files, Verify) may help.";
            }
        }
        catch (Exception) { }
        return null;
    }

    // An empty window: what to say, with Wallpaper Engine's pause settings when they may be why.
    static string BlankMessage(string exe)
    {
        var text = "Wallpaper Engine showed nothing in its window (one flat colour), so there was nothing to record. Your previous choice is kept.";
        try
        {
            var config = File.ReadAllText(Path.Combine(Path.GetDirectoryName(exe), "config.json"));
            if (Regex.IsMatch(config, "\"playback(fullscreen|maximized)\"\\s*:\\s*\"(pause|stop)\""))
                return text + " Wallpaper Engine is set to pause while another app is fullscreen or maximised: close or restore that app, or set it to keep running in Wallpaper Engine's settings (Performance), then try again.";
        }
        catch (Exception) { }
        return text + " Open Wallpaper Engine, check this wallpaper plays there, then try again.";
    }

    static int[] EngineProcesses()
    {
        var ids = new List<int>();
        foreach (var name in new[] { "wallpaper64", "wallpaper32", "webwallpaper32", "webwallpaper64", "wallpaperservice32", "wallpaperservice64", "wallpaperui", "ui32" })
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
        if (exe == null) throw new InvalidOperationException("Wallpaper Engine's program was not found with its assets in your Steam libraries, so nothing was started. Check Wallpaper Engine is installed and opens from Steam.");
        // A Wallpaper Engine running from somewhere that cannot draw (it would get the commands): never record through it.
        if (RunningEngines().Any(f => !UsableEngine(f)))
            throw new InvalidOperationException("A Wallpaper Engine is running from a folder without its assets, which cannot draw wallpapers. Close Wallpaper Engine (its tray icon, Quit), then try again.");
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
        // Wallpaper Engine's log watched throughout: if it starts breaking, everything stops at once (see EngineTrouble).
        var weLog = Path.Combine(Path.GetDirectoryName(exe), "log.txt");
        long logFrom = 0;
        try { if (File.Exists(weLog)) logFrom = new FileInfo(weLog).Length; } catch (Exception) { }
        var minding = true;
        var mind = new Thread(() =>
        {
            while (Volatile.Read(ref minding) && j.Abort == null)
            {
                var bad = EngineTrouble(weLog, ref logFrom);
                if (bad != null) { j.Abort = bad; Log.Write("wallpapers: recording stopped, Wallpaper Engine is breaking: " + bad); }
                Thread.Sleep(400);
            }
        }) { IsBackground = true, Name = "wallpaper recording watch" };
        mind.Start();
        try
        {
            // 1. Wallpaper Engine running (started here only if it was not, and closed again at the end).
            if (before.Length == 0)
            {
                j.Stage = "Starting Wallpaper Engine";
                Process.Start(new ProcessStartInfo(exe) { UseShellExecute = false, WorkingDirectory = Path.GetDirectoryName(exe) }).Dispose();
                started = true;
                for (int i = 0; i < 60 && !Halt(j) && EngineProcesses().Length == 0; i++) Thread.Sleep(500);
                if (EngineProcesses().Length == 0) throw new InvalidOperationException("Wallpaper Engine did not start.");
                for (int i = 0; i < 16 && !Halt(j); i++) Thread.Sleep(500); // it reads its settings and wallpapers first
            }
            Check(j);
            j.Progress = 0.1;

            // 2. The wallpaper in a window of its own.
            j.Stage = "Opening the wallpaper";
            Engine(exe, "-control openWallpaper -file \"" + project + "\" -playInWindow \"" + title + "\" -width " + RecWidth + " -height " + RecHeight, 15000);
            opened = true;
            IntPtr window = IntPtr.Zero;
            for (int i = 0; i < 60 && !Halt(j) && window == IntPtr.Zero; i++) { Thread.Sleep(500); window = FindWindow(null, title); }
            Check(j);
            if (window == IntPtr.Zero) throw new InvalidOperationException("Wallpaper Engine did not open the wallpaper's window. Open Wallpaper Engine once to finish its setup, then try again.");
            for (int i = 0; i < 6 && !Halt(j); i++) Thread.Sleep(500); // its first frames load
            Check(j);
            // Something in the window before recording: a scene takes a few seconds to load, and a window that stays one
            // flat colour (Wallpaper Engine paused, or unable to draw the wallpaper) would only make an empty loop.
            var even = "scale=trunc(iw/2)*2:trunc(ih/2)*2,format=yuv420p";
            var gfxOk = GfxCapture(ff);
            var probe = gfxOk ? "-filter_complex \"gfxcapture=window_title='^" + title + "$':capture_cursor=0:max_framerate=10,hwdownload,format=bgra,fps=4,scale=160:-2,format=yuv420p,signalstats,metadata=print\""
                : "-f gdigrab -framerate 4 -draw_mouse 0 -i \"title=" + title + "\" -vf \"scale=160:-2,format=yuv420p,signalstats,metadata=print\"";
            bool shows = false;
            for (int i = 0; i < 6 && !Halt(j) && !shows; i++) shows = HasPicture(ff, probe + " -t 1.5");
            Check(j);
            if (!shows) throw new InvalidOperationException(BlankMessage(exe));
            j.Progress = 0.2;

            // 3. That window only, for the length chosen plus one second (the second that gets crossfaded).
            j.Stage = "Recording";
            var length = seconds + 1;
            // Windows Graphics Capture (ffmpeg's gfxcapture) sees what the graphics card draws in that window, even when
            // other windows cover it; the older GDI grab (gdigrab) gets a black picture from Wallpaper Engine's window,
            // so it is only a fallback for ffmpeg builds without gfxcapture.
            var input = gfxOk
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
            // And the recording itself: never an empty loop saved as the wallpaper.
            if (!HasPicture(ff, "-i \"" + raw + "\" -vf \"fps=2,scale=160:-2,signalstats,metadata=print\"")) throw new InvalidOperationException(BlankMessage(exe));

            // 4. A loop: the last second fades into the first, so the end meets the start.
            j.Stage = "Making the loop";
            // The recording read twice (not split once): a split keeps every frame in memory until the end is reached,
            // over a gigabyte for a 10 s 1080p loop.
            var filter = "[0:v]trim=start=1:duration=" + F(seconds) + ",setpts=PTS-STARTPTS[a];[1:v]trim=end=1,setpts=PTS-STARTPTS[b];[a][b]xfade=transition=fade:duration=1:offset=" + F(seconds - 1) + ",format=yuv420p";
            Run(j, ff, "-hide_banner -nostdin -y -i \"" + raw + "\" -i \"" + raw + "\" -filter_complex \"" + filter + "\" -an -r 30 "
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
            j.Error = j.Cancel ? "Stopped." : j.Abort != null ? j.Abort : e is InvalidOperationException && !e.Message.StartsWith("ffmpeg") ? e.Message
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
            Volatile.Write(ref minding, false);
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

    static void Check(Job j)
    {
        if (j.Cancel) throw new OperationCanceledException();
        var why = j.Abort;
        if (why != null) throw new InvalidOperationException(why);
    }
    static bool Halt(Job j) { return j.Cancel || j.Abort != null; }

    // Whether a picture has something in it: some frame with light and dark parts in it. Frames that are each one flat
    // colour (black, or Wallpaper Engine's grey before it draws, even switching between the two) are nothing.
    // args: the input and its signalstats filter.
    static bool HasPicture(string ff, string args)
    {
        try
        {
            using (var p = Process.Start(new ProcessStartInfo(ff, "-hide_banner -nostdin " + args + " -an -f null -") { UseShellExecute = false, CreateNoWindow = true, RedirectStandardError = true }))
            {
                double lo = 255, spread = 0; // this frame's darkest part; the most any frame spreads
                string line;
                while ((line = p.StandardError.ReadLine()) != null)
                {
                    var m = Regex.Match(line, @"lavfi\.signalstats\.(YMIN|YMAX)=([\d.]+)");
                    if (!m.Success) continue;
                    var v = double.Parse(m.Groups[2].Value, System.Globalization.CultureInfo.InvariantCulture);
                    if (m.Groups[1].Value == "YMIN") lo = v; else spread = Math.Max(spread, v - lo);
                }
                p.WaitForExit(10000);
                return spread > 40; // compression speckles a flat frame by up to about 20; a real scene spreads far more
            }
        }
        catch (Exception) { return true; } // not checked: the recording goes ahead as before
    }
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
                if (Halt(j)) { try { p.Kill(); } catch (Exception) { } p.WaitForExit(5000); Check(j); }
            reader.Join(2000);
            if (p.ExitCode != 0) throw new InvalidOperationException("ffmpeg stopped (" + p.ExitCode + "): " + tail);
        }
        return reached > 0 ? reached : total; // no progress read: taken as the whole length
    }
}
