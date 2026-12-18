# What the panel's buttons on Windows run, through logseq-ai-setup.cmd and logseq-ai-uninstall.cmd: the same
# scripts as the copyable commands, without a window. Nothing here prints or logs the Bridge token.
# ASCII only: Windows PowerShell 5.1 reads other characters in this file wrongly.
param([Parameter(Mandatory = $true)][ValidateSet('install', 'uninstall')][string]$Action)

$ErrorActionPreference = 'Stop'
$logFolder = Join-Path $env:LOCALAPPDATA 'LogseqAI'
$logFile = Join-Path $logFolder 'setup.log'
# The panel reads this one word to follow the progress: started, ok or failed.
$resultFile = Join-Path (Split-Path -Parent $PSScriptRoot) 'bridge\setup-result.txt'

function Write-Result([string]$Word) {
  Set-Content -LiteralPath $resultFile -Value $Word -Encoding ASCII
}

function Show-Failure([string]$Reason) {
  try {
    Add-Type -AssemblyName System.Windows.Forms
    $text = "$Reason`r`n`r`nFull log: $logFile"
    $null = [System.Windows.Forms.MessageBox]::Show($text, "Logseq AI: could not $Action the Bridge")
  } catch {
    # The panel shows the failure too.
  }
}

try {
  Write-Result 'started'
  New-Item -ItemType Directory -Path $logFolder -Force | Out-Null
  if ($Action -eq 'install') {
    & (Join-Path $PSScriptRoot 'install-windows.ps1') -NoToken -NoDownload *> $logFile
  } else {
    & (Join-Path $PSScriptRoot 'uninstall-windows.ps1') *> $logFile
  }
  Write-Result 'ok'
} catch {
  $reason = "$_"
  Write-Result 'failed'
  try { Add-Content -LiteralPath $logFile -Value $reason -Encoding Unicode } catch {}
  Show-Failure $reason
}
