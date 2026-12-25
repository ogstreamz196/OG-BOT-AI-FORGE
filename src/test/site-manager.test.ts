import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { Peer } from "@/lib/drive-link";
import { staticIssues } from "@/lib/site-check";
import { claudeBrief, claudePeer, countMedia, inventedContacts, isBig, leftOff, localBrief, mediaNote, outline, readBrief, settleStyles, taskFor, wantsBrief } from "@/lib/site-manager";
import { brokenPictures, codeOnly, inlineMedia, MAX_SLOTS, orderMissing, orderOf, unembed, waiting, waitingArt, type Slot } from "@/lib/site-media";
import { BLANK, buildDoc, workspace } from "@/lib/workspace";

const hero: Slot = { file: "media/hero.jpg", kind: "picture", prompt: "a doll (pink) & 'friends' <3", alt: "Doll", shape: "wide" };
const DONE = "data:image/jpeg;base64,AAAA";
const page = (body: string, js = "", css = "") => ({ "index.html": body, "styles.css": css, "app.js": js });

beforeEach(() => workspace._reset());
afterEach(() => localStorage.clear());

describe("pictures in a site", () => {
  it("a waiting backdrop remembers what to make", () => {
    const art = waitingArt(hero);
    expect(orderOf(hero.file, art)).toEqual(hero);
    expect(orderOf(hero.file, DONE)).toBeNull();
    expect(art).not.toMatch(/['()"<>\s]/); // safe inside src="…" and url(…)
  });

  it("swaps grey boxes, made-up addresses and missing files for real orders", () => {
    const files = page(
      `<img src="https://via.placeholder.com/300" alt="Barbie"><img class="x" alt="Happy family" src=""><img src="https://my.shop/real.jpg" alt="ok"><img src="data:image/png;base64,AA" alt="ok">`,
      `const items=[{image:"images/doll-one.png"}]; a.download = "doll.png"; x.src = \`\${p.image}\`;`,
      `.hero{background:url('hero-bg.jpg')}`,
    );
    expect(brokenPictures(files)).toEqual(["Barbie", "Happy family", "hero bg", "doll one"]);
    const next = { ...files, ...orderMissing(files, [], "Islamic dolls") };
    expect(next["index.html"]).toContain('src="media/barbie.jpg"');
    expect(next["index.html"]).toContain('src="media/happy-family.jpg"');
    expect(next["index.html"]).toContain("https://my.shop/real.jpg");
    expect(next["app.js"]).toContain('image:"media/doll-one.jpg"');
    expect(next["app.js"]).toContain('download = "doll.png"');
    expect(next["styles.css"]).toContain("url('media/hero-bg.jpg')");
    expect(waiting(next).map((s) => [s.file, s.shape])).toEqual([
      ["media/barbie.jpg", "square"], ["media/happy-family.jpg", "square"], ["media/hero-bg.jpg", "wide"], ["media/doll-one.jpg", "square"],
    ]);
    expect(waiting(next)[0]!.prompt).toBe("Barbie. For a website about: Islamic dolls");
    expect(brokenPictures(next)).toEqual([]);
    expect(orderMissing(next, [], "")).toEqual({}); // nothing left to do
  });

  it("uses the manager's own order when the page names it, and skips ones the page left out", () => {
    const files = page(`<img src="media/hero.jpg" alt="Doll">`);
    const next = { ...files, ...orderMissing(files, [hero, { ...hero, file: "media/unused.jpg" }], "dolls") };
    expect(waiting(next)).toEqual([hero]);
    expect("media/unused.jpg" in next).toBe(false);
  });

  it("never orders more than the limit", () => {
    const files = page(Array.from({ length: 20 }, (_, i) => `<img src="img${i}.jpg" alt="Toy ${"abcdefghijklmnopqrstuvwxyz"[i]}">`).join(""));
    const next = { ...files, ...orderMissing(files, [], "") };
    expect(waiting(next)).toHaveLength(MAX_SLOTS);
    expect(brokenPictures(next)).toEqual([]);
  });

  it("models never read picture data; the page people see has it inside", () => {
    const files = { ...page(`<img src="media/hero.jpg">`, "", ".a{background:url(./media/hero.jpg)}"), "media/hero.jpg": DONE };
    expect(Object.keys(codeOnly(files))).toEqual(["index.html", "styles.css", "app.js"]);
    const doc = buildDoc(files);
    expect(doc).toContain(`<img src="${DONE}">`);
    expect(doc).toContain(`url(${DONE})`);
    expect(Object.keys(inlineMedia(files))).toEqual(["index.html", "styles.css", "app.js"]);
    // A ZIP keeps finished pictures as files and only puts the backdrops in the page.
    const zip = inlineMedia({ ...files, "index.html": `<img src="media/hero.jpg"><img src="media/b.jpg">`, "media/b.jpg": waitingArt(hero) }, "waiting");
    expect(zip["index.html"]).toContain('src="media/hero.jpg"');
    expect(zip["index.html"]).toContain("data:image/svg+xml,");
    expect("media/b.jpg" in zip).toBe(false);
  });

  it("moves pasted picture data out of the code", () => {
    const url = `data:image/png;base64,${"A".repeat(6000)}`;
    const next = unembed(page(`<img src="${url}"><img src="${url}">`));
    expect(next["index.html"]).toBe(`<img src="media/added.png"><img src="media/added.png">`);
    expect(next["media/added.png"]).toBe(url);
  });

  it("a finished picture lands in its own project and in the undo steps", () => {
    workspace.create("dolls");
    workspace.writeFiles({ "index.html": `<img src="media/hero.jpg">`, "media/hero.jpg": waitingArt(hero) });
    workspace.writeFile("app.js", "1");
    workspace.open("blank-app");
    workspace.fillIn("dolls", "media/hero.jpg", DONE);
    expect(workspace.get().files["media/hero.jpg"]).toBeUndefined();
    workspace.open("dolls");
    expect(workspace.get().files["media/hero.jpg"]).toBe(DONE);
    workspace.undo();
    expect(workspace.get().files["media/hero.jpg"]).toBe(DONE);
    workspace.fillIn("dolls", "media/other.jpg", DONE);
    expect("media/other.jpg" in workspace.get().files).toBe(false);
  });

  it("the tester no longer passes a page with grey boxes", () => {
    expect(staticIssues(page(`<img src="https://placehold.co/300" alt="Barbie">`)).map((i) => i.text).join()).toMatch(/1 picture is missing or only a grey box \(Barbie\)/);
    expect(staticIssues(page(`<p>Hi</p>`))).toEqual([]);
  });
});

describe("the manager", () => {
  const site = page("<h1>Dolls</h1><p>Custom dolls</p>");
  it("plans real work and leaves small tweaks to the writer", () => {
    expect(isBig("doll shop", BLANK)).toBe(true);
    expect(isBig("make me a site for my barber shop", BLANK)).toBe(true);
    expect(wantsBrief("add a button", BLANK)).toBe(false);
    expect(isBig("make the site look much more professional please", site)).toBe(true);
    expect(isBig("make it pink", site)).toBe(false);
    expect(wantsBrief("make it pink", site)).toBe(false);
    expect(wantsBrief("change the title to Printcess", site)).toBe(false);
    expect(wantsBrief("i dont see any visuals or images, add it", site)).toBe(true);
    expect(wantsBrief("make it pink", page(`<img src="">`))).toBe(true);
  });

  const answer = {
    about: "Islamic dolls", approach: "Soft pink", tasks: ["Page", "Features", "Polish", "Extra"],
    pictures: [
      { name: "Hero", kind: "picture", shows: "a doll in a studio", alt: 'A "nice" doll', shape: "wide", where: "top" },
      { name: "hero", kind: "video", shows: "a turning doll", alt: "Turning doll", shape: "round" },
      { name: "empty", shows: "" },
    ],
  };
  it("checks a brief before using it", () => {
    const b = readBrief(JSON.stringify(answer), BLANK, "doll shop")!;
    expect(b.tasks).toHaveLength(3); // a new site always gets the full treatment
    expect(b.tasks[0]).toMatch(/^Build the full page: .* notes: Page$/);
    expect(readBrief({ approach: "Pink", tasks: [":{"] }, BLANK, "doll shop")!.tasks[2]).toMatch(/^Polish the design/);
    expect(b.pictures.map((p) => [p.file, p.kind, p.shape])).toEqual([["media/hero.jpg", "picture", "wide"], ["media/hero-2.jpg", "picture", "square"]]); // no video unless asked
    expect(readBrief(answer, BLANK, "doll shop with a video")!.pictures[1]).toMatchObject({ file: "media/hero.mp4", kind: "video" });
    expect(b.pictures[0]!.prompt).toBe("a doll in a studio. Theme: Islamic dolls."); // each picture is made without seeing the site
    expect(readBrief(answer, site, "add pictures")!.tasks).toEqual(["Page"]);
    expect(readBrief("sorry", BLANK, "x")).toBeNull();
    const t = taskFor(b, 1, "doll shop");
    expect(t.request).toContain("Task 2 of 3");
    expect(t.context).toContain(`<img src="media/hero.jpg" alt="A 'nice' doll"> (wide, for top)`);
  });

  it("shows the manager the page without picture data", () => {
    const o = outline({ ...page(`<h1 class="a">Dolls</h1><script>x()</script><img src="" alt="Barbie">`), "media/a.jpg": DONE });
    expect(o).toContain("<h1>Dolls</h1>");
    expect(o).not.toMatch(/base64|x\(\)/);
    expect(o).toMatch(/already has: media\/a.jpg[\s\S]*grey boxes: Barbie/);
  });

  it("asks Claude only for a whole site, with a kit that knows how and enough of the plan left", () => {
    const peer = (status: object) => [{ id: "intel", base: "https://intel", remote: true, status: { planner: true, version: "1.9.56", ...status } }] as unknown as Peer[];
    expect(claudePeer(peer({}), true)?.id).toBe("intel");
    expect(claudePeer(peer({ version: "1.10.0" }), true)?.id).toBe("intel");
    expect(claudePeer(peer({}), false)).toBeNull();
    expect(claudePeer(peer({ version: "1.9.55" }), true)).toBeNull();
    expect(claudePeer(peer({ claude_usage: { left: 20, warn: true } }), true)).toBeNull();
    localStorage.setItem("og-claude-plans", "off");
    expect(claudePeer(peer({}), true)).toBeNull();
  });

  it("reads a brief from the local model or from Claude", async () => {
    let sent: Record<string, unknown> = {};
    const reply = (body: unknown, status = 200) => (async (_u: string, init: RequestInit) => ((sent = JSON.parse(String(init.body))), new Response(JSON.stringify(body), { status }))) as unknown as typeof fetch;
    const mine = await localBrief({ ollama: "http://x", model: "gpt-oss:20b", text: "doll shop", files: BLANK, fetchFn: reply({ message: { content: JSON.stringify(answer) } }) });
    expect(mine?.about).toBe("Islamic dolls");
    expect(sent).toMatchObject({ model: "gpt-oss:20b", think: "low", stream: false });
    const signal = new AbortController().signal;
    expect((await claudeBrief({ base: "https://intel", text: "doll shop", files: BLANK, signal, fetchFn: reply({ site: answer }) }))?.pictures).toHaveLength(2);
    expect(sent["site"]).toContain("project manager");
    expect(await claudeBrief({ base: "https://intel", text: "x", files: BLANK, signal, fetchFn: reply({ error: "slow" }, 504) })).toBeNull();
  });

  it("notices ordered pictures the page left out", () => {
    const b = readBrief(answer, site, "add pictures")!;
    expect(leftOff(b, page(`<img src="media/hero.jpg">`))).toMatch(/aren't on it: media\/hero-2\.jpg \(Turning doll\)/);
    expect(leftOff(b, page(`<img src="media/hero.jpg"><img src="media/hero-2.jpg">`))).toBeNull();
    expect(leftOff(null, site)).toBeNull();
  });

  it("repairs pop-ups that open by themselves and sections that never appear", () => {
    const css = ".modal{display:flex}[data-animate]{animation:fadeUp .6s ease-out forwards;opacity:0}.a{animation:spin 2s linear infinite, cubic-bezier(.1,.2,.3,1) glow 1s}@keyframes spin{to{rotate:1turn}}";
    const f = page(`<div class="modal" id="m" hidden>Hi</div>`, `new IntersectionObserver(()=>el.classList.add('visible'))`, css);
    const next = settleStyles(f)["styles.css"]!;
    expect(next).toContain("[hidden]{display:none!important}");
    expect(next).toContain("@keyframes fadeUp{");
    expect(next).toContain("@keyframes glow{");
    expect(next).not.toContain("@keyframes spin{from");
    expect(next).toContain(".visible{opacity:1!important");
    expect(settleStyles({ ...f, "styles.css": next })).toEqual({});
    expect(settleStyles(page("<p>hidden gems</p>", "", ".a{color:red}"))).toEqual({});
  });

  it("spots contact details nobody gave", () => {
    const f = page(`<a href="mailto:info@dolls.com">info@dolls.com</a><p>Call +1 (555) 123‑4567</p><input placeholder="you@mail.com"><p>In 2026, 100 x 200 mm</p>`);
    expect(inventedContacts(f, "")).toEqual(["info@dolls.com", "+1 (555) 123‑4567"]);
    expect(inventedContacts(f, "mail INFO@dolls.com or 1 555 1234567")).toEqual([]);
  });

  it("asks a second time when a new site's plan has no pictures", async () => {
    const plans = [{ approach: "x", tasks: [":{"], pictures: [] }, { ...answer, pictures: [1, 2, 3].map((n) => ({ ...answer.pictures[0], name: `p${n}` })) }];
    let asked = 0;
    const fetchFn = (async () => new Response(JSON.stringify({ message: { content: JSON.stringify(plans[asked++]) } }))) as unknown as typeof fetch;
    expect((await localBrief({ ollama: "http://x", model: "m", text: "doll shop", files: BLANK, fetchFn }))?.pictures).toHaveLength(3);
    expect(asked).toBe(2);
  });

  it("says plainly what was made and what wasn't", () => {
    expect(mediaNote([hero, hero], [], "")).toBe("Made 2 pictures and put them in the site.");
    expect(countMedia([hero, { kind: "video" }])).toBe("1 picture and a video");
    expect(mediaNote([], [hero], "the Pocket 4 with the RTX 5080 isn't on.")).toMatch(/^Still to make: 1 picture\. The reason: the Pocket 4 .* isn't on\. A soft backdrop holds its place\./);
  });
});
