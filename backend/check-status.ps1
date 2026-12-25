$ErrorActionPreference = 'SilentlyContinue'
Write-Output '=== ClipSnap Backend Status (Port 8766) ==='
$task = Get-ScheduledTask -TaskName 'ClipSnap Backend'
Write-Output "Scheduled task : $(if ($task) { "$($task.State) (Delay=$(($task.Triggers | Select-Object -First 1).Delay))" } else { 'NOT REGISTERED' })"
$conns = Get-NetTCPConnection -LocalPort 8766 -State Listen
Write-Output "Port 8766      : $(if ($conns) { "LISTENING on $($conns[0].LocalAddress):8766 (PID $($conns[0].OwningProcess))" } else { 'NOT LISTENING' })"
try {
    $h = Invoke-RestMethod -Uri 'http://127.0.0.1:8766/health' -Method Get -TimeoutSec 3
    Write-Output "Health         : OK (version=$($h.version), ffmpeg_available=$($h.ffmpeg_available), active_jobs=$($h.active_jobs))"
} catch {
    Write-Output 'Health         : UNREACHABLE'
}
