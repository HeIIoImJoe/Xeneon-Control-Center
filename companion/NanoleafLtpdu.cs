using System;
using System.Collections.Generic;
using System.Linq;
using System.Net;
using System.Net.NetworkInformation;
using System.Net.Sockets;
using System.Security.Cryptography;
using System.Text;

// ---------- Nanoleaf's Thread lights, spoken to directly ----------
// Essentials bulbs and strips take small messages (Nanoleaf calls them LTPDU) over CoAP on the Thread network, which any
// Nanoleaf border router (Shapes, Elements, Lines) joins to the home network. A session starts with an X25519 key
// exchange, then everything is AES-128-CTR with one running stream for both directions, and the light's own key signs in.
// Worked out by roysjosh/nanoleaf-ltpdu and zackman0010/ha-nanoleaf-ltpdu (MIT); written here from their notes.

// Curve25519 in 16 limbs of 16 bits, after TweetNaCl (public domain).
static class X25519
{
    static readonly long[] k121665 = Limbs(0xDB41, 1);
    static long[] Limbs(params long[] v) { var o = new long[16]; v.CopyTo(o, 0); return o; }

    static void Carry(long[] o)
    {
        for (int i = 0; i < 16; i++)
        {
            o[i] += 1L << 16;
            long c = o[i] >> 16;
            if (i < 15) o[i + 1] += c - 1; else o[0] += 38 * (c - 1);
            o[i] -= c << 16;
        }
    }
    static void Swap(long[] p, long[] q, int b)
    {
        long c = ~((long)b - 1);
        for (int i = 0; i < 16; i++) { long t = c & (p[i] ^ q[i]); p[i] ^= t; q[i] ^= t; }
    }
    static byte[] Pack(long[] n)
    {
        var t = (long[])n.Clone(); var m = new long[16];
        Carry(t); Carry(t); Carry(t);
        for (int j = 0; j < 2; j++)
        {
            m[0] = t[0] - 0xffed;
            for (int i = 1; i < 15; i++) { m[i] = t[i] - 0xffff - ((m[i - 1] >> 16) & 1); m[i - 1] &= 0xffff; }
            m[15] = t[15] - 0x7fff - ((m[14] >> 16) & 1);
            int b = (int)((m[15] >> 16) & 1);
            m[14] &= 0xffff;
            Swap(t, m, 1 - b);
        }
        var o = new byte[32];
        for (int i = 0; i < 16; i++) { o[2 * i] = (byte)t[i]; o[2 * i + 1] = (byte)(t[i] >> 8); }
        return o;
    }
    static long[] Add(long[] a, long[] b) { var o = new long[16]; for (int i = 0; i < 16; i++) o[i] = a[i] + b[i]; return o; }
    static long[] Sub(long[] a, long[] b) { var o = new long[16]; for (int i = 0; i < 16; i++) o[i] = a[i] - b[i]; return o; }
    static long[] Mul(long[] a, long[] b)
    {
        var t = new long[31];
        for (int i = 0; i < 16; i++) for (int j = 0; j < 16; j++) t[i + j] += a[i] * b[j];
        for (int i = 0; i < 15; i++) t[i] += 38 * t[i + 16];
        var o = new long[16];
        Array.Copy(t, o, 16);
        Carry(o); Carry(o);
        return o;
    }

    public static byte[] Mul(byte[] secret, byte[] point)
    {
        var z = (byte[])secret.Clone();
        z[31] = (byte)((z[31] & 127) | 64); z[0] &= 248;
        var x = new long[16];
        for (int i = 0; i < 16; i++) x[i] = point[2 * i] + ((long)point[2 * i + 1] << 8);
        x[15] &= 0x7fff;
        long[] a = Limbs(1), b = (long[])x.Clone(), c = new long[16], d = Limbs(1), e, f;
        for (int i = 254; i >= 0; i--)
        {
            int r = (z[i >> 3] >> (i & 7)) & 1;
            Swap(a, b, r); Swap(c, d, r);
            e = Add(a, c); a = Sub(a, c); c = Add(b, d); b = Sub(b, d);
            d = Mul(e, e); f = Mul(a, a); a = Mul(c, a); c = Mul(b, e);
            e = Add(a, c); a = Sub(a, c); b = Mul(a, a); c = Sub(d, f);
            a = Mul(c, k121665); a = Add(a, d); c = Mul(c, a); a = Mul(d, f);
            d = Mul(b, x); b = Mul(e, e);
            Swap(a, b, r); Swap(c, d, r);
        }
        var inv = (long[])c.Clone();
        for (int i = 253; i >= 0; i--) { inv = Mul(inv, inv); if (i != 2 && i != 4) inv = Mul(inv, c); }
        return Pack(Mul(a, inv));
    }

    public static byte[] Public(byte[] secret) { var nine = new byte[32]; nine[0] = 9; return Mul(secret, nine); }
}

// One running AES-128-CTR stream, used for what is sent and what comes back in turn.
class LtpduCipher
{
    readonly ICryptoTransform aes;
    readonly byte[] counter, block = new byte[16];
    int used = 16;

    public LtpduCipher(byte[] shared)
    {
        using (var sha = SHA1.Create())
        {
            Func<string, byte[]> derive = label => sha.ComputeHash(Encoding.ASCII.GetBytes(label).Concat(shared).ToArray()).Take(16).ToArray();
            var a = Aes.Create(); a.Mode = CipherMode.ECB; a.Padding = PaddingMode.None; a.Key = derive("AES-NL-OPENAPI-KEY");
            aes = a.CreateEncryptor();
            counter = derive("AES-NL-OPENAPI-IV");
        }
    }

    public byte[] Run(byte[] data)
    {
        var o = new byte[data.Length];
        for (int i = 0; i < data.Length; i++)
        {
            if (used == 16)
            {
                aes.TransformBlock(counter, 0, 16, block, 0);
                for (int k = 15; k >= 0 && ++counter[k] == 0; k--) { }
                used = 0;
            }
            o[i] = (byte)(data[i] ^ block[used++]);
        }
        return o;
    }
}

// The message layout: tag and length, two bytes each, then the value.
static class LtpduWire
{
    public const int Path = 1, Value = 2, Answer = 3, PublicKey = 0x0101, Key = 0x0104, Status = 0x01F1;

    public static byte[] Tlv(int tag, byte[] v) { return new[] { (byte)(tag >> 8), (byte)tag, (byte)(v.Length >> 8), (byte)v.Length }.Concat(v).ToArray(); }
    public static byte[] Set(string path, params byte[] v) { return Tlv(Path, Encoding.ASCII.GetBytes(path)).Concat(Tlv(Value, v)).ToArray(); }
    public static byte[] Set(string path, int v) { return Set(path, (byte)(v >> 8), (byte)v); }

    // Exactly what Nanoleaf's own app sends to read a light. It must go as a CoAP GET: sent as a POST the zeros would be written.
    public static byte[] StateQuery()
    {
        return Tlv(Path, Encoding.ASCII.GetBytes("di")).Concat(Set("lb/0/oo", (byte)0)).Concat(Set("lb/0/hu", 0)).Concat(Set("lb/0/sa", 0))
            .Concat(Set("lb/0/pb", 0)).Concat(Set("lb/0/ct", 0)).Concat(Tlv(Path, Encoding.ASCII.GetBytes("lb/0/cm"))).ToArray();
    }

    public static List<KeyValuePair<int, byte[]>> Parse(byte[] b)
    {
        var list = new List<KeyValuePair<int, byte[]>>();
        int at = 0;
        while (at + 4 <= b.Length)
        {
            int tag = b[at] << 8 | b[at + 1], n = b[at + 2] << 8 | b[at + 3];
            at += 4;
            if (at + n > b.Length) return null; // not one of these messages: the stream is out of step
            list.Add(new KeyValuePair<int, byte[]>(tag, b.Skip(at).Take(n).ToArray()));
            at += n;
        }
        return at == b.Length ? list : null;
    }

    // path: what came back for it.
    public static Dictionary<string, byte[]> Values(List<KeyValuePair<int, byte[]>> list)
    {
        var o = new Dictionary<string, byte[]>();
        for (int i = 0; i + 1 < list.Count; i++)
            if (list[i].Key == Path && (list[i + 1].Key == Answer || list[i + 1].Key == Value)) o[Encoding.ASCII.GetString(list[i].Value)] = list[i + 1].Value;
        return o;
    }

    // A number of so many bytes; answers can carry a status byte in front.
    public static int Number(Dictionary<string, byte[]> v, string path, int size)
    {
        byte[] b;
        if (!v.TryGetValue(path, out b) || b.Length < size || b.Length > size + 1) return -1;
        if (b.Length == size + 1 && b[0] != 0) return -1;
        int n = 0;
        foreach (var x in b.Skip(b.Length - size)) n = n << 8 | x;
        return n;
    }

    public static byte[] Coap(int type, int code, int id, byte[] token, string path, byte[] payload)
    {
        var o = new List<byte> { (byte)(0x40 | type << 4 | token.Length), (byte)code, (byte)(id >> 8), (byte)id };
        o.AddRange(token);
        if (path != null) { o.Add((byte)(11 << 4 | path.Length)); o.AddRange(Encoding.ASCII.GetBytes(path)); }
        if (payload != null && payload.Length > 0) { o.Add(0xFF); o.AddRange(payload); }
        return o.ToArray();
    }

    // Where a CoAP message's payload starts; -1 for a broken one.
    public static int PayloadAt(byte[] b)
    {
        int at = 4 + (b[0] & 15);
        while (at < b.Length)
        {
            if (b[at] == 0xFF) return at + 1;
            int delta = b[at] >> 4, n = b[at] & 15;
            at++;
            if (delta == 13) at++; else if (delta == 14) at += 2; else if (delta == 15) return -1;
            if (n == 13) { if (at >= b.Length) return -1; n = 13 + b[at++]; }
            else if (n == 14) { if (at + 1 >= b.Length) return -1; n = 269 + (b[at] << 8 | b[at + 1]); at += 2; }
            else if (n == 15) return -1;
            at += n;
        }
        return at == b.Length ? at : -1;
    }

    // The account gives a light's key as hex; other lengths are read as base64.
    public static byte[] KeyBytes(string text)
    {
        text = (text ?? "").Trim();
        if (text.Length > 0 && text.Length % 2 == 0 && text.All(Uri.IsHexDigit)) return Enumerable.Range(0, text.Length / 2).Select(i => Convert.ToByte(text.Substring(2 * i, 2), 16)).ToArray();
        try { return Convert.FromBase64String(text); } catch (FormatException) { return new byte[0]; }
    }
}

class LtpduRefused : Exception { public LtpduRefused(string m) : base(m) { } }

// One light. Nothing is open until it is asked something; Close lets go of the session again.
class LtpduLight : IDisposable
{
    readonly object gate = new object();
    readonly IPEndPoint at;
    protected readonly byte[] key;
    readonly Random dice = new Random(Guid.NewGuid().GetHashCode());
    Socket socket;
    protected LtpduCipher cipher;
    int id;

    public LtpduLight(IPEndPoint at, byte[] key) { this.at = at; this.key = key; }
    public IPEndPoint At { get { return at; } }

    public void Close() { lock (gate) Drop(); }
    public void Dispose() { Close(); }
    protected virtual void Drop() { if (socket != null) socket.Close(); socket = null; cipher = null; }

    // Sends one message and waits for its answer, repeating it (the same bytes, so the stream stays in step) when it is lost.
    byte[] Exchange(int code, string path, byte[] payload)
    {
        id = (id + 1) & 0xFFFF;
        var token = new[] { (byte)dice.Next(256), (byte)dice.Next(256) };
        var message = LtpduWire.Coap(0, code, id, token, path, payload);
        var buffer = new byte[2048];
        int wait = 900;
        bool acked = false;
        for (int round = 0; round < 3; round++, wait = wait * 2)
        {
            if (!acked) socket.Send(message);
            var until = DateTime.UtcNow.AddMilliseconds(wait);
            while (true)
            {
                int left = (int)(until - DateTime.UtcNow).TotalMilliseconds;
                if (left < 1 || !socket.Poll(left * 1000, SelectMode.SelectRead)) break;
                int n = socket.Receive(buffer);
                if (n < 4) continue;
                var b = buffer.Take(n).ToArray();
                int type = b[0] >> 4 & 3, mid = b[2] << 8 | b[3], tkl = b[0] & 15;
                if (type == 3 && mid == id) throw new LtpduRefused("reset");
                if (type == 2 && b[1] == 0 && mid == id) { acked = true; continue; } // heard; the answer follows on its own
                if (tkl != 2 || n < 6 || b[4] != token[0] || b[5] != token[1]) continue; // a late answer to an earlier message
                if (type == 0) socket.Send(LtpduWire.Coap(2, 0, mid, new byte[0], null, null));
                if (b[1] >> 5 != 2) throw new LtpduRefused("code " + (b[1] >> 5) + "." + (b[1] & 31).ToString("00"));
                int start = LtpduWire.PayloadAt(b);
                return start < 0 ? new byte[0] : b.Skip(start).ToArray();
            }
        }
        throw new TimeoutException("The light did not answer.");
    }

    // One message inside the session and its answer, as plain text.
    protected virtual byte[] Say(int code, byte[] body) { return cipher.Run(Exchange(code, "nlltpdu", cipher.Run(body))); }
    protected virtual byte[] Question() { return LtpduWire.StateQuery(); }
    protected virtual int Writes { get { return 2; } }

    protected virtual void Open()
    {
        if (cipher != null) return;
        socket = new Socket(at.AddressFamily, SocketType.Dgram, ProtocolType.Udp);
        socket.Connect(at);
        id = dice.Next(0x10000);
        var secret = new byte[32];
        using (var r = RandomNumberGenerator.Create()) r.GetBytes(secret);
        var hello = LtpduWire.Parse(Exchange(2, "nlsecure", LtpduWire.Tlv(LtpduWire.PublicKey, X25519.Public(secret))));
        var theirs = hello == null ? null : hello.Where(x => x.Key == LtpduWire.PublicKey && x.Value.Length == 32).Select(x => x.Value).FirstOrDefault();
        if (theirs == null) throw new LtpduRefused("no key exchange");
        var shared = X25519.Mul(secret, theirs);
        var c = new LtpduCipher(shared);
        var answer = LtpduWire.Parse(c.Run(Exchange(2, "nlsecure", c.Run(LtpduWire.Tlv(LtpduWire.Key, key)))));
        // The status is one byte, zero for yes.
        if (answer == null || !answer.Any(x => x.Key == LtpduWire.Status && x.Value.Length > 0 && x.Value.All(v => v == 0)))
            throw new UnauthorizedAccessException("The light did not accept its key.");
        cipher = c;
    }

    // One exchange inside the session; a session the light has forgotten is opened again once.
    protected Dictionary<string, byte[]> Ask(int code, byte[] body, string expect)
    {
        lock (gate)
            for (int attempt = 0; ; attempt++)
            {
                bool fresh = cipher == null;
                try
                {
                    Open();
                    var list = LtpduWire.Parse(Say(code, body));
                    var values = list == null ? null : LtpduWire.Values(list);
                    if (values == null || expect != null && !values.ContainsKey(expect)) throw new LtpduRefused("an answer that makes no sense");
                    return values;
                }
                catch (Exception e)
                {
                    Drop();
                    if (fresh || attempt > 0 || e is UnauthorizedAccessException) throw;
                }
            }
    }

    // { power, brightness, hue, saturation, colourTemperature, scene }, named as Nanoleaf Desktop names them. scene: 0 none, 255 unsaved.
    public Dictionary<string, object> Read()
    {
        var v = Ask(1, Question(), "lb/0/oo");
        int on = LtpduWire.Number(v, "lb/0/oo", 1), level = LtpduWire.Number(v, "lb/0/pb", 2);
        if (on < 0) throw new LtpduRefused("no on or off");
        int scene = 0;
        try
        {
            byte[] c;
            if (Ask(2, LtpduWire.Set("ci", 7, 7, 0, 0), "ci").TryGetValue("ci", out c) && c.Length >= 6 && c[0] == 0 && c[1] == 0x87 && c[2] == 7) scene = c[5];
        }
        catch (LtpduRefused) { } // a light without scenes
        return new Dictionary<string, object> { { "power", on == 1 }, { "brightness", Math.Max(0, level) }, { "hue", LtpduWire.Number(v, "lb/0/hu", 2) },
            { "saturation", LtpduWire.Number(v, "lb/0/sa", 2) }, { "colourTemperature", LtpduWire.Number(v, "lb/0/ct", 2) }, { "sceneId", scene } };
    }

    public static byte[] Change(IDictionary<string, object> c)
    {
        var o = new List<byte>();
        object x;
        Func<object, int, int, int> n = (v, low, high) => Math.Max(low, Math.Min(high, Convert.ToInt32(v)));
        if (c.TryGetValue("power", out x)) o.AddRange(LtpduWire.Set("lb/0/oo", (byte)((bool)x ? 1 : 0)));
        if (c.TryGetValue("hue", out x)) o.AddRange(LtpduWire.Set("lb/0/hu", n(x, 0, 360)));
        if (c.TryGetValue("saturation", out x)) o.AddRange(LtpduWire.Set("lb/0/sa", n(x, 0, 100)));
        if (c.TryGetValue("colourTemperature", out x)) o.AddRange(LtpduWire.Set("lb/0/ct", n(x, 2127, 6500)));
        if (c.TryGetValue("brightness", out x)) o.AddRange(LtpduWire.Set("lb/0/pb", n(x, 0, 100)));
        return o.ToArray();
    }

    public void Set(IDictionary<string, object> c)
    {
        var body = Change(c);
        if (body.Length > 0) Ask(Writes, body, null); // the light only says it heard; the next read shows the result
    }

    public void Scene(int scene) { Ask(2, LtpduWire.Set("ci", 7, 6, 0, 1, (byte)scene), null); }
}

// ---------- Where the Thread lights are: the border router announces them on the home network ----------

class LtpduPlace { public string Name, Host = ""; public int Port; public List<IPAddress> At = new List<IPAddress>(); public Dictionary<string, string> Txt = new Dictionary<string, string>(StringComparer.OrdinalIgnoreCase); }

static class LtpduFinder
{
    const string Service = "_ltpdu._udp.local";

    static string Name(byte[] b, ref int at)
    {
        var parts = new List<string>();
        int p = at; bool jumped = false;
        for (int guard = 0; guard < 60; guard++)
        {
            int n = b[p];
            if (n == 0) { if (!jumped) at = p + 1; break; }
            if ((n & 0xC0) == 0xC0) { if (!jumped) at = p + 2; p = (n & 63) << 8 | b[p + 1]; jumped = true; continue; }
            parts.Add(Encoding.UTF8.GetString(b, p + 1, n));
            p += n + 1;
        }
        return string.Join(".", parts);
    }

    static byte[] Question(IEnumerable<KeyValuePair<string, int>> asks)
    {
        var list = asks.ToList();
        var q = new List<byte> { 0, 0, 0, 0, (byte)(list.Count >> 8), (byte)list.Count, 0, 0, 0, 0, 0, 0 };
        foreach (var a in list)
        {
            // An instance's own name can hold dots: everything before the service is one part.
            var at = a.Key.EndsWith("." + Service) ? new[] { a.Key.Substring(0, a.Key.Length - Service.Length - 1) }.Concat(Service.Split('.')) : a.Key.Split('.');
            foreach (var part in at) { var t = Encoding.UTF8.GetBytes(part); q.Add((byte)Math.Min(63, t.Length)); q.AddRange(t.Take(63)); }
            q.Add(0); q.Add((byte)(a.Value >> 8)); q.Add((byte)a.Value); q.Add(0x80); q.Add(1);
        }
        return q.ToArray();
    }

    // Reads one reply into the places and host addresses known so far.
    public static void Take(byte[] b, Dictionary<string, LtpduPlace> places, Dictionary<string, List<IPAddress>> hosts)
    {
        try
        {
            int at = 12, questions = b[4] << 8 | b[5], records = (b[6] << 8 | b[7]) + (b[8] << 8 | b[9]) + (b[10] << 8 | b[11]);
            for (int i = 0; i < questions; i++) { Name(b, ref at); at += 4; }
            Func<string, LtpduPlace> place = n => { LtpduPlace p; if (!places.TryGetValue(n, out p)) places[n] = p = new LtpduPlace { Name = n.Substring(0, n.Length - Service.Length - 1) }; return p; };
            for (int i = 0; i < records; i++)
            {
                var owner = Name(b, ref at);
                int type = b[at] << 8 | b[at + 1], n = b[at + 8] << 8 | b[at + 9];
                at += 10;
                int end = at + n;
                if (end > b.Length) return;
                bool ours = owner.EndsWith("." + Service, StringComparison.OrdinalIgnoreCase);
                if (type == 12 && owner.Equals(Service, StringComparison.OrdinalIgnoreCase)) { var name = Name(b, ref at); if (name.EndsWith("." + Service)) place(name); }
                else if (type == 33 && ours) { var p = place(owner); p.Port = b[at + 4] << 8 | b[at + 5]; at += 6; p.Host = Name(b, ref at); }
                else if (type == 16 && ours)
                {
                    var p = place(owner);
                    for (int k = at; k < end; k += b[k] + 1)
                    {
                        var s = Encoding.UTF8.GetString(b, k + 1, Math.Min(b[k], end - k - 1));
                        int eq = s.IndexOf('=');
                        if (eq > 0) p.Txt[s.Substring(0, eq)] = s.Substring(eq + 1).TrimEnd('\0');
                    }
                }
                else if (type == 28 && n == 16 || type == 1 && n == 4)
                {
                    var ip = new IPAddress(b.Skip(at).Take(n).ToArray());
                    List<IPAddress> l;
                    if (!hosts.TryGetValue(owner.ToLowerInvariant(), out l)) hosts[owner.ToLowerInvariant()] = l = new List<IPAddress>();
                    if (!ip.IsIPv6LinkLocal && !l.Contains(ip)) l.Add(ip);
                }
                at = end;
            }
        }
        catch (IndexOutOfRangeException) { }
        catch (ArgumentException) { }
    }

    // What to ask next: who is there, then whatever a reply left out.
    public static List<KeyValuePair<string, int>> Asks(Dictionary<string, LtpduPlace> places, Dictionary<string, List<IPAddress>> hosts)
    {
        var asks = new List<KeyValuePair<string, int>> { new KeyValuePair<string, int>(Service, 12) };
        foreach (var p in places)
        {
            if (p.Value.Port == 0) asks.Add(new KeyValuePair<string, int>(p.Key, 33));
            else if (!hosts.ContainsKey(p.Value.Host.ToLowerInvariant())) asks.Add(new KeyValuePair<string, int>(p.Value.Host, 28));
            if (p.Value.Txt.Count == 0) asks.Add(new KeyValuePair<string, int>(p.Key, 16));
        }
        return asks;
    }

    public static LtpduPlace[] Find(int milliseconds = 4000)
    {
        var places = new Dictionary<string, LtpduPlace>(StringComparer.OrdinalIgnoreCase);
        var hosts = new Dictionary<string, List<IPAddress>>();
        var sockets = new List<Socket>();
        try
        {
            foreach (var ip in NetworkInterface.GetAllNetworkInterfaces().Where(n => n.OperationalStatus == OperationalStatus.Up && n.GetIPProperties().GatewayAddresses.Count > 0)
                .SelectMany(n => n.GetIPProperties().UnicastAddresses).Select(a => a.Address).Where(a => a.AddressFamily == AddressFamily.InterNetwork))
                try { var s = new Socket(AddressFamily.InterNetwork, SocketType.Dgram, ProtocolType.Udp); s.Bind(new IPEndPoint(ip, 0)); sockets.Add(s); } catch (SocketException) { }
            var group = new IPEndPoint(IPAddress.Parse("224.0.0.251"), 5353);
            var buffer = new byte[9000];
            var start = DateTime.UtcNow;
            int sent = 0;
            while ((DateTime.UtcNow - start).TotalMilliseconds < milliseconds && sockets.Count > 0)
            {
                // Asked three times; the later rounds also ask for whatever a reply left out.
                if (sent < 3 && (DateTime.UtcNow - start).TotalMilliseconds >= sent * milliseconds / 4)
                {
                    var q = Question(Asks(places, hosts).Take(20));
                    foreach (var s in sockets) try { s.SendTo(q, group); } catch (SocketException) { }
                    sent++;
                }
                var ready = sockets.ToList();
                Socket.Select(ready, null, null, 100000);
                foreach (var s in ready) try { int n = s.Receive(buffer); if (n >= 12) Take(buffer.Take(n).ToArray(), places, hosts); } catch (SocketException) { }
            }
        }
        finally { foreach (var s in sockets) s.Close(); }
        foreach (var p in places.Values) { List<IPAddress> l; if (hosts.TryGetValue(p.Host.ToLowerInvariant(), out l)) p.At = l; }
        return places.Values.ToArray();
    }
}
