// ---------- When the keyboard screen should sleep (kept apart so it can be checked on its own) ----------
// Sending overlay pictures keeps the keyboard's own sleep timer from running, so the overlay stops sending when this says so
// and the keyboard then goes dark by itself. Fresh input always wins, so a key press or a mouse move wakes it at once.
static class ScreenSleepRule
{
    public static readonly int[] Choices = { 0, 1, 2, 5, 10, 15, 30 }; // minutes; 0 = never
    public const int Default = 10;

    public static bool Valid(int minutes) { return System.Array.IndexOf(Choices, minutes) >= 0; }

    // Why the screen should be asleep now, or null to keep it awake.
    public static string Why(int minutes, long idleMs, bool displaysOff, bool locked)
    {
        if (minutes <= 0) return null;
        if (locked) return "the PC is locked";
        if (idleMs < 2000) return null; // Windows reports the screens back on a moment after the input that woke them
        if (displaysOff) return "the PC's screens are off";
        if (idleMs >= minutes * 60000L) return "no input for " + minutes + (minutes == 1 ? " minute" : " minutes");
        return null;
    }
}
