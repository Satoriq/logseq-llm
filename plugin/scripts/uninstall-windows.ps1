# Stops the Bridge and removes it from sign-in. It keeps notes, chats, RAG data and a downloaded Node.
# ASCII only: Windows PowerShell 5.1 reads other characters in this file wrongly.
$ErrorActionPreference = 'Stop'
. (Join-Path $PSScriptRoot 'lib.ps1')

# The Bridge itself knows best how to stop. Without a Node for it, removing the file is still enough.
try {
  $runtime = Find-Runtime
  if ($runtime) { $null = Invoke-Bridge -Runtime $runtime -Script (Find-BridgeScript) -Arguments 'agent uninstall' }
} catch {
  Write-Host "The running Bridge could not be stopped; it ends when you sign out. ($_)"
}
if (Test-Path -LiteralPath $startupFile) { Remove-Item -LiteralPath $startupFile -Force }

# Left by plugin versions before 0.1.123.
try { Unregister-ScheduledTask -TaskName 'Logseq AI Bridge' -Confirm:$false -ErrorAction SilentlyContinue } catch {}
Write-Host 'Removed the Logseq AI Bridge from sign-in. Local data was kept.'
