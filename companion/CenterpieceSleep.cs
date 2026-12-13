using System;
using System.Runtime.InteropServices;
using System.Threading;
using System.Windows.Forms;

// ---------- Keyboard screen time-out ----------
// The overlay sends a fresh picture whenever what it shows changes (the clock, music, sensors), and that traffic keeps the
// keyboard's own sleep timer from ever running out. After the chosen minutes with no keyboard or mouse use on the PC, or when
// Windows turns the screens off or locks, the overlay sends nothing at all (no pictures, no key-report requests) so the
// keyboard can go dark on its own. No screen-off command is sent: the keyboard's own one is not verified yet.
partial class CenterpieceService
{
    int ovSleepMin = ScreenSleepRule.Default;
    volatile string ovAsleep; // why the screen is left to sleep, or null while awake

    [DllImport("user32.dll")] static extern bool GetLastInputInfo(ref CpLastInput info);
    [StructLayout(LayoutKind.Sequential)] struct CpLastInput { public int Size; public uint Time; }

    static Func<long> IdleNow = IdleMs; // swapped only by the offline check, to fake idle time

    static long IdleMs()
    {
        var input = new CpLastInput { Size = Marshal.SizeOf(typeof(CpLastInput)) };
        return GetLastInputInfo(ref input) ? unchecked((uint)Environment.TickCount - input.Time) : 0;
    }

    // Checked by the overlay before it does anything: true means send and draw nothing now.
    bool ScreenAsleep()
    {
        int minutes;
        lock (ovGate) minutes = ovSleepMin;
        ScreenWatch.Start(); // cheap after the first call; started with the overlay so a lock before the time-out is turned on is not missed
        var why = ScreenSleepRule.Why(minutes, IdleNow(), ScreenWatch.DisplaysOff, ScreenWatch.Locked);
        var was = ovAsleep;
        if (why == was) return why != null;
        ovAsleep = why;
        if (why == null)
        {
            // Put back what was showing, straight away
            Log.Write("centerpiece overlay: screen awake, sending again");
            ovForce = true;
            SetStatus("Waking");
        }
        else
        {
            if (was == null) Log.Write("centerpiece overlay: screen left to sleep (" + why + ") after " + ovFrames + " pictures");
            SetStatus("Asleep: " + why);
        }
        return why != null;
    }
}

// Whether Windows has turned the screens off or locked, told by Windows itself (no polling). A hidden window of its own
// on its own thread, started with the overlay.
class ScreenWatch : NativeWindow
{
    [DllImport("user32.dll")] static extern IntPtr RegisterPowerSettingNotification(IntPtr recipient, ref Guid setting, int flags);
    [DllImport("wtsapi32.dll")] static extern bool WTSRegisterSessionNotification(IntPtr window, int flags);
    [DllImport("user32.dll")] static extern IntPtr OpenInputDesktop(int flags, bool inherit, int access);
    [DllImport("user32.dll")] static extern bool CloseDesktop(IntPtr desktop);

    static readonly Guid DisplayState = new Guid("6FE69556-704A-47A0-8F24-C28D936FDA47"); // GUID_CONSOLE_DISPLAY_STATE
    static int started;
    static DateTime failedAt = DateTime.MinValue;
    static ScreenWatch window; // held here: NativeWindow only keeps a weak hold on itself, and a collected one would take its window procedure with it
    public static volatile bool DisplaysOff, Locked;

    public static void Start()
    {
        if ((DateTime.UtcNow - failedAt).TotalMinutes < 1 || Interlocked.Exchange(ref started, 1) == 1) return;
        var t = new Thread(() =>
        {
            try
            {
                // Locked already? The input desktop cannot be opened while the lock screen is up.
                var desk = OpenInputDesktop(0, false, 0x0100);
                if (desk == IntPtr.Zero) Locked = true; else CloseDesktop(desk);
                var w = window = new ScreenWatch();
                w.CreateHandle(new CreateParams { Caption = "Control Center screen watch" });
                var g = DisplayState;
                if (RegisterPowerSettingNotification(w.Handle, ref g, 0) == IntPtr.Zero) Log.Write("centerpiece overlay: screen on/off events unavailable");
                if (!WTSRegisterSessionNotification(w.Handle, 0)) Log.Write("centerpiece overlay: lock events unavailable");
                Application.Run();
            }
            catch (Exception e) { Log.Write("centerpiece overlay: screen watch: " + e.Message); failedAt = DateTime.UtcNow; started = 0; } // tried again in a minute
        }) { IsBackground = true, Name = "centerpiece screen watch" };
        t.SetApartmentState(ApartmentState.STA);
        t.Start();
    }

    protected override void WndProc(ref Message m)
    {
        // WM_POWERBROADCAST / PBT_POWERSETTINGCHANGE: { Guid, uint length, data } with data 0 = off, 1 = on, 2 = dimmed
        if (m.Msg == 0x218 && (long)m.WParam == 0x8013 && m.LParam != IntPtr.Zero)
        {
            var setting = (Guid)Marshal.PtrToStructure(m.LParam, typeof(Guid));
            if (setting == DisplayState) DisplaysOff = Marshal.ReadInt32(m.LParam, 20) == 0;
        }
        // WM_WTSSESSION_CHANGE: 7 = locked, 8 = unlocked
        else if (m.Msg == 0x2B1)
        {
            if ((long)m.WParam == 7) Locked = true;
            else if ((long)m.WParam == 8) Locked = false;
        }
        base.WndProc(ref m);
    }
}
