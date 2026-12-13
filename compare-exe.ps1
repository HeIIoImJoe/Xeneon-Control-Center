# Is the signed program the same build as the one made here from the tagged source? The compiler puts a few values into
# every build that differ each time (timestamp, module id, one generated class name), and signing adds a certificate at
# the end with two header fields pointing at it. Those are blanked in both files; everything else must match byte for byte.
#   .\compare-exe.ps1 -Built <exe compiled here> -Signed <exe that came back from signing>
# Returns quietly when they match, and stops with an error when they do not.
param([Parameter(Mandatory = $true)][string]$Built, [Parameter(Mandatory = $true)][string]$Signed)
$ErrorActionPreference = 'Stop'

Add-Type -TypeDefinition @'
using System;
using System.IO;
using System.Text;
using System.Text.RegularExpressions;
public static class XccExe
{
    // The module id lives in the .NET metadata's #GUID heap, and nothing else does.
    static void ClearModuleId(byte[] b, int pe, int directories)
    {
        int sections = BitConverter.ToUInt16(b, pe + 6), table = pe + 24 + BitConverter.ToUInt16(b, pe + 20);
        Func<int, int> offset = rva =>
        {
            for (int i = 0; i < sections; i++)
            {
                int s = table + i * 40, start = BitConverter.ToInt32(b, s + 12), size = BitConverter.ToInt32(b, s + 16);
                if (rva >= start && rva < start + size) return BitConverter.ToInt32(b, s + 20) + rva - start;
            }
            throw new InvalidDataException("Not a .NET program.");
        };
        int root = offset(BitConverter.ToInt32(b, offset(BitConverter.ToInt32(b, directories + 14 * 8)) + 8));
        int at = root + 16 + BitConverter.ToInt32(b, root + 12);
        int streams = BitConverter.ToUInt16(b, at + 2);
        at += 4;
        for (int i = 0; i < streams; i++)
        {
            int start = BitConverter.ToInt32(b, at), size = BitConverter.ToInt32(b, at + 4), end = at + 8;
            while (b[end] != 0) end++;
            var name = Encoding.ASCII.GetString(b, at + 8, end - at - 8);
            if (name == "#GUID") { Array.Clear(b, root + start, size); return; }
            at += 8 + (end - at - 8 + 4) / 4 * 4;
        }
        throw new InvalidDataException("Not a .NET program.");
    }

    // The program with what differs between builds, and any signature, blanked out. certificate: its size, 0 if unsigned.
    public static byte[] Plain(string path, out int certificate)
    {
        var b = File.ReadAllBytes(path);
        int pe = BitConverter.ToInt32(b, 0x3C), optional = pe + 24;
        int directories = optional + (BitConverter.ToUInt16(b, optional) == 0x20B ? 112 : 96);
        int entry = directories + 4 * 8; // the security directory: where the certificate is, and how long it is
        int at = BitConverter.ToInt32(b, entry), size = BitConverter.ToInt32(b, entry + 4);
        certificate = size;
        ClearModuleId(b, pe, directories); // while the headers are still whole
        Array.Clear(b, pe + 8, 4);          // timestamp
        Array.Clear(b, optional + 64, 4);   // checksum
        Array.Clear(b, entry, 8);
        int length = b.Length;
        if (size != 0)
        {
            // Only the certificate may follow the program, or something else was appended.
            if (at <= 0 || (long)at + size != b.Length) throw new InvalidDataException("There is something other than the certificate at the end of " + path);
            length = at;
        }
        var plain = new byte[length];
        Array.Copy(b, plain, length);
        // "<PrivateImplementationDetails>{GUID}", a new GUID each build (Latin-1 keeps one character per byte).
        var latin = Encoding.GetEncoding(28591);
        foreach (Match m in Regex.Matches(latin.GetString(plain), @"<PrivateImplementationDetails>\{[0-9A-Fa-f-]{36}\}"))
            Array.Clear(plain, m.Index + m.Length - 37, 36);
        return plain;
    }
}
'@

$b = 0; $s = 0
$mine = [XccExe]::Plain((Resolve-Path -LiteralPath $Built).Path, [ref]$b)
$theirs = [XccExe]::Plain((Resolve-Path -LiteralPath $Signed).Path, [ref]$s)
if ($b -ne 0) { throw 'The program built here is already signed.' }
# Signing may pad the file to a multiple of 8 bytes before adding the certificate.
$extra = $theirs.Length - $mine.Length
if ($extra -lt 0 -or $extra -gt 7) { throw "The signed program is not this build: it differs in length by $extra bytes." }
for ($i = $mine.Length; $i -lt $theirs.Length; $i++) { if ($theirs[$i] -ne 0) { throw 'The signed program is not this build: it has extra bytes before the certificate.' } }
$sha = [Security.Cryptography.SHA256]::Create()
$one = [Convert]::ToBase64String($sha.ComputeHash($mine))
$two = [Convert]::ToBase64String($sha.ComputeHash($theirs, 0, $mine.Length))
if ($one -ne $two) { throw 'The signed program is not this build: its contents differ from what the tagged source compiles to on this PC.' }
