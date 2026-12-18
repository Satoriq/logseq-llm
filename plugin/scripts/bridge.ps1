# Runs any Bridge command with the same runtime the setup uses, so no separate Node is needed.
#
# Usage: powershell -ExecutionPolicy Bypass -File bridge.ps1 doctor | token | start | ...
# ASCII only: Windows PowerShell 5.1 reads other characters in this file wrongly.
$ErrorActionPreference = 'Stop'
. (Join-Path $PSScriptRoot 'lib.ps1')

$runtime = Find-Runtime
if (-not $runtime) { throw 'Found neither Logseq nor Node 24 or newer.' }
$env:ELECTRON_RUN_AS_NODE = '1'
# The pipe makes PowerShell wait for Logseq.exe and show its output.
& $runtime (Find-BridgeScript) @args 2>&1 | ForEach-Object { "$_" }
exit $LASTEXITCODE
