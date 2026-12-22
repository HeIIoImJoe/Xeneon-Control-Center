// ---------- Which colour the Starlight X dongle should show for a battery level (kept apart so it can be checked on its own) ----------
// The dongle's Battery Level mode has fixed colours. Its Custom Color mode draws the same five-light battery bar in one
// chosen colour, so the app gets a colour per level by changing that one colour as the battery moves between fifths.
static class MouseLedRule
{
    public const int Bands = 5;
    public static readonly int[] Default = { 0xff2a2a, 0xff8a00, 0xffe000, 0x00d0ff, 0x8a2be2 }; // lowest fifth first

    // The fifth a level falls in: 0 for 1-20% up to 4 for 81-100%. Going up needs 3% more than going down unless the
    // mouse is charging, so a reading that wobbles on a border doesn't flip the light back and forth. last: -1 = none yet.
    public static int Band(int percent, int last, bool charging)
    {
        int band = System.Math.Max(0, System.Math.Min(Bands - 1, (percent - 1) / 20));
        if (last < 0 || band <= last || charging) return band;
        int held = System.Math.Max(0, System.Math.Min(Bands - 1, (percent - 4) / 20));
        return System.Math.Max(last, held);
    }

    public enum Act { Nothing, Write, GiveUp }

    // applied: the colour the app last put on the dongle, -1 = none yet. If the light has since been set to something
    // else (XPANEL, or the mouse's memory was reset), that choice wins and the level colours turn themselves off.
    public static Act Decide(int mode, int color, int applied, int wanted)
    {
        if (applied < 0) return mode == 2 && color == wanted ? Act.Nothing : Act.Write;
        if (mode != 2) return Act.GiveUp;
        if (color == wanted) return Act.Nothing;
        return color == applied ? Act.Write : Act.GiveUp;
    }
}
