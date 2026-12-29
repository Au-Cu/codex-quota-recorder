param(
    [switch]$EnableAutomation,
    [switch]$NoStart
)

$ErrorActionPreference = "Stop"
$projectRoot = Split-Path -Parent $PSScriptRoot
$nodeCommand = Get-Command node -ErrorAction Stop
$nodePath = $nodeCommand.Source
$powerShellCommand = Get-Command powershell.exe -ErrorAction Stop
$powerShellPath = $powerShellCommand.Source
$codexWrapper = Join-Path $projectRoot "node_modules\@openai\codex\bin\codex.js"
$appScript = Join-Path $projectRoot "src\app.js"
$trayScript = Join-Path $projectRoot "tray\quota-tray.ps1"
$stopTrayScript = Join-Path $projectRoot "scripts\stop-tray.ps1"
$recorderTaskName = "Codex Quota Recorder"
$trayTaskName = "Codex Quota Tray"
$dashboardUrl = "http://127.0.0.1:47831"
$trayStateFile = if ($env:LOCALAPPDATA) {
    Join-Path $env:LOCALAPPDATA "CodexQuotaRecorder\tray-state.json"
} else {
    Join-Path (
        [Environment]::GetFolderPath("UserProfile")
    ) ".codex-quota-recorder\tray-state.json"
}

if (-not (Test-Path -LiteralPath $trayScript)) {
    throw "Tray script not found: $trayScript"
}

if (-not (Test-Path -LiteralPath $codexWrapper)) {
    Write-Host "Installing the official Codex runtime dependency..."
    Push-Location $projectRoot
    try {
        & npm install --omit=dev
        if ($LASTEXITCODE -ne 0) {
            throw "npm install failed with exit code $LASTEXITCODE"
        }
    }
    finally {
        Pop-Location
    }
}

function Test-RecorderHealth {
    try {
        $null = Invoke-RestMethod -Uri "$dashboardUrl/healthz" -TimeoutSec 1
        return $true
    }
    catch {
        return $false
    }
}

function Stop-ExistingRecorder {
    if (-not (Test-RecorderHealth)) {
        return
    }
    try {
        $null = Invoke-RestMethod -Method Post -Uri "$dashboardUrl/api/shutdown" -TimeoutSec 2
        for ($attempt = 0; $attempt -lt 30; $attempt += 1) {
            Start-Sleep -Milliseconds 250
            if (-not (Test-RecorderHealth)) {
                return
            }
        }
        throw "The existing recorder did not stop after its final sample."
    }
    catch {
        throw "Unable to gracefully replace the running recorder: $($_.Exception.Message)"
    }
}

function Test-TrayRunning {
    $pidFile = if ($env:LOCALAPPDATA) {
        Join-Path $env:LOCALAPPDATA "CodexQuotaRecorder\quota-tray.pid"
    } else {
        Join-Path (
            [Environment]::GetFolderPath("UserProfile")
        ) ".codex-quota-recorder\quota-tray.pid"
    }
    if (-not (Test-Path -LiteralPath $pidFile)) {
        return $false
    }

    $trayPid = 0
    $pidText = (Get-Content -Raw -LiteralPath $pidFile).Trim()
    if (-not [int]::TryParse($pidText, [ref]$trayPid)) {
        return $false
    }
    $processInfo = Get-CimInstance `
        Win32_Process `
        -Filter "ProcessId = $trayPid" `
        -ErrorAction SilentlyContinue
    return (
        $null -ne $processInfo -and
        $processInfo.Name -like "powershell*" -and
        $processInfo.CommandLine -match "tray[\\/]+quota-tray\.ps1"
    )
}

function Stop-ExistingTray {
    if (Test-Path -LiteralPath $stopTrayScript) {
        & $powerShellPath `
            -NoProfile `
            -ExecutionPolicy Bypass `
            -File $stopTrayScript
        if ($LASTEXITCODE -ne 0) {
            throw "Unable to stop the existing Codex quota tray safely."
        }
    }

    $existingTask = Get-ScheduledTask `
        -TaskName $trayTaskName `
        -ErrorAction SilentlyContinue
    if ($existingTask -and $existingTask.State -eq "Running") {
        Stop-ScheduledTask -TaskName $trayTaskName -ErrorAction Stop
    }
}

if ($EnableAutomation) {
    $exe = (Get-Command codex.exe -ErrorAction Stop).Source
    $dir = Split-Path -Parent $trayStateFile
    $null = New-Item -ItemType Directory -Path $dir -Force
    @{exe=$exe;enabled=$true} | ConvertTo-Json | Set-Content -Encoding UTF8 -LiteralPath (Join-Path $dir 'automation-install.json')
}
if (-not $EnableAutomation -and -not (Test-Path (Join-Path (Split-Path $trayStateFile) 'automation-install.json'))) {
    $exe = (Get-Command codex.exe -ErrorAction Stop).Source
    $dir = Split-Path -Parent $trayStateFile
    $null = New-Item -ItemType Directory -Path $dir -Force
    @{exe=$exe;enabled=$false} | ConvertTo-Json | Set-Content -Encoding UTF8 -LiteralPath (Join-Path $dir 'automation-install.json')
}
Stop-ExistingTray
Stop-ExistingRecorder

$identity = [Security.Principal.WindowsIdentity]::GetCurrent().Name
$arguments = "`"$appScript`" --no-open --service"
$recorderAction = New-ScheduledTaskAction `
    -Execute $nodePath `
    -Argument $arguments `
    -WorkingDirectory $projectRoot
$trayArguments = "-NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -STA -File `"$trayScript`""
$trayAction = New-ScheduledTaskAction `
    -Execute $powerShellPath `
    -Argument $trayArguments `
    -WorkingDirectory $projectRoot
$trigger = New-ScheduledTaskTrigger -AtLogOn -User $identity
$principal = New-ScheduledTaskPrincipal `
    -UserId $identity `
    -LogonType Interactive `
    -RunLevel Limited
$settings = New-ScheduledTaskSettingsSet `
    -AllowStartIfOnBatteries `
    -DontStopIfGoingOnBatteries `
    -StartWhenAvailable `
    -MultipleInstances IgnoreNew `
    -RestartCount 999 `
    -RestartInterval (New-TimeSpan -Minutes 1) `
    -ExecutionTimeLimit ([TimeSpan]::Zero)
$recorderTask = New-ScheduledTask `
    -Action $recorderAction `
    -Trigger $trigger `
    -Principal $principal `
    -Settings $settings `
    -Description "Continuously records Codex quota resets independently of the Codex app."
$trayTask = New-ScheduledTask `
    -Action $trayAction `
    -Trigger $trigger `
    -Principal $principal `
    -Settings $settings `
    -Description "Shows Codex quota in the Windows notification area and reports detected resets."

Register-ScheduledTask `
    -TaskName $recorderTaskName `
    -InputObject $recorderTask `
    -Force |
    Out-Null
Register-ScheduledTask `
    -TaskName $trayTaskName `
    -InputObject $trayTask `
    -Force |
    Out-Null

$startupDirectory = [Environment]::GetFolderPath("Startup")
$legacyShortcut = Join-Path $startupDirectory "Codex Quota Recorder.lnk"
if (Test-Path -LiteralPath $legacyShortcut) {
    Remove-Item -LiteralPath $legacyShortcut -Force
}

Write-Host "Background recorder installed as Windows task: $recorderTaskName"
Write-Host "Native tray installed as Windows task: $trayTaskName"
Write-Host "Both start at sign-in and Windows restarts them after unexpected failures."

if (-not $NoStart) {
    Start-ScheduledTask -TaskName $recorderTaskName
    for ($attempt = 0; $attempt -lt 40; $attempt += 1) {
        Start-Sleep -Milliseconds 250
        if (Test-RecorderHealth) {
            Write-Host "Recorder is running now: $dashboardUrl"
            break
        }
    }
    if (-not (Test-RecorderHealth)) {
        throw "The recorder task was installed, but its local health endpoint did not become ready."
    }

    Start-ScheduledTask -TaskName $trayTaskName
    for ($attempt = 0; $attempt -lt 50; $attempt += 1) {
        Start-Sleep -Milliseconds 200
        if (Test-TrayRunning) {
            Start-Sleep -Seconds 2
            if (-not (Test-TrayRunning)) { continue }
            $shortcut = $null
            try {
                $shortcut = (
                    Get-Content `
                        -Raw `
                        -Encoding UTF8 `
                        -LiteralPath $trayStateFile |
                        ConvertFrom-Json
                ).activeShortcut
            } catch {
                # The tray remains usable from its notification-area icon.
            }
            if ([string]::IsNullOrWhiteSpace([string]$shortcut)) {
                Write-Host "Tray is running. Click its icon to show the quota card."
            } else {
                Write-Host "Tray is running. Use $shortcut to show or hide the quota card."
            }
            exit 0
        }
    }
    throw "The tray task was installed, but its process did not remain running."
}
