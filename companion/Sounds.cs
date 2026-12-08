using System;
using System.Collections.Generic;
using System.IO;
using System.Media;
using System.Runtime.InteropServices;
using System.Threading;

// ---------- Alert sounds: played on this PC when a pop-up shows on the panel (parcels, food, doorbell, timers...) ----------
// The widget asks for a sound by name; the tones are made here, so nothing is downloaded. Every screen showing the same
// alert asks for it, so one key is played once within a few seconds.

class SoundService : Service
{
    public SoundService() : base("sounds", 600000) { }

    static readonly string[] Names = { "chime", "bell", "doorbell", "fanfare", "pop", "alarm", "windows", "marimba", "harp", "ping", "arcade", "horn", "whistle", "crowd", "charge", "buzzer", "sad" };
    readonly Dictionary<string, DateTime> recent = new Dictionary<string, DateTime>();
    readonly Dictionary<string, byte[]> made = new Dictionary<string, byte[]>();
    readonly Queue<byte[]> waiting = new Queue<byte[]>();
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
        if (Muted && !key.StartsWith("test:")) return false; // every alert sound is switched off under Sounds
        lock (gate)
        {
            var now = DateTime.UtcNow;
            DateTime at;
            if (key != "" && recent.TryGetValue(key, out at) && (now - at).TotalSeconds < 5) return false;
            if (key != "") recent[key] = now;
            if (recent.Count > 200) recent.Clear();
            if (waiting.Count >= 3) return false; // a burst of alerts: no need to queue every chime
            byte[] wav;
            string id = name + ":" + volume;
            if (!made.TryGetValue(id, out wav)) made[id] = wav = Make(name, volume / 100.0);
            if (wav == null) return false;
            waiting.Enqueue(wav);
            Monitor.PulseAll(gate);
            if (player == null) { player = new Thread(Play) { IsBackground = true, Name = "sounds" }; player.Start(); }
        }
        return true;
    }

    void Play()
    {
        while (true)
        {
            byte[] wav;
            lock (gate) { while (waiting.Count == 0) Monitor.Wait(gate); wav = waiting.Dequeue(); }
            try { Out(wav); }
            catch (Exception e) { Log.Write("sounds: " + e.Message); }
        }
    }

    // ---------- Where sounds play: Windows' default speaker, or the one chosen under Sounds ----------

    public static bool Muted { get { var v = J.Get(Store.Config, "sounds.off"); return v is bool && (bool)v; } }

    // Plays a WAV and waits for it to end. Sticky-note reminders use this too, so they follow the chosen speaker.
    public static void Out(byte[] wav)
    {
        string device = J.S(Store.Config, "sounds.device");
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

    const int Rate = 44100;

    static byte[] Make(string name, double volume)
    {
        switch (name)
        {
            case "chime": return Wav(Notes(new[] { 783.99, 1046.5 }, 0.16, 1.0, 3.6), volume);           // G, C: a light two-note chime
            case "bell": return Wav(Notes(new[] { 880.0 }, 0, 2.2, 2.0, 0.5), volume);                  // one bell, rich and long
            case "doorbell": return Wav(Notes(new[] { 659.25, 523.25 }, 0.55, 1.6, 2.4), volume);       // ding... dong
            case "fanfare": return Wav(Notes(new[] { 523.25, 659.25, 783.99, 1046.5 }, 0.11, 0.9, 3.4), volume);
            case "pop": return Wav(Notes(new[] { 1318.5, 1760.0 }, 0.07, 0.25, 14), volume);
            case "alarm": return Wav(Beeps(), volume);
            case "windows": return Windows(volume);
            case "marimba": return Wav(Notes(new[] { 523.25, 659.25, 783.99 }, 0.12, 0.6, 9, 0.6), volume);   // three quick wooden notes
            case "harp": return Wav(Notes(new[] { 392.0, 523.25, 659.25, 783.99, 1046.5, 1318.5 }, 0.06, 1.4, 3.0, 0.15), volume); // a rising sweep
            case "ping": return Wav(Notes(new[] { 1567.98 }, 0, 0.9, 6, 0.1), volume);                    // one clear, high ping
            case "horn": return Wav(Horn(), volume);
            case "whistle": return Wav(Whistle(), volume);
            case "crowd": return Wav(Crowd(), volume);
            case "charge": return Wav(Organ(), volume);
            case "buzzer": return Wav(Buzzer(), volume);
            case "sad": return Wav(Trombone(), volume);
            case "arcade": return Wav(Notes(new[] { 987.77, 1318.5 }, 0.08, 0.35, 12, 0.9), volume);    // a coin pick-up
        }
        return null;
    }

    // Struck notes one after another: a soft start, a long fade, a few overtones like a bell.
    static double[] Notes(double[] tones, double step, double ring, double fade, double bright = 0.28)
    {
        int total = (int)((step * (tones.Length - 1) + ring) * Rate);
        var mix = new double[total];
        for (int t = 0; t < tones.Length; t++)
        {
            int start = (int)(t * step * Rate);
            double f = tones[t];
            for (int i = 0; i < ring * Rate && start + i < total; i++)
            {
                double s = (double)i / Rate;
                double env = Math.Min(1, s / 0.006) * Math.Exp(-s * fade);
                mix[start + i] += env * (Math.Sin(2 * Math.PI * f * s) + bright * Math.Sin(4 * Math.PI * f * s) + 0.08 * Math.Sin(6 * Math.PI * f * s) + 0.05 * Math.Sin(2 * Math.PI * f * 2.76 * s));
            }
        }
        return mix;
    }

    // A buzzy tone made of harmonics (1/n each, up to "top"; odd only when "odd"), with a soft start and end.
    static void Brass(double[] mix, double from, double length, Func<double, double> freq, int top, bool odd, double level)
    {
        int start = (int)(from * Rate), n = (int)(length * Rate);
        double phase = 0;
        for (int i = 0; i < n && start + i < mix.Length; i++)
        {
            double s = (double)i / Rate;
            phase += 2 * Math.PI * freq(s) / Rate;
            double env = Math.Min(1, s / 0.04) * Math.Min(1, (length - s) / 0.25);
            double v = 0;
            for (int h = 1; h <= top; h += odd ? 2 : 1) v += Math.Sin(h * phase) / h;
            mix[start + i] += level * env * v;
        }
    }

    // An ice-hockey style goal horn: a low, loud chord held for two seconds.
    static double[] Horn()
    {
        var mix = new double[(int)(2.4 * Rate)];
        foreach (var f in new[] { 233.08, 293.66, 349.23 }) { double g = f; Brass(mix, 0, 2.3, s => g * (1 + 0.004 * Math.Sin(2 * Math.PI * 5 * s)), 10, false, 1); }
        return mix;
    }

    // A referee's pea whistle: two short blasts and a long one, warbling as the pea spins.
    static double[] Whistle()
    {
        var mix = new double[(int)(1.3 * Rate)];
        foreach (var b in new[] { new[] { 0.0, 0.16 }, new[] { 0.26, 0.16 }, new[] { 0.52, 0.7 } })
        {
            int start = (int)(b[0] * Rate), n = (int)(b[1] * Rate);
            double phase = 0;
            for (int i = 0; i < n; i++)
            {
                double s = (double)i / Rate;
                phase += 2 * Math.PI * (2950 + 120 * Math.Sin(2 * Math.PI * 38 * s)) / Rate;
                double env = Math.Min(1, s / 0.01) * Math.Min(1, (b[1] - s) / 0.03) * (0.7 + 0.3 * Math.Sin(2 * Math.PI * 38 * s));
                mix[start + i] += env * (Math.Sin(phase) + 0.15 * Math.Sin(2 * phase));
            }
        }
        return mix;
    }

    // A crowd cheering: soft noise in the voice range that swells and fades.
    static double[] Crowd()
    {
        double length = 3.2;
        var mix = new double[(int)(length * Rate)];
        var random = new Random(7);
        double low = 0, lower = 0;
        for (int i = 0; i < mix.Length; i++)
        {
            double s = (double)i / Rate;
            double noise = random.NextDouble() * 2 - 1;
            low += 0.18 * (noise - low);    // takes off the hiss
            lower += 0.01 * (low - lower);  // and the rumble
            double swell = Math.Min(1, s / 0.5) * Math.Exp(-Math.Max(0, s - 0.9) * 1.4);
            double chatter = 0.75 + 0.25 * Math.Sin(2 * Math.PI * 3.1 * s) * Math.Sin(2 * Math.PI * 1.7 * s);
            mix[i] = (low - lower) * swell * chatter;
        }
        return mix;
    }

    // The stadium organ "charge!" run: G C E G, E, G.
    static double[] Organ()
    {
        var notes = new[] { new[] { 392.0, 0.15 }, new[] { 523.25, 0.15 }, new[] { 659.25, 0.15 }, new[] { 783.99, 0.3 }, new[] { 659.25, 0.15 }, new[] { 783.99, 0.8 } };
        double total = 0; foreach (var n in notes) total += n[1];
        var mix = new double[(int)((total + 0.1) * Rate)];
        double at = 0;
        foreach (var n in notes)
        {
            int start = (int)(at * Rate), len = (int)(n[1] * Rate);
            for (int i = 0; i < len; i++)
            {
                double s = (double)i / Rate, f = n[0];
                double env = Math.Min(1, s / 0.01) * Math.Min(1, (n[1] - s) / 0.02);
                mix[start + i] += env * (Math.Sin(2 * Math.PI * f * s) + 0.5 * Math.Sin(4 * Math.PI * f * s) + 0.3 * Math.Sin(6 * Math.PI * f * s) + 0.2 * Math.Sin(8 * Math.PI * f * s));
            }
            at += n[1];
        }
        return mix;
    }

    // The end-of-game buzzer: a harsh, low tone for a second.
    static double[] Buzzer()
    {
        var mix = new double[(int)(1.2 * Rate)];
        Brass(mix, 0, 1.15, s => 110, 15, true, 1);
        Brass(mix, 0, 1.15, s => 116.5, 15, true, 0.8);
        return mix;
    }

    // Wah, wah, wah, waaah: a sad trombone for a defeat.
    static double[] Trombone()
    {
        var mix = new double[(int)(2.7 * Rate)];
        var notes = new[] { 293.66, 277.18, 261.63 };
        for (int k = 0; k < 3; k++) { double f = notes[k]; Brass(mix, k * 0.45, 0.42, s => f * (1 - 0.03 * Math.Min(1, s / 0.3)), 8, false, 1); }
        Brass(mix, 1.35, 1.3, s => 246.94 * (1 + 0.012 * Math.Sin(2 * Math.PI * 5.5 * s) * Math.Min(1, s / 0.3)), 8, false, 1);
        return mix;
    }

    // Three quick beeps, twice: clear enough to hear from across the room for a timer.
    static double[] Beeps()
    {
        double beep = 0.11, gap = 0.07, pause = 0.35;
        int total = (int)((3 * (beep + gap) * 2 + pause) * Rate);
        var mix = new double[total];
        for (int round = 0; round < 2; round++)
            for (int b = 0; b < 3; b++)
            {
                int start = (int)((round * (3 * (beep + gap) + pause) + b * (beep + gap)) * Rate);
                for (int i = 0; i < beep * Rate && start + i < total; i++)
                {
                    double s = (double)i / Rate;
                    double env = Math.Min(1, s / 0.004) * Math.Min(1, (beep - s) / 0.01);
                    mix[start + i] += 0.8 * env * (Math.Sin(2 * Math.PI * 1760 * s) + 0.3 * Math.Sin(2 * Math.PI * 3520 * s));
                }
            }
        return mix;
    }

    static byte[] Wav(double[] mix, double volume)
    {
        double peak = 0.0001;
        foreach (var v in mix) peak = Math.Max(peak, Math.Abs(v));
        double gain = 0.6 * volume / peak; // the same loudness for every sound, then the chosen volume
        using (var ms = new MemoryStream())
        using (var w = new BinaryWriter(ms))
        {
            w.Write("RIFF".ToCharArray()); w.Write(36 + mix.Length * 2); w.Write("WAVE".ToCharArray());
            w.Write("fmt ".ToCharArray()); w.Write(16); w.Write((short)1); w.Write((short)1); w.Write(Rate); w.Write(Rate * 2); w.Write((short)2); w.Write((short)16);
            w.Write("data".ToCharArray()); w.Write(mix.Length * 2);
            foreach (var v in mix) w.Write((short)Math.Max(-32767, Math.Min(32767, v * gain * 32767)));
            w.Flush();
            return ms.ToArray();
        }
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
