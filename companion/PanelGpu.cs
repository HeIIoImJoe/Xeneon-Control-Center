using System;
using System.Runtime.InteropServices;

// ---------- Which graphics card a panel's Edge draws with ----------
// Edge draws on the PC's default graphics card, not on the one wired to the screen it shows on. On a PC with two (the
// Edge plugged into the processor's graphics, the main monitors into a big graphics card) the panel was drawn on the big
// card and Windows then copied every frame across to the other: about a quarter of a high-end card busy for a panel
// standing still, and in the way of games. So the screen's own card is found (Windows tells which card drives a
// screen) and Edge is asked for that kind: --force_low_power_gpu or --force_high_performance_gpu, the switches Chromium
// itself offers. With one card, or if anything cannot be read, Edge is left to choose as before.
static class PanelGpu
{
    [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
    struct OpenGdi { [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 32)] public string DeviceName; public uint Adapter; public uint Low; public int High; public uint Source; }
    [StructLayout(LayoutKind.Sequential)] struct CloseAdapter { public uint Adapter; }
    [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
    struct Desc1
    {
        [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 128)] public string Description;
        public uint Vendor, Device, SubSys, Revision;
        public UIntPtr VideoMemory, SystemMemory, SharedMemory;
        public uint Low; public int High; public uint Flags;
    }
    [DllImport("gdi32.dll")] static extern int D3DKMTOpenAdapterFromGdiDisplayName(ref OpenGdi a);
    [DllImport("gdi32.dll")] static extern int D3DKMTCloseAdapter(ref CloseAdapter c);
    [DllImport("dxgi.dll")] static extern int CreateDXGIFactory1(ref Guid id, out IntPtr factory);
    [UnmanagedFunctionPointer(CallingConvention.StdCall)] delegate int EnumByPreference(IntPtr self, uint index, int preference, ref Guid id, out IntPtr adapter);
    [UnmanagedFunctionPointer(CallingConvention.StdCall)] delegate int GetDesc1(IntPtr self, out Desc1 desc);
    [UnmanagedFunctionPointer(CallingConvention.StdCall)] delegate uint Release(IntPtr self);

    // The card wired to a screen (its GDI name, such as \\.\DISPLAY5), as a LUID, or 0 when it cannot be told.
    static long ScreenCard(string screen)
    {
        var a = new OpenGdi { DeviceName = screen };
        if (D3DKMTOpenAdapterFromGdiDisplayName(ref a) != 0) return 0;
        var c = new CloseAdapter { Adapter = a.Adapter };
        D3DKMTCloseAdapter(ref c);
        return ((long)a.High << 32) | a.Low;
    }

    static T Method<T>(IntPtr com, int slot) where T : class
    {
        var table = Marshal.ReadIntPtr(com);
        return Marshal.GetDelegateForFunctionPointer(Marshal.ReadIntPtr(table, slot * IntPtr.Size), typeof(T)) as T;
    }

    // The first hardware card Windows lists for a preference (1: least power, 2: most performance), as a LUID, or 0.
    static long FirstCard(IntPtr factory, int preference)
    {
        var id = new Guid("29038f61-3839-4626-91fd-086879011a05"); // IDXGIAdapter1
        for (uint i = 0; i < 8; i++)
        {
            IntPtr adapter;
            // IDXGIFactory6::EnumAdapterByGpuPreference is the 30th method (slot 29) of the factory's table.
            if (Method<EnumByPreference>(factory, 29)(factory, i, preference, ref id, out adapter) != 0) return 0;
            try
            {
                Desc1 d;
                if (Method<GetDesc1>(adapter, 10)(adapter, out d) != 0) continue; // IDXGIAdapter1::GetDesc1
                if ((d.Flags & 2) != 0) continue; // DXGI_ADAPTER_FLAG_SOFTWARE (the Basic Render Driver)
                return ((long)d.High << 32) | d.Low;
            }
            finally { Method<Release>(adapter, 2)(adapter); }
        }
        return 0;
    }

    // The switch for Edge on this screen, with a space in front, or "" to leave Edge's own choice.
    public static string SwitchFor(string screen)
    {
        try
        {
            if (string.IsNullOrEmpty(screen)) return "";
            long card = ScreenCard(screen);
            if (card == 0) return "";
            var id = new Guid("c1b6694f-ff09-44a9-b03c-77900a0a1d17"); // IDXGIFactory6 (Windows 10 1803 and later)
            IntPtr factory;
            if (CreateDXGIFactory1(ref id, out factory) != 0 || factory == IntPtr.Zero) return "";
            try
            {
                long low = FirstCard(factory, 1), high = FirstCard(factory, 2);
                if (low == 0 || high == 0 || low == high) return ""; // one card: nothing to choose
                if (card == low) return " --force_low_power_gpu";
                if (card == high) return " --force_high_performance_gpu";
                return "";
            }
            finally { Method<Release>(factory, 2)(factory); }
        }
        catch (Exception e) { Log.Write("panel gpu: " + e.Message); return ""; }
    }
}
