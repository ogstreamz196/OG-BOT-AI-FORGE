import { describe, expect, it } from "vitest";
import printTest from "../../scripts/og_printtest.py?raw";
import { cutoutWorkflow, shapeWorkflow } from "@/lib/print3d";

describe("the PC's print test (kit 1.9.49)", () => {
  it("uses the studio's own recipe, so it tests what customers get", () => {
    const recipe = JSON.parse(printTest.split('json.loads(r"""')[1]!.split('""")')[0]!);
    expect(recipe).toEqual({ cutout: cutoutWorkflow(["PHOTO"]), shape: shapeWorkflow([{ id: "front", file: "CUT" }], 0, 1536) });
    expect(Object.keys(shapeWorkflow([{ id: "front", file: "CUT" }], 0, 1024))).toEqual(Object.keys(recipe.shape));
  });
});
