using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.IO;
using System.Linq;
using System.Threading;

// Full-size pictures of Studio skins. The keyboard only keeps a 384 x 110 picture of each skin, and a .pak skin has no
// file a picture could be taken from. But a Studio skin's project comes with this app, so a hidden Edge draws it once
// with Studio's renderer, at the screen's full 1920 x 550, and that becomes the skin's full-size picture in the tile.
// (Drawing it live inside iCUE crashed iCUE, and playing it as a second video made the panel flicker, so a picture it is.)
// It happens as soon as a Studio skin shows up on the keyboard (nothing is sent to the keyboard), one skin at a time.
// A skin that fails is tried again the next day.
partial class CenterpieceService
{
    static readonly string studioStillDir = Path.Combine(dir, "studio-still"), studioBrowserDir = Path.Combine(dir, "studio-browser");
    const int StudioDebugPort = 47826;
    static readonly string studioEdge = new[] {
        Environment.GetFolderPath(Environment.SpecialFolder.ProgramFilesX86) + @"\Microsoft\Edge\Application\msedge.exe",
        Environment.GetFolderPath(Environment.SpecialFolder.ProgramFiles) + @"\Microsoft\Edge\Application\msedge.exe" }.FirstOrDefault(File.Exists);
    volatile bool studioDrawing; // a picture is being made now
    static bool oldVideosGone;

    static string StudioStill(string studioId) { return Path.Combine(studioStillDir, studioId + ".jpg"); }

    // Called with each reading of the slots: gives each Studio skin on the keyboard its full-size picture, made once.
    void StudioStillsWanted(object[] list, Dictionary<string, object> view)
    {
        if (!oldVideosGone)
        {
            oldVideosGone = true; // 2.37.0 kept looping videos of these skins: no longer used
            try { var old = Path.Combine(dir, "studio-video"); if (Directory.Exists(old)) Directory.Delete(old, true); } catch (Exception) { }
        }
        if (list == null || view.Count == 0 || studioDrawing) return;
        foreach (var s in list.OfType<Dictionary<string, object>>())
        {
            object found;
            var skinId = J.S(s, "id");
            if (!view.TryGetValue(((int)J.N(s, "slot")).ToString(), out found) || !SafeId(skinId)) continue;
            var studioId = (string)found;
            if (File.Exists(Path.Combine(thumbDir, skinId + ".big"))) continue;
            // Made before for another slot or install of the same skin: just used again
            if (File.Exists(StudioStill(studioId))) { UseStudioStill(studioId, skinId); continue; }
            if (studioEdge == null || !SafeId(studioId)) continue;
            var failed = StudioStill(studioId) + ".failed";
            if (File.Exists(failed) && (DateTime.UtcNow - File.GetLastWriteTimeUtc(failed)).TotalHours < 24) continue;
            studioDrawing = true;
            new Thread(() => { try { if (DrawStudioStill(studioId)) UseStudioStill(studioId, skinId); } finally { studioDrawing = false; } }) { IsBackground = true, Priority = ThreadPriority.BelowNormal }.Start();
            return;
        }
    }

    void UseStudioStill(string studioId, string skinId)
    {
        try
        {
            Directory.CreateDirectory(thumbDir);
            var big = Path.Combine(thumbDir, skinId + ".big");
            File.Copy(StudioStill(studioId), big, true);
            try { File.Delete(big + ".none"); } catch (Exception) { }
            lock (gate) foreach (var s in (slots ?? new object[0]).OfType<Dictionary<string, object>>()) if (J.S(s, "id") == skinId) s["big"] = true;
            Changes.Bump();
        }
        catch (Exception e) { Log.Write("centerpiece: Studio picture for the tile: " + e.Message); }
    }

    bool DrawStudioStill(string id)
    {
        Process browser = null;
        try
        {
            string scripts, skins;
            if (!StudioDirs(out scripts, out skins)) throw new InvalidOperationException("The Studio files are missing.");
            var skinFile = Path.Combine(skins, id + ".cpskin");
            if (!File.Exists(skinFile)) throw new InvalidOperationException("No such Studio skin.");
            KillStudioBrowsers();
            Directory.CreateDirectory(studioBrowserDir);
            foreach (var lockFile in new[] { "lockfile", "SingletonLock" }) try { File.Delete(Path.Combine(studioBrowserDir, lockFile)); } catch (Exception) { }
            browser = Process.Start(new ProcessStartInfo(studioEdge, "--headless=new --user-data-dir=\"" + studioBrowserDir + "\" --remote-debugging-address=127.0.0.1 --remote-debugging-port=" + StudioDebugPort +
                " --no-first-run --no-default-browser-check --disable-extensions --disable-sync --mute-audio about:blank") { UseShellExecute = false, CreateNoWindow = true });
            using (var tab = Devtools.Attach(StudioDebugPort))
            {
                foreach (var f in studioScripts) StudioEval(tab, File.ReadAllText(Path.Combine(scripts, f)) + "\n;0");
                StudioEval(tab, "window.__skin = " + File.ReadAllText(skinFile) + ";0");
                StudioEval(tab, StudioPainter);
                Dictionary<string, object> st = null;
                var until = DateTime.UtcNow.AddMinutes(1);
                while (DateTime.UtcNow < until)
                {
                    Thread.Sleep(300);
                    st = J.Parse(StudioEval(tab, "JSON.stringify({state: __pic.state, error: __pic.error || ''})")) as Dictionary<string, object>;
                    if (st == null || J.S(st, "state") != "running") break;
                }
                if (st == null || J.S(st, "state") != "done") throw new InvalidOperationException(st == null ? "The drawing page stopped." : J.S(st, "state") == "running" ? "Drawing took too long." : J.S(st, "error"));
                var bytes = Convert.FromBase64String(StudioEval(tab, "__pic.data"));
                if (bytes.Length < 10000) throw new InvalidOperationException("The picture came out empty.");
                Directory.CreateDirectory(studioStillDir);
                File.WriteAllBytes(StudioStill(id), bytes);
                try { File.Delete(StudioStill(id) + ".failed"); } catch (Exception) { }
                Log.Write("centerpiece: full-size picture of Studio skin " + id + " made, " + (bytes.Length >> 10) + " KB");
                return true;
            }
        }
        catch (Exception e)
        {
            Log.Write("centerpiece: picture of Studio skin " + id + ": " + e.Message);
            try { Directory.CreateDirectory(studioStillDir); File.WriteAllText(StudioStill(id) + ".failed", e.Message); } catch (Exception) { }
            return false;
        }
        finally
        {
            try { if (browser != null && !browser.HasExited) browser.Kill(); } catch (Exception) { }
            KillStudioBrowsers();
        }
    }

    static string StudioEval(Devtools tab, string script)
    {
        var r = tab.Call("Runtime.evaluate", J.O("expression", script, "returnByValue", true));
        if (J.Get(r, "exceptionDetails") != null) throw new InvalidOperationException("Drawing page: " + J.S(r, "exceptionDetails.exception.description") + J.S(r, "exceptionDetails.text"));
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

    // Runs in the hidden browser: the skin a few seconds in (its movement under way), at full size, as a JPEG.
    const string StudioPainter = @"
(async () => {
  const st = window.__pic = { state: 'running' };
  try {
    const project = StudioModel.validate(window.__skin); delete window.__skin;
    await StudioRender.prepareImages(project);
    const cv = document.createElement('canvas'); cv.width = 1920; cv.height = 550;
    const g = cv.getContext('2d');
    const dur = project.duration > 0 ? project.duration : 60, at = Math.min(6, dur / 2);
    // Stepped through the first seconds so anything that moves has settled into place
    for (let t = 0; t <= at + 1e-6; t += 0.25)
      StudioRender.draw(g, project, t, [], { rules: project.rules, motionTime: t, duration: dur, loop: true, toggleBase: {}, gameTime: t, gameEvents: [] });
    st.data = cv.toDataURL('image/jpeg', 0.92).split(',')[1];
    st.state = 'done';
  } catch (e) { st.error = String(e && e.message || e); st.state = 'failed'; }
})(); 0";
}
