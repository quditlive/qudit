# Registers scheduled tasks that start the Qudit node (mainnet and testnet) at logon, hidden,
# and keeps the machine awake while plugged in. Run once:
#   powershell -NoProfile -ExecutionPolicy Bypass -File scripts\install-service.ps1
# Remove with: schtasks /Delete /TN QuditNode-mainnet /F  (and QuditNode-testnet)
$service = Join-Path $PSScriptRoot "service.ps1"
$nets = @{
  "mainnet" = "-Network mainnet -EntropySource ibm-xeb,ibm -HeartbeatMinutes 120"
  "testnet" = "-Network testnet -EntropySource ibm-xeb,ibm,cisco -HeartbeatMinutes 60"
}
foreach ($n in $nets.Keys) {
  $action = New-ScheduledTaskAction -Execute "powershell.exe" `
    -Argument "-NoProfile -WindowStyle Hidden -ExecutionPolicy Bypass -File `"$service`" $($nets[$n])"
  $trigger = New-ScheduledTaskTrigger -AtLogOn -User $env:USERNAME
  $settings = New-ScheduledTaskSettingsSet -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries `
    -ExecutionTimeLimit ([TimeSpan]::Zero) -RestartCount 999 -RestartInterval (New-TimeSpan -Minutes 1) -StartWhenAvailable
  Register-ScheduledTask -TaskName "QuditNode-$n" -Action $action -Trigger $trigger -Settings $settings -Force | Out-Null
  Write-Output "registered QuditNode-$n"
}
# Never sleep or hibernate on AC power; the screen may still turn off.
powercfg /change standby-timeout-ac 0
powercfg /change hibernate-timeout-ac 0
Write-Output "sleep on AC disabled"
