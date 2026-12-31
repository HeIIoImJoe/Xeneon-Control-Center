using System;
using System.Collections.Generic;
using System.IO;
using System.Linq;
using System.Net;
using System.Net.Sockets;
using System.Security.Cryptography;
using System.Text;
using System.Text.RegularExpressions;
using System.Threading;
using System.Xml;
using System.Xml.Linq;

// ---------- CCTV recorder (Annke, Hikvision and others made by them): asking it things, and passing on its video ----------
// Read only: nothing here changes a setting, a user or a recording on the recorder.

class CctvLogin
{
    public string Host = "", User = "", Pass = "";
    public int Http = 80, Rtsp = 554;
}

// The recorder turned the sign-in down. Nothing asks it again until somebody signs in again: recorders lock an account after a few tries.
class CctvRefused : Exception { public CctvRefused(string why) : base(why) { } }

static class CctvBox
{
    public static volatile string Refused = "";
    public const string RefusedText = "The recorder did not accept the sign-in. Sign in again under Connections, Cameras.";

    public static string Md5(string text)
    {
        using (var md5 = MD5.Create()) return BitConverter.ToString(md5.ComputeHash(Encoding.UTF8.GetBytes(text))).Replace("-", "").ToLowerInvariant();
    }

    // Scrambled sign-in (digest) only: the password itself never crosses the network.
    public static string Ask(CctvLogin l, string method, string path, string body = null, int timeout = 8000)
    {
        if (Refused != "") throw new CctvRefused(Refused);
        var root = new Uri("http://" + l.Host + ":" + l.Http + "/");
        var r = (HttpWebRequest)WebRequest.Create(new Uri(root, path));
        r.Method = method; r.Timeout = r.ReadWriteTimeout = timeout;
        r.Proxy = null; r.AllowAutoRedirect = false; r.UserAgent = "TileDock"; r.PreAuthenticate = true;
        r.Credentials = new CredentialCache { { root, "Digest", new NetworkCredential(l.User, l.Pass) } };
        try
        {
            if (body != null)
            {
                var data = Encoding.UTF8.GetBytes(body);
                r.ContentType = "application/xml"; r.ContentLength = data.Length;
                using (var s = r.GetRequestStream()) s.Write(data, 0, data.Length);
            }
            using (var res = r.GetResponse())
            using (var reader = new StreamReader(res.GetResponseStream(), Encoding.UTF8)) return reader.ReadToEnd();
        }
        catch (WebException e)
        {
            var res = e.Response as HttpWebResponse;
            if (res == null) throw new InvalidOperationException("The recorder did not answer. Is it on, and is its address still the same?");
            using (res)
            using (var reader = new StreamReader(res.GetResponseStream(), Encoding.UTF8))
            {
                var text = reader.ReadToEnd();
                if (res.StatusCode == HttpStatusCode.Unauthorized)
                {
                    var locked = Regex.IsMatch(text, @"<lockStatus>\s*lock", RegexOptions.IgnoreCase);
                    Refused = locked ? "The recorder has locked this sign-in for a while after wrong tries. Wait half an hour, then sign in again." : RefusedText;
                    throw new CctvRefused(Refused);
                }
                throw new HttpFail((int)res.StatusCode, "from the recorder");
            }
        }
    }

    // Its replies, with the XML namespaces ignored: they differ between makes.
    public static XElement Xml(string text)
    {
        using (var r = XmlReader.Create(new StringReader(text.Trim()), new XmlReaderSettings { DtdProcessing = DtdProcessing.Prohibit, XmlResolver = null })) return XElement.Load(r);
    }
    public static IEnumerable<XElement> All(XElement x, string name) { return x.Descendants().Where(e => e.Name.LocalName == name); }
    public static string One(XElement x, string name) { var f = All(x, name).FirstOrDefault(); return f == null ? "" : f.Value.Trim(); }

    // The recorder writes its own wall clock with a Z that does not mean UTC. Times here are that clock, never this PC's.
    public static DateTime Time(string text) { return DateTime.ParseExact(text.Trim().Substring(0, 19), "yyyy-MM-ddTHH:mm:ss", System.Globalization.CultureInfo.InvariantCulture); }
    public static string Stamp(DateTime t) { return t.ToString("yyyy-MM-ddTHH:mm:ss", System.Globalization.CultureInfo.InvariantCulture) + "Z"; }
    public static string Compact(DateTime t) { return t.ToString("yyyyMMddTHHmmss", System.Globalization.CultureInfo.InvariantCulture) + "Z"; }

    static string Field(string header, string name)
    {
        var m = Regex.Match(header, @"(?:^|[\s,])" + name + @"=(?:""([^""]*)""|([^,\s]+))", RegexOptions.IgnoreCase);
        return m.Success ? m.Groups[1].Value + m.Groups[2].Value : "";
    }

    // The answer to a digest question, for the video connection (the web one is .NET's own).
    public static string Digest(CctvLogin l, string header, string method, string uri, string cnonce)
    {
        string realm = Field(header, "realm"), nonce = Field(header, "nonce"), opaque = Field(header, "opaque");
        bool qop = Field(header, "qop").Split(',').Any(q => q.Trim() == "auth");
        string a = Md5(l.User + ":" + realm + ":" + l.Pass), b = Md5(method + ":" + uri);
        var answer = Md5(a + ":" + nonce + ":" + (qop ? "00000001:" + cnonce + ":auth:" : "") + b);
        return "Digest username=\"" + l.User + "\", realm=\"" + realm + "\", nonce=\"" + nonce + "\", uri=\"" + uri + "\", response=\"" + answer + "\"" +
            (qop ? ", qop=auth, nc=00000001, cnonce=\"" + cnonce + "\"" : "") + (opaque == "" ? "" : ", opaque=\"" + opaque + "\"");
    }
}

// One picture stream from the recorder: a camera now, or its recording from a moment on.
class CctvFeed
{
    public int Track;                 // 102: camera 1, small picture; 101: its large one, and its recording
    public bool Play;                 // a recording
    public DateTime From, To;         // of a recording, on the recorder's clock
    public double Speed = 1;
    public volatile bool Finished;    // the recorder says that was all
    public volatile string Problem = "";
    long reached;                     // milliseconds of recording passed on so far
    public DateTime At { get { return From.AddMilliseconds(Interlocked.Read(ref reached)); } }
    public void Reach(long ms) { if (ms > Interlocked.Read(ref reached)) Interlocked.Exchange(ref reached, ms); }
    public long LastPacket = DateTime.UtcNow.Ticks;
    // What to say when no picture could be made of it for a while.
    public string Blank()
    {
        return (DateTime.UtcNow.Ticks - Interlocked.Read(ref LastPacket)) / 1e7 < 5 ? "Video is arriving from the recorder, but it cannot be shown. Trying again." : "The recorder is not sending a picture from this camera. Trying again.";
    }
    public string Url(CctvLogin l)
    {
        var root = "rtsp://" + l.Host + ":" + l.Rtsp + "/Streaming/";
        return Play ? root + "tracks/" + Track + "/?starttime=" + CctvBox.Compact(At) + "&endtime=" + CctvBox.Compact(To) : root + "Channels/" + Track;
    }
}

// VLC and ffmpeg fetch the video from here, on this PC only, and this signs in to the recorder for them. So the password never
// reaches them, their logs or an address, a refusal stops every further try, and a recording can be played faster: the recorder
// sends it faster and the times on the pictures are closed up to match.
static class CctvRelay
{
    static readonly object gate = new object();
    static TcpListener listener;
    static readonly string key = Guid.NewGuid().ToString("N");
    static readonly Dictionary<string, CctvFeed> feeds = new Dictionary<string, CctvFeed>();
    public static Func<CctvLogin> Login = () => null;

    public static string Open(string name, CctvFeed feed)
    {
        lock (gate)
        {
            if (listener == null)
            {
                var l = new TcpListener(IPAddress.Loopback, 0);
                l.Start();
                listener = l;
                new Thread(() => { while (true) { TcpClient c; try { c = l.AcceptTcpClient(); } catch (Exception) { Thread.Sleep(200); continue; } new Thread(() => Serve(c)) { IsBackground = true, Name = "cctv relay" }.Start(); } }) { IsBackground = true, Name = "cctv relay" }.Start();
            }
            feeds[name] = feed;
            return "rtsp://127.0.0.1:" + ((IPEndPoint)listener.LocalEndpoint).Port + "/" + key + "/" + name;
        }
    }
    public static void Close(string name) { lock (gate) feeds.Remove(name); }

    // One message: its first line and headers, and what follows them. Null when the other end hung up.
    class Message { public string First = ""; public List<KeyValuePair<string, string>> Heads = new List<KeyValuePair<string, string>>(); public byte[] Body = new byte[0];
        public string Head(string n) { return Heads.Where(h => h.Key.Equals(n, StringComparison.OrdinalIgnoreCase)).Select(h => h.Value).FirstOrDefault() ?? ""; } }

    static Message ReadMessage(Stream s, int first)
    {
        var text = new StringBuilder(); text.Append((char)first);
        for (int b; (b = s.ReadByte()) >= 0;)
        {
            text.Append((char)b);
            if (b == 10 && text.Length > 3 && text[text.Length - 3] == '\n') break;
            if (text.Length > 16000) return null;
        }
        var lines = text.ToString().Split(new[] { "\r\n" }, StringSplitOptions.RemoveEmptyEntries);
        if (lines.Length == 0) return null;
        var m = new Message { First = lines[0] };
        foreach (var line in lines.Skip(1)) { int i = line.IndexOf(':'); if (i > 0) m.Heads.Add(new KeyValuePair<string, string>(line.Substring(0, i).Trim(), line.Substring(i + 1).Trim())); }
        int length;
        if (int.TryParse(m.Head("Content-Length"), out length) && length > 0) { if (length > 200000) return null; m.Body = new byte[length]; if (!Fill(s, m.Body, length)) return null; }
        return m;
    }

    static bool Fill(Stream s, byte[] data, int count, int at = 0)
    {
        while (count > 0) { int n = s.Read(data, at, count); if (n <= 0) return false; at += n; count -= n; }
        return true;
    }

    static void Send(Stream s, object turn, string text, byte[] body = null)
    {
        var data = Encoding.ASCII.GetBytes(text);
        if (body != null) data = data.Concat(body).ToArray();
        lock (turn) s.Write(data, 0, data.Length);
    }

    static void Serve(TcpClient player)
    {
        CctvFeed feed = null;
        TcpClient box = null;
        try
        {
            player.NoDelay = true;
            var near = new BufferedStream(player.GetStream(), 8192); // only read; writing goes straight out
            var nearOut = player.GetStream();
            var first = ReadMessage(near, near.ReadByte());
            if (first == null) return;
            var asked = Regex.Match(first.First, @"^\w+ rtsp://127\.0\.0\.1:\d+/([0-9a-f]{32})/([\w-]+)");
            lock (gate) if (asked.Success && asked.Groups[1].Value == key) feeds.TryGetValue(asked.Groups[2].Value, out feed);
            var login = Login();
            if (feed == null || login == null || CctvBox.Refused != "")
            {
                if (feed != null) feed.Problem = CctvBox.Refused != "" ? CctvBox.Refused : "The recorder is not set up.";
                Send(nearOut, nearOut, "RTSP/1.0 404 Not Found\r\nCSeq: " + first.Head("CSeq") + "\r\n\r\n");
                return;
            }
            var local = asked.Value.Substring(asked.Value.IndexOf(' ') + 1);
            box = new TcpClient();
            var dial = box.BeginConnect(login.Host, login.Rtsp, null, null);
            if (!dial.AsyncWaitHandle.WaitOne(6000)) { feed.Problem = "The recorder did not answer."; return; }
            box.EndConnect(dial);
            box.NoDelay = true; box.ReceiveTimeout = 30000; box.SendTimeout = 8000;
            var far = new BufferedStream(box.GetStream(), 65536);
            var farOut = box.GetStream();
            new Pass { feed = feed, login = login, local = local, near = near, nearOut = nearOut, far = far, farOut = farOut, url = feed.Url(login), scaleFrom = feed.At, box = box, player = player }.Run(first);
        }
        catch (Exception e)
        {
            if (feed != null && !feed.Finished && e is SocketException) feed.Problem = "The recorder did not answer.";
        }
        finally { try { player.Close(); } catch (Exception) { } if (box != null) try { box.Close(); } catch (Exception) { } }
    }

    // One player's connection: what it asks goes to the recorder with the sign-in added, and the answers and pictures come back.
    class Pass
    {
        public CctvFeed feed; public CctvLogin login; public string local, url; public Stream near, nearOut, far, farOut; public DateTime scaleFrom;
        public TcpClient box, player;
        readonly object nearTurn = new object(), farTurn = new object();
        string question = "", aggregate = "";
        readonly List<string> tracks = new List<string>();
        Func<string> again; // writes the request waiting for its answer once more, with a fresh sign-in
        int tries; string asking = "";
        bool started; uint base90, last90; long gone;
        string session = ""; int left; // the video opened at the recorder, and whether it has been told it is no longer wanted

        // The recorder keeps a video open for a minute when nobody says goodbye, and has few to give: soon it is "busy".
        void Leave()
        {
            if (Interlocked.Exchange(ref left, 1) != 0 || session == "") return;
            try { lock (farTurn) Send(farOut, farTurn, "TEARDOWN " + aggregate + " RTSP/1.0\r\nCSeq: 9999\r\nSession: " + session + "\r\nUser-Agent: TileDock\r\n" + (question == "" ? "" : "Authorization: " + CctvBox.Digest(login, question, "TEARDOWN", aggregate, Guid.NewGuid().ToString("N").Substring(0, 16)) + "\r\n") + "\r\n"); }
            catch (Exception) { }
        }
        // What was still on its way is read off until the recorder hangs up, two seconds at most, or the goodbye could be lost with it.
        void Drain()
        {
            var until = DateTime.UtcNow.AddSeconds(2);
            try { box.ReceiveTimeout = 1000; var rest = new byte[65536]; while (DateTime.UtcNow < until && farOut.Read(rest, 0, rest.Length) > 0) { } } catch (Exception) { }
        }

        public void Run(Message first)
        {
            aggregate = url;
            var back = new Thread(() => { try { Back(); } catch (Exception) { } finally { try { player.Close(); } catch (Exception) { } Leave(); Drain(); try { box.Close(); } catch (Exception) { } } }) { IsBackground = true, Name = "cctv relay" };
            back.Start();
            try { Listen(first); } catch (IOException) { }
            finally { try { player.Close(); } catch (Exception) { } Leave(); back.Join(4000); }
        }

        void Listen(Message first)
        {
            for (var m = first; m != null;)
            {
                Forward(m);
                int b;
                while ((b = near.ReadByte()) == '$') { var head = new byte[3]; if (!Fill(near, head, 3)) return; var skip = new byte[head[1] << 8 | head[2]]; if (!Fill(near, skip, skip.Length)) return; }
                m = b < 0 ? null : ReadMessage(near, b);
            }
        }

        void Forward(Message m)
        {
            var parts = m.First.Split(' ');
            string method = parts[0], asked = parts.Length > 1 ? parts[1] : "", to = method == "DESCRIBE" || method == "OPTIONS" ? url : aggregate;
            var track = Regex.Match(asked, @"/track(\d+)$");
            int n;
            if (track.Success && int.TryParse(track.Groups[1].Value, out n) && n < tracks.Count) to = tracks[n];
            var heads = new StringBuilder();
            foreach (var h in m.Heads)
            {
                var k = h.Key.ToLowerInvariant();
                if (k == "authorization" || k == "user-agent" || (method == "PLAY" && feed.Play && (k == "range" || k == "scale"))) continue;
                heads.Append(h.Key + ": " + h.Value + "\r\n");
            }
            heads.Append("User-Agent: TileDock\r\n");
            if (method == "PLAY" && feed.Play)
            {
                heads.Append("Range: clock=" + CctvBox.Compact(scaleFrom) + "-" + CctvBox.Compact(feed.To) + "\r\n");
                if (feed.Speed != 1) heads.Append("Scale: " + J.Num(feed.Speed) + "\r\n");
            }
            if (method == "TEARDOWN") left = 1;
            lock (farTurn)
            {
                asking = method; tries = 0;
                again = () => method + " " + to + " RTSP/1.0\r\n" + heads + (question == "" ? "" : "Authorization: " + CctvBox.Digest(login, question, method, to, Guid.NewGuid().ToString("N").Substring(0, 16)) + "\r\n") + "\r\n";
                Send(farOut, farTurn, again(), m.Body.Length > 0 ? m.Body : null);
            }
        }

        void Back()
        {
            while (true)
            {
                int b = far.ReadByte();
                if (b < 0) return;
                if (b == '$')
                {
                    var head = new byte[4]; head[0] = (byte)b;
                    if (!Fill(far, head, 3, 1)) return;
                    int length = head[2] << 8 | head[3];
                    var packet = new byte[length + 4];
                    Buffer.BlockCopy(head, 0, packet, 0, 4);
                    if (!Fill(far, packet, length, 4)) return;
                    // Its own reports would undo the times changed below, so only a goodbye is read from them.
                    if (head[1] % 2 == 1) { if (Goodbye(packet)) { feed.Finished = true; return; } continue; }
                    if (length >= 12 && !Retime(packet)) { feed.Finished = true; return; }
                    lock (nearTurn) nearOut.Write(packet, 0, packet.Length);
                    continue;
                }
                var m = ReadMessage(far, b);
                if (m == null) return;
                if (!Answer(m)) return;
            }
        }

        static bool Goodbye(byte[] p)
        {
            for (int at = 4; at + 4 <= p.Length; at += 4 * ((p[at + 2] << 8 | p[at + 3]) + 1)) if (p[at + 1] == 203) return true;
            return false;
        }

        // Where the recording has got to, and at more than one times speed the picture times closed up so they play evenly.
        // False at the end that was asked for: some recorders play straight on past it.
        bool Retime(byte[] p)
        {
            Interlocked.Exchange(ref feed.LastPacket, DateTime.UtcNow.Ticks);
            if (feed.Problem != "") feed.Problem = "";
            if (!feed.Play) return true;
            uint t = (uint)(p[8] << 24 | p[9] << 16 | p[10] << 8 | p[11]);
            if (!started) { started = true; base90 = last90 = t; }
            gone += unchecked((int)(t - last90)); last90 = t; // a step at a time: the count starts again every 13 hours
            if (scaleFrom.AddMilliseconds(gone / 90) >= feed.To) return false;
            feed.Reach((long)(scaleFrom - feed.From).TotalMilliseconds + gone / 90);
            if (feed.Speed == 1) return true;
            uint now = unchecked(base90 + (uint)(long)(gone / feed.Speed));
            p[8] = (byte)(now >> 24); p[9] = (byte)(now >> 16); p[10] = (byte)(now >> 8); p[11] = (byte)now;
            return true;
        }

        // False ends the connection.
        bool Answer(Message m)
        {
            var status = m.First.Split(' ');
            var code = status.Length > 1 ? status[1] : "";
            if (code == "401")
            {
                var ask = m.Heads.Where(h => h.Key.Equals("WWW-Authenticate", StringComparison.OrdinalIgnoreCase) && h.Value.StartsWith("Digest", StringComparison.OrdinalIgnoreCase) && h.Value.IndexOf("SHA-256", StringComparison.OrdinalIgnoreCase) < 0).Select(h => h.Value).FirstOrDefault();
                lock (farTurn)
                {
                    // The first is only the question; a stale one is the same question again. Anything else is a no.
                    bool stale = ask != null && Regex.IsMatch(ask, @"stale\s*=\s*""?true", RegexOptions.IgnoreCase);
                    bool answered = question != "" && !(tries == 0 && stale);
                    if (ask == null || tries > 1 || answered)
                    {
                        if (ask != null) CctvBox.Refused = CctvBox.RefusedText;
                        feed.Problem = ask == null ? "This recorder only takes an unprotected sign-in for video, which TileDock does not send." : CctvBox.Refused;
                        return false;
                    }
                    question = ask; tries++;
                    Send(farOut, farTurn, again());
                }
                return true;
            }
            if (code != "200")
            {
                Log.Write("cctv: the recorder answered " + code + " to " + asking + (feed.Play ? " for a recording" : ""));
                feed.Problem = code == "404" || code == "454" ? "Nothing is recorded there." : code == "453" || code == "503" ? "The recorder is busy: too many videos are open." : "The recorder would not play that (" + code + ").";
            }
            if (asking == "SETUP" && code == "200") session = m.Head("Session").Split(';')[0].Trim();
            var body = m.Body;
            var reply = new StringBuilder(m.First + "\r\n");
            foreach (var h in m.Heads) if (new[] { "cseq", "session", "transport", "public", "date" }.Contains(h.Key.ToLowerInvariant())) reply.Append(h.Key + ": " + h.Value + "\r\n");
            if (asking == "DESCRIBE" && code == "200")
            {
                body = Encoding.ASCII.GetBytes(Describe(Encoding.ASCII.GetString(m.Body), m.Head("Content-Base")));
                reply.Append("Content-Base: " + local + "/\r\nContent-Type: application/sdp\r\n");
            }
            if (body.Length > 0) reply.Append("Content-Length: " + body.Length + "\r\n");
            Send(nearOut, nearTurn, reply + "\r\n", body);
            return true;
        }

        // The recorder's list of what it will send, with its video only, and this relay's names for the parts.
        string Describe(string sdp, string content)
        {
            if (content != "") aggregate = content;
            var root = aggregate;
            var parts = Regex.Split(sdp, @"(?=^m=)", RegexOptions.Multiline);
            var whole = Regex.Match(parts[0], @"^a=control:(rtsp://\S+)", RegexOptions.Multiline);
            if (whole.Success) aggregate = whole.Groups[1].Value;
            var text = new StringBuilder(Regex.Replace(parts[0], @"^a=(control|range):.*\r?\n", "", RegexOptions.Multiline));
            foreach (var p in parts.Skip(1).Where(x => x.StartsWith("m=video")).Take(1))
            {
                var c = Regex.Match(p, @"^a=control:(\S+)", RegexOptions.Multiline);
                var name = c.Success ? c.Groups[1].Value : "";
                tracks.Clear();
                tracks.Add(name.StartsWith("rtsp://", StringComparison.OrdinalIgnoreCase) ? name : root + (root.EndsWith("/") ? "" : "/") + name);
                text.Append(Regex.Replace(Regex.Replace(p, @"^a=range:.*\r?\n", "", RegexOptions.Multiline), @"^a=control:.*$", "a=control:track0\r", RegexOptions.Multiline));
            }
            return text.ToString().Replace("\r\r", "\r");
        }
    }
}
