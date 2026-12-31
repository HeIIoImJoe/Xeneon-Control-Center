using System;
using System.Collections.Generic;
using System.IO;
using System.Media;
using System.Runtime.InteropServices;
using System.Threading;

// ---------- Alert sounds: played on this PC when a pop-up shows on the panel (parcels, food, doorbell, timers...) ----------
// The widget asks for a sound by name; the sounds are made in code (SoundSynth.cs), so nothing is downloaded. Every
// screen showing the same alert asks for it, so one key is played once within a few seconds.

class SoundService : Service
{
    public SoundService() : base("sounds", 600000) { }

    static readonly string[] Names = AllNames();
    static string[] AllNames()
    {
        var all = new List<string>(SoundSynth.Names);
        all.Add("windows");
        return all.ToArray();
    }
    readonly Dictionary<string, DateTime> recent = new Dictionary<string, DateTime>();
    readonly Dictionary<string, byte[]> made = new Dictionary<string, byte[]>();
    // Each sound waiting to play, with the speaker it was asked for (null: the one chosen under Sounds).
    readonly Queue<KeyValuePair<byte[], string>> waiting = new Queue<KeyValuePair<byte[], string>>();
    readonly object gate = new object();
    Thread player;

    protected override object Read() { return J.O("sounds", Names); }

    public override object Do(string action, object args)
    {
        if (action != "play") return base.Do(action, args);
        string name = J.S(args, "sound");
        if (Array.IndexOf(Names, name) < 0) throw new ArgumentException("Unknown sound: " + name);
        int volume = J.Get(args, "volume") == null ? 70 : (int)Math.Max(5, Math.Min(100, J.N(args, "volume")));
        string key = J.S(args, "key");
        bool test = key.StartsWith("test:");
        if (Muted && !test) return false; // every alert sound is switched off under Sounds
        // A Test in the editor names the speaker on screen, which may not be saved yet; alerts use the saved one.
        string device = test && J.Get(args, "device") != null ? J.S(args, "device") : null;
        lock (gate)
        {
            var now = DateTime.UtcNow;
            DateTime at;
            if (key != "" && recent.TryGetValue(key, out at) && (now - at).TotalSeconds < 5) return false;
            if (key != "") recent[key] = now;
            if (recent.Count > 200) recent.Clear();
            if (waiting.Count >= 3) return false; // a burst of alerts: no need to queue every chime
        }
        // Made outside the lock: a long sound takes a moment the first time, and the player should not wait on it.
        byte[] wav;
        string id = name + ":" + volume;
        lock (gate) made.TryGetValue(id, out wav);
        if (wav == null)
        {
            wav = Make(name, volume / 100.0);
            if (wav == null) return false;
            lock (gate)
            {
                if (made.Count >= 40) made.Clear(); // many volumes tried in the editor: start the cache again
                made[id] = wav;
            }
        }
        lock (gate)
        {
            waiting.Enqueue(new KeyValuePair<byte[], string>(wav, device));
            Monitor.PulseAll(gate);
            if (player == null) { player = new Thread(Play) { IsBackground = true, Name = "sounds" }; player.Start(); }
        }
        return true;
    }

    void Play()
    {
        while (true)
        {
            KeyValuePair<byte[], string> next;
            lock (gate) { while (waiting.Count == 0) Monitor.Wait(gate); next = waiting.Dequeue(); }
            try { Out(next.Key, next.Value); }
            catch (Exception e) { Log.Write("sounds: " + e.Message); }
        }
    }

    // ---------- Where sounds play: Windows' default speaker, or the one chosen under Sounds ----------

    public static bool Muted { get { var v = J.Get(Store.Config, "sounds.off"); return v is bool && (bool)v; } }

    // Plays a WAV and waits for it to end. Sticky-note reminders use this too, so they follow the chosen speaker.
    public static void Out(byte[] wav) { Out(wav, null); }

    // device: a speaker's endpoint id, "" for Windows' default, null for the one chosen under Sounds.
    static void Out(byte[] wav, string device)
    {
        if (device == null) device = J.S(Store.Config, "sounds.device");
        if (device != "")
        {
            int index = WaveIndex(device);
            if (index >= 0 && WaveOutPlay(index, wav)) return;
        }
        using (var ms = new MemoryStream(wav)) using (var p = new SoundPlayer(ms)) p.PlaySync();
    }

    [StructLayout(LayoutKind.Sequential)] struct WaveFormat { public short Tag, Channels; public int Rate, BytesPerSecond; public short Align, Bits, Extra; }
    [StructLayout(LayoutKind.Sequential)] struct WaveHeader { public IntPtr Data; public int Length, Recorded; public IntPtr User; public int Flags, Loops; public IntPtr Next, Reserved; }
    [DllImport("winmm.dll")] static extern int waveOutGetNumDevs();
    [DllImport("winmm.dll")] static extern int waveOutMessage(IntPtr device, int msg, IntPtr a, IntPtr b);
    [DllImport("winmm.dll")] static extern int waveOutOpen(out IntPtr handle, int device, ref WaveFormat format, IntPtr callback, IntPtr instance, int flags);
    [DllImport("winmm.dll")] static extern int waveOutPrepareHeader(IntPtr handle, IntPtr header, int size);
    [DllImport("winmm.dll")] static extern int waveOutUnprepareHeader(IntPtr handle, IntPtr header, int size);
    [DllImport("winmm.dll")] static extern int waveOutWrite(IntPtr handle, IntPtr header, int size);
    [DllImport("winmm.dll")] static extern int waveOutReset(IntPtr handle);
    [DllImport("winmm.dll")] static extern int waveOutClose(IntPtr handle);

    public static bool Connected(string endpoint) { return WaveIndex(endpoint) >= 0; }

    // The old wave-out number of a speaker, found by its Windows endpoint id (the same id the audio tile lists).
    static int WaveIndex(string endpoint)
    {
        for (int i = 0; i < waveOutGetNumDevs(); i++)
        {
            var size = Marshal.AllocHGlobal(4);
            try
            {
                if (waveOutMessage((IntPtr)i, 0x0812, size, IntPtr.Zero) != 0) continue; // DRV_QUERYFUNCTIONINSTANCEIDSIZE
                int bytes = Marshal.ReadInt32(size);
                var text = Marshal.AllocHGlobal(bytes);
                try
                {
                    if (waveOutMessage((IntPtr)i, 0x0811, text, (IntPtr)bytes) != 0) continue; // DRV_QUERYFUNCTIONINSTANCEID
                    if (string.Equals(Marshal.PtrToStringUni(text), endpoint, StringComparison.OrdinalIgnoreCase)) return i;
                }
                finally { Marshal.FreeHGlobal(text); }
            }
            finally { Marshal.FreeHGlobal(size); }
        }
        return -1;
    }

    // Plain PCM WAV on one wave-out device; false when the file or the device will not do, so the caller falls back.
    static bool WaveOutPlay(int device, byte[] wav)
    {
        int at = 12, data = -1, size = 0;
        var format = new WaveFormat();
        bool haveFormat = false;
        while (at + 8 <= wav.Length)
        {
            string id = System.Text.Encoding.ASCII.GetString(wav, at, 4);
            int len = BitConverter.ToInt32(wav, at + 4);
            if (id == "fmt " && len >= 16)
            {
                format.Tag = BitConverter.ToInt16(wav, at + 8); format.Channels = BitConverter.ToInt16(wav, at + 10);
                format.Rate = BitConverter.ToInt32(wav, at + 12); format.BytesPerSecond = BitConverter.ToInt32(wav, at + 16);
                format.Align = BitConverter.ToInt16(wav, at + 20); format.Bits = BitConverter.ToInt16(wav, at + 22);
                haveFormat = format.Tag == 1;
            }
            if (id == "data") { data = at + 8; size = Math.Min(len, wav.Length - data); break; }
            at += 8 + len + (len & 1);
        }
        if (!haveFormat || data < 0 || size <= 0) return false;
        IntPtr handle;
        if (waveOutOpen(out handle, device, ref format, IntPtr.Zero, IntPtr.Zero, 0) != 0) return false;
        int headerSize = Marshal.SizeOf(typeof(WaveHeader));
        IntPtr buffer = Marshal.AllocHGlobal(size), header = Marshal.AllocHGlobal(headerSize);
        try
        {
            Marshal.Copy(wav, data, buffer, size);
            Marshal.StructureToPtr(new WaveHeader { Data = buffer, Length = size }, header, false);
            if (waveOutPrepareHeader(handle, header, headerSize) != 0) return false;
            int flags = (int)Marshal.OffsetOf(typeof(WaveHeader), "Flags");
            if (waveOutWrite(handle, header, headerSize) == 0)
            {
                var until = DateTime.UtcNow.AddSeconds(2 + size / (double)Math.Max(1, format.BytesPerSecond));
                while ((Marshal.ReadInt32(header, flags) & 1) == 0 && DateTime.UtcNow < until) Thread.Sleep(20); // WHDR_DONE
            }
            waveOutReset(handle);
            waveOutUnprepareHeader(handle, header, headerSize);
            return true;
        }
        finally { waveOutClose(handle); Marshal.FreeHGlobal(header); Marshal.FreeHGlobal(buffer); }
    }

    // ---------- The sounds ----------

    static byte[] Make(string name, double volume)
    {
        if (name == "windows") return Windows(volume);
        var sound = SoundSynth.Render(name);
        return sound == null ? null : SoundSynth.Wav(sound, volume);
    }

    // Windows' own notification sound, at the chosen volume where the file is plain 16-bit sound.
    static byte[] Windows(double volume)
    {
        string media = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.Windows), "Media");
        foreach (var file in new[] { "Windows Notify System Generic.wav", "Windows Notify.wav", "notify.wav" })
        {
            string path = Path.Combine(media, file);
            if (!File.Exists(path)) continue;
            var wav = File.ReadAllBytes(path);
            try { Scale(wav, volume); } catch { }
            return wav;
        }
        return null;
    }

    static void Scale(byte[] wav, double volume)
    {
        int at = 12, bits = 0, data = -1, size = 0;
        while (at + 8 <= wav.Length)
        {
            string id = System.Text.Encoding.ASCII.GetString(wav, at, 4);
            int len = BitConverter.ToInt32(wav, at + 4);
            if (id == "fmt ") { if (BitConverter.ToInt16(wav, at + 8) != 1) return; bits = BitConverter.ToInt16(wav, at + 22); }
            if (id == "data") { data = at + 8; size = Math.Min(len, wav.Length - data); break; }
            at += 8 + len + (len & 1);
        }
        if (bits != 16 || data < 0) return;
        for (int i = data; i + 1 < data + size; i += 2)
        {
            int v = (int)(BitConverter.ToInt16(wav, i) * volume);
            wav[i] = (byte)(v & 255); wav[i + 1] = (byte)((v >> 8) & 255);
        }
    }
}
