/**
 * One-click drive setup: a single Windows .bat that carries the whole drive kit inside it.
 * Double-click it from anywhere (the drive itself, Downloads, the desktop):
 *   1. finds the drive: the one it's on, else any drive with an "OFFLINE AI" folder, else asks;
 *   2. writes every kit file into <drive>:\OFFLINE AI\OG-BOT\ (exact bytes, via certutil);
 *   3. turns on plug-in autostart for this laptop (no admin needed);
 *   4. starts OG-BOT now if it isn't already running.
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
    'if exist "%~d0\\OFFLINE AI\\" set "D=%~d0"',
    `if not defined D for %%L in (${letters}) do if not defined D if exist "%%L:\\OFFLINE AI\\" set "D=%%L:"`,
    "if defined D goto found",
    'echo   Couldn\'t find a drive with an "OFFLINE AI" folder.',
    'set "L="',
    'set /p "L=  Type your OG-BOT drive letter (for example E) and press Enter: "',
    "if not defined L goto nodrive",
    'set "D=%L:~0,1%:"',
    'if not exist "%D%\\" goto nodrive',
    ":found",
    'set "KIT=%D%\\OFFLINE AI\\OG-BOT"',
    "echo   Drive: %D%",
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
    "echo   Turning on plug-in autostart for this laptop ...",
    'set "DEST=%LOCALAPPDATA%\\OG-BOT"',
    'set "VBS=%APPDATA%\\Microsoft\\Windows\\Start Menu\\Programs\\Startup\\og-bot-drive-watcher.vbs"',
    'if not exist "%DEST%" mkdir "%DEST%"',
    'copy /y "%KIT%\\drive-watcher.ps1" "%DEST%\\drive-watcher.ps1" >nul',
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
