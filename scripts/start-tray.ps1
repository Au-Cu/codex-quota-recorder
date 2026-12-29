param(
    [switch]$OpenCard
)

$ErrorActionPreference = "Stop"
$projectRoot = Split-Path -Parent $PSScriptRoot
$trayScript = Join-Path $projectRoot "tray\quota-tray.ps1"
$taskName = "Codex Quota Tray"
$pidFile = if ($env:LOCALAPPDATA) {
    Join-Path $env:LOCALAPPDATA "CodexQuotaRecorder\quota-tray.pid"
} else {
    Join-Path (
        [Environment]::GetFolderPath("UserProfile")
    ) ".codex-quota-recorder\quota-tray.pid"
}
$trayStateFile = Join-Path (Split-Path -Parent $pidFile) "tray-state.json"

function Get-ActiveShortcut {
    try {
        if (-not (Test-Path -LiteralPath $trayStateFile)) {
            return $null
        }
        return (
            Get-Content `
                -Raw `
                -Encoding UTF8 `
                -LiteralPath $trayStateFile |
                ConvertFrom-Json
        ).activeShortcut
    } catch {
        return $null
    }
}

if (-not (Test-Path -LiteralPath $trayScript)) {
    throw "Tray script not found: $trayScript"
}

if (Test-Path -LiteralPath $pidFile) {
    $trayPid = 0
    $pidText = (Get-Content -Raw -LiteralPath $pidFile).Trim()
    if ([int]::TryParse($pidText, [ref]$trayPid)) {
        $processInfo = Get-CimInstance `
            Win32_Process `
            -Filter "ProcessId = $trayPid" `
            -ErrorAction SilentlyContinue
        if (
            $processInfo -and
            $processInfo.Name -like "powershell*" -and
            $processInfo.CommandLine -match "tray[\\/]+quota-tray\.ps1"
        ) {
            $shortcut = Get-ActiveShortcut
            if ([string]::IsNullOrWhiteSpace([string]$shortcut)) {
                Write-Host "The tray is already running. Click its notification-area icon."
            } else {
                Write-Host "The tray is already running. Press $shortcut to show or hide it."
            }
            exit 0
        }
    }
}

$task = Get-ScheduledTask -TaskName $taskName -ErrorAction SilentlyContinue
if ($task -and -not $OpenCard) {
    Start-ScheduledTask -TaskName $taskName
} else {
    $arguments = @(
        "-NoProfile",
        "-ExecutionPolicy", "Bypass",
        "-WindowStyle", "Hidden",
        "-STA",
        "-File", "`"$trayScript`""
    )
    if ($OpenCard) {
        $arguments += "-OpenCard"
    }
    Start-Process `
        -FilePath "powershell.exe" `
        -ArgumentList $arguments `
        -WorkingDirectory $projectRoot `
        -WindowStyle Hidden
}

for ($attempt = 0; $attempt -lt 50; $attempt += 1) {
    Start-Sleep -Milliseconds 200
    if (Test-Path -LiteralPath $pidFile) {
        $shortcut = Get-ActiveShortcut
        if ([string]::IsNullOrWhiteSpace([string]$shortcut)) {
            Write-Host "Codex quota tray started. Click its notification-area icon."
        } else {
            Write-Host "Codex quota tray started. Press $shortcut to show or hide it."
        }
        exit 0
    }
}

throw "The tray did not start."
