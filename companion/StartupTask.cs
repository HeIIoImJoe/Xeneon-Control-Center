using System;
using System.Diagnostics;
using System.IO;
using System.Security;
using System.Security.Principal;
using System.Text;

// ---------- Start with Windows, quickly ----------
// Apps in the Run key are held back by Windows for about 10 s after sign-in, then started in a crowd with every other
// startup app; on a busy PC that put the panel up a minute after sign-in. A sign-in task in Task Scheduler starts as
// soon as the user signs in. It is the user's own task, at their normal rights (no admin, no prompt), and runs only
// this exe. When it cannot be made, the Run key is used as before.
static class StartupTask
{
    public const string Name = "Xeneon Control Center at sign-in";

    public static bool Exists() { return Run("/query /tn \"" + Name + "\"") == 0; }

    // Whether the task starts this very exe (a test copy elsewhere must not take it over).
    public static bool PointsAt(string exe)
    {
        try
        {
            using (var p = Process.Start(new ProcessStartInfo("schtasks", "/query /tn \"" + Name + "\" /xml") { UseShellExecute = false, CreateNoWindow = true, RedirectStandardOutput = true, RedirectStandardError = true }))
            {
                var xml = p.StandardOutput.ReadToEnd(); p.WaitForExit(15000);
                return p.ExitCode == 0 && xml.IndexOf(SecurityElement.Escape(exe), StringComparison.OrdinalIgnoreCase) >= 0;
            }
        }
        catch (Exception) { return false; }
    }

    // The program the task starts, or null without a task.
    public static string Command()
    {
        try
        {
            using (var p = Process.Start(new ProcessStartInfo("schtasks", "/query /tn \"" + Name + "\" /xml") { UseShellExecute = false, CreateNoWindow = true, RedirectStandardOutput = true, RedirectStandardError = true }))
            {
                var xml = p.StandardOutput.ReadToEnd(); p.WaitForExit(15000);
                var m = System.Text.RegularExpressions.Regex.Match(xml, "<Command>(.*?)</Command>");
                return p.ExitCode == 0 && m.Success ? System.Net.WebUtility.HtmlDecode(m.Groups[1].Value).Trim().Trim('"') : null;
            }
        }
        catch (Exception) { return null; }
    }

    public static bool Register(string exe)
    {
        string file = null;
        try
        {
            var me = SecurityElement.Escape(WindowsIdentity.GetCurrent().Name);
            var xml = "<?xml version=\"1.0\" encoding=\"UTF-16\"?>\n" +
                "<Task version=\"1.2\" xmlns=\"http://schemas.microsoft.com/windows/2004/02/mit/task\">\n" +
                "  <RegistrationInfo><Description>Starts Xeneon Control Center when you sign in. Turn it off with Start with Windows in the app's tray menu.</Description></RegistrationInfo>\n" +
                "  <Triggers><LogonTrigger><Enabled>true</Enabled><UserId>" + me + "</UserId></LogonTrigger></Triggers>\n" +
                "  <Principals><Principal id=\"Author\"><UserId>" + me + "</UserId><LogonType>InteractiveToken</LogonType><RunLevel>LeastPrivilege</RunLevel></Principal></Principals>\n" +
                "  <Settings><MultipleInstancesPolicy>IgnoreNew</MultipleInstancesPolicy><DisallowStartIfOnBatteries>false</DisallowStartIfOnBatteries>" +
                "<StopIfGoingOnBatteries>false</StopIfGoingOnBatteries><AllowHardTerminate>false</AllowHardTerminate><ExecutionTimeLimit>PT0S</ExecutionTimeLimit>" +
                "<Priority>4</Priority><Enabled>true</Enabled></Settings>\n" +
                "  <Actions Context=\"Author\"><Exec><Command>\"" + SecurityElement.Escape(exe) + "\"</Command></Exec></Actions>\n" +
                "</Task>\n";
            file = Path.Combine(Path.GetTempPath(), "xcc-startup-" + Guid.NewGuid().ToString("N") + ".xml");
            File.WriteAllText(file, xml, Encoding.Unicode);
            var code = Run("/create /tn \"" + Name + "\" /xml \"" + file + "\" /f");
            if (code != 0) Log.Write("startup: could not make the sign-in task (schtasks " + code + "), using the Run key");
            return code == 0;
        }
        catch (Exception e) { Log.Write("startup: sign-in task: " + e.Message); return false; }
        finally { try { if (file != null) File.Delete(file); } catch (Exception) { } }
    }

    public static void Remove() { if (Exists()) Run("/delete /tn \"" + Name + "\" /f"); }

    static int Run(string args) { return HardwareService.Run("schtasks", args); }
}
