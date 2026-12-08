using System;
using System.Collections.Generic;
using System.IO;
using System.Media;
using System.Threading;

// ---------- Alert sounds: played on this PC when a pop-up shows on the panel (parcels, food, doorbell, timers...) ----------
// The widget asks for a sound by name; the tones are made here, so nothing is downloaded. Every screen showing the same
// alert asks for it, so one key is played once within a few seconds.

class SoundService : Service
{
    public SoundService() : base("sounds", 600000) { }

    static readonly string[] Names = { "chime", "bell", "doorbell", "fanfare", "pop", "alarm", "windows" };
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
            try { using (var ms = new MemoryStream(wav)) using (var p = new SoundPlayer(ms)) p.PlaySync(); }
            catch (Exception e) { Log.Write("sounds: " + e.Message); }
        }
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
