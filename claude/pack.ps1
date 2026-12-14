# Packs the two Claude add-ons for Xeneon Control Center, one per folder here:
#   centerpiece-skin-skill   "Centerpiece Skin Skill"              keyboard skins   (server started with --skins)
#   xeneon-plugin-skill      "Xeneon Control Center Plugin Skill"  app plugins      (server started with --plugins)
# For each: <slug>.mcpb, the Claude Desktop extension, and <slug>.zip, its guide as a skill for Claude's
# Customize > Skills upload (optional). The Claude Code plugins are the folders themselves, listed in
# .claude-plugin\marketplace.json at the repo root.
# Both use one server: centerpiece-skin-skill\server\index.js, copied into xeneon-plugin-skill\server here.
# The plugin skill's REFERENCE.md is docs\PLUGIN-SDK.md, copied here so the guide always matches the SDK.
# Nothing personal goes in: no key (the app makes it on each PC when the person taps Add to Claude).
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.IO.Compression, System.IO.Compression.FileSystem
$here = $PSScriptRoot
$server = Join-Path $here 'centerpiece-skin-skill\server\index.js'
New-Item -ItemType Directory -Force (Join-Path $here 'xeneon-plugin-skill\server') | Out-Null
Copy-Item $server (Join-Path $here 'xeneon-plugin-skill\server\index.js') -Force
$sdk = Join-Path (Split-Path $here -Parent) 'docs\PLUGIN-SDK.md'
if (Test-Path $sdk) { Copy-Item $sdk (Join-Path $here 'xeneon-plugin-skill\skills\xeneon-plugin-skill\REFERENCE.md') -Force }

function New-Zip([string]$file, [hashtable]$entries) {
  if (Test-Path $file) { Remove-Item $file }
  $zip = [IO.Compression.ZipFile]::Open($file, 'Create')
  try { foreach ($name in ($entries.Keys | Sort-Object)) { [void][IO.Compression.ZipFileExtensions]::CreateEntryFromFile($zip, $entries[$name], $name, 'Optimal') } }
  finally { $zip.Dispose() }
}

$made = @()
foreach ($slug in 'centerpiece-skin-skill', 'xeneon-plugin-skill') {
  $src = Join-Path $here $slug
  $bundle = @{ 'manifest.json' = "$src\manifest.json"; 'server/index.js' = "$src\server\index.js"; 'icon.png' = "$src\icon.png"; 'README.md' = "$src\README.md" }
  $one = @{}
  Get-ChildItem "$src\skills\$slug" -File | ForEach-Object {
    $bundle["skills/$slug/" + $_.Name] = $_.FullName
    $one["$slug/" + $_.Name] = $_.FullName
  }
  New-Zip (Join-Path $here "$slug.zip") $one
  New-Zip (Join-Path $here "$slug.mcpb") $bundle
  $made += "$slug.mcpb", "$slug.zip"
}
Write-Output ("Packed in $here" + ': ' + ($made -join ', '))
