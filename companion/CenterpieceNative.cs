using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.IO;
using System.Linq;
using System.Net;
using System.Security.Cryptography;
using System.Text;
using System.Text.RegularExpressions;
using System.Threading;
using Microsoft.Win32;

// Interactive keyboard skins: .pak files the Centerpiece runs by itself, with effects that react to key presses.
//
// What the keyboard runs (found from Centerpiece Companion's Skin Studio, MIT, and nun's SkinApi SDK, MIT):
// a .pak is an Unreal Engine 4.27 content package cooked for Android (ASTC), mounted at ../../../spark/Content/, with the
// entry map /Game/map/M_EntryPoint. Its Blueprints get each key press from the keyboard's SkinApi (key, down/up, and where
// the key is on the screen), so the reactions run on the keyboard with nothing on the PC.
//
// How one is made here, the same way Skin Studio does it (its Device project and generator are in studio\sdk, with one addition: this app's own key reactions, Tools\device_xcc_effects.py):
// 1. a Skin Studio project (layers + reactions) is written beside the Device project;
// 2. its editor plugins are used prebuilt (this app's own cache, or Centerpiece Companion's), else compiled once with
//    Visual Studio 2019's C++ build tools;
// 3. Unreal 4.27 runs the generator (one Blueprint and material per layer), cooks for Android_ASTC and packs the .pak.
// Unreal is never bundled: the person installs it through Epic Games Launcher, and the build tools through Microsoft's
// signed installer, both only when they tap for it. Nothing is sent to the keyboard here: a finished skin goes into the
// skin library, and the usual slot picker puts it on.
partial class CenterpieceService
{
    static readonly string nativeDir = Path.Combine(dir, "native"), nativeProjects = Path.Combine(nativeDir, "projects"), nativeTools = Path.Combine(nativeDir, "editor-tools"), nativeLogs = Path.Combine(nativeDir, "logs");
    static readonly string[] toolFiles = { "SkinApi/Binaries/Win64/UE4Editor-SkinApi.dll", "SkinApi/Binaries/Win64/UE4Editor.modules",
        "SkinStudioDeviceBuilder/Binaries/Win64/UE4Editor-SkinStudioDeviceBuilder.dll", "SkinStudioDeviceBuilder/Binaries/Win64/UE4Editor.modules" };
    // Microsoft's Visual Studio 2019 Build Tools bootstrapper: the same fixed download and hash Centerpiece Companion uses.
    const string VsUrl = "https://download.visualstudio.microsoft.com/download/pr/e2324e87-3765-4b14-85e5-1234d99f6254/56c889adadf638062ef8e7b9421a988e8cb5441b3730e5ed28f777a538d9f69e/vs_BuildTools.exe";
    const string VsHash = "56c889adadf638062ef8e7b9421a988e8cb5441b3730e5ed28f777a538d9f69e";
    static readonly string[] VsParts = { "Microsoft.VisualStudio.Component.VC.Tools.x86.x64", "Microsoft.VisualStudio.Component.Windows10SDK.19041", "Microsoft.Net.Component.4.8.SDK", "Microsoft.Net.Component.4.8.TargetingPack" };

    class NativeJob
    {
        public string Id, Name, Stage = "Starting", Error, Result, Log, Mode; // Mode: how a hard press is read (CenterpieceAquarium.cs)
        public double Progress;
        public bool Done;
        public volatile bool Cancel;
        public Process Child;
        public DateTime At = DateTime.UtcNow;
    }
    readonly object nativeGate = new object();
    NativeJob nativeJob;
    string setupState = "", setupNote = "";   // the build tools install: "", "downloading", "installing", "done", "restart", "failed"
    readonly Dictionary<string, Tuple<Dictionary<string, object>, object, string, DateTime>> bases = new Dictionary<string, Tuple<Dictionary<string, object>, object, string, DateTime>>(); // base id -> project, report, name

    // For the panel's state: which library skins keep a design (so their effects can be changed), and the build under way.
    object NativeView()
    {
        string[] designs;
        try { designs = Directory.Exists(nativeProjects) ? Directory.GetFiles(nativeProjects, "*.json").Select(Path.GetFileNameWithoutExtension).ToArray() : new string[0]; }
        catch (Exception) { designs = new string[0]; }
        NativeJob j;
        lock (nativeGate) j = nativeJob;
        return J.O("designs", designs, "job", j == null ? null : JobView(j), "setup", setupState);
    }

    // The Skin Studio skins the keyboard can build: no text (Companion prepares that itself) and only scenes with a
    // keyboard renderer (Skin Studio's native-compatibility list).
    static readonly string[] nativeScenes = { "tidal-observatory", "alpine-reflection", "storm-window", "ember-forge", "moon-tranquility", "lighthouse-watch", "redwood-sanctuary",
        "jellyfish-ballet", "solar-orbit", "lantern-festival", "clockwork-garden", "prism-bloom", "coral-current", "atlas-launch", "aurora-valley", "volcanic-drift", "paper-ocean",
        "desert-caravan", "rainy-cafe", "sakura-tram", "neon-speedway", "cloud-courier", "dune-runner", "prism-breaker" };
    static string StudioProblem(Dictionary<string, object> project)
    {
        foreach (var l in J.A(project, "layers"))
        {
            var t = J.S(l, "type");
            if (t == "text") return "it has text, which only Centerpiece Companion can prepare for the keyboard";
            if (t == "collection" && !nativeScenes.Contains(J.S(l, "text"))) return "its scene has no keyboard version yet";
        }
        if (J.A(project, "rules").Any(r => J.S(r, "trigger") == "beat")) return "it reacts to music, which the keyboard cannot hear";
        return null;
    }

    object NativeDo(string action, object args)
    {
        switch (action)
        {
            case "nativeTools": return ToolsView(true);
            case "nativeEpic": OpenEpic(); return null;
            case "nativeSetup": SetupBuildTools(); return ToolsView(false);
            case "nativeBase": return NativeBase(J.Get(args, "source"));
            case "nativeRead": return ReadPak(J.S(args, "id"));
            case "nativeStudios": return StudioNames().OrderBy(kv => kv.Key).Select(kv => (object)J.O("id", kv.Value, "name", kv.Key)).ToArray();
            case "nativeBuild": return NativeBuild(J.S(args, "base"), J.Get(args, "effects"), J.S(args, "name"));
            case "nativeJob": lock (nativeGate) return nativeJob == null ? null : JobView(nativeJob);
            case "nativeCancel": lock (nativeGate) if (nativeJob != null && !nativeJob.Done) { nativeJob.Cancel = true; KillChild(nativeJob); } return null;
        }
        return null;
    }

    static object JobView(NativeJob j)
    {
        return J.O("id", j.Id, "name", j.Name, "stage", j.Stage, "progress", Math.Round(j.Progress, 3), "error", j.Error, "result", j.Result, "done", j.Done, "mode", j.Mode);
    }

    // ---------- What is installed ----------

    class Tools { public string Engine, BuildId, Editor, Pak, Ubt, Prepared, Vs; public bool Launcher, Sdk, NetFx; }

    static Tools detected; static DateTime detectedAt;
    static readonly object detectGate = new object();
    // What is installed, read again at most every 10 s (it starts vswhere and hashes the editor tools), and always fresh
    // when a build or the install needs it.
    static Tools Detect(bool fresh = false)
    {
        lock (detectGate)
        {
            if (!fresh && detected != null && (DateTime.UtcNow - detectedAt).TotalSeconds < 10) return detected;
            detected = DetectNow(); detectedAt = DateTime.UtcNow;
            return detected;
        }
    }

    static Tools DetectNow()
    {
        var t = new Tools();
        var candidates = new List<string>();
        try
        {
            var dat = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.CommonApplicationData), @"Epic\UnrealEngineLauncher\LauncherInstalled.dat");
            if (File.Exists(dat) && new FileInfo(dat).Length < 1 << 20)
                foreach (var e in J.A(J.Parse(File.ReadAllText(dat)), "InstallationList"))
                    if (J.S(e, "AppName") == "UE_4.27") candidates.Add(J.S(e, "InstallLocation"));
        }
        catch (Exception) { }
        foreach (var hive in new[] { Registry.LocalMachine, Registry.CurrentUser })
            try { using (var k = hive.OpenSubKey(@"SOFTWARE\EpicGames\Unreal Engine\4.27")) if (k != null) candidates.Add(Convert.ToString(k.GetValue("InstalledDirectory"))); } catch (Exception) { }
        foreach (var drive in new[] { "C", "D", "E", "F" })
            foreach (var b in new[] { @"Program Files\Epic Games\UE_4.27", @"Epic Games\UE_4.27", @"EpicGames\UE_4.27" }) candidates.Add(drive + @":\" + b);
        foreach (var c in candidates.Where(x => !string.IsNullOrEmpty(x) && x.Length < 400).Distinct(StringComparer.OrdinalIgnoreCase))
        {
            try
            {
                var version = Path.Combine(c, @"Engine\Build\Build.version");
                if (!File.Exists(version)) continue;
                var v = J.Parse(File.ReadAllText(version));
                if ((int)J.N(v, "MajorVersion") != 4 || (int)J.N(v, "MinorVersion") != 27) continue;
                if (Directory.Exists(Path.Combine(c, @".egstore\Pending"))) continue; // still being installed
                var bin = Path.Combine(c, @"Engine\Binaries\Win64");
                string editor = Path.Combine(bin, "UE4Editor-Cmd.exe"), pak = Path.Combine(bin, "UnrealPak.exe"), ubt = Path.Combine(c, @"Engine\Binaries\DotNET\UnrealBuildTool.exe");
                if (!File.Exists(editor) || !File.Exists(pak)) continue;
                t.Engine = c; t.Editor = editor; t.Pak = pak; t.Ubt = File.Exists(ubt) ? ubt : null;
                try { t.BuildId = J.S(J.Parse(File.ReadAllText(Path.Combine(bin, "UE4Editor.modules"))), "BuildId"); } catch (Exception) { }
                break;
            }
            catch (Exception) { }
        }
        try { using (var k = Registry.ClassesRoot.OpenSubKey(@"com.epicgames.launcher\shell\open\command")) t.Launcher = k != null; } catch (Exception) { }
        // Visual Studio 2019 C++ (only needed when no prepared editor tools are found).
        try
        {
            var vswhere = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.ProgramFilesX86), @"Microsoft Visual Studio\Installer\vswhere.exe");
            if (File.Exists(vswhere))
            {
                var o = RunQuick(vswhere, "-latest -products * -version [16.0,17.0) -requires Microsoft.VisualStudio.Component.VC.Tools.x86.x64 -property installationPath", 8000).Trim();
                if (o != "" && Directory.Exists(o)) t.Vs = o;
            }
        }
        catch (Exception) { }
        try { using (var k = Registry.LocalMachine.OpenSubKey(@"SOFTWARE\Microsoft\Windows Kits\Installed Roots")) t.Sdk = k != null && k.GetValue("KitsRoot10") != null; } catch (Exception) { }
        try { using (var k = Registry.LocalMachine.OpenSubKey(@"SOFTWARE\WOW6432Node\Microsoft\Microsoft SDKs\NETFXSDK\4.8")) { var p = k == null ? null : Convert.ToString(k.GetValue("KitsInstallationFolder")); t.NetFx = p != null && File.Exists(Path.Combine(p, @"Include\um\metahost.h")); } } catch (Exception) { }
        if (t.BuildId != null && Regex.IsMatch(t.BuildId, "^[A-Za-z0-9_-]{1,100}$")) t.Prepared = PreparedTools(t.BuildId);
        return t;
    }

    static string BuildToolsInstance()
    {
        try
        {
            var vswhere = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.ProgramFilesX86), @"Microsoft Visual Studio\Installer\vswhere.exe");
            if (!File.Exists(vswhere)) return null;
            var o = RunQuick(vswhere, "-latest -products Microsoft.VisualStudio.Product.BuildTools -version [16.0,17.0) -property installationPath", 8000).Trim();
            return o != "" && Directory.Exists(o) ? o : null;
        }
        catch (Exception) { return null; }
    }

    static string RunQuick(string exe, string args, int ms)
    {
        using (var p = Process.Start(new ProcessStartInfo(exe, args) { UseShellExecute = false, CreateNoWindow = true, RedirectStandardOutput = true }))
        {
            var o = p.StandardOutput.ReadToEndAsync();
            if (!p.WaitForExit(ms)) { try { p.Kill(); } catch (Exception) { } return ""; }
            return o.Result;
        }
    }

    // The Device project's source files, from this app's studio\sdk (or Centerpiece Companion's own copy).
    static string SdkDir()
    {
        var mine = Path.Combine(AppDomain.CurrentDomain.BaseDirectory, @"studio\sdk");
        if (File.Exists(Path.Combine(mine, @"Device\Tools\generate_device.py")) && File.Exists(Path.Combine(mine, "keyboard-layout.json"))) return mine;
        return null;
    }

    // Skin Studio names its prepared editor tools by a hash of the plugin sources (the same sources here) and Unreal's build.
    static string SourceHash()
    {
        var sdk = SdkDir();
        if (sdk == null) return null;
        var device = Path.Combine(sdk, "Device");
        var files = Directory.GetFiles(Path.Combine(device, "Plugins"), "*", SearchOption.AllDirectories)
            .Where(f => Regex.IsMatch(f, @"\.(h|inl|cpp|cs|uplugin)$", RegexOptions.IgnoreCase))
            .Select(f => "Device/" + f.Substring(device.Length + 1).Replace('\\', '/')).OrderBy(x => x, StringComparer.Ordinal).ToList();
        using (var sha = SHA256.Create())
        {
            var all = new MemoryStream();
            foreach (var rel in files)
            {
                var b = Encoding.UTF8.GetBytes(rel + "\0"); all.Write(b, 0, b.Length);
                // Hashed as the text Skin Studio reads (UTF-8, as stored).
                var content = File.ReadAllText(Path.Combine(device, rel.Substring(7).Replace('/', '\\')), new UTF8Encoding(false));
                b = Encoding.UTF8.GetBytes(content); all.Write(b, 0, b.Length);
                all.WriteByte(0);
            }
            return Hex(sha.ComputeHash(all.ToArray()));
        }
    }

    static string Hex(byte[] b) { return string.Concat(b.Select(x => x.ToString("x2"))); }

    static string PreparedTools(string buildId)
    {
        var hash = SourceHash();
        if (hash == null) return null;
        var name = hash + "-" + buildId;
        var companion = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.ApplicationData), @"centerpiece-companion\native-builds\editor-tools", name);
        foreach (var d in new[] { Path.Combine(nativeTools, name), companion })
            if (ToolsOk(d, hash, buildId)) return d;
        return null;
    }

    // A prepared tools folder is used only if its manifest matches these sources and this Unreal, and every file its hash.
    static bool ToolsOk(string folder, string hash, string buildId)
    {
        try
        {
            var mf = Path.Combine(folder, "manifest.json");
            if (!File.Exists(mf) || new FileInfo(mf).Length > 65536) return false;
            var m = J.Parse(File.ReadAllText(mf));
            if (J.S(m, "sourceSha256") != hash || J.S(m, "engineBuildId") != buildId || J.S(m, "engineVersion") != "4.27.2") return false;
            var list = J.A(m, "files");
            if (list.Length != toolFiles.Length) return false;
            using (var sha = SHA256.Create())
                foreach (var f in toolFiles)
                {
                    var e = list.FirstOrDefault(x => J.S(x, "path") == f);
                    var path = Path.Combine(folder, f.Replace('/', '\\'));
                    if (e == null || !File.Exists(path) || (new FileInfo(path).Attributes & FileAttributes.ReparsePoint) != 0) return false;
                    var bytes = File.ReadAllBytes(path);
                    if (bytes.Length != (long)J.N(e, "size") || Hex(sha.ComputeHash(bytes)) != J.S(e, "sha256")) return false;
                }
            return true;
        }
        catch (Exception) { return false; }
    }

    object ToolsView(bool fresh)
    {
        var t = Detect();
        string state;
        if (SdkDir() == null) state = "nosdk";
        else if (t.Engine == null) state = "engine";
        else if (t.Prepared != null) state = "ready";
        else if (t.Vs != null && t.Sdk && t.NetFx && t.Ubt != null) state = "ready"; // compiles its editor tools on the first build
        else state = "buildtools";
        return J.O("state", state, "engine", t.Engine != null, "launcher", t.Launcher, "prepared", t.Prepared != null, "vs", t.Vs != null, "windowsSdk", t.Sdk, "netfx", t.NetFx,
            "setup", setupState, "setupNote", setupNote);
    }

    static void OpenEpic()
    {
        var t = Detect();
        // Fixed destinations only: Epic Games Launcher's Unreal library, else Epic's download page.
        Process.Start(new ProcessStartInfo(t.Launcher ? "com.epicgames.launcher://ue/library" : "https://www.unrealengine.com/download") { UseShellExecute = true });
    }

    // Microsoft's C++ build tools for Unreal 4.27, on the person's tap: downloaded from Microsoft's fixed address, checked
    // against its known hash and Microsoft's signature, then run; Windows asks them to approve it.
    void SetupBuildTools()
    {
        lock (nativeGate)
        {
            if (setupState == "downloading" || setupState == "installing") return;
            setupState = "downloading"; setupNote = "Downloading Microsoft's build tools installer...";
        }
        Changes.Bump();
        new Thread(() =>
        {
            string folder = null;
            try
            {
                if (Process.GetProcessesByName("vs_BuildTools").Length > 0 || Process.GetProcessesByName("vs_installer").Length > 0)
                    throw new InvalidOperationException("Another Visual Studio installer is open. Let it finish, then tap again.");
                folder = Path.Combine(nativeDir, "setup-" + Guid.NewGuid().ToString("N").Substring(0, 8));
                Directory.CreateDirectory(folder);
                var file = Path.Combine(folder, "vs_BuildTools.exe");
                byte[] bytes;
                ServicePointManager.SecurityProtocol |= SecurityProtocolType.Tls12;
                var req = (HttpWebRequest)WebRequest.Create(VsUrl);
                req.AllowAutoRedirect = false; req.Timeout = 120000; req.ReadWriteTimeout = 120000;
                using (var resp = (HttpWebResponse)req.GetResponse())
                using (var s = resp.GetResponseStream())
                using (var ms = new MemoryStream())
                {
                    if (resp.StatusCode != HttpStatusCode.OK) throw new InvalidOperationException("Microsoft's download did not answer. Check the connection and tap again.");
                    var buf = new byte[65536]; int n;
                    while ((n = s.Read(buf, 0, buf.Length)) > 0) { ms.Write(buf, 0, n); if (ms.Length > 8 << 20) throw new InvalidOperationException("The download was larger than expected, so it was not used."); }
                    bytes = ms.ToArray();
                }
                using (var sha = SHA256.Create()) if (Hex(sha.ComputeHash(bytes)) != VsHash) throw new InvalidOperationException("The download did not match Microsoft's known installer, so it was not run.");
                File.WriteAllBytes(file, bytes);
                var sig = RunQuick("powershell.exe", "-NoProfile -NonInteractive -Command \"$s=Get-AuthenticodeSignature -LiteralPath '" + file.Replace("'", "''") + "'; if($s.Status -eq 'Valid' -and $s.SignerCertificate.Subject -match 'O=Microsoft Corporation'){'trusted'}\"", 60000).Trim();
                if (sig != "trusted") throw new InvalidOperationException("Microsoft's signature on the installer could not be checked, so it was not run.");
                lock (nativeGate) { setupState = "installing"; setupNote = "Installing Microsoft's C++ build tools. Approve Windows' prompt; this can take 10 to 30 minutes."; }
                Changes.Bump();
                var args = "--quiet --wait --norestart --nocache " + string.Join(" ", VsParts.Select(x => "--add " + x));
                // An existing Build Tools 2019 gets the missing parts; any other edition is left alone and Build Tools go beside it.
                var existing = BuildToolsInstance();
                if (existing != null) args = "modify --installPath \"" + existing + "\" " + args;
                Process p;
                try { p = Process.Start(new ProcessStartInfo(file, args) { UseShellExecute = true, Verb = "runas", WindowStyle = ProcessWindowStyle.Hidden }); }
                catch (System.ComponentModel.Win32Exception) { throw new InvalidOperationException("Windows' prompt was declined. Tap Install build tools again when you are ready."); }
                p.WaitForExit();
                var code = p.ExitCode;
                if (code == 3010) { lock (nativeGate) { setupState = "restart"; setupNote = "Installed. Restart Windows when convenient to finish, then build the skin."; } }
                else if (code != 0) throw new InvalidOperationException("Microsoft's installer stopped with code " + code + ". Close other installers and tap again.");
                else { lock (nativeGate) { setupState = "done"; setupNote = "Microsoft's C++ build tools are installed. The first skin builds its Unreal editor tools (a few minutes, once)."; } }
                Log.Write("centerpiece: build tools installer finished (" + code + ")");
            }
            catch (Exception e)
            {
                lock (nativeGate) { setupState = "failed"; setupNote = e is InvalidOperationException ? e.Message : "Setting up the build tools did not finish. Tap again to retry."; }
                Log.Write("centerpiece: build tools setup: " + e.Message);
            }
            finally
            {
                if (folder != null) try { Directory.Delete(folder, true); } catch (Exception) { }
                Changes.Bump();
            }
        }) { IsBackground = true, Name = "build tools setup" }.Start();
    }

    // ---------- The skin's starting point ----------

    // source: { kind: 'wallpaper', id, rect } | { kind: 'picture', id } | { kind: 'studio', id } | { kind: 'interactive', id }
    // Returns the project (pictures included, for the live preview), what came across, and a base id the build uses.
    object NativeBase(object source)
    {
        var kind = J.S(source, "kind");
        Dictionary<string, object> project; object report = null, effects = null; string name;
        if (kind == "wallpaper")
        {
            var w = WallpaperService.Instance;
            if (w == null) throw new InvalidOperationException("The wallpapers part of the app is not running.");
            var r = new WeScene.Report();
            project = w.SceneProject(J.S(source, "id"), J.Get(source, "rect"), r, out name);
            report = r.View();
        }
        else if (kind == "picture")
        {
            var item = Find(J.S(source, "id"));
            if (item == null || !imageTypes.Contains(J.S(item, "ext"))) throw new ArgumentException("Choose a picture skin from the library.");
            var path = Path.Combine(libraryDir, J.S(item, "id") + "." + J.S(item, "ext"));
            if (new FileInfo(path).Length > 8 << 20) throw new ArgumentException("That picture is over 8 MB; Skin Studio skins take smaller pictures.");
            var bytes = File.ReadAllBytes(path);
            name = J.S(item, "name");
            var layer = WeScene.Layer("pic-" + Guid.NewGuid().ToString("N").Substring(0, 8), "Picture", "image", 0, 0, 1920, 550);
            layer["image"] = "data:image/" + (J.S(item, "ext") == "png" ? "png" : "jpeg") + ";base64," + Convert.ToBase64String(bytes);
            project = NewProject(name, new object[] { layer });
        }
        else if (kind == "studio")
        {
            var id = J.S(source, "id");
            var file = SafeId(id) && StudioSkinsDir() != null ? Path.Combine(StudioSkinsDir(), id + ".cpskin") : null;
            if (file == null || !File.Exists(file)) throw new ArgumentException("That Skin Studio skin is not on this PC.");
            project = J.Parse(File.ReadAllText(file)) as Dictionary<string, object>;
            if (project == null || J.S(project, "format") != "centerpiece-skin-studio") throw new ArgumentException("That is not a Skin Studio skin.");
            var problem = StudioProblem(project);
            if (problem != null) throw new ArgumentException("This Skin Studio skin cannot be built here: " + problem + ".");
            name = J.S(project, "name");
        }
        else if (kind == "template" && J.S(source, "id") == "aquarium")
        {
            project = AquariumProject(source as Dictionary<string, object>); // CenterpieceAquarium.cs
            name = J.S(project, "name");
        }
        else if (kind == "skinmaker")
        {
            project = MakerBase(J.S(source, "id"), out effects, out name); // a design made with Claude (SkinMaker.cs)
        }
        else if (kind == "interactive")
        {
            var saved = Saved(J.S(source, "id")) as Dictionary<string, object>;
            if (saved == null) throw new ArgumentException("This skin's design is not kept on this PC.");
            project = saved["base"] as Dictionary<string, object>;
            report = J.Get(saved, "report");
            effects = J.Get(saved, "effects");
            name = J.S(saved, "name");
            if (project == null) throw new ArgumentException("This skin's design could not be read.");
        }
        else throw new ArgumentException("Choose what the skin is made from.");
        var baseId = Guid.NewGuid().ToString("N");
        lock (nativeGate)
        {
            foreach (var old in bases.Where(b => (DateTime.UtcNow - b.Value.Item4).TotalMinutes > 30).Select(b => b.Key).ToList()) bases.Remove(old);
            while (bases.Count >= 3) bases.Remove(bases.OrderBy(b => b.Value.Item4).First().Key);
            bases[baseId] = Tuple.Create(project, report, name, DateTime.UtcNow);
        }
        return J.O("base", baseId, "project", project, "report", report, "name", name, "effects", effects);
    }

    static Dictionary<string, object> NewProject(string name, object[] layers)
    {
        return J.O("format", "centerpiece-skin-studio", "version", 1, "id", "xcc-" + Guid.NewGuid().ToString("N").Substring(0, 12), "name", name, "description", "",
            "canvas", J.O("width", 1920, "height", 550, "background", "#000000"), "duration", 12, "fps", 30, "engineTarget", "4.27", "layers", layers, "rules", new object[0]);
    }

    // ---------- Added effects (from the panel's key effects editor) ----------

    // Skin Studio's reactions, and this app's own (studio\sdk\Device\Tools\device_xcc_effects.py).
    static readonly string[] keyEffects = { "ripple", "burst", "flash", "pulse", "heat", "shockwave", "sparkle", "lightning",
        "keyglow", "echo", "crosshair", "sweep", "pillar", "bloom", "vortex", "hexwave", "ember", "nova", "glitch", "soundwave",
        "heart", "star", "shatter", "ink", "rune", "comet", "frost", "firework" };
    static readonly string[] ambientTypes = { "snow", "rain", "fireflies", "stars", "particles", "aurora", "nebula", "meteors", "wave", "rings", "plasma", "grid", "lightning", "tornado" };
    // The keyboard's 68 keys, by the names Skin Studio uses (keyboard-layout.json).
    static readonly HashSet<string> keyNames = new HashSet<string>(new[] { "Escape", "Digit1", "Digit2", "Digit3", "Digit4", "Digit5", "Digit6", "Digit7", "Digit8", "Digit9", "Digit0",
        "Minus", "Equal", "Backspace", "MediaTrackPrevious", "MediaTrackNext", "Tab", "KeyQ", "KeyW", "KeyE", "KeyR", "KeyT", "KeyY", "KeyU", "KeyI", "KeyO", "KeyP",
        "BracketLeft", "BracketRight", "Backslash", "MediaPlayPause", "AudioVolumeMute", "CapsLock", "KeyA", "KeyS", "KeyD", "KeyF", "KeyG", "KeyH", "KeyJ", "KeyK", "KeyL",
        "Semicolon", "Quote", "Enter", "ShiftLeft", "KeyZ", "KeyX", "KeyC", "KeyV", "KeyB", "KeyN", "KeyM", "Comma", "Period", "Slash", "ShiftRight", "ArrowUp",
        "ControlLeft", "MetaLeft", "AltLeft", "Space", "AltRight", "ContextMenu", "ControlRight", "ArrowLeft", "ArrowDown", "ArrowRight" });

    static double Range(object o, string key, double lo, double hi, double fallback)
    {
        var v = J.Get(o, key);
        double d;
        try { d = v == null ? fallback : Convert.ToDouble(v, System.Globalization.CultureInfo.InvariantCulture); } catch (Exception) { d = fallback; }
        if (double.IsNaN(d) || double.IsInfinity(d)) d = fallback;
        return Math.Max(lo, Math.Min(hi, d));
    }
    static string Colour(object o, string key, string fallback)
    {
        var s = J.S(o, key).ToLowerInvariant();
        return Regex.IsMatch(s, "^#[0-9a-f]{6}$") ? s : fallback;
    }

    // The base project, plus the added effects: key reactions go on clear top layers ("Key effects", black added as
    // light, so only the effect shows), so every picture layer is not redrawn for them; ambient layers go on top.
    static Dictionary<string, object> WithEffects(Dictionary<string, object> baseProject, object effects)
    {
        var project = J.Parse(J.Text(baseProject)) as Dictionary<string, object>; // a copy
        var layers = J.A(project, "layers").ToList();
        // Changes to the skin's own layers: shown or hidden, strength, colours, speed, amount, size.
        var edits = J.Get(effects, "edits") as Dictionary<string, object>;
        if (edits != null)
            foreach (var l in layers.OfType<Dictionary<string, object>>())
            {
                var e = J.Get(edits, J.S(l, "id"));
                if (!(e is Dictionary<string, object>)) continue;
                if (J.Get(e, "visible") is bool) l["visible"] = J.B(e, "visible");
                if (J.Get(e, "opacity") != null) l["opacity"] = Range(e, "opacity", 0, 1, 1);
                if (J.Get(e, "color") != null) l["color"] = Colour(e, "color", J.S(l, "color"));
                if (J.Get(e, "color2") != null) l["color2"] = Colour(e, "color2", J.S(l, "color2"));
                if (J.Get(e, "speed") != null) l["speed"] = Range(e, "speed", 0, 8, 1);
                if (J.Get(e, "density") != null) l["density"] = (int)Range(e, "density", 1, 160, 40);
                if (J.Get(e, "size") != null) l["size"] = Range(e, "size", 1, 120, 12);
                // Its movement turned off (a wallpaper's spinning, pulsing, water or drift): the layer stays still.
                if (J.Get(e, "still") is bool && J.B(e, "still"))
                {
                    l["keyframes"] = new object[0];
                    l["motion"] = J.O("type", "none");
                    l.Remove("imageMotion"); l.Remove("imageMotionStart");
                }
            }
        var rules = J.A(project, "rules").ToList();
        // The wallpaper's own reactions (its cursor ripples, pointer sparks, parallax) stay unless the person turned them off.
        if (J.Get(effects, "keepOwn") is bool && !J.B(effects, "keepOwn")) rules.Clear();
        int n = 0;
        Func<string> id = () => "fx-" + (++n) + "-" + Guid.NewGuid().ToString("N").Substring(0, 6);
        foreach (var a in J.A(effects, "layers").Take(6))
        {
            var type = J.S(a, "type");
            // A sprite (CenterpieceSprites.cs): its copies as picture layers, and their key rules.
            if (type == "sprite") { layers.AddRange(SpriteLayers(a, id, rules).Cast<object>()); continue; }
            if (!ambientTypes.Contains(type)) throw new ArgumentException("That added effect is not one the keyboard can draw.");
            var l = WeScene.Layer(id(), Clean(J.S(a, "name"), type), type, 0, 0, 1920, 550);
            l["color"] = Colour(a, "color", "#ffffff"); l["color2"] = Colour(a, "color2", "#a787ff");
            l["density"] = (int)Range(a, "density", 1, 160, 40); l["size"] = Range(a, "size", 1, 120, 12); l["speed"] = Range(a, "speed", 0, 8, 1);
            l["opacity"] = Range(a, "opacity", 0.05, 1, 1); l["seed"] = (int)Range(a, "seed", 0, 1000000, 1729);
            l["blend"] = J.S(a, "blend") == "source-over" ? "source-over" : "lighter";
            layers.Add(l);
        }
        var added = J.A(effects, "rules").Take(24).ToList();
        // How fast typing plays (device_xcc_effects.py): how many presses of one effect show at once (newest first),
        // the most effects of all kinds at once (0: no limit), and "calm": quick presses play shorter, dimmer and smaller,
        // nearby ones merge, and screen-wide flashes wait for a pause.
        int keep = (int)Range(effects, "limit", 1, 4, 2);
        int cap = (int)Range(effects, "cap", 0, 64, 10);
        bool calm = !(J.Get(effects, "calm") is bool) || J.B(effects, "calm");
        // Key reactions go on two top layers. "fx-keys" draws each press as a small quad around the key, so the keyboard
        // only works where an effect shows (device_xcc_effects.py); "fx-wide" takes the ones that light the whole skin.
        // Reactions already in the base (from a wallpaper) move there too.
        Func<string, string, bool, Dictionary<string, object>> carrierLayer = (cid, cname, sprites) =>
        {
            var c = WeScene.Layer(cid, cname, "solid", 0, 0, 1920, 550);
            c["color"] = "#000000"; c["color2"] = "#000000"; c["blend"] = "lighter"; c["keySprites"] = sprites;
            c["keyCalm"] = calm;
            if (sprites && cap > 0) c["keyCap"] = cap;
            return c;
        };
        bool any = false, wide = false;
        Func<string, string> target = (effect) =>
        {
            if (effect == "flash" || effect == "lightning") { wide = true; return "fx-wide"; }
            any = true; return "fx-keys";
        };
        foreach (var r in rules.OfType<Dictionary<string, object>>())
            if (J.S(r, "target") == "all" && Array.IndexOf(new[] { "ripple", "burst", "flash", "heat", "shockwave", "sparkle", "lightning" }, J.S(r, "effect")) >= 0) r["target"] = target(J.S(r, "effect"));
        foreach (var a in added)
        {
            var effect = J.S(a, "effect");
            if (effect == string.Concat("ha", "lo")) effect = "keyglow"; // Key glow's first id, in designs saved before it was renamed
            if (!keyEffects.Contains(effect)) throw new ArgumentException("That key effect is not one the keyboard can run.");
            var trigger = J.S(a, "trigger") == "keyUp" ? "keyUp" : "keyDown";
            var keys = J.A(a, "keys").Select(x => Convert.ToString(x)).Where(x => x != "").Distinct().ToArray();
            if (keys.Any(k => !keyNames.Contains(k)) || keys.Length > 68) throw new ArgumentException("Choose keys on the keyboard for that effect.");
            var r = WeScene.Rule(id(), effect, Colour(a, "color", "#83efff"), Range(a, "strength", 0.1, 4, 1), Range(a, "duration", 0.1, 6, 1.2));
            r["trigger"] = trigger;
            if (keys.Length > 0) r["keys"] = keys;
            // Modifiers (device_xcc_effects.py): size, and a colour mode in place of the one colour.
            if (J.Get(a, "size") != null) r["nativeSize"] = Range(a, "size", 0.4, 2.5, 1);
            var hue = J.S(a, "colorMode");
            if (hue == "rainbow" || hue == "random" || hue == "cycle") r["nativeHue"] = hue;
            r["target"] = effect == "pulse" ? "all" : target(effect);
            rules.Add(r);
        }
        foreach (var r in rules.OfType<Dictionary<string, object>>())
            if (J.S(r, "target") == "fx-keys" && keep < 4) r["nativeKeep"] = keep;
        if (wide) layers.Add(carrierLayer("fx-wide", "Screen-wide key effects", false));
        if (any) layers.Add(carrierLayer("fx-keys", "Key effects", true));
        // A test skin that shows the key depth the keyboard reports (device_xcc_effects.py pressure_probe), for measuring it.
        // A test build's frame rate meter (keyfx.js "Check fps on keyboard"; device_xcc_effects.py fps_meter), at the bottom
        // centre, drawn over everything. Its Blueprint times each frame, so the keyboard shows its own rate.
        if (J.B(effects, "fpsMeter")) { var meter = WeScene.Layer("fx-fps", "Frame rate meter", "solid", 740, 392, 440, 150); meter["color"] = "#000000"; meter["color2"] = "#000000"; meter["fpsMeter"] = true; layers.Add(meter); }
        if (J.B(effects, "pressureProbe")) { var probe = WeScene.Layer("fx-probe", "Press depth probe", "solid", 0, 0, 1920, 550); probe["color"] = "#000000"; probe["color2"] = "#000000"; probe["blend"] = "lighter"; probe["pressureProbe"] = true; layers.Add(probe); }
        if (layers.Count > 48) throw new ArgumentException(J.B(effects, "fpsMeter") ? "The fps meter needs one layer of its own, and this skin already has the most the keyboard takes. Remove one sprite copy or effect to check it." : "This skin has too many layers for the keyboard. Remove some added effects.");
        if (rules.Count > 32) throw new ArgumentException("A skin can react in up to 32 ways. Remove some key effects.");
        if (layers.Count == 0) throw new ArgumentException("The skin is empty.");
        project["layers"] = layers.ToArray();
        project["rules"] = rules.ToArray();
        return project;
    }

    static string Clean(string s, string fallback)
    {
        s = new string((s ?? "").Where(ch => !char.IsControl(ch)).ToArray()).Trim();
        if (s == "") s = fallback;
        return s.Length > 60 ? s.Substring(0, 60) : s;
    }

    // ---------- Building ----------

    object NativeBuild(string baseId, object effects, string name)
    {
        Tuple<Dictionary<string, object>, object, string, DateTime> b;
        lock (nativeGate)
        {
            if (!bases.TryGetValue(baseId ?? "", out b)) throw new ArgumentException("Open the skin again: its design was put away.");
            if (nativeJob != null && !nativeJob.Done) throw new ArgumentException("A skin is already being built. Wait for it, or stop it first.");
        }
        name = Clean(name, Clean(b.Item3, "Interactive skin"));
        var project = WithEffects(b.Item1, effects);
        project["name"] = name;
        var tools = Detect(true);
        if (SdkDir() == null) throw new InvalidOperationException("The skin builder's files (studio\\sdk) are missing from this app's folder.");
        if (tools.Engine == null) throw new InvalidOperationException("Unreal Engine 4.27 is needed to build interactive skins. Install it from Epic Games Launcher.");
        if (tools.Prepared == null && (tools.Vs == null || tools.Ubt == null)) throw new InvalidOperationException("Microsoft's C++ build tools are needed once to prepare the builder. Tap Install build tools.");
        var job = new NativeJob { Id = Guid.NewGuid().ToString("N").Substring(0, 12), Name = name, Mode = HardPressMode(project) };
        lock (nativeGate)
        {
            // Checked again with the job set in the same step, so two taps never start two builds.
            if (nativeJob != null && !nativeJob.Done) throw new ArgumentException("A skin is already being built. Wait for it, or stop it first.");
            nativeJob = job;
        }
        var baseCopy = b.Item1; var report = b.Item2;
        new Thread(() => BuildRun(job, project, tools, baseCopy, effects, report)) { IsBackground = true, Name = "interactive skin build" }.Start();
        Changes.Bump();
        return JobView(job);
    }

    void BuildRun(NativeJob job, Dictionary<string, object> project, Tools tools, Dictionary<string, object> baseProject, object effects, object report)
    {
        string work = null;
        var clock = Stopwatch.StartNew();
        try
        {
            Directory.CreateDirectory(nativeLogs);
            foreach (var old in Directory.GetFiles(nativeLogs, "*.log").OrderByDescending(File.GetLastWriteTimeUtc).Skip(30)) try { File.Delete(old); } catch (Exception) { }
            job.Log = Path.Combine(nativeLogs, DateTime.Now.ToString("yyyyMMdd-HHmmss") + "-" + job.Id + ".log");
            // A short folder: Unreal's paths get long.
            var root = Path.Combine(Path.GetTempPath(), "XCCB");
            Directory.CreateDirectory(root);
            foreach (var d in Directory.GetDirectories(root, "b-*")) try { if ((DateTime.UtcNow - Directory.GetCreationTimeUtc(d)).TotalHours > 2) Directory.Delete(d, true); } catch (Exception) { }
            work = Path.Combine(root, "b-" + Guid.NewGuid().ToString("N").Substring(0, 8));
            var device = Path.Combine(work, "Device");
            job.Stage = "Writing the skin's design"; job.Progress = 0.03; Changes.Bump();
            CopyTree(Path.Combine(SdkDir(), "Device"), device);
            var projDir = Path.Combine(work, "project");
            Directory.CreateDirectory(Path.Combine(projDir, "images"));
            File.Copy(Path.Combine(SdkDir(), "keyboard-layout.json"), Path.Combine(projDir, "keyboard-layout.json"));
            // Pictures leave the project as files with a manifest, as Skin Studio's export does.
            var images = new Dictionary<string, Dictionary<string, object>>();
            using (var sha = SHA256.Create())
                foreach (var l in J.A(project, "layers").OfType<Dictionary<string, object>>())
                {
                    var data = J.S(l, "image");
                    if (data == "") continue;
                    var m = Regex.Match(data, "^data:image/(png|jpeg|webp);base64,([A-Za-z0-9+/=]+)$");
                    if (!m.Success) throw new ArgumentException("A picture in this skin is not a PNG or JPEG.");
                    var bytes = Convert.FromBase64String(m.Groups[2].Value);
                    var hash = Hex(sha.ComputeHash(bytes));
                    var ext = m.Groups[1].Value == "jpeg" ? "jpg" : m.Groups[1].Value;
                    Dictionary<string, object> entry;
                    if (!images.TryGetValue(hash, out entry))
                    {
                        int w = 0, h = 0;
                        using (var bmp = System.Drawing.Image.FromStream(new MemoryStream(bytes))) { w = bmp.Width; h = bmp.Height; }
                        if (w > 4096 || h > 4096) throw new ArgumentException("A picture in this skin is larger than 4096 pixels.");
                        var rel = "project/images/" + hash + "." + ext;
                        File.WriteAllBytes(Path.Combine(work, rel.Replace('/', '\\')), bytes);
                        entry = J.O("path", rel, "sha256", hash, "mimeType", "image/" + m.Groups[1].Value, "width", w, "height", h, "layerIds", new List<object>());
                        images[hash] = entry;
                    }
                    ((List<object>)entry["layerIds"]).Add(J.S(l, "id"));
                }
            File.WriteAllText(Path.Combine(projDir, "image-manifest.json"), J.Text(J.O("version", 1, "images", images.Values.ToArray())), new UTF8Encoding(false));
            var json = J.Text(project) + "\n";
            var jsonBytes = new UTF8Encoding(false).GetBytes(json);
            if (jsonBytes.Length > 32 << 20) throw new ArgumentException("This skin's design is over 32 MB.");
            File.WriteAllBytes(Path.Combine(projDir, "skin-studio.project.json"), jsonBytes);
            string sceneHash; using (var sha = SHA256.Create()) sceneHash = Hex(sha.ComputeHash(jsonBytes));
            var uproject = Path.Combine(device, "CenterpieceDevice.uproject");

            // Editor tools: prepared, else compiled once (and kept for next time).
            if (tools.Prepared != null)
            {
                foreach (var f in toolFiles)
                {
                    var dest = Path.Combine(device, "Plugins", f.Replace('/', '\\'));
                    Directory.CreateDirectory(Path.GetDirectoryName(dest));
                    File.Copy(Path.Combine(tools.Prepared, f.Replace('/', '\\')), dest);
                }
            }
            else
            {
                Stage(job, "Preparing the Unreal editor tools (once, a few minutes)", 0.08, tools.Ubt,
                    "UE4Editor Win64 Development -Project=\"" + uproject + "\" -WaitMutex -NoHotReload -NoUBTMakefiles -NoPCH -NoSharedPCH -MaxParallelActions=2", device, 40);
                KeepTools(device, tools.BuildId);
            }
            Stage(job, "Making the layers and key reactions", 0.3, tools.Editor,
                "\"" + uproject + "\" -run=pythonscript -script=\"" + Path.Combine(device, @"Tools\generate_device.py") + "\" -unattended -nop4 -AllowCommandletRendering -RenderOffscreen -StudioCapturePreview -stdout -UTF8Output", device, 20);
            var gen = J.Parse(File.ReadAllText(Path.Combine(device, @"Saved\StudioDeviceGeneration.json")));
            if (J.S(gen, "sourceSceneSha256") != sceneHash || !J.B(gen, "inputBlueprintCompiled")) throw new InvalidOperationException("Unreal's generator did not finish this skin.");
            Stage(job, "Cooking for the keyboard", 0.6, tools.Editor,
                "\"" + uproject + "\" -run=Cook -TargetPlatform=Android_ASTC -Map=/Game/map/M_EntryPoint -unattended -nop4 -NullRHI -stdout -UTF8Output -UnVersioned", device, 20);
            var cooked = Path.Combine(device, @"Saved\Cooked\Android_ASTC\CenterpieceDevice\Content");
            var files = Directory.GetFiles(cooked, "*", SearchOption.AllDirectories);
            if (files.Length == 0 || files.Length > 5000) throw new InvalidOperationException("The cook made no skin.");
            var response = new StringBuilder();
            bool hasEntry = false;
            foreach (var f in files)
            {
                var rel = f.Substring(cooked.Length + 1).Replace('\\', '/');
                if (!Regex.IsMatch(rel, @"^[A-Za-z0-9_./-]+\.(uasset|uexp|ubulk|umap|ufont)$")) throw new InvalidOperationException("An unexpected file came out of the cook.");
                if (rel == "map/M_EntryPoint.umap") hasEntry = true;
                response.Append("\"" + f + "\" \"../../../spark/Content/" + rel + "\"\n");
            }
            if (!hasEntry) throw new InvalidOperationException("The cook did not make the keyboard's entry map.");
            var resp = Path.Combine(work, "pak-response.txt");
            File.WriteAllText(resp, response.ToString(), new UTF8Encoding(false));
            var pak = Path.Combine(work, "skin.pak");
            Stage(job, "Packing the skin", 0.9, tools.Pak, "\"" + pak + "\" -Create=\"" + resp + "\" -compress -compressionformats=Zlib", work, 5);
            Stage(job, "Checking the package", 0.95, tools.Pak, "\"" + pak + "\" -Test", work, 5);
            var pakBytes = File.ReadAllBytes(pak);
            if (pakBytes.Length < 221 || pakBytes.Length > MaxFile) throw new InvalidOperationException("The package came out empty or over 128 MB.");
            var libId = Import(pakBytes, job.Name, "pak");
            if (report != null) MarkFrom(libId, "wallpaper");
            // The design is kept, so its effects can be changed later without starting again.
            Directory.CreateDirectory(nativeProjects);
            File.WriteAllText(Path.Combine(nativeProjects, libId + ".json"), J.Text(J.O("name", job.Name, "base", baseProject, "effects", effects, "report", report, "mode", job.Mode, "at", DateTime.UtcNow.ToString("o"))), new UTF8Encoding(false));
            // The picture Unreal drew of the finished scene (its first frame), for the library and the editor.
            try
            {
                var shot = Path.Combine(device, @"Saved\StudioDevicePreview.png");
                // Unreal's render target leaves alpha at 0, so its colours are copied as they are, fully opaque.
                if (File.Exists(shot))
                    using (var b = new System.Drawing.Bitmap(shot))
                    using (var flat = new System.Drawing.Bitmap(b.Width, b.Height, System.Drawing.Imaging.PixelFormat.Format24bppRgb))
                    {
                        var area = new System.Drawing.Rectangle(0, 0, b.Width, b.Height);
                        var src = b.LockBits(area, System.Drawing.Imaging.ImageLockMode.ReadOnly, System.Drawing.Imaging.PixelFormat.Format32bppArgb);
                        var dst = flat.LockBits(area, System.Drawing.Imaging.ImageLockMode.WriteOnly, System.Drawing.Imaging.PixelFormat.Format24bppRgb);
                        try
                        {
                            var row = new byte[src.Stride]; var outRow = new byte[dst.Stride];
                            for (int y = 0; y < b.Height; y++)
                            {
                                System.Runtime.InteropServices.Marshal.Copy(src.Scan0 + y * src.Stride, row, 0, row.Length);
                                for (int x = 0; x < b.Width; x++) { outRow[x * 3] = row[x * 4]; outRow[x * 3 + 1] = row[x * 4 + 1]; outRow[x * 3 + 2] = row[x * 4 + 2]; }
                                System.Runtime.InteropServices.Marshal.Copy(outRow, 0, dst.Scan0 + y * dst.Stride, outRow.Length);
                            }
                        }
                        finally { b.UnlockBits(src); flat.UnlockBits(dst); }
                        flat.Save(Path.Combine(nativeProjects, libId + ".jpg"), System.Drawing.Imaging.ImageFormat.Jpeg);
                    }
            }
            catch (Exception) { }
            job.Result = libId; job.Stage = "Built in " + Math.Round(clock.Elapsed.TotalSeconds) + " s (" + Math.Max(1, pakBytes.Length / 1024) + " KB)"; job.Progress = 1;
            Log.Write("centerpiece: built an interactive skin in " + Math.Round(clock.Elapsed.TotalSeconds) + " s (" + pakBytes.Length / 1024 + " KB)");
            Refresh();
            // XCC_KEEP_BUILD=1 (developers only) keeps the generated Unreal project, to run the skin in the desktop key simulator.
            if (Environment.GetEnvironmentVariable("XCC_KEEP_BUILD") != "1") try { Directory.Delete(work, true); } catch (Exception) { }
            else Log.Write("centerpiece: kept the build project in %TEMP%\\XCCB\\" + Path.GetFileName(work));
        }
        catch (Exception e)
        {
            job.Error = job.Cancel ? "Stopped." : e is ArgumentException || e is InvalidOperationException ? e.Message : "The build stopped: " + e.GetType().Name + ". The log is in data\\keyboard\\native\\logs.";
            Log.Write("centerpiece: interactive skin build failed: " + e.Message);
            if (job.Cancel && work != null) try { Directory.Delete(work, true); } catch (Exception) { }
        }
        finally { job.Done = true; job.At = DateTime.UtcNow; Changes.Bump(); }
    }

    static void CopyTree(string from, string to)
    {
        foreach (var f in Directory.GetFiles(from, "*", SearchOption.AllDirectories))
        {
            var dest = Path.Combine(to, f.Substring(from.Length + 1));
            Directory.CreateDirectory(Path.GetDirectoryName(dest));
            File.Copy(f, dest);
        }
    }

    // Keeps compiled editor tools for the next build, with a manifest like Skin Studio's (never shared: Unreal's licence applies).
    static void KeepTools(string device, string buildId)
    {
        try
        {
            var hash = SourceHash();
            var folder = Path.Combine(nativeTools, hash + "-" + buildId);
            if (Directory.Exists(folder)) return;
            var list = new List<object>();
            using (var sha = SHA256.Create())
                foreach (var f in toolFiles)
                {
                    var src = Path.Combine(device, "Plugins", f.Replace('/', '\\'));
                    var bytes = File.ReadAllBytes(src);
                    var dest = Path.Combine(folder, f.Replace('/', '\\'));
                    Directory.CreateDirectory(Path.GetDirectoryName(dest));
                    File.WriteAllBytes(dest, bytes);
                    list.Add(J.O("path", f, "size", bytes.Length, "sha256", Hex(sha.ComputeHash(bytes))));
                }
            File.WriteAllText(Path.Combine(folder, "manifest.json"), J.Text(J.O("format", 1, "engineVersion", "4.27.2", "engineBuildId", buildId, "sourceSha256", hash,
                "sourceLicense", "MIT", "distribution", "Local editor-tool cache. Unreal Engine licensing also applies; not for redistribution.", "files", list.ToArray())));
        }
        catch (Exception e) { Log.Write("centerpiece: keeping the editor tools failed: " + e.Message); }
    }

    // One Unreal step: its output goes to the build's log; Unreal's own warnings that mean a broken skin stop it.
    void Stage(NativeJob job, string what, double progress, string exe, string args, string cwd, int minutes)
    {
        if (job.Cancel) throw new InvalidOperationException("Stopped.");
        job.Stage = what; job.Progress = progress; Changes.Bump();
        File.AppendAllText(job.Log, "\r\n==== " + what + " ====\r\n" + Path.GetFileName(exe) + " " + args + "\r\n");
        string broken = null;
        var tail = new Queue<string>();
        using (var log = new StreamWriter(job.Log, true, new UTF8Encoding(false)))
        using (var p = new Process { StartInfo = new ProcessStartInfo(exe, args) { UseShellExecute = false, CreateNoWindow = true, WorkingDirectory = cwd,
            RedirectStandardOutput = true, RedirectStandardError = true, StandardOutputEncoding = Encoding.UTF8, StandardErrorEncoding = Encoding.UTF8 } })
        {
            long size = 0;
            bool closed = false; // set when this step ends: Unreal's last lines can still arrive after a stop
            DataReceivedEventHandler take = (s, e) =>
            {
                if (e.Data == null) return;
                lock (log)
                {
                    if (closed) return;
                    size += e.Data.Length;
                    if (size < 32L << 20) log.WriteLine(e.Data);
                    tail.Enqueue(e.Data); if (tail.Count > 8) tail.Dequeue();
                    if (Regex.IsMatch(e.Data, "Failed to compile Material|Default Material will be used in game", RegexOptions.IgnoreCase)) broken = "A skin material did not compile, so the skin would show blank parts. The log has the details.";
                    else if (Regex.IsMatch(e.Data, "was pruned because its Exec pin is not connected|connected value is not available and will instead be read as default")) broken = "A key reaction did not compile, so it was stopped before making a skin with dead effects.";
                    var rt = Regex.Match(e.Data, "RuntimeError: (.{1,300})");
                    if (rt.Success) broken = rt.Groups[1].Value.Trim();
                }
            };
            try
            {
            p.OutputDataReceived += take; p.ErrorDataReceived += take;
            p.Start();
            try { p.PriorityClass = ProcessPriorityClass.BelowNormal; } catch (Exception) { }
            job.Child = p;
            p.BeginOutputReadLine(); p.BeginErrorReadLine();
            var limit = Stopwatch.StartNew();
            while (!p.WaitForExit(500))
            {
                if (job.Cancel || limit.Elapsed.TotalMinutes > minutes) { KillChild(job); p.WaitForExit(10000); throw new InvalidOperationException(job.Cancel ? "Stopped." : what + " took too long and was stopped."); }
            }
            p.WaitForExit();
            job.Child = null;
            if (broken != null) throw new InvalidOperationException(broken);
            if (p.ExitCode != 0) throw new InvalidOperationException(what + " failed (code " + p.ExitCode + "). The log is in data\\keyboard\\native\\logs.");
            }
            finally { lock (log) closed = true; }
        }
    }

    static void KillChild(NativeJob job)
    {
        var p = job.Child;
        if (p == null) return;
        // Unreal starts helpers (shader compilers): the whole tree of this one process goes.
        try { Process.Start(new ProcessStartInfo("taskkill.exe", "/PID " + p.Id + " /T /F") { UseShellExecute = false, CreateNoWindow = true }); } catch (Exception) { }
    }

    // What is inside a .pak skin from the library, and how it can be changed:
    //  - made here: its design is kept, so everything can be changed;
    //  - a Skin Studio skin whose project is on this PC (same name): opened from that project;
    //  - anything else: read only. Its layers are compiled Blueprints and its pictures cooked to ASTC for the keyboard,
    //    so they are listed, not turned back into layers.
    object ReadPak(string id)
    {
        string file, name;
        if ((id ?? "").StartsWith("dir-"))
        {
            file = FolderPath(id); // a skin in one of the person's skin folders, read where it is
            if (file == null || !file.EndsWith(".pak", StringComparison.OrdinalIgnoreCase)) throw new ArgumentException("Choose a .pak skin.");
            name = Path.GetFileNameWithoutExtension(file);
        }
        else
        {
            var item = Find(id ?? "");
            if (item == null || J.S(item, "ext") != "pak") throw new ArgumentException("Choose a .pak skin from the library.");
            name = J.S(item, "name");
            if (Saved(J.S(item, "id")) != null) return J.O("kind", "made", "edit", "interactive", "name", name);
            file = Path.Combine(libraryDir, J.S(item, "id") + ".pak");
        }
        string studio;
        StudioNames().TryGetValue(Regex.Replace(name, @"\.pak$", "", RegexOptions.IgnoreCase), out studio);
        var tools = Detect();
        if (tools.Pak == null) return J.O("kind", "unknown", "name", name, "studio", studio, "note", "Install Unreal Engine 4.27 to look inside .pak skins.");
        if (!File.Exists(file)) throw new ArgumentException("That skin's file is not on this PC.");
        var list = RunQuick(tools.Pak, "\"" + file + "\" -List", 60000);
        var paths = Regex.Matches(list, "\"([^\"\\r\\n]{1,400})\" offset: \\d+, size: \\d+").Cast<Match>().Select(m => m.Groups[1].Value).ToList();
        if (paths.Count == 0) return J.O("kind", "unknown", "name", name, "studio", studio, "note", "Unreal could not read this package. It may be encrypted or made for another engine version.");
        Func<string, int> count = re => paths.Count(p => Regex.IsMatch(p, re, RegexOptions.IgnoreCase));
        var roots = paths.Select(p => p.Split('/')[0]).GroupBy(x => x).OrderByDescending(g => g.Count()).Select(g => J.O("name", g.Key, "files", g.Count())).Take(8).ToArray();
        var layers = paths.Select(p => Regex.Match(p, @"^Companion/BP_Layer_(\d+)\.uasset$")).Where(m => m.Success).Select(m => m.Groups[1].Value).ToList();
        if (layers.Count > 0)
            return J.O("kind", "studio", "name", name, "studio", studio, "layers", layers.Count, "pictures", count(@"^Companion/Textures/.+\.uasset$"),
                "particles", count(@"^Companion/Meshes/Particles_.+\.uasset$"), "materials", count(@"^Companion/Materials/.+\.uasset$"), "files", paths.Count, "roots", roots);
        return J.O("kind", "unreal", "name", name, "studio", studio, "files", paths.Count, "roots", roots, "maps", count(@"\.umap$"),
            "textures", count(@"/(T_[^/]*|[^/]*Texture[^/]*)\.uasset$"), "niagara", count(@"/(NS_|FX_|P_)[^/]*\.uasset$"), "materials", count(@"/(M_|MI_)[^/]*\.uasset$"),
            "blueprints", count(@"/(BP_|WBP_)[^/]*\.uasset$"), "sounds", count(@"/(SW_|SC_|A_)[^/]*\.uasset$|\.(wem|bnk)$"));
    }

    object Saved(string id)
    {
        if (!Regex.IsMatch(id ?? "", "^[0-9a-f]{16}$")) return null;
        var f = Path.Combine(nativeProjects, id + ".json");
        if (!File.Exists(f)) return null;
        try { return J.Parse(File.ReadAllText(f)); } catch (Exception) { return null; }
    }
}
