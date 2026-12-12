# Installs a user-only Node runtime when needed, then starts the Bridge through a current-user Scheduled Task.
$ErrorActionPreference = 'Stop'
$minimumNodeMajor = 26
$taskName = 'Logseq AI Bridge'

function Get-NodeMajor([string]$NodePath) {
  if (-not (Test-Path -LiteralPath $NodePath)) { return $null }
  try {
    $value = & $NodePath -p 'process.versions.node.split(".")[0]' 2>$null
    if ($LASTEXITCODE -ne 0) { return $null }
    return [int]$value
  } catch { return $null }
}

function Find-BridgeScript {
  $pluginRoot = Split-Path -Parent $PSScriptRoot
  $candidates = @(
    (Join-Path $pluginRoot 'bridge\bin\logseq-ai-bridge.ts'),
    (Join-Path (Split-Path -Parent $pluginRoot) 'bridge\bin\logseq-ai-bridge.ts')
  )
  foreach ($candidate in $candidates) {
    if (Test-Path -LiteralPath $candidate -PathType Leaf) { return (Resolve-Path -LiteralPath $candidate).Path }
  }
  throw 'Logseq AI Bridge was not found next to this installer. Reinstall the complete Logseq AI plugin package, then run this command again.'
}

function Find-SupportedNode {
  $command = Get-Command node -ErrorAction SilentlyContinue
  if ($command) {
    $candidate = $command.Source
    $major = Get-NodeMajor $candidate
    if ($major -ge $minimumNodeMajor) { return $candidate }
  }
  $nodeRoot = Join-Path $env:LOCALAPPDATA 'LogseqAI\node'
  if (Test-Path -LiteralPath $nodeRoot) {
    foreach ($candidate in Get-ChildItem -LiteralPath $nodeRoot -Filter node.exe -Recurse -ErrorAction SilentlyContinue) {
      $major = Get-NodeMajor $candidate.FullName
      if ($major -ge $minimumNodeMajor) { return $candidate.FullName }
    }
  }
  return $null
}

function Install-OfficialNode {
  $architecture = if ($env:PROCESSOR_ARCHITECTURE -eq 'ARM64') { 'win-arm64' } else { 'win-x64' }
  $base = 'https://nodejs.org/dist/latest-v26.x'
  $temp = Join-Path ([System.IO.Path]::GetTempPath()) ("logseq-ai-node-" + [guid]::NewGuid())
  New-Item -ItemType Directory -Path $temp -Force | Out-Null
  try {
    $manifestPath = Join-Path $temp 'SHASUMS256.txt'
    Invoke-WebRequest -Uri "$base/SHASUMS256.txt" -OutFile $manifestPath
    $entry = Get-Content -LiteralPath $manifestPath | Where-Object { $_ -match "\s(node-v[\d.]+-$architecture\.zip)$" } | Select-Object -First 1
    if (-not $entry) { throw "nodejs.org did not list a $architecture archive." }
    $parts = $entry -split '\s+'
    $expectedHash = $parts[0].ToLowerInvariant()
    $archive = $parts[-1]
    $archivePath = Join-Path $temp $archive
    Write-Host "Downloading the official Node $minimumNodeMajor.x runtime for $architecture…"
    Invoke-WebRequest -Uri "$base/$archive" -OutFile $archivePath
    $actualHash = (Get-FileHash -LiteralPath $archivePath -Algorithm SHA256).Hash.ToLowerInvariant()
    if ($actualHash -ne $expectedHash) { throw 'The Node download checksum did not match nodejs.org. Nothing was installed.' }
    $nodeRoot = Join-Path $env:LOCALAPPDATA 'LogseqAI\node'
    $archiveStem = [System.IO.Path]::GetFileNameWithoutExtension($archive)
    $target = Join-Path $nodeRoot $archiveStem
    if (-not (Test-Path -LiteralPath $target)) {
      New-Item -ItemType Directory -Path $nodeRoot -Force | Out-Null
      Expand-Archive -LiteralPath $archivePath -DestinationPath $temp -Force
      Move-Item -LiteralPath (Join-Path $temp $archiveStem) -Destination $target
    }
    $node = Join-Path $target 'node.exe'
    if ((Get-NodeMajor $node) -lt $minimumNodeMajor) { throw "Installed Node does not meet the required $minimumNodeMajor+ version." }
    Write-Host "Installed Node at $node"
    return $node
  } finally {
    Remove-Item -LiteralPath $temp -Recurse -Force -ErrorAction SilentlyContinue
  }
}

$bridgeScript = Find-BridgeScript
$nodeExe = Find-SupportedNode
if (-not $nodeExe) { $nodeExe = Install-OfficialNode }
Write-Host "Using Node $(& $nodeExe --version) at $nodeExe"

try { Stop-ScheduledTask -TaskName $taskName -ErrorAction SilentlyContinue } catch {}
$action = New-ScheduledTaskAction -Execute $nodeExe -Argument ('"{0}" start' -f $bridgeScript) -WorkingDirectory (Split-Path -Parent (Split-Path -Parent $bridgeScript))
$trigger = New-ScheduledTaskTrigger -AtLogOn
Register-ScheduledTask -TaskName $taskName -Action $action -Trigger $trigger -Description 'Starts the local Logseq AI Bridge at sign-in.' -Force | Out-Null
Start-ScheduledTask -TaskName $taskName

Write-Host 'Logseq AI Bridge is enabled at sign-in and was started now.'
Write-Host ''
Write-Host 'Paste this token into the plugin’s Bridge token setting if it is empty:'
& $nodeExe $bridgeScript token
