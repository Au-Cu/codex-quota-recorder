param()

$ErrorActionPreference = "Stop"
$recorderTaskName = "Codex Quota Recorder"
$trayTaskName = "Codex Quota Tray"
$dashboardUrl = "http://127.0.0.1:47831"
$stopTrayScript = Join-Path $PSScriptRoot "stop-tray.ps1"

if (Test-Path -LiteralPath $stopTrayScript) {
    & powershell.exe `
        -NoProfile `
        -ExecutionPolicy Bypass `
        -File $stopTrayScript
    if ($LASTEXITCODE -ne 0) {
        throw "Unable to stop the tray safely, so its task was left installed."
    }
}

$trayTask = Get-ScheduledTask `
    -TaskName $trayTaskName `
    -ErrorAction SilentlyContinue
if ($trayTask) {
    Stop-ScheduledTask -TaskName $trayTaskName -ErrorAction SilentlyContinue
    Unregister-ScheduledTask `
        -TaskName $trayTaskName `
        -Confirm:$false
    Write-Host "Tray task removed: $trayTaskName"
}
else {
    Write-Host "No tray task was found."
}

try {
    $null = Invoke-RestMethod -Method Post -Uri "$dashboardUrl/api/shutdown" -TimeoutSec 2
    for ($attempt = 0; $attempt -lt 40; $attempt += 1) {
        Start-Sleep -Milliseconds 250
        try {
            $null = Invoke-RestMethod -Uri "$dashboardUrl/healthz" -TimeoutSec 1
        }
        catch {
            break
        }
    }
}
catch {
    # The recorder may already be stopped.
}

$task = Get-ScheduledTask `
    -TaskName $recorderTaskName `
    -ErrorAction SilentlyContinue
if ($task) {
    Stop-ScheduledTask `
        -TaskName $recorderTaskName `
        -ErrorAction SilentlyContinue
    Unregister-ScheduledTask `
        -TaskName $recorderTaskName `
        -Confirm:$false
    Write-Host "Background task removed: $recorderTaskName"
}
else {
    Write-Host "No background task was found."
}

$startupDirectory = [Environment]::GetFolderPath("Startup")
$legacyShortcut = Join-Path $startupDirectory "Codex Quota Recorder.lnk"
if (Test-Path -LiteralPath $legacyShortcut) {
    Remove-Item -LiteralPath $legacyShortcut -Force
    Write-Host "Legacy startup shortcut removed."
}

Write-Host "Historical quota records were preserved."
