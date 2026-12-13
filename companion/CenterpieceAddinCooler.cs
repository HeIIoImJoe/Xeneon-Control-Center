using System;
using System.Drawing;
using System.Linq;

// ---------- Keyboard add-in for the cooler (pump-lcd session) ----------
// The liquid temperature, with the pump's speed under it. The readings come from iCUE's sensors plugin, which the widget
// pushes to the 'sensors' service (the panel in iCUE, and round.js on the cooler's own LCD), or from the optional
// sensor helper ('hardware') when a pump sits on a motherboard header. Model in whole degrees and hundreds of rpm.
// To merge: add RegisterCooler(); to RegisterAppAddins() in CenterpieceAddinsApps.cs.

partial class CenterpieceService
{
    static void RegisterCooler()
    {
        Func<double?> liquid = () => Sensor((id, name, unit) => (unit.Contains("°") || IsTemp(unit)) && (name.Contains("liquid") || name.Contains("coolant") || name.Contains("water")));
        Func<double?> pump = () => Sensor((id, name, unit) => unit.ToLowerInvariant() == "rpm" && name.Contains("pump"));
        OverlayAddins.Register(new OverlayAddin
        {
            Id = "cooler", Name = "Cooler: liquid temperature and pump", Group = "PC", W = 240, H = 104, Wants = new[] { "sensors", "hardware" },
            Options = new[] { new[] { "pump", "Pump speed", "on", "Show", "off", "Hide" } },
            Model = c =>
            {
                var t = liquid();
                if (t == null) return "none";
                var p = c.Opt("pump") == "off" ? null : pump();
                return Math.Round(t.Value) + "|" + (p == null ? "" : (Math.Round(p.Value / 100) * 100).ToString());
            },
            Draw = (c, g, r) =>
            {
                var th = c.Theme;
                var t = liquid();
                if (t == null) { c.Text(g, "No liquid sensor", 12, FontStyle.Regular, th.Dim, r, StringAlignment.Center, true, StringAlignment.Center); return; }
                var p = c.Opt("pump") == "off" ? null : pump();
                double deg = Math.Round(t.Value);
                // 20 to 50 °C across the bar, as the cooler's own round face; hot from 45 °C.
                c.Stat(g, r, "LIQUID", deg + "°", p == null ? "" : "Pump " + (Math.Round(p.Value / 100) * 100).ToString("N0") + " rpm",
                    Math.Max(0, Math.Min(1, (deg - 20) / 30)), deg >= 45 ? th.Hot : th.Accent);
            }
        });
    }
}
