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
    expect(bat).toContain("launch-hub.bat");
    expect(bat).not.toMatch(/og-drive\.json/);
    expect(bat).not.toMatch(/runas|schtasks/i);
    expect(bat.split("\r\n").every((l) => l.length < 8000)).toBe(true);
  });
});
