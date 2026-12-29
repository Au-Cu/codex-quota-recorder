param(
    [string]$DataDir = $(if ($env:LOCALAPPDATA) {
        Join-Path $env:LOCALAPPDATA "CodexQuotaRecorder"
    } else {
        Join-Path ([Environment]::GetFolderPath("UserProfile")) ".codex-quota-recorder"
    })
)

$ErrorActionPreference = "Stop"
$pidFile = Join-Path $DataDir "quota-recorder.pid"
$dashboardUrl = "http://127.0.0.1:47831"

if (-not (Test-Path -LiteralPath $pidFile)) {
    Write-Host "The recorder does not appear to be running."
    exit 0
}

$recorderPidText = (Get-Content -Raw -LiteralPath $pidFile).Trim()
$recorderPid = 0
if (-not [int]::TryParse($recorderPidText, [ref]$recorderPid)) {
    throw "Invalid PID file. No process was stopped: $pidFile"
}

$processInfo = Get-CimInstance Win32_Process -Filter "ProcessId = $recorderPid"
if (-not $processInfo) {
    Remove-Item -LiteralPath $pidFile -Force
    Write-Host "The process had already exited; the stale PID file was removed."
    exit 0
}

if ($processInfo.Name -notlike "node*" -or $processInfo.CommandLine -notmatch "src[\\/]+app\.js") {
    throw "PID $recorderPid is not the Codex quota recorder. Nothing was stopped."
}

try {
    $null = Invoke-RestMethod -Method Post -Uri "$dashboardUrl/api/shutdown" -TimeoutSec 2
}
catch {
    throw "The recorder did not accept graceful shutdown, so it was left running to protect the final quota sample."
}

for ($attempt = 0; $attempt -lt 60; $attempt += 1) {
    Start-Sleep -Milliseconds 250
    if (-not (Get-Process -Id $recorderPid -ErrorAction SilentlyContinue)) {
        Write-Host "Recorder stopped after saving a final quota sample. Historical records were not deleted."
        exit 0
    }
}

throw "The recorder did not exit after its final-sample request. It was left running."
