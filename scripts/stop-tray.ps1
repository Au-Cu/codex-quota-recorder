param(
    [string]$DataDir = $(if ($env:LOCALAPPDATA) {
        Join-Path $env:LOCALAPPDATA "CodexQuotaRecorder"
    } else {
        Join-Path ([Environment]::GetFolderPath("UserProfile")) ".codex-quota-recorder"
    })
)

$ErrorActionPreference = "Stop"
$pidFile = Join-Path $DataDir "quota-tray.pid"

if (-not (Test-Path -LiteralPath $pidFile)) {
    Write-Host "The Codex quota tray does not appear to be running."
    exit 0
}

$trayPidText = (Get-Content -Raw -LiteralPath $pidFile).Trim()
$trayPid = 0
if (-not [int]::TryParse($trayPidText, [ref]$trayPid)) {
    throw "Invalid tray PID file. No process was stopped: $pidFile"
}

$processInfo = Get-CimInstance Win32_Process -Filter "ProcessId = $trayPid"
if (-not $processInfo) {
    Remove-Item -LiteralPath $pidFile -Force
    Write-Host "The tray process had already exited; the stale PID file was removed."
    exit 0
}

if (
    $processInfo.Name -notlike "powershell*" -or
    $processInfo.CommandLine -notmatch "tray[\\/]+quota-tray\.ps1"
) {
    throw "PID $trayPid is not the Codex quota tray. Nothing was stopped."
}

Stop-Process -Id $trayPid
for ($attempt = 0; $attempt -lt 40; $attempt += 1) {
    Start-Sleep -Milliseconds 100
    if (-not (Get-Process -Id $trayPid -ErrorAction SilentlyContinue)) {
        if (Test-Path -LiteralPath $pidFile) {
            Remove-Item -LiteralPath $pidFile -Force
        }
        Write-Host "Codex quota tray stopped. The background recorder is unchanged."
        exit 0
    }
}

throw "The tray process did not exit."
