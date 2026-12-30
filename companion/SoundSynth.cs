using System;

// ---------- The alert sounds themselves: all original, made here in code (48 kHz stereo, nothing downloaded) ----------
// Each sound is built from small instrument models: struck bars and bells with their real overtones, a plucked string,
// an FM electric piano, filtered brass, an organ, a wood block and noise. A short room reverb is added, then every sound
// is levelled to about the same loudness, softly limited so it never clips, and faded in and out so it never clicks.
// SoundService (Sounds.cs) plays them. This file uses nothing else from the app, so a test can render every sound alone.

static class SoundSynth
{
    public const int Rate = 48000;

    // Every sound made here; "windows" (Windows' own notification file) is played by SoundService. Labels and groups
    // live in the widget (SOUND_CHOICES in core.js). Never rename one: saved settings name them.
    public static readonly string[] Names = {
        "chime", "glow", "blip", "tick", "marimba", "harp", "allclear", "headsup", "charged", "sparkle", "homechime", "meeting", "platform",
        "ping", "pop", "bell", "doorbell", "counter", "knock", "ring", "lowbatt", "arcade", "onair", "golive", "resupply",
        "alarm", "kitchen", "pulse", "buzzer",
        "fanfare", "horn", "whistle", "crowd", "charge", "sad" };

    const double Target = 0.2;   // loudness of the loudest fifth of a second (weighted RMS), before the chosen volume
    const double PeakCap = 1.2;  // the most the limiter is asked to take in, so short sounds are not squashed
    const double Knee = 0.6, Ceiling = 0.92;

    static double M(double midi) { return 440 * Math.Pow(2, (midi - 69) / 12); }

    // The sound at full level, as left and right channels, or null for an unknown name.
    public static double[][] Render(string name)
    {
        var m = new Mix();
        double wet = 0.2, size = 0.8, trim = 0; // reverb (tail energy against the dry sound), reverb length, loudness in dB
        switch (name)
        {
            // ---- Gentle ----
            case "chime": // G, C on two glass bars
                m.Add(Bar(M(79), 1.8, 1.0), 0, -0.15, 1);
                m.Add(Bar(M(84), 2.0, 1.1), 0.14, 0.15, 0.85);
                wet = 0.3; trim = -1; break;
            case "glow": // Ready glow: a warm electric-piano chord that blooms, then the top note
                m.Add(EPiano(M(65), 2.2, 1.1), 0, -0.3, 0.7);
                m.Add(EPiano(M(69), 2.2, 1.1), 0.035, 0, 0.65);
                m.Add(EPiano(M(72), 2.2, 1.1), 0.07, 0.3, 0.6);
                m.Add(EPiano(M(77), 2.0, 0.9), 0.22, 0.1, 0.55);
                m.Add(Tone(Fixed(M(53)), Fixed(500), 2, 2.0, 0.3, 0.8, 0), 0, 0, 0.3); // a soft low pad under it
                wet = 0.35; size = 0.84; trim = -1; break;
            case "blip": // Message blip: two quick round bubbles, up
                m.Add(Blip(M(81)), 0, -0.1, 1);
                m.Add(Blip(M(88)), 0.09, 0.1, 0.85);
                wet = 0.15; size = 0.7; trim = -1.5; break;
            case "tick": // Soft tick: two light wood-block ticks
                m.Add(Wood(1250), 0, -0.1, 1);
                m.Add(Wood(1050), 0.17, 0.1, 0.8);
                wet = 0.12; size = 0.7; trim = -5; break;
            case "marimba":
                m.Add(Marimba(M(72), 0.9), 0, -0.3, 1);
                m.Add(Marimba(M(76), 0.9), 0.12, 0, 1);
                m.Add(Marimba(M(79), 1.1), 0.24, 0.3, 1);
                wet = 0.2; size = 0.78; trim = -1; break;
            case "harp": // a rising sweep across the strings
                {
                    var notes = new double[] { 67, 72, 76, 79, 84, 88 };
                    for (int i = 0; i < notes.Length; i++) m.Add(Pluck(M(notes[i]), 1.8, 0.9), i * 0.06, -0.5 + i * 0.2, 1);
                    wet = 0.35; size = 0.84; trim = -1; break;
                }
            case "allclear": // All clear: a soft rising fifth on the electric piano, with a little sparkle
                m.Add(EPiano(M(74), 1.6, 0.8), 0, -0.15, 0.85);
                m.Add(EPiano(M(81), 1.8, 0.9), 0.16, 0.15, 0.85);
                m.Add(Bar(M(93), 1.2, 0.5), 0.16, 0.25, 0.12);
                wet = 0.3; size = 0.82; trim = -2; break;
            case "headsup": // Heads-up: a low, quiet minor third, there if you are listening
                m.Add(EPiano(M(69), 1.2, 0.45), 0, -0.1, 0.9);
                m.Add(EPiano(M(72), 1.2, 0.45), 0.14, 0.1, 0.8);
                wet = 0.25; size = 0.78; trim = -3; break;
            case "sparkle": // Sparkle clean: a quick wipe of high glass bars down and back up, then one clear ping, like a polished glint
                {
                    var notes = new double[] { 96, 93, 88, 91, 95, 100 };
                    for (int i = 0; i < notes.Length; i++) m.Add(Bar(M(notes[i]), 0.5, 0.35), i * 0.045, -0.5 + i * 0.2, 0.45);
                    m.Add(Bell(M(103), 1.4), 0.3, 0.25, 0.4);
                    wet = 0.38; size = 0.8; trim = -3; break;
                }
            case "charged": // Charged: a quick climb on glass bars ending bright and full
                {
                    var notes = new double[] { 72, 76, 79, 84 };
                    for (int i = 0; i < notes.Length; i++) m.Add(Bar(M(notes[i]), 0.9, 0.5), i * 0.07, -0.3 + i * 0.2, 0.8);
                    m.Add(EPiano(M(84), 1.6, 0.8), 0.28, -0.1, 0.5);
                    m.Add(Bar(M(88), 1.6, 0.9), 0.28, 0.2, 0.6);
                    wet = 0.3; size = 0.82; trim = -1; break;
                }

            case "platform": // Platform chime (travel alerts): an open rising call on glass bars, E, A, then the octave E,
                             // over a soft electric-piano body, spaced like an announcement about to start
                m.Add(Bar(M(76), 1.4, 0.8), 0, -0.2, 0.9);
                m.Add(EPiano(M(64), 1.4, 0.7), 0, -0.1, 0.35);
                m.Add(Bar(M(81), 1.4, 0.8), 0.3, 0.05, 0.85);
                m.Add(EPiano(M(69), 1.4, 0.7), 0.3, 0, 0.3);
                m.Add(Bar(M(88), 2.0, 1.0), 0.6, 0.25, 0.75);
                m.Add(EPiano(M(76), 2.0, 0.9), 0.6, 0.1, 0.35);
                wet = 0.32; size = 0.85; trim = -2; break;
            case "homechime": // Home chime: three soft tubes stepping down, warm and unhurried
                m.Add(Tube(M(79), 1.6), 0, -0.25, 0.9);
                m.Add(Tube(M(76), 1.6), 0.2, 0, 0.9);
                m.Add(Tube(M(72), 2.0), 0.4, 0.25, 0.95);
                m.Add(EPiano(M(60), 1.8, 0.9), 0.4, 0, 0.25); // a warm low note under the last one
                wet = 0.3; size = 0.82; trim = -2; break;
            case "meeting": // Meeting tone: two soft rising tones, said twice
                for (int k = 0; k < 2; k++)
                {
                    m.Add(EPiano(M(72), 0.9, 0.5), k * 0.55, -0.15, 0.85);
                    m.Add(EPiano(M(79), 1.1, 0.6), k * 0.55 + 0.16, 0.15, 0.85);
                    m.Add(Bar(M(91), 0.8, 0.35), k * 0.55 + 0.16, 0.2, 0.08);
                }
                wet = 0.28; size = 0.8; trim = -1.5; break;

            // ---- Clear ----
            case "golive": // Go live: a quick plucked pick-up into a bright, bouncy chord stab
                m.Add(Pluck(M(79), 0.6, 0.35), 0, -0.25, 0.8);
                m.Add(Pluck(M(83), 0.6, 0.35), 0.08, 0.25, 0.8);
                foreach (var note in new double[] { 86, 91 })
                {
                    m.Add(Bar(M(note), 1.1, 0.6), 0.18, note == 86 ? -0.15 : 0.15, 0.6);
                    m.Add(Brass(M(note - 12), 0.32, 2800), 0.18, note == 86 ? -0.2 : 0.2, 0.35);
                }
                m.Add(Pluck(M(98), 0.8, 0.4), 0.3, 0.1, 0.3); // a little sparkle on top
                wet = 0.22; size = 0.78; trim = -1; break;
            case "onair": // On air: two quick tally beeps, then a higher held tone
                m.Add(Tone(Fixed(M(81)), Fixed(2600), 1, 0.07, 0.004, 0.02, 0), 0, -0.1, 0.9);
                m.Add(Tone(Fixed(M(81)), Fixed(2600), 1, 0.07, 0.004, 0.02, 0), 0.12, 0.1, 0.9);
                m.Add(Tone(Fixed(M(88)), Fixed(2600), 1, 0.5, 0.006, 0.18, 0.35), 0.26, 0, 0.9);
                m.Add(Tone(Fixed(M(76)), Fixed(1200), 2, 0.5, 0.01, 0.18, 0.35), 0.26, 0, 0.3);
                wet = 0.15; size = 0.75; trim = -1; break;
            case "resupply": // Supply drop (COD loadouts): a crate lands on wood, its latch clicks twice, then two rising glass notes
                m.Add(Bloop(150, 62), 0, 0, 0.9);
                m.Add(Knock(120), 0.02, 0, 0.8);
                m.Add(Wood(1500), 0.2, -0.2, 0.35);
                m.Add(Wood(1900), 0.29, 0.2, 0.35);
                m.Add(Bar(M(79), 0.9, 0.5), 0.42, -0.12, 0.7);
                m.Add(Bar(M(86), 1.3, 0.7), 0.56, 0.14, 0.75);
                wet = 0.2; size = 0.78; trim = -1; break;
            case "ping": // one clear, high ping
                m.Add(Partials(M(91), new[] { 1, 2.756, 5.404 }, new[] { 1, 0.2, 0.05 }, new[] { 0.5, 0.12, 0.05 }, 1.3, 0.0012, 0.0012), 0, 0, 1);
                wet = 0.3; size = 0.8; trim = -1; break;
            case "pop":
                m.Add(Bloop(480, 1000), 0, -0.1, 1);
                m.Add(Bloop(680, 1450), 0.085, 0.1, 0.8);
                wet = 0.12; size = 0.7; trim = -1; break;
            case "bell": // one hand bell, rich and long
                m.Add(Bell(M(81), 2.8), 0, 0, 1);
                wet = 0.3; size = 0.85; break;
            case "doorbell": // ding... dong on two tubes
                m.Add(Tube(M(76), 2.0), 0, -0.25, 1);
                m.Add(Tube(M(72), 2.4), 0.55, 0.25, 1);
                wet = 0.28; size = 0.82; break;
            case "counter": // Order-up bell: two taps on a counter bell
                m.Add(CounterBell(M(86), 1.6), 0, -0.1, 1);
                m.Add(CounterBell(M(86), 1.8), 0.24, 0.1, 0.85);
                wet = 0.25; size = 0.8; trim = -1; break;
            case "knock": // Knock knock: two knuckles on a wooden door
                m.Add(Knock(210), 0, -0.1, 1);
                m.Add(Knock(200), 0.17, 0.05, 0.9);
                wet = 0.2; size = 0.72; trim = -1; break;
            case "ring": // Call ring: a bright two-note trill, twice
                for (int r = 0; r < 2; r++)
                    for (int k = 0; k < 8; k++)
                        m.Add(Bar(M(k % 2 == 0 ? 88 : 83), 0.4, 0.15), r * 0.95 + k * 0.075, k % 2 == 0 ? -0.2 : 0.2, 0.9);
                wet = 0.2; size = 0.75; trim = -1; break;
            case "lowbatt": // Low battery: two soft beeps, stepping down
                m.Add(Tone(Fixed(M(79)), Fixed(2400), 2, 0.13, 0.006, 0.04, 0), 0, 0, 1);
                m.Add(Tone(Fixed(M(74)), Fixed(2400), 2, 0.17, 0.006, 0.06, 0), 0.2, 0, 1);
                wet = 0.12; size = 0.7; trim = -1; break;
            case "arcade": // a coin pick-up
                m.Add(Tone(Fixed(M(83)), Fixed(5000), 1, 0.08, 0.002, 0.01, 0), 0, 0, 0.9);
                m.Add(Tone(Fixed(M(88)), Fixed(5000), 1, 0.45, 0.002, 0.08, 0.14), 0.075, 0, 0.9);
                wet = 0.1; size = 0.7; trim = -2; break;

            // ---- Urgent ----
            case "alarm": // three quick beeps, twice: clear across the room, rounded so they do not sting
                for (int round = 0; round < 2; round++)
                    for (int b = 0; b < 3; b++)
                        m.Add(Tone(Fixed(M(86)), Fixed(3000), 1, 0.11, 0.004, 0.02, 0), round * 0.89 + b * 0.18, 0, 1);
                wet = 0.1; size = 0.7; break;
            case "kitchen": // Kitchen timer: a little bell rung fast, twice
                {
                    var rnd = new Random(5);
                    for (int burst = 0; burst < 2; burst++)
                        for (int k = 0; k < 13; k++)
                            m.Add(Partials(M(88), new[] { 1, 2.32, 4.25 }, new[] { 1, 0.3, 0.06 }, new[] { 0.22, 0.1, 0.05 }, 0.35, 0.001, 0.002),
                                burst * 1.05 + k * 0.06, (k % 2 == 0 ? -0.15 : 0.15), 0.75 + 0.25 * rnd.NextDouble());
                    wet = 0.12; size = 0.72; trim = -1; break;
                }
            case "pulse": // Alert pulse: a two-tone call, three times, urgent but rounded
                for (int k = 0; k < 3; k++)
                {
                    m.Add(Tone(Fixed(M(81)), Fixed(2200), 1, 0.13, 0.012, 0.035, 0), k * 0.45, -0.1, 1);
                    m.Add(Tone(Fixed(M(76)), Fixed(2200), 1, 0.13, 0.012, 0.035, 0), k * 0.45 + 0.15, 0.1, 1);
                    m.Add(Tone(Fixed(M(69)), Fixed(900), 2, 0.28, 0.02, 0.06, 0), k * 0.45, 0, 0.35);
                }
                wet = 0.12; size = 0.72; break;
            case "buzzer": // the end-of-game buzzer: a low, rasping tone for a second
                m.Add(Tone(Fixed(110), Fixed(2400), 1, 1.1, 0.012, 0.08, 0), 0, -0.1, 1);
                m.Add(Tone(Fixed(116.5), Fixed(2400), 1, 1.1, 0.012, 0.08, 0), 0, 0.1, 0.8);
                wet = 0.15; size = 0.8; trim = -1; break;

            // ---- Sports and fun ----
            case "fanfare": // C E G, then a held C with G under it
                {
                    var notes = new double[] { 72, 76, 79 };
                    for (int i = 0; i < 3; i++) m.Add(Brass(M(notes[i]), 0.13, 3200), i * 0.12, -0.2 + i * 0.2, 0.8);
                    m.Add(Brass(M(84), 0.8, 3600), 0.36, 0.1, 0.8);
                    m.Add(Brass(M(76), 0.8, 2600), 0.36, -0.2, 0.4);
                    m.Add(Brass(M(67), 0.8, 2200), 0.36, 0, 0.45);
                    wet = 0.3; size = 0.84; break;
                }
            case "horn": // an ice-hockey style goal horn: a low chord held for two seconds
                foreach (var note in new double[] { 58, 62, 65, 46 })
                {
                    double f = M(note);
                    m.Add(Tone(t => f * (1 + 0.004 * Math.Sin(2 * Math.PI * 5 * t)), Fixed(1800), 0, 2.3, 0.06, 0.3, 0), 0, note == 62 ? -0.2 : note == 65 ? 0.2 : 0, note == 46 ? 0.45 : 0.8);
                }
                wet = 0.35; size = 0.86; trim = -1; break;
            case "whistle": // a referee's pea whistle: two short blasts and a long one
                m.Add(Whistle(new[] { 0.0, 0.26, 0.52 }, new[] { 0.16, 0.16, 0.7 }), 0, 0, 1);
                wet = 0.25; size = 0.84; trim = -2; break;
            case "crowd":
                Crowd(m);
                wet = 0.35; size = 0.88; trim = -1; break;
            case "charge": // the stadium organ "charge!" run
                {
                    var notes = new[] { new[] { 67, 0.15 }, new[] { 72, 0.15 }, new[] { 76, 0.15 }, new[] { 79, 0.3 }, new[] { 76, 0.15 }, new[] { 79, 0.8 } };
                    double at = 0;
                    foreach (var n in notes) { m.Add(Organ(M(n[0]), n[1]), at, 0, 1); at += n[1]; }
                    wet = 0.35; size = 0.86; trim = -1; break;
                }
            case "sad": // wah, wah, wah, waaah
                {
                    var notes = new double[] { 62, 61, 60 };
                    for (int k = 0; k < 3; k++) { double f = M(notes[k]); m.Add(Tone(t => f * (1 - 0.03 * Math.Min(1, t / 0.3)), BrassBright(1300), 0, 0.42, 0.03, 0.1, 0), k * 0.45, 0, 1); }
                    double low = M(59);
                    m.Add(Tone(t => low * (1 + 0.012 * Math.Sin(2 * Math.PI * 5.5 * t) * Math.Min(1, t / 0.3)), BrassBright(1300), 0, 1.3, 0.04, 0.35, 0), 1.35, 0, 1);
                    wet = 0.25; size = 0.8; trim = -1; break;
                }
            default: return null;
        }
        Reverb(m, wet, size);
        return Finish(m, trim);
    }

    // 16-bit stereo WAV at the chosen volume (0-1).
    public static byte[] Wav(double[][] sound, double volume)
    {
        var l = sound[0]; var r = sound[1];
        using (var ms = new System.IO.MemoryStream())
        using (var w = new System.IO.BinaryWriter(ms))
        {
            w.Write("RIFF".ToCharArray()); w.Write(36 + l.Length * 4); w.Write("WAVE".ToCharArray());
            w.Write("fmt ".ToCharArray()); w.Write(16); w.Write((short)1); w.Write((short)2); w.Write(Rate); w.Write(Rate * 4); w.Write((short)4); w.Write((short)16);
            w.Write("data".ToCharArray()); w.Write(l.Length * 4);
            for (int i = 0; i < l.Length; i++)
            {
                w.Write((short)Math.Max(-32767, Math.Min(32767, Math.Round(l[i] * volume * 32767))));
                w.Write((short)Math.Max(-32767, Math.Min(32767, Math.Round(r[i] * volume * 32767))));
            }
            w.Flush();
            return ms.ToArray();
        }
    }

    // ---------- Mixing ----------

    class Mix
    {
        public double[] L = new double[Rate * 3], R = new double[Rate * 3];
        public int Length;
        public void Ensure(int n)
        {
            if (n <= L.Length) return;
            int c = Math.Max(n, L.Length * 2);
            Array.Resize(ref L, c); Array.Resize(ref R, c);
        }
        // pan -1 (left) to 1 (right), equal power, so a centred sound is at its own level in both channels
        public void Add(double[] mono, double at, double pan, double gain)
        {
            int start = (int)Math.Round(at * Rate);
            Ensure(start + mono.Length);
            double a = (Math.Max(-1, Math.Min(1, pan)) + 1) * Math.PI / 4;
            double gl = Math.Cos(a) * Math.Sqrt(2) * gain, gr = Math.Sin(a) * Math.Sqrt(2) * gain;
            for (int i = 0; i < mono.Length; i++) { L[start + i] += gl * mono[i]; R[start + i] += gr * mono[i]; }
            Length = Math.Max(Length, start + mono.Length);
        }
        public void AddStereo(double[] l, double[] r, double gain)
        {
            Ensure(l.Length);
            for (int i = 0; i < l.Length; i++) { L[i] += gain * l[i]; R[i] += gain * r[i]; }
            Length = Math.Max(Length, l.Length);
        }
    }

    // A small room (Freeverb's comb and all-pass layout), its tail level set as energy against the dry sound.
    static readonly int[] Combs = { 1116, 1188, 1277, 1356, 1422, 1491, 1557, 1617 }, Passes = { 556, 441, 341, 225 };

    static void Reverb(Mix m, double wet, double size)
    {
        if (wet <= 0 || m.Length == 0) return;
        int n = m.Length + (int)(Rate * (0.3 + 2 * size));
        m.Ensure(n);
        var input = new double[n];
        for (int i = 0; i < m.Length; i++) input[i] = (m.L[i] + m.R[i]) * 0.5;
        var yl = Room(input, 0, size); var yr = Room(input, 23, size);
        double dry = 0, tail = 0;
        for (int i = 0; i < m.Length; i++) dry += m.L[i] * m.L[i] + m.R[i] * m.R[i];
        for (int i = 0; i < n; i++) tail += yl[i] * yl[i] + yr[i] * yr[i];
        double g = wet * Math.Sqrt(dry / Math.Max(1e-12, tail));
        for (int i = 0; i < n; i++) { m.L[i] += g * yl[i]; m.R[i] += g * yr[i]; }
        m.Length = n;
    }

    static double[] Room(double[] x, int spread, double feedback)
    {
        const double damp = 0.3;
        double scale = Rate / 44100.0;
        int pre = Rate * 12 / 1000;
        var y = new double[x.Length];
        foreach (int c in Combs)
        {
            int d = (int)((c + spread) * scale), at = 0;
            var buf = new double[d];
            double store = 0;
            for (int i = 0; i < x.Length; i++)
            {
                double o = buf[at];
                store = o * (1 - damp) + store * damp;
                buf[at] = (i >= pre ? x[i - pre] : 0) + store * feedback;
                if (++at == d) at = 0;
                y[i] += o;
            }
        }
        foreach (int p in Passes)
        {
            int d = (int)((p + spread) * scale), at = 0;
            var buf = new double[d];
            for (int i = 0; i < y.Length; i++)
            {
                double b = buf[at], o = b - y[i];
                buf[at] = y[i] + b * 0.5;
                if (++at == d) at = 0;
                y[i] = o;
            }
        }
        return y;
    }

    // Rumble out, the same loudness for every sound, a soft limit instead of clipping, silence trimmed, smooth ends.
    static double[][] Finish(Mix m, double trimDb)
    {
        int n = m.Length;
        var L = m.L; var R = m.R;
        HighPass(L, n, 40); HighPass(R, n, 40);
        double peak = 1e-9;
        for (int i = 0; i < n; i++) peak = Math.Max(peak, Math.Max(Math.Abs(L[i]), Math.Abs(R[i])));
        double gain = Math.Min(Target * Math.Pow(10, trimDb / 20) / Math.Max(1e-9, Loudest(L, R, n)), PeakCap / peak);
        for (int i = 0; i < n; i++) { L[i] = Limit(L[i] * gain); R[i] = Limit(R[i] * gain); }
        int end = n;
        while (end > 0 && Math.Abs(L[end - 1]) < 0.0003 && Math.Abs(R[end - 1]) < 0.0003) end--;
        end = Math.Min(n, end + Rate / 50);
        int fade = Math.Min(end, Rate * 40 / 1000);
        for (int k = 0; k < fade; k++)
        {
            double g = 0.5 + 0.5 * Math.Cos(Math.PI * (k + 1) / fade); // reaches 0 on the last sample
            L[end - fade + k] *= g; R[end - fade + k] *= g;
        }
        int rise = Math.Min(end, Rate / 500);
        for (int k = 0; k < rise; k++) { double g = 0.5 - 0.5 * Math.Cos(Math.PI * k / rise); L[k] *= g; R[k] *= g; }
        var outL = new double[end]; var outR = new double[end];
        Array.Copy(L, outL, end); Array.Copy(R, outR, end);
        return new[] { outL, outR };
    }

    static double Limit(double x)
    {
        double a = Math.Abs(x);
        if (a <= Knee) return x;
        return Math.Sign(x) * (Knee + (Ceiling - Knee) * Math.Tanh((a - Knee) / (Ceiling - Knee)));
    }

    // Loudness of the loudest fifth of a second, weighted roughly as ears hear: lows counted less, the presence range more.
    public static double Loudest(double[] L, double[] R, int n)
    {
        var w = new double[n];
        for (int c = 0; c < 2; c++)
        {
            var x = c == 0 ? L : R;
            var low = (double[])x.Clone(); var high = (double[])x.Clone();
            HighPass(low, n, 120); HighPass(high, n, 1800);
            for (int i = 0; i < n; i++) { double v = low[i] + 0.6 * high[i]; w[i] += v * v * 0.5; }
        }
        int win = Rate / 5;
        double sum = 0, best = 0;
        for (int i = 0; i < n; i++)
        {
            sum += w[i];
            if (i >= win) sum -= w[i - win];
            best = Math.Max(best, sum);
        }
        return Math.Sqrt(best / Math.Min(win, Math.Max(1, n)));
    }

    static void HighPass(double[] x, int n, double hz)
    {
        double rc = 1 / (2 * Math.PI * hz), dt = 1.0 / Rate, a = rc / (rc + dt), prevX = 0, prevY = 0;
        for (int i = 0; i < n; i++) { double y = a * (prevY + x[i] - prevX); prevX = x[i]; prevY = y; x[i] = y; }
    }

    // A raised-cosine start and end on a voice.
    static void Shape(double[] o, double attack, double release)
    {
        int a = Math.Min(o.Length, (int)(attack * Rate)), r = Math.Min(o.Length, (int)(release * Rate));
        for (int i = 0; i < a; i++) o[i] *= 0.5 - 0.5 * Math.Cos(Math.PI * i / a);
        for (int i = 0; i < r; i++) o[o.Length - 1 - i] *= 0.5 - 0.5 * Math.Cos(Math.PI * i / r);
    }

    static void Sum(double[] into, double[] add, double gain)
    {
        for (int i = 0; i < Math.Min(into.Length, add.Length); i++) into[i] += gain * add[i];
    }

    static Func<double, double> Fixed(double v) { return t => v; }

    // ---------- Instruments ----------

    // Overtones at the given ratios, each with its own level and decay time (seconds to fall to 37%); shimmer adds a
    // slightly detuned twin to each, for the slow beating real bells have.
    static double[] Partials(double f, double[] ratio, double[] amp, double[] tau, double len, double attack, double shimmer)
    {
        int n = (int)(len * Rate);
        var o = new double[n];
        for (int k = 0; k < ratio.Length; k++)
        {
            double fk = f * ratio[k];
            if (fk >= Rate * 0.45) continue;
            for (int copy = 0; copy < (shimmer > 0 ? 2 : 1); copy++)
            {
                double fc = fk * (copy == 0 ? 1 : 1 + shimmer), a = amp[k] * (shimmer > 0 ? (copy == 0 ? 0.65 : 0.35) : 1);
                double w = 2 * Math.PI * fc / Rate, d = Math.Exp(-1 / (tau[k] * Rate)), ph = 0.7 * k + 1.1 * copy;
                for (int i = 0; i < n; i++) { o[i] += a * Math.Sin(ph + w * i); a *= d; }
            }
        }
        Shape(o, attack, 0.02);
        return o;
    }

    // A glass or metal bar (glockenspiel), whose overtones sit at 2.76 and 5.40 times the note.
    static double[] Bar(double f, double len, double ring)
    {
        return Partials(f, new[] { 1, 2.756, 5.404, 8.933 }, new[] { 1, 0.3, 0.12, 0.05 }, new[] { ring, 0.3 * ring, 0.12 * ring, 0.06 * ring }, len, 0.0015, 0.0015);
    }

    // A hand bell: hum an octave down, the strike note, a minor third, a fifth and the bright upper partials.
    static double[] Bell(double f, double len)
    {
        return Partials(f, new[] { 0.5, 1, 1.2, 1.5, 2, 2.5, 3, 4.07, 5.2 }, new[] { 0.25, 1, 0.4, 0.25, 0.45, 0.15, 0.13, 0.08, 0.05 },
            new[] { 2.2, 1.6, 1.1, 0.9, 0.8, 0.5, 0.4, 0.25, 0.15 }, len, 0.002, 0.0025);
    }

    // A tubular door chime: mostly the note and its octave, a touch of metal.
    static double[] Tube(double f, double len)
    {
        return Partials(f, new[] { 1, 2, 2.76, 3, 5.4 }, new[] { 1, 0.3, 0.12, 0.08, 0.04 }, new[] { 1.3, 0.8, 0.5, 0.4, 0.2 }, len, 0.002, 0.002);
    }

    // A counter (service) bell: a bright dome with a quick metallic strike.
    static double[] CounterBell(double f, double len)
    {
        return Partials(f, new[] { 1, 2.32, 4.25, 6.63 }, new[] { 1, 0.5, 0.25, 0.1 }, new[] { 1.2, 0.8, 0.45, 0.25 }, len, 0.001, 0.003);
    }

    // A marimba bar: the note, a strong overtone two octaves up (3.93) and a faint one at 9.2, decaying fast.
    static double[] Marimba(double f, double len)
    {
        double t1 = 0.42 * Math.Pow(523.25 / f, 0.5);
        return Partials(f, new[] { 1, 3.93, 9.2 }, new[] { 1, 0.3, 0.08 }, new[] { t1, 0.07, 0.025 }, len, 0.0012, 0);
    }

    // A plucked string (harp): harmonics shaped by where it is plucked, the higher ones dying away first.
    static double[] Pluck(double f, double len, double tau)
    {
        int n = (int)(len * Rate);
        var o = new double[n];
        const double where = 0.18;
        for (int h = 1; h * f < 10000; h++)
        {
            double fh = f * h * (1 + 0.0003 * h * h), a = Math.Abs(Math.Sin(h * Math.PI * where)) / Math.Pow(h, 1.5);
            double w = 2 * Math.PI * fh / Rate, d = Math.Exp(-1 / (tau / (1 + 0.45 * (h - 1)) * Rate));
            for (int i = 0; i < n; i++) { o[i] += a * Math.Sin(w * i); a *= d; }
        }
        Shape(o, 0.0015, 0.02);
        return o;
    }

    // Two-operator FM: the modulator's depth falls away after the strike, so the tone softens as it rings.
    static double[] Fm(double f, double ratio, double index, double indexTau, double ampTau, double len, double attack)
    {
        int n = (int)(len * Rate);
        var o = new double[n];
        for (int i = 0; i < n; i++)
        {
            double t = (double)i / Rate, depth = index * Math.Exp(-t / indexTau);
            o[i] = Math.Exp(-t / ampTau) * Math.Sin(2 * Math.PI * f * t + depth * Math.Sin(2 * Math.PI * f * ratio * t));
        }
        Shape(o, attack, 0.02);
        return o;
    }

    // A warm electric piano: FM body with a slightly detuned twin (chorus) and a short bright bark at the strike.
    static double[] EPiano(double f, double len, double ring)
    {
        var o = Fm(f, 1, 1.3, 0.25, ring, len, 0.005);
        Sum(o, Fm(f * 1.003, 1, 1.0, 0.2, ring, len, 0.005), 0.5);
        Sum(o, Partials(f, new[] { 2.0, 4.0 }, new[] { 0.12, 0.1 }, new[] { ring * 0.5, 0.03 }, len, 0.002, 0), 1);
        return o;
    }

    // A round bubble: a sine that slides up into its note and dies quickly.
    static double[] Blip(double f)
    {
        int n = (int)(0.28 * Rate);
        var o = new double[n];
        double phase = 0;
        for (int i = 0; i < n; i++)
        {
            double t = (double)i / Rate, fr = f * (1 - 0.16 * Math.Exp(-t / 0.012));
            phase += 2 * Math.PI * fr / Rate;
            o[i] = Math.Exp(-t / 0.07) * Math.Sin(phase + 0.5 * Math.Exp(-t / 0.03) * Math.Sin(2 * phase));
        }
        Shape(o, 0.002, 0.02);
        return o;
    }

    // A water-drop pop: a sine sweeping up fast.
    static double[] Bloop(double from, double to)
    {
        int n = (int)(0.25 * Rate);
        var o = new double[n];
        double phase = 0;
        for (int i = 0; i < n; i++)
        {
            double t = (double)i / Rate, fr = from + (to - from) * (1 - Math.Exp(-t / 0.012));
            phase += 2 * Math.PI * fr / Rate;
            o[i] = Math.Exp(-t / 0.06) * (Math.Sin(phase) + 0.1 * Math.Sin(2 * phase));
        }
        Shape(o, 0.002, 0.02);
        return o;
    }

    // A wood block tick: a short damped tone plus a little strike noise.
    static double[] Wood(double f)
    {
        var o = Partials(f, new[] { 1, 2.57, 4.1 }, new[] { 1, 0.4, 0.15 }, new[] { 0.035, 0.015, 0.008 }, 0.22, 0.0008, 0);
        var bp = Biquad.Band(f * 2.5, 1.2);
        var rnd = new Random(3);
        for (int i = 0; i < (int)(0.008 * Rate); i++) o[i] += 0.25 * bp.Run(rnd.NextDouble() * 2 - 1) * Math.Exp(-i / (0.0015 * Rate));
        Shape(o, 0.0008, 0.02);
        return o;
    }

    // A knuckle on a wooden door: a low thud that drops in pitch, a hollow overtone and a short knock of noise.
    static double[] Knock(double f)
    {
        int n = (int)(0.3 * Rate);
        var o = new double[n];
        var rnd = new Random(11);
        var bp = Biquad.Band(1100, 1.0); var lp = Biquad.Low(2500, 0.7);
        double phase = 0;
        for (int i = 0; i < n; i++)
        {
            double t = (double)i / Rate;
            phase += 2 * Math.PI * f * (1 + 0.6 * Math.Exp(-t / 0.006)) / Rate;
            o[i] = Math.Exp(-t / 0.045) * Math.Sin(phase) + 0.7 * Math.Exp(-t / 0.02) * Math.Sin(2.3 * phase)
                + 1.4 * Math.Exp(-t / 0.006) * lp.Run(bp.Run(rnd.NextDouble() * 2 - 1));
        }
        Shape(o, 0.0008, 0.02);
        return o;
    }

    // A band-limited wave (0 saw, 1 square, 2 triangle) whose harmonics roll off above cutoff, with a cosine attack and
    // release and an optional decay (seconds to 37%).
    static double[] Tone(Func<double, double> freq, Func<double, double> cutoff, int shape, double len, double attack, double release, double decay)
    {
        int n = (int)(len * Rate);
        var o = new double[n];
        double phase = 0;
        for (int i = 0; i < n; i++)
        {
            double t = (double)i / Rate, f = freq(t), c = cutoff(t), v = 0;
            phase += 2 * Math.PI * f / Rate;
            if (phase > 2 * Math.PI) phase -= 2 * Math.PI;
            double top = Math.Min(Rate * 0.45, c * 4);
            for (int h = 1; h * f < top; h += shape == 0 ? 1 : 2)
            {
                double a = shape == 2 ? ((h / 2) % 2 == 0 ? 1.0 : -1.0) / (h * h) : 1.0 / h, x = h * f / c;
                v += a / (1 + x * x) * Math.Sin(h * phase);
            }
            double e = t < attack ? 0.5 - 0.5 * Math.Cos(Math.PI * t / attack) : 1;
            if (decay > 0) e *= Math.Exp(-Math.Max(0, t - attack) / decay);
            double left = len - t;
            if (left < release) e *= 0.5 - 0.5 * Math.Cos(Math.PI * Math.Max(0, left) / release);
            o[i] = v * e;
        }
        return o;
    }

    // Brass brightens as it speaks, then settles.
    static Func<double, double> BrassBright(double c)
    {
        return t => c * (0.5 + 0.7 * (1 - Math.Exp(-t / 0.025)) * (0.7 + 0.3 * Math.Exp(-t / 0.3)));
    }

    static double[] Brass(double f, double len, double bright)
    {
        return Tone(t => f * (1 + 0.004 * Math.Sin(2 * Math.PI * 5.5 * t) * Math.Min(1, t / 0.25)), BrassBright(bright), 0, len, 0.015, Math.Min(0.08, len / 3), 0);
    }

    // A drawbar organ with a gentle rotating-speaker tremolo.
    static double[] Organ(double f, double len)
    {
        int n = (int)(len * Rate);
        var o = new double[n];
        var bars = new[] { 1, 2, 3, 4, 6, 8 };
        var level = new[] { 1, 0.7, 0.45, 0.35, 0.2, 0.12 };
        for (int i = 0; i < n; i++)
        {
            double t = (double)i / Rate, v = 0;
            for (int k = 0; k < bars.Length; k++) v += level[k] * Math.Sin(2 * Math.PI * f * bars[k] * t);
            o[i] = v * (1 + 0.12 * Math.Sin(2 * Math.PI * 6.5 * t));
        }
        Shape(o, 0.008, 0.025);
        return o;
    }

    // A pea whistle: a high tone warbling as the pea spins, with breath noise around it.
    static double[] Whistle(double[] starts, double[] lengths)
    {
        double total = starts[starts.Length - 1] + lengths[lengths.Length - 1];
        var o = new double[(int)(total * Rate) + 1];
        var rnd = new Random(9);
        var bp = Biquad.Band(3000, 3);
        for (int b = 0; b < starts.Length; b++)
        {
            int start = (int)(starts[b] * Rate), n = (int)(lengths[b] * Rate);
            double phase = 0;
            for (int i = 0; i < n; i++)
            {
                double t = (double)i / Rate, warble = Math.Sin(2 * Math.PI * 38 * t);
                phase += 2 * Math.PI * (2950 + 120 * warble) / Rate;
                double env = Math.Min(1, t / 0.012) * Math.Min(1, (lengths[b] - t) / 0.03) * (0.75 + 0.25 * warble);
                o[start + i] += env * (Math.Sin(phase) + 0.12 * Math.Sin(2 * phase) + 0.5 * bp.Run(rnd.NextDouble() * 2 - 1));
            }
        }
        Shape(o, 0.003, 0.02);
        return o;
    }

    // A crowd cheering: wide, swelling voice-band noise with a few voices rising out of it.
    static void Crowd(Mix m)
    {
        double len = 3.2;
        int n = (int)(len * Rate);
        var l = new double[n]; var r = new double[n];
        for (int c = 0; c < 2; c++)
        {
            var x = c == 0 ? l : r;
            var rnd = new Random(7 + c);
            var bp = Biquad.Band(900, 0.5); var lp = Biquad.Low(3200, 0.7);
            for (int i = 0; i < n; i++)
            {
                double t = (double)i / Rate;
                double swell = Math.Min(1, t / 0.5) * Math.Exp(-Math.Max(0, t - 0.9) * 1.4);
                double chatter = 0.75 + 0.25 * Math.Sin(2 * Math.PI * (3.1 + c * 0.4) * t) * Math.Sin(2 * Math.PI * 1.7 * t);
                x[i] = lp.Run(bp.Run(rnd.NextDouble() * 2 - 1)) * swell * chatter;
            }
        }
        Shape(l, 0.01, 0.2); Shape(r, 0.01, 0.2);
        m.AddStereo(l, r, 1);
        var v = new Random(21);
        for (int k = 0; k < 14; k++)
        {
            double f = 220 + 300 * v.NextDouble(), at = 0.1 + 0.6 * v.NextDouble(), dur = 1.0 + 1.2 * v.NextDouble(), rate = 4.5 + 2 * v.NextDouble();
            m.Add(Tone(t => f * (1 + 0.2 * Math.Min(1, t / 0.4)) * (1 + 0.02 * Math.Sin(2 * Math.PI * rate * t)), Fixed(1200), 0, dur, 0.25, 0.6, 0),
                at, v.NextDouble() * 1.4 - 0.7, 0.05);
        }
    }

    // RBJ biquad filters.
    class Biquad
    {
        double b0, b1, b2, a1, a2, x1, x2, y1, y2;
        static Biquad Make(double b0, double b1, double b2, double a0, double a1, double a2)
        {
            return new Biquad { b0 = b0 / a0, b1 = b1 / a0, b2 = b2 / a0, a1 = a1 / a0, a2 = a2 / a0 };
        }
        public static Biquad Low(double f, double q)
        {
            double w = 2 * Math.PI * f / Rate, al = Math.Sin(w) / (2 * q), c = Math.Cos(w);
            return Make((1 - c) / 2, 1 - c, (1 - c) / 2, 1 + al, -2 * c, 1 - al);
        }
        public static Biquad Band(double f, double q)
        {
            double w = 2 * Math.PI * f / Rate, al = Math.Sin(w) / (2 * q), c = Math.Cos(w);
            return Make(al, 0, -al, 1 + al, -2 * c, 1 - al);
        }
        public double Run(double x)
        {
            double y = b0 * x + b1 * x1 + b2 * x2 - a1 * y1 - a2 * y2;
            x2 = x1; x1 = x; y2 = y1; y1 = y;
            return y;
        }
    }
}
