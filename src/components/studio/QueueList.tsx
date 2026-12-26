import { useEffect, useState } from "react";
import { queueHome } from "@/lib/brain";
import { fetchFor, useDriveLink, type Peer } from "@/lib/drive-link";
import { cancelQueued, listQueue, queueLine, retryQueued, type QueuedJob } from "@/lib/print3d";
import { Btn } from "./ui";

export type JobQueue = { home: Peer | null; jobs: QueuedJob[]; change: (id: string, patch: Partial<QueuedJob>) => void; add: (j: QueuedJob) => void };

/** The jobs waiting for the RTX 5080, on the PC that keeps the list. */
export function useJobQueue(): JobQueue {
  const home = queueHome(useDriveLink());
  const base = home?.base;
  const remote = home?.remote ?? false;
  const [jobs, setJobs] = useState<QueuedJob[]>([]);
  useEffect(() => {
    if (!base) return;
    let live = true;
    const look = () => void listQueue(base, fetchFor({ remote })).then((j) => live && setJobs(j));
    look();
    const t = setInterval(look, 15_000);
    return () => {
      live = false;
      clearInterval(t);
    };
  }, [base, remote]);
  return {
    home,
    jobs,
    change: (id, patch) => setJobs((q) => q.map((x) => (x.id === id ? { ...x, ...patch } : x))),
    add: (j) => setJobs((q) => [j, ...q.filter((x) => x.id !== j.id)]),
  };
}

const KIND: Record<QueuedJob["kind"], string> = { print: "", image: "Picture · ", video: "Video · " };

/** Cancel one that waits, try a failed one again, open a finished print. */
export function QueueList({ queue, jobs = queue.jobs, onError, onOpen }: { queue: JobQueue; jobs?: QueuedJob[]; onError: (message: string) => void; onOpen?: (print: string) => void }) {
  const { home, change } = queue;
  if (!home || !jobs.length) return null;
  const f = fetchFor(home);
  return (
    <ul aria-label="Jobs waiting for the RTX 5080" className="mt-3 flex flex-col gap-2">
      {jobs.slice(0, 8).map((j) => (
        <li key={j.id} className="og-hairline flex flex-wrap items-center justify-between gap-2 rounded-xl bg-card/60 p-2 text-sm">
          <span className="min-w-0 text-foreground [overflow-wrap:anywhere]">
            {KIND[j.kind] ?? ""}
            {j.title}: <span className={j.state === "failed" ? "text-destructive" : "text-muted-foreground"}>{queueLine(j)}</span>
          </span>
          {j.state === "waiting" && (
            <Btn variant="ghost" onClick={() => void cancelQueued(home.base, j.id, f).then(() => change(j.id, { state: "cancelled" })).catch((e: Error) => onError(e.message))}>
              Cancel
            </Btn>
          )}
          {j.state === "failed" && (
            <Btn variant="ghost" onClick={() => void retryQueued(home.base, j.id, f).then((d) => change(j.id, d)).catch((e: Error) => onError(e.message))}>
              Try again
            </Btn>
          )}
          {onOpen && (j.state === "sent" || j.state === "done") && j.print_id && (
            <Btn variant="ghost" onClick={() => onOpen(j.print_id!)}>
              Open
            </Btn>
          )}
        </li>
      ))}
    </ul>
  );
}
