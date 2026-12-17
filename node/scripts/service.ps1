# Keeps a Qudit node running on this machine: restarts it whenever it exits.
# Started at logon by the scheduled task that scripts/install-service.ps1 creates.
#   powershell -NoProfile -ExecutionPolicy Bypass -File scripts\service.ps1 -Network mainnet
param(
  [ValidateSet("mainnet", "testnet")][string]$Network = "mainnet",
  [string]$EntropySource = "ibm-xeb,ibm",
  [string]$NodeName = "qudit-genesis",
  [int]$HeartbeatMinutes = 120
)

$ErrorActionPreference = "Continue"
$root = Split-Path -Parent $PSScriptRoot
$logDir = Join-Path $root "data\logs"
New-Item -ItemType Directory -Force $logDir | Out-Null
$log = Join-Path $logDir "$Network.log"
$node = (Get-Command node.exe).Source

$env:NETWORK = $Network
$env:ENTROPY_SOURCE = $EntropySource
$env:NODE_NAME = $NodeName
$env:HEARTBEAT_MINUTES = "$HeartbeatMinutes"

function Write-Log([string]$line) {
  [IO.File]::AppendAllText($log, "[$(Get-Date -Format s)] [service] $line`r`n")
}

Set-Location $root
$delay = 10
while ($true) {
  if ((Test-Path $log) -and (Get-Item $log).Length -gt 10MB) { Move-Item -Force $log "$log.old" }
  Write-Log "starting node ($Network, $EntropySource)"
  $started = Get-Date
  # cmd's redirection keeps the log UTF-8 (PowerShell 5.1 would write UTF-16).
  cmd.exe /c "`"$node`" --env-file=.env --experimental-strip-types src/index.ts >> `"$log`" 2>&1"
  $code = $LASTEXITCODE
  # Back off when the node keeps crashing right after start; reset once it has run for a while.
  if (((Get-Date) - $started).TotalMinutes -gt 10) { $delay = 10 } else { $delay = [Math]::Min($delay * 2, 600) }
  Write-Log "node exited with code $code, restarting in $delay s"
  Start-Sleep -Seconds $delay
}
