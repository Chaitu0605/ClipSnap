$ErrorActionPreference = 'Stop'
$BackendDir = $PSScriptRoot
$LogDir = Join-Path $BackendDir 'logs'
$StopFlag = Join-Path $LogDir 'stop.flag'
$SupervisorPy = Join-Path $BackendDir 'supervisor.py'
$HealthUrl = 'http://127.0.0.1:8766/health'
$TaskName = 'ClipSnap Backend'

if (-not (Test-Path $LogDir)) { New-Item -ItemType Directory -Path $LogDir -Force | Out-Null }

function Test-Health {
    try {
        $r = Invoke-RestMethod -Uri $HealthUrl -Method Get -TimeoutSec 2
        return ($null -ne $r -and $r.status -eq 'ok')
    } catch { return $false }
}

if (Test-Health) {
    Write-Output 'ClipSnap backend is already running on http://127.0.0.1:8766'
    exit 0
}
if (Test-Path $StopFlag) { Remove-Item $StopFlag -Force -ErrorAction SilentlyContinue }

if (Get-ScheduledTask -TaskName $TaskName -ErrorAction SilentlyContinue) {
    Start-ScheduledTask -TaskName $TaskName
} else {
    $py = (& py -3 -c "import sys; print(sys.executable)" 2>$null | Select-Object -First 1).Trim()
    $pw = $py -replace 'python\.exe$', 'pythonw.exe'
    $exe = if (Test-Path $pw) { $pw } else { $py }
    Start-Process -FilePath $exe -ArgumentList "`"$SupervisorPy`"" -WorkingDirectory $BackendDir -WindowStyle Hidden | Out-Null
}

for ($i = 0; $i -lt 24; $i++) {
    Start-Sleep -Milliseconds 500
    if (Test-Health) {
        Write-Output 'ClipSnap backend started silently -> http://127.0.0.1:8766/health'
        exit 0
    }
}
Write-Output 'ClipSnap backend did not become healthy within 12s; check backend\logs\clipsnap.log.'
exit 1
