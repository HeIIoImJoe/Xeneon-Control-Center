# Publishes a new version to GitHub with one command.
#   1. Raise "version" in widget\manifest.json (for example 2.27.2 -> 2.28.0).
#   2. .\publish.ps1 -Notes "What changed, in a line or two"
# It builds the release, checks nothing personal is in it, pushes the source, and creates the release from this PC with a
# signed list of its files (sign-release.ps1; installed copies refuse a release without it).
# Once SignPath is set up (the repository has the two SIGNPATH_ secrets), it also pushes the version tag, waits for
# .github\workflows\release.yml to build and code-sign the program (approve the request on SignPath), checks that what
# came back is what this source compiles to, and releases that. Run it again if it stops while waiting: it carries on.
#   -Unsigned   skips code signing (copies that already run a signed program will refuse such an update)
#   -DryRun     does everything into dist\dry-run and pushes, tags and publishes nothing
#   -Local      accepted and ignored: releasing from this PC is now the only way
# Needs Git and GitHub CLI (signed in with: gh auth login).
param([string]$Notes = '', [switch]$Local, [switch]$Unsigned, [switch]$DryRun,
  [string]$OwnerData = (Join-Path (Split-Path $PSScriptRoot -Parent) 'Xeneon Control Center App\data'),
  # For trying the steps out with -DryRun only: a program standing in for SignPath's, and a throwaway signing key.
  [string]$SignedExe = '', [string]$KeyFile = '')
$ErrorActionPreference = 'Stop'
$root = $PSScriptRoot
$repo = 'HeIIoImJoe/Xeneon-Control-Center'
$clone = Join-Path (Split-Path $root -Parent) 'Xeneon Control Center GitHub'
$env:Path = "$env:ProgramFiles\Git\cmd;$env:ProgramFiles\GitHub CLI;" + $env:Path
$version = (Get-Content "$root\widget\manifest.json" -Raw | ConvertFrom-Json).version
$tag = "v$version"
if (($SignedExe -or $KeyFile) -and -not $DryRun) { throw '-SignedExe and -KeyFile are only for -DryRun.' }
if (-not $KeyFile) { $KeyFile = Join-Path $root 'scrapers-signing.key' }
if (-not (Test-Path $KeyFile)) { throw 'scrapers-signing.key is missing, so the release cannot be signed.' }
$work = Join-Path $env:TEMP "xcc-release-$version"
if (Test-Path $work) { Remove-Item $work -Recurse -Force }
New-Item -ItemType Directory $work | Out-Null
if ($DryRun) { $clone = Join-Path $work 'repo' }

# (Windows PowerShell treats anything git or gh print as an error, so their exit codes are checked instead.)
function Invoke-Tool([string]$exe, [string[]]$arguments, [string]$failed) {
  $before = $ErrorActionPreference; $ErrorActionPreference = 'Continue'
  try { $out = & $exe @arguments } finally { $ErrorActionPreference = $before }
  if ($failed -and $LASTEXITCODE -ne 0) { throw $failed }
  $out
}

# ---------- Not already published, and whether to code-sign ----------
$tagged = $null
$signing = [bool]$SignedExe
if (-not $DryRun) {
  $ErrorActionPreference = 'Continue'
  & gh release view $tag --repo $repo 2>&1 | Out-Null
  $exists = $LASTEXITCODE -eq 0
  $ErrorActionPreference = 'Stop'
  if ($exists) { throw "$tag is already on GitHub. Raise the version in widget\manifest.json first." }
  $tagged = Invoke-Tool git @('ls-remote', '--tags', "https://github.com/$repo.git", "refs/tags/$tag") 'Could not ask GitHub for its tags.'
  $secrets = @(Invoke-Tool gh @('secret', 'list', '--repo', $repo, '--json', 'name', '--jq', '.[].name') "Could not list the repository's secrets (to see whether code signing is set up).")
  $signing = -not $Unsigned -and ($secrets -contains 'SIGNPATH_API_TOKEN') -and ($secrets -contains 'SIGNPATH_ORGANIZATION_ID')
  if ($Unsigned -and $secrets -contains 'SIGNPATH_API_TOKEN') { Write-Warning 'Releasing without a code signature. Copies already running a signed program will refuse this update.' }
  if ($tagged -and -not $signing) { throw "The tag $tag is already on GitHub without a release. Raise the version, or delete the tag." }
}

# ---------- Build and export ----------
& "$root\build.ps1" -Release
& "$root\export-github.ps1" -To $clone
$dist = Join-Path $root 'dist'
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

# Unreal skins (.pak) store their contents compressed, so the checks above cannot see into them: scan-paks.ps1 unpacks them
# and looks for this PC's user and machine names, local paths and the private words. It must be here, and must pass.
if (-not (Test-Path "$root\scan-paks.ps1")) { throw 'scan-paks.ps1 is missing, so the skins in the release cannot be checked. Nothing was published.' }
try { & "$root\scan-paks.ps1" $stage $clone } catch { throw "$($_.Exception.Message) Nothing was published." }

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

# ---------- Commit (and tag, for code signing) ----------
$message = Join-Path $work 'tag-message.txt'
[IO.File]::WriteAllText($message, $(if ($Notes) { $Notes } else { "Version $version" }), (New-Object Text.UTF8Encoding $false))
if ($DryRun) {
  # A throwaway repository, so the tag and the checkout below work as they do for real.
  Invoke-Tool git @('init', '-q', '-b', 'main', $clone) 'git init failed.'
  foreach ($setting in @('user.name=Dry run', 'user.email=dry-run@example.invalid', 'core.safecrlf=false')) { $k, $v = $setting -split '=', 2; Invoke-Tool git @('-C', $clone, 'config', $k, $v) 'git config failed.' }
}
Push-Location $clone
try {
  Invoke-Tool git @('add', '-A') 'git add failed.'
  Invoke-Tool git @('diff', '--cached', '--quiet') ''
  if ($LASTEXITCODE -ne 0) { Invoke-Tool git @('commit', '-q', '-m', "Version $version$(if ($Notes) { "`n`n$Notes" })") 'git commit failed.' }
  if (-not $DryRun) { Invoke-Tool git @('push', '-q', 'origin', 'main') 'git push failed.' }
  $head = Invoke-Tool git @('rev-parse', 'HEAD') 'git rev-parse failed.'
  if ($signing) {
    if ($tagged) {
      # Carrying on after an earlier run: only if the source is still the source that was tagged.
      Invoke-Tool git @('fetch', '-q', '--force', 'origin', "+refs/tags/${tag}:refs/tags/$tag") 'Could not fetch the tag.'
      $at = Invoke-Tool git @('rev-list', '-n', '1', $tag) 'Could not read the tag.'
      if ($at -ne $head) { throw "$tag on GitHub is for different source than this. Raise the version, or delete the tag." }
    } else {
      Invoke-Tool git @('tag', '-f', '-a', $tag, '--cleanup=verbatim', '-F', $message) 'git tag failed.'
      if (-not $DryRun) { Invoke-Tool git @('push', '-q', 'origin', "refs/tags/$tag") 'Pushing the tag failed.' }
    }
  }
} finally { Pop-Location }

# ---------- Code signing: build the tagged source as GitHub does, and take its program back signed ----------
if ($signing) {
  # A fresh checkout with the line ends as committed, which is what the workflow compiles (they end up inside the program).
  $source = Join-Path $work 'source'
  Invoke-Tool git @('-c', 'core.autocrlf=false', '-c', 'advice.detachedHead=false', 'clone', '-q', '--depth', '1', '--branch', $tag, ([Uri]$clone).AbsoluteUri, $source) 'Could not check out the tag.'
  if ((Invoke-Tool git @('-C', $source, 'rev-parse', 'HEAD') 'git rev-parse failed.') -ne $head) { throw 'The checkout of the tag is not the source that was pushed.' }
  & "$source\build.ps1" -Release
  $stage = Join-Path $source "dist\Xeneon Control Center $version"
  $dist = Join-Path $source 'dist'

  if ($SignedExe) { $signed = $SignedExe }
  else {
    Write-Output "Waiting for GitHub to build and sign $tag. Approve the request on SignPath when its e-mail arrives: https://github.com/$repo/actions"
    $run = $null
    foreach ($try in 1..60) {
      $run = Invoke-Tool gh @('run', 'list', '--repo', $repo, '--workflow', 'release.yml', '--commit', $head, '--event', 'push', '--limit', '1', '--json', 'databaseId', '--jq', '.[0].databaseId') 'Could not list the workflow runs.'
      if ($run) { break }
      Start-Sleep -Seconds 5
    }
    if (-not $run) { throw "No workflow run started for $tag. Look at https://github.com/$repo/actions" }
    # Called directly, so its progress shows while waiting.
    $ErrorActionPreference = 'Continue'
    & gh run watch "$run" --repo $repo --exit-status --interval 20
    $watched = $LASTEXITCODE
    $ErrorActionPreference = 'Stop'
    if ($watched -ne 0) { throw "The signing run failed. Re-run it at https://github.com/$repo/actions/runs/$run, then run this again." }
    Invoke-Tool gh @('run', 'download', "$run", '--repo', $repo, '--name', 'signed', '--dir', "$work\signed") 'Could not download the signed program.'
    $signed = "$work\signed\Xeneon Control Center.exe"
  }
  & "$root\compare-exe.ps1" -Built "$stage\Xeneon Control Center.exe" -Signed $signed
  $signature = Get-AuthenticodeSignature $signed
  if (-not $signature.SignerCertificate) { throw 'The program that came back is not signed.' }
  if ($DryRun) { Write-Output "Dry run: signed by $($signature.SignerCertificate.Subject) ($($signature.Status)); not required to be trusted." }
  elseif ($signature.Status -ne 'Valid' -or $signature.SignerCertificate.Subject -notmatch 'CN=SignPath Foundation') { throw "The signature is $($signature.Status) from $($signature.SignerCertificate.Subject), not SignPath Foundation. Nothing was released." }
  Copy-Item $signed "$stage\Xeneon Control Center.exe" -Force
}

# ---------- The release files ----------
# The zip people download (and installed copies update from), the widget, checksums, and the signed list of every file.
$upload = Join-Path $work 'upload'
New-Item -ItemType Directory $upload | Out-Null
$zipName = "Xeneon-Control-Center-$version.zip"
[IO.Compression.ZipFile]::CreateFromDirectory($stage, "$upload\$zipName", 'Optimal', $true)
Copy-Item "$dist\Control Center.icuewidget" "$upload\Control-Center.icuewidget"
# The two Claude add-ons on their own too: each .mcpb (Claude Desktop, Extensions) and .zip (its guide, for Plugins > Upload a plugin).
Get-ChildItem "$stage\claude\*.mcpb", "$stage\claude\*.zip" -ErrorAction SilentlyContinue | ForEach-Object { Copy-Item $_.FullName (Join-Path $upload $_.Name) }
$sums = Get-ChildItem $upload -File | Sort-Object Name | ForEach-Object { (Get-FileHash $_.FullName -Algorithm SHA256).Hash.ToLowerInvariant() + '  ' + $_.Name }
[IO.File]::WriteAllText("$upload\SHA256SUMS.txt", ($sums -join "`n") + "`n")
& "$root\sign-release.ps1" -Zip "$upload\$zipName" -Out $upload -KeyFile $KeyFile

$body = "Download **$zipName**, unzip it into a folder you will keep and run **Xeneon Control Center.exe**, then choose how to use it: with iCUE (add **Control Center.icuewidget** to your Xeneon Edge in iCUE), on the Edge without iCUE, on another screen, or as a floating window. Already installed? The app offers this update by itself (tray icon, editor or panel), and the panel says if the widget needs importing again.`n`n" + $(if ($Notes) { "## What's new`n`n$Notes`n`n" } else { '' }) + 'The zip contains no key, settings or personal data; each PC pairs its own screen.' + $(if ($signing) { "`n`n## Code signing policy`n`nFree code signing provided by [SignPath.io](https://about.signpath.io), certificate by [SignPath Foundation](https://signpath.org). [Details](https://github.com/$repo#code-signing-policy)." } else { '' })
$notesFile = Join-Path $work 'notes.md'
[IO.File]::WriteAllText($notesFile, $body, (New-Object Text.UTF8Encoding $false))

if ($DryRun) {
  $out = Join-Path $root 'dist\dry-run'
  if (Test-Path $out) { Remove-Item $out -Recurse -Force }
  Copy-Item $upload $out -Recurse
  Copy-Item $notesFile $out
  Remove-Item $work -Recurse -Force -ErrorAction SilentlyContinue
  Write-Output "Dry run: nothing was pushed, tagged or published. The release files are in $out"
  return
}

# ---------- The release ----------
Push-Location $upload
try {
  $files = @(Get-ChildItem $upload -File | ForEach-Object { $_.Name })
  $create = @('release', 'create', $tag) + $files + @('--repo', $repo, '--title', "Xeneon Control Center $version", '--notes-file', $notesFile)
  if ($signing) { $create += '--verify-tag' }
  Invoke-Tool gh $create 'Creating the GitHub release failed.'
} finally { Pop-Location }
Remove-Item $work -Recurse -Force -ErrorAction SilentlyContinue
Write-Output "Published ${tag}: https://github.com/$repo/releases/tag/$tag"
