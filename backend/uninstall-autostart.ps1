param([switch]$StopNow = $false)
$ErrorActionPreference = 'SilentlyContinue'
$TaskName = 'ClipSnap Backend'
if (Get-ScheduledTask -TaskName $TaskName -ErrorAction SilentlyContinue) {
    Unregister-ScheduledTask -TaskName $TaskName -Confirm:$false
    Write-Output "Unregistered '$TaskName'."
} else {
    Write-Output "'$TaskName' was not registered."
}
if ($StopNow) { & (Join-Path $PSScriptRoot 'stop-backend.ps1') }
