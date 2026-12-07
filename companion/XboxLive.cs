using System;
using System.Collections.Generic;
using System.IO;
using System.Linq;
using System.Net;
using System.Security.Cryptography;
using System.Text;

// ---------- Xbox Live: sign in once with a Microsoft account, then read the games the account owns ----------
// Sign-in is Microsoft's device-code flow, as the Xbox app does on a phone: the panel shows a short code, the person
// enters it at microsoft.com/link and signs in there themselves. Only the refresh token is kept (encrypted, by the caller).
// Xbox Live wants its requests signed by a key belonging to this PC (proof of possession); that key is made here once.

class XboxLive
{
    public const string Client = "000000004c12ae6f"; // the Xbox app's public client
    const string Scope = "service::user.auth.xboxlive.com::MBI_SSL";

    readonly CngKey key;
    public XboxLive(byte[] privateKey) { key = privateKey == null ? NewKey() : CngKey.Import(privateKey, CngKeyBlobFormat.EccPrivateBlob); }
    public byte[] PrivateKey() { return key.Export(CngKeyBlobFormat.EccPrivateBlob); }

    static CngKey NewKey()
    {
        var p = new CngKeyCreationParameters { ExportPolicy = CngExportPolicies.AllowPlaintextExport, KeyUsage = CngKeyUsages.Signing };
        return CngKey.Create(CngAlgorithm.ECDsaP256, null, p);
    }

    // ---------- Microsoft account ----------

    public static Dictionary<string, object> StartSignIn()
    {
        return Form("https://login.live.com/oauth20_connect.srf", "client_id=" + Client + "&scope=" + Uri.EscapeDataString(Scope) + "&response_type=device_code");
    }

    // Null while the person has not finished signing in.
    public static Dictionary<string, object> FinishSignIn(string deviceCode)
    {
        try { return Form("https://login.live.com/oauth20_token.srf", "client_id=" + Client + "&grant_type=urn:ietf:params:oauth:grant-type:device_code&device_code=" + Uri.EscapeDataString(deviceCode)); }
        catch (HttpFail e) { if (e.Body.Contains("authorization_pending") || e.Body.Contains("slow_down")) return null; throw; }
    }

    public static Dictionary<string, object> Refresh(string refreshToken)
    {
        return Form("https://login.live.com/oauth20_token.srf", "client_id=" + Client + "&scope=" + Uri.EscapeDataString(Scope) + "&grant_type=refresh_token&refresh_token=" + Uri.EscapeDataString(refreshToken));
    }

    static Dictionary<string, object> Form(string url, string body)
    {
        return J.Parse(Web.Send("POST", url, body, "application/x-www-form-urlencoded", null, 15000)) as Dictionary<string, object>;
    }

    // ---------- Xbox Live tokens ----------

    public string DeviceToken()
    {
        var pub = key.Export(CngKeyBlobFormat.EccPublicBlob); // 8-byte header, then X and Y
        var body = J.Text(J.O("RelyingParty", "http://auth.xboxlive.com", "TokenType", "JWT", "Properties", J.O(
            "AuthMethod", "ProofOfPossession", "Id", "{" + Guid.NewGuid().ToString().ToUpperInvariant() + "}", "DeviceType", "Win32", "Version", "10.0.22631",
            "ProofKey", J.O("crv", "P-256", "alg", "ES256", "use", "sig", "kty", "EC", "x", B64Url(pub, 8, 32), "y", B64Url(pub, 40, 32)))));
        return J.S(Signed("POST", "https://device.auth.xboxlive.com/device/authenticate", body, null), "Token");
    }

    // Tickets from this sign-in are sent as "t=..."; "d=..." is tried as well, which is what newer sign-ins use.
    public string UserToken(string accessToken)
    {
        HttpFail first = null;
        foreach (var prefix in new[] { "t=", "d=" })
        {
            var body = J.Text(J.O("RelyingParty", "http://auth.xboxlive.com", "TokenType", "JWT", "Properties", J.O(
                "AuthMethod", "RPS", "SiteName", "user.auth.xboxlive.com", "RpsTicket", prefix + accessToken)));
            try { return J.S(Signed("POST", "https://user.auth.xboxlive.com/user/authenticate", body, null), "Token"); }
            catch (HttpFail e) { if (first == null) first = e; }
        }
        throw first;
    }

    // Games played on this account (any device), newest first: { id (store product), name, last (ms), pc }.
    public List<Dictionary<string, object>> Played(Dictionary<string, object> live)
    {
        var r = Signed("GET", "https://titlehub.xboxlive.com/users/xuid(" + J.S(live, "xuid") + ")/titles/titlehistory/decoration/detail", null, Auth(live), "2");
        var list = new List<Dictionary<string, object>>();
        foreach (var t in J.A(r, "titles"))
        {
            if (J.S(t, "type") != "Game") continue;
            var avail = J.A(t, "detail.availabilities");
            Func<object, bool> onPc = (a) => J.A(a, "Platforms").Select(x => Convert.ToString(x)).Any(x => x == "PC" || x == "Windows" || x == "Desktop");
            var pick = avail.FirstOrDefault(onPc) ?? avail.FirstOrDefault();
            var id = J.S(pick, "ProductId");
            if (id == "") continue;
            var devices = J.A(t, "devices").Select(x => Convert.ToString(x)).ToList();
            DateTime last;
            var when = DateTime.TryParse(J.S(t, "titleHistory.lastTimePlayed"), System.Globalization.CultureInfo.InvariantCulture, System.Globalization.DateTimeStyles.AdjustToUniversal, out last)
                ? (last - new DateTime(1970, 1, 1)).TotalMilliseconds : 0;
            list.Add(J.O("id", id, "name", J.S(t, "name"), "last", when, "pc", devices.Contains("PC") || avail.Any(onPc)));
        }
        return list;
    }

    // Games the account owns (bought, or claimed free) from the Microsoft Store's collections: product ids.
    public List<string> Owned(Dictionary<string, object> licensing)
    {
        var ids = new List<string>();
        string next = null;
        for (int page = 0; page < 50; page++)
        {
            // No type filter (Microsoft's own list of types varies), bundles and subscriptions expanded; games are picked below.
            var body = J.O("market", "neutral", "validityType", "Valid", "maxPageSize", 100, "expandSatisfyingItems", true, "excludeDuplicates", true);
            if (next != null) body["continuationToken"] = next;
            var r = Signed("POST", "https://collections.mp.microsoft.com/v8.0/collections/b2bLicensePreview", J.Text(body), Auth(licensing), null);
            if (page == 0) Log.Write("games: Xbox collections answered with " + J.A(r, "items").Length + " items; kinds " +
                string.Join(",", J.A(r, "items").Select(x => J.S(x, "productKind") + J.S(x, "productType")).Distinct()));
            foreach (var it in J.A(r, "items"))
            {
                var status = J.S(it, "status");
                if (status != "" && !status.Equals("Active", StringComparison.OrdinalIgnoreCase)) continue;
                var kind = J.S(it, "productKind"); if (kind == "") kind = J.S(it, "productType");
                if (kind != "" && !kind.Equals("Game", StringComparison.OrdinalIgnoreCase)) continue;
                var id = J.S(it, "productId");
                if (id != "") ids.Add(id);
            }
            next = J.S(r, "continuationToken");
            if (next == "") break;
        }
        return ids.Distinct().ToList();
    }

    // { token, uhs, xuid, gamertag } for one relying party.
    public Dictionary<string, object> Xsts(string userToken, string deviceToken, string party)
    {
        var props = J.O("UserTokens", new object[] { userToken }, "SandboxId", "RETAIL");
        if (deviceToken != null) props["DeviceToken"] = deviceToken;
        Dictionary<string, object> r;
        try { r = Signed("POST", "https://xsts.auth.xboxlive.com/xsts/authorize", J.Text(J.O("RelyingParty", party, "TokenType", "JWT", "Properties", props)), null); }
        catch (HttpFail e)
        {
            if (e.Body.Contains("2148916233")) throw new Exception("This Microsoft account has no Xbox profile yet. Sign in to the Xbox app once to make one.");
            if (e.Body.Contains("2148916238")) throw new Exception("This is a child account: an adult has to allow it in the Xbox family settings.");
            throw;
        }
        var who = J.A(r, "DisplayClaims.xui").FirstOrDefault();
        return J.O("token", J.S(r, "Token"), "uhs", J.S(who, "uhs"), "xuid", J.S(who, "xid"), "gamertag", J.S(who, "gtg"));
    }

    public static string Auth(Dictionary<string, object> xsts) { return "XBL3.0 x=" + J.S(xsts, "uhs") + ";" + J.S(xsts, "token"); }

    // ---------- Signed requests ----------

    public Dictionary<string, object> Signed(string method, string url, string body, string auth, string contract = "1")
    {
        var u = new Uri(url);
        var r = (HttpWebRequest)WebRequest.Create(u);
        r.Method = method;
        r.Timeout = r.ReadWriteTimeout = 20000;
        r.Accept = "application/json";
        if (contract != null) r.Headers["x-xbl-contract-version"] = contract;
        r.Headers["Accept-Language"] = "en-US";
        if (auth != null) r.Headers["Authorization"] = auth;
        r.Headers["Signature"] = Sign(method, u.PathAndQuery, auth ?? "", body ?? "");
        if (body != null)
        {
            var b = Encoding.UTF8.GetBytes(body);
            r.ContentType = "application/json";
            r.ContentLength = b.Length;
            using (var s = r.GetRequestStream()) s.Write(b, 0, b.Length);
        }
        try
        {
            using (var res = r.GetResponse())
            using (var s = new StreamReader(res.GetResponseStream())) return J.Parse(s.ReadToEnd()) as Dictionary<string, object> ?? new Dictionary<string, object>();
        }
        catch (WebException e)
        {
            var res = e.Response as HttpWebResponse;
            if (res == null) throw;
            string text;
            using (var s = new StreamReader(res.GetResponseStream())) text = s.ReadToEnd();
            var xerr = res.Headers["x-err"];
            throw new HttpFail((int)res.StatusCode, (xerr != null ? "XErr " + xerr + " " : "") + text);
        }
    }

    // Version 1 policy: version, time (Windows file time), method, path and query, authorization, body; each followed by a zero byte.
    string Sign(string method, string path, string auth, string body)
    {
        var ts = DateTime.UtcNow.ToFileTimeUtc();
        var version = new byte[] { 0, 0, 0, 1 };
        var time = BitConverter.GetBytes(ts); if (BitConverter.IsLittleEndian) Array.Reverse(time);
        var data = new MemoryStream();
        Action<byte[]> part = (x) => { data.Write(x, 0, x.Length); data.WriteByte(0); };
        part(version); part(time);
        part(Encoding.ASCII.GetBytes(method.ToUpperInvariant())); part(Encoding.ASCII.GetBytes(path));
        part(Encoding.ASCII.GetBytes(auth)); part(Encoding.UTF8.GetBytes(body));
        byte[] sig;
        using (var sha = SHA256.Create())
        using (var ec = new ECDsaCng(key)) sig = ec.SignHash(sha.ComputeHash(data.ToArray())); // r then s, 32 bytes each
        return Convert.ToBase64String(version.Concat(time).Concat(sig).ToArray());
    }

    static string B64Url(byte[] b, int start, int length)
    {
        return Convert.ToBase64String(b, start, length).TrimEnd('=').Replace('+', '-').Replace('/', '_');
    }
}
