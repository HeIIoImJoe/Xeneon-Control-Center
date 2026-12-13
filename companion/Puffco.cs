using System;
using System.Collections.Generic;
using System.IO;
using System.Linq;
using System.Security.Cryptography;
using System.Text;
using System.Threading;
using Windows.Devices.Bluetooth;
using Windows.Devices.Bluetooth.Advertisement;
using Windows.Devices.Bluetooth.GenericAttributeProfile;
using Windows.Devices.Enumeration;
using Windows.Foundation;
using Windows.Storage.Streams;

// ---------- Puffco Peak and Proxy: battery, state, heat profiles, stealth and lantern ----------
// Talks to the device the way puffco.app does over Web Bluetooth: the "Lorax" protocol (commands on one characteristic,
// replies and events as notifications), where every setting is a path such as /p/bat/soc. The command channel needs
// an encrypted link, which Windows only makes with a paired device, so each device is paired once, from the tile,
// while it is in pairing mode; after that the companion just connects (no setup and no phone app). Checked on a Peak
// Pro (firmware API 39) and a Proxy: pairing, unlock, reads, and profile, stealth, lantern and heat start/stop writes
// (heat on the Proxy). The Proxy sends scaled whole numbers instead of floats. Every write is made only when the owner taps.

partial class PuffcoService : Service
{
    const ushort CompanyId = 3075; // Puffco's Bluetooth company id
    static readonly HashSet<int> ProxyCodes = new HashSet<int> { 10, 11, 12, 13, 14, 17 }; // "toad" in puffco.app
    static readonly string[] States = { "Starting", "Starting", "Starting", "Off", "Asleep", "Ready", "Choosing temperature",
        "Preheating", "Heating", "Cooling down", "Showing version", "Showing battery", "Factory test", "Pairing" };
    static readonly string[] Charge = { "Charging", "Topping up", "Full", "Too warm to charge", "Not charging" };
    static readonly string SettingsFile = Path.Combine(Store.Dir, "puffco.json");

    class Seen { public ulong Address; public string Name = ""; public int Product = -1; public bool Bondable; public int Rssi; public DateTime At, Checked; public bool? Paired; }

    readonly object gate = new object(), linkGate = new object();
    readonly Dictionary<ulong, Seen> seen = new Dictionary<ulong, Seen>();
    BluetoothLEAdvertisementWatcher watcher;
    string radio = "";
    Lorax link;
    ulong chosen, linkAddress, finishPairing;
    DateTime nextTry = DateTime.MinValue, profilesAt = DateTime.MinValue, lastRead = DateTime.Now;
    string linkError, pairing;
    volatile bool pairingNow; // no scanning while pairing: an active scan can make LE pairing fail
    Dictionary<string, object> live;
    object[] profiles;
    readonly Timer idle;

    public PuffcoService() : base("puffco", 2000)
    {
        try { chosen = Convert.ToUInt64(J.S(J.Parse(File.ReadAllText(SettingsFile)), "device"), 16); } catch (Exception) { }
        LoadLibrary();
        // Off screen for two minutes: stop scanning and let go of the device, so the phone app can connect to it.
        idle = new Timer(_ => { if ((DateTime.Now - lastRead).TotalSeconds > 120) Sleep(); }, null, 30000, 30000);
    }

    protected override object Read()
    {
        lastRead = DateTime.Now;
        Listen();
        CheckPaired();
        Seen target = Target();
        if (target != null && target.Paired == true) Connect(target);
        Poll();
        return Current();
    }

    // ---------- Adverts: which devices are near, which are in pairing mode ----------

    void Listen()
    {
        lock (gate)
        {
            if (pairingNow || watcher != null && watcher.Status == BluetoothLEAdvertisementWatcherStatus.Started) return;
            try
            {
                var w = new BluetoothLEAdvertisementWatcher { ScanningMode = BluetoothLEScanningMode.Active };
                w.Received += OnAdvert;
                w.Start();
                watcher = w;
                radio = "";
            }
            catch (Exception e) { radio = "Bluetooth is off or missing"; watcher = null; Log.Write("puffco: scan: " + e.Message); }
        }
    }

    void OnAdvert(BluetoothLEAdvertisementWatcher s, BluetoothLEAdvertisementReceivedEventArgs e)
    {
        var a = e.Advertisement;
        byte[] data = null;
        foreach (var m in a.ManufacturerData) if (m.CompanyId == CompanyId) data = Bytes(m.Data);
        lock (gate)
        {
            Seen d;
            if (!seen.TryGetValue(e.BluetoothAddress, out d))
            {
                if (data == null) return; // a scan response carries the name only: wait for the advert that says Puffco
                d = seen[e.BluetoothAddress] = new Seen { Address = e.BluetoothAddress };
            }
            if (!string.IsNullOrEmpty(a.LocalName)) d.Name = a.LocalName;
            // Version 1 and 2 adverts: [version, connectability (2 = pairing mode), product code, ...].
            if (data != null && data.Length >= 3 && (data[0] == 1 || data[0] == 2)) { d.Bondable = data[1] == 2; d.Product = data[2]; }
            d.Rssi = e.RawSignalStrengthInDBm;
            d.At = DateTime.Now;
        }
    }

    void CheckPaired()
    {
        List<Seen> unknown;
        var now = DateTime.Now;
        // Asked again each minute, so pairing or removing it in Windows Settings shows too.
        lock (gate) unknown = seen.Values.Where(d => d.Paired == null || (now - d.Checked).TotalSeconds > 60).ToList();
        foreach (var d in unknown)
        {
            try
            {
                using (var dev = Rt.Wait(BluetoothLEDevice.FromBluetoothAddressAsync(d.Address), 10000))
                    lock (gate) { d.Paired = dev != null && dev.DeviceInformation.Pairing.IsPaired; d.Checked = now; }
            }
            catch (Exception) { }
        }
    }

    Seen Target()
    {
        lock (gate)
        {
            Seen d;
            if (chosen != 0 && seen.TryGetValue(chosen, out d)) return d;
            if (chosen != 0) return null; // the chosen one is not near (or asleep)
            // Any paired one: finish a fresh pairing, then keep a live link, then the strongest seen lately.
            if (finishPairing != 0 && seen.TryGetValue(finishPairing, out d) && d.Paired == true) return d;
            if (link != null && link.Alive && seen.TryGetValue(linkAddress, out d)) return d;
            var now = DateTime.Now;
            return seen.Values.Where(x => x.Paired == true && (now - x.At).TotalMinutes < 2).OrderByDescending(x => x.Rssi).FirstOrDefault();
        }
    }

    static bool IsProxy(Seen d) { return d != null && ProxyCodes.Contains(d.Product); }
    static string ProductName(Seen d) { return d.Product < 0 ? "Puffco" : IsProxy(d) ? "Proxy" : "Peak Pro"; }

    // ---------- The link ----------

    void Connect(Seen target)
    {
        lock (linkGate)
        {
            if (link != null && link.Alive && linkAddress == target.Address) return;
            if (link != null) { link.Dispose(); link = null; live = null; profiles = null; }
            if (DateTime.Now < nextTry) return;
            nextTry = DateTime.Now.AddSeconds(15);
            try
            {
                link = Lorax.Open(target.Address, IsProxy(target));
                linkAddress = target.Address;
                linkError = null;
                profilesAt = lightsAt = DateTime.MinValue;
                if (finishPairing == target.Address)
                {
                    // Pairing done: tell it to stop the pairing animation, as puffco.app does.
                    finishPairing = 0;
                    try { link.Write("/p/app/bt/tba", new byte[] { 1 }); } catch (Exception) { }
                }
            }
            catch (Exception e)
            {
                if (link != null) link.Dispose();
                link = null;
                if (e.Message != linkError) Log.Write("puffco: connect: " + e.Message);
                linkError = e.Message;
            }
        }
    }

    void Poll()
    {
        lock (linkGate)
        {
            if (link == null) return;
            try
            {
                var l = link;
                var v = J.O(
                    "state", l.U8("/p/app/stat/id"),
                    "battery", l.Num("/p/bat/soc", 100),
                    "charge", l.U8("/p/bat/chg/stat"),
                    "heater", l.Num(l.Proxy ? "/p/app/htr/temp" : "/p/htr/temp", 10),
                    "elapsed", l.Num("/p/app/stat/elap", 200),
                    "total", l.Num("/p/app/stat/tott", 200),
                    "dabs", l.Num("/p/app/info/drem", 256),
                    "profile", l.I8("/p/app/hcs"),
                    "stealth", l.U8("/u/app/ui/stlm"),
                    "lantern", l.Num("/p/app/ltrn/remt", 200));
                if ((DateTime.Now - profilesAt).TotalSeconds > 30 || profiles == null)
                {
                    var list = new List<object>();
                    for (int i = 0; i < 4; i++)
                        list.Add(J.O("name", l.Text("/u/app/hc/" + i + "/name"), "temp", l.Num("/u/app/hc/" + i + "/temp", 10), "time", l.Num("/u/app/hc/" + i + "/time", 200)));
                    profiles = list.ToArray();

                    profilesAt = DateTime.Now;
                }
                if (lightsAt == DateTime.MinValue || (DateTime.Now - lightsAt).TotalMinutes > 5) { ReadLights(l); lightsAt = DateTime.Now; }
                live = v;
            }
            catch (Exception e)
            {
                Log.Write("puffco: lost the device: " + e.Message);
                link.Dispose(); link = null; live = null;
                nextTry = DateTime.Now.AddSeconds(5);
            }
        }
    }

    void Sleep()
    {
        lock (gate)
        {
            if (watcher != null) { try { watcher.Received -= OnAdvert; watcher.Stop(); } catch (Exception) { } watcher = null; }
        }
        lock (linkGate) { if (link != null) { link.Dispose(); link = null; live = null; } }
    }

    object Current()
    {
        lock (gate) lock (linkGate)
        {
            var now = DateTime.Now;
            var devices = seen.Values.Where(d => (now - d.At).TotalMinutes < 2 || d.Address == linkAddress && link != null)
                .OrderByDescending(d => d.Paired == true).ThenByDescending(d => d.Rssi)
                .Select(d => (object)J.O("address", d.Address.ToString("X12"), "name", d.Name, "product", ProductName(d), "pairingMode", d.Bondable,
                    "paired", d.Paired == true, "active", link != null && d.Address == linkAddress)).ToArray();
            Dictionary<string, object> device = null;
            if (link != null && live != null)
            {
                Seen d; seen.TryGetValue(linkAddress, out d);
                var state = live["state"] is int ? (int)live["state"] : -1;
                var charge = live["charge"] is int ? (int)live["charge"] : -1;
                var lantern = live["lantern"] is double && (double)live["lantern"] > 0 && !double.IsInfinity((double)live["lantern"]);
                device = J.O("address", linkAddress.ToString("X12"), "name", d != null ? d.Name : "", "product", d != null ? ProductName(d) : "Puffco",
                    "state", state >= 0 && state < States.Length ? States[state] : "", "heating", state >= 7 && state <= 9, "stateId", state,
                    "battery", Finite(live["battery"]), "charging", charge >= 0 && charge <= 3, "chargeText", charge >= 0 && charge < Charge.Length ? Charge[charge] : "",
                    "heater", Finite(live["heater"]), "elapsed", Finite(live["elapsed"]), "total", Finite(live["total"]), "dabs", Finite(live["dabs"]),
                    "profile", live["profile"], "stealth", live["stealth"] is int && (int)live["stealth"] == 1, "lantern", lantern, "profiles", profiles);
            }
            var snapshot = J.O("devices", devices, "device", device, "chosen", chosen == 0 ? "" : chosen.ToString("X12"),
                "radio", radio, "error", link == null ? linkError : null, "pairing", pairing);
            AddLibrary(snapshot, device, link != null && link.Proxy, live != null ? live["profile"] : null);
            return snapshot;
        }
    }

    static object Finite(object v) { return v is double && (double.IsInfinity((double)v) || double.IsNaN((double)v)) ? null : v; }

    // ---------- Taps ----------

    public override object Do(string action, object args)
    {
        switch (action)
        {
            case "state": return Current();
            case "use":
            {
                var a = J.S(args, "address");
                lock (gate) chosen = a == "" ? 0 : Convert.ToUInt64(a, 16);
                try { File.WriteAllText(SettingsFile, J.Text(J.O("device", a))); } catch (Exception) { }
                lock (linkGate) { if (link != null) { link.Dispose(); link = null; live = null; } nextTry = DateTime.MinValue; }
                Refresh();
                return true;
            }
            case "pair": return Pair(Convert.ToUInt64(J.S(args, "address"), 16));
            case "profile": return Write("/p/app/hcs", new[] { (byte)(sbyte)Math.Max(0, Math.Min(3, (int)J.N(args, "index"))) });
            case "stealth": return Write("/u/app/ui/stlm", new[] { (byte)(J.B(args, "on") ? 1 : 0) });
            case "heat":
                // Start uses the selected profile; stop aborts and returns to ready, as puffco.app does.
                if (J.B(args, "on")) return Write("/p/app/mc", new byte[] { 7 });
                Write("/p/app/mc", new byte[] { 8 });
                return Write("/p/app/mc", new byte[] { 2 });
            case "lantern":
                if (!J.B(args, "on")) return Write("/p/app/ltrn/cmd", new byte[] { 0 });
                Write("/p/app/ltrn/cmd", new byte[] { 1 });
                lock (linkGate) return link == null ? (object)false : Write("/p/app/ltrn/time", link.Encode(7200, 200));
        }
        object more;
        if (DoLibrary(action, args, out more)) return more;
        return base.Do(action, args);
    }

    object Write(string path, byte[] data)
    {
        lock (linkGate)
        {
            if (link == null) throw new InvalidOperationException("Your Puffco is not connected.");
            link.Write(path, data);
        }
        Refresh();
        return true;
    }

    // Pairs with Windows once, with no Windows dialog: the device must be in pairing mode (its advert says so).
    object Pair(ulong address)
    {
        lock (gate)
        {
            if (pairingNow) return "Already pairing";
            pairing = "Pairing...";
            pairingNow = true;
            if (watcher != null) { try { watcher.Received -= OnAdvert; watcher.Stop(); } catch (Exception) { } watcher = null; }
        }
        Refresh();
        string result = "Pairing failed";
        try
        {
            using (var dev = Rt.Wait(BluetoothLEDevice.FromBluetoothAddressAsync(address), 15000))
            {
                if (dev == null) throw new InvalidOperationException("The device is not in range.");
                if (dev.DeviceInformation.Pairing.IsPaired) result = "Already paired";
                else
                {
                    var custom = dev.DeviceInformation.Pairing.Custom;
                    TypedEventHandler<DeviceInformationCustomPairing, DevicePairingRequestedEventArgs> accept = (s, a) => a.Accept();
                    custom.PairingRequested += accept;
                    try
                    {
                        // Some devices refuse one protection level and take another; try the usual one first.
                        foreach (var level in new[] { DevicePairingProtectionLevel.Default, DevicePairingProtectionLevel.Encryption, DevicePairingProtectionLevel.None })
                        {
                            var r = Rt.Wait(custom.PairAsync(DevicePairingKinds.ConfirmOnly | DevicePairingKinds.ConfirmPinMatch | DevicePairingKinds.DisplayPin, level), 45000);
                            Log.Write("puffco: pair (" + level + "): " + r.Status);
                            if (r.Status == DevicePairingResultStatus.Paired || r.Status == DevicePairingResultStatus.AlreadyPaired) { result = "Paired"; break; }
                            result = "Pairing failed: " + r.Status;
                            if (r.Status == DevicePairingResultStatus.PairingCanceled || r.Status == DevicePairingResultStatus.RejectedByHandler) break;
                        }
                    }
                    finally { custom.PairingRequested -= accept; }
                }
            }
        }
        catch (Exception e) { result = "Pairing failed: " + e.Message; }
        finally { pairingNow = false; }
        Log.Write("puffco: " + result);
        lock (gate)
        {
            pairing = result;
            Seen d;
            if (seen.TryGetValue(address, out d)) d.Paired = null; // read again
            if (result == "Paired") finishPairing = address; // connect to it once to end its pairing animation; the choice of device stays as it was
        }
        lock (linkGate) nextTry = DateTime.MinValue;
        Refresh();
        return result;
    }

    static byte[] Bytes(IBuffer b)
    {
        if (b == null) return new byte[0];
        var a = new byte[b.Length];
        DataReader.FromBuffer(b).ReadBytes(a);
        return a;
    }

    // ---------- Lorax: one connection to one device ----------

    sealed class Lorax : IDisposable
    {
        static readonly Guid Service = new Guid("e276967f-ea8a-478a-a92e-d78f5dd15dd5"), Command = new Guid("60133d5c-5727-4f2c-9697-d842c5292a3c"),
            Reply = new Guid("8dc5ec05-8f7d-45ad-99db-3fbde65dbd9c");
        // AccessUnlocker.userKeys.lorax in puffco.app's public code: unlock key = SHA-256(this + 16-byte seed), first 16 bytes.
        static readonly byte[] AppKey = Convert.FromBase64String("ZMZFYlbyb1scoSc3pd1x+w==");

        BluetoothLEDevice dev;
        GattSession session;
        GattDeviceService service;
        GattCharacteristic command, reply;
        readonly Dictionary<ushort, byte[]> replies = new Dictionary<ushort, byte[]>();
        ushort seq;
        volatile bool broken;
        int maxPayload = 64;
        public bool Proxy;

        public bool Alive { get { return !broken && dev != null && dev.ConnectionStatus == BluetoothConnectionStatus.Connected; } }

        public static Lorax Open(ulong address, bool proxy)
        {
            var l = new Lorax { Proxy = proxy };
            try { l.Start(address); return l; }
            catch { l.Dispose(); throw; }
        }

        void Start(ulong address)
        {
            dev = Rt.Wait(BluetoothLEDevice.FromBluetoothAddressAsync(address), 15000);
            if (dev == null) throw new InvalidOperationException("not in range");
            dev.ConnectionStatusChanged += OnStatus;
            session = Rt.Wait(GattSession.FromDeviceIdAsync(dev.BluetoothDeviceId), 15000);
            session.MaintainConnection = true;
            var services = Rt.Wait(dev.GetGattServicesForUuidAsync(Service, BluetoothCacheMode.Uncached), 20000);
            if (services.Status != GattCommunicationStatus.Success || services.Services.Count == 0) throw new InvalidOperationException("no Lorax service (" + services.Status + ")");
            service = services.Services[0];
            for (int i = 1; i < services.Services.Count; i++) services.Services[i].Dispose();
            var s = service;
            command = Char(s, Command);
            reply = Char(s, Reply);
            reply.ValueChanged += OnReply;
            var sub = Rt.Wait(reply.WriteClientCharacteristicConfigurationDescriptorAsync(GattClientCharacteristicConfigurationDescriptorValue.Notify), 10000);
            if (sub != GattCommunicationStatus.Success) throw new InvalidOperationException("could not subscribe (" + sub + ")");
            var limits = Send(2, new byte[0]);
            if (limits.Length >= 2) maxPayload = BitConverter.ToUInt16(limits, 0);
            var seed = Send(0, new byte[0]);
            if (seed.Length != 16) throw new InvalidOperationException("bad access seed");
            var both = AppKey.Concat(seed).ToArray();
            byte[] hash;
            using (var sha = SHA256.Create()) hash = sha.ComputeHash(both);
            Send(1, hash.Take(16).ToArray());
        }

        static GattCharacteristic Char(GattDeviceService s, Guid id)
        {
            var r = Rt.Wait(s.GetCharacteristicsForUuidAsync(id, BluetoothCacheMode.Uncached), 10000);
            if (r.Status != GattCommunicationStatus.Success || r.Characteristics.Count == 0) throw new InvalidOperationException("characteristic missing (" + r.Status + ")");
            return r.Characteristics[0];
        }

        void OnStatus(BluetoothLEDevice d, object o) { if (d.ConnectionStatus != BluetoothConnectionStatus.Connected) broken = true; }

        void OnReply(GattCharacteristic c, GattValueChangedEventArgs a)
        {
            var b = Bytes(a.CharacteristicValue);
            if (b.Length < 3) return;
            lock (replies) { replies[(ushort)(b[0] | b[1] << 8)] = b; Monitor.PulseAll(replies); }
        }

        // A reply's error code: 2 = no such path (this model or firmware does not have it).
        public class LoraxError : Exception { public readonly int Code; public LoraxError(int code) : base("Lorax error " + code) { Code = code; } }

        public byte[] Send(byte op, byte[] payload)
        {
            ushort id;
            lock (replies) id = seq++;
            var pkt = new byte[3 + payload.Length];
            pkt[0] = (byte)id; pkt[1] = (byte)(id >> 8); pkt[2] = op;
            Array.Copy(payload, 0, pkt, 3, payload.Length);
            var w = new DataWriter();
            w.WriteBytes(pkt);
            var status = Rt.Wait(command.WriteValueWithResultAsync(w.DetachBuffer(), GattWriteOption.WriteWithoutResponse), 5000);
            if (status.Status != GattCommunicationStatus.Success) { broken = true; throw new InvalidOperationException("write " + status.Status); }
            byte[] r = null;
            lock (replies)
            {
                var until = DateTime.UtcNow.AddMilliseconds(2000);
                while (!replies.TryGetValue(id, out r))
                {
                    var left = until - DateTime.UtcNow;
                    if (left <= TimeSpan.Zero) break;
                    Monitor.Wait(replies, left);
                }
                replies.Remove(id);
            }
            if (r == null) { broken = true; throw new TimeoutException("no reply"); }
            if (r[2] != 0) throw new LoraxError(r[2]);
            return r.Skip(3).ToArray();
        }

        // ReadShort (16): offset u16, size u16, path.
        public byte[] Read(string path, int size)
        {
            size = Math.Min(size, maxPayload);
            var p = Encoding.UTF8.GetBytes(path);
            var payload = new byte[4 + p.Length];
            payload[2] = (byte)size; payload[3] = (byte)(size >> 8);
            Array.Copy(p, 0, payload, 4, p.Length);
            return Send(16, payload);
        }

        // A value longer than one reply (a light program): read on from where the last part ended until a short part.
        public byte[] ReadAll(string path)
        {
            var all = new List<byte>();
            while (all.Count < 4096)
            {
                var p = Encoding.UTF8.GetBytes(path);
                var payload = new byte[4 + p.Length];
                payload[0] = (byte)all.Count; payload[1] = (byte)(all.Count >> 8);
                payload[2] = (byte)maxPayload; payload[3] = (byte)(maxPayload >> 8);
                Array.Copy(p, 0, payload, 4, p.Length);
                var part = Maybe(() => Send(16, payload));
                if (part == null) return all.Count > 0 ? all.ToArray() : null;
                all.AddRange(part);
                if (part.Length < maxPayload || part.Length == 0) break;
            }
            return all.ToArray();
        }

        public byte[] Raw(string path, int size) { return Maybe(() => Read(path, size)); }

        // WriteShort flag: replace the whole value (strings and light programs), as puffco.app does.
        public const byte Truncate = 4;

        // A whole value of any length (a mood light is ~700 bytes): one WriteShort when it fits, otherwise as puffco.app
        // does: Stat (18) for the old size, Open (32) the path (truncating when the old one was longer), Write (34) the
        // parts at their offsets, Close (38).
        public void WriteLong(string path, byte[] data)
        {
            var p = Encoding.UTF8.GetBytes(path);
            if (3 + p.Length + 1 + data.Length <= maxPayload) { Write(path, data, Truncate); return; }
            var stat = Send(18, p);
            var old = stat.Length >= 4 ? BitConverter.ToUInt32(stat, 0) : uint.MaxValue;
            var open = Send(32, new[] { old > data.Length ? Truncate : (byte)0 }.Concat(p).ToArray());
            if (open.Length < 2) throw new InvalidOperationException("could not open " + path);
            var handle = BitConverter.ToUInt16(open, 0);
            try
            {
                var part = Math.Max(1, maxPayload - 4);
                for (int at = 0; at < data.Length; at += part)
                {
                    var n = Math.Min(part, data.Length - at);
                    var payload = new byte[4 + n];
                    payload[0] = (byte)handle; payload[1] = (byte)(handle >> 8);
                    payload[2] = (byte)at; payload[3] = (byte)(at >> 8);
                    Array.Copy(data, at, payload, 4, n);
                    Send(34, payload);
                }
            }
            finally { try { Send(38, new[] { (byte)handle, (byte)(handle >> 8) }); } catch (Exception) { } }
        }

        // WriteShort (17): offset u16, flags u8, path, 0, data.
        public void Write(string path, byte[] data) { Write(path, data, 0); }

        public void Write(string path, byte[] data, byte flags)
        {
            var p = Encoding.UTF8.GetBytes(path);
            var payload = new byte[3 + p.Length + 1 + data.Length];
            payload[2] = flags;
            Array.Copy(p, 0, payload, 3, p.Length);
            Array.Copy(data, 0, payload, 4 + p.Length, data.Length);
            Send(17, payload);
        }

        // A path this device does not have reads as null; anything else wrong is a lost link.
        T Maybe<T>(Func<T> read) where T : class
        {
            try { return read(); }
            catch (LoraxError e) { if (e.Code == 2 || e.Code == 22 || e.Code == 1) return null; throw; }
        }

        public object U8(string path) { var b = Maybe(() => Read(path, 1)); return b != null && b.Length >= 1 ? (object)(int)b[0] : null; }
        public object I8(string path) { var b = Maybe(() => Read(path, 1)); return b != null && b.Length >= 1 ? (object)(int)(sbyte)b[0] : null; }
        public string Text(string path) { var b = Maybe(() => Read(path, 32)); return b == null ? "" : Encoding.UTF8.GetString(b).TrimEnd('\0'); }

        // The Peak family sends floats; the Proxy sends whole numbers multiplied by a per-value scale.
        public object Num(string path, double proxyScale)
        {
            var b = Maybe(() => Read(path, 4));
            if (b == null || b.Length < 4) return null;
            if (!Proxy) return (double)BitConverter.ToSingle(b, 0);
            var n = BitConverter.ToInt32(b, 0);
            return n == int.MinValue || n == int.MaxValue ? null : (object)(n / proxyScale); // the Proxy sends int.MinValue for "not set"
        }

        public byte[] Encode(double value, double proxyScale)
        {
            return Proxy ? BitConverter.GetBytes((int)Math.Round(value * proxyScale)) : BitConverter.GetBytes((float)value);
        }

        public void Dispose()
        {
            broken = true;
            try { if (reply != null) { reply.ValueChanged -= OnReply; Rt.Wait(reply.WriteClientCharacteristicConfigurationDescriptorAsync(GattClientCharacteristicConfigurationDescriptorValue.None), 2000); } } catch (Exception) { }
            try { if (dev != null) dev.ConnectionStatusChanged -= OnStatus; } catch (Exception) { }
            try { if (service != null) service.Dispose(); } catch (Exception) { }
            try { if (session != null) session.Dispose(); } catch (Exception) { }
            try { if (dev != null) dev.Dispose(); } catch (Exception) { }
            session = null; dev = null; service = null; command = null; reply = null;
        }
    }
}
