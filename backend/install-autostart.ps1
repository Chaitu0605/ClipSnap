param([switch]$StartNow = $true)
$ErrorActionPreference = 'Stop'
$BackendDir = $PSScriptRoot
$TaskName = 'ClipSnap Backend'
$SupervisorPy = Join-Path $BackendDir 'supervisor.py'
$StartScript = Join-Path $BackendDir 'start-backend.ps1'

function Resolve-Pythonw {
    foreach ($c in @("$BackendDir\.venv\Scripts\pythonw.exe", "$BackendDir\venv\Scripts\pythonw.exe")) {
        if (Test-Path $c) { return $c }
    }
    $py = (& py -3 -c "import sys; print(sys.executable)" 2>$null | Select-Object -First 1).Trim()
    $pw = $py -replace 'python\.exe$', 'pythonw.exe'
    if (Test-Path $pw) { return $pw }
    return $py
}

$exe = Resolve-Pythonw
$action = New-ScheduledTaskAction -Execute $exe -Argument "`"$SupervisorPy`"" -WorkingDirectory $BackendDir
$user = [System.Security.Principal.WindowsIdentity]::GetCurrent().Name
$trigger = New-ScheduledTaskTrigger -AtLogOn -User $user
$trigger.Delay = 'PT10S'
$principal = New-ScheduledTaskPrincipal -UserId $user -LogonType Interactive -RunLevel Limited
$settings = New-ScheduledTaskSettingsSet -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -StartWhenAvailable -MultipleInstances IgnoreNew -ExecutionTimeLimit ([TimeSpan]::Zero) -RestartCount 3 -RestartInterval (New-TimeSpan -Minutes 1)

if (Get-ScheduledTask -TaskName $TaskName -ErrorAction SilentlyContinue) {
    Unregister-ScheduledTask -TaskName $TaskName -Confirm:$false
}
Register-ScheduledTask -TaskName $TaskName -Description 'Silently runs ClipSnap FastAPI + FFmpeg backend on 127.0.0.1:8766.' -Action $action -Trigger $trigger -Principal $principal -Settings $settings | Out-Null
Write-Output "Registered '$TaskName' (RunLevel=Limited, Delay=PT10S, Port=8766)."
if ($StartNow) { & $StartScript }
