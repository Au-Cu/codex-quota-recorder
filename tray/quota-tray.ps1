[CmdletBinding()]
param(
    [string]$BaseUrl = "http://127.0.0.1:47831",
    [string]$DataDir = "",
    [int]$PollSeconds = 15,
    [switch]$OpenCard,
    [switch]$NoNotifications,
    [string]$RenderPreviewPath = "",
    [switch]$SelfTest
)

$ErrorActionPreference = "Stop"
Set-StrictMode -Version 2.0

function Format-QuotaPercent {
    param([object]$Value)

    if ($null -eq $Value) {
        return "--"
    }

    $number = 0.0
    if (-not [double]::TryParse(
        [string]$Value,
        [Globalization.NumberStyles]::Any,
        [Globalization.CultureInfo]::InvariantCulture,
        [ref]$number
    )) {
        return "--"
    }

    if ([Math]::Abs($number - [Math]::Round($number)) -lt 0.05) {
        return ([Math]::Round($number)).ToString(
            "0",
            [Globalization.CultureInfo]::InvariantCulture
        )
    }

    return $number.ToString(
        "0.0",
        [Globalization.CultureInfo]::InvariantCulture
    )
}

function Convert-ToQuotaLocalTime {
    param(
        [object]$Value,
        [string]$Format = "M月d日 HH:mm"
    )

    if ($null -eq $Value -or [string]::IsNullOrWhiteSpace([string]$Value)) {
        return "未知"
    }

    $parsed = [DateTimeOffset]::MinValue
    if (-not [DateTimeOffset]::TryParse([string]$Value, [ref]$parsed)) {
        return "未知"
    }

    return $parsed.ToLocalTime().ToString($Format)
}

function Get-ResetKindLabel {
    param([object]$Kind)

    switch ([string]$Kind) {
        "scheduled" { return "预定时间重置" }
        "early_or_manual" {
            return "疑似提前重置（无法判断操作者）"
        }
        "window_rollover" { return "窗口滚动" }
        "usage_drop" { return "额度回升" }
        default {
            if ([string]::IsNullOrWhiteSpace([string]$Kind)) {
                return "类型未知"
            }
            return [string]$Kind
        }
    }
}

function Get-QuotaBand {
    param(
        [object]$Remaining,
        [bool]$LiveData
    )

    if (-not $LiveData -or $null -eq $Remaining) {
        return "offline"
    }

    $number = [double]$Remaining
    if ($number -ge 50) {
        return "healthy"
    }
    if ($number -ge 20) {
        return "warning"
    }
    return "critical"
}

function Get-QuotaUiScale {
    param([object]$Dpi)

    $number = 96.0
    if ($null -ne $Dpi) {
        [void][double]::TryParse(
            [string]$Dpi,
            [Globalization.NumberStyles]::Any,
            [Globalization.CultureInfo]::InvariantCulture,
            [ref]$number
        )
    }
    if ($number -le 0) {
        $number = 96.0
    }
    return [Math]::Min(4.0, [Math]::Max(1.0, $number / 96.0))
}

function Get-QuotaIconPixelSize {
    param([object]$Dpi)

    $scale = Get-QuotaUiScale $Dpi
    return [int][Math]::Min(
        128,
        [Math]::Max(32, [Math]::Round(32 * $scale))
    )
}

function Get-DisplayQuotaWindow {
    param([object[]]$Current)

    $available = @(
        $Current |
            Where-Object { $null -ne $_ -and $null -ne $_.remainingPercent } |
            Sort-Object `
                @{ Expression = { [double]$_.remainingPercent }; Ascending = $true },
                @{ Expression = { [double]$_.windowMinutes }; Ascending = $false }
    )

    if ($available.Count -eq 0) {
        return $null
    }
    return $available[0]
}

function Truncate-QuotaText {
    param(
        [string]$Text,
        [int]$MaximumLength = 63
    )

    if ([string]::IsNullOrEmpty($Text) -or $Text.Length -le $MaximumLength) {
        return $Text
    }
    if ($MaximumLength -le 1) {
        return $Text.Substring(0, $MaximumLength)
    }
    return "$($Text.Substring(0, $MaximumLength - 1))…"
}

function New-QuotaTooltipText {
    param([object]$Snapshot)

    $window = Get-DisplayQuotaWindow -Current @($Snapshot.Current)
    if ($null -eq $window) {
        if ($Snapshot.RecorderReachable) {
            return "Codex 额度：尚无样本"
        }
        return "Codex 额度：记录器离线，尚无样本"
    }

    $remaining = Format-QuotaPercent $window.remainingPercent
    $label = if ([string]::IsNullOrWhiteSpace([string]$window.windowLabel)) {
        "限额窗口"
    } else {
        [string]$window.windowLabel
    }
    $sampledAt = Convert-ToQuotaLocalTime $window.sampledAt "HH:mm"

    if ($Snapshot.LiveData) {
        $text = "Codex 额度：最低 $remaining% · $label · $sampledAt 更新"
    } elseif ($Snapshot.RecorderReachable) {
        $text = "Codex 额度：采样异常 · 最后 $remaining% · $sampledAt"
    } else {
        $text = "Codex 额度：后台离线 · 最后 $remaining% · $sampledAt"
    }
    return Truncate-QuotaText -Text $text
}

function New-QuotaSummaryText {
    param([object]$Snapshot)

    $lines = New-Object "System.Collections.Generic.List[string]"
    if ($Snapshot.LiveData) {
        $lines.Add("Codex 限额（实时）")
    } elseif ($Snapshot.RecorderReachable) {
        $lines.Add("Codex 限额（采样异常，显示最后已知值）")
    } else {
        $lines.Add("Codex 限额（后台离线，显示最后已知值）")
    }

    $windows = @(
        $Snapshot.Current |
            Where-Object { $null -ne $_ } |
            Sort-Object @{ Expression = { [double]$_.windowMinutes } }
    )
    if ($windows.Count -eq 0) {
        $lines.Add("当前额度：尚无样本")
    } else {
        foreach ($window in $windows) {
            $label = if ([string]::IsNullOrWhiteSpace([string]$window.windowLabel)) {
                "限额窗口"
            } else {
                [string]$window.windowLabel
            }
            $remaining = Format-QuotaPercent $window.remainingPercent
            $resetAt = Convert-ToQuotaLocalTime $window.resetsAtIso
            $sampledAt = Convert-ToQuotaLocalTime $window.sampledAt
            $lines.Add(
                "$label：剩余 $remaining%，计划重置 $resetAt（采样 $sampledAt）"
            )
        }
    }

    $reset = $Snapshot.LatestReset
    if ($null -eq $reset) {
        $lines.Add("最近重置：尚未检测到")
    } else {
        $label = if ([string]::IsNullOrWhiteSpace([string]$reset.windowLabel)) {
            "限额窗口"
        } else {
            [string]$reset.windowLabel
        }
        $before = Format-QuotaPercent $reset.beforeRemainingPercent
        $after = Format-QuotaPercent $reset.afterRemainingPercent
        $detectedAt = Convert-ToQuotaLocalTime $reset.detectedAt
        $kind = Get-ResetKindLabel $reset.kind
        $lines.Add("最近重置：$label $before% → $after%，$kind，检测于 $detectedAt")
        if ([bool]$reset.observedAcrossGap) {
            $lines.Add("说明：跨记录器离线区间；$before% 是重置前最后已知值，不是精确瞬时读数。")
        }
        if ([bool]$reset.possibleMultipleResets) {
            $lines.Add("说明：离线时段可能跨过不止一次重置。")
        }
    }

    return [string]::Join([Environment]::NewLine, $lines)
}

function Get-ResetNotificationText {
    param([object]$Reset)

    $label = if ([string]::IsNullOrWhiteSpace([string]$Reset.windowLabel)) {
        "限额窗口"
    } else {
        [string]$Reset.windowLabel
    }
    $before = Format-QuotaPercent $Reset.beforeRemainingPercent
    $after = Format-QuotaPercent $Reset.afterRemainingPercent
    if ([bool]$Reset.observedAcrossGap) {
        return "$label：离线前最后已知 $before% → 当前 $after%（跨离线区间）"
    }
    return "$label：重置前 $before% → 重置后 $after%"
}

function Invoke-TraySelfTest {
    $assertions = 0

    function Assert-Tray {
        param(
            [bool]$Condition,
            [string]$Message
        )
        if (-not $Condition) {
            throw "Tray self-test failed: $Message"
        }
        $script:SelfTestAssertions += 1
    }

    $script:SelfTestAssertions = 0
    $window = [pscustomobject]@{
        windowLabel = "7 天"
        windowMinutes = 10080
        remainingPercent = 50
        resetsAtIso = "2026-08-04T05:14:36.000Z"
        sampledAt = "2026-07-28T12:12:00.000Z"
    }
    $reset = [pscustomobject]@{
        id = "reset-1"
        windowLabel = "7 天"
        beforeRemainingPercent = 50
        afterRemainingPercent = 100
        detectedAt = "2026-07-28T12:13:00.000Z"
        kind = "early_or_manual"
        observedAcrossGap = $true
        possibleMultipleResets = $false
    }
    $snapshot = [pscustomobject]@{
        RecorderReachable = $false
        LiveData = $false
        Current = @($window)
        LatestReset = $reset
    }

    Assert-Tray ((Format-QuotaPercent 50) -eq "50") "integer percent"
    Assert-Tray ((Format-QuotaPercent 50.25) -eq "50.3") "decimal percent"
    Assert-Tray ((Get-QuotaBand 50 $true) -eq "healthy") "healthy band"
    Assert-Tray ((Get-QuotaBand 49 $true) -eq "warning") "warning band"
    Assert-Tray ((Get-QuotaBand 19 $true) -eq "critical") "critical band"
    Assert-Tray ((Get-QuotaBand 90 $false) -eq "offline") "offline band"
    Assert-Tray ((Get-QuotaUiScale 192) -eq 2) "200 percent UI scale"
    Assert-Tray ((Get-QuotaIconPixelSize 144) -eq 48) "150 percent icon size"
    Assert-Tray ((Get-QuotaIconPixelSize 192) -eq 64) "200 percent icon size"
    Assert-Tray ((New-QuotaTooltipText $snapshot).Length -le 63) "tooltip length"
    Assert-Tray ((New-QuotaSummaryText $snapshot) -match "最后已知值") "offline wording"
    Assert-Tray ((New-QuotaSummaryText $snapshot) -match "50%.*100%") "reset values"
    Assert-Tray ((Get-ResetNotificationText $reset) -match "跨离线区间") "gap notification"
    Assert-Tray ((Get-ResetKindLabel "early_or_manual") -match "无法判断操作者") "no actor attribution"

    $assertions = $script:SelfTestAssertions
    Write-Output "Tray self-test passed ($assertions assertions)."
}

if ($SelfTest) {
    Invoke-TraySelfTest
    exit 0
}

if ($env:OS -ne "Windows_NT") {
    throw "The native tray companion currently supports Windows only."
}

if ([Threading.Thread]::CurrentThread.ApartmentState -ne "STA") {
    throw "The tray requires STA mode. Start it with powershell.exe -STA -File tray\quota-tray.ps1."
}

if (-not ("QuotaDpiBootstrap" -as [type])) {
    Add-Type -ReferencedAssemblies "System.dll" -TypeDefinition @"
using System;
using System.Runtime.InteropServices;

public static class QuotaDpiBootstrap
{
    private static readonly IntPtr PerMonitorV2 = new IntPtr(-4);

    public static string Enable()
    {
        bool processV2 = false;
        bool threadV2 = false;

        try
        {
            processV2 = SetProcessDpiAwarenessContext(PerMonitorV2);
        }
        catch (EntryPointNotFoundException) { }
        catch (DllNotFoundException) { }

        try
        {
            threadV2 = SetThreadDpiAwarenessContext(PerMonitorV2) != IntPtr.Zero;
        }
        catch (EntryPointNotFoundException) { }
        catch (DllNotFoundException) { }

        if (processV2 || threadV2)
        {
            return "per_monitor_v2";
        }

        try
        {
            if (SetProcessDpiAwareness(2) == 0)
            {
                return "per_monitor";
            }
        }
        catch (EntryPointNotFoundException) { }
        catch (DllNotFoundException) { }

        try
        {
            if (SetProcessDPIAware())
            {
                return "system_aware";
            }
        }
        catch (EntryPointNotFoundException) { }
        catch (DllNotFoundException) { }

        return "unchanged";
    }

    [DllImport("user32.dll", SetLastError = true)]
    private static extern bool SetProcessDpiAwarenessContext(IntPtr value);

    [DllImport("user32.dll", SetLastError = true)]
    private static extern IntPtr SetThreadDpiAwarenessContext(IntPtr value);

    [DllImport("shcore.dll", SetLastError = true)]
    private static extern int SetProcessDpiAwareness(int value);

    [DllImport("user32.dll", SetLastError = true)]
    private static extern bool SetProcessDPIAware();
}
"@
}

$script:DpiMode = [QuotaDpiBootstrap]::Enable()
Add-Type -AssemblyName System.Windows.Forms
Add-Type -AssemblyName System.Drawing

if (-not ("QuotaTrayHotKeyWindow" -as [type])) {
    Add-Type -ReferencedAssemblies @(
        "System.dll",
        "System.Windows.Forms.dll"
    ) -TypeDefinition @"
using System;
using System.Runtime.InteropServices;
using System.Windows.Forms;

public sealed class QuotaTrayHotKeyWindow : NativeWindow, IDisposable
{
    private const int HotKeyId = 0x4A51;
    private const int WmHotKey = 0x0312;
    private const uint ModAlt = 0x0001;
    private const uint ModControl = 0x0002;
    private const uint ModShift = 0x0004;
    private const uint ModNoRepeat = 0x4000;
    private const uint KeyQ = 0x51;
    private const uint KeyU = 0x55;
    private bool disposed;

    public event EventHandler HotKeyPressed;
    public bool Registered { get; private set; }
    public string ShortcutText { get; private set; }

    public QuotaTrayHotKeyWindow()
    {
        CreateParams createParams = new CreateParams();
        createParams.Caption = "CodexQuotaTrayHotKeyWindow";
        CreateHandle(createParams);
        Registered = RegisterHotKey(
            Handle,
            HotKeyId,
            ModShift | ModControl | ModNoRepeat,
            KeyQ
        );
        ShortcutText = "Ctrl+Shift+Q";
        if (!Registered)
        {
            Registered = RegisterHotKey(
                Handle,
                HotKeyId,
                ModControl | ModAlt | ModNoRepeat,
                KeyQ
            );
            ShortcutText = "Ctrl+Alt+Q";
        }
        if (!Registered)
        {
            Registered = RegisterHotKey(
                Handle,
                HotKeyId,
                ModAlt | ModControl | ModNoRepeat,
                KeyU
            );
            ShortcutText = "Ctrl+Alt+U";
        }
        if (!Registered)
        {
            ShortcutText = "";
        }
    }

    protected override void WndProc(ref Message message)
    {
        if (message.Msg == WmHotKey && message.WParam.ToInt32() == HotKeyId)
        {
            EventHandler handler = HotKeyPressed;
            if (handler != null)
            {
                handler(this, EventArgs.Empty);
            }
        }
        base.WndProc(ref message);
    }

    public void Dispose()
    {
        if (disposed) return;
        disposed = true;
        if (Registered)
        {
            UnregisterHotKey(Handle, HotKeyId);
            Registered = false;
        }
        DestroyHandle();
        GC.SuppressFinalize(this);
    }

    [DllImport("user32.dll", SetLastError = true)]
    private static extern bool RegisterHotKey(
        IntPtr hWnd,
        int id,
        uint fsModifiers,
        uint virtualKey
    );

    [DllImport("user32.dll", SetLastError = true)]
    private static extern bool UnregisterHotKey(IntPtr hWnd, int id);
}

public static class QuotaTrayNativeMethods
{
    [DllImport("user32.dll", SetLastError = true)]
    public static extern bool DestroyIcon(IntPtr handle);

    [DllImport("user32.dll", EntryPoint = "GetDpiForWindow")]
    private static extern uint GetDpiForWindowNative(IntPtr handle);

    [DllImport("user32.dll", EntryPoint = "GetDpiForSystem")]
    private static extern uint GetDpiForSystemNative();

    public static uint GetWindowDpi(IntPtr handle)
    {
        try
        {
            uint value = GetDpiForWindowNative(handle);
            if (value > 0) return value;
        }
        catch (EntryPointNotFoundException) { }

        try
        {
            uint value = GetDpiForSystemNative();
            if (value > 0) return value;
        }
        catch (EntryPointNotFoundException) { }

        return 96;
    }
}
"@
}

[Windows.Forms.Application]::EnableVisualStyles()
[Windows.Forms.Application]::SetCompatibleTextRenderingDefault($false)
$script:RenderDpi = [int][QuotaTrayNativeMethods]::GetWindowDpi(
    [IntPtr]::Zero
)
if ($script:RenderDpi -lt 96) {
    $script:RenderDpi = 96
}
$script:UiScale = Get-QuotaUiScale $script:RenderDpi
$script:IconPixelSize = Get-QuotaIconPixelSize $script:RenderDpi

if ([string]::IsNullOrWhiteSpace($DataDir)) {
    if ($env:LOCALAPPDATA) {
        $DataDir = Join-Path $env:LOCALAPPDATA "CodexQuotaRecorder"
    } else {
        $DataDir = Join-Path (
            [Environment]::GetFolderPath("UserProfile")
        ) ".codex-quota-recorder"
    }
}

$BaseUrl = $BaseUrl.TrimEnd("/")
$PollSeconds = [Math]::Min(300, [Math]::Max(5, $PollSeconds))
$script:IsPreview = -not [string]::IsNullOrWhiteSpace($RenderPreviewPath)
$null = New-Item -ItemType Directory -Path $DataDir -Force
$trayStateFile = Join-Path $DataDir "tray-state.json"
$trayPidFile = Join-Path $DataDir "quota-tray.pid"

function Read-QuotaJsonFile {
    param([string]$Path)

    try {
        if (-not (Test-Path -LiteralPath $Path)) {
            return $null
        }
        return Get-Content -Raw -Encoding UTF8 -LiteralPath $Path |
            ConvertFrom-Json
    } catch {
        return $null
    }
}

function Read-LatestResetFromDisk {
    $resetFile = Join-Path $DataDir "resets.jsonl"
    try {
        if (-not (Test-Path -LiteralPath $resetFile)) {
            return $null
        }
        $lastLine = Get-Content -Encoding UTF8 -Tail 1 -LiteralPath $resetFile
        if ([string]::IsNullOrWhiteSpace([string]$lastLine)) {
            return $null
        }
        return $lastLine | ConvertFrom-Json
    } catch {
        return $null
    }
}

function Get-DiskQuotaSnapshot {
    param([string]$Reason)

    $state = Read-QuotaJsonFile (Join-Path $DataDir "state.json")
    if ($null -eq $state) {
        $state = Read-QuotaJsonFile (Join-Path $DataDir "state.json.bak")
    }

    $current = @()
    if ($null -ne $state -and $null -ne $state.streams) {
        $current = @(
            $state.streams.PSObject.Properties |
                ForEach-Object { $_.Value } |
                Sort-Object @{ Expression = { [double]$_.windowMinutes } }
        )
    }

    return [pscustomobject]@{
        RecorderReachable = $false
        LiveData = $false
        ServiceState = "offline"
        ServiceSource = "disk"
        LastError = $Reason
        Current = $current
        LatestReset = Read-LatestResetFromDisk
        FetchedAt = [DateTimeOffset]::Now.ToString("o")
    }
}

function Get-QuotaSnapshot {
    try {
        $status = Invoke-RestMethod `
            -Method Get `
            -Uri "$BaseUrl/api/status" `
            -TimeoutSec 3
        $liveData = (
            $null -ne $status.service -and
            [string]$status.service.state -eq "online"
        )
        $source = if (
            $null -ne $status.service -and
            -not [string]::IsNullOrWhiteSpace([string]$status.service.source)
        ) {
            [string]$status.service.source
        } else {
            "unknown"
        }
        $lastError = if ($null -ne $status.service) {
            [string]$status.service.lastError
        } else {
            ""
        }

        return [pscustomobject]@{
            RecorderReachable = $true
            LiveData = $liveData
            Automation = if ($status.PSObject.Properties['automation']) { $status.automation } else { $null }
            ServiceState = [string]$status.service.state
            ServiceSource = $source
            LastError = $lastError
            Current = @($status.current)
            LatestReset = $status.latestReset
            FetchedAt = [DateTimeOffset]::Now.ToString("o")
        }
    } catch {
        return Get-DiskQuotaSnapshot -Reason $_.Exception.Message
    }
}

function Get-ResetHistory {
    param([int]$Limit = 10)

    try {
        $response = Invoke-RestMethod `
            -Method Get `
            -Uri "$BaseUrl/api/resets?limit=$Limit" `
            -TimeoutSec 3
        return @($response.items)
    } catch {
        $resetFile = Join-Path $DataDir "resets.jsonl"
        if (-not (Test-Path -LiteralPath $resetFile)) {
            return @()
        }

        $rows = New-Object "System.Collections.Generic.List[object]"
        foreach ($line in (Get-Content -Encoding UTF8 -Tail $Limit -LiteralPath $resetFile)) {
            if ([string]::IsNullOrWhiteSpace([string]$line)) {
                continue
            }
            try {
                $rows.Add(($line | ConvertFrom-Json))
            } catch {
                # Ignore a partial final line and retry on the next refresh.
            }
        }
        $array = @($rows.ToArray())
        [Array]::Reverse($array)
        return $array
    }
}

function Read-TrayState {
    $state = Read-QuotaJsonFile $trayStateFile
    if ($null -eq $state) {
        return [pscustomobject]@{
            version = 1
            lastNotifiedResetId = $null
            initializedAt = $null
            updatedAt = $null
            activeShortcut = $null
            dpiMode = $null
            renderDpi = $null
            scalePercent = $null
            iconPixels = $null
        }
    }
    return $state
}

function Save-TrayState {
    param([object]$State)

    $State.updatedAt = [DateTimeOffset]::Now.ToString("o")
    $temporary = "$trayStateFile.tmp-$PID"
    $json = $State | ConvertTo-Json -Depth 6
    [IO.File]::WriteAllText(
        $temporary,
        "$json`r`n",
        ([Text.UTF8Encoding]::new($false))
    )
    if (Test-Path -LiteralPath $trayStateFile) {
        Remove-Item -LiteralPath $trayStateFile -Force
    }
    Move-Item -LiteralPath $temporary -Destination $trayStateFile
}

function Get-ResetIdentity {
    param([object]$Reset)

    if ($null -eq $Reset) {
        return $null
    }
    if (-not [string]::IsNullOrWhiteSpace([string]$Reset.id)) {
        return [string]$Reset.id
    }
    if (-not [string]::IsNullOrWhiteSpace([string]$Reset.eventKey)) {
        return [string]$Reset.eventKey
    }
    return "$($Reset.detectedAt)|$($Reset.windowLabel)|$($Reset.beforeRemainingPercent)|$($Reset.afterRemainingPercent)"
}

function New-QuotaTrayIcon {
    param(
        [object]$Remaining,
        [bool]$LiveData,
        [int]$PixelSize = 32
    )

    $PixelSize = [Math]::Min(128, [Math]::Max(32, $PixelSize))
    $scale = $PixelSize / 32.0
    $band = Get-QuotaBand -Remaining $Remaining -LiveData $LiveData
    $fill = switch ($band) {
        "healthy" { [Drawing.Color]::FromArgb(34, 197, 94) }
        "warning" { [Drawing.Color]::FromArgb(245, 158, 11) }
        "critical" { [Drawing.Color]::FromArgb(239, 68, 68) }
        default { [Drawing.Color]::FromArgb(100, 116, 139) }
    }

    $bitmap = [Drawing.Bitmap]::new(
        $PixelSize,
        $PixelSize,
        [Drawing.Imaging.PixelFormat]::Format32bppArgb
    )
    if ($script:RenderDpi -gt 0) {
        $bitmap.SetResolution(
            [single]$script:RenderDpi,
            [single]$script:RenderDpi
        )
    }
    $graphics = [Drawing.Graphics]::FromImage($bitmap)
    $graphics.Clear([Drawing.Color]::Transparent)
    $graphics.SmoothingMode = [Drawing.Drawing2D.SmoothingMode]::AntiAlias
    $graphics.CompositingQuality = [Drawing.Drawing2D.CompositingQuality]::HighQuality
    $graphics.InterpolationMode = [Drawing.Drawing2D.InterpolationMode]::HighQualityBicubic
    $graphics.PixelOffsetMode = [Drawing.Drawing2D.PixelOffsetMode]::HighQuality
    $graphics.TextRenderingHint = [Drawing.Text.TextRenderingHint]::AntiAliasGridFit
    $brush = [Drawing.SolidBrush]::new($fill)
    $outline = [Drawing.Pen]::new(
        [Drawing.Color]::FromArgb(235, 255, 255, 255),
        [single](1.5 * $scale)
    )
    $inset = [single](1.5 * $scale)
    $diameter = [single](29 * $scale)
    $graphics.FillEllipse($brush, $inset, $inset, $diameter, $diameter)
    $graphics.DrawEllipse($outline, $inset, $inset, $diameter, $diameter)

    $text = if ($null -eq $Remaining) {
        "?"
    } else {
        Format-QuotaPercent $Remaining
    }
    $fontSize = if ($text.Length -ge 3) { 8.0 } elseif ($text.Length -eq 2) { 10.5 } else { 12.0 }
    $font = [Drawing.Font]::new(
        "Segoe UI",
        [single]($fontSize * $scale),
        [Drawing.FontStyle]::Bold,
        [Drawing.GraphicsUnit]::Pixel
    )
    $textBrush = [Drawing.SolidBrush]::new([Drawing.Color]::White)
    $format = New-Object Drawing.StringFormat
    $format.Alignment = [Drawing.StringAlignment]::Center
    $format.LineAlignment = [Drawing.StringAlignment]::Center
    $graphics.DrawString(
        $text,
        $font,
        $textBrush,
        [Drawing.RectangleF]::new(
            [single](1 * $scale),
            [single](1 * $scale),
            [single](30 * $scale),
            [single](30 * $scale)
        ),
        $format
    )

    $handle = $bitmap.GetHicon()
    $icon = [Drawing.Icon]::FromHandle($handle).Clone()
    [void][QuotaTrayNativeMethods]::DestroyIcon($handle)

    $format.Dispose()
    $textBrush.Dispose()
    $font.Dispose()
    $outline.Dispose()
    $brush.Dispose()
    $graphics.Dispose()
    $bitmap.Dispose()
    return $icon
}

function New-DarkLabel {
    param(
        [string]$Text,
        [Drawing.Point]$Location,
        [Drawing.Size]$Size,
        [float]$FontSize = 9,
        [Drawing.FontStyle]$FontStyle = [Drawing.FontStyle]::Regular,
        [Drawing.Color]$Color = [Drawing.Color]::FromArgb(203, 213, 225)
    )

    $label = New-Object Windows.Forms.Label
    $label.Text = $Text
    $label.Location = $Location
    $label.Size = $Size
    $label.ForeColor = $Color
    $label.BackColor = [Drawing.Color]::Transparent
    $label.UseCompatibleTextRendering = $false
    $label.Font = [Drawing.Font]::new(
        "Microsoft YaHei UI",
        [single]$FontSize,
        $FontStyle
    )
    return $label
}

function New-DarkButton {
    param(
        [string]$Text,
        [Drawing.Point]$Location,
        [Drawing.Size]$Size
    )

    $button = New-Object Windows.Forms.Button
    $button.Text = $Text
    $button.Location = $Location
    $button.Size = $Size
    $button.FlatStyle = [Windows.Forms.FlatStyle]::Flat
    $button.FlatAppearance.BorderColor = [Drawing.Color]::FromArgb(71, 85, 105)
    $button.FlatAppearance.MouseOverBackColor = [Drawing.Color]::FromArgb(51, 65, 85)
    $button.BackColor = [Drawing.Color]::FromArgb(30, 41, 59)
    $button.ForeColor = [Drawing.Color]::White
    $button.UseCompatibleTextRendering = $false
    $button.Font = [Drawing.Font]::new("Microsoft YaHei UI", [single]9)
    $button.Cursor = [Windows.Forms.Cursors]::Hand
    return $button
}

$createdNew = $false
$mutexName = if ($script:IsPreview) {
    "Local\CodexQuotaTrayPreview-$PID"
} else {
    "Local\CodexQuotaTray"
}
$mutex = [Threading.Mutex]::new(
    $true,
    $mutexName,
    [ref]$createdNew
)
if (-not $createdNew) {
    $mutex.Dispose()
    exit 0
}

$utf8NoBom = [Text.UTF8Encoding]::new($false)
if (-not $script:IsPreview) {
    [IO.File]::WriteAllText($trayPidFile, "$PID`r`n", $utf8NoBom)
}

$script:LatestSnapshot = $null
$script:HistoryForm = $null
$script:Closing = $false
$script:TrayState = Read-TrayState
$script:TrayStateWasPresent = Test-Path -LiteralPath $trayStateFile
$script:FirstNotificationCheck = $true

$card = New-Object Windows.Forms.Form
$card.Text = "Codex 限额速览"
$card.AutoScaleMode = [Windows.Forms.AutoScaleMode]::None
$card.ClientSize = [Drawing.Size]::new(430, 447)
$card.FormBorderStyle = [Windows.Forms.FormBorderStyle]::FixedToolWindow
$card.MaximizeBox = $false
$card.MinimizeBox = $false
$card.ShowInTaskbar = $false
$card.StartPosition = [Windows.Forms.FormStartPosition]::Manual
$card.TopMost = $true
$card.BackColor = [Drawing.Color]::FromArgb(15, 23, 42)
$card.KeyPreview = $true
$card.Font = [Drawing.Font]::new("Microsoft YaHei UI", [single]9)

$titleLabel = New-DarkLabel `
    -Text "Codex 限额" `
    -Location ([Drawing.Point]::new(20, 15)) `
    -Size ([Drawing.Size]::new(250, 30)) `
    -FontSize 14 `
    -FontStyle ([Drawing.FontStyle]::Bold) `
    -Color ([Drawing.Color]::White)
$statusLabel = New-DarkLabel `
    -Text "正在读取…" `
    -Location ([Drawing.Point]::new(21, 46)) `
    -Size ([Drawing.Size]::new(385, 23)) `
    -FontSize 8.5 `
    -Color ([Drawing.Color]::FromArgb(148, 163, 184))
$remainingLabel = New-DarkLabel `
    -Text "—%" `
    -Location ([Drawing.Point]::new(18, 71)) `
    -Size ([Drawing.Size]::new(168, 70)) `
    -FontSize 33 `
    -FontStyle ([Drawing.FontStyle]::Bold) `
    -Color ([Drawing.Color]::White)
$remainingCaptionLabel = New-DarkLabel `
    -Text "当前最低剩余" `
    -Location ([Drawing.Point]::new(190, 85)) `
    -Size ([Drawing.Size]::new(210, 24)) `
    -FontSize 10 `
    -FontStyle ([Drawing.FontStyle]::Bold) `
    -Color ([Drawing.Color]::FromArgb(226, 232, 240))
$remainingWindowLabel = New-DarkLabel `
    -Text "尚无额度样本" `
    -Location ([Drawing.Point]::new(190, 111)) `
    -Size ([Drawing.Size]::new(210, 24)) `
    -FontSize 8.5 `
    -Color ([Drawing.Color]::FromArgb(148, 163, 184))

$separatorOne = New-Object Windows.Forms.Panel
$separatorOne.Location = [Drawing.Point]::new(20, 145)
$separatorOne.Size = [Drawing.Size]::new(390, 1)
$separatorOne.BackColor = [Drawing.Color]::FromArgb(51, 65, 85)

$windowsHeaderLabel = New-DarkLabel `
    -Text "所有窗口" `
    -Location ([Drawing.Point]::new(20, 157)) `
    -Size ([Drawing.Size]::new(100, 22)) `
    -FontSize 8 `
    -FontStyle ([Drawing.FontStyle]::Bold) `
    -Color ([Drawing.Color]::FromArgb(100, 116, 139))
$windowsValueLabel = New-DarkLabel `
    -Text "尚无样本" `
    -Location ([Drawing.Point]::new(20, 180)) `
    -Size ([Drawing.Size]::new(390, 54)) `
    -FontSize 9 `
    -Color ([Drawing.Color]::FromArgb(226, 232, 240))

$separatorTwo = New-Object Windows.Forms.Panel
$separatorTwo.Location = [Drawing.Point]::new(20, 238)
$separatorTwo.Size = [Drawing.Size]::new(390, 1)
$separatorTwo.BackColor = [Drawing.Color]::FromArgb(51, 65, 85)

$resetHeaderLabel = New-DarkLabel `
    -Text "最近一次重置" `
    -Location ([Drawing.Point]::new(20, 249)) `
    -Size ([Drawing.Size]::new(120, 22)) `
    -FontSize 8 `
    -FontStyle ([Drawing.FontStyle]::Bold) `
    -Color ([Drawing.Color]::FromArgb(100, 116, 139))
$resetValueLabel = New-DarkLabel `
    -Text "尚未检测到" `
    -Location ([Drawing.Point]::new(20, 271)) `
    -Size ([Drawing.Size]::new(390, 42)) `
    -FontSize 9 `
    -Color ([Drawing.Color]::FromArgb(226, 232, 240))

$refreshButton = New-DarkButton `
    -Text "立即采样" `
    -Location ([Drawing.Point]::new(220, 404)) `
    -Size ([Drawing.Size]::new(90, 29))
$copyButton = New-DarkButton `
    -Text "复制摘要" `
    -Location ([Drawing.Point]::new(320, 404)) `
    -Size ([Drawing.Size]::new(90, 29))
$shortcutLabel = New-DarkLabel `
    -Text "Ctrl+Alt+Q 显示/隐藏" `
    -Location ([Drawing.Point]::new(20, 409)) `
    -Size ([Drawing.Size]::new(190, 22)) `
    -FontSize 8 `
    -Color ([Drawing.Color]::FromArgb(100, 116, 139))

$autoLabel = New-DarkLabel "自动化读取中" ([Drawing.Point]::new(20,318)) ([Drawing.Size]::new(392,82)) 9
$card.Controls.AddRange(@(
    $autoLabel,
    $titleLabel,
    $statusLabel,
    $remainingLabel,
    $remainingCaptionLabel,
    $remainingWindowLabel,
    $separatorOne,
    $windowsHeaderLabel,
    $windowsValueLabel,
    $separatorTwo,
    $resetHeaderLabel,
    $resetValueLabel,
    $refreshButton,
    $copyButton,
    $shortcutLabel
))

if ([Math]::Abs($script:UiScale - 1.0) -gt 0.01) {
    $card.Scale(
        [Drawing.SizeF]::new(
            [single]$script:UiScale,
            [single]$script:UiScale
        )
    )
}
$card.AutoScaleDimensions = [Drawing.SizeF]::new(
    [single]$script:RenderDpi,
    [single]$script:RenderDpi
)
$card.AutoScaleMode = [Windows.Forms.AutoScaleMode]::Dpi
$cardHandle = $card.Handle
$detectedDpi = [int][QuotaTrayNativeMethods]::GetWindowDpi($cardHandle)
if ($detectedDpi -lt 96) {
    $detectedDpi = 96
}
if ($detectedDpi -ne $script:RenderDpi) {
    $script:RenderDpi = $detectedDpi
    $script:UiScale = Get-QuotaUiScale $script:RenderDpi
    $script:IconPixelSize = Get-QuotaIconPixelSize $script:RenderDpi
}

$contextMenu = New-Object Windows.Forms.ContextMenuStrip
$menuStatus = New-Object Windows.Forms.ToolStripMenuItem
$menuStatus.Text = "Codex 额度：正在读取…"
$menuStatus.Enabled = $false
$menuToggle = New-Object Windows.Forms.ToolStripMenuItem
$menuToggle.Text = "显示额度卡片"
$menuRefresh = New-Object Windows.Forms.ToolStripMenuItem
$menuRefresh.Text = "立即采样"
$menuCopy = New-Object Windows.Forms.ToolStripMenuItem
$menuCopy.Text = "复制额度摘要"
$menuHistory = New-Object Windows.Forms.ToolStripMenuItem
$menuHistory.Text = "最近 10 次重置"
$menuShortcut = New-Object Windows.Forms.ToolStripMenuItem
$menuShortcut.Text = "快捷键：Ctrl+Alt+Q"
$menuShortcut.Enabled = $false
$menuExit = New-Object Windows.Forms.ToolStripMenuItem
$menuExit.Text = "退出托盘（记录器继续运行）"
$contextMenu.Items.AddRange(@(
    $menuStatus,
    (New-Object Windows.Forms.ToolStripSeparator),
    $menuToggle,
    $menuRefresh,
    $menuCopy,
    $menuHistory,
    (New-Object Windows.Forms.ToolStripSeparator),
    $menuShortcut,
    $menuExit
))

$script:cursor = ''
$script:lastToast = [datetime]::MinValue
$toggles = @{}
foreach ($entry in @('resume 自动续跑','warm 自动激活额度','paused 暂停全部自动化','queue 待恢复任务','settings 自动化设置','history 查看执行记录')) {
    $key,$caption = $entry.Split(' ')
    $item = [Windows.Forms.ToolStripMenuItem]::new($caption)
    $item.Tag = $key
    $toggles[$key] = $item
    $contextMenu.Items.Insert($contextMenu.Items.Count-2,$item)
    $item.add_Click({
        param($sender,$ev)
        $k = $sender.Tag
        if ($k -in 'queue','settings','history') {
            [void][Diagnostics.Process]::Start("$BaseUrl/automation.html#$k")
            return
        }
        try {
            $a = Invoke-RestMethod "$BaseUrl/api/automation" -TimeoutSec 3
            $payload = @{account=$a.account}
            $payload[$k] = -not $a.settings.$k
            $null = Invoke-RestMethod "$BaseUrl/api/automation" -Method Post -Headers @{'X-Quota'='local'} -Body ($payload|ConvertTo-Json) -TimeoutSec 3
            Update-QuotaUi
        } catch { $autoLabel.Text = "设置未保存，请检查后台服务" }
    })
}
$notifyIcon = New-Object Windows.Forms.NotifyIcon
$notifyIcon.Text = "Codex 额度：正在读取…"
$notifyIcon.ContextMenuStrip = $contextMenu
$notifyIcon.Icon = New-QuotaTrayIcon `
    -Remaining $null `
    -LiveData $false `
    -PixelSize $script:IconPixelSize
$notifyIcon.Visible = -not $script:IsPreview

function Set-CardPosition {
    $screen = [Windows.Forms.Screen]::FromPoint(
        [Windows.Forms.Cursor]::Position
    )
    $workingArea = $screen.WorkingArea
    $margin = [int][Math]::Round(12 * $script:UiScale)
    $card.Location = [Drawing.Point]::new(
        ($workingArea.Right - $card.Width - $margin),
        ($workingArea.Bottom - $card.Height - $margin)
    )
}

function Show-QuotaCard {
    Update-QuotaUi
    Set-CardPosition
    if (-not $card.Visible) {
        $card.Show()
    }
    $card.WindowState = [Windows.Forms.FormWindowState]::Normal
    $card.Activate()
    $card.BringToFront()
    $menuToggle.Text = "隐藏额度卡片"
}

function Hide-QuotaCard {
    $card.Hide()
    $menuToggle.Text = "显示额度卡片"
}

function Toggle-QuotaCard {
    if ($card.Visible) {
        Hide-QuotaCard
    } else {
        Show-QuotaCard
    }
}

function Copy-QuotaSummary {
    if ($null -eq $script:LatestSnapshot) {
        Update-QuotaUi
    }
    $summary = New-QuotaSummaryText $script:LatestSnapshot
    $lastError = $null
    for ($attempt = 0; $attempt -lt 3; $attempt += 1) {
        try {
            [Windows.Forms.Clipboard]::SetText($summary)
            $notifyIcon.ShowBalloonTip(
                1800,
                "已复制额度摘要",
                "当前额度和最近一次重置信息已复制到剪贴板。",
                [Windows.Forms.ToolTipIcon]::Info
            )
            return
        } catch {
            $lastError = $_
            Start-Sleep -Milliseconds 120
        }
    }
    [Windows.Forms.MessageBox]::Show(
        "无法写入剪贴板：$($lastError.Exception.Message)",
        "Codex 限额",
        [Windows.Forms.MessageBoxButtons]::OK,
        [Windows.Forms.MessageBoxIcon]::Warning
    ) | Out-Null
}

function Request-QuotaSample {
    $statusLabel.Text = "正在请求后台立即采样…"
    $card.Refresh()
    try {
        $null = Invoke-RestMethod `
            -Method Post `
            -Uri "$BaseUrl/api/refresh?reason=manual" `
            -TimeoutSec 30
        Update-QuotaUi
        $notifyIcon.ShowBalloonTip(
            1800,
            "额度已刷新",
            "后台记录器已经保存最新样本。",
            [Windows.Forms.ToolTipIcon]::Info
        )
    } catch {
        Update-QuotaUi
        [Windows.Forms.MessageBox]::Show(
            "后台记录器暂时无法采样。托盘仍会显示磁盘中的最后已知值。`r`n`r`n$($_.Exception.Message)",
            "Codex 限额",
            [Windows.Forms.MessageBoxButtons]::OK,
            [Windows.Forms.MessageBoxIcon]::Warning
        ) | Out-Null
    }
}

function Show-ResetHistory {
    if (
        $null -ne $script:HistoryForm -and
        -not $script:HistoryForm.IsDisposed
    ) {
        $script:HistoryForm.Activate()
        $script:HistoryForm.BringToFront()
        return
    }

    $history = @(Get-ResetHistory -Limit 10)
    $historyForm = New-Object Windows.Forms.Form
    $historyForm.Text = "Codex 最近 10 次限额重置"
    $historyForm.AutoScaleMode = [Windows.Forms.AutoScaleMode]::None
    $historyForm.ClientSize = [Drawing.Size]::new(900, 350)
    $historyForm.StartPosition = [Windows.Forms.FormStartPosition]::CenterScreen
    $historyForm.MinimizeBox = $false
    $historyForm.BackColor = [Drawing.Color]::FromArgb(15, 23, 42)
    $historyForm.Font = [Drawing.Font]::new(
        "Microsoft YaHei UI",
        [single]9
    )
    $historyForm.TopMost = $true

    $explanation = New-DarkLabel `
        -Text "“提前/人工或后台重置”只能描述时间特征，无法据此判断是否由 Tibo 或其他具体人员操作。" `
        -Location ([Drawing.Point]::new(14, 12)) `
        -Size ([Drawing.Size]::new(870, 30)) `
        -FontSize 8.5 `
        -Color ([Drawing.Color]::FromArgb(148, 163, 184))
    $list = New-Object Windows.Forms.ListView
    $list.Location = [Drawing.Point]::new(14, 47)
    $list.Size = [Drawing.Size]::new(870, 285)
    $list.View = [Windows.Forms.View]::Details
    $list.FullRowSelect = $true
    $list.GridLines = $true
    $list.HideSelection = $false
    $columnScale = $script:UiScale
    [void]$list.Columns.Add("检测时间", [int][Math]::Round(120 * $columnScale))
    [void]$list.Columns.Add("窗口", [int][Math]::Round(75 * $columnScale))
    [void]$list.Columns.Add("重置前", [int][Math]::Round(70 * $columnScale))
    [void]$list.Columns.Add("重置后", [int][Math]::Round(70 * $columnScale))
    [void]$list.Columns.Add("分类", [int][Math]::Round(245 * $columnScale))
    [void]$list.Columns.Add("观测方式", [int][Math]::Round(260 * $columnScale))

    if ($history.Count -eq 0) {
        $item = New-Object Windows.Forms.ListViewItem "—"
        [void]$item.SubItems.Add("—")
        [void]$item.SubItems.Add("—")
        [void]$item.SubItems.Add("—")
        [void]$item.SubItems.Add("尚未检测到额度重置")
        [void]$item.SubItems.Add("后台会继续监测")
        [void]$list.Items.Add($item)
    } else {
        foreach ($reset in $history) {
            $item = New-Object Windows.Forms.ListViewItem (
                Convert-ToQuotaLocalTime $reset.detectedAt "M-d HH:mm"
            )
            [void]$item.SubItems.Add([string]$reset.windowLabel)
            [void]$item.SubItems.Add("$(Format-QuotaPercent $reset.beforeRemainingPercent)%")
            [void]$item.SubItems.Add("$(Format-QuotaPercent $reset.afterRemainingPercent)%")
            [void]$item.SubItems.Add((Get-ResetKindLabel $reset.kind))
            $observation = if ([bool]$reset.observedAcrossGap) {
                if ([bool]$reset.possibleMultipleResets) {
                    "跨离线区间；前值为最后已知值；可能跨多次重置"
                } else {
                    "跨离线区间；前值为最后已知值"
                }
            } else {
                "连续采样"
            }
            [void]$item.SubItems.Add($observation)
            [void]$list.Items.Add($item)
        }
    }

    $historyForm.Controls.AddRange(@($explanation, $list))
    if ([Math]::Abs($script:UiScale - 1.0) -gt 0.01) {
        $historyForm.Scale(
            [Drawing.SizeF]::new(
                [single]$script:UiScale,
                [single]$script:UiScale
            )
        )
    }
    $historyForm.AutoScaleDimensions = [Drawing.SizeF]::new(
        [single]$script:RenderDpi,
        [single]$script:RenderDpi
    )
    $historyForm.AutoScaleMode = [Windows.Forms.AutoScaleMode]::Dpi
    $historyForm.add_FormClosed({
        $script:HistoryForm = $null
    })
    $script:HistoryForm = $historyForm
    $historyForm.Show()
    $historyForm.Activate()
}

function Sync-ResetNotification {
    param([object]$Reset)

    if ($null -eq $Reset) {
        $script:FirstNotificationCheck = $false
        return
    }

    $identity = Get-ResetIdentity $Reset
    $previousIdentity = [string]$script:TrayState.lastNotifiedResetId
    $shouldNotify = (
        -not $script:FirstNotificationCheck -and
        $identity -ne $previousIdentity
    )

    if ($script:FirstNotificationCheck) {
        if (
            $script:TrayStateWasPresent -and
            -not [string]::IsNullOrWhiteSpace($previousIdentity) -and
            $identity -ne $previousIdentity
        ) {
            $shouldNotify = $true
        }
        if ([string]::IsNullOrWhiteSpace([string]$script:TrayState.initializedAt)) {
            $script:TrayState.initializedAt = [DateTimeOffset]::Now.ToString("o")
        }
    }

    if ($identity -ne $previousIdentity) {
        $script:TrayState.lastNotifiedResetId = $identity
        Save-TrayState $script:TrayState
    }

    if ($shouldNotify -and -not $NoNotifications -and 'reset' -notin $script:muted) {
        $script:lastToast = Get-Date
        $notifyIcon.ShowBalloonTip(
            8000,
            "Codex 限额已重置",
            (Get-ResetNotificationText $Reset),
            [Windows.Forms.ToolTipIcon]::Info
        )
    }
    $script:FirstNotificationCheck = $false
}

function Update-QuotaUi {
    $snapshot = Get-QuotaSnapshot
    $script:LatestSnapshot = $snapshot
    $window = Get-DisplayQuotaWindow -Current @($snapshot.Current)

    $remaining = if ($null -eq $window) {
        $null
    } else {
        $window.remainingPercent
    }
    $band = Get-QuotaBand -Remaining $remaining -LiveData $snapshot.LiveData
    $accent = switch ($band) {
        "healthy" { [Drawing.Color]::FromArgb(74, 222, 128) }
        "warning" { [Drawing.Color]::FromArgb(251, 191, 36) }
        "critical" { [Drawing.Color]::FromArgb(248, 113, 113) }
        default { [Drawing.Color]::FromArgb(148, 163, 184) }
    }

    $newIcon = New-QuotaTrayIcon `
        -Remaining $remaining `
        -LiveData $snapshot.LiveData `
        -PixelSize $script:IconPixelSize
    $oldIcon = $notifyIcon.Icon
    $notifyIcon.Icon = $newIcon
    if ($null -ne $oldIcon) {
        $oldIcon.Dispose()
    }

    $tooltip = New-QuotaTooltipText $snapshot
    $notifyIcon.Text = $tooltip
    $menuStatus.Text = $tooltip
    $remainingLabel.ForeColor = $accent

    if ($null -eq $window) {
        $remainingLabel.Text = "--%"
        $remainingWindowLabel.Text = "尚无额度样本"
    } else {
        $remainingLabel.Text = "$(Format-QuotaPercent $remaining)%"
        $windowLabel = if ([string]::IsNullOrWhiteSpace([string]$window.windowLabel)) {
            "限额窗口"
        } else {
            [string]$window.windowLabel
        }
        $remainingWindowLabel.Text = "$windowLabel · $(Convert-ToQuotaLocalTime $window.sampledAt "HH:mm") 更新"
    }

    if ($snapshot.LiveData) {
        $statusLabel.Text = "● 记录器在线 · $($snapshot.ServiceSource) · Codex 关闭后仍继续监测"
        $statusLabel.ForeColor = [Drawing.Color]::FromArgb(74, 222, 128)
    } elseif ($snapshot.RecorderReachable) {
        $statusLabel.Text = "● 记录器在线，但当前采样异常 · 显示最后已知值"
        $statusLabel.ForeColor = [Drawing.Color]::FromArgb(251, 191, 36)
    } else {
        $statusLabel.Text = "● 后台记录器离线 · 显示磁盘中的最后已知值"
        $statusLabel.ForeColor = [Drawing.Color]::FromArgb(148, 163, 184)
    }

    $windowLines = New-Object "System.Collections.Generic.List[string]"
    foreach ($currentWindow in @(
        $snapshot.Current |
            Where-Object { $null -ne $_ } |
            Sort-Object @{ Expression = { [double]$_.windowMinutes } }
    )) {
        $label = if ([string]::IsNullOrWhiteSpace([string]$currentWindow.windowLabel)) {
            "限额窗口"
        } else {
            [string]$currentWindow.windowLabel
        }
        $value = Format-QuotaPercent $currentWindow.remainingPercent
        $resetAt = Convert-ToQuotaLocalTime $currentWindow.resetsAtIso
        $windowLines.Add("$label  剩余 $value%  ·  计划重置 $resetAt")
    }
    if ($windowLines.Count -eq 0) {
        $windowLines.Add("尚无样本；后台取得额度后会自动显示。")
    }
    $windowsValueLabel.Text = [string]::Join([Environment]::NewLine, $windowLines)

    $reset = $snapshot.LatestReset
    if ($null -eq $reset) {
        $resetValueLabel.Text = "尚未检测到；发生重置后会在这里保留重置前最后剩余额度。"
    } else {
        $label = if ([string]::IsNullOrWhiteSpace([string]$reset.windowLabel)) {
            "限额窗口"
        } else {
            [string]$reset.windowLabel
        }
        $before = Format-QuotaPercent $reset.beforeRemainingPercent
        $after = Format-QuotaPercent $reset.afterRemainingPercent
        $kind = Get-ResetKindLabel $reset.kind
        if ([bool]$reset.observedAcrossGap) {
            $resetValueLabel.Text = "$label  $before% → $after%  ·  $kind`r`n跨离线区间：$before% 为重置前最后已知值。"
        } else {
            $resetValueLabel.Text = "$label  $before% → $after%  ·  $kind`r`n连续采样于 $(Convert-ToQuotaLocalTime $reset.detectedAt)"
        }
    }

    $script:muted = @()
    $autoLabel.Text = '自动化 · 无法确认额度状态'
    if ($snapshot.RecorderReachable -and $snapshot.Automation -and $snapshot.Automation.PSObject.Properties['settings'] -and $snapshot.Automation.settings) {
        $a = $snapshot.Automation
        $script:muted = @($a.settings.mute)
        foreach ($k in 'resume','warm','paused') { $toggles[$k].Checked = $a.settings.$k }
        $on = @('关','开')
        $next = if ($a.next) { [DateTimeOffset]::FromUnixTimeMilliseconds($a.next).LocalDateTime.ToString('HH:mm:ss') } else { '—' }
        $last = '暂无执行记录'
        if ($a.events.Count) {
            $e = $a.events[0]
            $last = [DateTimeOffset]::FromUnixTimeSeconds($e.time).LocalDateTime.ToString('HH:mm') + ' ' + $e.text
            if (!$script:IsPreview -and !$NoNotifications -and $script:cursor -ne $e.id -and $e.type -notin $script:muted -and $e.type -notin 'intent','submitted' -and ([DateTimeOffset]::Now.ToUnixTimeSeconds()-$e.time) -lt 60 -and ((Get-Date)-$script:lastToast).TotalSeconds -gt 20) {
                $notifyIcon.ShowBalloonTip(5000,'Codex 自动化',$last,[Windows.Forms.ToolTipIcon]::Info)
                $script:lastToast = Get-Date
            }
            $script:cursor = $e.id
        }
        $autoLabel.Text = "续跑 $($on[[int]$a.settings.resume])    激活 $($on[[int]$a.settings.warm])    待恢复 $($a.jobs.Count)    下次检查 $next`r`n$($a.status)`r`n$(Truncate-QuotaText $last 33)"
    }
    if (-not $script:IsPreview) {
        Sync-ResetNotification $reset
    }
}

function Stop-QuotaTray {
    if ($script:Closing) {
        return
    }
    $script:Closing = $true
    $timer.Stop()
    $notifyIcon.Visible = $false
    if (
        $null -ne $script:HistoryForm -and
        -not $script:HistoryForm.IsDisposed
    ) {
        $script:HistoryForm.Close()
    }
    $card.Hide()
    [Windows.Forms.Application]::ExitThread()
}

$card.add_FormClosing({
    param($sender, $eventArgs)
    if (
        -not $script:Closing -and
        $eventArgs.CloseReason -eq [Windows.Forms.CloseReason]::UserClosing
    ) {
        $eventArgs.Cancel = $true
        Hide-QuotaCard
    }
})
$card.add_KeyDown({
    param($sender, $eventArgs)
    if ($eventArgs.KeyCode -eq [Windows.Forms.Keys]::Escape) {
        Hide-QuotaCard
        $eventArgs.Handled = $true
    }
})
$notifyIcon.add_MouseClick({
    param($sender, $eventArgs)
    if ($eventArgs.Button -eq [Windows.Forms.MouseButtons]::Left) {
        Toggle-QuotaCard
    }
})
$notifyIcon.add_BalloonTipClicked({
    Show-QuotaCard
})
$menuToggle.add_Click({ Toggle-QuotaCard })
$menuRefresh.add_Click({ Request-QuotaSample })
$menuCopy.add_Click({ Copy-QuotaSummary })
$menuHistory.add_Click({ Show-ResetHistory })
$menuExit.add_Click({ Stop-QuotaTray })
$refreshButton.add_Click({ Request-QuotaSample })
$copyButton.add_Click({ Copy-QuotaSummary })

$hotKeyWindow = $null
if ($script:IsPreview) {
    $shortcutProperty = $script:TrayState.PSObject.Properties[
        "activeShortcut"
    ]
    $previewShortcut = if ($null -ne $shortcutProperty) {
        [string]$shortcutProperty.Value
    } else {
        ""
    }
    if ([string]::IsNullOrWhiteSpace($previewShortcut)) {
        $previewShortcut = "Ctrl+Alt+Q"
    }
    $shortcutLabel.Text = "$previewShortcut 显示/隐藏"
    $menuShortcut.Text = "快捷键：$previewShortcut"
} else {
    $hotKeyWindow = New-Object QuotaTrayHotKeyWindow
    if ($hotKeyWindow.Registered) {
        $shortcutLabel.Text = "$($hotKeyWindow.ShortcutText) 显示/隐藏"
        $menuShortcut.Text = "快捷键：$($hotKeyWindow.ShortcutText)"
        $hotKeyWindow.add_HotKeyPressed({
            try {
                Toggle-QuotaCard
            } catch {
                $notifyIcon.ShowBalloonTip(
                    2500,
                    "无法显示额度卡片",
                    $_.Exception.Message,
                    [Windows.Forms.ToolTipIcon]::Warning
                )
            }
        })
    } else {
        $shortcutLabel.Text = "没有可用的全局快捷键"
        $shortcutLabel.ForeColor = [Drawing.Color]::FromArgb(251, 191, 36)
        $menuShortcut.Text = "全局快捷键均被其他程序占用"
    }
    $activeShortcut = if ($hotKeyWindow.Registered) {
        $hotKeyWindow.ShortcutText
    } else {
        $null
    }
    $script:TrayState |
        Add-Member `
            -NotePropertyName activeShortcut `
            -NotePropertyValue $activeShortcut `
            -Force
    $script:TrayState |
        Add-Member `
            -NotePropertyName dpiMode `
            -NotePropertyValue $script:DpiMode `
            -Force
    $script:TrayState |
        Add-Member `
            -NotePropertyName renderDpi `
            -NotePropertyValue $script:RenderDpi `
            -Force
    $script:TrayState |
        Add-Member `
            -NotePropertyName scalePercent `
            -NotePropertyValue ([int][Math]::Round($script:UiScale * 100)) `
            -Force
    $script:TrayState |
        Add-Member `
            -NotePropertyName iconPixels `
            -NotePropertyValue $script:IconPixelSize `
            -Force
    Save-TrayState $script:TrayState
}

$timer = New-Object Windows.Forms.Timer
$timer.Interval = $PollSeconds * 1000
$timer.add_Tick({
    try {
        Update-QuotaUi
    } catch {
        $notifyIcon.Text = Truncate-QuotaText "Codex 额度：托盘刷新失败"
    }
})

try {
    Update-QuotaUi
    if (-not [string]::IsNullOrWhiteSpace($RenderPreviewPath)) {
        $previewPath = [IO.Path]::GetFullPath($RenderPreviewPath)
        $previewDirectory = Split-Path -Parent $previewPath
        if (-not [string]::IsNullOrWhiteSpace($previewDirectory)) {
            $null = New-Item -ItemType Directory -Path $previewDirectory -Force
        }
        $card.Location = [Drawing.Point]::new(-32000, -32000)
        $card.Show()
        [Windows.Forms.Application]::DoEvents()
        $card.PerformLayout()
        $preview = [Drawing.Bitmap]::new(
            $card.Width,
            $card.Height,
            [Drawing.Imaging.PixelFormat]::Format32bppArgb
        )
        $preview.SetResolution(
            [single]$script:RenderDpi,
            [single]$script:RenderDpi
        )
        $bounds = [Drawing.Rectangle]::new(
            0,
            0,
            $card.Width,
            $card.Height
        )
        $card.DrawToBitmap($preview, $bounds)
        $preview.Save($previewPath, [Drawing.Imaging.ImageFormat]::Png)
        $preview.Dispose()
        Write-Output (
            "Tray preview rendered: $previewPath " +
            "($($card.Width)x$($card.Height) px, " +
            "$($script:RenderDpi) DPI, $($script:DpiMode))"
        )
        return
    }
    $timer.Start()
    if ($OpenCard) {
        Show-QuotaCard
    }
    [Windows.Forms.Application]::Run()
} finally {
    $script:Closing = $true
    $timer.Stop()
    $timer.Dispose()
    if ($null -ne $hotKeyWindow) {
        $hotKeyWindow.Dispose()
    }
    $notifyIcon.Visible = $false
    if ($null -ne $notifyIcon.Icon) {
        $notifyIcon.Icon.Dispose()
    }
    $notifyIcon.Dispose()
    $contextMenu.Dispose()
    $card.Dispose()
    if (-not $script:IsPreview -and (Test-Path -LiteralPath $trayPidFile)) {
        try {
            $pidText = (Get-Content -Raw -LiteralPath $trayPidFile).Trim()
            if ($pidText -eq [string]$PID) {
                Remove-Item -LiteralPath $trayPidFile -Force
            }
        } catch {
            # A stale PID file is validated before any future stop operation.
        }
    }
    $mutex.ReleaseMutex()
    $mutex.Dispose()
}
