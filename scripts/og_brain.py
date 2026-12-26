"""
OG BOT one brain (the owner, 2026-12-26: "make this laptop and processing power from gpu be the main brains of beast
mode when activated. intel becomes a slave worker ... when gpu undocked, everything goes back to being intel in charge").

Decides which PC is in charge, from facts the drive server passes in. No network, files or threads here.

How the two PCs agree: the Pocket decides and the Intel believes it. Only the Pocket knows the second its RTX 5080 is
docked, so only the Pocket counts the steady STEADY_S; its hello then says leader "pocket" and the Intel steps back on
hearing it. Two PCs each counting for themselves would disagree by a hello or more. The Intel still checks the facts: a
Pocket that says it has no card, says the Forge is off, or isn't heard any more never leads, whatever it said last.
Times from another PC are never used: a peer's `at` is when we heard it.

- A Pocket out of the Intel's reach leads itself (mode "solo"), but its hello keeps saying "intel" until its card has
  been steady: coming home undocked, or restarting docked, never makes the Intel step back early.
- A Pocket that has just started listens LISTEN_S for the Intel before it calls itself alone, so a restart doesn't flap.
  The Intel doesn't wait: somebody has to be in charge, and the Pocket's next hello corrects it.
- An older kit says neither `gpu` nor `leader`: its `card` tells both docked and game mode, and the steady wait is
  counted here. It can't run the shared job list, so the drive server must let the Intel go on handing jobs to it.

The drive server loads this file.
"""
import threading
import time

STEADY_S = 20   # docked, Forge on, this long without a break before the Pocket takes over
LISTEN_S = 25   # a Pocket that just started: longer than the time between two hellos
GAME = "in game mode"  # what an older kit's `card` says when the Forge is off (CARD_WHY in og-drive-server.py)

WHY = {
    "beast": "The RTX 5080 is docked, so the Pocket is in charge.",
    "soon": "The RTX 5080 has just been docked. The Pocket takes over in a few seconds.",
    "off": "The Forge is switched off on the Pocket, so the Intel is in charge.",
    "undocked": "The RTX 5080 isn't docked, so the Intel is in charge.",
    "away": "The Pocket isn't on the home Wi-Fi right now, so the Intel is in charge.",
    "solo": "The Intel can't be reached right now, so this PC is working on its own.",
    "listening": "The Pocket has just started and is looking for the Intel.",
}


def facts(peer: dict) -> tuple:
    """(docked, forge off) for a PC we hear, an older kit included. Pure + tested."""
    card, gpu, off = peer.get("card"), peer.get("gpu"), peer.get("off")
    return (card is not None if gpu is None else gpu is True), (card == GAME if off is None else off is True)


class Brain:
    def __init__(self, me: str, clock=time.time, log=print):
        self.me, self.clock, self.log = me, clock, log
        self.lock = threading.Lock()  # update() may also be called when a hello arrives
        self.started = None      # first update
        self.heard = False       # the Intel, at least once since the start
        self.ready_at = None     # the Pocket's card: ready without a break since
        self.steady = False      # ... for STEADY_S; stays until it isn't ready
        self.gpu = self.off = False
        now = clock()
        self.told = me == "intel"
        self._view = {"leader": "intel", "me": me, "leads": self.told, "mode": "intel", "since": now,
                      "why": WHY["away" if self.told else "listening"], "workers": []}

    def _wait(self, ready: bool, start: float, now: float) -> bool:
        """The steady wait. Leading, once reached, lasts until the card isn't ready."""
        if not ready:
            self.ready_at, self.steady = None, False
            return False
        if self.ready_at is None or self.ready_at > now:  # just docked, or this PC's clock was set back
            self.ready_at = min(start, now)
        self.steady = self.steady or now - self.ready_at >= STEADY_S
        return self.steady

    def _decide(self, live: dict, now: float) -> tuple:
        """(leader, mode, why key)"""
        if self.me == "pocket":
            docked, off = self.gpu, self.off
            if self._wait(docked and not off, now, now):
                return "pocket", "beast", "beast"
            self.heard = self.heard or "intel" in live
            if "intel" not in live:
                if not self.heard and 0 <= now - self.started < LISTEN_S:
                    return "intel", "intel", "listening"
                return "pocket", "solo", "solo"
        else:
            pocket = live.get("pocket")
            if not pocket:
                self._wait(False, now, now)
                return ("intel", "intel", "away") if "intel" in live else (self.me, "solo", "away" if self.me == "intel" else "solo")
            docked, off = facts(pocket)
            steady = self._wait(docked and not off, float(pocket.get("at") or now), now)
            says = pocket.get("leader")
            if docked and not off and (steady if says is None else says == "pocket"):
                return "pocket", "beast", "beast"
        return "intel", "intel", "off" if off else "soon" if docked else "undocked"

    def update(self, gpu: bool, forge_off: bool, peers: list) -> dict:
        """Work out who's in charge from what's true now. `peers`: only machines heard lately."""
        with self.lock:
            now = self.clock()
            self.started = now if self.started is None else self.started
            self.gpu, self.off = bool(gpu), bool(forge_off)
            live = {p["id"]: p for p in peers or [] if p.get("id") and p["id"] != self.me}
            leader, mode, why = self._decide(live, now)
            on = [pid for pid, p in live.items() if not facts(p)[1]] + ([] if self.off else [self.me])
            old = self._view
            self._view = {"leader": leader, "me": self.me, "leads": leader == self.me, "mode": mode,
                          "since": old["since"] if leader == old["leader"] else now, "why": WHY[why],
                          "workers": sorted(set(on) - {leader})}
            if leader != old["leader"]:
                self.log(f"In charge: {leader}. {WHY[why]}")
            return self.view()

    def view(self) -> dict:
        v = self._view
        return {**v, "workers": list(v["workers"])}

    def hello(self) -> dict:
        """What this PC tells the other in its hello. `leader` is who the other PC should follow."""
        leader = ("pocket" if self.steady else "intel") if self.me == "pocket" else self._view["leader"]
        return {"gpu": self.gpu, "off": self.off, "leader": leader}

    def take_event(self) -> str | None:
        """"leading" or "following", once per change since the last call. At the start the Intel counts as leading and
        the Pocket as following, so starting in that role is no event."""
        with self.lock:
            leads = self._view["leads"]
            if leads == self.told:
                return None
            self.told = leads
            return "leading" if leads else "following"
