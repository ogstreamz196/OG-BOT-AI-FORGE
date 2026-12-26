/** Shapes shared by the two PCs and the studio (docs/INTERFACE_CONTRACT.md). Every field a PC sends is optional to an older kit. */
export type BrainView = {
  leader: "pocket" | "intel";
  me: string;
  leads: boolean;
  mode: "beast" | "intel" | "solo";
  since: number;
  why: string;
  workers: string[];
};
export type WorkerView = { waiting: number; doing: string | null; done_today: number };
export type WorkKind = "sort" | "title" | "prompt" | "alt" | "text" | "json";
export type WorkBody = { kind: WorkKind; prompt: string; system?: string; max_tokens?: number; schema?: unknown };
export type WorkItem = { id: string; state: "waiting" | "working" | "done" | "failed" | "cancelled"; text?: string; error?: string; model?: string; ms?: number };

export type CloudWho = "claude" | "chatgpt";
export type CloudWhy = "plan" | "second_opinion" | "local_failed";
/** On the owner's own plans only: nothing here can cost extra. `low`: little of the plan's allowance is left. */
export type CloudStatus = Record<CloudWho, { ready: boolean; low: boolean; note: string }>;
export type CloudAsk = { prompt: string; why: CloudWhy; system?: string; schema?: unknown; signal?: AbortSignal };
export type CloudAnswer = { text: string; who: CloudWho; ms: number };
