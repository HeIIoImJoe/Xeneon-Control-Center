using System;
using System.Collections.Generic;
using System.Globalization;
using System.IO;
using System.Linq;
using System.Net;
using System.Text.RegularExpressions;
using System.Xml;

// ---------- National Rail live departures (part of service "transport") ----------
// Through the Rail Data Marketplace's "Live Departure Board" product (free account, key in the x-apikey header). There is
// no public route without a key that its terms allow: the old OpenLDBWS sign-up is closed, and the public Huxley demo is
// not meant for apps. Station names come from NaPTAN's rail file (government open data, no key), refreshed every 60 days.

partial class TransportService
{
    const string RailBase = "https://api1.raildata.org.uk/1010-live-departure-board-dep1_2/LDBWS/api/20220120";
    readonly Dictionary<string, object> boards = new Dictionary<string, object>();
    readonly Dictionary<string, DateTime> boardTried = new Dictionary<string, DateTime>();

    object RailState()
    {
        return J.O("key", Store.Secret("railKey") != "", "boards", boards.ToDictionary(p => p.Key, p => p.Value));
    }

    void ReadBoard(RailAsk ask, bool shown)
    {
        var key = ask.Crs + "|" + ask.To + (ask.From != "" ? "|" + ask.From : "");
        if (Store.Secret("railKey").Trim() == "") { lock (gate) boards[key] = J.O("crs", ask.Crs, "to", ask.To, "problem", "", "needsKey", true, "trains", new object[0]); return; }
        lock (gate) { DateTime t; if (boardTried.TryGetValue(key, out t) && (DateTime.UtcNow - t).TotalSeconds < (shown ? 60 : 120)) return; boardTried[key] = DateTime.UtcNow; }
        try
        {
            var url = TransportWeb.Base("rail", RailBase) + "/GetDepBoardWithDetails/" + ask.Crs + "?numRows=9&timeWindow=119"
                + (ask.To != "" ? "&filterCrs=" + ask.To + "&filterType=to" : "") + (ask.From != "" ? "&timeOffset=" + Offset(ask.From, DateTime.Now.TimeOfDay) : "");
            var o = J.Parse(TransportWeb.Send("GET", url, null, new Dictionary<string, string> { { "x-apikey", Store.Secret("railKey").Trim() } }, 15000));
            var board = ParseBoard(o, ask);
            lock (gate) boards[key] = board;
        }
        catch (Exception e)
        {
            var f = e as HttpFail;
            var text = f != null && (f.Status == 401 || f.Status == 403) ? "The Rail Data Marketplace did not accept the key. Check that it is the Live Departure Board product's Consumer key."
                : f != null && f.Status == 429 ? "The Rail Data Marketplace is busy. Trying again shortly."
                : f != null ? "National Rail answered with an error (" + f.Status + ")."
                : e is WebException ? "Could not reach National Rail." : "National Rail's answer was not understood.";
            lock (gate)
            {
                object had;
                var d = boards.TryGetValue(key, out had) ? new Dictionary<string, object>((Dictionary<string, object>)had) : J.O("crs", ask.Crs, "to", ask.To, "trains", new object[0]);
                d["problem"] = text;
                d["needsKey"] = false;
                boards[key] = d;
            }
            if (f == null && !(e is WebException)) Log.Write("transport: rail board " + e.Message);
        }
    }

    // Later trains: minutes from now to "HH:mm" (across midnight too), at most the 119 the board allows; a time gone by is now.
    internal static int Offset(string from, TimeSpan now)
    {
        TimeSpan at;
        if (!TimeSpan.TryParseExact(from ?? "", @"hh\:mm", CultureInfo.InvariantCulture, out at)) return 0;
        var d = (int)Math.Floor((at - now).TotalMinutes);
        if (d < -720) d += 1440;
        return Math.Max(0, Math.Min(119, d));
    }

    // One board: each train's time, expected time, platform, delay and cancellation (field names as the API sends them).
    internal static Dictionary<string, object> ParseBoard(object o, RailAsk ask)
    {
        var trains = new List<object>();
        foreach (var s in J.A(o, "trainServices"))
        {
            var std = J.S(s, "std"); var etd = J.S(s, "etd");
            bool cancelled = J.B(s, "isCancelled") || etd.Equals("Cancelled", StringComparison.OrdinalIgnoreCase);
            int delay = Delay(std, etd);
            var dest = J.A(s, "destination").Select(d => (J.S(d, "locationName") + (J.S(d, "via") != "" ? " " + J.S(d, "via") : "")).Trim()).Where(x => x != "").ToArray();
            var calls = CallingPoints(J.Get(s, "subsequentCallingPoints"));
            trains.Add(J.O("id", J.S(s, "serviceID"), "std", std, "etd", etd, "platform", J.S(s, "platform"), "dest", string.Join(" & ", dest),
                "operator", J.S(s, "operator"), "cancelled", cancelled, "delay", delay, "delayed", !cancelled && (delay > 0 || etd.Equals("Delayed", StringComparison.OrdinalIgnoreCase)),
                "reason", cancelled ? J.S(s, "cancelReason") : J.S(s, "delayReason"), "length", (int)J.N(s, "length"),
                "calls", calls.Take(30).ToArray()));
        }
        var messages = J.A(o, "nrccMessages").Select(m => Plain(J.S(m, "Value") != "" ? J.S(m, "Value") : J.S(m, "value"))).Where(m => m != "").Take(3).ToArray();
        return J.O("crs", ask.Crs, "to", ask.To, "name", J.S(o, "locationName"), "toName", J.S(o, "filterLocationName"), "at", Ms(DateTime.UtcNow), "problem", "",
            "needsKey", false, "platforms", !(J.Get(o, "platformAvailable") is bool) || J.B(o, "platformAvailable"), "messages", messages, "trains", trains.ToArray());
    }

    // Calling points come as [{ callingPoint: [...] }] (one list per portion of a train that splits).
    static List<object> CallingPoints(object lists)
    {
        var result = new List<object>();
        foreach (var list in (lists as object[]) ?? new object[0])
            foreach (var c in J.A(list, "callingPoint"))
                result.Add(J.O("name", J.S(c, "locationName"), "st", J.S(c, "st"), "et", J.S(c, "et"), "cancelled", J.B(c, "isCancelled")));
        return result;
    }

    static string Plain(string html) { return WebUtility.HtmlDecode(Regex.Replace(Regex.Replace(html ?? "", "<[^>]+>", " "), @"\s+", " ")).Trim(); }

    // Minutes late from "HH:mm" times ("On time" and words give 0); across midnight too.
    internal static int Delay(string std, string etd)
    {
        TimeSpan a, b;
        if (!TimeSpan.TryParseExact(std ?? "", @"hh\:mm", CultureInfo.InvariantCulture, out a)) return 0;
        if (!TimeSpan.TryParseExact((etd ?? "").TrimEnd('*'), @"hh\:mm", CultureInfo.InvariantCulture, out b)) return 0;
        var d = (int)(b - a).TotalMinutes;
        if (d < -720) d += 1440;
        if (d > 720) d -= 1440;
        return Math.Max(0, d);
    }

    // ---------- Stations: name -> three-letter code, from NaPTAN ----------

    internal class Station { public string Crs, Name; public double Lat, Lon; }
    List<Station> stations;
    readonly object stationGate = new object();
    static string StationFile { get { return Path.Combine(Store.Dir, "transport-stations.json"); } }

    List<Station> Stations()
    {
        lock (stationGate)
        {
            if (stations != null) return stations;
            List<Station> saved = null;
            if (File.Exists(StationFile))
                try { saved = TransportWeb.Arr(J.Parse(File.ReadAllText(StationFile))).Select(s => new Station { Crs = J.S(s, "c"), Name = J.S(s, "n"), Lat = J.N(s, "a"), Lon = J.N(s, "o") }).ToList(); }
                catch (Exception) { saved = null; }
            if (saved != null && saved.Count < 1000) saved = null;
            if (saved != null && (DateTime.Now - File.GetLastWriteTime(StationFile)).TotalDays < 60) return stations = saved;
            var list = new List<Station>();
            var file = Path.Combine(Store.Dir, "transport-naptan-910.xml");
            try
            {
                TransportWeb.Download(TransportWeb.Base("naptan", "https://naptan.api.dft.gov.uk") + "/v1/access-nodes?dataFormat=xml&atcoAreaCodes=910", file, 120000);
                list = ReadStations(file);
            }
            catch (Exception) { if (saved == null) throw; } // an old list still answers when a new one cannot be had
            finally { try { File.Delete(file); } catch (IOException) { } }
            if (list.Count < 1000 && saved != null) return stations = saved; // tried again after a restart
            if (list.Count < 1000) throw new TransportProblem("The station list did not download. Try again in a minute.");
            stations = list;
            File.WriteAllText(StationFile, J.Text(list.Select(s => (object)J.O("c", s.Crs, "n", s.Name, "a", s.Lat, "o", s.Lon)).ToArray()));
            Log.Write("transport: station list updated (" + list.Count + ")");
            return stations;
        }
    }

    // Each rail stop point with a CRS code; one entry per station.
    internal static List<Station> ReadStations(string file)
    {
        var byCrs = new Dictionary<string, Station>();
        using (var r = XmlReader.Create(file, new XmlReaderSettings { IgnoreWhitespace = true, IgnoreComments = true, DtdProcessing = DtdProcessing.Prohibit }))
        {
            Station cur = null; string type = "";
            // ReadElementContentAsString moves on by itself, so the loop only calls Read() for other nodes.
            r.Read();
            while (!r.EOF)
            {
                if (r.NodeType == XmlNodeType.Element && r.LocalName == "StopPoint" && !r.IsEmptyElement) { cur = new Station(); type = ""; r.Read(); continue; }
                if (r.NodeType == XmlNodeType.EndElement && r.LocalName == "StopPoint")
                {
                    Station had;
                    if (cur != null && Regex.IsMatch(cur.Crs ?? "", "^[A-Z]{3}$") && (cur.Name ?? "") != "" && (!byCrs.TryGetValue(cur.Crs, out had) || type == "RLY")) byCrs[cur.Crs] = cur;
                    cur = null;
                    r.Read();
                    continue;
                }
                if (cur != null && r.NodeType == XmlNodeType.Element && !r.IsEmptyElement)
                {
                    var name = r.LocalName;
                    if (name == "CommonName" || name == "CrsRef" || name == "StopType" || name == "Longitude" || name == "Latitude")
                    {
                        var v = r.ReadElementContentAsString().Trim();
                        if (name == "CommonName" && cur.Name == null) cur.Name = Regex.Replace(v, @"\s+Rail Station$", "").Trim();
                        else if (name == "CrsRef" && cur.Crs == null) cur.Crs = v.ToUpperInvariant();
                        else if (name == "StopType") type = v;
                        else if (name == "Longitude" && cur.Lon == 0) cur.Lon = Num(v);
                        else if (name == "Latitude" && cur.Lat == 0) cur.Lat = Num(v);
                        continue;
                    }
                }
                r.Read();
            }
        }
        return byCrs.Values.OrderBy(s => s.Name).ToList();
    }

    static double Num(string s) { double v; return double.TryParse(s, NumberStyles.Float, CultureInfo.InvariantCulture, out v) ? v : 0; }

    object[] RailSearch(string q)
    {
        q = (q ?? "").Trim();
        if (q.Length < 2) return new object[0];
        var list = Stations();
        var up = q.ToUpperInvariant();
        return list.Select(s => new { s, score = s.Crs == up ? 0 : s.Name.StartsWith(q, StringComparison.OrdinalIgnoreCase) ? 1 : s.Name.IndexOf(q, StringComparison.OrdinalIgnoreCase) >= 0 ? 2 : 9 })
            .Where(x => x.score < 9).OrderBy(x => x.score).ThenBy(x => x.s.Name).Take(20)
            .Select(x => (object)J.O("crs", x.s.Crs, "name", x.s.Name)).ToArray();
    }
}
