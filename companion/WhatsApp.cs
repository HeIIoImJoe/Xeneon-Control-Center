using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Linq;
using Windows.UI.Notifications;
using Windows.UI.Notifications.Management;

// ---------- WhatsApp: unread messages from the WhatsApp desktop app's Windows notifications ----------
// WhatsApp has no API for personal accounts, but its desktop app shows a Windows notification for each message:
// the first line is the chat (or sender), the rest is the preview. Windows keeps them in the notification list until
// they are read or dismissed, so what is in that list is what is unread. Checked with WhatsApp 2.2647 from the Store.
// Message text stays in memory for the panel only: it is never written to the log or to a file.

class WhatsAppService : Service
{
    class Message { public uint Id; public string Chat, Text; public DateTime At; }

    readonly object gate = new object();
    List<Message> messages = new List<Message>();
    string access = "Unspecified";

    public WhatsAppService() : base("whatsapp", 3000) { }

    // New messages pop up whatever page is showing.
    public override bool AlwaysOn { get { return true; } }

    static bool IsWhatsApp(UserNotification n)
    {
        try { return n.AppInfo.AppUserModelId.IndexOf("WhatsApp", StringComparison.OrdinalIgnoreCase) >= 0; }
        catch (Exception) { return false; }
    }

    protected override object Read()
    {
        var listener = UserNotificationListener.Current;
        var status = listener.GetAccessStatus();
        if (status == UserNotificationListenerAccessStatus.Unspecified) try { status = Rt.Wait(listener.RequestAccessAsync()); } catch (Exception) { }
        var now = new List<Message>();
        if (status == UserNotificationListenerAccessStatus.Allowed)
        {
            foreach (var n in Rt.Wait(listener.GetNotificationsAsync(NotificationKinds.Toast)))
            {
                if (!IsWhatsApp(n)) continue;
                var lines = new List<string>();
                try
                {
                    var binding = n.Notification.Visual.GetBinding(KnownNotificationBindings.ToastGeneric);
                    if (binding != null) foreach (var t in binding.GetTextElements()) if (!string.IsNullOrWhiteSpace(t.Text)) lines.Add(t.Text.Trim());
                }
                catch (Exception) { }
                if (lines.Count == 0) continue;
                now.Add(new Message { Id = n.Id, Chat = lines[0], Text = string.Join(" ", lines.Skip(1)), At = n.CreationTime.LocalDateTime });
            }
        }
        lock (gate) { messages = now; access = status.ToString(); }

        // One row per chat, newest first, with its unread count and latest preview.
        var chats = now.GroupBy(m => m.Chat).Select(g =>
        {
            var last = g.OrderByDescending(m => m.At).First();
            return new { last, count = g.Count() };
        }).OrderByDescending(x => x.last.At).Select(x => (object)J.O(
            "chat", x.last.Chat, "text", x.last.Text, "count", x.count, "at", (long)(x.last.At.ToUniversalTime() - new DateTime(1970, 1, 1)).TotalMilliseconds,
            "id", x.last.Id)).ToArray();
        return J.O("access", status.ToString(), "running", Running(), "unread", now.Count, "chats", chats);
    }

    static bool Running()
    {
        var all = Process.GetProcessesByName("WhatsApp.Root").Concat(Process.GetProcessesByName("WhatsApp")).ToArray();
        foreach (var p in all) p.Dispose();
        return all.Length > 0;
    }

    public override object Do(string action, object args)
    {
        switch (action)
        {
            case "open":
                // The Store app registers the whatsapp: link; it brings the app to the front, or starts it.
                Process.Start(new ProcessStartInfo("whatsapp:") { UseShellExecute = true });
                return true;
            case "clear":
            {
                // Removes a chat's notifications from Windows' list (not from WhatsApp), on a tap.
                var chat = J.S(args, "chat");
                List<uint> ids;
                lock (gate) ids = messages.Where(m => chat == "" || m.Chat == chat).Select(m => m.Id).ToList();
                var listener = UserNotificationListener.Current;
                foreach (var id in ids) try { listener.RemoveNotification(id); } catch (Exception) { }
                Refresh();
                return ids.Count;
            }
        }
        return base.Do(action, args);
    }
}
