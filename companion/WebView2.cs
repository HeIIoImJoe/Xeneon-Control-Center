using System;
using System.IO;
using System.Runtime.InteropServices;
using Microsoft.Win32;

// ---------- Microsoft Edge WebView2 inside the app's own windows ----------
// The pop-out windows (PopOut.cs) show one tile of the panel in a window that belongs to this process, so nothing is
// done to another program's windows. WebView2's runtime comes with Windows 11 and with Edge on Windows 10. No SDK files
// are shipped: like the SDK's loader, this finds the installed runtime in the registry and asks its client library for
// an environment. Only the calls the pop-outs use are declared; every interface keeps its vtable order (WebView2.h),
// with unused slots as placeholders. Strings are LPWSTR, never BSTR.

static class WebView2
{
    [UnmanagedFunctionPointer(CallingConvention.StdCall)]
    delegate int CreateEnvironment([MarshalAs(UnmanagedType.U1)] bool checkRunning, int runtimeType,
        [MarshalAs(UnmanagedType.LPWStr)] string dataDir, IntPtr options, ICoreWebView2CreateCoreWebView2EnvironmentCompletedHandler done);
    [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)] static extern IntPtr LoadLibraryEx(string path, IntPtr file, uint flags);
    [DllImport("kernel32.dll", CharSet = CharSet.Ansi)] static extern IntPtr GetProcAddress(IntPtr module, string name);

    const string ClientKey = @"SOFTWARE\Microsoft\EdgeUpdate\Clients\{F3017226-FE2A-4295-8BDF-00C3A9A7E4C5}";

    // The installed runtime's folder (…\EdgeWebView\Application\<version>), machine-wide or for this user; null if none.
    public static string RuntimeFolder()
    {
        foreach (var hive in new[] { RegistryHive.LocalMachine, RegistryHive.CurrentUser })
            foreach (var view in new[] { RegistryView.Registry32, RegistryView.Registry64 })
                try
                {
                    using (var root = RegistryKey.OpenBaseKey(hive, view))
                    using (var key = root.OpenSubKey(ClientKey))
                    {
                        if (key == null) continue;
                        var version = key.GetValue("pv") as string;
                        var location = key.GetValue("location") as string;
                        if (string.IsNullOrEmpty(version) || version == "0.0.0.0" || string.IsNullOrEmpty(location)) continue;
                        var folder = Path.Combine(location, version);
                        if (File.Exists(ClientDll(folder))) return folder;
                    }
                }
                catch (Exception) { }
        return null;
    }

    static string ClientDll(string folder) { return Path.Combine(folder, @"EBWebView\x64\EmbeddedBrowserWebView.dll"); }

    public static bool Available { get { return RuntimeFolder() != null; } }

    // Starts an environment with its own profile folder; done runs on this (STA, message-pumping) thread.
    public static void Start(string dataDir, Action<int, ICoreWebView2Environment> done, string switches = null)
    {
        var folder = RuntimeFolder();
        if (folder == null) throw new InvalidOperationException("Microsoft Edge WebView2 Runtime is not installed.");
        var module = LoadLibraryEx(ClientDll(folder), IntPtr.Zero, 0x8); // LOAD_WITH_ALTERED_SEARCH_PATH: its own folder's DLLs
        if (module == IntPtr.Zero) throw new InvalidOperationException("WebView2 did not load (error " + Marshal.GetLastWin32Error() + ").");
        var entry = GetProcAddress(module, "CreateWebViewEnvironmentWithOptionsInternal");
        if (entry == IntPtr.Zero) throw new InvalidOperationException("This WebView2 version is not supported.");
        var create = (CreateEnvironment)Marshal.GetDelegateForFunctionPointer(entry, typeof(CreateEnvironment));
        Directory.CreateDirectory(dataDir);
        var options = switches == null ? IntPtr.Zero : Marshal.GetComInterfaceForObject(new EnvironmentOptions(switches), typeof(ICoreWebView2EnvironmentOptions));
        var hr = create(true, 0, dataDir, options, new EnvironmentDone(done)); // 0: the installed runtime
        if (options != IntPtr.Zero) Marshal.Release(options);
        if (hr < 0) Marshal.ThrowExceptionForHR(hr);
    }
}

[StructLayout(LayoutKind.Sequential)] public struct WvRect { public int Left, Top, Right, Bottom; }
[StructLayout(LayoutKind.Sequential)] public struct WvColor { public byte A, R, G, B; }

// Switches for one environment (the YouTube Music player's; the pop-outs use none).
[ComImport, Guid("2FDE08A8-1E9A-4766-8C05-95A9CEB9D1C5"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
public interface ICoreWebView2EnvironmentOptions
{
    [return: MarshalAs(UnmanagedType.LPWStr)] string GetAdditionalBrowserArguments();
    void SetAdditionalBrowserArguments([MarshalAs(UnmanagedType.LPWStr)] string value);
    [return: MarshalAs(UnmanagedType.LPWStr)] string GetLanguage();
    void SetLanguage([MarshalAs(UnmanagedType.LPWStr)] string value);
    [return: MarshalAs(UnmanagedType.LPWStr)] string GetTargetCompatibleBrowserVersion();
    void SetTargetCompatibleBrowserVersion([MarshalAs(UnmanagedType.LPWStr)] string value);
    int GetAllowSingleSignOnUsingOSPrimaryAccount();
    void SetAllowSingleSignOnUsingOSPrimaryAccount(int on);
}
[ComVisible(true)]
public sealed class EnvironmentOptions : ICoreWebView2EnvironmentOptions
{
    readonly string switches;
    public EnvironmentOptions(string switches) { this.switches = switches; }
    public string GetAdditionalBrowserArguments() { return switches; }
    public void SetAdditionalBrowserArguments(string value) { }
    public string GetLanguage() { return null; }
    public void SetLanguage(string value) { }
    public string GetTargetCompatibleBrowserVersion() { return "100.0.1185.39"; } // the oldest runtime that will do
    public void SetTargetCompatibleBrowserVersion(string value) { }
    public int GetAllowSingleSignOnUsingOSPrimaryAccount() { return 0; }
    public void SetAllowSingleSignOnUsingOSPrimaryAccount(int on) { }
}

// ---- Callbacks this app gives WebView2 ----

[ComImport, Guid("57213F19-00E6-49FA-8E07-898EA01ECBD2"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
public interface ICoreWebView2WebMessageReceivedEventHandler { void Invoke(ICoreWebView2 sender, ICoreWebView2WebMessageReceivedEventArgs args); }

[ComImport, Guid("4E8A3389-C9D8-4BD2-B6B5-124FEE6CC14D"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
public interface ICoreWebView2CreateCoreWebView2EnvironmentCompletedHandler { void Invoke(int hr, ICoreWebView2Environment env); }

[ComImport, Guid("6C4819F3-C9B7-4260-8127-C9F5BDE7F68C"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
public interface ICoreWebView2CreateCoreWebView2ControllerCompletedHandler { void Invoke(int hr, ICoreWebView2Controller controller); }

[ComImport, Guid("9ADBE429-F36D-432B-9DDC-F8881FBD76E3"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
public interface ICoreWebView2NavigationStartingEventHandler { void Invoke(ICoreWebView2 sender, ICoreWebView2NavigationStartingEventArgs args); }

[ComImport, Guid("D4C185FE-C81C-4989-97AF-2D3FA7AB5651"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
public interface ICoreWebView2NewWindowRequestedEventHandler { void Invoke(ICoreWebView2 sender, ICoreWebView2NewWindowRequestedEventArgs args); }

[ComImport, Guid("79E0AEA4-990B-42D9-AA1D-0FCC2E5BC7F1"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
public interface ICoreWebView2ProcessFailedEventHandler { void Invoke(ICoreWebView2 sender, [MarshalAs(UnmanagedType.IUnknown)] object args); }

[ComImport, Guid("15E1C6A3-C72A-4DF3-91D7-D097FBEC6BFD"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
public interface ICoreWebView2PermissionRequestedEventHandler { void Invoke(ICoreWebView2 sender, ICoreWebView2PermissionRequestedEventArgs args); }

[ComImport, Guid("697E05E9-3D8F-45FA-96F4-8FFE1EDEDAF5"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
public interface ICoreWebView2CapturePreviewCompletedHandler { void Invoke(int hr); }

[ComImport, Guid("49511172-CC67-4BCA-9923-137112F4C4CC"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
public interface ICoreWebView2ExecuteScriptCompletedHandler { void Invoke(int hr, [MarshalAs(UnmanagedType.LPWStr)] string json); }

[ComImport, Guid("05EA24BD-6452-4926-9014-4B82B498135D"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
public interface ICoreWebView2FocusChangedEventHandler { void Invoke(ICoreWebView2Controller sender, [MarshalAs(UnmanagedType.IUnknown)] object args); }

[ComVisible(true)]
public sealed class FocusChanged : ICoreWebView2FocusChangedEventHandler
{
    readonly Action on;
    public FocusChanged(Action on) { this.on = on; }
    public void Invoke(ICoreWebView2Controller sender, object args) { on(); }
}
[ComVisible(true)]
public sealed class EnvironmentDone : ICoreWebView2CreateCoreWebView2EnvironmentCompletedHandler
{
    readonly Action<int, ICoreWebView2Environment> done;
    public EnvironmentDone(Action<int, ICoreWebView2Environment> done) { this.done = done; }
    public void Invoke(int hr, ICoreWebView2Environment env) { done(hr, env); }
}
[ComVisible(true)]
public sealed class ControllerDone : ICoreWebView2CreateCoreWebView2ControllerCompletedHandler
{
    readonly Action<int, ICoreWebView2Controller> done;
    public ControllerDone(Action<int, ICoreWebView2Controller> done) { this.done = done; }
    public void Invoke(int hr, ICoreWebView2Controller controller) { done(hr, controller); }
}
[ComVisible(true)]
public sealed class NavigationStarting : ICoreWebView2NavigationStartingEventHandler
{
    readonly Action<ICoreWebView2NavigationStartingEventArgs> on;
    public NavigationStarting(Action<ICoreWebView2NavigationStartingEventArgs> on) { this.on = on; }
    public void Invoke(ICoreWebView2 sender, ICoreWebView2NavigationStartingEventArgs args) { on(args); }
}
[ComVisible(true)]
public sealed class NewWindowRequested : ICoreWebView2NewWindowRequestedEventHandler
{
    readonly Action<ICoreWebView2NewWindowRequestedEventArgs> on;
    public NewWindowRequested(Action<ICoreWebView2NewWindowRequestedEventArgs> on) { this.on = on; }
    public void Invoke(ICoreWebView2 sender, ICoreWebView2NewWindowRequestedEventArgs args) { on(args); }
}
[ComVisible(true)]
public sealed class ProcessFailed : ICoreWebView2ProcessFailedEventHandler
{
    readonly Action on;
    public ProcessFailed(Action on) { this.on = on; }
    public void Invoke(ICoreWebView2 sender, object args) { on(); }
}
[ComVisible(true)]
public sealed class PermissionRequested : ICoreWebView2PermissionRequestedEventHandler
{
    readonly Action<ICoreWebView2PermissionRequestedEventArgs> on;
    public PermissionRequested(Action<ICoreWebView2PermissionRequestedEventArgs> on) { this.on = on; }
    public void Invoke(ICoreWebView2 sender, ICoreWebView2PermissionRequestedEventArgs args) { on(args); }
}
[ComVisible(true)]
public sealed class CaptureDone : ICoreWebView2CapturePreviewCompletedHandler
{
    readonly Action<int> on;
    public CaptureDone(Action<int> on) { this.on = on; }
    public void Invoke(int hr) { on(hr); }
}
[ComVisible(true)]
public sealed class MessageReceived : ICoreWebView2WebMessageReceivedEventHandler
{
    readonly Action<ICoreWebView2WebMessageReceivedEventArgs> on;
    public MessageReceived(Action<ICoreWebView2WebMessageReceivedEventArgs> on) { this.on = on; }
    public void Invoke(ICoreWebView2 sender, ICoreWebView2WebMessageReceivedEventArgs args) { on(args); }
}
[ComVisible(true)]
public sealed class ScriptDone : ICoreWebView2ExecuteScriptCompletedHandler
{
    readonly Action<int, string> on;
    public ScriptDone(Action<int, string> on) { this.on = on; }
    public void Invoke(int hr, string json) { on(hr, json); }
}

// ---- WebView2's own objects ----

[ComImport, Guid("B96D755E-0319-4E92-A296-23436F46A1FC"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
public interface ICoreWebView2Environment
{
    void CreateCoreWebView2Controller(IntPtr parent, ICoreWebView2CreateCoreWebView2ControllerCompletedHandler done);
}

[ComImport, Guid("4D00C0D1-9434-4EB6-8078-8697A560334F"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
public interface ICoreWebView2Controller
{
    int GetIsVisible();
    void SetIsVisible(int visible);
    WvRect GetBounds();
    void SetBounds(WvRect bounds);
    double GetZoomFactor();
    void SetZoomFactor(double zoom);
    void _AddZoomFactorChanged();
    void _RemoveZoomFactorChanged();
    void SetBoundsAndZoomFactor(WvRect bounds, double zoom);
    void MoveFocus(int reason);
    void _AddMoveFocusRequested();
    void _RemoveMoveFocusRequested();
    void AddGotFocus(ICoreWebView2FocusChangedEventHandler h, out long token);
    void _RemoveGotFocus();
    void _AddLostFocus();
    void _RemoveLostFocus();
    void _AddAcceleratorKeyPressed();
    void _RemoveAcceleratorKeyPressed();
    IntPtr GetParentWindow();
    void SetParentWindow(IntPtr parent);
    void NotifyParentWindowPositionChanged();
    void Close();
    ICoreWebView2 GetCoreWebView2();
}

[ComImport, Guid("C979903E-D4CA-4228-92EB-47EE3FA96EAB"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
public interface ICoreWebView2Controller2
{
    // ICoreWebView2Controller's 23 slots first.
    void _0(); void _1(); void _2(); void _3(); void _4(); void _5(); void _6(); void _7(); void _8(); void _9(); void _10(); void _11();
    void _12(); void _13(); void _14(); void _15(); void _16(); void _17(); void _18(); void _19(); void _20(); void _21(); void _22();
    WvColor GetDefaultBackgroundColor();
    void SetDefaultBackgroundColor(WvColor color);
}

[ComImport, Guid("E562E4F0-D7FA-43AC-8D71-C05150499F00"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
public interface ICoreWebView2Settings
{
    int GetIsScriptEnabled(); void SetIsScriptEnabled(int on);
    int GetIsWebMessageEnabled(); void SetIsWebMessageEnabled(int on);
    int GetAreDefaultScriptDialogsEnabled(); void SetAreDefaultScriptDialogsEnabled(int on);
    int GetIsStatusBarEnabled(); void SetIsStatusBarEnabled(int on);
    int GetAreDevToolsEnabled(); void SetAreDevToolsEnabled(int on);
    int GetAreDefaultContextMenusEnabled(); void SetAreDefaultContextMenusEnabled(int on);
    int GetAreHostObjectsAllowed(); void SetAreHostObjectsAllowed(int on);
    int GetIsZoomControlEnabled(); void SetIsZoomControlEnabled(int on);
    int GetIsBuiltInErrorPageEnabled(); void SetIsBuiltInErrorPageEnabled(int on);
}

[ComImport, Guid("76ECEACB-0462-4D94-AC83-423A6793775E"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
public interface ICoreWebView2
{
    ICoreWebView2Settings GetSettings();                                                         // 0
    [return: MarshalAs(UnmanagedType.LPWStr)] string GetSource();                                // 1
    void Navigate([MarshalAs(UnmanagedType.LPWStr)] string uri);                                 // 2
    void NavigateToString([MarshalAs(UnmanagedType.LPWStr)] string html);                        // 3
    void AddNavigationStarting(ICoreWebView2NavigationStartingEventHandler h, out long token);   // 4
    void RemoveNavigationStarting(long token);                                                   // 5
    void _6(); void _7(); void _8(); void _9(); void _10(); void _11(); void _12(); void _13();  // content loading .. navigation completed
    void AddFrameNavigationStarting(ICoreWebView2NavigationStartingEventHandler h, out long token); // 14
    void _15(); void _16(); void _17(); void _18(); void _19();                                  // .. script dialogs
    void AddPermissionRequested(ICoreWebView2PermissionRequestedEventHandler h, out long token); // 20
    void _21();
    void AddProcessFailed(ICoreWebView2ProcessFailedEventHandler h, out long token);             // 22
    void _23();
    void AddScriptToExecuteOnDocumentCreated([MarshalAs(UnmanagedType.LPWStr)] string script, IntPtr done); // 24
    void _25();
    void ExecuteScript([MarshalAs(UnmanagedType.LPWStr)] string script, ICoreWebView2ExecuteScriptCompletedHandler done); // 26
    void CapturePreview(int format, System.Runtime.InteropServices.ComTypes.IStream stream, ICoreWebView2CapturePreviewCompletedHandler done); // 27
    void Reload();                                                                               // 28
    void _29(); void _30();
    void AddWebMessageReceived(ICoreWebView2WebMessageReceivedEventHandler h, out long token);   // 31
    void _32();
    void CallDevToolsProtocolMethod([MarshalAs(UnmanagedType.LPWStr)] string method, [MarshalAs(UnmanagedType.LPWStr)] string json, IntPtr done); // 33
    uint GetBrowserProcessId();                                                                  // 34
    void _35(); void _36(); void _37(); void _38(); void _39(); void _40();
    void AddNewWindowRequested(ICoreWebView2NewWindowRequestedEventHandler h, out long token);   // 41
}

[ComImport, Guid("0F99A40C-E962-4207-9E92-E3D542EFF849"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
public interface ICoreWebView2WebMessageReceivedEventArgs
{
    [return: MarshalAs(UnmanagedType.LPWStr)] string GetSource();
    [return: MarshalAs(UnmanagedType.LPWStr)] string GetWebMessageAsJson();
}

[ComImport, Guid("5B495469-E119-438A-9B18-7604F25F2E49"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
public interface ICoreWebView2NavigationStartingEventArgs
{
    [return: MarshalAs(UnmanagedType.LPWStr)] string GetUri();
    int GetIsUserInitiated();
    int GetIsRedirected();
    void _GetRequestHeaders();
    int GetCancel();
    void SetCancel(int cancel);
}

[ComImport, Guid("34ACB11C-FC37-4418-9132-F9C21D1EAFB9"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
public interface ICoreWebView2NewWindowRequestedEventArgs
{
    [return: MarshalAs(UnmanagedType.LPWStr)] string GetUri();
    void _SetNewWindow();
    void _GetNewWindow();
    void SetHandled(int handled);
    int GetHandled();
    int GetIsUserInitiated();
}

[ComImport, Guid("973AE2EF-FF18-4894-8FB2-3C758F046810"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
public interface ICoreWebView2PermissionRequestedEventArgs
{
    [return: MarshalAs(UnmanagedType.LPWStr)] string GetUri();
    int GetPermissionKind();
    int GetIsUserInitiated();
    int GetState();
    void SetState(int state);
}
