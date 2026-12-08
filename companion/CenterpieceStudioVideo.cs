using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.IO;
using System.Linq;
using System.Text;
using System.Threading;

// Studio skins as looping videos for the panel. Drawn live inside iCUE, they crashed it every hour or so (2.36.0-2.36.1),
// while iCUE plays video for days. So each Studio skin on the keyboard is recorded once, by itself, in a hidden Edge:
// Studio's renderer draws 21 seconds of it, and the last second fades into the first, so the 20-second loop has no seam.
// It happens as soon as a Studio skin shows up on the keyboard (nothing is sent to the keyboard), one skin at a time, and
// the video is kept in data\keyboard\studio-video. A skin that fails is tried again the next day.
partial class CenterpieceService
{
    static readonly string studioVideoDir = Path.Combine(dir, "studio-video"), studioBrowserDir = Path.Combine(dir, "studio-browser");
    const int StudioDebugPort = 47826;
    static readonly string studioEdge = new[] {
        Environment.GetFolderPath(Environment.SpecialFolder.ProgramFilesX86) + @"\Microsoft\Edge\Application\msedge.exe",
        Environment.GetFolderPath(Environment.SpecialFolder.ProgramFiles) + @"\Microsoft\Edge\Application\msedge.exe" }.FirstOrDefault(File.Exists);
    volatile string studioRecording; // the skin being recorded now, if any

    static string StudioVideo(string id) { return Path.Combine(studioVideoDir, id + ".webm"); }
    static bool StudioVideoReady(string id) { return SafeId(id) && File.Exists(StudioVideo(id)); }

    // Called with each reading of the slots: starts recording the first Studio skin that has no video yet.
    void StudioVideosWanted(Dictionary<string, object> view)
    {
        if (studioRecording != null || studioEdge == null || view.Count == 0) return;
        foreach (var id in view.Values.OfType<string>().Distinct())
        {
            if (!SafeId(id) || File.Exists(StudioVideo(id))) continue;
            var failed = StudioVideo(id) + ".failed";
            if (File.Exists(failed) && (DateTime.UtcNow - File.GetLastWriteTimeUtc(failed)).TotalHours < 24) continue;
            studioRecording = id;
            var skin = id;
            new Thread(() => RecordStudio(skin)) { IsBackground = true, Priority = ThreadPriority.BelowNormal }.Start();
            return;
        }
    }

    void RecordStudio(string id)
    {
        Process browser = null;
        var started = DateTime.UtcNow;
        try
        {
            string scripts, skins;
            if (!StudioDirs(out scripts, out skins)) throw new InvalidOperationException("The Studio files are missing.");
            var skinFile = Path.Combine(skins, id + ".cpskin");
            if (!File.Exists(skinFile)) throw new InvalidOperationException("No such Studio skin.");
            Log.Write("centerpiece: recording a video of Studio skin " + id);
            KillStudioBrowsers();
            Directory.CreateDirectory(studioBrowserDir);
            foreach (var lockFile in new[] { "lockfile", "SingletonLock" }) try { File.Delete(Path.Combine(studioBrowserDir, lockFile)); } catch (Exception) { }
            browser = Process.Start(new ProcessStartInfo(studioEdge, "--headless=new --user-data-dir=\"" + studioBrowserDir + "\" --remote-debugging-address=127.0.0.1 --remote-debugging-port=" + StudioDebugPort +
                " --no-first-run --no-default-browser-check --disable-extensions --disable-sync --mute-audio --disable-background-timer-throttling --disable-renderer-backgrounding --disable-backgrounding-occluded-windows about:blank") { UseShellExecute = false, CreateNoWindow = true });
            using (var tab = Devtools.Attach(StudioDebugPort))
            {
                foreach (var f in studioScripts) StudioEval(tab, File.ReadAllText(Path.Combine(scripts, f)) + "\n;0");
                StudioEval(tab, "window.__skin = " + File.ReadAllText(skinFile) + ";0");
                StudioEval(tab, StudioRecorder);
                // Recording takes about 22 seconds in real time
                Dictionary<string, object> st = null;
                var until = DateTime.UtcNow.AddMinutes(4);
                while (DateTime.UtcNow < until)
                {
                    Thread.Sleep(1000);
                    st = J.Parse(StudioEval(tab, "JSON.stringify({state: __rec.state, error: __rec.error || '', size: __rec.data ? __rec.data.length : 0, fps: __rec.fps || 0})")) as Dictionary<string, object>;
                    if (st == null || J.S(st, "state") != "running") break;
                }
                if (st == null || J.S(st, "state") != "done") throw new InvalidOperationException(st == null ? "The recording page stopped." : J.S(st, "state") == "running" ? "Recording took too long." : J.S(st, "error"));
                // The video comes back as base64, in pieces
                int size = (int)J.N(st, "size");
                var text = new StringBuilder(size);
                for (int at = 0; at < size; at += 2000000) text.Append(StudioEval(tab, "__rec.data.substr(" + at + ", 2000000)"));
                var bytes = Convert.FromBase64String(text.ToString());
                if (bytes.Length < 10000) throw new InvalidOperationException("The video came out empty.");
                Directory.CreateDirectory(studioVideoDir);
                var temp = StudioVideo(id) + ".part";
                File.WriteAllBytes(temp, bytes);
                Tidy(temp, (int)J.N(st, "frames"));
                if (File.Exists(StudioVideo(id))) File.Delete(StudioVideo(id));
                File.Move(temp, StudioVideo(id));
                try { File.Delete(StudioVideo(id) + ".failed"); } catch (Exception) { }
                Log.Write("centerpiece: Studio skin " + id + " recorded, " + (bytes.Length >> 10) + " KB at " + J.N(st, "fps") + " fps in " + (int)(DateTime.UtcNow - started).TotalSeconds + " s");
                Changes.Bump();
            }
        }
        catch (Exception e)
        {
            Log.Write("centerpiece: recording Studio skin " + id + ": " + e.Message);
            try { Directory.CreateDirectory(studioVideoDir); File.WriteAllText(StudioVideo(id) + ".failed", e.Message); } catch (Exception) { }
        }
        finally
        {
            try { if (browser != null && !browser.HasExited) browser.Kill(); } catch (Exception) { }
            KillStudioBrowsers();
            studioRecording = null;
        }
    }

    // A browser's recording has no length written in it and its very last frame can be a stray one. Where ffmpeg is on
    // this PC, the video is copied (not re-encoded) to one that has its length and ends on the frame before. Without
    // ffmpeg the recording is used as it is.
    static void Tidy(string file, int frames)
    {
        var tool = ClipConvert.Tool();
        if (tool == null) return;
        var output = file + ".webm";
        try
        {
            var count = Run(tool, "-hide_banner -i \"" + file + "\" -map 0:v -c copy -f null -", 60);
            var m = System.Text.RegularExpressions.Regex.Matches(count, @"frame=\s*(\d+)");
            int n = m.Count > 0 ? int.Parse(m[m.Count - 1].Groups[1].Value) : 0;
            if (n < 48) return;
            Run(tool, "-hide_banner -v error -y -i \"" + file + "\" -map 0:v -c copy -frames:v " + (n - 1) + " \"" + output + "\"", 60);
            if (File.Exists(output) && new FileInfo(output).Length > 10000) { File.Delete(file); File.Move(output, file); }
        }
        catch (Exception e) { Log.Write("centerpiece: tidying a Studio video: " + e.Message); }
        finally { try { if (File.Exists(output)) File.Delete(output); } catch (Exception) { } }
    }

    static string Run(string exe, string args, int seconds)
    {
        using (var p = Process.Start(new ProcessStartInfo(exe, args) { UseShellExecute = false, CreateNoWindow = true, RedirectStandardError = true, RedirectStandardOutput = true }))
        {
            var err = p.StandardError.ReadToEndAsync();
            p.StandardOutput.ReadToEnd();
            if (!p.WaitForExit(seconds * 1000)) { try { p.Kill(); } catch (Exception) { } throw new TimeoutException("ffmpeg took too long."); }
            return err.Result;
        }
    }

    static string StudioEval(Devtools tab, string script)
    {
        var r = tab.Call("Runtime.evaluate", J.O("expression", script, "returnByValue", true));
        if (J.Get(r, "exceptionDetails") != null) throw new InvalidOperationException("Recording page: " + J.S(r, "exceptionDetails.exception.description") + J.S(r, "exceptionDetails.text"));
        return J.S(r, "result.value");
    }

    static void KillStudioBrowsers()
    {
        try
        {
            using (var s = new System.Management.ManagementObjectSearcher("SELECT ProcessId, CommandLine FROM Win32_Process WHERE Name = 'msedge.exe'"))
                foreach (System.Management.ManagementObject p in s.Get())
                    if (Convert.ToString(p["CommandLine"]).Contains(studioBrowserDir))
                        try { using (var gone = Process.GetProcessById(Convert.ToInt32(p["ProcessId"]))) { gone.Kill(); gone.WaitForExit(3000); } } catch (Exception) { }
        }
        catch (Exception e) { Log.Write("centerpiece: studio browser cleanup: " + e.Message); }
    }

    // Runs in the hidden browser. Frames are drawn at fixed skin times (1/24 s apart) and handed to the recorder at
    // real-time pace. The first second is kept as pictures; over the last second they fade in over the moving skin, so
    // the video's last frame leads straight into its first.
    const string StudioRecorder = @"
(async () => {
  const st = window.__rec = { state: 'running' };
  try {
    const project = StudioModel.validate(window.__skin); delete window.__skin;
    await StudioRender.prepareImages(project);
    const W = 1600, H = Math.round(W * 550 / 1920) & ~1, FPS = 24, LEN = 20, FADE = 1;
    const dur = project.duration > 0 ? project.duration : 60;
    const cv = document.createElement('canvas'); cv.width = W; cv.height = H; document.body.append(cv);
    const g = cv.getContext('2d');
    const draw = (t) => { g.setTransform(W / 1920, 0, 0, H / 550, 0, 0); g.globalAlpha = 1;
      StudioRender.draw(g, project, t % dur, [], { rules: project.rules, motionTime: t, duration: dur, loop: true, toggleBase: {}, gameTime: t, gameEvents: [] }); };
    const fadeN = FADE * FPS, total = LEN * FPS, first = [];
    for (let i = 0; i < fadeN; i++) { draw(i / FPS); first.push(await createImageBitmap(cv)); }
    const type = ['video/webm;codecs=vp9', 'video/webm;codecs=vp8', 'video/webm'].find((t) => MediaRecorder.isTypeSupported(t));
    const stream = cv.captureStream(0), track = stream.getVideoTracks()[0];
    // The encoder takes most of a second to get going and drops what it is given meanwhile: warm it up on a throwaway
    // recording first, so the kept one has every frame
    { const warm = new MediaRecorder(stream, { mimeType: type, videoBitsPerSecond: 7000000 }), over = new Promise((d) => { warm.onstop = d; });
      warm.start(); for (let i = 0; i < 30; i++) { draw((fadeN + i) / FPS); track.requestFrame(); await new Promise((r) => setTimeout(r, 1000 / FPS)); } warm.stop(); await over; }
    const rec = new MediaRecorder(stream, { mimeType: type, videoBitsPerSecond: 7000000 });
    const parts = []; rec.ondataavailable = (e) => { if (e.data.size) parts.push(e.data); };
    const stopped = new Promise((done) => { rec.onstop = done; });
    rec.start(1000);
    const t0 = performance.now();
    for (let n = 0; n < total; n++) {
      const i = n + fadeN; // video frame n is skin frame i; the last fadeN frames fade into skin frames 0..fadeN-1
      draw(i / FPS);
      const k = i - total;
      if (k >= 0) { g.setTransform(1, 0, 0, 1, 0, 0); g.globalAlpha = (k + 1) / fadeN; g.drawImage(first[k], 0, 0); g.globalAlpha = 1; }
      track.requestFrame();
      const wait = t0 + (n + 1) * 1000 / FPS - performance.now();
      await new Promise((r) => setTimeout(r, Math.max(0, wait)));
    }
    st.fps = Math.round(total / ((performance.now() - t0) / 1000) * 10) / 10;
    await new Promise((r) => setTimeout(r, 400)); // let the last frames reach the encoder before stopping
    rec.stop(); await stopped;
    const blob = new Blob(parts, { type: 'video/webm' });
    const bytes = new Uint8Array(await blob.arrayBuffer());
    let bin = ''; for (let i = 0; i < bytes.length; i += 32768) bin += String.fromCharCode.apply(null, bytes.subarray(i, i + 32768));
    st.data = btoa(bin);
    st.state = 'done';
  } catch (e) { st.error = String(e && e.message || e); st.state = 'failed'; }
})(); 0";
}
