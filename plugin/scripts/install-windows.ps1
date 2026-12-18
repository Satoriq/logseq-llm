# Starts the Bridge now and at every sign-in, through your own Startup folder. No administrator needed.
#
# Runs it on Logseq's built-in Node. Without that: an installed Node, else the official one from nodejs.org.
# ASCII only: Windows PowerShell 5.1 reads other characters in this file wrongly.
param(
  # Don't print the Bridge token (the panel's setup logs the output and pairs by itself).
  [switch]$NoToken,
  # Fail instead of downloading Node.
  [switch]$NoDownload
)

$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
. (Join-Path $PSScriptRoot 'lib.ps1')

$bridgeScript = Find-BridgeScript
$runtime = Find-Runtime
if (-not $runtime) {
  if ($NoDownload) { throw "Logseq's program was not found. Open Logseq, or copy the setup command from the panel: it can download Node." }
  $runtime = Install-OfficialNode
}
Write-Host "Using $runtime"

Write-Host 'Installing or repairing the Logseq AI Bridge...'
$exitCode = Invoke-Bridge -Runtime $runtime -Script $bridgeScript -Arguments 'agent install'
if ($exitCode -ne 0) { throw 'The Bridge could not be started. The lines above say why.' }

if (-not $NoToken) {
  Write-Host ''
  Write-Host 'The Logseq AI panel connects by itself within a few seconds. If it does not, paste this token into the Bridge token setting of the plugin:'
  Invoke-Bridge -Runtime $runtime -Script $bridgeScript -Arguments 'token' | Out-Null
}
