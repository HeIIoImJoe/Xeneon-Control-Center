using System;
using System.Linq;
using System.Text;
using System.Text.RegularExpressions;

// ---------- WhatsApp: plain rules for what a notification says (no Windows calls, so they can be tested alone) ----------
// WhatsApp's notification text for media starts with an emoji ("📷 Photo", "🎤 Voice message (0:12)"), sometimes with
// direction marks or an object-replacement character around it, and calls arrive as a notification whose text says
// "Incoming voice call" or "Missed video call". The call wording is from WhatsApp's own strings, not yet seen live here.
static class WaText
{
    // Direction marks, isolates, the zero-width no-break space and the object-replacement character WhatsApp puts in.
    static readonly Regex Marks = new Regex("[‎‏‪-‮⁦-⁩﻿￼​]");

    public static string Clean(string s)
    {
        if (s == null) return "";
        return Regex.Replace(Marks.Replace(s, ""), @"\s+", " ").Trim();
    }

    static readonly Regex Missed = new Regex(@"^(\d+\s+)?missed\s+((voice|video|group|audio)\s+)*calls?\b", RegexOptions.IgnoreCase);
    // Only WhatsApp's own wording: a message that just says "Call" or "Calling" stays a message.
    static readonly Regex Incoming = new Regex(@"^(incoming\s+((voice|video|group|audio)\s+)*call\b|.+\s+is\s+calling\b|calling\s+you\b)", RegexOptions.IgnoreCase);

    // "missed", "call" (ringing now) or "msg".
    public static string Kind(string text)
    {
        var t = Clean(text);
        if (Missed.IsMatch(t)) return "missed";
        if (Incoming.IsMatch(t)) return "call";
        return "msg";
    }

    // Emoji WhatsApp puts before media, and the word shown instead.
    static readonly string[][] Media = {
        new[] { "📷", "Photo" }, new[] { "🖼", "Photo" }, new[] { "📹", "Video" }, new[] { "🎥", "Video" }, new[] { "🎬", "Video" },
        new[] { "🎤", "Voice message" }, new[] { "🎙", "Voice message" }, new[] { "🎵", "Audio" }, new[] { "🎧", "Audio" },
        new[] { "📄", "Document" }, new[] { "📎", "Document" }, new[] { "📑", "Document" }, new[] { "👤", "Contact" }, new[] { "📇", "Contact" },
        new[] { "📍", "Location" }, new[] { "📌", "Location" }, new[] { "📊", "Poll" }, new[] { "🗳", "Poll" }, new[] { "👾", "GIF" }, new[] { "🎞", "GIF" }
    };
    static readonly string[] Words = { "Photo", "Image", "Video", "Voice message", "Audio", "Document", "Contact", "Location", "Live location", "Poll", "GIF", "Sticker", "View once photo", "View once video", "Video note" };

    // A preview that reads well: "Photo", "Voice message (0:12)", "Video: caption", "Ann: Photo" in groups; "New message" when blank.
    public static string Label(string text)
    {
        var t = Clean(text);
        if (t.Length == 0) return "New message";
        // In groups the text is "Sender: …"; the label goes after the sender.
        var m = Regex.Match(t, @"^([^:\n]{1,40}):\s(.*)$");
        if (m.Success)
        {
            var rest = One(m.Groups[2].Value);
            if (rest != null) return m.Groups[1].Value + ": " + rest;
        }
        var own = One(t);
        return own ?? t;
    }

    // null when the text is not media.
    static string One(string t)
    {
        t = t.Trim();
        if (t.Length == 0) return "New message";
        foreach (var e in Media)
        {
            if (!t.StartsWith(e[0], StringComparison.Ordinal)) continue;
            var rest = t.Substring(e[0].Length).TrimStart('️', ' ');
            if (rest.Length == 0) return e[1];
            // "🎤 Voice message (0:12)", "📷 Photo": WhatsApp's own word, kept as it is.
            if (Words.Any(w => rest.StartsWith(w, StringComparison.OrdinalIgnoreCase))) return rest;
            return e[1] + ": " + rest; // a caption
        }
        if (Words.Any(w => string.Equals(t, w, StringComparison.OrdinalIgnoreCase))) return t;
        return null; // stray marks are already gone (Clean), so "?" or "!!" is kept as it was sent
    }

    // A number WhatsApp's link accepts: digits only, with the country code. null and why when it is not one.
    public static string Digits(string phone, out string why)
    {
        why = null;
        var p = (phone ?? "").Trim();
        if (p.StartsWith("00")) p = "+" + p.Substring(2);
        var d = new string(p.Where(char.IsDigit).ToArray());
        if (Regex.IsMatch(p, @"[^\d\s+\-().]")) { why = "A phone number has only digits, spaces and a + sign."; return null; }
        if (!p.StartsWith("+") && d.StartsWith("0")) { why = "Use the full number with its country code, like +44 7700 900123."; return null; }
        if (d.Length < 8 || d.Length > 15) { why = "That number is too short or too long. Include the country code."; return null; }
        return d;
    }

    // The same text, ignoring how spaces and line breaks fall (WhatsApp may turn a typed newline into a space).
    public static bool SameText(string a, string b) { return Clean(a) == Clean(b); }

    // WhatsApp names its message box "Type a message to <chat>": the open chat is the one named there, exactly.
    public const string BoxPrefix = "Type a message to ";
    public static string ChatOfBox(string boxName)
    {
        if (boxName == null || !boxName.StartsWith(BoxPrefix, StringComparison.Ordinal)) return null;
        return boxName.Substring(BoxPrefix.Length);
    }
    // WhatsApp's chat list shows a contact's full saved name ("Deb Smith") where notifications and the open chat's
    // message box use the short one ("Deb"), seen live. A list entry fits the chat when it is the name, or the name and
    // more after a space; the caller still needs it to be the only one that fits.
    public static bool ListNameFits(string listName, string chat)
    {
        var l = Clean(listName); var c = Clean(chat);
        return c.Length > 0 && (l == c || l.StartsWith(c + " ", StringComparison.Ordinal));
    }

    public static bool SameChat(string open, string chat)
    {
        return open != null && chat != null && string.Equals(Clean(open), Clean(chat), StringComparison.Ordinal) && Clean(chat).Length > 0;
    }
}
