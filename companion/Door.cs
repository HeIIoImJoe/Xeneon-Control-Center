using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.IO;
using System.Linq;
using System.Net;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;

// ---------- go2rtc: turns Tapo's own video connection into one the camera code can play ----------

static class Go2Rtc
{
    const int ApiPort = 47822, RtspPort = 47823;
    static readonly string exe = Path.Combine(AppDomain.CurrentDomain.BaseDirectory, @"go2rtc\go2rtc_windows_amd64.exe");
    static readonly string pass = Guid.NewGuid().ToString("N"); // new for every run, known only to the companion
    static readonly object gate = new object();
    static Process process;
    static string running = "";
    public static volatile string Problem = "";
    public static DateTime SeenAt; // last picture from the doorbell
    public static volatile bool Ready; // the doorbell is awake and go2rtc is up

    public static string Address { get { return "rtsp://cc:" + pass + "@127.0.0.1:" + RtspPort + "/doorbell"; } }

    // subtype=1 is the standard-definition stream: on the D235 the HD one delivers no picture this way.
    // Only what is needed, only for this PC. Secrets are handed over out of sight of the file and the command line.
    const string config =
        "app:\n  modules: [api, http, rtsp, tapo]\n" +
        "api:\n  listen: \"127.0.0.1:47822\"\n  username: cc\n  password: ${CC_PASS}\n  local_auth: true\n  allow_paths: [/api/streams]\n" +
        "rtsp:\n  listen: \"127.0.0.1:47823\"\n  username: cc\n  password: ${CC_PASS}\n" +
        "log:\n  format: text\n" +
        "streams:\n  doorbell: tapo://admin:${CC_TAPO}@${CC_IP}?subtype=1\n";

    public static void Ensure(string ip, string hash)
    {
        lock (gate)
        {
            if (process != null && !process.HasExited && running == ip + hash) return;
            if (!File.Exists(exe)) throw new InvalidOperationException("The go2rtc folder is missing.");
            // Only this one: the secure camera relay runs its own copy.
            if (process != null) try { if (!process.HasExited) { process.Kill(); process.WaitForExit(3000); } } catch (Exception) { }
            var file = Path.Combine(Store.Dir, "go2rtc.yaml");
            File.WriteAllText(file, config);
            var info = new ProcessStartInfo(exe, "-c \"" + file + "\"") { UseShellExecute = false, CreateNoWindow = true, RedirectStandardOutput = true, RedirectStandardError = true };
            info.EnvironmentVariables["CC_PASS"] = pass;
            info.EnvironmentVariables["CC_TAPO"] = hash;
            info.EnvironmentVariables["CC_IP"] = ip;
            process = Process.Start(info);
            DataReceivedEventHandler read = (s, e) =>
            {
                if (e.Data != null && (e.Data.Contains(" WRN ") || e.Data.Contains(" ERR ") || e.Data.Contains(" FTL ")))
                    Log.Write("go2rtc: " + e.Data.Replace(hash, "***").Replace(pass, "***"));
            };
            process.OutputDataReceived += read;
            process.ErrorDataReceived += read;
            process.BeginOutputReadLine();
            process.BeginErrorReadLine();
            running = ip + hash;
            Thread.Sleep(700);
        }
    }

    static string Between(string text, string from)
    {
        int i = text.IndexOf(from + "=\"", StringComparison.OrdinalIgnoreCase);
        if (i < 0) return "";
        i += from.Length + 2;
        return text.Substring(i, text.IndexOf('"', i) - i);
    }

    static string Md5(string text)
    {
        using (var md5 = System.Security.Cryptography.MD5.Create()) return BitConverter.ToString(md5.ComputeHash(Encoding.UTF8.GetBytes(text))).Replace("-", "").ToLowerInvariant();
    }

    static string Headers(Stream s)
    {
        var text = new StringBuilder();
        for (int b; (b = s.ReadByte()) >= 0 && text.Length < 8000;) { text.Append((char)b); if (text.ToString().EndsWith("\r\n\r\n")) break; }
        return text.ToString();
    }

    // One sign-in, exactly as the Tapo app does it on the home network: user "admin" and the scrambled account password.
    // pick receives the kind of scrambling the doorbell wants and returns that form. Returns the reply's first line.
    public static string SignIn(string ip, Func<string, string> pick)
    {
        using (var client = new System.Net.Sockets.TcpClient())
        {
            client.ReceiveTimeout = client.SendTimeout = 8000;
            client.Connect(ip, 8800);
            var s = client.GetStream();
            var request = "POST /stream HTTP/1.1\r\nHost: " + ip + ":8800\r\nUser-Agent: Go-http-client/1.1\r\nContent-Length: 0\r\nContent-Type: multipart/mixed; boundary=--client-stream-boundary--\r\n";
            var bytes = Encoding.ASCII.GetBytes(request + "\r\n");
            s.Write(bytes, 0, bytes.Length);
            var ask = Headers(s);
            if (!ask.Contains("401")) return "Unexpected reply: " + ask.Split('\r')[0];
            string realm = Between(ask, "realm"), nonce = Between(ask, "nonce"), qop = Between(ask, "qop"), opaque = Between(ask, "opaque"), type = Between(ask, "encrypt_type");
            var cnonce = Guid.NewGuid().ToString("N");
            var answer = Md5(Md5("admin:" + realm + ":" + pick(type)) + ":" + nonce + ":00000001:" + cnonce + ":" + qop + ":" + Md5("POST:/stream"));
            request += "Authorization: Digest username=\"admin\", realm=\"" + realm + "\", nonce=\"" + nonce + "\", uri=\"/stream\", qop=" + qop + ", nc=00000001, cnonce=\"" + cnonce +
                "\", response=\"" + answer + "\"" + (opaque == "" ? "" : ", opaque=\"" + opaque + "\", algorithm=MD5") + "\r\n\r\n";
            bytes = Encoding.ASCII.GetBytes(request);
            s.Write(bytes, 0, bytes.Length);
            var reply = Headers(s).Split('\r')[0];
            Log.Write("doorbell sign-in (type " + type + "): " + reply);
            return reply;
        }
    }

    public static void Stop()
    {
        lock (gate)
        {
            foreach (var p in Process.GetProcessesByName("go2rtc_windows_amd64"))
                using (p) try { if (string.Equals(p.MainModule.FileName, exe, StringComparison.OrdinalIgnoreCase)) { p.Kill(); p.WaitForExit(3000); } } catch (Exception) { }
            process = null;
        }
    }

    // Plays a sound source through the doorbell's speaker.
    public static void Play(string source)
    {
        Web.Send("POST", "http://127.0.0.1:" + ApiPort + "/api/streams?dst=doorbell&src=" + Uri.EscapeDataString(source), null, "application/json",
            "Basic " + Convert.ToBase64String(Encoding.ASCII.GetBytes("cc:" + pass)), 15000);
    }
}

// ---------- Secure camera streams (rtsps), such as Bambu Lab printers: go2rtc turns them into plain RTSP for VLC, on this PC only ----------

static class SecureRelay
{
    // Ports in use: 47820 panel, 47822-3 doorbell relay, 47824 clip browser, 47825 speed browser, 47826 Studio browser,
    // 47827 food browser, 47828-9 this relay. Keep them apart: a clash stops the hidden browsers starting.
    const int ApiPort = 47828, RtspPort = 47829;
    static readonly string exe = Path.Combine(AppDomain.CurrentDomain.BaseDirectory, @"go2rtc\go2rtc_windows_amd64.exe");
    static readonly string pass = Guid.NewGuid().ToString("N");
    static readonly object gate = new object();
    static Process process;
    static string running = "";

    static readonly Dictionary<string, string> streams = new Dictionary<string, string>();

    // Relays one secure address and returns the plain one for VLC. The relay restarts only when a stream is new or moved.
    public static string Use(string id, string url)
    {
        var name = id.Replace(":", "_");
        lock (gate)
        {
            string had;
            if (!streams.TryGetValue(name, out had) || had != url) { streams[name] = url; Ensure(); }
            else if (process == null || process.HasExited) Ensure();
        }
        return "rtsp://cc:" + pass + "@127.0.0.1:" + RtspPort + "/" + name;
    }

    static void Ensure()
    {
        lock (gate)
        {
            var key = string.Join("|", streams.OrderBy(s => s.Key).Select(s => s.Key + "=" + s.Value));
            if (process != null && !process.HasExited && running == key) return;
            if (!File.Exists(exe)) throw new InvalidOperationException("The go2rtc folder is missing.");
            if (process != null) try { if (!process.HasExited) { process.Kill(); process.WaitForExit(3000); } } catch (Exception) { }
            var config = new StringBuilder(
                "app:\n  modules: [api, rtsp]\n" +
                "api:\n  listen: \"127.0.0.1:" + ApiPort + "\"\n  username: cc\n  password: ${CC_PASS}\n  local_auth: true\n  allow_paths: [/api/streams]\n" +
                "rtsp:\n  listen: \"127.0.0.1:" + RtspPort + "\"\n  username: cc\n  password: ${CC_PASS}\n" +
                "log:\n  format: text\n" +
                "streams:\n");
            var info = new ProcessStartInfo(exe) { UseShellExecute = false, CreateNoWindow = true, RedirectStandardOutput = true, RedirectStandardError = true };
            int n = 0;
            foreach (var s in streams)
            {
                // Addresses hold access codes, so they go in by environment, never into the file.
                config.Append("  " + s.Key + ": ${CC_S" + n + "}\n");
                // Printers take a while to start their camera; go2rtc's usual 5 seconds is not enough.
                info.EnvironmentVariables["CC_S" + n] = s.Value + "#timeout=30";
                n++;
            }
            var file = Path.Combine(Store.Dir, "go2rtc-cameras.yaml");
            File.WriteAllText(file, config.ToString());
            info.Arguments = "-c \"" + file + "\"";
            info.EnvironmentVariables["CC_PASS"] = pass;
            process = Process.Start(info);
            DataReceivedEventHandler read = (sender, e) =>
            {
                if (e.Data == null || !(e.Data.Contains(" WRN ") || e.Data.Contains(" ERR ") || e.Data.Contains(" FTL "))) return;
                // Some cameras probe with methods go2rtc does not take; that is harmless and very frequent.
                if (e.Data.Contains("unsupported method")) return;
                var line = e.Data.Replace(pass, "***");
                foreach (var url in streams.Values) line = line.Replace(url, "(camera)");
                Log.Write("camera relay: " + line);
            };
            process.OutputDataReceived += read;
            process.ErrorDataReceived += read;
            process.BeginOutputReadLine();
            process.BeginErrorReadLine();
            running = key;
            Thread.Sleep(700);
        }
    }
}

// ---------- Talking back: your microphone as a live phone-quality stream that only go2rtc can fetch ----------

static class Talk
{
    [StructLayout(LayoutKind.Sequential, Pack = 2)]
    struct Format { public short Tag, Channels; public int Rate, Bytes; public short Align, Bits, Extra; }
    [StructLayout(LayoutKind.Sequential)]
    struct Header { public IntPtr Data; public int Length, Recorded; public IntPtr User; public int Flags, Loops; public IntPtr Next, Reserved; }

    [DllImport("winmm.dll")] static extern int waveInOpen(out IntPtr h, int device, ref Format format, IntPtr callback, IntPtr instance, int flags);
    [DllImport("winmm.dll")] static extern int waveInPrepareHeader(IntPtr h, IntPtr header, int size);
    [DllImport("winmm.dll")] static extern int waveInUnprepareHeader(IntPtr h, IntPtr header, int size);
    [DllImport("winmm.dll")] static extern int waveInAddBuffer(IntPtr h, IntPtr header, int size);
    [DllImport("winmm.dll")] static extern int waveInStart(IntPtr h);
    [DllImport("winmm.dll")] static extern int waveInReset(IntPtr h);
    [DllImport("winmm.dll")] static extern int waveInClose(IntPtr h);

    static volatile string code = "";

    public static string Begin()
    {
        code = Guid.NewGuid().ToString("N");
        return "http://localhost:" + Server.Port + "/talk/" + code;
    }

    public static void End() { code = ""; }

    public static void Serve(HttpListenerContext c, string asked)
    {
        if (code == "" || asked != code) { c.Response.StatusCode = 404; return; }
        c.Response.ContentType = "audio/wav";
        c.Response.SendChunked = true;
        c.Response.KeepAlive = false;
        var output = c.Response.OutputStream;
        var head = new List<byte>();
        head.AddRange(Encoding.ASCII.GetBytes("RIFF")); head.AddRange(new byte[] { 255, 255, 255, 255 }); head.AddRange(Encoding.ASCII.GetBytes("WAVEfmt "));
        head.AddRange(new byte[] { 18, 0, 0, 0, 6, 0, 1, 0, 0x40, 0x1F, 0, 0, 0x40, 0x1F, 0, 0, 1, 0, 8, 0, 0, 0 }); // A-law, 8 kHz, one channel
        head.AddRange(Encoding.ASCII.GetBytes("data")); head.AddRange(new byte[] { 255, 255, 255, 255 });
        output.Write(head.ToArray(), 0, head.Count);

        const int size = 640, count = 6; // 40 ms each
        int headerSize = Marshal.SizeOf(typeof(Header)), flags = (int)Marshal.OffsetOf(typeof(Header), "Flags"), recorded = (int)Marshal.OffsetOf(typeof(Header), "Recorded");
        var format = new Format { Tag = 1, Channels = 1, Rate = 8000, Bytes = 16000, Align = 2, Bits = 16 };
        IntPtr mic;
        using (var signal = new AutoResetEvent(false))
        {
            if (waveInOpen(out mic, -1, ref format, signal.SafeWaitHandle.DangerousGetHandle(), IntPtr.Zero, 0x50000) != 0) { Log.Write("talk: no microphone"); return; }
            var headers = new IntPtr[count];
            try
            {
                for (int i = 0; i < count; i++)
                {
                    headers[i] = Marshal.AllocHGlobal(headerSize);
                    Marshal.StructureToPtr(new Header { Data = Marshal.AllocHGlobal(size), Length = size }, headers[i], false);
                    waveInPrepareHeader(mic, headers[i], headerSize);
                    waveInAddBuffer(mic, headers[i], headerSize);
                }
                waveInStart(mic);
                var samples = new short[size / 2];
                var sound = new byte[size / 2];
                var until = DateTime.UtcNow.AddMinutes(3);
                for (int next = 0; asked == code && DateTime.UtcNow < until;)
                {
                    if ((Marshal.ReadInt32(headers[next], flags) & 1) == 0) { signal.WaitOne(200); continue; }
                    int got = Marshal.ReadInt32(headers[next], recorded) / 2;
                    Marshal.Copy(Marshal.ReadIntPtr(headers[next]), samples, 0, got);
                    for (int i = 0; i < got; i++) sound[i] = ALaw(samples[i]);
                    output.Write(sound, 0, got);
                    output.Flush();
                    waveInAddBuffer(mic, headers[next], headerSize);
                    next = (next + 1) % count;
                }
            }
            finally
            {
                waveInReset(mic);
                foreach (var h in headers.Where(h => h != IntPtr.Zero))
                {
                    waveInUnprepareHeader(mic, h, headerSize);
                    Marshal.FreeHGlobal(Marshal.ReadIntPtr(h));
                    Marshal.FreeHGlobal(h);
                }
                waveInClose(mic);
            }
        }
    }

    static byte ALaw(short sample)
    {
        int s = sample, sign = 0x80;
        if (s < 0) { s = -s - 1; sign = 0; }
        if (s > 32635) s = 32635;
        int value;
        if (s >= 256)
        {
            int exponent = 7;
            for (int mask = 0x4000; (s & mask) == 0 && exponent > 1; mask >>= 1) exponent--;
            value = exponent << 4 | (s >> (exponent + 3) & 15);
        }
        else value = s >> 4;
        return (byte)((value | sign) ^ 0x55);
    }
}
