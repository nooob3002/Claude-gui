# create-shortcut.ps1 — creates a Desktop shortcut "Claude GUI" that launches
# the app directly via electron.exe (no console window).

$appDir   = Split-Path -Parent $MyInvocation.MyCommand.Path
$electron = Join-Path $appDir "node_modules\electron\dist\electron.exe"

if (-not (Test-Path $electron)) {
    Write-Host "electron.exe not found. Run install.bat first." -ForegroundColor Red
    exit 1
}

$desktop = [Environment]::GetFolderPath("Desktop")
$lnkPath = Join-Path $desktop "Claude GUI.lnk"

$ws = New-Object -ComObject WScript.Shell
$sc = $ws.CreateShortcut($lnkPath)
$sc.TargetPath       = $electron
$sc.Arguments        = '"' + $appDir + '"'
$sc.WorkingDirectory = $appDir
$sc.IconLocation     = $electron
$sc.Description       = "Claude GUI"
$sc.Save()

Write-Host "Shortcut created:" -ForegroundColor Green
Write-Host "  $lnkPath"
Write-Host "Double-click 'Claude GUI' on your Desktop to launch (no console)."
