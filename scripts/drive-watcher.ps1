# OG-BOT drive watcher
# Runs hidden from your Windows Startup folder (installed by install-autostart.bat).
# Every 5 seconds it looks for a drive containing "OFFLINE AI\OG-BOT\launch-hub.bat".
# When that drive is plugged in (or is already in at sign-in) it runs the launcher once.
# Unplug and plug in again to relaunch. Nothing here uses the internet.
# Undocking (the drive goes away) switches back by itself: the drive's leftover processes stop and,
# if this computer has its own OG-BOT install (1-click setup, option T), its AI mode starts.
# Every minute it also checks the drive server answers. Down two checks in a row (crashed or hung),
# it starts it again (launch-hub.bat server: no window opens).
# Pocket 4 home (1-click setup, option P): %LOCALAPPDATA%\OG-BOT\home.txt names the folder everything was
# moved to (the GAMES drive, OFFLINE FORGE\OG BOT). Then the drive is ignored: OG-BOT runs from there at sign-in,
# docked or not (the server finds the RTX 5080 itself), and is restarted if it stops answering.

$ErrorActionPreference = 'SilentlyContinue'
$relative = 'OFFLINE AI\OG-BOT\launch-hub.bat'
$localLauncher = Join-Path $env:LOCALAPPDATA 'OG-BOT\OFFLINE AI\OG-BOT\launch-hub.bat'
$homeLauncher = $null
$homeFile = Join-Path $env:LOCALAPPDATA 'OG-BOT\home.txt'
if (Test-Path -LiteralPath $homeFile) {
  $h = (Get-Content -LiteralPath $homeFile -TotalCount 1).Trim()
  if ($h) { $homeLauncher = Join-Path $h 'OG-BOT\launch-hub.bat' }
}

# Only one watcher at a time.
$created = $false
$mutex = New-Object System.Threading.Mutex($true, 'Local\OG-BOT-Drive-Watcher', [ref]$created)
if (-not $created) { exit }

$seen = @{}
$lastCheck = Get-Date
$misses = 0

if ($homeLauncher) {
  # Pocket 4 home: start it once (unless it's already up), then only keep it running.
  $up = $false
  try { $null = Invoke-WebRequest -UseBasicParsing -TimeoutSec 5 -Uri 'http://127.0.0.1:11500/og/status'; $up = $true } catch { }
  if (-not $up -and (Test-Path -LiteralPath $homeLauncher)) {
    Start-Process -FilePath $homeLauncher -ArgumentList 'auto' -WorkingDirectory (Split-Path $homeLauncher) -WindowStyle Minimized
  }
  while ($true) {
    Start-Sleep -Seconds 60
    if (-not (Test-Path -LiteralPath $homeLauncher)) { continue }
    $up = $false
    try { $null = Invoke-WebRequest -UseBasicParsing -TimeoutSec 5 -Uri 'http://127.0.0.1:11500/og/status'; $up = $true } catch { }
    if ($up) { $misses = 0 } else { $misses++ }
    if ($misses -ge 2) {
      $misses = 0
      Start-Process -FilePath $homeLauncher -ArgumentList 'server' -WorkingDirectory (Split-Path $homeLauncher) -WindowStyle Minimized
    }
  }
}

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
  if (((Get-Date) - $lastCheck).TotalSeconds -ge 60) {
    $lastCheck = Get-Date
    $active = @($present.Keys | ForEach-Object { Join-Path $_ $relative })
    if ($active.Count -eq 0 -and (Test-Path -LiteralPath $localLauncher)) { $active = @($localLauncher) }
    if ($active.Count -gt 0) {
      $up = $false
      try { $null = Invoke-WebRequest -UseBasicParsing -TimeoutSec 5 -Uri 'http://127.0.0.1:11500/og/status'; $up = $true } catch { }
      if ($up) { $misses = 0 } else { $misses++ }
      if ($misses -ge 2) {
        $misses = 0
        Start-Process -FilePath $active[0] -ArgumentList 'server' -WorkingDirectory (Split-Path $active[0]) -WindowStyle Minimized
      }
    }
  }
  Start-Sleep -Seconds 5
}
