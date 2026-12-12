# Stops and removes the current-user Scheduled Task. It keeps notes, chats, RAG data and Node for a later reinstall.
$ErrorActionPreference = 'Stop'
$taskName = 'Logseq AI Bridge'

try { Stop-ScheduledTask -TaskName $taskName -ErrorAction SilentlyContinue } catch {}
try { Unregister-ScheduledTask -TaskName $taskName -Confirm:$false -ErrorAction SilentlyContinue } catch {}
Write-Host 'Removed the Logseq AI Bridge sign-in task. Local data and the downloaded Node runtime were kept.'
