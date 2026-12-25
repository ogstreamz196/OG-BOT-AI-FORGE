import { cutoutWorkflow, editWorkflow, queuePhotoName, shapeWorkflow, VIEWS, type MakeBody, type PrinterId, type ViewId } from "./print3d";

/**
 * PrintCess (the owner, 2026-12-25: "Your child's photo, turned into a doll"). The shape model copies whatever it is shown, so
 * the photo editor first turns the person into a doll, then draws that doll's back and sides, and the shape is built from those.
 * The doll is chunky on purpose: thin hands, loose hair and gaps are what break on a print.
 */
const BODY =
  "cute toy doll like a chibi vinyl figure: a very big round head that is one third of its whole height, a short small body, big round friendly eyes, tiny nose, gentle smile, smooth simple shapes, short thick arms and legs, hands and arms resting close to the body, both feet flat, standing on a thick round flat base";
const PAGE = "The whole doll from head to base fills the picture, alone on a plain light grey background, evenly lit. No text, no toys or props, no other people.";

/** What the photo editor is told. `who`: skin, hair or head covering, and clothes with their colours, in plain words; without it the
 * editor drifts to pale skin and its own colours (tests, 2026-12-25). `front` is drawn from the photo, the other sides from the drawn front. Pure + tested. */
export function dollPrompt(side: ViewId, who = ""): string {
  if (side === "front")
    return `Turn the person in this photo into a ${BODY}. ${who ? `This person has: ${who.trim().replace(/\.$/, "")}. The doll has exactly these colours, the skin colour above all. ` : ""}Keep who they are: the same face, exactly the same skin colour as in the photo, never lighter, hair and head covering, and the same clothes and colours, fully dressed. Copy only what they are really wearing: add nothing to the face or head that isn't in the photo. If the photo doesn't show the whole body, finish the outfit in the same colours: long sleeves down to the wrists, long loose trousers or a long skirt down to the shoes, and simple closed shoes. Straight-on front view, facing the camera, camera level with its middle, no perspective. ${PAGE}`;
  const seen = {
    back: "seen from exactly behind, its back facing the camera, no face visible",
    left: "a pure side profile, its nose pointing to the LEFT edge of the picture",
    right: "a pure side profile, its nose pointing to the RIGHT edge of the picture",
  }[side];
  return `Show this exact same doll ${seen}. Same pose, size, clothes, colours and round base, true proportions, orthographic product view, camera level with its middle. ${PAGE}`;
}

/** The whole plan from one photo of one person, named by queuePhotoName. Runs like any drawn plan (og_print.py `_draw`). Pure + tested. */
export function dollPlan(o: { photo: ViewId; stamp: string; tries: number; height_mm: number; printer: PrinterId; seed: () => number; who?: string }): MakeBody {
  const { stamp, seed } = o;
  const file = (v: ViewId) => `og-print-${stamp}ai-${v}.png`;
  const order: ViewId[] = ["front", "back", "left", "right"]; // the front first: the others are drawn from it
  const label = (v: ViewId) => (v === "front" ? "Doll" : VIEWS.find((x) => x.id === v)!.label);
  const draw = order.map((v) => ({
    id: v,
    label: label(v),
    file: file(v),
    graphs: [0, 1].map(() => editWorkflow(v === "front" ? queuePhotoName(stamp, o.photo) : file("front"), null, dollPrompt(v, o.who), seed())),
  }));
  const photos = VIEWS.map(({ id }) => ({ id, file: file(id), cut: `og-print-${stamp}-${id}-cut.png`, label: label(id), drawn: true }));
  const cuts = photos.map((p) => ({ id: p.id, file: p.cut }));
  const shapes = Array.from({ length: o.tries }, () => {
    const s = seed();
    return [shapeWorkflow(cuts, s, 1536, true), shapeWorkflow(cuts, s, 1024, true)];
  });
  return { photos, draw, cutout: cutoutWorkflow(photos.map((p) => p.file)), shapes, height_mm: o.height_mm, printer: o.printer };
}
