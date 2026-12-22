"""
OG BOT one-time clean-up of the Pocket 4's C: drive (kit 1.9.19).

The owner, 2026-12-22, asked to clear these five leftovers: "Yes clear". Nothing else is ever touched:
  1. Android Studio's build cache   .gradle\\caches, .gradle\\daemon, .gradle\\wrapper\\dists (settings stay)
  2. crash files                    %LOCALAPPDATA%\\CrashDumps
  3. npm's download cache           %LOCALAPPDATA%\\npm-cache\\_cacache and _logs (npx programs stay)
  4. the recycle bin of the system drive
  5. Windows.old, the previous Windows: needs an administrator, so a one-click file goes on the desktop. It looks for
     personal files first and clears nothing if it finds any; Windows' own Disk Cleanup does the clearing.
"""
import json
import os
import shutil
import stat
import subprocess
import time

BAT = "OG BOT clear old Windows.bat"
BAT_TEXT = r"""@echo off
title OG BOT clear old Windows
rem Clears Windows.old, the previous Windows. Looks for personal files first and stops if there are any.
net session >nul 2>&1
if not errorlevel 1 goto admin
set "OGME=%~f0"
powershell -NoProfile -Command "Start-Process -FilePath $env:OGME -Verb RunAs"
if errorlevel 1 echo You need to click Yes when Windows asks. Double-click this file to try again.
if errorlevel 1 pause
exit /b
:admin
powershell -NoProfile -ExecutionPolicy Bypass -File "@PS1@"
if errorlevel 2 goto failed
echo.
echo  This file removes itself.
echo.
pause
(goto) 2>nul & del "%~f0"
:failed
echo.
echo  That didn't work. Take a photo of this window and send it to Claude.
echo.
pause
"""
PS1 = r"""param([string]$Old = (Join-Path $env:SystemDrive 'Windows.old'), [string]$Report = (Join-Path $PSScriptRoot 'windows-old.json'), [switch]$LookOnly)
$ErrorActionPreference = 'Stop'
$script:n = 0; $script:bytes = 0L; $script:shut = 0; $script:where = @{}
function Save($state, $freed) {
  @{ state = $state; files = $script:n; gb = [math]::Round($script:bytes / 1e9, 2); unreadable = $script:shut; freed_gb = $freed; at = [DateTimeOffset]::UtcNow.ToUnixTimeSeconds() } |
    ConvertTo-Json -Compress | Set-Content -LiteralPath $Report -Encoding Ascii
}
function IsLink($i) { $i.LinkType -in 'Junction', 'SymbolicLink' }  # OneDrive's folders are special too, and do count
function Note($f, $top) {
  if ($f.Name -match '^(desktop\.ini|thumbs\.db|ntuser.*|\.DS_Store)$' -or $f.Extension -match '^\.(lnk|url)$') { return }
  $script:n++; $script:bytes += $f.Length; $script:where[$top] = 1 + [int]$script:where[$top]
}
function Look($dir, $top) {
  $todo = New-Object System.Collections.Stack
  $todo.Push($dir)
  while ($todo.Count) {
    $d = $todo.Pop()
    try { $inside = @(([IO.DirectoryInfo]$d).GetFileSystemInfos()) } catch { $script:shut++; $script:where["$top (Windows won't open it)"] = 1; continue }
    foreach ($i in $inside) {
      if (IsLink $i) { continue }
      if ($i -is [IO.DirectoryInfo]) { $todo.Push($i.FullName) } else { Note $i $top }
    }
  }
}
if (-not (Test-Path -LiteralPath $Old)) { Save 'gone' 0; Write-Host ' The old Windows is already gone.'; exit 0 }
Write-Host ' Looking for personal files in the old Windows. This can take a few minutes...'
$usual = 'Windows', 'Program Files', 'Program Files (x86)', 'Program Files (Arm)', 'ProgramData', 'PerfLogs', 'Recovery', 'Documents and Settings', '$Recycle.Bin', 'System Volume Information', 'Config.Msi', 'MSOCache', '$WinREAgent', 'Users'
foreach ($i in ([IO.DirectoryInfo]$Old).GetFileSystemInfos()) {
  if ((IsLink $i) -or $usual -contains $i.Name) { continue }
  if ($i -is [IO.DirectoryInfo]) { Look $i.FullName $i.FullName }
  elseif ($i.Extension -notin '.sys', '.log', '.tmp', '.dat', '.bak') { Note $i $i.FullName }
}
$users = Join-Path $Old 'Users'
if (Test-Path -LiteralPath $users) {
  foreach ($p in ([IO.DirectoryInfo]$users).GetFileSystemInfos()) {
    if ((IsLink $p) -or $p -isnot [IO.DirectoryInfo] -or $p.Name -in 'Default', 'Default User', 'All Users') { continue }
    try { $own = @($p.GetFileSystemInfos()) } catch { $script:shut++; $script:where["$($p.FullName) (Windows won't open it)"] = 1; continue }
    foreach ($i in $own) {
      if ((IsLink $i) -or $i.Name -eq 'AppData' -or $i.Name.StartsWith('.')) { continue }
      if ($i -is [IO.DirectoryInfo]) { Look $i.FullName $i.FullName } else { Note $i $i.FullName }
    }
  }
}
if ($script:n -or $script:shut) {
  Save 'found' $null
  Write-Host ''
  Write-Host (" Stopped: there are {0} personal files ({1:N2} GB) in the old Windows. Nothing was cleared." -f $script:n, ($script:bytes / 1e9)) -ForegroundColor Yellow
  $script:where.GetEnumerator() | Sort-Object Value -Descending | Select-Object -First 10 | ForEach-Object { Write-Host "   $($_.Key)" }
  Write-Host ' Claude has been told, and will ask you what to do.'
  exit 1
}
if ($LookOnly) { Save 'clean' $null; exit 0 }
Write-Host ' No personal files. Windows is clearing it now: up to 20 minutes. Leave this window open.'
try {
  $free = (Get-PSDrive $env:SystemDrive.TrimEnd(':')).Free
  $caches = 'HKLM:\SOFTWARE\Microsoft\Windows\CurrentVersion\Explorer\VolumeCaches'
  $job = Join-Path $caches 'Previous Installations'
  if (-not (Test-Path -LiteralPath $job)) { throw 'Disk Cleanup has no entry for the previous Windows.' }
  Get-ChildItem -LiteralPath $caches | ForEach-Object { Remove-ItemProperty -LiteralPath $_.PSPath -Name StateFlags0719 -ErrorAction SilentlyContinue }
  New-ItemProperty -LiteralPath $job -Name StateFlags0719 -Value 2 -PropertyType DWord -Force | Out-Null
  $c = Start-Process -FilePath (Join-Path $env:SystemRoot 'System32\cleanmgr.exe') -ArgumentList '/sagerun:719' -PassThru
  $until = (Get-Date).AddMinutes(20)
  while ((Get-Date) -lt $until -and (Test-Path -LiteralPath $Old) -and -not $c.HasExited) { Start-Sleep 5 }
  Start-Sleep 5
  Remove-ItemProperty -LiteralPath $job -Name StateFlags0719 -ErrorAction SilentlyContinue
  $won = [math]::Round(((Get-PSDrive $env:SystemDrive.TrimEnd(':')).Free - $free) / 1e9, 1)
  if (Test-Path -LiteralPath $Old) {
    if ($won -lt 5) { throw "Disk Cleanup left it there ($won GB freed)." }
    Save 'mostly' $won
  } else { Save 'gone' $won }
  Write-Host " Done. $won GB freed."
  exit 0
} catch {
  Save 'failed' $null
  Write-Host " $_"
  exit 2
}
"""


def long_path(p: str) -> str:
    """Build caches go past Windows' 260 characters."""
    return "\\\\?\\" + os.path.abspath(p) if os.name == "nt" and not p.startswith("\\\\") else p


def leftovers(env) -> dict[str, list[str]]:
    """The approved folders by label, whole paths only. Pure + tested."""
    home, local = env.get("USERPROFILE") or "", env.get("LOCALAPPDATA") or ""
    out: dict[str, list[str]] = {}
    if home:
        out["gradle"] = [os.path.join(home, ".gradle", *p) for p in (("caches",), ("daemon",), ("wrapper", "dists"))]
    if local:
        out["crash_files"] = [os.path.join(local, "CrashDumps")]
        out["npm"] = [os.path.join(local, "npm-cache", p) for p in ("_cacache", "_logs")]
    return out


def is_link(p: str) -> bool:
    try:
        st = os.lstat(p)
    except OSError:
        return False
    return stat.S_ISLNK(st.st_mode) or bool(getattr(st, "st_file_attributes", 0) & 0x400)


def size_of(p: str) -> int:
    total = 0
    for d, dirs, files in os.walk(p):
        dirs[:] = [x for x in dirs if not is_link(os.path.join(d, x))]
        for f in files:
            try:
                total += os.lstat(os.path.join(d, f)).st_size
            except OSError:
                pass
    return total


def clear_folder(p: str) -> int:
    """Remove a folder, never what a link in it points to. Returns the bytes freed. Tested."""
    if is_link(p) or not os.path.isdir(p):
        return 0
    p = long_path(p)
    before = size_of(p)

    def again(fn, path, _):
        try:
            os.chmod(path, stat.S_IWRITE)  # read-only files
            fn(path)
        except OSError:
            pass                           # in use: stays
    shutil.rmtree(p, onerror=again)
    return before - (size_of(p) if os.path.isdir(p) else 0)


def empty_bin(drive: str, run=subprocess.run) -> int:
    """Empty one drive's recycle bin with Windows' own command. Its own process with a time limit: asked from inside the
    drive server it never came back on the Pocket (kit 1.9.20). Returns the bytes freed."""
    letter = drive[:1]
    before = shutil.disk_usage(drive + os.sep).free
    r = run(["powershell", "-NoProfile", "-NonInteractive", "-Command",
             f"$ErrorActionPreference='Stop'; try {{ Clear-RecycleBin -DriveLetter {letter} -Force -Confirm:$false }} catch {{ exit 1 }}"],
            capture_output=True, timeout=900, creationflags=0x08000000)
    freed = max(0, shutil.disk_usage(drive + os.sep).free - before)
    if r.returncode and not freed:  # Windows also says "failed" for a bin that's already empty: then the folder is tiny
        left = size_of(os.path.join(drive + os.sep, "$Recycle.Bin"))
        if left > 1_000_000:
            raise OSError("Windows didn't empty it")
    return freed


def read(path: str) -> dict:
    try:
        with open(path, encoding="utf-8-sig") as f:
            d = json.load(f)
        return d if isinstance(d, dict) else {}
    except (OSError, ValueError):
        return {}


class Clearer:
    """Each leftover once: what the owner's apps save there later is theirs."""

    def __init__(self, logs: str, env, desk: str, running, log=print, bin_=empty_bin):
        self.logs, self.env, self.desk, self.running, self.log, self.bin = logs, env, desk, running, log, bin_
        self.saved, self.old_report = os.path.join(logs, "cleared.json"), os.path.join(logs, "windows-old.json")

    def save(self, d: dict) -> None:
        os.makedirs(self.logs, exist_ok=True)
        with open(self.saved + ".part", "w", encoding="utf-8") as f:
            json.dump(d, f)
        os.replace(self.saved + ".part", self.saved)

    def step(self) -> bool:
        """One round. True when nothing is left to do."""
        d = read(self.saved)
        done = d.setdefault("freed_gb", {})
        jobs = {k: (lambda ps=ps: sum(clear_folder(p) for p in ps)) for k, ps in leftovers(self.env).items()}
        jobs["recycle_bin"] = lambda: self.bin(self.env.get("SystemDrive") or "C:")
        waiting = []
        notes = d["notes"] = {}
        for label, job in jobs.items():
            if label in done:
                continue
            self.save({**d, "doing": label})  # shows where it is, and where it stopped
            if label == "gradle" and self.running(("java.exe", "studio64.exe", "gradle.exe")) or label == "npm" and self.running(("npm.exe",)):
                waiting.append(label)  # it's being used: later
                continue
            try:
                done[label] = round(job() / 1e9, 1)
                self.log(f"Cleared from C: {label.replace('_', ' ')} ({done[label]} GB)")
            except Exception as e:  # noqa: BLE001
                waiting.append(label)
                notes[label] = f"{type(e).__name__} {getattr(e, 'winerror', None) or ''}".strip()
                self.log(f"Clearing {label}: {type(e).__name__}; trying again soon")
        d["waiting"], d["at"] = waiting, int(time.time())
        self.save(d)
        try:
            d["windows_old"] = self.windows_old()
        except OSError as e:
            d["windows_old"] = {"state": "no file on the desktop yet"}
            notes["windows_old"] = f"{type(e).__name__} {getattr(e, 'winerror', None) or ''}".strip()
        self.save(d)
        return not waiting and d["windows_old"].get("state") in ("gone", "mostly", "found")

    def windows_old(self) -> dict:
        """Where Windows.old stands; keeps the one-click file on the desktop until it has done its job."""
        rep, bat = read(self.old_report), os.path.join(self.desk, BAT) if self.desk else ""
        there = os.path.isdir(os.path.join((self.env.get("SystemDrive") or "C:") + os.sep, "Windows.old"))
        if not there:
            rep = {**rep, "state": "gone"}
        if rep.get("state") in ("gone", "mostly", "found"):
            if bat and os.path.exists(bat) and time.time() - (rep.get("at") or 0) > 600:  # its window may still be open
                os.remove(bat)
            return rep
        if bat and not os.path.exists(bat):
            ps1 = os.path.join(self.logs, "clear-windows-old.ps1")
            os.makedirs(self.logs, exist_ok=True)
            with open(ps1, "w", encoding="ascii", newline="\r\n") as f:
                f.write(PS1)
            with open(bat, "w", encoding="ascii", newline="\r\n") as f:
                f.write(BAT_TEXT.replace("@PS1@", ps1))
            self.log(f"Desktop: double-click '{BAT}' once and click Yes")
        return {**rep, "state": rep.get("state") or "waiting for one click", "file": bool(bat and os.path.exists(bat))}
