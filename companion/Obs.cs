using System;
using System.Collections.Generic;
using System.IO;
using System.Linq;
using System.Net.WebSockets;
using System.Security.Cryptography;
using System.Text;
using System.Threading;

// ---------- A JSON WebSocket: one message at a time each way (OBS and Home Assistant) ----------

class JsonSocket : IDisposable
{
    readonly ClientWebSocket ws = new ClientWebSocket();
    readonly object sendGate = new object();
    readonly byte[] buffer = new byte[65536];

    public bool Open { get { return ws.State == WebSocketState.Open; } }
    public int CloseCode { get { return ws.CloseStatus.HasValue ? (int)ws.CloseStatus.Value : 0; } }
    public string CloseText { get { return ws.CloseStatusDescription ?? ""; } }

    static Exception Inner(AggregateException e) { var x = e.Flatten().InnerException; return x ?? e; }

    public void Connect(Uri uri, int timeout, string protocol = null)
    {
        ws.Options.KeepAliveInterval = TimeSpan.FromSeconds(20);
        if (protocol != null) ws.Options.AddSubProtocol(protocol);
        if (uri.IsLoopback) ws.Options.Proxy = null;
        using (var cts = new CancellationTokenSource(timeout))
        {
            try { ws.ConnectAsync(uri, cts.Token).Wait(); }
            catch (AggregateException e)
            {
                if (cts.IsCancellationRequested) throw new TimeoutException("No answer from " + uri.Host + ":" + uri.Port + ".");
                var x = Inner(e);
                throw x is WebSocketException && x.InnerException != null ? x.InnerException : x;
            }
        }
    }

    public void Send(object message)
    {
        var data = Encoding.UTF8.GetBytes(J.Text(message));
        lock (sendGate)
            if (!ws.SendAsync(new ArraySegment<byte>(data), WebSocketMessageType.Text, true, CancellationToken.None).Wait(5000))
                throw new TimeoutException("Sending timed out.");
    }

    // The next whole message as parsed JSON, or null once the other side closes. timeout 0: wait as long as it takes.
    public object Receive(int timeout)
    {
        var cts = timeout > 0 ? new CancellationTokenSource(timeout) : null;
        try
        {
            using (var m = new MemoryStream())
            {
                WebSocketReceiveResult r;
                do
                {
                    r = ws.ReceiveAsync(new ArraySegment<byte>(buffer), cts == null ? CancellationToken.None : cts.Token).Result;
                    if (r.MessageType == WebSocketMessageType.Close) return null;
                    m.Write(buffer, 0, r.Count);
                    if (m.Length > 64 * 1024 * 1024) throw new InvalidDataException("A message was too big.");
                } while (!r.EndOfMessage);
                return J.Parse(Encoding.UTF8.GetString(m.ToArray()));
            }
        }
        catch (AggregateException e)
        {
            if (cts != null && cts.IsCancellationRequested) throw new TimeoutException("No answer in time.");
            throw Inner(e);
        }
        finally { if (cts != null) cts.Dispose(); }
    }

    public void Abort() { try { ws.Abort(); } catch (Exception) { } }

    public void Dispose()
    {
        try { if (ws.State == WebSocketState.Open) ws.CloseOutputAsync(WebSocketCloseStatus.NormalClosure, "", CancellationToken.None).Wait(1000); }
        catch (Exception) { }
        ws.Dispose();
    }
}

// Requests waiting for their answer on a JsonSocket, matched by id.
class Waiting
{
    class One { public readonly ManualResetEventSlim Done = new ManualResetEventSlim(); public object Result; public string Error; }
    readonly Dictionary<string, One> list = new Dictionary<string, One>();

    readonly object order = new object();
    long next;

    // Numbers the request and sends it under one lock, so ids reach the other side in rising order (Home Assistant needs that).
    public object Wait(Action<long> send, int timeout, string who)
    {
        var one = new One();
        string id;
        lock (order)
        {
            var n = ++next;
            id = n.ToString();
            lock (list) list[id] = one;
            try { send(n); }
            catch (Exception) { lock (list) list.Remove(id); throw; }
        }
        try
        {
            if (!one.Done.Wait(timeout)) throw new TimeoutException(who + " did not answer in time.");
            if (one.Error != null) throw new InvalidOperationException(one.Error);
            return one.Result;
        }
        finally { lock (list) list.Remove(id); }
    }

    public void Answer(string id, object result, string error)
    {
        One one;
        lock (list) if (!list.TryGetValue(id, out one)) return;
        one.Result = result; one.Error = error;
        one.Done.Set();
    }

    public void FailAll(string error)
    {
        lock (list) foreach (var one in list.Values) { one.Error = error; one.Done.Set(); }
    }
}

// ---------- OBS Studio: obs-websocket v5, built into OBS 28 and later (Tools, WebSocket Server Settings; port 4455) ----------
// One connection while OBS is set up here or an OBS tile is on screen. Scenes, outputs and audio follow OBS's own events;
// stats are asked for every 2 seconds
// while a tile shows them or something runs, every 10 otherwise. The password is kept with the other sign-ins (DPAPI), never in config.json.

class ObsService : Service
{
    const int AllEvents = 0x7FF;          // General .. Ui: every event that is not high-volume
    const int Meters = 1 << 16;           // InputVolumeMeters, about 20 a second: only while a tile shows the levels

    readonly AutoResetEvent kick = new AutoResetEvent(false);
    readonly Waiting waiting = new Waiting();
    readonly object gate = new object();
    volatile JsonSocket sock;
    volatile bool wasUp; // this connection got as far as signing in

    // What the panel sees
    string status = "setup", problem = "", obsVersion = "";
    string scene = "";
    List<string> scenes = new List<string>();
    List<Dictionary<string, object>> inputs = new List<Dictionary<string, object>>();
    readonly Dictionary<string, object> stream = J.O("active", false, "state", "stopped", "ms", 0, "at", 0L);
    readonly Dictionary<string, object> record = J.O("active", false, "paused", false, "state", "stopped", "ms", 0, "at", 0L);
    readonly Dictionary<string, object> replay = J.O("available", false, "active", false);
    Dictionary<string, object> stats = J.O();
    readonly List<object> events = new List<object>();
    long seq;
    bool studio;
    string preview = "";                  // the scene lined up next, in Studio Mode
    bool vcamHere, vcamOn;                // the virtual camera: whether this OBS has one, and whether it runs
    // The sources in the scene on air, top of OBS's list first
    List<Dictionary<string, object>> items = new List<Dictionary<string, object>>();
    string itemsOf = "";
    volatile bool itemsStale, previewStale;
    readonly AutoResetEvent soon = new AutoResetEvent(false); // something to read again before the next 2 second round

    // Levels, read by the obsmeters service
    readonly Dictionary<string, double> levels = new Dictionary<string, double>();
    long metersWantedAt = -60000;
    bool metersOn;
    long levelCount;                      // goes up with every reading that differs from the last
    volatile bool inputsStale, scenesStale;

    // Moments marked in this stream or recording (cleared when the next one starts), a break under way, the microphone held
    // open by a "hold to talk" button, and how the last stream or recording went. In memory only.
    readonly List<Dictionary<string, object>> marks = new List<Dictionary<string, object>>();
    long markCount;
    Dictionary<string, object> pause;     // { from, scene, muted, until, clock, was }
    string talking = "", talkPress = ""; long talkAt; Thread talkWatch;
    readonly Dictionary<string, double[]> tally = new Dictionary<string, double[]>(); // "stream"/"record" -> ms, lost frames, frames, bytes, highest CPU
    Dictionary<string, object> last;

    // For dropped frames and bitrate: samples from the last few seconds
    readonly Queue<double[]> samples = new Queue<double[]>();

    static readonly System.Diagnostics.Stopwatch clock = System.Diagnostics.Stopwatch.StartNew();
    static long Now() { return (long)(DateTime.UtcNow - new DateTime(1970, 1, 1)).TotalMilliseconds; }

    public ObsService() : base("obs", 500)
    {
        try { if (File.Exists(talkFile)) opened.AddRange((J.Parse(File.ReadAllText(talkFile)) as object[] ?? new object[0]).Select(x => Convert.ToString(x))); }
        catch (Exception e) { Log.Write("obs: " + e.Message); }
        AppDomain.CurrentDomain.ProcessExit += (s, e) => TalkClosing();
        new Thread(Connection) { IsBackground = true, Name = "obs-connection" }.Start();
    }

    class Settings { public string Host = "", Password = ""; public bool Saved; }
    static Settings Load()
    {
        var s = J.Parse(Store.Secret("obs"));
        return s == null ? new Settings() : new Settings { Host = J.S(s, "host"), Password = J.S(s, "password"), Saved = true };
    }
    static string HostOf(Settings s) { return s.Host != "" ? s.Host : "localhost:4455"; }

    // Set up once: listen all the time, so its alerts pop up whatever page is showing.
    public override bool AlwaysOn { get { return Load().Saved; } }

    /* ---------- Connection ---------- */

    void Connection()
    {
        int wait = 2000;
        while (true)
        {
            var s = Load();
            if (!(s.Saved || Wanted) || !Server.Active) { kick.WaitOne(2000); continue; }
            wasUp = false;
            try
            {
                Session(s);
                wait = 2000;
            }
            catch (ObsAuth e) { Set("auth", e.Message); wait = 60000; }
            catch (Exception e)
            {
                if (wasUp)
                {
                    Set("off", "Lost the connection to OBS. Trying again...");
                    wait = 2000;
                    if (!(e is WebSocketException || e is IOException || e is ObjectDisposedException || e is OperationCanceledException)) Log.Write("obs: " + e.Message);
                }
                else NotReached(s, e, ref wait);
            }
            Ended();
            if (!Load().Saved && !Wanted) Set("setup", ""); // forgotten, and no tile asks: nothing to report
            kick.WaitOne(wait);
        }
    }

    // No connection at all: is OBS closed, or is its server off?
    void NotReached(Settings s, Exception e, ref int wait)
    {
        var running = System.Diagnostics.Process.GetProcessesByName("obs64").Length + System.Diagnostics.Process.GetProcessesByName("obs32").Length > 0;
        Set(running ? "noserver" : "off", running
            ? "OBS is running but its WebSocket server did not answer at " + HostOf(s) + ". In OBS, open Tools, then WebSocket Server Settings, and turn on Enable WebSocket server."
            : "OBS Studio is not running.");
        if (!(e is TimeoutException || e is System.Net.Sockets.SocketException || e is WebSocketException || e is IOException)) Log.Write("obs: " + e.Message);
        wait = Math.Min(wait * 2, 15000);
    }

    void Set(string st, string why)
    {
        lock (gate) { status = st; problem = why; }
        Refresh();
    }

    void Ended()
    {
        var old = sock;
        sock = null;
        waiting.FailAll("OBS disconnected.");
        if (old != null) old.Dispose();
        lock (gate) { levels.Clear(); levelCount++; metersOn = false; samples.Clear(); }
    }

    static Uri Address(string host)
    {
        host = host.Trim();
        if (!host.StartsWith("ws://") && !host.StartsWith("wss://")) host = "ws://" + host;
        Uri u;
        if (!Uri.TryCreate(host, UriKind.Absolute, out u) || u.Host == "") throw new ArgumentException("That is not an address OBS can be reached at.");
        return u;
    }

    // The v5 answer: base64(sha256(base64(sha256(password + salt)) + challenge)).
    public static string AuthAnswer(string password, string salt, string challenge)
    {
        using (var sha = SHA256.Create())
        {
            var secret = Convert.ToBase64String(sha.ComputeHash(Encoding.UTF8.GetBytes(password + salt)));
            return Convert.ToBase64String(sha.ComputeHash(Encoding.UTF8.GetBytes(secret + challenge)));
        }
    }

    void Session(Settings s)
    {
        var uri = Address(HostOf(s));
        if (status == "setup" || status == "connected") Set("connecting", "");
        var ws = new JsonSocket();
        try { ws.Connect(uri, 4000, "obswebsocket.json"); } // JSON messages, as obs-websocket asks clients to say
        catch (Exception) { ws.Dispose(); throw; }
        sock = ws;

        var hello = ws.Receive(5000);
        if (hello == null || J.N(hello, "op") != 0) throw new IOException("That is not OBS's WebSocket server.");
        var ident = J.O("rpcVersion", 1, "eventSubscriptions", AllEvents);
        if (J.Get(hello, "d.authentication") != null)
        {
            if (s.Password == "") throw new ObsAuth("OBS asks for a password. Type the one from OBS's WebSocket Server Settings under Connections.");
            ident["authentication"] = AuthAnswer(s.Password, J.S(hello, "d.authentication.salt"), J.S(hello, "d.authentication.challenge"));
        }
        ws.Send(J.O("op", 1, "d", ident));
        var identified = ws.Receive(5000);
        if (identified == null)
        {
            if (ws.CloseCode == 4009) throw new ObsAuth("OBS did not accept the password. Check it in OBS's WebSocket Server Settings.");
            throw new IOException("OBS closed the connection (" + ws.CloseCode + " " + ws.CloseText + ").");
        }
        if (J.N(identified, "op") != 2) throw new IOException("OBS did not accept the connection.");
        lock (gate) { obsVersion = ""; events.RemoveAll(x => true); items.Clear(); itemsOf = preview = ""; }
        wasUp = true;
        Set("connected", "");

        // Everything else is asked for on its own thread, since answers arrive here.
        var poller = new Thread(() => Poll(ws)) { IsBackground = true, Name = "obs-poll" };
        poller.Start();
        while (true)
        {
            var m = ws.Receive(0);
            if (m == null) break;
            var op = (int)J.N(m, "op");
            if (op == 7) // a request's answer
            {
                var ok = J.B(m, "d.requestStatus.result");
                waiting.Answer(J.S(m, "d.requestId"), J.Get(m, "d.responseData"), ok ? null : Refusal(m));
            }
            else if (op == 5) { try { OnEvent(J.S(m, "d.eventType"), J.Get(m, "d.eventData")); } catch (Exception e) { Log.Write("obs event: " + e.Message); } }
        }
        Set("off", ws.CloseCode == 4009 ? "OBS did not accept the password." : "OBS closed.");
    }

    static string Refusal(object m)
    {
        var comment = J.S(m, "d.requestStatus.comment");
        var code = (int)J.N(m, "d.requestStatus.code");
        if (comment != "") return "OBS: " + comment;
        switch (code)
        {
            case 207: return "OBS is still starting. Try again in a moment.";
            case 500: return "OBS: that is already running.";
            case 501: return "OBS: that is not running.";
            case 502: return "OBS: the recording is already paused.";
            case 503: return "OBS: the recording is not paused.";
            case 504: return "OBS: that is turned off in OBS's settings.";
            case 505: case 506: return "OBS: not while Studio Mode is like that.";
            case 600: return "OBS: that source or scene was not found.";
            case 604: return "OBS can't do that right now.";
            default: return "OBS refused that (code " + code + ").";
        }
    }

    object Call(string type, object data, int timeout = 5000)
    {
        var ws = sock;
        if (ws == null || status != "connected") throw new InvalidOperationException(status == "auth" ? problem : "OBS is not connected.");
        return waiting.Wait(n => ws.Send(J.O("op", 6, "d", J.O("requestType", type, "requestId", n.ToString(), "requestData", data ?? J.O()))), timeout, "OBS");
    }

    object Try(string type, object data)
    {
        try { return Call(type, data); }
        catch (InvalidOperationException) { return null; }
        catch (TimeoutException) { return null; } // a busy OBS: asked again on the next round, the connection stays
    }

    /* ---------- Reading ---------- */

    void Poll(JsonSocket ws)
    {
        try
        {
            MuteLetGo(false); // first of all: a microphone let go while OBS could not be reached
            obsVersion = J.S(Try("GetVersion", null), "obsVersion");
            ReadScenes();
            ReadInputs();
            ReadOutputs(true);
            studio = J.B(Try("GetStudioModeEnabled", null), "studioModeEnabled");
            ReadPreview();
            ReadItems();
            var cam = Try("GetVirtualCamStatus", null); // refused where the virtual camera is not installed
            lock (gate) { vcamHere = cam != null; vcamOn = J.B(cam, "outputActive"); }
            int turn = 0;
            while (sock == ws && ws.Open)
            {
                // Off air with nothing of OBS's on screen, a look every 10 seconds is enough for the high CPU pop-up. OBS's own
                // events still say at once when something starts, so the outputs are only looked at each minute.
                bool busy = Shown || Running(stream) || Running(record) || Graphed();
                if (busy || turn % 5 == 0) ReadStats();
                if (!busy) lock (gate) samples.Clear(); // samples this far apart would spoil the next drop and bitrate figures
                if (scenesStale) ReadScenes();
                if (inputsStale) ReadInputs();
                if (previewStale) ReadPreview();
                if (itemsStale) ReadItems();
                MuteLetGo(true);
                // Durations drift from the panel's own count over time: ask again now and then.
                if (++turn % (busy ? 5 : 30) == 0) ReadOutputs(false);
                Meter();
                Refresh();
                soon.WaitOne(2000);
            }
        }
        catch (Exception e)
        {
            if (sock == ws) { Log.Write("obs poll: " + e.Message); ws.Abort(); }
        }
    }

    bool Running(Dictionary<string, object> output) { lock (gate) return J.B(output, "active"); }

    // One of OBS's readings (obs:cpu...) in a graph, gauge or rule on any page: those keep their history off screen too.
    int usedRev = -1; bool graphed;
    bool Graphed()
    {
        if (Store.Revision != usedRev) { usedRev = Store.Revision; graphed = J.Text(Store.Config ?? "").Contains("\"obs:"); }
        return graphed;
    }

    void ReadScenes()
    {
        scenesStale = false;
        var r = Try("GetSceneList", null);
        if (r == null) return;
        var list = J.A(r, "scenes").OrderByDescending(x => J.N(x, "sceneIndex")).Select(x => J.S(x, "sceneName")).ToList(); // top of OBS's list first
        lock (gate) { scenes = list; scene = J.S(r, "currentProgramSceneName"); }
    }

    // The sources in the scene on air, with their switches (a group counts as one).
    void ReadItems()
    {
        itemsStale = false;
        string of;
        lock (gate) of = scene;
        var r = of == "" ? null : Try("GetSceneItemList", J.O("sceneName", of));
        var list = r == null ? new List<Dictionary<string, object>>() : J.A(r, "sceneItems").OrderByDescending(x => J.N(x, "sceneItemIndex")).Take(60)
            .Select(x => J.O("id", (int)J.N(x, "sceneItemId"), "name", J.S(x, "sourceName"), "kind", J.S(x, "inputKind"), "on", J.B(x, "sceneItemEnabled"))).ToList();
        lock (gate) { items = list; itemsOf = of; }
    }

    void ReadPreview()
    {
        previewStale = false;
        var name = studio ? J.S(Try("GetCurrentPreviewScene", null), "currentPreviewSceneName") : "";
        lock (gate) preview = name;
    }

    // "none", "only" (heard on this PC but not on the stream) or "both"; empty where OBS did not say.
    static string Monitor(string type)
    {
        return type == "OBS_MONITORING_TYPE_NONE" ? "none" : type == "OBS_MONITORING_TYPE_MONITOR_ONLY" ? "only" : type == "OBS_MONITORING_TYPE_MONITOR_AND_OUTPUT" ? "both" : "";
    }

    // A source's first noise filter (noise suppression, noise gate or NVIDIA's), or null.
    object NoiseFilter(string source)
    {
        var f = J.A(Try("GetSourceFilterList", J.O("sourceName", source)), "filters")
            .FirstOrDefault(x => J.S(x, "filterKind").StartsWith("noise_") || J.S(x, "filterKind").StartsWith("nvidia_audiofx"));
        return f == null ? null : J.O("name", J.S(f, "filterName"), "on", J.B(f, "filterEnabled"));
    }

    void ReadInputs()
    {
        inputsStale = false;
        var r = Try("GetInputList", null);
        if (r == null) return;
        var list = new List<Dictionary<string, object>>();
        foreach (var x in J.A(r, "inputs"))
        {
            var name = J.S(x, "inputName");
            var mute = Try("GetInputMute", J.O("inputName", name)); // only sources with audio answer
            if (mute == null) continue;
            var vol = Try("GetInputVolume", J.O("inputName", name));
            list.Add(J.O("name", name, "kind", J.S(x, "unversionedInputKind"), "muted", J.B(mute, "inputMuted"),
                "vol", Slider(J.N(vol, "inputVolumeMul")), "db", Math.Round(J.N(vol, "inputVolumeDb"), 1),
                "monitor", Monitor(J.S(Try("GetInputAudioMonitorType", J.O("inputName", name)), "monitorType")), "noise", NoiseFilter(name)));
        }
        lock (gate) inputs = list;
    }

    void ReadOutputs(bool all)
    {
        var st = Try("GetStreamStatus", null);
        if (st != null) lock (gate)
        {
            // While starting or stopping, OBS's own events end the change (a poll then would say stopped or live too early);
            // the first read of a connection is believed whatever it says.
            var moving = !all && (J.S(stream, "state") == "starting" || J.S(stream, "state") == "stopping");
            var on = J.B(st, "outputActive");
            stream["active"] = on;
            if (moving) { }
            else if (!on) stream["state"] = "stopped";
            else if (J.B(st, "outputReconnecting")) stream["state"] = "reconnecting";
            else stream["state"] = "live";
            stream["ms"] = J.N(st, "outputDuration"); stream["at"] = Now();
        }
        var rec = Try("GetRecordStatus", null);
        if (rec != null) lock (gate)
        {
            var on = J.B(rec, "outputActive");
            var moving = !all && (J.S(record, "state") == "starting" || J.S(record, "state") == "stopping");
            record["active"] = on; record["paused"] = J.B(rec, "outputPaused");
            if (!moving) record["state"] = !on ? "stopped" : J.B(rec, "outputPaused") ? "paused" : "recording";
            record["ms"] = J.N(rec, "outputDuration"); record["at"] = Now();
        }
        if (all)
        {
            var rb = Try("GetReplayBufferStatus", null); // refused when the replay buffer is off in OBS's settings
            lock (gate) { replay["available"] = rb != null; replay["active"] = rb != null && J.B(rb, "outputActive"); }
        }
    }

    void ReadStats()
    {
        var s = Try("GetStats", null);
        if (s == null) return;
        var st = J.B(stream, "active") ? Try("GetStreamStatus", null) : null;
        lock (gate)
        {
            var t = clock.ElapsedMilliseconds / 1000.0;
            samples.Enqueue(new[] { t, J.N(s, "renderSkippedFrames"), J.N(s, "renderTotalFrames"), J.N(s, "outputSkippedFrames"), J.N(s, "outputTotalFrames"),
                st == null ? 0 : J.N(st, "outputSkippedFrames"), st == null ? 0 : J.N(st, "outputTotalFrames"), st == null ? 0 : J.N(st, "outputBytes") });
            while (samples.Count > 6) samples.Dequeue(); // about 10 seconds
            var a = samples.Peek();
            var b = samples.Last();
            Func<int, int, double> pct = (skip, total) => b[total] - a[total] > 0 ? Math.Max(0, (b[skip] - a[skip]) / (b[total] - a[total]) * 100) : 0;
            var secs = b[0] - a[0];
            stats = J.O("cpu", Math.Round(J.N(s, "cpuUsage"), 1), "mem", Math.Round(J.N(s, "memoryUsage")), "fps", Math.Round(J.N(s, "activeFps"), 1),
                "renderMs", Math.Round(J.N(s, "averageFrameRenderTime"), 1),
                "lagPct", Math.Round(pct(1, 2), 1), "encodePct", Math.Round(pct(3, 4), 1), "dropPct", Math.Round(pct(5, 6), 1),
                "dropped", st == null ? 0 : J.N(st, "outputSkippedFrames"),
                "kbps", st != null && secs > 0 && b[7] >= a[7] && a[7] > 0 ? Math.Round((b[7] - a[7]) * 8 / 1000 / secs) : 0,
                "congestion", st == null ? 0 : Math.Round(J.N(st, "outputCongestion") * 100),
                "disk", J.N(s, "availableDiskSpace") > 0 ? Math.Round(J.N(s, "availableDiskSpace") / 1024, 1) : 0);
            if (st != null) { stream["ms"] = J.N(st, "outputDuration"); stream["at"] = Now(); }
            if (st != null) Tally("stream", J.N(st, "outputDuration"), J.N(st, "outputSkippedFrames"), J.N(st, "outputTotalFrames"), J.N(st, "outputBytes"), J.N(s, "cpuUsage"));
            if (J.B(record, "active")) Tally("record", Ran(record), J.N(s, "outputSkippedFrames"), J.N(s, "outputTotalFrames"), 0, J.N(s, "cpuUsage"));
        }
    }

    // Numbers OBS was asked for anyway, kept for the summary at the end. Called holding the gate.
    void Tally(string what, double ms, double lost, double frames, double bytes, double cpu)
    {
        double[] t;
        if (!tally.TryGetValue(what, out t)) tally[what] = t = new[] { 0, 0, 0, 0, 0, lost, frames };
        t[0] = ms; t[3] = bytes; t[4] = Math.Max(t[4], cpu);
        // OBS counts a recording's frames since OBS opened, so only what came after its start is this recording's.
        t[1] = what == "stream" ? lost : Math.Max(0, lost - t[5]); t[2] = what == "stream" ? frames : Math.Max(0, frames - t[6]);
    }

    // How it went, from the last look before it stopped. Called holding the gate.
    void Summary(string what, double ms, string file)
    {
        double[] t;
        if (!tally.TryGetValue(what, out t)) t = new double[7];
        tally.Remove(what);
        ms = Math.Max(ms, t[0]); // OBS may already have said 0 on its way down
        last = J.O("what", what, "ms", ms, "lostPct", t[2] > 0 ? Math.Round(t[1] / t[2] * 100, 1) : 0, "kbps", ms > 0 ? Math.Round(t[3] * 8 / ms) : 0, "cpu", Math.Round(t[4]),
            "file", file, "marks", marks.Select(x => (object)new Dictionary<string, object>(x)).ToArray(), "at", Now());
    }
    double Ran(Dictionary<string, object> output) { return J.N(output, "ms") + (J.B(output, "paused") ? 0 : Math.Max(0, Now() - J.N(output, "at"))); }
    void Begin(string what, Dictionary<string, object> other) { tally.Remove(what); if (!J.B(other, "active")) marks.Clear(); }

    // ---------- A break: another scene, the microphones off, and a countdown ----------

    // The countdown can also be written into a text source on the stream, once a second and only while the break runs.
    void BreakClock(Dictionary<string, object> own, string source)
    {
        while (true)
        {
            lock (gate) if (pause != own) return;
            var left = Math.Max(0, (long)Math.Ceiling((J.N(own, "until") - Now()) / 1000.0));
            try { Call("SetInputSettings", J.O("inputName", source, "inputSettings", J.O("text", left / 60 + ":" + (left % 60).ToString("00")), "overlay", true)); }
            catch (Exception) { }
            if (left == 0) return;
            Thread.Sleep(1000);
        }
    }

    object Break(object a)
    {
        var to = J.S(a, "scene");
        string from;
        lock (gate) { if (pause != null) throw new InvalidOperationException("You are already on a break."); from = scene; }
        if (!scenes.Contains(to)) throw new ArgumentException("Choose a break scene in this tile's settings.");
        // Microphones first, so nothing said on the way to the scene goes out.
        var quiet = new List<object>();
        foreach (var x in J.A(a, "mics").Select(x => Convert.ToString(x)))
        {
            bool open;
            lock (gate) open = inputs.Any(i => J.S(i, "name") == x && !J.B(i, "muted")) && !opened.Contains(x); // one held open is muted when it is let go, and stays so
            if (!open) continue;
            Call("SetInputMute", J.O("inputName", x, "inputMuted", true));
            quiet.Add(x);
        }
        var source = J.S(a, "clock").Trim();
        var mins = Math.Max(0, Math.Min(180, J.N(a, "minutes")));
        var said = "";
        object was = null;
        if (source != "" && mins > 0)
        {
            try { was = J.Get(Call("GetInputSettings", J.O("inputName", source)), "inputSettings.text"); }
            catch (InvalidOperationException) { said = "The countdown is only on this panel: OBS has no text source called " + source + "."; source = ""; }
        }
        var own = J.O("from", from, "scene", to, "muted", quiet.ToArray(), "since", Now(), "until", mins > 0 ? Now() + (long)(mins * 60000) : 0L, "clock", source, "was", was);
        lock (gate) pause = own;
        try { Call("SetCurrentProgramScene", J.O("sceneName", to)); }
        catch (Exception)
        {
            lock (gate) pause = null;
            foreach (var x in quiet) Try("SetInputMute", J.O("inputName", x, "inputMuted", false));
            throw;
        }
        lock (gate) scene = to;
        if (source != "" && mins > 0) new Thread(() => BreakClock(own, source)) { IsBackground = true, Name = "obs-break" }.Start();
        return said;
    }

    void Back()
    {
        Dictionary<string, object> own;
        lock (gate) { own = pause; pause = null; }
        if (own == null) return;
        // The scene first, then only the microphones the break muted. Someone who has moved to another scene stays there.
        string now;
        lock (gate) now = scene;
        try { if (now == J.S(own, "scene") && scenes.Contains(J.S(own, "from"))) { Call("SetCurrentProgramScene", J.O("sceneName", J.S(own, "from"))); lock (gate) scene = J.S(own, "from"); } }
        catch (Exception) { lock (gate) if (pause == null) pause = own; throw; } // still on the break, to try again
        foreach (var x in J.A(own, "muted")) Try("SetInputMute", J.O("inputName", x, "inputMuted", false));
        if (J.S(own, "clock") != "" && J.Get(own, "was") is string) Try("SetInputSettings", J.O("inputName", J.S(own, "clock"), "inputSettings", J.O("text", J.S(own, "was")), "overlay", true));
    }

    // ---------- Hold to talk ----------

    // The panel says "still held" about once a second. When that stops for any reason (the finger, the page, the screen), the
    // microphone is muted here, so it never stays open. A microphone opened here is on "opened", and in a small file, from
    // before OBS is asked until OBS has said yes to muting it: with the link down, or this app closed, that is done as soon
    // as OBS is reached again (Poll).
    const int TalkLapse = 2500;
    static readonly string talkFile = Path.Combine(Store.Dir, "obs-talk.json");
    readonly List<string> opened = new List<string>();
    readonly List<string> letGo = new List<string>(); // presses that have ended, the last 50: a message can arrive late
    readonly object talkOrder = new object();         // opening and muting, one at a time

    void Talk(string input, bool on, string press)
    {
        if (!on)
        {
            lock (gate)
            {
                if (press != "") { letGo.Add(press); if (letGo.Count > 50) letGo.RemoveAt(0); }
                if (talking == input && press != "" && talkPress != press) return; // a newer press holds it now
                if (talking == input) talking = "";
                if (!opened.Contains(input)) opened.Add(input);
            }
            if (MuteLetGo(false)) return;
            soon.Set();
            throw new InvalidOperationException("OBS did not answer, so " + input + " may still be open. It is muted as soon as OBS answers.");
        }
        lock (gate) if (StillHeld(input, press)) return;
        lock (talkOrder)
        {
            lock (gate)
            {
                if (StillHeld(input, press)) return; // let go, or opened, while this waited
                if (sock == null || status != "connected") throw new InvalidOperationException("OBS is not connected.");
                talking = input; talkPress = press; talkAt = clock.ElapsedMilliseconds;
                if (!opened.Contains(input)) opened.Add(input);
                if (talkWatch == null) { talkWatch = new Thread(TalkLapsed) { IsBackground = true, Name = "obs-talk" }; talkWatch.Start(); }
            }
            KeepOpened();
            Call("SetInputMute", J.O("inputName", input, "inputMuted", false));
        }
    }

    // Nothing to open: this press has ended, or the microphone is open already. (Called holding "gate".)
    bool StillHeld(string input, string press)
    {
        if (press != "" && letGo.Contains(press)) return true;
        if (!inputs.Any(i => J.S(i, "name") == input)) throw new ArgumentException("Choose a microphone in this tile's settings.");
        if (talking != "" && talking != input) throw new InvalidOperationException("Another microphone is being held open.");
        if (talking == "") return false;
        talkAt = clock.ElapsedMilliseconds; talkPress = press;
        return true;
    }

    void TalkLapsed()
    {
        while (true)
        {
            Thread.Sleep(250);
            lock (gate)
            {
                if (talking != "" && clock.ElapsedMilliseconds - talkAt < TalkLapse) continue;
                talking = "";
                talkWatch = null;
            }
            if (!MuteLetGo(false)) { Log.Write("obs: could not mute after hold to talk yet"); soon.Set(); }
            return;
        }
    }

    // Mutes what was opened here and is not held any more. Whatever OBS did not agree to stays on the list, and false is said.
    // here: only microphones OBS has now, so one that was deleted is not asked for again and again.
    bool MuteLetGo(bool here)
    {
        lock (talkOrder)
        {
            string[] due;
            lock (gate) due = opened.Where(x => x != talking && (!here || inputs.Any(i => J.S(i, "name") == x))).ToArray();
            if (due.Length == 0) return true;
            bool all = true;
            foreach (var x in due)
            {
                try { Call("SetInputMute", J.O("inputName", x, "inputMuted", true)); lock (gate) opened.Remove(x); }
                catch (Exception) { all = false; }
            }
            KeepOpened();
            return all;
        }
    }

    void KeepOpened()
    {
        string[] now;
        lock (gate) now = opened.ToArray();
        try { if (now.Length == 0) File.Delete(talkFile); else File.WriteAllText(talkFile, J.Text(now)); }
        catch (Exception e) { Log.Write("obs: could not keep which microphone is held open: " + e.Message); }
    }

    // The app is closing: Windows allows about two seconds for this.
    void TalkClosing()
    {
        lock (gate) { if (opened.Count == 0) return; talking = ""; }
        var t = new Thread(() => MuteLetGo(false)) { IsBackground = true };
        t.Start(); t.Join(1000);
    }

    // OBS's own faders are cubic: the slider's position cubed is the volume multiplier.
    static int Slider(double mul) { return (int)Math.Round(Math.Pow(Math.Max(0, Math.Min(1, mul)), 1 / 3.0) * 100); }
    static double Mul(double slider) { return Math.Pow(Math.Max(0, Math.Min(100, slider)) / 100, 3); }

    /* ---------- Events ---------- */

    static string FileName(object path) { var p = Convert.ToString(path) ?? ""; try { return Path.GetFileName(p); } catch (ArgumentException) { return ""; } }

    void Alert(string part, string word, string line)
    {
        lock (gate)
        {
            events.Add(J.O("seq", ++seq, "part", part, "word", word, "line", line, "at", Now()));
            while (events.Count > 20) events.RemoveAt(0);
        }
    }

    void OnEvent(string type, object d)
    {
        var state = J.S(d, "outputState").Replace("OBS_WEBSOCKET_OUTPUT_", "");
        lock (gate)
        {
            switch (type)
            {
                case "CurrentProgramSceneChanged": scene = J.S(d, "sceneName"); itemsStale = true; soon.Set(); break;
                case "CurrentPreviewSceneChanged": preview = J.S(d, "sceneName"); break;
                case "SceneItemEnableStateChanged":
                    if (J.S(d, "sceneName") != itemsOf) return;
                    foreach (var i in items.Where(x => J.N(x, "id") == J.N(d, "sceneItemId"))) i["on"] = J.B(d, "sceneItemEnabled");
                    break;
                case "SceneItemCreated": case "SceneItemRemoved": case "SceneItemListReindexed":
                    if (J.S(d, "sceneName") != itemsOf) return;
                    itemsStale = true; soon.Set(); break;
                case "VirtualcamStateChanged": vcamHere = true; vcamOn = J.B(d, "outputActive"); break;
                case "SceneListChanged":
                    scenes = J.A(d, "scenes").OrderByDescending(x => J.N(x, "sceneIndex")).Select(x => J.S(x, "sceneName")).ToList(); break;
                case "SceneNameChanged": case "SceneCreated": case "SceneRemoved": scenesStale = previewStale = itemsStale = true; break;
                case "InputNameChanged":
                    var at = opened.IndexOf(J.S(d, "oldInputName"));
                    if (at >= 0) opened[at] = J.S(d, "inputName");
                    inputsStale = itemsStale = true; break;
                case "InputCreated": case "InputRemoved": inputsStale = itemsStale = true; break;
                case "SourceFilterCreated": case "SourceFilterRemoved": case "SourceFilterNameChanged": inputsStale = true; break;
                case "SourceFilterEnableStateChanged":
                    foreach (var i in inputs.Where(x => J.S(x, "name") == J.S(d, "sourceName") && J.S(x, "noise.name") == J.S(d, "filterName")))
                        i["noise"] = J.O("name", J.S(d, "filterName"), "on", J.B(d, "filterEnabled"));
                    break;
                case "InputAudioMonitorTypeChanged":
                    foreach (var i in inputs.Where(x => J.S(x, "name") == J.S(d, "inputName"))) i["monitor"] = Monitor(J.S(d, "monitorType"));
                    break;
                case "InputMuteStateChanged":
                    foreach (var i in inputs.Where(x => J.S(x, "name") == J.S(d, "inputName"))) i["muted"] = J.B(d, "inputMuted");
                    break;
                case "InputVolumeChanged":
                    foreach (var i in inputs.Where(x => J.S(x, "name") == J.S(d, "inputName")))
                    { i["vol"] = Slider(J.N(d, "inputVolumeMul")); i["db"] = Math.Round(J.N(d, "inputVolumeDb"), 1); }
                    break;
                case "InputVolumeMeters":
                    foreach (var x in J.A(d, "inputs"))
                    {
                        double peak = 0;
                        foreach (var ch in J.A(x, "inputLevelsMul")) peak = Math.Max(peak, J.N(ch, "1"));
                        // On OBS's meter scale: -60 dB at the bottom, 0 dB at the top.
                        var name = J.S(x, "inputName");
                        var level = peak <= 0 ? 0 : Math.Round(Math.Max(0, Math.Min(1, (20 * Math.Log10(peak) + 60) / 60)), 2);
                        double had;
                        if (levels.TryGetValue(name, out had) && had == level) continue;
                        levels[name] = level; levelCount++;
                    }
                    System.Threading.Monitor.PulseAll(gate);
                    return; // levels go out through obsmeters, not here
                case "StudioModeStateChanged": studio = J.B(d, "studioModeEnabled"); previewStale = true; soon.Set(); break;
                case "StreamStateChanged":
                {
                    var was = J.S(stream, "state");
                    stream["active"] = J.B(d, "outputActive");
                    if (state == "STARTED") { stream["state"] = "live"; stream["ms"] = 0; stream["at"] = Now(); Begin("stream", record); Alert("live", "LIVE", "The stream started"); }
                    else if (state == "RECONNECTING") { stream["state"] = "reconnecting"; Alert("drop", "RECONNECTING", "The stream lost its connection. OBS is trying again"); }
                    else if (state == "RECONNECTED") { stream["state"] = "live"; Alert("live", "BACK ON AIR", "The stream reconnected"); }
                    else if (state == "STARTING") stream["state"] = "starting";
                    else if (state == "STOPPING") stream["state"] = "stopping";
                    else if (state == "STOPPED")
                    {
                        stream["state"] = "stopped";
                        if (was == "reconnecting") Alert("drop", "STREAM DROPPED", "The stream ended after losing its connection");
                        else if (was == "starting") Alert("drop", "NOT LIVE", "OBS could not start the stream");
                        else Alert("ended", "STREAM ENDED", "The stream stopped");
                        if (was != "starting") Summary("stream", Ran(stream), "");
                    }
                    break;
                }
                case "RecordStateChanged":
                    record["active"] = J.B(d, "outputActive");
                    if (state == "STARTED") { record["state"] = "recording"; record["paused"] = false; record["ms"] = 0; record["at"] = Now(); Begin("record", stream); Alert("rec", "RECORDING", "Recording started"); }
                    else if (state == "PAUSED") { record["state"] = "paused"; record["paused"] = true; record["ms"] = J.N(record, "ms") + (Now() - (long)J.N(record, "at")); record["at"] = Now(); }
                    else if (state == "RESUMED") { record["state"] = "recording"; record["paused"] = false; record["at"] = Now(); }
                    else if (state == "STARTING") record["state"] = "starting";
                    else if (state == "STOPPING") record["state"] = "stopping";
                    else if (state == "STOPPED") { Summary("record", Ran(record), FileName(J.Get(d, "outputPath"))); record["state"] = "stopped"; record["paused"] = false; Alert("recstop", "RECORDING SAVED", FileName(J.Get(d, "outputPath"))); }
                    break;
                case "ReplayBufferStateChanged":
                    replay["available"] = true; replay["active"] = J.B(d, "outputActive"); break;
                case "ReplayBufferSaved": Alert("replay", "REPLAY SAVED", FileName(J.Get(d, "savedReplayPath"))); break;
                case "ExitStarted": status = "off"; problem = "OBS Studio is closing."; break;
                default: return;
            }
        }
        Refresh();
    }

    /* ---------- Levels: only while a tile shows them ---------- */

    // Held until a level has moved since the last answer (after), or a second.
    public object Levels(long after)
    {
        Interlocked.Exchange(ref metersWantedAt, clock.ElapsedMilliseconds);
        lock (gate)
        {
            if (!metersOn && sock != null && status == "connected") ThreadPool.QueueUserWorkItem(_ => Meter());
            var until = clock.ElapsedMilliseconds + 1000;
            for (long left; levelCount == after && (left = until - clock.ElapsedMilliseconds) > 0;) System.Threading.Monitor.Wait(gate, (int)left);
            return J.O("n", levelCount, "levels", levels.ToDictionary(x => x.Key, x => (object)x.Value));
        }
    }

    void Meter()
    {
        var want = clock.ElapsedMilliseconds - Interlocked.Read(ref metersWantedAt) < 10000;
        var ws = sock;
        if (ws == null || want == metersOn) return;
        lock (gate) { metersOn = want; if (!want) { levels.Clear(); levelCount++; } }
        try { ws.Send(J.O("op", 3, "d", J.O("eventSubscriptions", AllEvents | (want ? Meters : 0)))); }
        catch (Exception) { }
    }

    bool wasShown;
    protected override object Read()
    {
        var s = Load();
        if (Shown != wasShown && (wasShown = !wasShown)) soon.Set(); // came on screen: fresh numbers now, not at the next look
        lock (gate)
        {
            return J.O("status", status, "problem", problem, "host", HostOf(s), "saved", s.Saved, "hasPassword", s.Password != "",
                "version", obsVersion, "scene", scene, "scenes", scenes.ToArray(), "studio", studio, "preview", preview,
                "items", items.Select(x => (object)new Dictionary<string, object>(x)).ToArray(), "itemsOf", itemsOf, "vcam", J.O("available", vcamHere, "active", vcamOn),
                "stream", new Dictionary<string, object>(stream), "record", new Dictionary<string, object>(record), "replay", new Dictionary<string, object>(replay),
                "inputs", inputs.Select(x => (object)new Dictionary<string, object>(x)).ToArray(),
                "marks", marks.Select(x => (object)new Dictionary<string, object>(x)).ToArray(), "last", last, "talking", talking,
                "pause", pause == null ? null : J.O("scene", J.S(pause, "scene"), "from", J.S(pause, "from"), "since", J.N(pause, "since"), "until", J.N(pause, "until"), "muted", J.Get(pause, "muted")),
                "stats", stats, "events", events.ToArray(), "running", status == "connected" || Running());
        }
    }

    // Whether obs64 runs, looked at no more than every 5 seconds, or 30 with no OBS tile on screen (listing processes is not free).
    long runningAt = -60000; bool running;
    bool Running()
    {
        if (clock.ElapsedMilliseconds - runningAt > (Shown ? 5000 : 30000))
        {
            runningAt = clock.ElapsedMilliseconds;
            running = System.Diagnostics.Process.GetProcessesByName("obs64").Length > 0;
        }
        return running;
    }

    /* ---------- Controls ---------- */

    // After a start: waits up to 10 seconds for OBS to report the output running. Back to stopped (it tried and failed),
    // or never starting at all, is told; still connecting after that is left to the events.
    void Started(Dictionary<string, object> output, string why)
    {
        var tried = false;
        for (int i = 0; i < 66; i++)
        {
            string st;
            lock (gate) st = J.S(output, "state");
            if (st == "live" || st == "recording" || st == "paused" || st == "reconnecting") return;
            if (st == "starting") tried = true;
            else if (st == "stopped" && tried) break;
            Thread.Sleep(150);
        }
        lock (gate) if (J.S(output, "state") == "starting") return;
        throw new InvalidOperationException(why);
    }

    static string Pick(string to, string toggle, string start, string stop)
    {
        return to == "start" ? start : to == "stop" ? stop : toggle;
    }

    public override object Do(string action, object a)
    {
        var to = J.S(a, "to");
        switch (action)
        {
            case "connect":
            {
                var old = Load();
                var host = J.S(a, "host").Trim();
                if (host == "") host = "localhost:4455";
                Address(host); // refuses anything that is not an address
                var password = J.Get(a, "password") == null || (J.S(a, "password") == "" && !J.B(a, "clearPassword")) ? old.Password : J.S(a, "password");
                Store.SetSecret("obs", J.Text(J.O("host", host, "password", password)));
                var ws = sock;
                if (ws != null) ws.Abort();
                Set("connecting", "");
                kick.Set();
                // Wait a moment for the answer, so the editor can say how it went.
                for (int i = 0; i < 40 && (status == "connecting"); i++) Thread.Sleep(150);
                return J.O("status", status, "problem", problem);
            }
            case "forget":
            {
                Store.SetSecret("obs", "");
                var ws = sock;
                if (ws != null) ws.Abort();
                Set("setup", "");
                return null;
            }
            case "scene":
            {
                var name = J.S(a, "name");
                if (!scenes.Contains(name)) throw new ArgumentException("That scene is not in OBS.");
                Call("SetCurrentProgramScene", J.O("sceneName", name));
                lock (gate) scene = name;
                break;
            }
            // Shows or hides one source, in the scene the panel was showing when it was tapped.
            case "item":
            {
                var of = J.S(a, "scene");
                if (!scenes.Contains(of)) throw new ArgumentException("That scene is not in OBS.");
                Call("SetSceneItemEnabled", J.O("sceneName", of, "sceneItemId", (int)J.N(a, "id"), "sceneItemEnabled", J.B(a, "on")));
                lock (gate) if (itemsOf == of) foreach (var i in items.Where(x => J.N(x, "id") == J.N(a, "id"))) i["on"] = J.B(a, "on");
                break;
            }
            case "preview":
            {
                var name = J.S(a, "name");
                if (!scenes.Contains(name)) throw new ArgumentException("That scene is not in OBS.");
                Call("SetCurrentPreviewScene", J.O("sceneName", name));
                lock (gate) preview = name;
                break;
            }
            case "transition": Call("TriggerStudioModeTransition", null); break;
            case "virtualcam": Call(Pick(to, "ToggleVirtualCam", "StartVirtualCam", "StopVirtualCam"), null); break;
            // A small still of a scene, as a data: address. Asked for only by a tile that shows one.
            case "shot":
            {
                var name = J.S(a, "name");
                if (name == "") lock (gate) name = scene;
                if (!scenes.Contains(name)) throw new ArgumentException("That scene is not in OBS.");
                return J.S(Call("GetSourceScreenshot", J.O("sourceName", name, "imageFormat", "jpg", "imageWidth", 320, "imageHeight", 180, "imageCompressionQuality", 60)), "imageData");
            }
            case "monitor":
            {
                var type = to == "none" ? "OBS_MONITORING_TYPE_NONE" : to == "only" ? "OBS_MONITORING_TYPE_MONITOR_ONLY" : "OBS_MONITORING_TYPE_MONITOR_AND_OUTPUT";
                Call("SetInputAudioMonitorType", J.O("inputName", J.S(a, "input"), "monitorType", type));
                lock (gate) foreach (var i in inputs.Where(x => J.S(x, "name") == J.S(a, "input"))) i["monitor"] = Monitor(type);
                break;
            }
            case "noise":
                Call("SetSourceFilterEnabled", J.O("sourceName", J.S(a, "input"), "filterName", J.S(a, "filter"), "filterEnabled", J.B(a, "on")));
                break; // OBS's own event says when it has changed
            case "stream":
                Call(Pick(to, "ToggleStream", "StartStream", "StopStream"), null);
                // OBS says yes at once, then may fail to connect (no stream key, server down) with only a dialog on the PC.
                if (to == "start") Started(stream, "OBS could not go live. Check the stream settings in OBS (Settings, Stream) and its message on your PC.");
                break;
            case "record":
                Call(to == "pause" ? "PauseRecord" : to == "resume" ? "ResumeRecord" : to == "togglePause" ? "ToggleRecordPause" : Pick(to, "ToggleRecord", "StartRecord", "StopRecord"), null);
                if (to == "start") Started(record, "OBS could not start recording. Check OBS's message on your PC.");
                break;
            case "replay":
                if (to == "save") Call("SaveReplayBuffer", null);
                else { Call(Pick(to, "ToggleReplayBuffer", "StartReplayBuffer", "StopReplayBuffer"), null); }
                break;
            case "mute":
            {
                var name = J.S(a, "input");
                if (J.Get(a, "muted") is bool) Call("SetInputMute", J.O("inputName", name, "inputMuted", J.B(a, "muted")));
                else Call("ToggleInputMute", J.O("inputName", name));
                break;
            }
            case "volume":
            {
                var name = J.S(a, "input");
                var v = Math.Max(0, Math.Min(100, J.N(a, "value")));
                Call("SetInputVolume", J.O("inputName", name, "inputVolumeMul", Mul(v)));
                lock (gate) foreach (var i in inputs.Where(x => J.S(x, "name") == name)) i["vol"] = (int)Math.Round(v);
                break;
            }
            // Marks this moment: how far in the stream and the recording are, asked of OBS now rather than counted here. A
            // recording in OBS's Hybrid MP4 also gets a chapter; other kinds refuse it, which is not worth a word.
            case "mark":
            {
                var st = Call("GetStreamStatus", null);
                var rec = Call("GetRecordStatus", null);
                bool live = J.B(st, "outputActive"), taping = J.B(rec, "outputActive");
                if (!live && !taping) throw new InvalidOperationException("Nothing is running to mark: start the stream or a recording first.");
                var chapter = taping && Try("CreateRecordChapter", J.O()) != null;
                Dictionary<string, object> m;
                lock (gate)
                {
                    m = J.O("n", ++markCount, "at", Now(), "stream", live ? J.N(st, "outputDuration") : -1, "record", taping ? J.N(rec, "outputDuration") : -1, "chapter", chapter, "word", "");
                    marks.Add(m);
                    while (marks.Count > 100) marks.RemoveAt(0);
                }
                Refresh();
                return new Dictionary<string, object>(m);
            }
            case "markWord":
            {
                var word = J.S(a, "word").Trim();
                if (word.Length > 60) word = word.Substring(0, 60);
                lock (gate) foreach (var m in marks.Concat(last == null ? new Dictionary<string, object>[0] : J.A(last, "marks").OfType<Dictionary<string, object>>()).Where(x => J.N(x, "n") == J.N(a, "n"))) m["word"] = word;
                break;
            }
            case "unmark": lock (gate) marks.RemoveAll(x => J.N(x, "n") == J.N(a, "n")); break;
            case "break": { var said = Break(a); Refresh(); return said; }
            case "back": Back(); break;
            case "talk": Talk(J.S(a, "input"), J.B(a, "on"), J.S(a, "press")); break;
            case "refresh": scenesStale = inputsStale = true; kick.Set(); break;
            default: return base.Do(action, a);
        }
        Refresh();
        return null;
    }
}

class ObsAuth : Exception { public ObsAuth(string m) : base(m) { } }

// The audio levels of OBS's sources, only while a mixer on screen asks for them. They are an answer to a question, not part
// of the state, so a moving level never makes the panel fetch and draw everything again (widget\scripts\obs.js obsLevels).
class ObsMetersService : Service
{
    public ObsMetersService() : base("obsmeters", 60000) { }
    protected override object Read() { return null; }
    public override bool OnlyAsks(string action) { return action == "levels"; }
    public override object Do(string action, object a)
    {
        Service obs;
        if (action != "levels") return base.Do(action, a);
        return Program.Services.TryGetValue("obs", out obs) ? ((ObsService)obs).Levels((long)J.N(a, "after")) : null;
    }
}
