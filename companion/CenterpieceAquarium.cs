using System;
using System.Collections.Generic;
using System.Linq;

// The Aquarium template for interactive skins: lifelike koi on black water. The koi are pictures (studio\aquarium: the
// Living Koi Sanctuary sprite, MIT, and twelve varieties made from it; see NOTICE.txt there) that swim on the keyboard
// (device_xcc_effects.py koi_image: a travelling body wave in bursts and glides, a trailing tail, paddling fins), in
// schools at three depths (deeper fish smaller, softer, dimmer, cooler and slower) that keep apart within their own
// depth. Above them swim three large koi near the surface. Hold a key and one koi, picked at random, swims to it, settles
// with a tail wiggle and lunges at the key three times, mouth opening, then moves on. A tap makes a crisp small splash on the
// surface; a slap (three or more keys at once) grows it into a
// big splash and sends nearby fish fleeing. Each koi wanders off the edges now and then (roamWidth), so about two thirds of
// them are in view at once, and drifts a little deeper and back (koiRise). Under them the water carries faint sunlight
// rippling over the floor and rings where the large koi gulp at the surface.
partial class CenterpieceService
{
    // The varieties: file name and display name. The three large koi take the first of the chosen ones.
    static readonly string[][] koiKinds =
    {
        new[] { "kohaku", "Kohaku" }, new[] { "showa", "Showa" }, new[] { "yamabuki", "Yamabuki Ogon" }, new[] { "sanke", "Taisho Sanke" },
        new[] { "tancho", "Tancho" }, new[] { "asagi", "Asagi" }, new[] { "utsuri", "Shiro Utsuri" }, new[] { "bekko", "Shiro Bekko" },
        new[] { "platinum", "Platinum Ogon" }, new[] { "shusui", "Shusui" }, new[] { "ochiba", "Ochiba" }, new[] { "chagoi", "Chagoi" },
        new[] { "kohaku-b", "Kohaku" },
    };

    static string KoiPicture(string kind) { return AquariumPicture("koi-" + kind + ".png"); }

    static string AquariumPicture(string name)
    {
        var file = System.IO.Path.Combine(AppDomain.CurrentDomain.BaseDirectory, "studio", "aquarium", name);
        if (!System.IO.File.Exists(file)) throw new InvalidOperationException("The Aquarium's koi pictures (studio\\aquarium) are missing from this app's folder.");
        return "data:image/png;base64," + Convert.ToBase64String(System.IO.File.ReadAllBytes(file));
    }

    // Template choices (all optional): fish 6 to 15 (three of them large), varieties (file names from koiKinds),
    // depth "layered" (three depths), "shallow" or "deep", reactions 0.5 to 1.5 (splash size and how far fish flee),
    // curiosity 0 to 1 (how soon a feeder comes to a held key).
    Dictionary<string, object> AquariumProject(Dictionary<string, object> options)
    {
        Func<string, double, double, double, double> option = (k, low, high, fallback) => { var v = J.Get(options, k); double d; return v != null && double.TryParse(Convert.ToString(v, System.Globalization.CultureInfo.InvariantCulture), System.Globalization.NumberStyles.Float, System.Globalization.CultureInfo.InvariantCulture, out d) && !double.IsNaN(d) ? Math.Max(low, Math.Min(high, d)) : fallback; };
        int count = (int)Math.Round(option("fish", 6, 15, 12));
        double reactions = option("reactions", 0.5, 1.5, 1), curiosity = option("curiosity", 0, 1, 0.6);
        string depthStyle = J.S(options, "depth"); if (depthStyle != "shallow" && depthStyle != "deep") depthStyle = "layered";
        var chosen = J.A(options, "varieties").Select(Convert.ToString).Where(v => koiKinds.Any(k => k[0] == v)).Distinct().ToList();
        var kinds = (chosen.Count > 0 ? koiKinds.Where(k => chosen.Contains(k[0])) : koiKinds).ToArray();

        var layers = new List<object>();
        // The water, in one full-screen pass under the fish (each extra full-screen layer costs the keyboard a lot): black,
        // with faint sunlight rippling over the floor and rings where the large koi gulp (pondSlot, koiGulp;
        // device_xcc_effects.py pond_surface).
        var water = WeScene.Layer("aq-water", "Black water", "image", 0, 0, 1920, 550);
        water["image"] = AquariumPicture("pond-caustics.png"); water["imageMotion"] = "pond"; water["pondSlots"] = 3; // the three large koi (big, below)
        water["color"] = "#000000"; water["color2"] = "#02090b";
        layers.Add(water);
        var rules = new List<object>();

        // Schools, deepest first so nearer fish swim over them: depth, length, beat, pace, roam, spacing.
        var levels = new[] { new { D = 0.8, W = 190.0, Beat = 0.7, Pace = 0.55, Roam = 300.0, Space = 260.0, Label = "deep" },
                             new { D = 0.4, W = 250.0, Beat = 0.85, Pace = 0.75, Roam = 380.0, Space = 330.0, Label = "mid-water" },
                             new { D = 0.1, W = 310.0, Beat = 1.0, Pace = 0.9, Roam = 440.0, Space = 400.0, Label = "near the surface" } };
        if (depthStyle == "shallow") levels = levels.Skip(1).ToArray();
        if (depthStyle == "deep") levels = levels.Take(2).ToArray();
        int big = 3, school = count - big;
        var random = new Random(4021);
        for (int k = 0; k < school; k++)
        {
            int level = k * levels.Length / school;
            var d = levels[level];
            var kind = kinds[(k + big) % kinds.Length];
            double w = d.W * (0.9 + random.NextDouble() * 0.2);
            var fish = KoiLayer("aq-koi-" + (k + 1), kind, d.Label, w, d.D, d.Beat, d.Pace, d.Roam, random);
            fish["schoolLevel"] = level; fish["schoolSpace"] = d.Space; fish["schoolForce"] = 1100;
            layers.Add(fish);
        }
        // Three large koi near the surface, apart from the schools.
        for (int f = 0; f < big; f++)
        {
            var fish = KoiLayer("aq-big-" + (f + 1), kinds[f % kinds.Length], "large, near the surface", 380 * (0.94 + random.NextDouble() * 0.12), 0, 1.05, 0.8, 420, random);
            fish["x"] = 120 + f * 560 + random.NextDouble() * 200; fish["schoolLevel"] = 9; fish["schoolSpace"] = 480; fish["schoolForce"] = 1300;
            fish["pondSlot"] = f; fish["koiGulp"] = true;
            layers.Add(fish);
        }
        // Every koi can feed: each hold, one of them (picked at random by the press time) comes up to the key. Each has its
        // own approach rule; the feed cue is shared, and only the fish at the key shows it (koi_cues' nearness).
        var swimmers = layers.OfType<Dictionary<string, object>>().Where(l => J.S(l, "imageMotion") == "koi").ToList();
        for (int f = 0; f < swimmers.Count; f++)
        {
            var fish = swimmers[f]; string id = J.S(fish, "id");
            fish["koiFeeder"] = true; fish["curiousStill"] = 1; fish["curiousGrow"] = Math.Round(Math.Max(1, 360 / Math.Max(1, J.N(fish, "width"))), 2); fish["curiousReach"] = Math.Round(0.42 * Math.Max(360, J.N(fish, "width")));
            var come = WeScene.Rule(id + "-feed", "investigate", "#9fc9cf", 1, 30); come["target"] = id;
            come["lottery"] = swimmers.Count; come["lotteryIndex"] = f; come["stay"] = 7.5;
            come["radius"] = 4000; come["distance"] = 0; come["circle"] = 0; come["delay"] = Math.Round(0.7 - curiosity * 0.6, 2); rules.Add(come);
        }
        var feed = WeScene.Rule("aq-cue-feed", "pulse", "#9fc9cf", 0.01, 0.1); feed["koiCue"] = "feed"; rules.Add(feed);


        // Splashes: a small one for every press, a big one for a hard press. They go on the key effects layer as small
        // quads around the key (CenterpieceNative.cs moves them there), so the effect cap and calm typing hold them.
        rules.Add(WeScene.Rule("aq-splash", "ripple", "#bfe3e8", reactions, 1.2));
        var wave = WeScene.Rule("aq-hard-splash", "ripple", "#d9f1f4", reactions, 1.8); wave["nativeSize"] = 2.4; wave["hardPress"] = true; rules.Add(wave);
        // A hard press: nearby fish flee (the Blueprint) and startle (koi_image's C-start, from the spook cue).
        var flee = WeScene.Rule("aq-flee", "flee", "#9fc9cf", 1, 2.2); flee["radius"] = 520 * reactions; flee["distance"] = 380 * reactions; flee["hardPress"] = true; rules.Add(flee);
        var spook = WeScene.Rule("aq-cue-spook", "pulse", "#9fc9cf", 0.01, 0.1); spook["koiCue"] = "spook"; spook["hardPress"] = true; rules.Add(spook);
        var letGo = WeScene.Rule("aq-cue-let-go", "pulse", "#9fc9cf", 0.01, 0.1); letGo["trigger"] = "keyUp"; letGo["koiCue"] = "letGo"; rules.Add(letGo);

        // "AI Koi" is the showcase build: the template with its default choices, under its own name.
        var project = NewProject(J.S(options, "preset") == "ai-koi" ? "AI Koi" : "Aquarium · koi", layers.ToArray());
        project["rules"] = rules.ToArray();
        project["description"] = "Koi on black water. Made with Xeneon Control Center's Aquarium template; koi art from Living Koi Sanctuary (MIT).";
        return project;
    }

    static Dictionary<string, object> KoiLayer(string id, string[] kind, string label, double w, double depth, double beat, double pace, double roam, Random random)
    {
        var fish = WeScene.Layer(id, kind[1] + " · " + label, "image", 80 + random.NextDouble() * 1500, 40 + random.NextDouble() * 380, w, w / 2);
        fish["rotation"] = Math.Round(random.NextDouble() * 360 - 180);
        fish["image"] = KoiPicture(kind[0]);
        fish["imageMotion"] = "koi"; fish["koiDepth"] = depth; fish["speed"] = Math.Round(beat * (0.9 + random.NextDouble() * 0.2), 2); fish["seed"] = 300 + random.Next(0, 9000);
        fish["roamHeight"] = 230; fish["roamWidth"] = 1700; fish["roamEdge"] = 1850;
        // Rising and sinking: how far (in koiDepth units), how fast and from where, the same for its Blueprint (scale) and shader (depth).
        int seed = Convert.ToInt32(fish["seed"]); fish["koiRise"] = 0.14;
        fish["koiRiseRate"] = Math.Round(0.097 + (seed * 0.6180339 % 1) * 0.06, 4); fish["koiRisePhase"] = Math.Round((seed * 0.7548777 % 1) * 6.2832, 3);
        fish["motion"] = J.O("type", "roam", "speed", Math.Round(pace * (0.85 + random.NextDouble() * 0.3), 2), "distance", roam, "turn", true);
        return fish;
    }

    // Before a build: the hard press rules become a slap (three or more keys at once), and the design says so.
    string HardPressMode(Dictionary<string, object> project)
    {
        var hard = J.A(project, "rules").OfType<Dictionary<string, object>>().Where(r => J.B(r, "hardPress")).ToList();
        if (hard.Count == 0) return null;
        // The owner's ordinary typing reaches the bottom of the key, so depth cannot tell a hard press: a slap (three keys
        // down within 60 ms, a palm on the keys) is the hard press instead.
        foreach (var r in hard) { r["slap"] = true; r["slapWindow"] = 0.06; r.Remove("minDepth"); }
        return "Hard press: a slap, three or more keys hit at once (within 60 ms). Typing never sets it off.";
    }
}
