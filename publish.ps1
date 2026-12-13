# Publishes a new version to GitHub: builds the release, checks nothing personal is in it, then pushes the source and
# the version tag. GitHub Actions (.github\workflows\release.yml) builds that source, signs it when SignPath is set up,
# and creates the release with the ready-to-run zip. Installed copies then offer the update by themselves.
# For now, use -Local: installed copies only install a release with a signed list of its files (sign-release.ps1), the
# signing key stays on this PC, and a zip built by Actions cannot be checked here before signing it.
#   1. Raise "version" in widget\manifest.json (for example 2.27.2 -> 2.28.0).
#   2. .\publish.ps1 -Notes "What changed, in a line or two"
# -Local creates the release from the zip built on this PC instead, with the signed list (no code signature, no
# SHA256SUMS.txt, nothing for WinGet). Without it you must add -Unsigned, to say you know the app will not install it.
# Needs Git and GitHub CLI (signed in with: gh auth login).
param([string]$Notes = '', [switch]$Local, [switch]$Unsigned, [string]$OwnerData = (Join-Path (Split-Path $PSScriptRoot -Parent) 'Xeneon Control Center\data'))
$ErrorActionPreference = 'Stop'
$root = $PSScriptRoot
$repo = 'HeIIoImJoe/Xeneon-Control-Center'
$clone = Join-Path (Split-Path $root -Parent) 'Xeneon Control Center GitHub'
$env:Path = "$env:ProgramFiles\Git\cmd;$env:ProgramFiles\GitHub CLI;" + $env:Path
$version = (Get-Content "$root\widget\manifest.json" -Raw | ConvertFrom-Json).version
$tag = "v$version"
if (-not $Local -and -not $Unsigned) { throw 'A release built by GitHub Actions gets no signed list of files, so installed copies would refuse it. Use -Local (or add -Unsigned to push it anyway, for example for WinGet).' }
if ($Local -and -not (Test-Path "$root\scrapers-signing.key")) { throw 'scrapers-signing.key is missing, so the release cannot be signed.' }

# ---------- Not already published ----------
# (Windows PowerShell treats anything git or gh print as an error, so their exit codes are checked instead.)
$ErrorActionPreference = 'Continue'
& gh release view $tag --repo $repo 2>&1 | Out-Null
$exists = $LASTEXITCODE -eq 0
$ErrorActionPreference = 'Stop'
if ($exists) { throw "$tag is already on GitHub. Raise the version in widget\manifest.json first." }
if (-not $Local) {
  # A tag with no release means the workflow is still running, or failed.
  $ErrorActionPreference = 'Continue'
  $tagged = & git ls-remote --tags "https://github.com/$repo.git" "refs/tags/$tag"
  $asked = $LASTEXITCODE -eq 0
  $ErrorActionPreference = 'Stop'
  if (-not $asked) { throw 'Could not ask GitHub for its tags.' }
  if ($tagged) { throw "The tag $tag is already on GitHub without a release. Re-run its workflow at https://github.com/$repo/actions, or raise the version." }
}

# ---------- Build and export ----------
& "$root\build.ps1" -Release
& "$root\export-github.ps1" -To $clone
$dist = Join-Path $root 'dist'
$zip = Join-Path $dist "Xeneon-Control-Center-$version.zip"
$stage = Join-Path $dist "Xeneon Control Center $version"

# ---------- Nothing personal, nothing about work apps ----------
Add-Type -AssemblyName System.Security, System.Web.Extensions, System.IO.Compression.FileSystem
$texts = @{}
foreach ($f in @(Get-ChildItem $clone -Recurse -File -Force | Where-Object { $_.FullName -notmatch '\\\.git\\' }) + @(Get-ChildItem $stage -Recurse -File)) {
  $b = [IO.File]::ReadAllBytes($f.FullName)
  if ($f.Extension -eq '.icuewidget') {
    $z = [IO.Compression.ZipFile]::OpenRead($f.FullName)
    try { foreach ($e in $z.Entries) { $r = New-Object IO.StreamReader($e.Open()); $texts["$($f.FullName)!$($e.FullName)"] = $r.ReadToEnd(); $r.Dispose() } } finally { $z.Dispose() }
  } elseif ($f.Extension -eq '.exe') { $texts[$f.FullName] = [Text.Encoding]::ASCII.GetString($b) + "`n" + [Text.Encoding]::Unicode.GetString($b) }
  else { $texts[$f.FullName] = [Text.Encoding]::UTF8.GetString($b) }
}
# Words that must never appear (names of work apps, people, places): one per line in private-words.txt, which stays on this PC.
$wordsFile = Join-Path $root 'private-words.txt'
if (Test-Path $wordsFile) {
  foreach ($w in Get-Content $wordsFile | ForEach-Object { $_.Trim() } | Where-Object { $_ -and -not $_.StartsWith('#') }) {
    foreach ($k in $texts.Keys) { if ($k -notmatch 'go2rtc_windows' -and $texts[$k] -match ('(?i)\b' + [regex]::Escape($w) + '\b')) { throw "A word from private-words.txt is in $k. Nothing was published." } }
  }
}

# Every key, sign-in and account value from the owner's own copy (if it is on this PC): none may appear. Values are never printed.
if (Test-Path $OwnerData) {
  $ser = New-Object System.Web.Script.Serialization.JavaScriptSerializer; $ser.MaxJsonLength = [int]::MaxValue
  $secrets = New-Object System.Collections.Generic.List[object]
  function Add-Secret($from, $v) { if ($v -is [string]) { $v = $v.Trim(); if ($v.Length -ge 6 -and $v -notmatch '^(true|false|null|https?://[a-z0-9.-]+/?|[a-z]+)$' -and $v -notmatch '\$\{CC_|^\[/|^"?127\.0\.0\.1') { $secrets.Add([pscustomobject]@{ From = $from; Value = $v }) } } }
  function Walk($from, $o, $path, $all) {
    if ($o -is [System.Collections.IDictionary]) { foreach ($k in $o.Keys) { Walk $from $o[$k] "$path.$k" $all } }
    elseif ($o -is [System.Collections.IEnumerable] -and $o -isnot [string]) { foreach ($x in $o) { Walk $from $x $path $all } }
    elseif ($all -or $path -match '(?i)token|key|secret|pass|code|auth|cookie|serial|\bip\b|host|address|url|rtsp|user|account|id$|xuid|steam|email|name$') { Add-Secret "$from$path" $o }
  }
  if (Test-Path "$OwnerData\token.txt") { Add-Secret 'token.txt' (Get-Content "$OwnerData\token.txt" -Raw) }
  if (Test-Path "$OwnerData\signins.bin") { Walk 'signins.bin' ($ser.DeserializeObject([Text.Encoding]::UTF8.GetString([Security.Cryptography.ProtectedData]::Unprotect([IO.File]::ReadAllBytes("$OwnerData\signins.bin"), $null, 'CurrentUser')))) '' $true }
  foreach ($f in 'config.json', 'discord-dms.json', 'doorbell.json', 'games.json', 'notes.json', 'parcels.json') { if (Test-Path "$OwnerData\$f") { try { Walk $f ($ser.DeserializeObject([IO.File]::ReadAllText("$OwnerData\$f"))) '' $false } catch { } } }
  foreach ($f in 'go2rtc.yaml', 'go2rtc-cameras.yaml') { if (Test-Path "$OwnerData\$f") { foreach ($m in [regex]::Matches([IO.File]::ReadAllText("$OwnerData\$f"), '(?:rtsp|https?)://\S+|(?<=:\s)\S{8,}')) { Add-Secret $f $m.Value } } }
  # The private half of the scrapers.json signing key (sign-scrapers.ps1), kept beside this script.
  if (Test-Path "$root\scrapers-signing.key") { foreach ($m in [regex]::Matches([Text.Encoding]::UTF8.GetString([Security.Cryptography.ProtectedData]::Unprotect([IO.File]::ReadAllBytes("$root\scrapers-signing.key"), $null, 'CurrentUser')), '<(P|Q|DP|DQ|InverseQ|D)>([^<]+)<')) { Add-Secret 'scrapers-signing.key' $m.Groups[2].Value } }
  foreach ($s in $secrets) { foreach ($k in $texts.Keys) { if ($texts[$k].IndexOf($s.Value, [StringComparison]::OrdinalIgnoreCase) -ge 0) { throw "A value from your $($s.From) is inside $k. Nothing was published." } } }
  Write-Output "Checked $($secrets.Count) private values from your own copy: none are in the release."
}

# ---------- Push the source ----------
$ErrorActionPreference = 'Continue'
Push-Location $clone
try {
  & git add -A
  & git diff --cached --quiet
  if ($LASTEXITCODE -ne 0) {
    & git commit -q -m "Version $version$(if ($Notes) { "`n`n$Notes" })"
    if ($LASTEXITCODE -ne 0) { throw 'git commit failed.' }
  }
  & git push -q origin main
  if ($LASTEXITCODE -ne 0) { throw 'git push failed.' }
  if (-not $Local) {
    # The tag's message carries the notes to the workflow. From a file, so quotes and # headings arrive as written.
    $message = Join-Path $env:TEMP "xcc-tag-$version.txt"
    [IO.File]::WriteAllText($message, $(if ($Notes) { $Notes } else { "Version $version" }), (New-Object Text.UTF8Encoding $false))
    try {
      & git tag -f -a $tag --cleanup=verbatim -F $message
      if ($LASTEXITCODE -ne 0) { throw 'git tag failed.' }
      & git push -q origin "refs/tags/$tag"
      if ($LASTEXITCODE -ne 0) { throw 'Pushing the tag failed.' }
    } finally { Remove-Item $message -ErrorAction SilentlyContinue }
  }
} finally { Pop-Location }

if (-not $Local) {
  Write-Output "Pushed $tag. GitHub Actions is building the release: https://github.com/$repo/actions"
  Write-Output 'It is out once it shows under Releases. With signing on, approve the request on SignPath.'
  return
}

# ---------- The release, with the ready-to-run zip ----------
$upload = Join-Path $env:TEMP "xcc-release-$version"
if (Test-Path $upload) { Remove-Item $upload -Recurse -Force }
New-Item -ItemType Directory $upload | Out-Null
Copy-Item $zip "$upload\Xeneon-Control-Center-$version.zip"
Copy-Item "$dist\Control Center.icuewidget" "$upload\Control-Center.icuewidget"
& "$root\sign-release.ps1" -Zip "$upload\Xeneon-Control-Center-$version.zip" -Out $upload
$body = "Download **Xeneon-Control-Center-$version.zip**, unzip it into a folder you will keep and run **Xeneon Control Center.exe**, then choose how to use it: with iCUE (add **Control Center.icuewidget** to your Xeneon Edge in iCUE), on the Edge without iCUE, on another screen, or as a floating window. Already installed? The app offers this update by itself (tray icon, editor or panel), and the panel says if the widget needs importing again.`n`n" + $(if ($Notes) { "## What's new`n`n$Notes`n`n" } else { '' }) + 'The zip contains no key, settings or personal data; each PC pairs its own screen.'
[IO.File]::WriteAllText("$upload\notes.md", $body, (New-Object Text.UTF8Encoding $false))
Push-Location $upload
try {
  & gh release create $tag "Xeneon-Control-Center-$version.zip" 'Control-Center.icuewidget' 'FILES.sha256' 'FILES.sha256.sig' --repo $repo --title "Xeneon Control Center $version" --notes-file notes.md
  if ($LASTEXITCODE -ne 0) { throw 'Creating the GitHub release failed.' }
} finally { Pop-Location; Remove-Item $upload -Recurse -Force -ErrorAction SilentlyContinue }
Write-Output "Published ${tag}: https://github.com/$repo/releases/tag/$tag"
