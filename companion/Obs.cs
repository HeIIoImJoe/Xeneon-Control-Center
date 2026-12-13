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
// stats are asked for every 2 seconds. The password is kept with the other sign-ins (DPAPI), never in config.json.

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

    // Levels, read by the obsmeters service
    readonly Dictionary<string, double> levels = new Dictionary<string, double>();
    long metersWantedAt = -60000;
    bool metersOn;
    volatile bool inputsStale, scenesStale;

    // For dropped frames and bitrate: samples from the last few seconds
    readonly Queue<double[]> samples = new Queue<double[]>();

    static readonly System.Diagnostics.Stopwatch clock = System.Diagnostics.Stopwatch.StartNew();
    static long Now() { return (long)(DateTime.UtcNow - new DateTime(1970, 1, 1)).TotalMilliseconds; }

    public ObsService() : base("obs", 500)
    {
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
        lock (gate) { levels.Clear(); metersOn = false; samples.Clear(); }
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
        lock (gate) { obsVersion = ""; events.RemoveAll(x => true); }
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
            obsVersion = J.S(Try("GetVersion", null), "obsVersion");
            ReadScenes();
            ReadInputs();
            ReadOutputs(true);
            studio = J.B(Try("GetStudioModeEnabled", null), "studioModeEnabled");
            int turn = 0;
            while (sock == ws && ws.Open)
            {
                ReadStats();
                if (scenesStale) ReadScenes();
                if (inputsStale) ReadInputs();
                // Durations drift from the panel's own count over time: ask again now and then.
                if (++turn % 5 == 0) ReadOutputs(false);
                Meter();
                Refresh();
                Thread.Sleep(2000);
            }
        }
        catch (Exception e)
        {
            if (sock == ws) { Log.Write("obs poll: " + e.Message); ws.Abort(); }
        }
    }

    void ReadScenes()
    {
        scenesStale = false;
        var r = Try("GetSceneList", null);
        if (r == null) return;
        var list = J.A(r, "scenes").OrderByDescending(x => J.N(x, "sceneIndex")).Select(x => J.S(x, "sceneName")).ToList(); // top of OBS's list first
        lock (gate) { scenes = list; scene = J.S(r, "currentProgramSceneName"); }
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
                "vol", Slider(J.N(vol, "inputVolumeMul")), "db", Math.Round(J.N(vol, "inputVolumeDb"), 1)));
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
        }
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
                case "CurrentProgramSceneChanged": scene = J.S(d, "sceneName"); break;
                case "SceneListChanged":
                    scenes = J.A(d, "scenes").OrderByDescending(x => J.N(x, "sceneIndex")).Select(x => J.S(x, "sceneName")).ToList(); break;
                case "SceneNameChanged": case "SceneCreated": case "SceneRemoved": scenesStale = true; break;
                case "InputCreated": case "InputRemoved": case "InputNameChanged": inputsStale = true; break;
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
                        levels[J.S(x, "inputName")] = peak <= 0 ? 0 : Math.Max(0, Math.Min(1, (20 * Math.Log10(peak) + 60) / 60));
                    }
                    return; // levels go out through obsmeters, not here
                case "StudioModeStateChanged": studio = J.B(d, "studioModeEnabled"); break;
                case "StreamStateChanged":
                {
                    var was = J.S(stream, "state");
                    stream["active"] = J.B(d, "outputActive");
                    if (state == "STARTED") { stream["state"] = "live"; stream["ms"] = 0; stream["at"] = Now(); Alert("live", "LIVE", "The stream started"); }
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
                    }
                    break;
                }
                case "RecordStateChanged":
                    record["active"] = J.B(d, "outputActive");
                    if (state == "STARTED") { record["state"] = "recording"; record["paused"] = false; record["ms"] = 0; record["at"] = Now(); Alert("rec", "RECORDING", "Recording started"); }
                    else if (state == "PAUSED") { record["state"] = "paused"; record["paused"] = true; record["ms"] = J.N(record, "ms") + (Now() - (long)J.N(record, "at")); record["at"] = Now(); }
                    else if (state == "RESUMED") { record["state"] = "recording"; record["paused"] = false; record["at"] = Now(); }
                    else if (state == "STARTING") record["state"] = "starting";
                    else if (state == "STOPPING") record["state"] = "stopping";
                    else if (state == "STOPPED") { record["state"] = "stopped"; record["paused"] = false; Alert("recstop", "RECORDING SAVED", FileName(J.Get(d, "outputPath"))); }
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

    public object Levels()
    {
        Interlocked.Exchange(ref metersWantedAt, clock.ElapsedMilliseconds);
        lock (gate)
        {
            if (!metersOn && sock != null && status == "connected") ThreadPool.QueueUserWorkItem(_ => Meter());
            return levels.ToDictionary(x => x.Key, x => (object)Math.Round(x.Value, 2));
        }
    }

    void Meter()
    {
        var want = clock.ElapsedMilliseconds - Interlocked.Read(ref metersWantedAt) < 10000;
        var ws = sock;
        if (ws == null || want == metersOn) return;
        lock (gate) { metersOn = want; if (!want) levels.Clear(); }
        try { ws.Send(J.O("op", 3, "d", J.O("eventSubscriptions", AllEvents | (want ? Meters : 0)))); }
        catch (Exception) { }
    }

    protected override object Read()
    {
        var s = Load();
        lock (gate)
        {
            return J.O("status", status, "problem", problem, "host", HostOf(s), "saved", s.Saved, "hasPassword", s.Password != "",
                "version", obsVersion, "scene", scene, "scenes", scenes.ToArray(), "studio", studio,
                "stream", new Dictionary<string, object>(stream), "record", new Dictionary<string, object>(record), "replay", new Dictionary<string, object>(replay),
                "inputs", inputs.Select(x => (object)new Dictionary<string, object>(x)).ToArray(),
                "stats", stats, "events", events.ToArray(), "running", status == "connected" || Running());
        }
    }

    // Whether obs64 runs, looked at no more than every 5 seconds (listing processes is not free).
    long runningAt = -60000; bool running;
    bool Running()
    {
        if (clock.ElapsedMilliseconds - runningAt > 5000)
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
            case "refresh": scenesStale = inputsStale = true; kick.Set(); break;
            default: return base.Do(action, a);
        }
        Refresh();
        return null;
    }
}

class ObsAuth : Exception { public ObsAuth(string m) : base(m) { } }

// The audio levels of OBS's sources, about 7 times a second, only while a tile on screen shows them.
class ObsMetersService : Service
{
    public ObsMetersService() : base("obsmeters", 150) { }
    protected override object Read()
    {
        Service obs;
        return Program.Services.TryGetValue("obs", out obs) ? ((ObsService)obs).Levels() : null;
    }
}
