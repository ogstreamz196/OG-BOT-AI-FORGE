import { useEffect, useRef, useState } from "react";
import { Laptop, Monitor, Zap } from "lucide-react";
import { machineOf, useDriveLink, type DriveLink } from "@/lib/drive-link";

/**
 * Beast mode is only "verified" when the drive server the studio is using reports the
 * RTX 5080 itself (docked tier), not just a remembered row: then the whole app switches to
 * the premium beast theme (html[data-beast]) and plays a short "engaged" intro once.
 */
export function beastVerified(l: Pick<DriveLink, "mode" | "status">): boolean {
  const s = l.status;
  return (
    (l.mode === "local" || l.mode === "remote") &&
    !!s &&
    s.tier === "ultra" &&
    !!s.hardware?.rtx5080
  );
}

/**
 * Which machine the studio's AI is on right now, so the whole app's colours say it at a glance
 * (the owner, 2026-12-17): "intel" blue, "laptop" (Pocket 4 undocked) red/blue + silver,
 * "docked" (RTX 5080 verified) gold. "off" keeps the standard OG colours. Pure + tested.
 */
export type AiMode = "docked" | "laptop" | "intel" | "off";
export function aiMode(l: Pick<DriveLink, "mode" | "status">): AiMode {
  if (!(l.mode === "local" || l.mode === "remote") || !l.status) return "off";
  if (beastVerified(l)) return "docked";
  return machineOf(l.status.hardware) === "intel" ? "intel" : "laptop";
}

export function useBeastMode(): boolean {
  return beastVerified(useDriveLink());
}

/** Mount once at the root: themes the page and shows the intro when the dock is verified. */
export function BeastModeRoot() {
  const d = useDriveLink();
  const on = beastVerified(d);
  const mode = aiMode(d);
  const was = useRef<boolean | null>(null);
  const [intro, setIntro] = useState(false);
  useEffect(() => {
    document.documentElement.dataset["aiMode"] = mode;
  }, [mode]);
  useEffect(() => {
    document.documentElement.dataset["beast"] = on ? "on" : "off";
    if (on && was.current === false) {
      setIntro(true);
      const t = setTimeout(() => setIntro(false), 2600);
      was.current = on;
      return () => clearTimeout(t);
    }
    was.current = on;
    return undefined;
  }, [on]);
  if (!intro) return null;
  return (
    <div
      role="status"
      aria-live="polite"
      className="beast-intro pointer-events-none fixed inset-0 z-[100] flex items-center justify-center"
    >
      <div className="text-center">
        <Zap className="mx-auto h-14 w-14 text-primary" aria-hidden />
        <div className="font-display text-5xl text-chrome sm:text-7xl">BEAST MODE</div>
        <div className="og-eyebrow mt-2 !text-primary">RTX 5080 docked · verified</div>
      </div>
    </div>
  );
}

/** Header badge: which machine the AI is on (gold BEAST MODE when it's the docked 5080). */
export function BeastBadge() {
  const d = useDriveLink();
  const mode = aiMode(d);
  if (mode === "intel" || mode === "laptop") {
    const Icon = mode === "intel" ? Monitor : Laptop;
    return (
      <span
        title={
          mode === "intel"
            ? "AI running on the Intel PC"
            : "AI running on the Pocket 4 (RTX 5080 not docked: images and video are off)"
        }
        className={`mode-badge mode-badge-${mode} ml-1 hidden shrink-0 items-center gap-1 rounded-full px-2 py-0.5 text-[10px] font-bold tracking-widest sm:flex`}
      >
        <Icon className="h-3 w-3" aria-hidden /> {mode === "intel" ? "INTEL MODE" : "LAPTOP MODE"}
      </span>
    );
  }
  if (mode !== "docked") return null;
  const vram = d.status?.hardware?.vram_gb;
  // On the Intel PC or a phone the 5080 is reached through the Pocket 4: say so.
  const via = d.mode === "remote" ? " · via Pocket 4" : "";
  return (
    <span
      title={`Verified live from the drive server: ${d.status?.hardware?.gpu ?? "RTX 5080"}${vram ? ` · ${vram} GB` : ""}${via}`}
      className="beast-badge ml-1 hidden shrink-0 items-center gap-1 rounded-full px-2 py-0.5 text-[10px] font-bold tracking-widest text-primary-foreground sm:flex"
    >
      <Zap className="h-3 w-3" aria-hidden /> BEAST MODE · 5080 VERIFIED
    </span>
  );
}
