$ErrorActionPreference = 'SilentlyContinue'
$LogDir = Join-Path $PSScriptRoot 'logs'
if (-not (Test-Path $LogDir)) { New-Item -ItemType Directory -Path $LogDir -Force | Out-Null }
Set-Content -Path (Join-Path $LogDir 'stop.flag') -Value (Get-Date).ToString('o') -Encoding ASCII -Force
if ((Get-ScheduledTask -TaskName 'ClipSnap Backend' -ErrorAction SilentlyContinue).State -eq 'Running') {
    Stop-ScheduledTask -TaskName 'ClipSnap Backend'
}
foreach ($pFile in @('supervisor.pid', 'backend.pid')) {
    $full = Join-Path $LogDir $pFile
    if (Test-Path $full) {
        $savedPid = [int](Get-Content $full -Raw).Trim()
        if ($savedPid -gt 0) { Stop-Process -Id $savedPid -Force }
        Remove-Item $full -Force
    }
}
foreach ($conn in (Get-NetTCPConnection -LocalPort 8766 -State Listen -ErrorAction SilentlyContinue)) {
    $p = Get-CimInstance Win32_Process -Filter "ProcessId = $($conn.OwningProcess)"
    if ($p -and $p.CommandLine -match 'uvicorn' -and $p.CommandLine -match 'main:app') {
        Stop-Process -Id $conn.OwningProcess -Force
    }
}
Start-Sleep -Milliseconds 400
Write-Output 'ClipSnap backend stop completed.'
