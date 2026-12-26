import { useEffect, useState } from "react";
import {
  Check,
  Database,
  Download,
  HardDrive,
  Loader2,
  RefreshCw,
  Trash2,
  Wifi,
  WifiOff,
} from "lucide-react";
import { Panel, Btn } from "./ui";
import { cn } from "@/lib/utils";
import {
  MODEL_CATALOG,
  ROLE_LABEL,
  models,
  useModels,
  type ModelDef,
  type ModelRole,
} from "@/lib/models";
import { useLicense } from "@/lib/licensing";
import { usage, useUsage } from "@/lib/usage";
import { workspace } from "@/lib/workspace";
import { hasSupabase } from "@/lib/supabase";
import { useDriveLink } from "@/lib/drive-link";
import { connectors } from "@/lib/connectors";
import { openTool } from "@/lib/open-tool";
import { DriveSetupButton } from "./DriveSetupButton";
import { SharedGalleryLink } from "./SharedGallery";
import { BrainPanel, ForgeSwitches, KitUpdates, MachineList, OgBotAppsPanel, PairThisComputer, SelfRepairKey } from "./Machines";
import { overLimit } from "@/lib/orchestrator";
import {
  pullModel,
  refreshInstalled,
  removeModel,
  sameTag,
  useModelJobs,
  modelJobs,
} from "@/lib/model-manager";

const ROLES: ModelRole[] = [
  "coder",
  "reasoning",
  "chat",
  "json",
  "vision",
  "embed",
  "image",
  "music",
];
/** Image and music models are files for ComfyUI, not Ollama models. */
const FILE_ROLES = new Set<ModelRole>(["image", "music"]);

const SECTIONS = [
  ["drive", "Machines"],
  ["models", "AI models"],
  ["device", "Account & device"],
  ["workspace", "Workspace & data"],
] as const;

export function Settings({ dev = false }: { dev?: boolean }) {
  const m = useModels();
  const lic = useLicense();
  const u = useUsage();
  const jobs = useModelJobs();
  const drive = useDriveLink();
  const [engineOk, setEngineOk] = useState<boolean | null>(null);
  const [section, setSection] = useState<(typeof SECTIONS)[number][0]>("drive");

  const check = async () => {
    setEngineOk(null);
    setEngineOk((await refreshInstalled()) !== null);
  };
  useEffect(() => {
    void check();
  }, [drive.mode, drive.base]);

  const isLive = (def: ModelDef) => m.live.some((t) => sameTag(t, def.pull));
  const extra = m.live.filter((t) => !MODEL_CATALOG.some((d) => sameTag(d.pull, t)));
  const activeTag = models.activeTag();

  return (
    <div className="mx-auto max-w-5xl space-y-4">
      <nav
        role="tablist"
        aria-label="Settings sections"
        className="flex flex-wrap gap-2 rounded-xl border border-border/70 bg-card/40 p-2"
      >
        {SECTIONS.map(([id, label]) => (
          <button
            key={id}
            role="tab"
            aria-selected={section === id}
            onClick={() => setSection(id)}
            className={cn(
              "min-h-11 min-w-11 shrink-0 rounded-lg border px-3 py-1.5 text-xs font-semibold transition focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary",
              section === id
                ? "border-primary bg-primary text-primary-foreground"
                : "border-border text-muted-foreground hover:border-primary",
            )}
          >
            {label}
          </button>
        ))}
      </nav>

      {section === "drive" && (
        <Panel title="Your machines">
          <div className="space-y-4 text-sm">
            <MachineList />
            <BrainPanel />
            <PairThisComputer />
            <KitUpdates />
            <ForgeSwitches />
            <OgBotAppsPanel />
            <SelfRepairKey />
            <p role="status" className="break-words rounded-xl border border-border/70 bg-background/30 p-3 text-xs leading-relaxed text-muted-foreground">{drive.message}</p>
            <div className="space-y-3 rounded-xl border border-border/70 bg-card/60 p-4">
            <p className="text-xs leading-relaxed text-muted-foreground">
              New laptop, or the kit is out of date? Run the 1-click setup with the drive plugged
              in. It finds the drive, updates the kit, turns on plug-in autostart and starts OG BOT.
            </p>
            <div className="flex flex-wrap gap-2">
              <DriveSetupButton className="min-h-11 max-w-full focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary" />
              <Btn variant="ghost" className="min-h-11" onClick={() => openTool("setup")}>
                Setup Guide
              </Btn>
            </div>
            </div>
            <details className="rounded-xl border border-border bg-card/50 px-4 py-2 text-xs">
              <summary className="min-h-11 cursor-pointer py-3 font-semibold text-muted-foreground focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary">
                Advanced: engine addresses
              </summary>
              <p className="mt-2 text-muted-foreground">
                Set automatically by the drive link. Change them only if you run the engines
                somewhere else.
              </p>
              <ul className="mt-2 space-y-1 break-all font-mono">
                <li>
                  Ollama ·{" "}
                  <span className="text-foreground">
                    {String(connectors.configOf("ollama")["baseUrl"] ?? "auto")}
                  </span>
                </li>
                <li>
                  ComfyUI ·{" "}
                  <span className="text-foreground">
                    {String(connectors.configOf("comfyui")["baseUrl"] ?? "auto")}
                  </span>
                </li>
              </ul>
              <Btn variant="ghost" className="mt-2 min-h-11" onClick={() => openTool("connectors")}>
                Change in Connectors
              </Btn>
            </details>
          </div>
        </Panel>
      )}

      {section === "models" && (
        <Panel
          title="AI models on your drive"
          right={
            <button
              onClick={() => void check()}
              type="button"
              aria-label="Refresh installed models"
              aria-describedby="forge-model-engine-status"
              title="Refresh installed models"
              className="flex min-h-11 min-w-0 max-w-full items-center gap-2 rounded-xl border border-border/70 bg-background/40 px-3 py-2 text-left font-mono text-xs text-muted-foreground transition hover:border-primary hover:text-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary"
            >
              <RefreshCw aria-hidden className={cn("h-4 w-4 shrink-0", engineOk === null && "animate-spin motion-reduce:animate-none")} />
              <span id="forge-model-engine-status" className="min-w-0 [overflow-wrap:anywhere]">
                {engineOk === null
                  ? "checking…"
                  : engineOk
                    ? `${m.live.length} installed`
                    : "engine offline"}
              </span>
            </button>
          }
        >
          <p
            className={cn(
              "mb-5 flex min-w-0 items-start gap-3 rounded-xl border p-3 text-sm leading-relaxed [overflow-wrap:anywhere]",
              engineOk ? "border-primary/40 bg-primary/5" : "border-warning/50 bg-warning/10",
            )}
          >
            <HardDrive className="mt-0.5 h-5 w-5 shrink-0" aria-hidden />
            <span className="min-w-0">
            {engineOk
              ? "Connected to the AI engine on your drive. Install and remove models right here; downloads go straight onto the drive (14B models at most)."
              : "The AI engine isn't answering. Plug in the drive (or turn on the laptop with it in) to install or remove models. Until then this list shows what you marked by hand."}
            </span>
          </p>

          {ROLES.map((role) => {
            const list = MODEL_CATALOG.filter((x) => x.role === role);
            if (!list.length) return null;
            const files = FILE_ROLES.has(role);
            return (
              <section key={role} aria-label={`${ROLE_LABEL[role]} models`} className="mb-5 min-w-0">
                <div className="mb-2 flex min-w-0 flex-wrap items-center justify-between gap-x-3 gap-y-1 border-b border-border/60 pb-2">
                  <div className="flex min-w-0 items-center gap-2">
                    <h4 className="font-display text-sm uppercase tracking-wide text-foreground">{ROLE_LABEL[role]}</h4>
                    <span className="shrink-0 rounded-full border border-border bg-background/50 px-2 py-0.5 font-mono text-[11px] text-muted-foreground tabular-nums">{list.length}</span>
                  </div>
                  {files && (
                    <span className="min-w-0 text-xs leading-relaxed text-muted-foreground [overflow-wrap:anywhere]">
                      ComfyUI files · set up in Image Studio
                    </span>
                  )}
                </div>
                <ul className="grid min-w-0 grid-cols-[repeat(auto-fit,minmax(min(100%,23rem),1fr))] gap-3">
                  {list.map((mod) => {
                    const job = jobs[mod.pull];
                    const installed = files
                      ? models.statusOf(mod.id) === "installed"
                      : engineOk
                        ? isLive(mod)
                        : models.statusOf(mod.id) === "installed";
                    const isDefault = activeTag != null && sameTag(activeTag, mod.pull);
                    const canDefault = installed && (role === "coder" || role === "reasoning");
                    return (
                      <li
                        key={mod.id}
                        className={cn(
                          "flex min-w-0 flex-col rounded-xl border bg-card/80 p-3",
                          installed ? "border-primary/40" : "border-border",
                        )}
                      >
                        <div className="flex min-w-0 flex-1 flex-col gap-3">
                          <div className="min-w-0">
                            <div className="flex min-w-0 flex-wrap items-start gap-1.5 text-sm font-semibold leading-relaxed text-foreground">
                              {installed && (
                                <Check
                                  className="mt-1 h-4 w-4 shrink-0 text-primary"
                                  aria-label="installed"
                                />
                              )}
                              <span className="min-w-0 flex-1 basis-[12rem] [overflow-wrap:anywhere]">{mod.name}</span>
                              {isDefault && (
                                <span className="shrink-0 rounded-full border border-primary/30 bg-primary/15 px-2 py-0.5 text-[11px] font-semibold text-primary">
                                  default
                                </span>
                              )}
                            </div>
                            <div className="mt-2 flex min-w-0 flex-wrap gap-x-3 gap-y-1 text-xs leading-relaxed text-muted-foreground">
                              <span>{mod.size} GB on the drive</span>
                              <span>needs ~{mod.vram} GB VRAM</span>
                            </div>
                            <code className="mt-1 block min-w-0 font-mono text-xs text-muted-foreground [overflow-wrap:anywhere]">{mod.pull}</code>
                          </div>
                          <div className="mt-auto flex min-w-0 flex-wrap items-center gap-2 border-t border-border/60 pt-2.5 [&_button]:min-h-11 [&_button]:max-w-full [&_button]:focus-visible:ring-2 [&_button]:focus-visible:ring-primary">
                            {canDefault && !isDefault && (
                              <Btn
                                variant="ghost"
                                onClick={() => models.setActive(engineOk ? mod.pull : mod.id)}
                              >
                                Make default
                              </Btn>
                            )}
                            {job && job.status !== "failed" ? (
                              <span role="status" className="flex min-w-0 items-center gap-2 font-mono text-xs text-primary [overflow-wrap:anywhere]">
                                <Loader2 aria-hidden className="h-4 w-4 shrink-0 animate-spin motion-reduce:animate-none" />
                                {job.status === "removing"
                                  ? "removing…"
                                  : job.pct != null
                                    ? `${job.pct}%`
                                    : job.status}
                              </span>
                            ) : files || !engineOk ? (
                              installed ? (
                                <button
                                  onClick={() => models.uninstall(mod.id)}
                                  className="flex min-h-11 min-w-11 items-center gap-1.5 rounded-lg border border-border/70 px-3 text-xs font-semibold text-muted-foreground transition hover:border-destructive hover:text-destructive focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-destructive"
                                  aria-label={`Unmark ${mod.name}`}
                                  title="Unmark"
                                >
                                  <Trash2 className="h-4 w-4 shrink-0" aria-hidden /> Unmark
                                </button>
                              ) : (
                                <Btn variant="ghost" onClick={() => models.install(mod.id)}>
                                  Mark installed
                                </Btn>
                              )
                            ) : installed ? (
                              <button
                                onClick={() => {
                                  if (
                                    window.confirm(
                                      `Remove ${mod.pull} from the drive? (${mod.size} GB freed; you can install it again later)`,
                                    )
                                  )
                                    void removeModel(mod.pull);
                                }}
                                className="flex min-h-11 min-w-11 items-center gap-1.5 rounded-lg border border-border/70 px-3 text-xs font-semibold text-muted-foreground transition hover:border-destructive hover:text-destructive focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-destructive"
                                aria-label={`Remove ${mod.name}`}
                                title="Remove from the drive"
                              >
                                <Trash2 className="h-4 w-4 shrink-0" aria-hidden /> Remove
                              </button>
                            ) : (
                              <Btn
                                variant="ghost"
                                disabled={overLimit(mod.pull)}
                                onClick={() => void pullModel(mod.pull)}
                              >
                                <Download className="mr-1 inline h-3 w-3" />
                                Install
                              </Btn>
                            )}
                          </div>
                        </div>
                        {job?.pct != null && job.status !== "failed" && (
                          <div className="mt-2 h-2 overflow-hidden rounded-full bg-muted">
                            <div
                              className="og-gradient h-full transition-all"
                              style={{ width: `${job.pct}%` }}
                            />
                          </div>
                        )}
                        {job?.status === "failed" && (
                          <p role="alert" className="mt-2 min-w-0 text-xs leading-relaxed text-destructive [overflow-wrap:anywhere]">
                            Couldn't finish: {job.error}.{" "}
                            <button className="min-h-11 rounded px-2 underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-destructive" onClick={() => modelJobs.clear(mod.pull)}>
                              Dismiss
                            </button>
                          </p>
                        )}
                      </li>
                    );
                  })}
                </ul>
              </section>
            );
          })}

          {engineOk && extra.length > 0 && (
            <div>
              <div className="mb-1.5 text-[10px] font-bold uppercase tracking-widest text-muted-foreground">
                Also on your drive
              </div>
              <ul className="flex min-w-0 flex-wrap gap-2">
                {extra.map((tag) => (
                  <li
                    key={tag}
                    className="flex min-w-0 max-w-full items-center gap-2 rounded-xl border border-border bg-card pl-3 font-mono text-xs"
                  >
                    <span className="min-w-0 [overflow-wrap:anywhere]">{tag}</span>
                    <button
                      onClick={() => {
                        if (window.confirm(`Remove ${tag} from the drive?`)) void removeModel(tag);
                      }}
                      className="flex h-11 w-11 shrink-0 items-center justify-center rounded-r-xl border-l border-border/70 text-muted-foreground hover:text-destructive focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-destructive"
                      aria-label={`Remove ${tag}`}
                    >
                      <Trash2 className="h-4 w-4" aria-hidden />
                    </button>
                  </li>
                ))}
              </ul>
            </div>
          )}
        </Panel>
      )}

      {section === "workspace" && (
        <Panel title="Workspace & data">
          <div className="min-w-0 space-y-3">
            <p className="rounded-xl border border-border/70 bg-background/35 p-3 text-sm leading-relaxed text-muted-foreground">
              Your projects, chat and settings are kept in this browser. These reset only what they
              say.
            </p>
            {dev && <SharedGalleryLink />}
            <div className="grid grid-cols-[repeat(auto-fit,minmax(min(100%,17rem),1fr))] gap-3">
              <Btn variant="ghost" className="flex min-h-11 w-full min-w-0 items-center gap-2 p-3 text-left text-sm font-medium normal-case leading-relaxed focus-visible:ring-2 focus-visible:ring-primary [overflow-wrap:anywhere]" onClick={() => workspace.reset()}>
                <RefreshCw className="h-5 w-5 shrink-0 text-muted-foreground" aria-hidden />
                <span className="min-w-0">Reset current project to its template (undo brings it back)</span>
              </Btn>
              <Btn variant="ghost" className="flex min-h-11 w-full min-w-0 items-center gap-2 p-3 text-left text-sm font-medium normal-case leading-relaxed focus-visible:ring-2 focus-visible:ring-primary [overflow-wrap:anywhere]" onClick={() => usage.reset()}>
                <RefreshCw className="h-5 w-5 shrink-0 text-muted-foreground" aria-hidden />
                <span className="min-w-0">Reset activity counts ({u.prompts + u.edits + u.images + u.music + u.builds})</span>
              </Btn>
              <Btn variant="ghost" className="flex min-h-11 w-full min-w-0 items-center gap-2 p-3 text-left text-sm font-medium normal-case leading-relaxed focus-visible:ring-2 focus-visible:ring-primary [overflow-wrap:anywhere]" onClick={() => models.setActive(null)}>
                <RefreshCw className="h-5 w-5 shrink-0 text-primary" aria-hidden />
                <span className="min-w-0">Go back to the automatic default model</span>
              </Btn>
            </div>
          </div>
        </Panel>
      )}

      {section === "device" && (
        <Panel title="Account & device">
          <div className="min-w-0 space-y-3 text-sm">
            <div className="flex min-w-0 flex-wrap items-center justify-between gap-3 rounded-xl border border-border bg-card/80 p-3">
              <span className="flex min-w-0 items-center gap-2 text-foreground">
                <Database className="h-5 w-5 shrink-0 text-muted-foreground" aria-hidden />
                <span className="min-w-0 font-medium">Cloud sign-in & sync</span>
              </span>
              <span
                className={cn(
                  "rounded-full border border-border/70 bg-background/45 px-3 py-1.5 font-mono text-xs",
                  hasSupabase ? "text-primary" : "text-muted-foreground",
                )}
              >
                {hasSupabase ? "connected" : "offline"}
              </span>
            </div>
            <dl aria-label="Device summary" className="grid min-w-0 grid-cols-[repeat(auto-fit,minmax(min(100%,10rem),1fr))] gap-3">
              <div className="min-w-0 rounded-xl border border-border bg-card/80 p-3">
                <dt className="font-mono text-[10px] uppercase tracking-widest text-muted-foreground">Tier</dt>
                <dd className="mt-1 font-display text-lg text-foreground [overflow-wrap:anywhere]">{lic.tier}</dd>
              </div>
              <div className="min-w-0 rounded-xl border border-border bg-card/80 p-3">
                <dt className="font-mono text-[10px] uppercase tracking-widest text-muted-foreground">Offline grace</dt>
                <dd className="mt-1 font-display text-lg text-foreground tabular-nums">{lic.graceDaysLeft} days</dd>
              </div>
              <div className="min-w-0 rounded-xl border border-border bg-card/80 p-3">
                <dt className="font-mono text-[10px] uppercase tracking-widest text-muted-foreground">Actions on this device</dt>
                <dd className="mt-1 font-display text-lg text-foreground tabular-nums">{usage.total()}</dd>
              </div>
            </dl>
          </div>
        </Panel>
      )}
    </div>
  );
}
