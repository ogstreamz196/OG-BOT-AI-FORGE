import { Cpu, WifiOff } from "lucide-react";
import { cn } from "@/lib/utils";
import { ctxLabel, engineStatus, useEngineStatus } from "@/lib/engine-status";
import { useDriveLink } from "@/lib/drive-link";
import { useOnline } from "@/lib/online";
import { openTool } from "@/lib/open-tool";

/**
 * The one status pill in the top bar: internet, drive and AI engine together.
 * Drive missing → "Drive offline · fix" opens the Setup Guide (1-click setup);
 * drive there but engine off → "Engine off · fix" opens Engine Test; on → tap re-checks.
 */
export function EngineBadge() {
  const s = useEngineStatus();
  const drive = useDriveLink();
  const online = useOnline();
  const driveHere = drive.mode === "local" || drive.mode === "remote" || drive.mode === "direct";
  const noDrive = s.online === false && !driveHere && drive.mode !== "checking";
  const color =
    s.online === null ? "bg-warning animate-pulse" : s.online ? "bg-success" : "bg-destructive";
  const facts = [s.facts.params, ctxLabel(s.facts.context)].filter(Boolean).join(" · ");
  const where =
    drive.mode === "remote" ? "Drive remote" : drive.mode === "local" ? "Drive here" : "Engine on";
  const state = s.online
    ? where
    : s.online === null
      ? "Checking…"
      : noDrive
        ? "Drive offline · fix"
        : "Engine off · fix";
  const fixTool = noDrive ? "setup" : "ollama";
  return (
    <button
      onClick={() => (s.online === false ? openTool(fixTool) : void engineStatus.refresh())}
      aria-label={`${state}${online ? "" : " · no internet"}. Model ${s.model}`}
      title={`${state} · ${drive.message}${online ? "" : " · no internet: everything on the drive still works"} · ${s.model}${facts ? ` · ${facts}` : ""}${s.facts.loaded ? " · loaded in memory" : ""}`}
      className={cn(
        "ml-1 flex min-w-0 shrink items-center gap-1.5 overflow-hidden rounded-full border bg-card/60 px-2 py-1 text-[10px] font-semibold text-muted-foreground transition hover:border-primary",
        s.online === false ? "border-destructive/50" : "border-border",
      )}
    >
      <span className={cn("h-2 w-2 shrink-0 rounded-full", color)} />
      {!online && <WifiOff className="h-3 w-3 shrink-0 text-warning" aria-hidden />}
      <span className="hidden whitespace-nowrap sm:inline">{state}</span>
      {s.online && (
        <span className="hidden min-w-0 items-center gap-1 whitespace-nowrap rounded bg-muted px-1.5 py-0.5 font-mono font-normal text-foreground xl:flex">
          <Cpu className="h-3 w-3 text-primary" />
          {s.model}
          {facts && <span className="text-muted-foreground">· {facts}</span>}
        </span>
      )}
    </button>
  );
}
