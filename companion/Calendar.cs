using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Globalization;
using System.IO;
using System.Linq;
using System.Reflection;
using System.Runtime.InteropServices;
using System.Security.Cryptography;
using System.Text;
using System.Text.RegularExpressions;
using System.Threading;
using Microsoft.Win32;

// ---------- Calendar: classic Outlook on this PC, read locally, or a published calendar (ICS) link ----------
// No sign-in and no Microsoft Graph. Outlook is read through its own COM object model, late bound (no interop DLL),
// only while classic Outlook is already running: the app never starts it except when Open Outlook is tapped.
// Read only: nothing is ever written to Outlook.
//
// Outlook's object-model guard (the "a program is trying to access..." prompt) covers some properties. These are never
// read: Organizer and GetOrganizer, Recipients, RequiredAttendees, OptionalAttendees, Resources, Body and RTFBody.
// What is read: Subject, Start, StartUTC, EndUTC, AllDayEvent, Location, BusyStatus, Sensitivity, MeetingStatus,
// ResponseStatus, IsRecurring, EntryID, and the online-meeting link through PropertyAccessor (the Teams named
// properties, which are not guarded). Join links for Zoom and Meet come from the location.
//
// Meeting titles, places and links are work data: they stay in memory for the panel only, are never logged or written
// to a file, and the diagnostic report hides them (Diagnostics.Names reads PrivateWords).

class CalEvent
{
    public string Uid, Title = "", Location = "", Join = "", Busy = "busy";
    public int From; // 0: the main calendar (Outlook or its published link); 1 to 3: the calendars added beside it
    public DateTime Start, End; // UTC
    public bool AllDay, Private, Recurring, Meeting;

    public string Id
    {
        get
        {
            using (var sha = SHA1.Create())
                return BitConverter.ToString(sha.ComputeHash(Encoding.UTF8.GetBytes((Uid ?? "") + "|" + Start.Ticks))).Replace("-", "").Substring(0, 16).ToLowerInvariant();
        }
    }
}

class CalProblem : Exception { public CalProblem(string text) : base(text) { } }

class CalendarService : Service
{
    const int DaysAhead = 15; // today and the next two weeks
    static readonly DateTime Epoch = new DateTime(1970, 1, 1, 0, 0, 0, DateTimeKind.Utc);
    static volatile List<CalEvent> shown = new List<CalEvent>(); // what the panel has now (for joins and the report's redaction)

    readonly object gate = new object();
    List<CalEvent> outlookEvents; DateTime outlookAt;
    // A published calendar as last read: the main link's, and one for each calendar added beside it.
    class Feed { public List<CalEvent> Events; public DateTime At = DateTime.MinValue, ReadAt; public string Problem = "", UrlRead = ""; }
    Feed ics = new Feed();
    const int MostMore = 3;
    readonly Dictionary<string, Feed> moreFeeds = new Dictionary<string, Feed>(); // by the calendar's id
    Thread worker;

    public CalendarService() : base("calendar", 60000) { }

    // Reminders pop up whatever page shows, so it keeps reading while any panel has a calendar tile or bar part.
    int usedRev = -1; bool used;
    public override bool AlwaysOn
    {
        get
        {
            if (Store.Revision != usedRev)
            {
                usedRev = Store.Revision;
                var text = J.Text(Store.Config ?? "");
                used = text.Contains("\"type\":\"calendar") || text.Contains("\"kind\":\"calendar");
            }
            return used;
        }
    }

    // Titles, places and their words, for the diagnostic report's redaction.
    public static IEnumerable<string> PrivateWords()
    {
        foreach (var e in shown)
        {
            if (e.Title != "") yield return e.Title;
            if (e.Location != "") yield return e.Location;
        }
    }

    static long Ms(DateTime utc) { return (long)(utc - Epoch).TotalMilliseconds; }

    protected override object Read()
    {
        var state = OutlookState();
        var problem = "";
        List<CalEvent> list = null;
        var from = "";
        if (state == "running")
        {
            try
            {
                list = ReadOutlookTimed();
                from = "outlook";
                lock (gate) { outlookEvents = list; outlookAt = DateTime.Now; }
            }
            catch (CalProblem e) { problem = e.Message; }
        }
        var url = Store.Secret("calendarIcs");
        if (list == null && url != "")
        {
            list = ReadIcs(url, ics);
            if (list != null) from = "ics";
            // A failed refresh keeps the last good copy, but says so.
            string latest;
            lock (gate) latest = ics.Problem;
            if (problem == "" && latest != "") problem = list != null ? "Showing the last copy: " + latest : latest;
        }
        bool stale = false;
        var readAt = DateTime.UtcNow;
        if (list == null)
        {
            // Outlook closed or busy: keep what it last gave for a while, marked as old, so reminders still come.
            lock (gate)
                if (outlookEvents != null && (DateTime.Now - outlookAt).TotalHours < 12) { list = outlookEvents; from = "outlook"; stale = true; readAt = outlookAt.ToUniversalTime(); }
        }
        var beside = new List<object>();
        var merged = AddMore(list, beside);
        if (list == null && merged != null)
        {
            from = "ics"; // only the calendars added beside it can be read
            if (problem == "" && state == "closed") problem = "Outlook is closed: only your other calendars show.";
        }
        list = merged;
        // Everything from midnight today on (the agenda shows today's earlier meetings dimmed).
        var today = DateTime.Today.ToUniversalTime();
        var keep = (list ?? new List<CalEvent>()).Where(e => e.End > today).OrderBy(e => e.Start).Take(250).ToList();
        shown = keep;
        return J.O("outlook", state, "newOutlook", NewOutlook(), "source", from, "ics", url != "", "problem", problem, "stale", stale,
            "connected", from != "" && !stale, "readAt", Ms(readAt), "more", beside.ToArray(),
            "events", keep.Select(e => (object)J.O("id", e.Id, "title", e.Private ? "" : e.Title, "where", e.Private ? "" : e.Location, "start", Ms(e.Start), "end", Ms(e.End),
                "allDay", e.AllDay, "join", JoinKind(e.Join), "busy", e.Busy, "private", e.Private, "meeting", e.Meeting, "recurring", e.Recurring, "from", e.From)).ToArray());
    }

    // ---------- Calendars added beside the main one ----------

    // Their links are secrets (anyone holding one can read that calendar): kept encrypted, and only names go to the panel.
    static List<Dictionary<string, object>> MoreLinks()
    {
        var text = Store.Secret("calendarMore");
        try { return text == "" ? new List<Dictionary<string, object>>() : J.A(J.Parse(text), "list").OfType<Dictionary<string, object>>().Take(MostMore).ToList(); }
        catch (Exception) { return new List<Dictionary<string, object>>(); }
    }

    // The main list with the other calendars' events added. A meeting that is in two of them shows once, from the first.
    List<CalEvent> AddMore(List<CalEvent> main, List<object> said)
    {
        var links = MoreLinks();
        if (links.Count == 0) return main;
        var all = main == null ? null : new List<CalEvent>(main);
        for (int i = 0; i < links.Count; i++)
        {
            Feed feed;
            var id = J.S(links[i], "id");
            lock (gate) if (!moreFeeds.TryGetValue(id, out feed)) moreFeeds[id] = feed = new Feed();
            var list = ReadIcs(J.S(links[i], "url"), feed);
            said.Add(J.O("id", id, "name", J.S(links[i], "name"), "from", i + 1, "problem", feed.Problem, "readAt", feed.Events == null ? 0 : Ms(feed.ReadAt.ToUniversalTime())));
            if (list == null) continue;
            all = Merge(all ?? new List<CalEvent>(), list, i + 1);
        }
        return all;
    }

    internal static List<CalEvent> Merge(List<CalEvent> all, List<CalEvent> more, int from)
    {
        Func<CalEvent, string> key = e => e.Title.Trim().ToLowerInvariant() + "|" + e.Start.Ticks + "|" + e.End.Ticks;
        var have = new HashSet<string>(all.Where(e => e.Title != "").Select(key));
        foreach (var e in more)
        {
            if (e.Title != "" && have.Contains(key(e))) continue;
            e.From = from;
            all.Add(e);
        }
        return all;
    }

    // ---------- Which Outlook is here ----------

    static bool Running(string name) { var all = Process.GetProcessesByName(name); foreach (var p in all) p.Dispose(); return all.Length > 0; }

    static string ClassicPath()
    {
        foreach (var view in new[] { RegistryView.Registry64, RegistryView.Registry32 })
            try
            {
                using (var root = RegistryKey.OpenBaseKey(RegistryHive.LocalMachine, view))
                using (var k = root.OpenSubKey(@"SOFTWARE\Microsoft\Windows\CurrentVersion\App Paths\OUTLOOK.EXE"))
                {
                    var p = k == null ? null : k.GetValue("") as string;
                    if (!string.IsNullOrEmpty(p) && File.Exists(p.Trim('"'))) return p.Trim('"');
                }
            }
            catch (Exception) { }
        return null;
    }

    // The new Outlook (olk.exe, a Store app) has no COM object model: it cannot share its calendar with other apps.
    static bool NewOutlook()
    {
        if (Running("olk")) return true;
        try { if (Directory.Exists(Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "Packages", "Microsoft.OutlookForWindows_8wekyb3d8bbwe"))) return true; }
        catch (Exception) { }
        return false;
    }

    // running: classic Outlook is open; closed: installed but not open; newOnly: only the new Outlook; none: no Outlook.
    static string OutlookState()
    {
        if (Running("OUTLOOK")) return "running";
        // With Outlook's "New Outlook" switch on, OUTLOOK.EXE opens olk.exe instead: classic Outlook is not usable.
        if (ClassicPath() != null && !UsesNewOutlook()) return "closed";
        return NewOutlook() ? "newOnly" : "none";
    }

    static bool UsesNewOutlook()
    {
        try
        {
            using (var k = Registry.CurrentUser.OpenSubKey(@"Software\Microsoft\Office\16.0\Outlook\Preferences"))
                return k != null && Convert.ToInt32(k.GetValue("UseNewOutlook", 0)) == 1;
        }
        catch (Exception) { return false; }
    }

    // ---------- Classic Outlook through COM ----------

    static object Get(object o, string name) { return o.GetType().InvokeMember(name, BindingFlags.GetProperty, null, o, null); }
    static void Set(object o, string name, object v) { o.GetType().InvokeMember(name, BindingFlags.SetProperty, null, o, new[] { v }); }
    static object Call(object o, string name, params object[] a) { return o.GetType().InvokeMember(name, BindingFlags.InvokeMethod, null, o, a); }
    static void Free(object o) { if (o != null && Marshal.IsComObject(o)) try { Marshal.ReleaseComObject(o); } catch (Exception) { } }
    static T Try<T>(Func<T> f, T otherwise) { try { return f(); } catch (Exception) { return otherwise; } }

    // On a thread of its own, so an Outlook stuck behind a dialog cannot hold up the service.
    List<CalEvent> ReadOutlookTimed()
    {
        if (worker != null && worker.IsAlive) throw new CalProblem("Outlook is busy. Close any open Outlook dialog.");
        var box = new object[2];
        var t = new Thread(() =>
        {
            try { box[0] = ReadOutlook(); }
            catch (Exception e) { box[1] = e; }
        }) { IsBackground = true, Name = "calendar-outlook" };
        t.SetApartmentState(ApartmentState.STA);
        worker = t;
        t.Start();
        if (!t.Join(30000)) throw new CalProblem("Outlook did not answer. Close any open Outlook dialog.");
        var failed = box[1] as Exception;
        if (failed is CalProblem) throw failed;
        if (failed != null)
        {
            // Only the kind of problem: an exception message could quote what Outlook was reading.
            var com = (failed is TargetInvocationException ? failed.InnerException : failed) as COMException;
            var code = com != null ? com.ErrorCode : Marshal.GetHRForException(failed);
            if (code == unchecked((int)0x80010001) || code == unchecked((int)0x8001010A)) throw new CalProblem("Outlook is busy. Close any open Outlook dialog.");
            if (code == unchecked((int)0x800401E3)) throw new CalProblem("Outlook is open but cannot be reached. If it runs as administrator, open it normally.");
            throw new CalProblem("Outlook could not be read (" + failed.GetType().Name + " 0x" + code.ToString("X8") + ").");
        }
        return (List<CalEvent>)box[0];
    }

    static readonly string[] LinkProperties = {
        "http://schemas.microsoft.com/mapi/string/{00020329-0000-0000-C000-000000000046}/SkypeTeamsMeetingUrl",
        "http://schemas.microsoft.com/mapi/string/{00020329-0000-0000-C000-000000000046}/OnlineMeetingExternalLink",
        "http://schemas.microsoft.com/mapi/string/{00020329-0000-0000-C000-000000000046}/OnlineMeetingConfLink"
    };

    static List<CalEvent> ReadOutlook()
    {
        object app = null, ns = null, folder = null, items = null, found = null, item = null;
        var list = new List<CalEvent>();
        try
        {
            // Attaches to the Outlook already running. Never CreateObject, which would start it.
            try { app = Marshal.GetActiveObject("Outlook.Application"); }
            catch (COMException e)
            {
                if (e.ErrorCode == unchecked((int)0x800401E3)) throw new CalProblem("Outlook is still starting, or runs as administrator.");
                throw;
            }
            ns = Call(app, "GetNamespace", "MAPI");
            folder = Call(ns, "GetDefaultFolder", 9); // olFolderCalendar
            items = Get(folder, "Items");
            Call(items, "Sort", "[Start]");
            Set(items, "IncludeRecurrences", true); // after Sort, before Restrict: each occurrence of a series
            var from = DateTime.Today;
            var to = from.AddDays(DaysAhead);
            // Dates in the format of this PC's regional settings, which is what Restrict expects.
            var filter = "[Start] <= '" + to.ToString("g", CultureInfo.CurrentCulture) + "' AND [End] >= '" + from.ToString("g", CultureInfo.CurrentCulture) + "'";
            found = Call(items, "Restrict", filter);
            item = Call(found, "GetFirst");
            for (int n = 0; item != null && n < 400; n++)
            {
                try { var e = Appointment(item); if (e != null) list.Add(e); }
                catch (Exception) { } // one item that cannot be read
                var next = Call(found, "GetNext");
                Free(item);
                item = next;
                if (list.Count > 0 && list[list.Count - 1].Start > to.ToUniversalTime()) break;
            }
        }
        finally { Free(item); Free(found); Free(items); Free(folder); Free(ns); Free(app); }
        return list;
    }

    static CalEvent Appointment(object item)
    {
        if (Convert.ToInt32(Get(item, "Class")) != 26) return null; // olAppointment
        int meetingStatus = Try(() => Convert.ToInt32(Get(item, "MeetingStatus")), 0);
        if (meetingStatus == 5 || meetingStatus == 7) return null;     // cancelled
        int response = Try(() => Convert.ToInt32(Get(item, "ResponseStatus")), 0);
        if (response == 4) return null;                                // declined
        var e = new CalEvent
        {
            Uid = Try(() => Convert.ToString(Get(item, "EntryID")), ""),
            Title = Try(() => Convert.ToString(Get(item, "Subject")), "") ?? "",
            Location = Try(() => Convert.ToString(Get(item, "Location")), "") ?? "",
            Start = Convert.ToDateTime(Get(item, "StartUTC")),
            End = Convert.ToDateTime(Get(item, "EndUTC")),
            AllDay = Try(() => (bool)Get(item, "AllDayEvent"), false),
            Private = Try(() => Convert.ToInt32(Get(item, "Sensitivity")), 0) >= 2, // private or confidential
            Recurring = Try(() => (bool)Get(item, "IsRecurring"), false),
            Meeting = meetingStatus != 0
        };
        e.Start = DateTime.SpecifyKind(e.Start, DateTimeKind.Utc);
        e.End = DateTime.SpecifyKind(e.End, DateTimeKind.Utc);
        int busy = Try(() => Convert.ToInt32(Get(item, "BusyStatus")), 2);
        e.Busy = busy == 0 ? "free" : busy == 1 ? "tentative" : busy == 3 ? "away" : busy == 4 ? "elsewhere" : "busy";
        if (response == 2 || response == 5) e.Busy = e.Busy == "busy" ? "tentative" : e.Busy; // tentative or not answered
        object pa = null;
        try
        {
            pa = Get(item, "PropertyAccessor");
            foreach (var name in LinkProperties)
            {
                var v = Try(() => Call(pa, "GetProperty", name) as string, null);
                var link = JoinLink(v);
                if (link != "") { e.Join = link; break; }
            }
        }
        catch (Exception) { }
        finally { Free(pa); }
        if (e.Join == "") e.Join = JoinLink(e.Location);
        e.Location = Place(e.Location);
        return e;
    }

    // ---------- Meeting links ----------

    static readonly Regex joinUrl = new Regex(@"https://(?:teams\.microsoft\.com|teams\.live\.com|(?:[\w-]+\.)?zoom\.us|(?:[\w-]+\.)?zoomgov\.com|meet\.google\.com)/[^\s""'<>\\]+", RegexOptions.IgnoreCase);

    // The first Teams, Zoom or Meet link in a text, or "".
    public static string JoinLink(string text)
    {
        if (string.IsNullOrEmpty(text)) return "";
        var m = joinUrl.Match(text);
        return m.Success ? m.Value.TrimEnd('.', ',', ';', ')', ']', '>') : "";
    }

    public static string JoinKind(string url)
    {
        if (url == "") return "";
        var host = new Uri(url).Host.ToLowerInvariant();
        return host.Contains("teams") ? "teams" : host.Contains("zoom") ? "zoom" : host == "meet.google.com" ? "meet" : "";
    }

    // A place without any links in it ("Microsoft Teams Meeting" stays as it is).
    static string Place(string text)
    {
        var s = Regex.Replace(text ?? "", @"https?://\S+", "").Trim(' ', ';', ',', '-');
        return s.Length > 120 ? s.Substring(0, 120) : s;
    }

    // ---------- A published calendar (ICS) link ----------

    List<CalEvent> ReadIcs(string url, Feed feed)
    {
        lock (gate)
            if (url == feed.UrlRead && (DateTime.Now - feed.At).TotalMinutes < 15) return feed.Events;
        feed.At = DateTime.Now;
        feed.UrlRead = url;
        try
        {
            var text = FetchIcs(url);
            if (!text.Contains("BEGIN:VCALENDAR")) throw new CalProblem("The calendar link did not give a calendar. Copy the ICS link, not the HTML one.");
            var from = DateTime.Today.ToUniversalTime();
            var list = Ics.Parse(text, from, from.AddDays(DaysAhead));
            lock (gate) { feed.Events = list; feed.Problem = ""; feed.ReadAt = DateTime.Now; }
            return list;
        }
        catch (CalProblem e) { feed.Problem = e.Message; }
        catch (HttpFail e) { feed.Problem = "The calendar link answered " + e.Status + (e.Status == 404 ? ": it may have been unpublished." : "."); }
        catch (System.Net.WebException) { feed.Problem = "Could not reach the calendar link."; }
        catch (Exception e) { feed.Problem = "The calendar could not be read (" + e.GetType().Name + ")."; }
        // Keep the last good copy (if any) when one fetch fails. With none yet, try again in a minute (no network at sign-in...).
        lock (gate)
        {
            if (feed.Events == null) feed.At = DateTime.Now.AddMinutes(-14);
            return feed.Events;
        }
    }

    // The calendar file, at most 10 MB and 30 seconds in all: a published calendar may be someone else's server.
    const int MaxIcs = 10 * 1024 * 1024;
    static string FetchIcs(string url)
    {
        var r = (System.Net.HttpWebRequest)System.Net.WebRequest.Create(url);
        r.Timeout = r.ReadWriteTimeout = 20000;
        r.UserAgent = "XeneonControlCenter/1.0";
        r.MaximumAutomaticRedirections = 5;
        r.AutomaticDecompression = System.Net.DecompressionMethods.GZip | System.Net.DecompressionMethods.Deflate;
        System.Net.HttpWebResponse res;
        try { res = (System.Net.HttpWebResponse)r.GetResponse(); }
        catch (System.Net.WebException e)
        {
            var bad = e.Response as System.Net.HttpWebResponse;
            if (bad == null) throw;
            using (bad) throw new HttpFail((int)bad.StatusCode, "");
        }
        using (res)
        {
            if (res.ContentLength > MaxIcs) throw new CalProblem("The calendar is over 10 MB, too big to read here.");
            var deadline = DateTime.UtcNow.AddSeconds(30);
            using (var s = res.GetResponseStream())
            using (var ms = new MemoryStream())
            {
                var buffer = new byte[65536];
                int n;
                while ((n = s.Read(buffer, 0, buffer.Length)) > 0)
                {
                    ms.Write(buffer, 0, n);
                    if (ms.Length > MaxIcs) throw new CalProblem("The calendar is over 10 MB, too big to read here.");
                    if (DateTime.UtcNow > deadline) throw new CalProblem("The calendar link was too slow to answer.");
                }
                return Encoding.UTF8.GetString(ms.ToArray()).TrimStart('﻿'); // a byte-order mark would hide the first line's name
            }
        }
    }

    // webcal:// is the same address over https. Anything but a web address is refused.
    static string CleanLink(string url)
    {
        url = (url ?? "").Trim();
        if (url == "") return "";
        if (url.StartsWith("webcal://", StringComparison.OrdinalIgnoreCase)) url = "https://" + url.Substring(9);
        Uri u;
        if (url.Length > 2000 || !Uri.TryCreate(url, UriKind.Absolute, out u) || (u.Scheme != "https" && u.Scheme != "http"))
            throw new ArgumentException("Paste the calendar's ICS link: it starts with https:// or webcal://.");
        return u.AbsoluteUri;
    }

    // ---------- Taps ----------

    public override object Do(string action, object a)
    {
        switch (action)
        {
            case "join":
            {
                // The link stays here: the panel only names the meeting, and only Teams, Zoom and Meet links open.
                var id = J.S(a, "id");
                var e = shown.FirstOrDefault(x => x.Id == id);
                if (e == null || e.Join == "" || JoinKind(e.Join) == "") throw new InvalidOperationException("That meeting has no Teams, Zoom or Meet link.");
                Process.Start(new ProcessStartInfo(e.Join) { UseShellExecute = true });
                Log.Write("calendar: opened a " + JoinKind(e.Join) + " link");
                return null;
            }
            case "openOutlook":
            {
                var exe = ClassicPath();
                if (exe == null) throw new InvalidOperationException(NewOutlook() ? "Only the new Outlook is on this PC. It cannot share its calendar with other apps: add a published calendar link instead." : "Classic Outlook is not installed on this PC.");
                Process.Start(new ProcessStartInfo(exe, "/select outlook:calendar") { UseShellExecute = true, WorkingDirectory = Path.GetDirectoryName(exe) });
                Log.Write("calendar: opened Outlook");
                Refresh();
                return null;
            }
            case "icsLink":
            {
                var url = CleanLink(J.S(a, "url"));
                Store.SetSecret("calendarIcs", url);
                lock (gate) ics = new Feed();
                Log.Write("calendar: " + (url == "" ? "published link removed" : "published link saved"));
                Refresh();
                return null;
            }
            // Another calendar to show beside the main one (home beside work): a name and its private link.
            case "addMore":
            {
                var url = CleanLink(J.S(a, "url"));
                var name = J.S(a, "name").Trim();
                if (url == "") throw new ArgumentException("Paste the calendar's link first.");
                if (name == "") throw new ArgumentException("Give the calendar a name, like Home.");
                if (name.Length > 24) name = name.Substring(0, 24);
                var links = MoreLinks();
                if (links.Count >= MostMore) throw new ArgumentException("Up to " + MostMore + " more calendars. Remove one first.");
                if (url == Store.Secret("calendarIcs") || links.Any(x => J.S(x, "url") == url)) throw new ArgumentException("That calendar is already here.");
                links.Add(J.O("id", Guid.NewGuid().ToString("N").Substring(0, 8), "name", name, "url", url));
                Store.SetSecret("calendarMore", J.Text(J.O("list", links.ToArray())));
                Log.Write("calendar: another calendar added");
                Refresh();
                return null;
            }
            case "dropMore":
            {
                var links = MoreLinks();
                links.RemoveAll(x => J.S(x, "id") == J.S(a, "id"));
                Store.SetSecret("calendarMore", links.Count == 0 ? "" : J.Text(J.O("list", links.ToArray())));
                lock (gate) moreFeeds.Remove(J.S(a, "id"));
                Log.Write("calendar: another calendar removed");
                Refresh();
                return null;
            }
            case "refresh":
                lock (gate) { ics.At = DateTime.MinValue; foreach (var f in moreFeeds.Values) f.At = DateTime.MinValue; }
                Refresh();
                return null;
        }
        return base.Do(action, a);
    }
}

// ---------- A small ICS reader: events, recurrences (RRULE, RDATE, EXDATE, moved occurrences), time zones, all-day ----------

static class Ics
{
    class Prop { public string Name, Value; public Dictionary<string, string> Params = new Dictionary<string, string>(StringComparer.OrdinalIgnoreCase); }
    class Comp { public string Name; public List<Prop> Props = new List<Prop>(); public List<Comp> Kids = new List<Comp>(); }

    static Prop First(Comp c, string name) { return c.Props.FirstOrDefault(p => p.Name == name); }
    static string Text(Comp c, string name) { var p = First(c, name); return p == null ? "" : Unescape(p.Value); }

    static string Unescape(string s)
    {
        var b = new StringBuilder();
        for (int i = 0; i < s.Length; i++)
        {
            if (s[i] == '\\' && i + 1 < s.Length)
            {
                var n = s[++i];
                b.Append(n == 'n' || n == 'N' ? ' ' : n);
            }
            else b.Append(s[i]);
        }
        return b.ToString().Trim();
    }

    // "NAME;P1=a;P2="b:c":value", with quoted parameter values.
    static Prop Line(string line)
    {
        int i = 0;
        bool quoted = false;
        for (; i < line.Length; i++)
        {
            if (line[i] == '"') quoted = !quoted;
            else if (line[i] == ':' && !quoted) break;
        }
        if (i >= line.Length) return null;
        var head = line.Substring(0, i);
        var p = new Prop { Value = line.Substring(i + 1) };
        var parts = Regex.Split(head, @";(?=(?:[^""]*""[^""]*"")*[^""]*$)");
        p.Name = parts[0].Trim().ToUpperInvariant();
        foreach (var x in parts.Skip(1))
        {
            var eq = x.IndexOf('=');
            if (eq > 0) p.Params[x.Substring(0, eq).Trim()] = x.Substring(eq + 1).Trim().Trim('"');
        }
        return p;
    }

    static Comp Read(string text)
    {
        // Unfold: a line that starts with a space or tab goes on the one before.
        text = text.Replace("\r\n", "\n").Replace("\r", "\n").Replace("\n ", "").Replace("\n\t", "");
        var root = new Comp { Name = "ROOT" };
        var stack = new Stack<Comp>();
        stack.Push(root);
        foreach (var raw in text.Split('\n'))
        {
            if (raw.Trim() == "") continue;
            var p = Line(raw);
            if (p == null) continue;
            if (p.Name == "BEGIN") { var c = new Comp { Name = p.Value.Trim().ToUpperInvariant() }; stack.Peek().Kids.Add(c); stack.Push(c); }
            else if (p.Name == "END") { if (stack.Count > 1) stack.Pop(); }
            else stack.Peek().Props.Add(p);
        }
        return root;
    }

    // ---------- Time zones ----------

    abstract class Zone { public abstract DateTime ToUtc(DateTime wall); }

    class SystemZone : Zone
    {
        readonly TimeZoneInfo tz;
        public SystemZone(TimeZoneInfo tz) { this.tz = tz; }
        public override DateTime ToUtc(DateTime wall)
        {
            wall = DateTime.SpecifyKind(wall, DateTimeKind.Unspecified);
            if (tz.IsInvalidTime(wall)) wall = wall.AddHours(1); // in the hour skipped when clocks go forward
            return TimeZoneInfo.ConvertTimeToUtc(wall, tz);
        }
    }

    class FixedZone : Zone
    {
        public static readonly FixedZone Utc = new FixedZone();
        public override DateTime ToUtc(DateTime wall) { return DateTime.SpecifyKind(wall, DateTimeKind.Utc); }
    }

    // A VTIMEZONE's own rules: each STANDARD or DAYLIGHT part starts at its DTSTART and repeats by its yearly RRULE.
    class DefinedZone : Zone
    {
        public readonly List<Tuple<DateTime, Rule, TimeSpan, TimeSpan>> Parts = new List<Tuple<DateTime, Rule, TimeSpan, TimeSpan>>(); // start, rule, from, to

        public override DateTime ToUtc(DateTime wall)
        {
            DateTime best = DateTime.MinValue;
            TimeSpan offset = TimeSpan.Zero;
            bool found = false;
            foreach (var p in Parts)
            {
                // The latest change at or before this wall time, this year or last.
                foreach (var change in Changes(p, wall.Year).Concat(Changes(p, wall.Year - 1)))
                    if (change <= wall && change > best) { best = change; offset = p.Item4; found = true; }
            }
            if (!found && Parts.Count > 0) offset = Parts.OrderBy(p => p.Item1).First().Item3;
            return DateTime.SpecifyKind(wall - offset, DateTimeKind.Utc);
        }

        static IEnumerable<DateTime> Changes(Tuple<DateTime, Rule, TimeSpan, TimeSpan> p, int year)
        {
            if (p.Item2 == null) { if (p.Item1.Year == year) yield return p.Item1; yield break; }
            if (year < p.Item1.Year) yield break;
            DateTime until; bool uDay, uUtc;
            if (string.IsNullOrEmpty(p.Item2.Until) || !When(p.Item2.Until, out until, out uDay, out uUtc)) until = DateTime.MaxValue;
            var months = p.Item2.ByMonth.Count > 0 ? p.Item2.ByMonth : new List<int> { p.Item1.Month };
            foreach (var m in months)
                foreach (var d in DaysInMonth(year, m, p.Item2, p.Item1.Day))
                    if (d.Add(p.Item1.TimeOfDay) <= until) yield return d.Add(p.Item1.TimeOfDay); // an old rule stops at its UNTIL
        }
    }

    static readonly Dictionary<string, string> iana = new Dictionary<string, string>(StringComparer.OrdinalIgnoreCase)
    {
        { "Etc/UTC", "UTC" }, { "Etc/GMT", "UTC" }, { "UTC", "UTC" }, { "GMT", "UTC" }, { "Z", "UTC" },
        { "Europe/London", "GMT Standard Time" }, { "Europe/Dublin", "GMT Standard Time" }, { "Europe/Lisbon", "GMT Standard Time" },
        { "Europe/Paris", "Romance Standard Time" }, { "Europe/Brussels", "Romance Standard Time" }, { "Europe/Madrid", "Romance Standard Time" }, { "Europe/Copenhagen", "Romance Standard Time" },
        { "Europe/Berlin", "W. Europe Standard Time" }, { "Europe/Amsterdam", "W. Europe Standard Time" }, { "Europe/Rome", "W. Europe Standard Time" }, { "Europe/Stockholm", "W. Europe Standard Time" },
        { "Europe/Oslo", "W. Europe Standard Time" }, { "Europe/Vienna", "W. Europe Standard Time" }, { "Europe/Zurich", "W. Europe Standard Time" },
        { "Europe/Prague", "Central Europe Standard Time" }, { "Europe/Budapest", "Central Europe Standard Time" }, { "Europe/Warsaw", "Central European Standard Time" },
        { "Europe/Athens", "GTB Standard Time" }, { "Europe/Bucharest", "GTB Standard Time" }, { "Europe/Helsinki", "FLE Standard Time" }, { "Europe/Kiev", "FLE Standard Time" }, { "Europe/Kyiv", "FLE Standard Time" },
        { "Europe/Istanbul", "Turkey Standard Time" }, { "Europe/Moscow", "Russian Standard Time" },
        { "America/New_York", "Eastern Standard Time" }, { "America/Toronto", "Eastern Standard Time" }, { "America/Detroit", "Eastern Standard Time" },
        { "America/Chicago", "Central Standard Time" }, { "America/Denver", "Mountain Standard Time" }, { "America/Phoenix", "US Mountain Standard Time" },
        { "America/Los_Angeles", "Pacific Standard Time" }, { "America/Vancouver", "Pacific Standard Time" }, { "America/Anchorage", "Alaskan Standard Time" },
        { "Pacific/Honolulu", "Hawaiian Standard Time" }, { "America/Halifax", "Atlantic Standard Time" }, { "America/Sao_Paulo", "E. South America Standard Time" },
        { "America/Mexico_City", "Central Standard Time (Mexico)" }, { "Asia/Tokyo", "Tokyo Standard Time" }, { "Asia/Seoul", "Korea Standard Time" },
        { "Asia/Shanghai", "China Standard Time" }, { "Asia/Hong_Kong", "China Standard Time" }, { "Asia/Singapore", "Singapore Standard Time" },
        { "Asia/Kolkata", "India Standard Time" }, { "Asia/Calcutta", "India Standard Time" }, { "Asia/Dubai", "Arabian Standard Time" },
        { "Australia/Sydney", "AUS Eastern Standard Time" }, { "Australia/Melbourne", "AUS Eastern Standard Time" }, { "Australia/Brisbane", "E. Australia Standard Time" },
        { "Australia/Perth", "W. Australia Standard Time" }, { "Australia/Adelaide", "Cen. Australia Standard Time" }, { "Pacific/Auckland", "New Zealand Standard Time" },
        { "Africa/Johannesburg", "South Africa Standard Time" }, { "Africa/Cairo", "Egypt Standard Time" }, { "Africa/Lagos", "W. Central Africa Standard Time" }
    };

    // Zones found during one Parse, by TZID (a zone that cannot be found is looked up once, not for every date).
    [ThreadStatic] static Dictionary<string, Zone> zones;

    static Zone FindZone(string tzid, Dictionary<string, Comp> defined)
    {
        if (string.IsNullOrEmpty(tzid)) return null;
        tzid = tzid.Trim('"', ' ');
        if (zones == null) zones = new Dictionary<string, Zone>(StringComparer.OrdinalIgnoreCase);
        Zone known;
        if (zones.TryGetValue(tzid, out known)) return known;
        return zones[tzid] = LookUpZone(tzid, defined);
    }

    static Zone LookUpZone(string tzid, Dictionary<string, Comp> defined)
    {
        string windows;
        if (iana.TryGetValue(tzid, out windows)) { if (windows == "UTC") return FixedZone.Utc; tzid = windows; }
        try { return new SystemZone(TimeZoneInfo.FindSystemTimeZoneById(tzid)); } catch (Exception) { }
        // Outlook sometimes names a zone by its display name: "(UTC+00:00) Dublin, Edinburgh, Lisbon, London".
        var byName = TimeZoneInfo.GetSystemTimeZones().FirstOrDefault(z => z.DisplayName == tzid || z.StandardName == tzid);
        if (byName != null) return new SystemZone(byName);
        Comp vtz;
        if (defined.TryGetValue(tzid, out vtz))
        {
            var zone = new DefinedZone();
            foreach (var part in vtz.Kids.Where(k => k.Name == "STANDARD" || k.Name == "DAYLIGHT"))
            {
                var start = First(part, "DTSTART");
                TimeSpan from, to;
                if (start == null || !Offset(Text(part, "TZOFFSETFROM"), out from) || !Offset(Text(part, "TZOFFSETTO"), out to)) continue;
                DateTime s; bool allDay, utc;
                if (!When(start.Value, out s, out allDay, out utc)) continue;
                var rr = First(part, "RRULE");
                zone.Parts.Add(Tuple.Create(s, rr == null ? null : Rule.Parse(rr.Value), from, to));
            }
            if (zone.Parts.Count > 0) return zone;
        }
        return null;
    }

    static bool Offset(string s, out TimeSpan offset)
    {
        offset = TimeSpan.Zero;
        var m = Regex.Match(s ?? "", @"^([+-])(\d\d)(\d\d)(\d\d)?$");
        if (!m.Success) return false;
        offset = new TimeSpan(int.Parse(m.Groups[2].Value), int.Parse(m.Groups[3].Value), m.Groups[4].Success ? int.Parse(m.Groups[4].Value) : 0);
        if (m.Groups[1].Value == "-") offset = -offset;
        return true;
    }

    // "20261213", "20261213T090000" or "20261213T090000Z".
    static bool When(string v, out DateTime wall, out bool allDay, out bool utc)
    {
        v = (v ?? "").Trim();
        allDay = v.Length == 8;
        utc = v.EndsWith("Z", StringComparison.OrdinalIgnoreCase);
        return DateTime.TryParseExact(utc ? v.Substring(0, v.Length - 1) : v, allDay ? "yyyyMMdd" : "yyyyMMdd'T'HHmmss", CultureInfo.InvariantCulture, DateTimeStyles.None, out wall);
    }

    // A date-time property as a wall time with its zone; all-day dates and floating times use this PC's zone.
    class Moment { public DateTime Wall; public Zone Zone; public bool AllDay; public DateTime Utc { get { return Zone.ToUtc(Wall); } } }

    static readonly Zone local = new SystemZone(TimeZoneInfo.Local);

    static Moment Parse(Prop p, Dictionary<string, Comp> defined, Zone fallback)
    {
        if (p == null) return null;
        return Parse(p.Value.Split(',')[0], p.Params.ContainsKey("TZID") ? p.Params["TZID"] : null, p.Params.ContainsKey("VALUE") && p.Params["VALUE"].Equals("DATE", StringComparison.OrdinalIgnoreCase), defined, fallback);
    }

    static Moment Parse(string value, string tzid, bool date, Dictionary<string, Comp> defined, Zone fallback)
    {
        DateTime wall; bool allDay, utc;
        if (!When(value, out wall, out allDay, out utc)) return null;
        allDay = allDay || date;
        return new Moment { Wall = wall, AllDay = allDay, Zone = utc ? FixedZone.Utc : allDay ? local : FindZone(tzid, defined) ?? fallback ?? local };
    }

    // "PT1H30M", "P1D", "-PT15M", "P1W".
    static TimeSpan Duration(string s)
    {
        var m = Regex.Match(s ?? "", @"^([+-])?P(?:(\d+)W)?(?:(\d+)D)?(?:T(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?)?$", RegexOptions.IgnoreCase);
        if (!m.Success) return TimeSpan.Zero;
        Func<int, int> g = i => m.Groups[i].Success ? int.Parse(m.Groups[i].Value) : 0;
        var d = new TimeSpan(g(2) * 7 + g(3), g(4), g(5), g(6));
        return m.Groups[1].Value == "-" ? -d : d;
    }

    // ---------- Recurrence rules ----------

    public class Rule
    {
        public string Freq = "";
        public int Interval = 1, Count;
        public string Until;
        public List<int> ByMonth = new List<int>(), ByMonthDay = new List<int>(), BySetPos = new List<int>();
        public List<Tuple<int, DayOfWeek>> ByDay = new List<Tuple<int, DayOfWeek>>(); // ordinal (0 = every), weekday
        public DayOfWeek WeekStart = DayOfWeek.Monday;

        static readonly string[] days = { "SU", "MO", "TU", "WE", "TH", "FR", "SA" };

        public static Rule Parse(string text)
        {
            var r = new Rule();
            foreach (var part in text.Split(';'))
            {
                var kv = part.Split(new[] { '=' }, 2);
                if (kv.Length != 2) continue;
                var v = kv[1].Trim().ToUpperInvariant();
                Func<List<int>> ints = () => v.Split(',').Select(x => { int n; return int.TryParse(x, out n) ? n : 0; }).Where(n => n != 0).ToList();
                switch (kv[0].Trim().ToUpperInvariant())
                {
                    case "FREQ": r.Freq = v; break;
                    case "INTERVAL": int.TryParse(v, out r.Interval); if (r.Interval < 1) r.Interval = 1; break;
                    case "COUNT": int.TryParse(v, out r.Count); break;
                    case "UNTIL": r.Until = v; break;
                    case "BYMONTH": r.ByMonth = ints(); break;
                    case "BYMONTHDAY": r.ByMonthDay = ints(); break;
                    case "BYSETPOS": r.BySetPos = ints(); break;
                    case "WKST": { var i = Array.IndexOf(days, v); if (i >= 0) r.WeekStart = (DayOfWeek)i; break; }
                    case "BYDAY":
                        foreach (var d in v.Split(','))
                        {
                            var m = Regex.Match(d.Trim(), @"^([+-]?\d{1,2})?(SU|MO|TU|WE|TH|FR|SA)$");
                            if (m.Success) r.ByDay.Add(Tuple.Create(m.Groups[1].Success ? int.Parse(m.Groups[1].Value) : 0, (DayOfWeek)Array.IndexOf(days, m.Groups[2].Value)));
                        }
                        break;
                }
            }
            return r;
        }
    }

    // The days of one month the rule picks: by month day, by (nth) weekday, or the start's own day; then BYSETPOS.
    static List<DateTime> DaysInMonth(int year, int month, Rule r, int startDay)
    {
        var list = new List<DateTime>();
        if (year < 1 || year > 9998) return list;
        int length = DateTime.DaysInMonth(year, month);
        if (r.ByMonthDay.Count > 0)
        {
            foreach (var d in r.ByMonthDay)
            {
                var day = d > 0 ? d : length + 1 + d;
                if (day >= 1 && day <= length) list.Add(new DateTime(year, month, day));
            }
            if (r.ByDay.Count > 0) list = list.Where(x => r.ByDay.Any(b => b.Item2 == x.DayOfWeek)).ToList();
        }
        else if (r.ByDay.Count > 0)
        {
            foreach (var b in r.ByDay)
            {
                var all = Enumerable.Range(1, length).Select(d => new DateTime(year, month, d)).Where(x => x.DayOfWeek == b.Item2).ToList();
                if (b.Item1 == 0) list.AddRange(all);
                else
                {
                    var i = b.Item1 > 0 ? b.Item1 - 1 : all.Count + b.Item1;
                    if (i >= 0 && i < all.Count) list.Add(all[i]);
                }
            }
        }
        else if (startDay <= length) list.Add(new DateTime(year, month, startDay));
        list = list.Distinct().OrderBy(x => x).ToList();
        if (r.BySetPos.Count > 0)
        {
            var picked = new List<DateTime>();
            foreach (var p in r.BySetPos)
            {
                var i = p > 0 ? p - 1 : list.Count + p;
                if (i >= 0 && i < list.Count) picked.Add(list[i]);
            }
            list = picked.Distinct().OrderBy(x => x).ToList();
        }
        return list;
    }

    [ThreadStatic] static int budget;

    // Each occurrence's start as a wall time, in order, from the series start until "until" (or the rule ends).
    static IEnumerable<DateTime> Expand(DateTime start, Rule r, Func<DateTime, bool> past, DateTime stopWall)
    {
        int made = 0;
        var time = start.TimeOfDay;
        if (budget <= 0) yield break;
        var weekStart = start.Date.AddDays(-(((int)start.DayOfWeek - (int)r.WeekStart + 7) % 7));
        for (int period = 0; period < 50000; period++)
        {
            var days = new List<DateTime>();
            switch (r.Freq)
            {
                case "DAILY":
                {
                    var d = start.Date.AddDays((double)period * r.Interval);
                    if ((r.ByMonth.Count == 0 || r.ByMonth.Contains(d.Month)) && (r.ByMonthDay.Count == 0 || r.ByMonthDay.Contains(d.Day))
                        && (r.ByDay.Count == 0 || r.ByDay.Any(b => b.Item2 == d.DayOfWeek))) days.Add(d);
                    break;
                }
                case "WEEKLY":
                {
                    var ws = weekStart.AddDays(7.0 * r.Interval * period);
                    var wanted = r.ByDay.Count > 0 ? r.ByDay.Select(b => b.Item2).Distinct() : new[] { start.DayOfWeek };
                    days.AddRange(wanted.Select(w => ws.AddDays(((int)w - (int)r.WeekStart + 7) % 7)).Where(d => r.ByMonth.Count == 0 || r.ByMonth.Contains(d.Month)).OrderBy(d => d));
                    break;
                }
                case "MONTHLY":
                {
                    var m = new DateTime(start.Year, start.Month, 1).AddMonths(period * r.Interval);
                    if (r.ByMonth.Count == 0 || r.ByMonth.Contains(m.Month)) days.AddRange(DaysInMonth(m.Year, m.Month, r, start.Day));
                    break;
                }
                case "YEARLY":
                {
                    var y = start.Year + period * r.Interval;
                    if (y < 1 || y > 9998) yield break;
                    if (r.ByMonth.Count == 0 && r.ByMonthDay.Count == 0 && r.ByDay.Any(b => b.Item1 != 0))
                    {
                        // "The 20th Monday of the year": ordinals count across the whole year.
                        var year = Enumerable.Range(0, DateTime.IsLeapYear(y) ? 366 : 365).Select(i => new DateTime(y, 1, 1).AddDays(i)).ToList();
                        foreach (var b in r.ByDay)
                        {
                            var all = year.Where(x => x.DayOfWeek == b.Item2).ToList();
                            if (b.Item1 == 0) days.AddRange(all);
                            else { var i = b.Item1 > 0 ? b.Item1 - 1 : all.Count + b.Item1; if (i >= 0 && i < all.Count) days.Add(all[i]); }
                        }
                        days = days.Distinct().OrderBy(x => x).ToList();
                        break;
                    }
                    foreach (var month in r.ByMonth.Count > 0 ? r.ByMonth.OrderBy(x => x).ToList() : new List<int> { start.Month })
                        days.AddRange(DaysInMonth(y, month, r, start.Day));
                    break;
                }
                default: yield break;
            }
            // Old series are walked from their start: a calendar full of them must not hold up the service.
            budget -= 1 + days.Count + (r.Freq == "YEARLY" ? 366 : 0); // a year's period may walk every day of it
            if (budget <= 0) yield break;
            foreach (var d in days)
            {
                var at = d + time;
                if (at < start) continue;
                if (at > stopWall || past(at)) yield break;
                yield return at;
                if (r.Count > 0 && ++made >= r.Count) yield break;
            }
        }
    }

    // ---------- Events ----------

    public static List<CalEvent> Parse(string text, DateTime fromUtc, DateTime toUtc)
    {
        zones = null; // zones are looked up afresh for each calendar
        budget = 3000000; // recurrence steps for the whole calendar (a few hundred ms at most)
        var root = Read(text);
        var cal = root.Kids.FirstOrDefault(k => k.Name == "VCALENDAR") ?? root;
        var defined = new Dictionary<string, Comp>(StringComparer.OrdinalIgnoreCase);
        foreach (var tz in cal.Kids.Where(k => k.Name == "VTIMEZONE")) { var id = Text(tz, "TZID"); if (id != "") defined[id] = tz; }
        // X-WR-TIMEZONE: the calendar's own zone, for times with no zone of their own.
        var calZone = FindZone(Text(cal, "X-WR-TIMEZONE"), defined);
        var vevents = cal.Kids.Where(k => k.Name == "VEVENT").ToList();

        // Moved or changed occurrences (RECURRENCE-ID) replace the occurrence they name.
        var moved = new HashSet<string>();
        foreach (var e in vevents)
        {
            var rid = Parse(First(e, "RECURRENCE-ID"), defined, calZone);
            if (rid != null) moved.Add(Text(e, "UID") + "|" + (rid.AllDay ? rid.Wall.ToString("yyyyMMdd") : rid.Utc.ToString("yyyyMMddHHmm")));
        }

        var list = new List<CalEvent>();
        foreach (var e in vevents)
        {
            try { Occurrences(e, defined, calZone, moved, fromUtc, toUtc, list); }
            catch (Exception) { } // one event that cannot be read
            if (list.Count > 2000) break;
        }
        return list.OrderBy(x => x.Start).ToList();
    }

    static void Occurrences(Comp e, Dictionary<string, Comp> defined, Zone calZone, HashSet<string> moved, DateTime fromUtc, DateTime toUtc, List<CalEvent> list)
    {
        if (Text(e, "STATUS").Equals("CANCELLED", StringComparison.OrdinalIgnoreCase)) return;
        var start = Parse(First(e, "DTSTART"), defined, calZone);
        if (start == null) return;
        var endProp = Parse(First(e, "DTEND"), defined, calZone);
        TimeSpan length;
        if (endProp != null) length = endProp.Utc - start.Utc;
        else if (First(e, "DURATION") != null) length = Duration(Text(e, "DURATION"));
        else length = start.AllDay ? TimeSpan.FromDays(1) : TimeSpan.Zero;
        if (start.AllDay && endProp != null) length = TimeSpan.FromDays(Math.Max(1, (endProp.Wall.Date - start.Wall.Date).TotalDays));
        if (length < TimeSpan.Zero) length = TimeSpan.Zero;

        var uid = Text(e, "UID");
        var cls = Text(e, "CLASS").ToUpperInvariant();
        var busy = Text(e, "X-MICROSOFT-CDO-BUSYSTATUS").ToUpperInvariant();
        var proto = new CalEvent
        {
            Uid = uid,
            Title = Text(e, "SUMMARY"),
            Private = cls == "PRIVATE" || cls == "CONFIDENTIAL",
            AllDay = start.AllDay,
            Meeting = e.Props.Any(p => p.Name == "ATTENDEE") || First(e, "ORGANIZER") != null,
            Busy = busy == "FREE" || Text(e, "TRANSP").Equals("TRANSPARENT", StringComparison.OrdinalIgnoreCase) && busy == "" ? "free" : busy == "TENTATIVE" ? "tentative" : busy == "OOF" ? "away" : "busy"
        };
        var place = Text(e, "LOCATION");
        // The link: Teams' own property, the event's URL, the place, then the description (read for the link only, never kept).
        foreach (var source in new[] { Text(e, "X-MICROSOFT-SKYPETEAMSMEETINGURL"), Text(e, "URL"), place, Text(e, "DESCRIPTION"), Text(e, "X-ALT-DESC") })
        {
            proto.Join = CalendarService.JoinLink(source);
            if (proto.Join != "") break;
        }
        proto.Location = Regex.Replace(place, @"https?://\S+", "").Trim(' ', ';', ',', '-');
        if (proto.Location.Length > 120) proto.Location = proto.Location.Substring(0, 120);

        Action<DateTime> add = (startUtc) =>
        {
            var endUtc = start.AllDay ? local.ToUtc(startUtc.ToLocalTime().Date.Add(length)) : startUtc + length;
            if (startUtc >= toUtc || endUtc <= fromUtc && startUtc < fromUtc) return;
            list.Add(new CalEvent { Uid = proto.Uid, Title = proto.Title, Location = proto.Location, Join = proto.Join, Busy = proto.Busy, Private = proto.Private,
                AllDay = proto.AllDay, Meeting = proto.Meeting, Recurring = proto.Recurring, Start = startUtc, End = endUtc });
        };

        var rrule = First(e, "RRULE");
        bool isOverride = First(e, "RECURRENCE-ID") != null;
        if (rrule == null || isOverride)
        {
            add(start.Utc);
            return;
        }
        proto.Recurring = true;
        var rule = Rule.Parse(rrule.Value);
        if (!new[] { "DAILY", "WEEKLY", "MONTHLY", "YEARLY" }.Contains(rule.Freq)) { add(start.Utc); return; } // hourly and finer: the first one only

        // Dates left out (EXDATE) and added (RDATE), as UTC minutes or local days.
        Func<Moment, string> key = m => m.AllDay ? m.Wall.ToString("yyyyMMdd") : m.Utc.ToString("yyyyMMddHHmm");
        var skip = new HashSet<string>();
        foreach (var p in e.Props.Where(p => p.Name == "EXDATE"))
            foreach (var v in p.Value.Split(','))
            {
                var m = Parse(v, p.Params.ContainsKey("TZID") ? p.Params["TZID"] : null, p.Params.ContainsKey("VALUE") && p.Params["VALUE"].Equals("DATE", StringComparison.OrdinalIgnoreCase) || start.AllDay, defined, start.Zone);
                if (m != null) skip.Add(key(m));
            }

        // UNTIL is UTC (with Z), a date, or a wall time in the start's zone.
        Func<DateTime, bool> past = wall => false;
        if (!string.IsNullOrEmpty(rule.Until))
        {
            DateTime u; bool uDay, uUtc;
            if (When(rule.Until, out u, out uDay, out uUtc))
            {
                if (uDay) past = wall => wall.Date > u;
                else if (uUtc) past = wall => (start.AllDay ? local : start.Zone).ToUtc(wall) > u;
                else past = wall => wall > u;
            }
        }
        // Expand in wall time (so a series keeps its clock time over daylight saving), stopping past the window.
        var stopWall = toUtc.AddDays(2); // wall times are within a day of UTC: a little past the window, whatever the zone
        foreach (var wall in Expand(start.Wall, rule, past, stopWall))
        {
            var m = new Moment { Wall = wall, Zone = start.Zone, AllDay = start.AllDay };
            var k = key(m);
            if (skip.Contains(k) || moved.Contains(uid + "|" + k)) continue;
            var utc = start.AllDay ? local.ToUtc(wall) : m.Utc;
            if (utc >= toUtc) break;
            add(utc);
        }
        foreach (var p in e.Props.Where(p => p.Name == "RDATE"))
            foreach (var v in p.Value.Split(','))
            {
                if (v.Contains("/")) continue; // periods are rare: left out
                var m = Parse(v, p.Params.ContainsKey("TZID") ? p.Params["TZID"] : null, start.AllDay, defined, start.Zone);
                if (m != null && !skip.Contains(key(m))) add(start.AllDay ? local.ToUtc(m.Wall) : m.Utc);
            }
    }
}
