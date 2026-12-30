using System;
using System.Collections.Generic;
using System.Linq;
using Windows.Gaming.Input;

// ---------- Game controllers: which are connected, and their battery ----------
// Windows' own game-controller reports (Windows.Gaming.Input) work from a tray app with no window or focus. Checked
// with an Xbox Elite Series 2 over Bluetooth. Some controllers only pretend: a SCUF Omega on its USB receiver shows as
// a wired Xbox 360 controller with a "full" battery that never changes, so it is listed as connected, battery unknown.

class ControllersService : Service
{
    // Vendor and product ids, newest first where Microsoft reused names.
    static readonly Dictionary<uint, string> Names = new Dictionary<uint, string>
    {
        { 0x045E0B00, "Xbox Elite Series 2" }, { 0x045E0B05, "Xbox Elite Series 2" }, { 0x045E0B22, "Xbox Elite Series 2" },
        { 0x045E02E3, "Xbox Elite controller" },
        { 0x045E0B12, "Xbox Wireless Controller" }, { 0x045E0B13, "Xbox Wireless Controller" }, { 0x045E0B20, "Xbox Wireless Controller" },
        { 0x045E0B21, "Xbox Adaptive Controller" }, { 0x045E02EA, "Xbox Wireless Controller" }, { 0x045E02FD, "Xbox Wireless Controller" },
        { 0x045E02E0, "Xbox Wireless Controller" }, { 0x045E0B0A, "Xbox Adaptive Controller" },
        { 0x1B1C3A29, "SCUF Omega" }, { 0x1B1C3A2A, "SCUF Omega" }
    };

    // Controllers whose battery report is a fixed placeholder.
    static readonly HashSet<uint> NoBattery = new HashSet<uint> { 0x1B1C3A29, 0x1B1C3A2A };

    bool listening;

    // Time left: worked out from how fast the level has fallen since this app first saw the controller on battery. Nothing
    // is said until it has fallen 10 points over at least half an hour; charging, a rise or a gap starts the count again.
    internal class Run { public int First, Last; public DateTime From, Seen; }
    readonly Dictionary<string, Run> runs = new Dictionary<string, Run>();
    internal static object Left(Dictionary<string, Run> runs, string id, object battery, string power, DateTime now)
    {
        if (battery == null || power != "discharging") { runs.Remove(id); return null; }
        int level = (int)battery;
        Run r;
        if (!runs.TryGetValue(id, out r) || level > r.Last || (now - r.Seen).TotalMinutes > 10) runs[id] = r = new Run { First = level, From = now };
        r.Last = level; r.Seen = now;
        double minutes = (now - r.From).TotalMinutes;
        if (r.First - level < 10 || minutes < 30) return null;
        return (int)Math.Max(10, Math.Round(level * minutes / (r.First - level) / 10) * 10); // to ten minutes
    }

    public ControllersService() : base("controllers", 60000) { }

    // The low-battery pop-up shows whatever page is up; a read a minute costs almost nothing.
    public override bool AlwaysOn { get { return true; } }

    protected override object Read()
    {
        if (!listening)
        {
            listening = true;
            // A controller turning on or off shows at once instead of at the next minute.
            RawGameController.RawGameControllerAdded += (s, c) => Refresh();
            RawGameController.RawGameControllerRemoved += (s, c) => Refresh();
        }
        var list = new List<object>();
        foreach (var c in RawGameController.RawGameControllers.ToList())
        {
            uint key = (uint)c.HardwareVendorId << 16 | c.HardwareProductId;
            string name;
            if (!Names.TryGetValue(key, out name))
            {
                try { name = c.DisplayName; } catch (Exception) { name = null; }
                if (string.IsNullOrEmpty(name) || name.StartsWith("HID-compliant", StringComparison.OrdinalIgnoreCase))
                    name = c.HardwareVendorId == 0x045E ? "Xbox controller" : c.HardwareVendorId == 0x1B1C || c.HardwareVendorId == 0x2E95 ? "SCUF controller" : "Game controller";
            }
            object battery = null; string power = "unknown";
            if (!NoBattery.Contains(key) && c.HardwareVendorId != 0x2E95)
            {
                try
                {
                    var r = c.TryGetBatteryReport();
                    if (r != null)
                    {
                        power = r.Status.ToString().ToLowerInvariant(); // charging, discharging, idle, notpresent
                        if (r.Status != Windows.System.Power.BatteryStatus.NotPresent && r.RemainingCapacityInMilliwattHours.HasValue &&
                            r.FullChargeCapacityInMilliwattHours.HasValue && r.FullChargeCapacityInMilliwattHours.Value > 0)
                            battery = (int)Math.Round(100.0 * r.RemainingCapacityInMilliwattHours.Value / r.FullChargeCapacityInMilliwattHours.Value);
                    }
                }
                catch (Exception) { }
            }
            string id;
            try { id = c.NonRoamableId; } catch (Exception) { id = key.ToString("X8"); }
            list.Add(J.O("id", id, "name", name, "wireless", c.IsWireless, "battery", battery, "power", power, "left", Left(runs, id, battery, power, DateTime.UtcNow),
                "scuf", c.HardwareVendorId == 0x1B1C || c.HardwareVendorId == 0x2E95));
        }
        return J.O("list", list.ToArray());
    }
}
