import { Cpu, WifiOff } from "lucide-react";
import { cn } from "@/lib/utils";
import { ctxLabel, engineStatus, useEngineStatus } from "@/lib/engine-status";
import { useDriveLink } from "@/lib/drive-link";
import { useOnline } from "@/lib/online";
import { openTool } from "@/lib/open-tool";
import { MachineDots } from "./Machines";

/**
 * The one status pill in the top bar: internet, drive and AI engine together.
 * Drive missing → "Machines off · fix" opens the Setup Guide (1-click setup);
 * drive there but engine off → "Engine off · fix" opens Engine Test; on → tap re-checks.
 */
export function EngineBadge() {
  const s = useEngineStatus();
  const drive = useDriveLink();
  const online = useOnline();
  const driveHere = drive.mode === "local" || drive.mode === "remote" || drive.mode === "direct";
  const noDrive = s.online === false && !driveHere && drive.mode !== "checking";
  const facts = [s.facts.params, ctxLabel(s.facts.context)].filter(Boolean).join(" · ");
  const state = s.online
    ? "Engine on"
    : s.online === null
      ? "Checking…"
      : noDrive
        ? "Machines off · fix"
        : "Engine off · fix";
  const fixTool = noDrive ? "setup" : "ollama";
  return (
    <button
      onClick={() => (s.online === false ? openTool(fixTool) : void engineStatus.refresh())}
      aria-label={`${state}${online ? "" : " · no internet"}. Model ${s.model}`}
      title={`${state} · ${drive.message}${online ? "" : " · no internet: everything on the drive still works"} · ${s.model}${facts ? ` · ${facts}` : ""}${s.facts.loaded ? " · loaded in memory" : ""}`}
      className="group flex h-11 min-w-11 shrink items-center justify-center rounded-lg text-[10px] font-semibold text-muted-foreground transition focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary"
    >
      <span className={cn(
        "flex min-w-0 max-w-full items-center gap-1.5 overflow-hidden rounded-full border bg-card/60 px-2 py-1 group-hover:border-primary",
        s.online === false ? "border-destructive/50" : "border-border",
      )}>
        {!online && <WifiOff className="h-3 w-3 shrink-0 text-warning" aria-hidden />}
        <MachineDots />
        {s.online !== true && <span className="hidden min-w-0 truncate sm:inline">{state}</span>}
        {s.online && (
          <span className="hidden min-w-0 items-center gap-1 overflow-hidden whitespace-nowrap rounded bg-muted px-1.5 py-0.5 font-mono font-normal text-foreground xl:flex">
            <Cpu className="h-3 w-3 shrink-0 text-primary" />
            <span className="min-w-0 truncate">{s.model}{facts && <span className="text-muted-foreground"> · {facts}</span>}</span>
          </span>
        )}
      </span>
    </button>
  );
}
