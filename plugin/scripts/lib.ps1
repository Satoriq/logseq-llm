# Shared by the Windows scripts. ASCII only: Windows PowerShell 5.1 reads other characters wrongly.
# It prefers cmdlets to .NET calls, which some managed computers block.

$minimumNodeMajor = 24
$downloadNodeMajor = 26
$bridgeTimeoutSeconds = 120
$startupFile = Join-Path $env:APPDATA 'Microsoft\Windows\Start Menu\Programs\Startup\logseq-ai-bridge.cmd'
$nodeRoot = Join-Path $env:LOCALAPPDATA 'LogseqAI\node'

function Find-BridgeScript {
  $pluginRoot = Split-Path -Parent $PSScriptRoot
  # A release has the Bridge inside the plugin; a checked-out repository has it beside the plugin.
  foreach ($root in @($pluginRoot, (Split-Path -Parent $pluginRoot))) {
    $candidate = Join-Path $root 'bridge\bin\logseq-ai-bridge.ts'
    if (Test-Path -LiteralPath $candidate -PathType Leaf) { return $candidate }
  }
  throw 'Logseq AI Bridge was not found next to this script. Reinstall the Logseq AI plugin, then try again.'
}

# Logseq.exe is a windowed program: PowerShell would not wait for it or see its output, so both go through files.
# Without ELECTRON_RUN_AS_NODE it would open Logseq; a real Node ignores the variable.
function Start-Runtime([string]$Runtime, [string]$ArgumentLine, [int]$TimeoutSeconds) {
  $name = 'logseq-ai-' + (Get-Random)
  $outFile = Join-Path $env:TEMP "$name.out.txt"
  $errorFile = Join-Path $env:TEMP "$name.err.txt"
  $previous = $env:ELECTRON_RUN_AS_NODE
  $process = $null
  try {
    $env:ELECTRON_RUN_AS_NODE = '1'
    $process = Start-Process -FilePath $Runtime -ArgumentList $ArgumentLine -NoNewWindow -PassThru -RedirectStandardOutput $outFile -RedirectStandardError $errorFile
    # Reading the handle now keeps the exit code readable later.
    $null = $process.Handle
    Wait-Process -InputObject $process -Timeout $TimeoutSeconds -ErrorAction Stop
    $lines = @(Get-Content -LiteralPath $outFile, $errorFile -Encoding UTF8 -ErrorAction SilentlyContinue)
    return @{ ExitCode = $process.ExitCode; Lines = $lines }
  } finally {
    $env:ELECTRON_RUN_AS_NODE = $previous
    if ($process -and -not $process.HasExited) { Stop-Process -InputObject $process -Force -ErrorAction SilentlyContinue }
    Remove-Item -LiteralPath $outFile, $errorFile -Force -ErrorAction SilentlyContinue
  }
}

function Test-Runtime([string]$Runtime) {
  if (-not $Runtime -or -not (Test-Path -LiteralPath $Runtime -PathType Leaf)) { return $false }
  try {
    $answer = Start-Runtime -Runtime $Runtime -ArgumentLine '-p process.versions.node' -TimeoutSeconds 20
    $version = @($answer.Lines)[0]
    return ($version -match '^(\d+)\.') -and ([int]$Matches[1] -ge $minimumNodeMajor)
  } catch { return $false }
}

# The running Logseq comes first: it can be installed or unpacked anywhere.
function Find-Runtime {
  $candidates = @()
  $candidates += @(Get-Process -Name 'Logseq' -ErrorAction SilentlyContinue | ForEach-Object { $_.Path } | Select-Object -Unique)
  $candidates += Join-Path $env:LOCALAPPDATA 'Programs\Logseq\Logseq.exe'
  foreach ($folder in @($env:ProgramFiles, ${env:ProgramFiles(x86)})) {
    if ($folder) { $candidates += Join-Path $folder 'Logseq\Logseq.exe' }
  }
  $candidates += @(Get-Command 'node.exe' -All -ErrorAction SilentlyContinue | ForEach-Object { $_.Source })
  $candidates += @(Get-ChildItem -LiteralPath $nodeRoot -Filter 'node.exe' -Recurse -ErrorAction SilentlyContinue | ForEach-Object { $_.FullName })
  foreach ($candidate in $candidates) {
    if (Test-Runtime $candidate) { return $candidate }
  }
  return $null
}

# Prints what the Bridge says and returns its exit code.
function Invoke-Bridge([string]$Runtime, [string]$Script, [string]$Arguments) {
  $answer = Start-Runtime -Runtime $Runtime -ArgumentLine ('"{0}" {1}' -f $Script, $Arguments) -TimeoutSeconds $bridgeTimeoutSeconds
  foreach ($line in $answer.Lines) { Write-Host $line }
  return $answer.ExitCode
}

function Install-OfficialNode {
  $architecture = if ($env:PROCESSOR_ARCHITECTURE -eq 'ARM64') { 'win-arm64' } else { 'win-x64' }
  $base = "https://nodejs.org/dist/latest-v$downloadNodeMajor.x"
  $temp = Join-Path $env:TEMP ('logseq-ai-node-' + (Get-Random))
  New-Item -ItemType Directory -Path $temp -Force | Out-Null
  # Older Windows 10 does not offer TLS 1.2 by itself.
  try { [Net.ServicePointManager]::SecurityProtocol = [Net.ServicePointManager]::SecurityProtocol -bor [Net.SecurityProtocolType]::Tls12 } catch {}
  try {
    $manifestPath = Join-Path $temp 'SHASUMS256.txt'
    Invoke-WebRequest -UseBasicParsing -Uri "$base/SHASUMS256.txt" -OutFile $manifestPath
    $entry = Get-Content -LiteralPath $manifestPath | Where-Object { $_ -match "\s(node-v[\d.]+-$architecture\.zip)$" } | Select-Object -First 1
    if (-not $entry) { throw "nodejs.org did not list a $architecture archive." }
    $expectedHash, $archive = $entry -split '\s+'
    $archivePath = Join-Path $temp $archive
    Write-Host "Downloading the official Node $downloadNodeMajor for $architecture..."
    Invoke-WebRequest -UseBasicParsing -Uri "$base/$archive" -OutFile $archivePath
    $actualHash = (Get-FileHash -LiteralPath $archivePath -Algorithm SHA256).Hash
    if ($actualHash -ne $expectedHash) { throw 'The Node download checksum did not match nodejs.org. Nothing was installed.' }
    $folder = $archive -replace '\.zip$', ''
    $target = Join-Path $nodeRoot $folder
    if (-not (Test-Path -LiteralPath $target)) {
      New-Item -ItemType Directory -Path $nodeRoot -Force | Out-Null
      Expand-Archive -LiteralPath $archivePath -DestinationPath $temp -Force
      Move-Item -LiteralPath (Join-Path $temp $folder) -Destination $target
    }
    $node = Join-Path $target 'node.exe'
    if (-not (Test-Runtime $node)) { throw "The downloaded Node does not run here. Install Node $minimumNodeMajor or newer from nodejs.org, then run this command again." }
    return $node
  } finally {
    Remove-Item -LiteralPath $temp -Recurse -Force -ErrorAction SilentlyContinue
  }
}
