import { describe, expect, it } from "vitest";
import { DRIVE_KIT, KIT_VERSION } from "@/components/studio/SetupGuide";
import { driveSetupBatch, SETUP_NAME } from "@/lib/drive-setup";

const crlf = (s: string) => s.replace(/\r?\n/g, "\r\n");

describe("one-click drive setup", () => {
  const bat = driveSetupBatch(DRIVE_KIT, KIT_VERSION);
  it("carries every kit file byte for byte", () => {
    const lines = bat.split("\r\n");
    for (const f of DRIVE_KIT) {
      const end = lines.findIndex((l) => l.includes(`"%KIT%\\${f.name}"`));
      expect(end).toBeGreaterThan(0);
      let i = end - 1;
      const chunks: string[] = [];
      while (lines[i]!.startsWith('>>"%TMPB%" echo ')) chunks.unshift(lines[i--]!.slice(16));
      const bytes = Uint8Array.from(atob(chunks.join("")), (c) => c.charCodeAt(0));
      expect(new TextDecoder().decode(bytes)).toBe(crlf(f.content));
    }
  });
  it("finds the drive itself, sets up autostart and never touches the pairing file", () => {
    expect(SETUP_NAME).toMatch(/\.bat$/);
    expect(bat).toContain('if exist "%~d0\\OFFLINE AI\\" set "D=%~d0"');
    expect(bat).toContain("og-bot-drive-watcher.vbs");
    // An older watcher is stopped first, so the updated one takes over (it allows only one).
    expect(bat.indexOf("drive-watcher.ps1') } | ForEach-Object")).toBeLessThan(bat.indexOf('wscript.exe "%VBS%"'));
    expect(bat).toContain("launch-hub.bat");
    expect(bat).not.toMatch(/og-drive\.json/);
    expect(bat).not.toMatch(/runas|schtasks/i);
    expect(bat.split("\r\n").every((l) => l.length < 8000)).toBe(true);
  });
});

describe("this computer on its own (no drive)", () => {
  it("installs locally with AI MODE / AI OFF icons and asks before starting with Windows", () => {
    const bat = driveSetupBatch(DRIVE_KIT, KIT_VERSION);
    expect(bat).toContain('set "D=%LOCALAPPDATA%\\OG-BOT"');
    expect(bat).toContain("winget install -e --id Ollama.Ollama");
    expect(bat).toContain("OG BOT AI MODE.bat");
    expect(bat).toContain("OG BOT AI OFF.bat");
    expect(bat).toContain("og-bot-ai-mode.vbs");
    // No ")" may end an IF block early: block lines hold no unquoted CreateObject(...).
    for (const l of bat.split("\r\n").filter((x) => /^if .*\(.*CreateObject/.test(x)))
      expect(l).toBe("");
  });
});

describe("Pocket 4 home (option P)", () => {
  it("moves the whole drive to E:\\OFFLINE FORGE\\OG BOT and makes it the home", () => {
    const bat = driveSetupBatch(DRIVE_KIT, KIT_VERSION);
    expect(bat).toContain('choice /c DTP /n /t 30 /d %DEF%');
    expect(bat).toContain('set "HOMEDIR=E:\\OFFLINE FORGE\\OG BOT"');
    expect(bat).toContain('robocopy "%D%\\OFFLINE AI" "%HOMEDIR%" /E /Z');
    expect(bat).toContain("if errorlevel 8 (");
    expect(bat).toContain('> "%HOMEF%" echo %HOMEDIR%');
    expect(bat).toContain('set "KIT=%HOMEDIR%\\OG-BOT"');
    // Choosing D again hands the home back to the drive.
    expect(bat.indexOf('del "%HOMEF%"')).toBeLessThan(bat.indexOf(":pocketsetup"));
  });

  it("the watcher runs the home and ignores the drive", async () => {
    const fs = await import("node:fs");
    const ps = fs.readFileSync("scripts/drive-watcher.ps1", "utf8");
    expect(ps).toContain("OG-BOT\\home.txt");
    expect(ps.indexOf("if ($homeLauncher) {")).toBeLessThan(ps.indexOf("GetDrives()"));
  });
});

describe("image model downloader", () => {
  it("finds ComfyUI on the drive, skips what's there and fills every missing folder", async () => {
    const fs = await import("node:fs");
    const bat = fs.readFileSync("scripts/get-comfy-models.bat", "utf8");
    expect(bat).toContain("OFFLINE AI\\ComfyUI_windows_portable\\ComfyUI\\models");
    for (const f of [
      "z_image_turbo_bf16",
      "qwen_3_4b",
      "ae",
      "sd_xl_base_1.0",
      "clip_l",
      "t5xxl_fp8_e4m3fn",
      "flux1-schnell",
    ])
      expect(bat).toContain(`"${f}.safetensors"`);
    expect(bat).toContain('if exist "%M%\\%~2\\%~3"');
    expect(bat).toContain("-C -");
  });
});
