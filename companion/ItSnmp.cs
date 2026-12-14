using System;
using System.Collections.Generic;
using System.Globalization;
using System.IO;
using System.Linq;
using System.Net;
using System.Net.Sockets;
using System.Security.Cryptography;
using System.Text;

// ---------- SNMP, read only (GET and GET-NEXT; nothing is ever set) ----------
// v1, v2c and v3 (USM: MD5, SHA-1 or SHA-256 to authenticate, AES-128 to encrypt).
class SnmpLogin
{
    public string Version = "2c", Community = "public", User = "", Auth = "", AuthPass = "", Priv = "", PrivPass = "";
}

class SnmpValue
{
    public string Oid; public byte Tag; public byte[] Data;
    public bool Missing { get { return Tag == 0x05 || Tag >= 0x80; } } // null, noSuchObject, noSuchInstance, endOfMibView
    public long Number
    {
        get
        {
            long v = Tag == 0x02 && Data.Length > 0 && (Data[0] & 0x80) != 0 ? -1 : 0;
            foreach (var b in Data) v = (v << 8) | b;
            return v;
        }
    }
    public string Text
    {
        get
        {
            if (Tag == 0x02 || Tag == 0x41 || Tag == 0x42 || Tag == 0x43 || Tag == 0x46) return Number.ToString(CultureInfo.InvariantCulture);
            if (Tag == 0x06) return Snmp.OidText(Data);
            if (Tag == 0x40 && Data.Length == 4) return new IPAddress(Data).ToString();
            var printable = Data.All(b => b >= 32 || b == 9 || b == 10 || b == 13 || b == 0);
            return printable ? Encoding.UTF8.GetString(Data).Trim('\0', ' ', '\r', '\n') : BitConverter.ToString(Data).Replace('-', ':');
        }
    }
}

class SnmpException : Exception { public SnmpException(string message) : base(message) { } }

class Snmp : IDisposable
{
    readonly SnmpLogin login;
    readonly UdpClient udp;
    int request = new Random().Next(1000, 1000000);
    byte[] engine = new byte[0], authKey, privKey;
    int boots, time;
    long salt = DateTime.UtcNow.Ticks;

    public Snmp(string host, SnmpLogin login, int port = 161)
    {
        this.login = login;
        var address = Dns.GetHostAddresses(host).FirstOrDefault(x => x.AddressFamily == AddressFamily.InterNetwork);
        if (address == null) throw new SnmpException("Name not found");
        udp = new UdpClient(AddressFamily.InterNetwork);
        udp.Connect(address, port);
        udp.Client.ReceiveTimeout = 2000;
    }

    public void Dispose() { udp.Close(); }

    // ---------- BER ----------
    static byte[] Tlv(byte tag, params byte[][] parts)
    {
        var body = new MemoryStream();
        foreach (var p in parts) body.Write(p, 0, p.Length);
        var out_ = new MemoryStream();
        out_.WriteByte(tag);
        var n = (int)body.Length;
        if (n < 128) out_.WriteByte((byte)n);
        else if (n < 256) { out_.WriteByte(0x81); out_.WriteByte((byte)n); }
        else { out_.WriteByte(0x82); out_.WriteByte((byte)(n >> 8)); out_.WriteByte((byte)n); }
        body.WriteTo(out_);
        return out_.ToArray();
    }

    static byte[] Int(long v)
    {
        var bytes = new List<byte>();
        do { bytes.Insert(0, (byte)v); v >>= 8; } while (v != 0 && v != -1);
        if (v == 0 && (bytes[0] & 0x80) != 0) bytes.Insert(0, 0);
        return Tlv(0x02, bytes.ToArray());
    }

    static byte[] Str(byte[] b) { return Tlv(0x04, b); }
    static byte[] Str(string s) { return Str(Encoding.UTF8.GetBytes(s)); }
    static byte[] Seq(params byte[][] parts) { return Tlv(0x30, parts); }

    public static byte[] Oid(string text)
    {
        var n = text.Trim().Trim('.').Split('.').Select(uint.Parse).ToArray();
        if (n.Length < 2 || n[0] > 2 || (n[0] < 2 && n[1] > 39)) throw new SnmpException("Not a valid OID");
        var bytes = new List<byte>();
        for (int i = 1; i < n.Length; i++)
        {
            ulong v = i == 1 ? (ulong)n[0] * 40 + n[1] : n[i];
            var part = new List<byte> { (byte)(v & 0x7F) };
            while ((v >>= 7) != 0) part.Insert(0, (byte)(0x80 | (v & 0x7F)));
            bytes.AddRange(part);
        }
        return Tlv(0x06, bytes.ToArray());
    }

    public static string OidText(byte[] data)
    {
        var parts = new List<ulong>();
        ulong v = 0;
        foreach (var b in data)
        {
            v = (v << 7) | (uint)(b & 0x7F);
            if ((b & 0x80) != 0) continue;
            if (parts.Count == 0) { var first = Math.Min(2UL, v / 40); parts.Add(first); parts.Add(v - first * 40); }
            else parts.Add(v);
            v = 0;
        }
        return string.Join(".", parts);
    }

    // One element: its tag, and where its contents start and end.
    class Node { public byte Tag; public int Start, End; }

    static Node Read(byte[] d, ref int at, int end)
    {
        if (at + 2 > end) throw new SnmpException("Answer was cut short");
        var tag = d[at++];
        int n = d[at++];
        if ((n & 0x80) != 0)
        {
            var count = n & 0x7F;
            if (count < 1 || count > 3 || at + count > end) throw new SnmpException("Answer was not understood");
            n = 0;
            for (int i = 0; i < count; i++) n = (n << 8) | d[at++];
        }
        if (at + n > end) throw new SnmpException("Answer was cut short");
        var node = new Node { Tag = tag, Start = at, End = at + n };
        at += n;
        return node;
    }

    static List<Node> Inside(byte[] d, Node parent)
    {
        var list = new List<Node>();
        var at = parent.Start;
        while (at < parent.End) list.Add(Read(d, ref at, parent.End));
        return list;
    }

    static byte[] Bytes(byte[] d, Node n) { var b = new byte[n.End - n.Start]; Array.Copy(d, n.Start, b, 0, b.Length); return b; }
    static long Num(byte[] d, Node n) { return new SnmpValue { Tag = 0x02, Data = Bytes(d, n) }.Number; }

    // ---------- Keys (RFC 3414) ----------
    static HashAlgorithm Hasher(string auth) { return auth == "sha256" ? (HashAlgorithm)SHA256.Create() : auth == "md5" ? (HashAlgorithm)MD5.Create() : SHA1.Create(); }
    static HMAC Mac(string auth, byte[] key) { return auth == "sha256" ? (HMAC)new HMACSHA256(key) : auth == "md5" ? (HMAC)new HMACMD5(key) : new HMACSHA1(key); }
    int MacLength { get { return login.Auth == "sha256" ? 24 : 12; } }

    public static byte[] LocalKey(string auth, string password, byte[] engineId)
    {
        var p = Encoding.UTF8.GetBytes(password);
        if (p.Length == 0) throw new SnmpException("The profile has no password");
        // A megabyte of the password over and over, then tied to this one device.
        var block = new byte[1048576];
        for (int i = 0; i < block.Length; i++) block[i] = p[i % p.Length];
        using (var h = Hasher(auth))
        {
            var ku = h.ComputeHash(block);
            return h.ComputeHash(ku.Concat(engineId).Concat(ku).ToArray());
        }
    }

    // AES-128 in CFB mode, by way of single blocks.
    public static byte[] Cfb(byte[] key, byte[] iv, byte[] input, bool decrypt)
    {
        using (var aes = Aes.Create())
        {
            aes.Mode = CipherMode.ECB;
            aes.Padding = PaddingMode.None;
            aes.Key = key.Take(16).ToArray();
            using (var block = aes.CreateEncryptor())
            {
                var output = new byte[input.Length];
                var feedback = iv.ToArray();
                var stream = new byte[16];
                for (int at = 0; at < input.Length; at += 16)
                {
                    block.TransformBlock(feedback, 0, 16, stream, 0);
                    for (int i = 0; i < 16 && at + i < input.Length; i++)
                    {
                        output[at + i] = (byte)(input[at + i] ^ stream[i]);
                        feedback[i] = decrypt ? input[at + i] : output[at + i];
                    }
                }
                return output;
            }
        }
    }

    static byte[] Big(int v) { return new[] { (byte)(v >> 24), (byte)(v >> 16), (byte)(v >> 8), (byte)v }; }

    // ---------- Asking ----------
    byte[] Exchange(byte[] message, int id)
    {
        for (int attempt = 0; ; attempt++)
        {
            udp.Send(message, message.Length);
            try
            {
                // A late answer to an earlier try may still be queued: read past it.
                for (int i = 0; i < 8; i++)
                {
                    IPEndPoint from = null;
                    var answer = udp.Receive(ref from);
                    if (IdOf(answer) == id) return answer;
                }
                throw new SnmpException("Only answers to other questions came back");
            }
            catch (SocketException e)
            {
                if (e.SocketErrorCode == SocketError.ConnectionReset) throw new SnmpException("Nothing is answering SNMP there");
                if (attempt >= 1) throw new SnmpException(login.Version == "3" ? "No answer (check the address and that SNMP is on)" : "No answer (check the community name and that SNMP is on)");
            }
        }
    }

    // The number that ties an answer to its question: the message id (v3) or the request id (v1, v2c).
    long IdOf(byte[] answer)
    {
        int at = 0;
        var top = Inside(answer, Read(answer, ref at, answer.Length));
        if (top.Count < 3) return -1;
        var holder = Inside(answer, login.Version == "3" ? top[1] : top[2]);
        return holder.Count > 0 ? Num(answer, holder[0]) : -1;
    }
    static byte[] Pdu(byte type, int id, string[] oids)
    {
        return Tlv(type, Int(id), Int(0), Int(0), Seq(oids.Select(o => Seq(Oid(o), new byte[] { 0x05, 0x00 })).ToArray()));
    }

    static List<SnmpValue> Values(byte[] d, Node pdu, int id)
    {
        var parts = Inside(d, pdu);
        if (parts.Count < 4) throw new SnmpException("Answer was not understood");
        if (id >= 0 && Num(d, parts[0]) != id) throw new SnmpException("Answer was for another question");
        var status = Num(d, parts[1]);
        if (status == 2) return new List<SnmpValue>(); // v1: no such name
        if (status != 0) throw new SnmpException("The device reported error " + status);
        return Inside(d, parts[3]).Select(v => Inside(d, v)).Where(v => v.Count == 2)
            .Select(v => new SnmpValue { Oid = OidText(Bytes(d, v[0])), Tag = v[1].Tag, Data = Bytes(d, v[1]) }).ToList();
    }

    List<SnmpValue> Ask(byte type, string[] oids)
    {
        var id = ++request;
        if (login.Version != "3")
        {
            var answer = Exchange(Seq(Int(login.Version == "1" ? 0 : 1), Str(login.Community), Pdu(type, id, oids)), id);
            int at = 0;
            var top = Inside(answer, Read(answer, ref at, answer.Length));
            if (top.Count < 3 || top[2].Tag != 0xA2) throw new SnmpException("Answer was not understood");
            return Values(answer, top[2], id);
        }
        if (engine.Length == 0) Discover();
        for (int attempt = 0; ; attempt++)
        {
            byte[] data;
            Node pdu;
            if (V3(type, id, oids, out data, out pdu)) return Values(data, pdu, -1);
            if (attempt >= 1) throw new SnmpException("The device's clock keeps refusing the request");
        }
    }

    byte[] Message(int id, byte flags, byte[] authParams, byte[] privParams, byte[] body)
    {
        var usm = Seq(Str(engine), Int(boots), Int(time), Str(engine.Length == 0 ? "" : login.User), Str(authParams), Str(privParams));
        return Seq(Int(3), Seq(Int(id), Int(65507), Str(new[] { flags }), Int(3)), Str(usm), body);
    }

    // An empty request first: the device answers with its identity and clock.
    void Discover()
    {
        var id = ++request;
        var answer = Exchange(Message(id, 4, new byte[0], new byte[0], Seq(Str(""), Str(""), Pdu(0xA0, id, new string[0]))), id);
        int at = 0;
        var top = Inside(answer, Read(answer, ref at, answer.Length));
        if (top.Count < 4) throw new SnmpException("Not an SNMPv3 answer");
        var inner = top[2].Start;
        var usm = Inside(answer, Read(answer, ref inner, top[2].End));
        engine = Bytes(answer, usm[0]);
        boots = (int)Num(answer, usm[1]);
        time = (int)Num(answer, usm[2]);
        if (engine.Length == 0) throw new SnmpException("The device gave no engine ID");
        if (login.Auth.Length > 0) authKey = LocalKey(login.Auth, login.AuthPass, engine);
        if (login.Priv.Length > 0 && authKey != null) privKey = LocalKey(login.Auth, login.PrivPass, engine);
    }

    // False when the device only corrected our idea of its clock, and the request should be sent again.
    bool V3(byte type, int id, string[] oids, out byte[] data, out Node pdu)
    {
        byte flags = (byte)(4 | (authKey != null ? 1 : 0) | (privKey != null ? 2 : 0));
        var scoped = Seq(Str(engine), Str(""), Pdu(type, id, oids));
        var privParams = new byte[0];
        var body = scoped;
        if (privKey != null)
        {
            privParams = BitConverter.GetBytes(++salt).Reverse().ToArray();
            body = Str(Cfb(privKey, Big(boots).Concat(Big(time)).Concat(privParams).ToArray(), scoped, false));
        }
        var message = Message(id, flags, new byte[authKey != null ? MacLength : 0], privParams, body);
        if (authKey != null)
        {
            var at0 = AuthAt(message);
            using (var mac = Mac(login.Auth, authKey)) Array.Copy(mac.ComputeHash(message), 0, message, at0, MacLength);
        }
        var answer = Exchange(message, id);
        int at = 0;
        var top = Inside(answer, Read(answer, ref at, answer.Length));
        if (top.Count < 4) throw new SnmpException("Answer was not understood");
        var header = Inside(answer, top[1]);
        var replyFlags = Bytes(answer, header[2])[0];
        var inner = top[2].Start;
        var usm = Inside(answer, Read(answer, ref inner, top[2].End));
        if ((replyFlags & 1) != 0 && authKey != null)
        {
            var given = Bytes(answer, usm[4]);
            var check = (byte[])answer.Clone();
            Array.Clear(check, usm[4].Start, given.Length);
            using (var mac = Mac(login.Auth, authKey))
                if (given.Length != MacLength || !mac.ComputeHash(check).Take(MacLength).SequenceEqual(given)) throw new SnmpException("The answer failed its authentication check");
        }
        data = answer;
        var scopedNode = top[3];
        if ((replyFlags & 2) != 0)
        {
            if (privKey == null) throw new SnmpException("The device encrypted, but the profile has no privacy password");
            var iv = Big((int)Num(answer, usm[1])).Concat(Big((int)Num(answer, usm[2]))).Concat(Bytes(answer, usm[5])).ToArray();
            data = Cfb(privKey, iv, Bytes(answer, top[3]), true);
            int start = 0;
            scopedNode = Read(data, ref start, data.Length);
        }
        var parts = Inside(data, scopedNode);
        if (parts.Count < 3) throw new SnmpException("Could not decrypt the answer (check the privacy password)");
        pdu = parts[2];
        if (pdu.Tag == 0xA8) // a report: what was wrong with the request
        {
            var plain = data;
            var report = Inside(plain, Inside(plain, pdu)[3]).Select(v => OidText(Bytes(plain, Inside(plain, v)[0]))).FirstOrDefault() ?? "";
            if (report.StartsWith("1.3.6.1.6.3.15.1.1.2.")) { boots = (int)Num(answer, usm[1]); time = (int)Num(answer, usm[2]); return false; }
            throw new SnmpException(report.StartsWith("1.3.6.1.6.3.15.1.1.3.") ? "The device does not know that user" : report.StartsWith("1.3.6.1.6.3.15.1.1.5.") ? "Wrong authentication password or method"
                : report.StartsWith("1.3.6.1.6.3.15.1.1.6.") ? "Wrong privacy password or method" : report.StartsWith("1.3.6.1.6.3.15.1.1.1.") ? "The user needs a higher security level" : "The device refused the request");
        }
        if ((replyFlags & 1) == 0 && authKey != null) throw new SnmpException("The answer was not authenticated");
        return true;
    }

    // Where the zeroed authentication field sits in a message built by Message().
    int AuthAt(byte[] message)
    {
        int at = 0;
        var top = Inside(message, Read(message, ref at, message.Length));
        var inner = top[2].Start;
        return Inside(message, Read(message, ref inner, top[2].End))[4].Start;
    }

    // Several at once; a v1 device fails the whole request over one unknown name, so it is asked one at a time.
    public Dictionary<string, SnmpValue> Get(params string[] oids)
    {
        var found = new Dictionary<string, SnmpValue>();
        foreach (var group in login.Version == "1" ? oids.Select(o => new[] { o }) : new[] { oids }.AsEnumerable())
            foreach (var v in Ask(0xA0, group)) if (!v.Missing) found[v.Oid] = v;
        return found;
    }

    // Everything under an OID, up to a limit, keyed by the rest of the OID.
    public List<KeyValuePair<string, SnmpValue>> Walk(string root, int most)
    {
        var found = new List<KeyValuePair<string, SnmpValue>>();
        var next = root;
        while (found.Count < most)
        {
            var v = Ask(0xA1, new[] { next }).FirstOrDefault();
            if (v == null || v.Tag >= 0x80 || !v.Oid.StartsWith(root + ".") || v.Oid == next) break;
            found.Add(new KeyValuePair<string, SnmpValue>(v.Oid.Substring(root.Length + 1), v));
            next = v.Oid;
        }
        return found;
    }

    // ---------- What a monitor reads ----------
    public class Row { public string Name, Value, Level; }
    public class Reading { public bool Warn; public string Detail; public List<Row> Rows = new List<Row>(); }

    public Reading Look(string oid)
    {
        var r = new Reading();
        var system = Get("1.3.6.1.2.1.1.1.0", "1.3.6.1.2.1.1.3.0", "1.3.6.1.2.1.1.5.0");
        var words = new List<string>();
        Action<string, string, string> row = (level, name, value) => r.Rows.Add(new Row { Level = level, Name = name, Value = value });
        SnmpValue v;
        if (system.TryGetValue("1.3.6.1.2.1.1.5.0", out v) && v.Text != "") row("", "Name", v.Text);
        if (system.TryGetValue("1.3.6.1.2.1.1.1.0", out v)) row("", "Description", v.Text.Length > 160 ? v.Text.Substring(0, 160) : v.Text);
        if (system.TryGetValue("1.3.6.1.2.1.1.3.0", out v))
        {
            var up = TimeSpan.FromMilliseconds(v.Number * 10d);
            var text = up.TotalDays >= 1 ? (int)up.TotalDays + " d " + up.Hours + " h" : up.Hours + " h " + up.Minutes + " min";
            row(up.TotalMinutes < 30 ? "warn" : "ok", "Up for", text);
            words.Add("up " + text);
        }
        if (oid.Length > 0)
        {
            var got = Get(oid).Values.FirstOrDefault();
            if (got == null) throw new SnmpException("The device has nothing at that OID");
            row("", oid, got.Text);
            words.Insert(0, got.Text.Length > 60 ? got.Text.Substring(0, 60) : got.Text);
            r.Detail = string.Join(" · ", words);
            return r;
        }

        // UPS (RFC 1628)
        var ups = Get("1.3.6.1.2.1.33.1.2.4.0", "1.3.6.1.2.1.33.1.2.3.0", "1.3.6.1.2.1.33.1.4.1.0");
        if (ups.TryGetValue("1.3.6.1.2.1.33.1.4.1.0", out v))
        {
            var battery = v.Number == 5;
            row(battery ? "bad" : "ok", "Power", battery ? "On battery" : v.Number == 3 ? "Mains" : v.Number == 4 ? "Bypass" : "Other");
            if (battery) { r.Warn = true; words.Insert(0, "on battery"); }
        }
        if (ups.TryGetValue("1.3.6.1.2.1.33.1.2.4.0", out v))
        {
            row(v.Number <= 25 ? "warn" : "ok", "Battery", v.Number + "%");
            words.Add("battery " + v.Number + "%");
            if (v.Number <= 25) r.Warn = true;
        }
        if (ups.TryGetValue("1.3.6.1.2.1.33.1.2.3.0", out v)) row("", "Run time left", v.Number + " min");

        // Printer supplies (RFC 3805)
        var names = Walk("1.3.6.1.2.1.43.11.1.1.6", 12);
        if (names.Count > 0)
        {
            var most = Walk("1.3.6.1.2.1.43.11.1.1.8", 12).ToDictionary(x => x.Key, x => x.Value.Number);
            var level = Walk("1.3.6.1.2.1.43.11.1.1.9", 12).ToDictionary(x => x.Key, x => x.Value.Number);
            var low = new List<string>();
            foreach (var supply in names)
            {
                long max, now;
                if (!most.TryGetValue(supply.Key, out max) || !level.TryGetValue(supply.Key, out now)) continue;
                var name = supply.Value.Text;
                if (name.Length > 60) name = name.Substring(0, 60);
                if (max <= 0 || now < 0) { row(now == 0 ? "warn" : "", name, now == -3 ? "Some left" : "Not reported"); continue; }
                var percent = (int)(100 * now / max);
                row(percent <= 10 ? "warn" : "ok", name, percent + "%");
                if (percent <= 10) low.Add(name + " " + percent + "%");
            }
            if (low.Count > 0) { r.Warn = true; words.Insert(0, "low: " + low[0] + (low.Count > 1 ? " +" + (low.Count - 1) : "")); }
        }

        // Network ports
        var ports = Walk("1.3.6.1.2.1.2.2.1.8", 64);
        if (ports.Count > 0)
        {
            var admin = Walk("1.3.6.1.2.1.2.2.1.7", 64).ToDictionary(x => x.Key, x => x.Value.Number);
            var labels = Walk("1.3.6.1.2.1.2.2.1.2", 64).ToDictionary(x => x.Key, x => x.Value.Text);
            var upCount = ports.Count(p => p.Value.Number == 1);
            words.Add(upCount + " of " + ports.Count + " ports up");
            foreach (var p in ports)
            {
                string label;
                if (!labels.TryGetValue(p.Key, out label)) label = "Port " + p.Key;
                long wanted;
                var off = admin.TryGetValue(p.Key, out wanted) && wanted != 1;
                row(p.Value.Number == 1 ? "ok" : "", label.Length > 60 ? label.Substring(0, 60) : label, p.Value.Number == 1 ? "Up" : off ? "Turned off" : "Down");
            }
        }
        r.Detail = words.Count > 0 ? string.Join(" · ", words) : "Answering";
        return r;
    }
}
