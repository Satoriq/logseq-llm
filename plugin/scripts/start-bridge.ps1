# Only use an existing runtime. Registration at sign-in is a separate action.
$ErrorActionPreference = 'Stop'
. (Join-Path $PSScriptRoot 'lib.ps1')
$runtime = Find-Runtime
if (-not $runtime) { throw 'No compatible Logseq or Node runtime found.' }
$entry = Find-BridgeScript
$env:ELECTRON_RUN_AS_NODE = '1'
Start-Process -FilePath $runtime -ArgumentList ('"' + $entry + '" start') -WindowStyle Hidden -WorkingDirectory $PSScriptRoot
