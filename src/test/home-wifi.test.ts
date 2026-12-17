import { describe, expect, it } from "vitest";
import { lanTrustPlan, machinesFrom, type DriveStatus } from "@/lib/drive-link";

describe("home Wi-Fi link (kit 1.9.7)", () => {
  it("swaps keys only where one is missing", () => {
    expect(
      lanTrustPlan([
        { id: "intel", trusted: [], canGiveKey: true },
        { id: "pocket", trusted: [], canGiveKey: true },
      ]),
    ).toEqual([
      { from: "pocket", to: "intel" },
      { from: "intel", to: "pocket" },
    ]);
    expect(
      lanTrustPlan([
        { id: "intel", trusted: ["pocket"], canGiveKey: true },
        { id: "pocket", trusted: ["intel"], canGiveKey: true },
      ]),
    ).toEqual([]);
  });

  it("never asks a machine reached over the Wi-Fi relay for its key", () => {
    expect(
      lanTrustPlan([
        { id: "pocket", trusted: ["intel"], canGiveKey: true },
        { id: "intel", trusted: [], canGiveKey: false },
      ]),
    ).toEqual([{ from: "pocket", to: "intel" }]);
  });

  it("says how each machine is reached", () => {
    const status = { hardware: { tier: "handheld", rtx5080: false } } as unknown as DriveStatus;
    const m = machinesFrom(
      [
        { id: "pocket", base: "http://127.0.0.1:11500", status, here: true },
        { id: "intel", base: "http://127.0.0.1:11500/lan/intel", status, here: false, lan: true },
      ],
      [],
    );
    expect(m.map((x) => x.via)).toEqual(["wifi", "here"]);
  });
});
