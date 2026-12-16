import { useEffect, useRef, useState } from "react";
import { Zap } from "lucide-react";
import { useDriveLink, type DriveLink } from "@/lib/drive-link";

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

export function useBeastMode(): boolean {
  return beastVerified(useDriveLink());
}

/** Mount once at the root: themes the page and shows the intro when the dock is verified. */
export function BeastModeRoot() {
  const on = useBeastMode();
  const was = useRef<boolean | null>(null);
  const [intro, setIntro] = useState(false);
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

/** Header badge: proof you're on the 5080 right now. */
export function BeastBadge() {
  const d = useDriveLink();
  if (!beastVerified(d)) return null;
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
