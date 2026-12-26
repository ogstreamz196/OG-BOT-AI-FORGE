/** Create → Build hand-off: a website/app request opens Build and OG BOT starts on it. */
type Order = { prompt: string; /** Claude or ChatGPT already planned it, so Build doesn't ask again. */ planned: boolean };
let pending: Order | null = null;
const listeners = new Set<(prompt: string) => void>();

export const buildHandoff = {
  send(prompt: string, planned = false) {
    pending = { prompt, planned };
    listeners.forEach((l) => l(prompt));
  },
  /** Take the waiting request (once). */
  take(): Order | null {
    const p = pending;
    pending = null;
    return p;
  },
  onSend(l: (prompt: string) => void) {
    listeners.add(l);
    return () => {
      listeners.delete(l);
    };
  },
};
