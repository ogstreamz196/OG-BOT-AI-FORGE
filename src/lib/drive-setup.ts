/**
 * One-click drive setup: a single Windows .bat that carries the whole drive kit inside it.
 * Double-click it from anywhere (the drive itself, Downloads, the desktop):
 *   1. finds the drive: the one it's on, else any drive with an "OFFLINE AI" folder, else asks;
 *   2. writes every kit file into <drive>:\OFFLINE AI\OG-BOT\ (exact bytes, via certutil);
 *   3. turns on plug-in autostart for this laptop (no admin needed);
 *   4. starts OG-BOT now if it isn't already running.
 * Option T sets up THIS computer on its own (no drive) in %LOCALAPPDATA%\\OG-BOT: Ollama and Python via
 * winget, desktop icons OG BOT AI MODE / AI OFF, optional start with Windows (the Intel PC).
 * Option P moves everything off the drive onto the Pocket 4 for good (E:\\OFFLINE FORGE\\OG BOT): updates the drive's kit,
 * then runs og-drive-server.py --move-home (newest ComfyUI and Ollama, only the roster and image models, then
 * home.txt so the watcher runs it from there and ignores the drive). The Pocket's server also does this itself. Docked or not, the server finds the RTX 5080 itself.
 * Never touches og-drive.json (the pairing file) or anything else on the drive.
 */
export const SETUP_NAME = "SETUP-OG-BOT-DRIVE.bat";

const b64 = (s: string) => {
  const bytes = new TextEncoder().encode(s.replace(/\r?\n/g, "\r\n"));
  let bin = "";
  bytes.forEach((b) => (bin += String.fromCharCode(b)));
  return btoa(bin);
};

const safeName = (n: string) => n.replace(/[^A-Za-z0-9._-]/g, "_");

export function driveSetupBatch(files: { name: string; content: string }[], version = "0"): string {
  const letters = "D E F G H I J K L M N O P Q R S T U V W X Y Z C";
  const L = [
    "@echo off",
    `title OG-BOT drive setup (kit ${version})`,
    "setlocal",
    "echo.",
    `echo   OG-BOT drive setup (kit ${version})`,
    "echo   ===================================",
    "echo.",
    'set "D="',
    'set "MODE=drive"',
    'set "HOMEF=%LOCALAPPDATA%\\OG-BOT\\home.txt"',
    'set "HOMEDIR=E:\\OFFLINE FORGE\\OG BOT"',
    'if exist "%HOMEF%" set /p HOMEDIR=<"%HOMEF%"',
    'if exist "%~d0\\OFFLINE AI\\" set "D=%~d0"',
    `if not defined D for %%L in (${letters}) do if not defined D if exist "%%L:\\OFFLINE AI\\" set "D=%%L:"`,
    "echo   D = the drive (it lives on the RTX 5080 dock)",
    "echo   T = THIS computer on its own, no drive: the Pocket 4 out and about, or the Intel PC",
    "echo   P = the Pocket 4 for good: move everything off the drive to %HOMEDIR%, no drive needed after",
    "echo.",
    'set "DEF=T"',
    'if defined D set "DEF=D"',
    'if exist "%HOMEDIR%\\OG-BOT\\launch-hub.bat" set "DEF=P"',
    "if defined D (echo   Found the drive at %D%) else (echo   No drive plugged in here.)",
    'choice /c DTP /n /t 30 /d %DEF% /m "  Set up which? [D/T/P] (%DEF% in 30 s): "',
    "if errorlevel 3 goto pocket",
    "if errorlevel 2 goto local",
    "if defined D goto found",
    'set "L="',
    'set /p "L=  Type your OG-BOT drive letter (for example E) and press Enter: "',
    "if not defined L goto nodrive",
    'set "D=%L:~0,1%:"',
    'if not exist "%D%\\" goto nodrive',
    "goto found",
    ":local",
    'set "MODE=local"',
    'set "D=%LOCALAPPDATA%\\OG-BOT"',
    ":pocket",
    'set "MODE=pocket"',
    "if not defined D goto nodrive",
    ":found",
    'set "KIT=%D%\\OFFLINE AI\\OG-BOT"',
    ":write",
    "echo   Installing to: %KIT%",
    'if not exist "%KIT%" mkdir "%KIT%"',
    'set "TMPB=%TEMP%\\og-bot-kit.b64"',
  ];
  for (const f of files) {
    const name = safeName(f.name);
    L.push('del "%TMPB%" 2>nul');
    for (const chunk of b64(f.content).match(/.{1,76}/g) ?? [""])
      L.push(`>>"%TMPB%" echo ${chunk}`);
    L.push(
      `certutil -f -decode "%TMPB%" "%KIT%\\${name}" >nul`,
      `if errorlevel 1 (echo   Couldn't write ${name}. & goto fail)`,
      `echo   wrote ${name}`,
    );
  }
  L.push(
    'del "%TMPB%" 2>nul',
    "echo.",
    'if "%MODE%"=="local" goto localsetup',
    'if "%MODE%"=="pocket" goto pocketsetup',
    "REM The drive is the home again: the watcher goes back to following the drive.",
    'del "%HOMEF%" 2>nul',
    "echo   Turning on plug-in autostart for this laptop ...",
    'set "DEST=%LOCALAPPDATA%\\OG-BOT"',
    'set "VBS=%APPDATA%\\Microsoft\\Windows\\Start Menu\\Programs\\Startup\\og-bot-drive-watcher.vbs"',
    'if not exist "%DEST%" mkdir "%DEST%"',
    'copy /y "%KIT%\\drive-watcher.ps1" "%DEST%\\drive-watcher.ps1" >nul',
    "REM Stop an older watcher first (only one runs at a time), so the new one takes over.",
    'powershell -NoProfile -Command "Get-CimInstance Win32_Process | Where-Object { $_.ProcessId -ne $PID -and $_.CommandLine -and $_.CommandLine.Contains(\'drive-watcher.ps1\') } | ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }"',
    '> "%VBS%" echo CreateObject("WScript.Shell").Run "powershell.exe -NoProfile -WindowStyle Hidden -ExecutionPolicy Bypass -File ""%DEST%\\drive-watcher.ps1""", 0, False',
    'wscript.exe "%VBS%"',
    "echo   Starting OG-BOT ...",
    "timeout /t 6 /nobreak >nul",
    "curl.exe -s -o nul http://127.0.0.1:11500/og/status >nul 2>nul",
    'if errorlevel 1 start "OG-BOT" /min "%KIT%\\launch-hub.bat" auto',
    "echo.",
    "echo   Done. From now on, plugging in the drive starts OG-BOT by itself.",
    "echo   Already running an older drive server? Unplug the drive and plug it back in.",
    "echo.",
    "pause",
    "exit /b 0",
    ":localsetup",
    "REM This computer on its own: its own Ollama, Python and models, started by you (or with Windows).",
    'set "OLL=%LOCALAPPDATA%\\Programs\\Ollama\\ollama.exe"',
    'if not exist "%OLL%" (where ollama >nul 2>nul && for /f "delims=" %%P in (\'where ollama\') do set "OLL=%%P")',
    'if exist "%OLL%" goto haveollama',
    "echo   Installing Ollama (the AI engine) ...",
    "winget install -e --id Ollama.Ollama --silent --accept-package-agreements --accept-source-agreements",
    'if not exist "%OLL%" (echo   Couldn\'t install Ollama. Get it from ollama.com, then run this again. & goto fail)',
    ":haveollama",
    'set "PYOK="',
    'python -c "import sys" >nul 2>nul && set PYOK=1',
    'if exist "%LOCALAPPDATA%\\Programs\\Python\\Python312\\python.exe" set PYOK=1',
    "if defined PYOK goto havepython",
    "echo   Installing Python (runs the OG-BOT server) ...",
    "winget install -e --id Python.Python.3.12 --scope user --silent --accept-package-agreements --accept-source-agreements",
    ":havepython",
    "REM Ollama's own installer starts it with Windows: take that off, OG-BOT starts it when you ask.",
    'del "%APPDATA%\\Microsoft\\Windows\\Start Menu\\Programs\\Startup\\Ollama.lnk" 2>nul',
    'for /f "usebackq delims=" %%P in (`powershell -NoProfile -Command "[Environment]::GetFolderPath(\'Desktop\')"`) do set "DESK=%%P"',
    'if not defined DESK set "DESK=%USERPROFILE%\\Desktop"',
    '> "%DESK%\\OG BOT AI MODE.bat" echo @start "OG-BOT" /min "%KIT%\\launch-hub.bat" auto',
    '> "%DESK%\\OG BOT AI OFF.bat" echo @taskkill /fi "WINDOWTITLE eq OG-BOT drive server*" /f ^>nul 2^>^&1 ^& taskkill /im ollama.exe /f ^>nul 2^>^&1 ^& taskkill /im "ollama app.exe" /f ^>nul 2^>^&1 ^& echo OG BOT AI is off. ^& timeout /t 3 ^>nul',
    "echo   Desktop: OG BOT AI MODE (turn on) and OG BOT AI OFF.",
    "echo.",
    'choice /c YN /n /t 30 /d N /m "  Start the AI with Windows on this computer? Y for the Intel PC (always on), N for the laptop [Y/N]: "',
    'set "SVBS=%APPDATA%\\Microsoft\\Windows\\Start Menu\\Programs\\Startup\\og-bot-ai-mode.vbs"',
    "if errorlevel 2 goto noauto",
    '> "%SVBS%" echo CreateObject("WScript.Shell").Run """%KIT%\\launch-hub.bat"" auto", 7, False',
    "goto askmodel",
    ":noauto",
    'del "%SVBS%" 2>nul',
    ":askmodel",
    "echo.",
    'choice /c YN /n /t 30 /d N /m "  Download the main coding model now (qwen2.5-coder:14b, about 9 GB)? [Y/N]: "',
    "if errorlevel 2 goto localstart",
    'start "Ollama" /min "%OLL%" serve',
    "timeout /t 5 /nobreak >nul",
    '"%OLL%" pull qwen2.5-coder:14b',
    ":localstart",
    'start "OG-BOT" /min "%KIT%\\launch-hub.bat" auto',
    "echo.",
    "echo   Done. This computer runs OG BOT on its own now.",
    "echo   For remote access, copy your pairing file (Setup Guide, Pair this drive) into:",
    "echo     %KIT%",
    'start "" explorer.exe "%KIT%"',
    "echo.",
    "pause",
    "exit /b 0",
    ":pocketsetup",
    "REM The drive server's own move (the same one it runs by itself on the Pocket 4): fresh engines,",
    "REM only the models OG BOT uses that fit, then it switches over and the drive is no longer needed.",
    'set "PYD=%D%\\OFFLINE AI\\ComfyUI_windows_portable\\python_embeded\\python.exe"',
    'if not exist "%PYD%" set "PYD=%D%\\OFFLINE AI\\python\\python.exe"',
    'if not exist "%PYD%" set "PYD=python"',
    "echo   Moving to %HOMEDIR%: newest engines, and only the models OG BOT uses. This takes a while.",
    '"%PYD%" "%KIT%\\og-drive-server.py" --move-home',
    "if errorlevel 1 goto fail",
    "echo.",
    "echo   Done. The Pocket 4 runs OG BOT from %HOMEDIR% now, docked or not. You can unplug the drive.",
    "echo   The drive keeps its old copy as a backup until you clear it yourself.",
    "echo.",
    "pause",
    "exit /b 0",
    ":nodrive",
    "echo   No drive found. Plug in the OG-BOT drive and run this again.",
    ":fail",
    "pause",
    "exit /b 1",
  );
  return L.join("\r\n") + "\r\n";
}

/** Save text as a file (Windows line endings, as scripts need). */
export function saveText(name: string, content: string) {
  const url = URL.createObjectURL(
    new Blob([content.replace(/\r?\n/g, "\r\n")], { type: "application/octet-stream" }),
  );
  const a = document.createElement("a");
  a.href = url;
  a.download = name;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 30000);
}

/** Build and save SETUP-OG-BOT-DRIVE.bat. The kit loads only when asked for. */
export async function downloadDriveSetup() {
  const { DRIVE_KIT, KIT_VERSION } = await import("@/components/studio/SetupGuide");
  saveText(SETUP_NAME, driveSetupBatch(DRIVE_KIT, KIT_VERSION));
}
