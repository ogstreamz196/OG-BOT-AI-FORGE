import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

// Every computer updates its kit itself when VERSION goes up (og-drive-server.py, kit 1.8.0+).
// A kit change without a new VERSION would never reach them, so this fails until both move together.
const DIR = join(__dirname, "../../scripts");
const FILES = ["og-drive-server.py", "og_self_repair.py", "og_print.py", "og_jobs.py", "og_clear.py", "og_queue.py", "og_plan.py", "og_media.py", "og_printtest.py", "og_inbox.py", "og_brain.py", "og_worker.py", "og_cloud.py", "launch-hub.bat", "start_ollama.bat", "install-autostart.bat", "uninstall-autostart.bat", "drive-watcher.ps1", "get-comfy-models.bat"];

describe("drive kit self-update", () => {
  it("kit files only change together with a new VERSION", () => {
    const h = createHash("sha256");
    for (const f of FILES) h.update(readFileSync(join(DIR, f)));
    const hash = h.digest("hex").slice(0, 16);
    const version = /^VERSION = "([\d.]+)"/m.exec(readFileSync(join(DIR, "og-drive-server.py"), "utf8"))![1];
    const pinned = JSON.parse(readFileSync(join(DIR, "kit-version.json"), "utf8")) as { version: string; hash: string };
    expect(
      { version, hash },
      "Kit files changed: raise VERSION in og-drive-server.py, then put the new version and hash in scripts/kit-version.json",
    ).toEqual(pinned);
  });
});
