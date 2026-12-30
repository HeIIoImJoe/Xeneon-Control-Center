using System;
using System.Collections.Generic;
using System.Linq;
using System.Net;
using System.Net.Sockets;
using System.Threading;
using Windows.Devices.Bluetooth;
using Windows.Devices.Enumeration;

// ---------- Samsung Galaxy Buds: each earbud's battery, the case, noise control and sound settings ----------
// Talks to the Buds over their Bluetooth serial channel, the way Samsung's own apps do.
// Checked on Buds4 Pro: the Buds send their full status when the channel opens, but they say nothing
// back when a setting changes, so after each change the channel is reopened to read the result.

class BudsService : Service
{
    static readonly Guid Serial = new Guid("00001101-0000-1000-8000-00805F9B34FB");
    const byte StatusMsg = 0x60, ExtendedStatus = 0x61, NoiseUpdate = 0x77, NoiseSet = 0x78, Equalizer = 0x86, FindStart = 0xA0, FindStop = 0xA1;
    public static BudsService Instance;

    readonly object gate = new object(), connecting = new object();
    Socket socket;
    string name = "", lastError, busy; // busy: what holds the channel when another app has it
    bool failed; // the last try to open their channel did not work
    DateTime nextTry = DateTime.MinValue, statusAt = DateTime.MinValue;
    int left = -1, right = -1, caseLevel = -1, placeLeft, placeRight, noise = -1, eq = -1;
    bool finding;

    public BudsService() : base("buds", 2000) { Instance = this; }

    protected override object Read()
    {
        Ensure();
        return Current();
    }

    object Current()
    {
        lock (gate)
        {
            if (name == "") return null;
            if (socket == null) return J.O("name", name, "connected", false, "busy", busy, "failed", failed);
            return J.O("name", name, "connected", true, "left", Side(left, placeLeft), "right", Side(right, placeRight),
                "case", caseLevel > 0 ? (object)caseLevel : null, "noise", noise >= 0 ? (object)noise : null, "eq", eq >= 0 ? (object)eq : null, "finding", finding, "lasts", Lasts());
        }
    }

    // About how long the earbuds in use will last, in minutes: the sooner of the two, from how fast each has fallen while it
    // was read here (the controllers' own sum: not before 10 points and half an hour). null while that is not known.
    readonly Dictionary<string, ControllersService.Run> runs = new Dictionary<string, ControllersService.Run>();
    object Lasts()
    {
        var now = DateTime.UtcNow;
        var l = ControllersService.Left(runs, "L", left > 0 ? (object)left : null, placeLeft == 1 ? "discharging" : "", now);
        var r = ControllersService.Left(runs, "R", right > 0 ? (object)right : null, placeRight == 1 ? "discharging" : "", now);
        return l == null ? r : r == null ? l : Math.Min((int)l, (int)r);
    }

    static object Side(int level, int place)
    {
        if (place == 0 || level <= 0) return null; // that earbud is not connected
        return J.O("battery", level, "where", place == 1 ? "ear" : place == 3 ? "case" : "out");
    }

    // Battery readings for the Batteries tile: one per earbud and the case, in place of Windows' single number.
    public object[] Metrics()
    {
        lock (gate)
        {
            var list = new List<object>();
            if (socket == null || name == "") return list.ToArray();
            Action<string, string, int, int> add = (id, label, level, place) =>
            {
                if (place == 0 || level <= 0) return;
                list.Add(J.O("id", "bat:" + name + ":" + id, "name", name + " " + label + (place == 3 ? " (in case)" : ""), "value", (double)level, "unit", "%", "max", 100.0));
            };
            add("L", "L", left, placeLeft);
            add("R", "R", right, placeRight);
            add("case", "case", caseLevel, 1);
            return list.ToArray();
        }
    }

    // True when the Buds' own readings replace Windows' battery entry for this device name.
    public bool Owns(string device)
    {
        lock (gate) return socket != null && device == name && (left > 0 || right > 0);
    }

    // ---------- Connection ----------

    void Ensure()
    {
        lock (connecting)
        {
            lock (gate)
            {
                // A quiet channel for a long time is reopened, which also brings a fresh full status.
                if (socket != null && (DateTime.Now - statusAt).TotalMinutes < 10) return;
                if (DateTime.Now < nextTry) return;
                nextTry = DateTime.Now.AddSeconds(20);
            }
            Close();

            string found = null; ulong at = 0;
            var devices = Rt.Wait(DeviceInformation.FindAllAsync(BluetoothDevice.GetDeviceSelectorFromConnectionStatus(BluetoothConnectionStatus.Connected)), 15000);
            foreach (var d in devices.Where(d => d.Name.IndexOf("Buds", StringComparison.OrdinalIgnoreCase) >= 0))
            {
                using (var device = Rt.Wait(BluetoothDevice.FromIdAsync(d.Id)))
                    if (device != null) { found = device.Name; at = device.BluetoothAddress; break; }
            }
            if (found == null) { lock (gate) { name = ""; busy = null; failed = false; Reset(); } return; }

            var s = new Socket((AddressFamily)32, SocketType.Stream, (ProtocolType)3);
            try { s.Connect(new BluetoothEndPoint(at, Serial)); }
            catch (SocketException e)
            {
                s.Close();
                // Only one app at a time can hold the Buds' channel. When another one has it (usually Samsung's Galaxy
                // Buds app), say so instead of looking like a connection that never finishes.
                lock (gate) { name = found; busy = e.SocketErrorCode == SocketError.AddressAlreadyInUse ? Holder() : null; failed = true; }
                if (e.Message != lastError) Log.Write("buds: could not open the channel: " + e.Message);
                lastError = e.Message;
                return;
            }
            lock (gate) { socket = s; name = found; statusAt = DateTime.Now; lastError = null; busy = null; failed = false; }
            new Thread(() => Listen(s)) { IsBackground = true, Name = "buds reader" }.Start();
        }
    }

    static string Holder()
    {
        try
        {
            var list = System.Diagnostics.Process.GetProcessesByName("BudsManager");
            foreach (var p in list) p.Dispose();
            if (list.Length > 0) return "Galaxy Buds app";
        }
        catch (Exception) { }
        return "another app";
    }

    void Reset() { left = right = caseLevel = noise = eq = -1; placeLeft = placeRight = 0; finding = false; }

    void Close()
    {
        Socket s;
        lock (gate) { s = socket; socket = null; }
        if (s != null) try { s.Close(); } catch (Exception) { }
    }

    void Listen(Socket s)
    {
        var buffer = new List<byte>();
        var chunk = new byte[1024];
        try
        {
            while (true)
            {
                int n = s.Receive(chunk);
                if (n <= 0) break;
                buffer.AddRange(chunk.Take(n));
                byte id; byte[] payload;
                while (Frame.Take(buffer, out id, out payload)) Handle(id, payload);
            }
        }
        catch (SocketException) { }
        catch (ObjectDisposedException) { }
        lock (gate)
            if (socket == s) { socket = null; nextTry = DateTime.Now.AddSeconds(5); }
        Refresh();
    }

    void Handle(byte id, byte[] p)
    {
        lock (gate)
        {
            switch (id)
            {
                case ExtendedStatus:
                    if (p.Length < 13) return;
                    left = p[2]; right = p[3]; Place(p[6]); Case(p[7]); eq = p[9]; noise = p[12];
                    statusAt = DateTime.Now;
                    break;
                case StatusMsg:
                    if (p.Length < 7) return;
                    left = p[1]; right = p[2]; Place(p[5]); Case(p[6]);
                    statusAt = DateTime.Now;
                    break;
                case NoiseUpdate:
                    if (p.Length > 0) noise = p[0];
                    break;
                default: return;
            }
        }
        Refresh();
    }

    void Place(byte b) { placeLeft = b >> 4; placeRight = b & 15; }
    void Case(byte b) { if (b > 0 && b <= 100) caseLevel = b; } // 0 means "not known right now"

    // ---------- Controls ----------

    void Send(byte id, params byte[] payload)
    {
        Ensure();
        Socket s;
        lock (gate) s = socket;
        if (s == null) throw new InvalidOperationException("Your Galaxy Buds are not connected to this PC.");
        var data = Frame.Make(id, payload);
        s.Send(data);
    }

    // The Buds don't confirm a change, so reopen the channel and wait for the status they send.
    void Reread()
    {
        Thread.Sleep(400);
        DateTime before;
        lock (gate) { before = statusAt; nextTry = DateTime.MinValue; noise = -1; } // the old value must not pass for the new one
        Close();
        Ensure();
        for (int i = 0; i < 30; i++)
        {
            lock (gate) if (statusAt > before && socket != null && noise >= 0) break;
            Thread.Sleep(100);
        }
        Refresh();
    }

    public override object Do(string action, object a)
    {
        switch (action)
        {
            case "noise":
                var mode = (int)J.N(a, "value");
                if (mode < 0 || mode > 3) throw new ArgumentException("Unknown noise control.");
                Send(NoiseSet, (byte)mode);
                Reread();
                lock (gate)
                    if (noise < 0) throw new InvalidOperationException("Your Buds did not answer, so the change may not have been made.");
                    else if (noise != mode) throw new InvalidOperationException(mode == 1 || mode == 3
                        ? "Your Buds turned that down. Noise cancelling usually needs both earbuds in."
                        : "Your Buds did not change mode.");
                return null;
            case "eq":
                var preset = (int)J.N(a, "value");
                if (preset < 0 || preset > 5) throw new ArgumentException("Unknown equaliser preset.");
                Send(Equalizer, (byte)preset);
                Reread();
                return null;
            case "find":
                var on = J.B(a, "value");
                Send(on ? FindStart : FindStop);
                lock (gate) finding = on;
                Refresh();
                return null;
            case "state": return Current(); // straight after a change, before the next snapshot
            case "closeHolder":
                // Tapped by the person on the panel: closes Samsung's Galaxy Buds app (only that app, only when it runs),
                // then opens this app's channel straight away.
                var holders = System.Diagnostics.Process.GetProcessesByName("BudsManager");
                if (holders.Length == 0) throw new InvalidOperationException("The Galaxy Buds app is not running.");
                foreach (var p in holders)
                    using (p)
                    {
                        try { if (!p.CloseMainWindow() || !p.WaitForExit(3000)) { p.Kill(); p.WaitForExit(5000); } }
                        catch (Exception e) { throw new InvalidOperationException("Could not close the Galaxy Buds app: " + e.Message); }
                    }
                Log.Write("buds: closed the Galaxy Buds app (asked from the panel)");
                Thread.Sleep(1000); // Windows frees the channel a moment after the app ends
                lock (gate) { nextTry = DateTime.MinValue; busy = null; }
                Reread();
                return Current();
            case "reconnect":
                lock (gate) nextTry = DateTime.MinValue;
                Reread();
                lock (gate)
                    if (socket == null) throw new InvalidOperationException(name == "" ? "Your Galaxy Buds are not connected to this PC."
                        : busy != null ? "The Buds are in use by the " + busy + "." : "Your Buds still did not answer. Put them in the case, take them out and try again.");
                return null;
        }
        return base.Do(action, a);
    }
}

// Messages: 0xFD, length and flags (2 bytes), id, payload, CRC-16 of id and payload, 0xDD.
static class Frame
{
    public static byte[] Make(byte id, byte[] payload)
    {
        var body = new List<byte> { id };
        body.AddRange(payload);
        var crc = Crc(body, 0, body.Count);
        int length = body.Count + 2;
        var f = new List<byte> { 0xFD, (byte)length, (byte)(length >> 8) };
        f.AddRange(body);
        f.Add((byte)crc); f.Add((byte)(crc >> 8)); f.Add(0xDD);
        return f.ToArray();
    }

    // Takes the next whole message off the front of the buffer. Skips anything that is not one.
    public static bool Take(List<byte> buffer, out byte id, out byte[] payload)
    {
        id = 0; payload = null;
        while (true)
        {
            int start = buffer.IndexOf(0xFD);
            if (start < 0) { buffer.Clear(); return false; }
            if (start > 0) buffer.RemoveRange(0, start);
            if (buffer.Count < 4) return false;
            int length = (buffer[1] | buffer[2] << 8) & 0x3FF, total = length + 4;
            if (length < 3) { buffer.RemoveAt(0); continue; }
            if (buffer.Count < total) return false;
            int crc = buffer[total - 3] | buffer[total - 2] << 8;
            if (buffer[total - 1] != 0xDD || Crc(buffer, 3, length - 2) != crc) { buffer.RemoveAt(0); continue; }
            id = buffer[3];
            payload = buffer.Skip(4).Take(length - 3).ToArray();
            buffer.RemoveRange(0, total);
            return true;
        }
    }

    static int Crc(List<byte> data, int from, int count)
    {
        int crc = 0;
        for (int i = from; i < from + count; i++)
        {
            crc ^= data[i] << 8;
            for (int b = 0; b < 8; b++) crc = (crc & 0x8000) != 0 ? (crc << 1) ^ 0x1021 : crc << 1;
            crc &= 0xFFFF;
        }
        return crc;
    }
}

// A Bluetooth address and service for System.Net.Sockets (SOCKADDR_BTH); Windows finds the channel itself.
class BluetoothEndPoint : EndPoint
{
    readonly ulong address;
    readonly Guid service;
    public BluetoothEndPoint(ulong address, Guid service) { this.address = address; this.service = service; }
    public override AddressFamily AddressFamily { get { return (AddressFamily)32; } }
    public override SocketAddress Serialize()
    {
        var s = new SocketAddress((AddressFamily)32, 30);
        for (int i = 0; i < 8; i++) s[2 + i] = (byte)(address >> (8 * i));
        var g = service.ToByteArray();
        for (int i = 0; i < 16; i++) s[10 + i] = g[i];
        return s;
    }
    public override EndPoint Create(SocketAddress s) { return this; }
}
