param([switch]$CheckOnly,[string]$Backup)
$ErrorActionPreference='Stop'
$root=Split-Path -Parent $PSScriptRoot
if (!$Backup) { $Backup=Join-Path $root '..\..\work\backup121' }
$Backup=(Resolve-Path -LiteralPath $Backup).Path
if ((Get-Content -Encoding UTF8 -Raw -LiteralPath (Join-Path $Backup 'package.json') | ConvertFrom-Json).version -ne '1.2.1'){throw 'Expected v1.2.1 backup'}
foreach($part in @('scripts\install-autostart.ps1','tray\quota-tray.ps1','src\app.js','package-lock.json')){
 if(!(Test-Path -LiteralPath (Join-Path $Backup $part))){throw "Missing $part"}
}
if($CheckOnly){Write-Output 'Backup ready';return}
$target=Join-Path (Split-Path -Parent $root) ('quota-restored-'+(Get-Date -Format yyyyMMddHHmmss))
if(Test-Path -LiteralPath $target){throw 'Target exists'}
Copy-Item -LiteralPath $Backup -Destination $target -Recurse
& powershell.exe -NoProfile -ExecutionPolicy Bypass -File (Join-Path $target 'scripts\install-autostart.ps1')
if($LASTEXITCODE -ne 0){throw 'Installation failed'}
if((Invoke-RestMethod http://127.0.0.1:47831/healthz).version -ne '1.2.1'){throw 'Check task paths'}
Write-Output "Restored v1.2.1 in $target. Quota history retained."
