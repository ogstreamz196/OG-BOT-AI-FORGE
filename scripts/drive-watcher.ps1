# OG-BOT drive watcher
# Runs hidden from your Windows Startup folder (installed by install-autostart.bat).
# Every 5 seconds it looks for a drive containing "OFFLINE AI\OG-BOT\launch-hub.bat".
# When that drive is plugged in (or is already in at sign-in) it runs the launcher once.
# Unplug and plug in again to relaunch. Nothing here uses the internet.
# Undocking (the drive goes away) switches back by itself: the drive's leftover processes stop and,
# if this computer has its own OG-BOT install (1-click setup, option T), its AI mode starts.

$ErrorActionPreference = 'SilentlyContinue'
$relative = 'OFFLINE AI\OG-BOT\launch-hub.bat'
$localLauncher = Join-Path $env:LOCALAPPDATA 'OG-BOT\OFFLINE AI\OG-BOT\launch-hub.bat'

# Only one watcher at a time.
$created = $false
$mutex = New-Object System.Threading.Mutex($true, 'Local\OG-BOT-Drive-Watcher', [ref]$created)
if (-not $created) { exit }

$seen = @{}
while ($true) {
  $present = @{}
  foreach ($d in [System.IO.DriveInfo]::GetDrives()) {
    if (-not $d.IsReady) { continue }
    $launcher = Join-Path $d.RootDirectory.FullName $relative
    if (Test-Path -LiteralPath $launcher) {
      $present[$d.Name] = $true
      if (-not $seen.ContainsKey($d.Name)) {
        Start-Process -FilePath $launcher -ArgumentList 'auto' -WorkingDirectory (Split-Path $launcher) -WindowStyle Minimized
      }
    }
  }
  $gone = @($seen.Keys | Where-Object { -not $present.ContainsKey($_) })
  if ($gone.Count -gt 0) {
    # Undocked: stop what was running from the drive, then switch this computer's own AI mode on.
    foreach ($root in $gone) {
      Get-CimInstance Win32_Process | Where-Object {
        $_.ProcessId -ne $PID -and (
          ($_.ExecutablePath -and $_.ExecutablePath.StartsWith($root, [StringComparison]::OrdinalIgnoreCase)) -or
          ($_.CommandLine -and $_.CommandLine.IndexOf((Join-Path $root 'OFFLINE AI'), [StringComparison]::OrdinalIgnoreCase) -ge 0))
      } | ForEach-Object { Stop-Process -Id $_.ProcessId -Force }
    }
    if ($present.Count -eq 0 -and (Test-Path -LiteralPath $localLauncher)) {
      Start-Sleep -Seconds 3
      Start-Process -FilePath $localLauncher -ArgumentList 'auto' -WorkingDirectory (Split-Path $localLauncher) -WindowStyle Minimized
    }
  }
  $seen = $present
  Start-Sleep -Seconds 5
}
