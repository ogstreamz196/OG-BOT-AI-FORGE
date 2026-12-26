import assert from "node:assert/strict";
import { mkdir, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { join } from "node:path";

const require = createRequire(import.meta.url);
const { chromium } = require(process.env.PLAYWRIGHT_MODULE ?? "playwright");
const base = process.env.FORGE_TEST_URL ?? "http://127.0.0.1:4173";
const origin = new URL(base).origin;
const out = process.env.FORGE_SCREENSHOTS ?? "artifacts/forge-browser";
await mkdir(out, { recursive: true });

const viewports = [
  { name: "portrait", width: 390, height: 844 },
  { name: "landscape", width: 844, height: 390 },
  { name: "desktop", width: 1440, height: 900 },
];
const browser = await chromium.launch({ headless: true });
const result = [];
let failures = 0;

async function checkLayout(page, label) {
  const problems = await page.evaluate(() => {
    const issues = [];
    if (document.documentElement.scrollWidth > innerWidth + 1) {
      issues.push("document overflows horizontally");
    }
    const buttons = [...document.querySelectorAll(".forge-studio-header button")].filter(
      (el) => el.getBoundingClientRect().width > 0 && el.getBoundingClientRect().height > 0,
    );
    const boxes = buttons.map((el) => {
      const r = el.getBoundingClientRect();
      const name = el.getAttribute("aria-label") || el.getAttribute("title") || el.textContent?.trim();
      if (r.left < -1 || r.right > innerWidth + 1) issues.push("Off-screen header control: " + name);
      if (r.width < 44 || r.height < 44) issues.push("Small header target: " + name + " (" + r.width + " × " + r.height + ")");
      if (r.top < -1 || r.bottom > innerHeight + 1) issues.push("Vertically off-screen header control: " + name);
      return { name, l: r.left, r: r.right, t: r.top, b: r.bottom };
    });
    for (let i = 0; i < boxes.length; i++) {
      for (let j = i + 1; j < boxes.length; j++) {
        const a = boxes[i], b = boxes[j];
        if (Math.min(a.r,b.r) - Math.max(a.l,b.l) > 1 &&
            Math.min(a.b,b.b) - Math.max(a.t,b.t) > 1) {
          issues.push("Overlapping header controls: " + a.name + " / " + b.name);
        }
      }
    }
    return issues;
  });
  assert.deepEqual(problems, [], label + ": " + problems.join("; "));
}

try {
  for (const { name, width, height } of viewports) {
    const context = await browser.newContext({
      viewport: { width, height },
      deviceScaleFactor: 1,
      reducedMotion: "reduce",
      serviceWorkers: "block",
    });
    // No live backend, auth, paid API, hardware or service worker can receive requests.
    await context.route("**/*", (route) => {
      const request = route.request();
      const url = new URL(request.url());
      if (url.origin !== origin || !["GET","HEAD"].includes(request.method()) ||
          /^\/(api|rpc)(\/|$)/.test(url.pathname)) return route.abort("blockedbyclient");
      return route.continue();
    });
    // Simulate a browser that chose the retired appearance before this release.
    await context.addInitScript(() => localStorage.setItem("og-forge-design", "signature"));
    const page = await context.newPage();
    const exceptions = [];
    const assets = [];
    page.on("pageerror", (error) => exceptions.push(error.message));
    page.on("response", (response) => {
      const type = response.request().resourceType();
      if (new URL(response.url()).origin === origin && response.status() >= 400 &&
          ["script","stylesheet","image","font"].includes(type)) {
        assets.push(response.status() + " " + new URL(response.url()).pathname);
      }
    });
    const file = (suffix) => join(out, name + "-" + suffix + ".png");
    const shot = (suffix) => page.screenshot({ path: file(suffix), animations: "disabled" });
    const settings = () => page.getByRole("button", { name: "Settings", exact: true });
    try {
      await page.goto(base, { waitUntil: "domcontentloaded" });
      await settings().waitFor({ timeout: 30_000 });
      await page.locator(".forge-studio-shell").waitFor();
      await page.waitForFunction(() => document.documentElement.dataset.aiMode === "off" &&
        localStorage.getItem("og-forge-design") === null);
      assert.equal(await page.locator("html").getAttribute("data-forge-design"), null,
        "legacy theme preference must not override the original");
      const originalBackground = await page.locator("html").evaluate((el) =>
        getComputedStyle(el).getPropertyValue("--background").trim());
      assert.match(originalBackground, /^oklch\((?:0?\.12|12%)\s+0?\.035\s+266\)/,
        "original indigo studio background must remain active");
      assert.equal(await page.getByRole("group", { name: "Studio appearance" }).count(), 0);
      // Inspect the exact install assets (local GET only) rather than trusting declared sizes.
      // The maskable artwork's non-background pixels must fit the central safe circle.
      const install = await page.evaluate(async () => {
        const link = document.querySelector('link[rel="manifest"]');
        const response = await fetch(link.href);
        if (!response.ok) throw new Error("Manifest fetch failed: " + response.status);
        const manifest = await response.json();
        const inspect = async (src, maskable=false) => {
          const img = new Image(); img.src = src; await img.decode();
          const n=img.naturalWidth, h=img.naturalHeight, canvas=document.createElement("canvas");
          canvas.width=n;canvas.height=h;
          const ctx=canvas.getContext("2d",{willReadFrequently:true});ctx.drawImage(img,0,0);
          const pixels=ctx.getImageData(0,0,n,h).data;
          let transparent=0,unsafe=0,artwork=0;
          for(let y=0;y<h;y++)for(let x=0;x<n;x++){
            const i=(y*n+x)*4, isBackground=pixels[i]===10&&pixels[i+1]===14&&pixels[i+2]===23;
            if(pixels[i+3]!==255) transparent++;
            if(!isBackground) artwork++;
            if(maskable&&Math.hypot(x+.5-n/2,y+.5-h/2)>n*.4&&!isBackground)unsafe++;
          }
          return {src,w:n,h,transparent,unsafe,artwork};
        };
        const icons=await Promise.all(manifest.icons.map(i=>inspect(i.src,i.purpose==="maskable")));
        const apple=document.querySelector('link[rel="apple-touch-icon"]');
        const favicon=document.querySelector('link[rel="icon"][type="image/png"]');
        const appleInfo=await inspect(apple.href);
        const faviconInfo=await inspect(favicon.href);
        const { icons: entries, ...identity }=manifest;
        return {entries,identity,icons,apple:{href:apple.getAttribute("href"),sizes:apple.getAttribute("sizes"),...appleInfo},
          favicon:{href:favicon.getAttribute("href"),sizes:favicon.getAttribute("sizes"),...faviconInfo}};
      });
      assert.deepEqual(install.identity,{
        name:"OGSTREAMZ presentz OFFLINE FORGE",short_name:"Offline Forge",
        description:"Offline, all-in-one AI studio powered by OG BOT: build apps, code, music and video on your own GPU.",
        start_url:"/",scope:"/",display:"standalone",orientation:"portrait",background_color:"#0a0e17",theme_color:"#0a0e17",
      },"installed app identity and behavior remain unchanged");
      assert.deepEqual(install.entries.map(i=>[i.src,i.sizes,i.type,i.purpose]),[
        ["/icon-192.png","192x192","image/png","any"],["/icon-512.png","512x512","image/png","any"],
        ["/icon-maskable-192.png","192x192","image/png","maskable"],["/icon-maskable-512.png","512x512","image/png","maskable"],
      ]);
      for(let index=0;index<install.icons.length;index++){
        const icon=install.icons[index],n=Number(install.entries[index].sizes.split("x")[0]);
        assert.equal(icon.w,n,"real PNG width matches declared size");
        assert.equal(icon.h,n,"real PNG height matches declared size");
        assert.equal(icon.transparent,0,"launcher icon has opaque background");
        assert.equal(icon.unsafe,0,"maskable art fits the safe circle");
        assert.ok(icon.artwork>n*n*.1,"launcher artwork is not blank");
      }
      assert.equal(install.apple.href,"/apple-touch-icon.png");
      assert.equal(install.apple.sizes,"180x180");
      assert.deepEqual([install.apple.w,install.apple.h,install.apple.transparent],[180,180,0]);
      assert.equal(install.favicon.href,"/favicon.png");
      assert.equal(install.favicon.sizes,"64x64");
      assert.deepEqual([install.favicon.w,install.favicon.h],[64,64]);
      // A test-only contact sheet lets the reviewer inspect actual decoded icons at launcher
      // and small favicon sizes. Remove it before every existing appearance assertion.
      await page.evaluate(async () => {
        const panel=document.createElement("div"); panel.id="forge-install-icon-preview";
        panel.style.cssText="position:fixed;left:12px;top:12px;z-index:99999;width:min(800px,calc(100vw - 24px));box-sizing:border-box;padding:12px;border-radius:12px;background:#20252c;color:white;display:grid;grid-template-columns:repeat(auto-fit,minmax(100px,1fr));gap:10px;font:12px system-ui;text-align:center";
        for(const [src,label,maskable] of [
          ["/icon-192.png","192 px",false],["/icon-512.png","512 px",false],["/icon-maskable-192.png","Maskable 192",true],
          ["/icon-maskable-512.png","Maskable 512",true],["/apple-touch-icon.png","Apple 180",false],["/favicon.png","Favicon 64",false],
        ]){
          const cell=document.createElement("div");cell.style.cssText="display:grid;gap:6px;justify-items:center;padding:7px;background:#151b24;border-radius:8px";
          const caption=document.createElement("span");caption.textContent=label;cell.append(caption);
          for(const n of [64,32]){
            const img=new Image();img.src=src;img.alt=label+" at "+n+" px";img.style.cssText="display:block;width:"+n+"px;height:"+n+"px;"+(maskable?"border-radius:50%;":"");
            await img.decode();cell.append(img);
          }
          panel.append(cell);
        }
        document.body.append(panel);
      });
      await page.locator("#forge-install-icon-preview").screenshot({path:file("install-icons"),animations:"disabled"});
      await page.locator("#forge-install-icon-preview").evaluate(el=>el.remove());

      // All six ordinary customer controls have separate 44px hit areas; any visible
      // desktop-only extra controls (e.g. Jobs) meet the same minimum.
      const topbar = page.locator(".forge-studio-header");
      const six = [
        topbar.getByRole("button", { name: "Chats", exact: true }),
        topbar.locator('button[aria-label*=". Model "]'),
        topbar.getByRole("button", { name: "Create", exact: true }),
        topbar.getByRole("button", { name: "Build", exact: true }),
        topbar.getByRole("button", { name: "Tools", exact: true }),
        topbar.getByRole("button", { name: "Settings", exact: true }),
      ];
      for (const control of six) {
        await control.waitFor();
        const box = await control.boundingBox();
        assert.ok(box && box.width >= 44 && box.height >= 44 && box.x >= 0 && box.x + box.width <= width + 1 &&
          box.y >= 0 && box.y + box.height <= height + 1, "six header controls must fit and meet 44px targets");
        assert.ok(await control.evaluate(el => {
          const r = el.getBoundingClientRect();
          return el.contains(document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2));
        }), "each header center hits its own control");
      }
      await six[1].focus();
      await page.keyboard.press("Shift+Tab");
      assert.equal(await six[0].evaluate(el => document.activeElement === el), true,
        "Chats is the first keyboard target before Engine");
      const visibleHeader = await topbar.getByRole("button").all();
      const visibleInOrder = [];
      for (const control of visibleHeader) if (await control.isVisible()) visibleInOrder.push(control);
      assert.ok(visibleInOrder.length >= 6);
      for (let index = 0; index < visibleInOrder.length; index++) {
        if (index > 0) await page.keyboard.press("Tab");
        assert.equal(await visibleInOrder[index].evaluate(el => document.activeElement === el), true,
          "every visible header button is independently keyboard reachable");
        assert.equal(await visibleInOrder[index].evaluate(el => {
          const css = getComputedStyle(el);
          return el.matches(":focus-visible") && css.outlineStyle !== "none" && parseFloat(css.outlineWidth) >= 2;
        }), true, "keyboard focus must be visibly outlined");
      }
      await checkLayout(page, name + " header targets");
      await shot("header-focus-targets");
      const composer = page.getByRole("textbox", { name: "Describe what to create" });
      const radios = page.getByRole("radiogroup", { name: "What to make" }).getByRole("radio");
      await composer.focus();
      assert.equal(await composer.evaluate(el => document.activeElement === el), true);
      await page.keyboard.press("Tab");
      assert.equal(await radios.first().evaluate(el => document.activeElement === el), true,
        "first mode is keyboard reachable from the composer");
      for (const radio of await radios.all()) {
        const box = await radio.boundingBox();
        assert.ok(box && box.width >= 44 && box.height >= 44 && box.x >= 0 &&
          box.x + box.width <= width + 1, "creation mode must fit and meet 44px target");
      }
      assert.equal(await page.getByRole("heading", { name: "What will you create?" }).count(), 1);
      assert.equal(await page.getByRole("region", { name: "Ideas to try" }).count(), 1);
      // Reach content below the fold in both phone orientations without opening a studio.
      const idea = page.getByRole("region", { name: "Ideas to try" }).getByRole("button").last();
      await idea.scrollIntoViewIfNeeded();
      const visibleIdea = await idea.boundingBox();
      assert.ok(visibleIdea && visibleIdea.x >= 0 && visibleIdea.y >= 0 &&
        visibleIdea.x + visibleIdea.width <= width + 1 && visibleIdea.y + visibleIdea.height <= height + 1,
        "the last sample card must be reachable by scrolling");
      await shot("original-home-ideas");
      const heading = page.getByRole("heading", { name: "What will you create?" });
      await heading.scrollIntoViewIfNeeded();
      await shot("original-home");
      await checkLayout(page, name + " original");

      async function verifySettings() {
        await settings().click();
        const settingsTabs = page.getByRole("tablist", { name: "Settings sections" });
        await settingsTabs.waitFor();
        assert.equal(await page.getByRole("group", { name: "Studio appearance" }).count(), 0);
        assert.equal(await page.getByRole("heading", { name: "Studio appearance" }).count(), 0);
        assert.equal(await page.getByRole("button", { name: /Signature$|Original$/ }).count(), 0,
          "no alternate theme controls should be shown");
        const allTabs = await settingsTabs.getByRole("tab").all();
        assert.equal(allTabs.length, 4, "existing Settings sections must remain");
        for (const tab of allTabs) {
          const b = await tab.boundingBox();
          assert.ok(b && b.height >= 44 && b.width >= 44 && b.x >= 0 && b.x + b.width <= width + 1,
            "settings tabs must fit the viewport and meet the 44px target");
        }
        const machineList = page.getByRole("list", { name: "Your machines" });
        await machineList.waitFor();
        for (const machine of ["Intel PC", "Pocket 4", "RTX 5080"]) {
          const card = machineList.getByText(machine, { exact: true });
          await card.waitFor();
          const bounds = await card.boundingBox();
          assert.ok(bounds && bounds.x >= 0 && bounds.x + bounds.width <= width + 1,
            machine + " label must fit viewport");
        }
        const rowLayout = await machineList.evaluate(list => ({
          grid: getComputedStyle(list).display,
          clips: [...list.children].filter(el => el.scrollWidth > el.clientWidth + 1).length,
          overlaps: [...list.children].some((el,i,all) => all.slice(i+1).some(other => {
            const a = el.getBoundingClientRect(), b = other.getBoundingClientRect();
            return Math.min(a.right,b.right)-Math.max(a.left,b.left)>1 &&
              Math.min(a.bottom,b.bottom)-Math.max(a.top,b.top)>1;
          })),
        }));
        assert.deepEqual(rowLayout, { grid: "grid", clips: 0, overlaps: false },
          "machine hardware cards must fit without clipping or overlap");
        await allTabs[0].focus();
        assert.equal(await allTabs[0].evaluate(el => document.activeElement === el), true);
        await page.keyboard.press("Tab");
        assert.equal(await allTabs[1].evaluate(el => document.activeElement === el), true,
          "settings tabs must remain keyboard reachable");
        const setup = page.getByRole("button", { name: "Download 1-click setup", exact: true });
        await setup.waitFor();
        const setupBounds = await setup.boundingBox();
        assert.ok(setupBounds && setupBounds.height >= 44 && setupBounds.width >= 44 &&
          setupBounds.x >= 0 && setupBounds.x + setupBounds.width <= width + 1,
          "setup action must fit the viewport and meet the 44px target");
        await checkLayout(page, name + " settings");
        return settingsTabs;
      }
      let settingsTabs = await verifySettings();
      await shot("original-settings");
      await settingsTabs.getByRole("tab", { name: "Workspace & data", exact: true }).click();
      assert.equal(await page.getByRole("link", { name: /Shared Gallery/ }).count(), 0,
        "customer settings must not show the Dev gallery shortcut");
      await page.keyboard.press("Escape");
      await settingsTabs.waitFor({ state: "hidden" });

      // A subsequent launch with the same stale preference must still use Original.
      await page.reload({ waitUntil: "domcontentloaded" });
      await page.waitForFunction(() => document.documentElement.dataset.aiMode === "off" &&
        localStorage.getItem("og-forge-design") === null);
      assert.equal(await page.locator("html").getAttribute("data-forge-design"), null);
      assert.equal(await page.locator("html").evaluate((el) =>
        getComputedStyle(el).getPropertyValue("--background").trim()), originalBackground);
      settingsTabs = await verifySettings();

      if (name === "desktop") {
        // CSS-only simulated machine attributes; never connect to physical machines.
        const colours = await page.evaluate(() => {
          const el = document.documentElement;
          const prior = [el.dataset.aiMode, el.dataset.beast, el.dataset.forgeDesign];
          const values = [];
          for (const mode of ["intel","laptop","docked"]) {
            el.dataset.aiMode = mode;
            el.dataset.beast = mode === "docked" ? "on" : "off";
            const a = getComputedStyle(el).getPropertyValue("--primary").trim();
            el.dataset.forgeDesign = "signature";
            const b = getComputedStyle(el).getPropertyValue("--primary").trim();
            delete el.dataset.forgeDesign;
            values.push({ mode, original: a, staleAttribute: b });
          }
          for (const [key, value] of [["aiMode",prior[0]],["beast",prior[1]],["forgeDesign",prior[2]]]) {
            if (value === undefined) delete el.dataset[key]; else el.dataset[key] = value;
          }
          return values;
        });
        for (const c of colours) assert.equal(c.original, c.staleAttribute, c.mode + " accent altered");
        assert.equal(new Set(colours.map((c) => c.original)).size, 3, "machine accent modes indistinguishable");
      }
      await page.keyboard.press("Escape");
      await settingsTabs.waitFor({ state: "hidden" });
      await page.getByRole("button", { name: "Tools", exact: true }).click();
      const find = page.getByRole("searchbox", { name: "Find a tool" });
      await find.fill("Shared Gallery");
      assert.equal(await page.getByRole("link", { name: /Shared Gallery/ }).count(), 0,
        "customer tools must not show the Dev gallery shortcut");
      await page.getByText(/No tool matches/).waitFor();
      await find.fill("Setup Guide");
      await page.getByRole("button", { name: /Setup Guide Drive kit and pairing/ }).waitFor();
      assert.equal(await page.getByRole("button", { name: "Setup Guide", exact: true }).count(), 0,
        "covered workspace must not remain accessible behind the overlay");
      assert.equal(await page.locator('[inert][aria-hidden="true"]').count(), 1);
      assert.equal(await page.locator('[inert][aria-hidden="true"]').evaluate((workspace) => {
        const button = workspace.querySelector("button");
        button?.focus();
        return document.activeElement === button;
      }), false, "covered controls must not accept keyboard focus");
      await page.keyboard.press("Escape");
      await find.waitFor({ state: "hidden" });
      await page.getByRole("button", { name: "Build", exact: true }).click();
      await page.waitForFunction(() => document.querySelector('button[aria-label="Build"][aria-current="page"]'));
      await page.getByRole("button", { name: "Create", exact: true }).click();
      await page.waitForFunction(() => document.querySelector('button[aria-label="Create"][aria-current="page"]'));
      // Keep the existing appearance context and its serviceWorkers:"block" safeguard
      // unchanged. Playwright's injected service-worker blocker and our legacy preference
      // setup cannot read navigator.serviceWorker/localStorage inside the opaque sandboxed
      // preview iframe. A fresh Dev-only context enforces the same no-worker rule at the
      // top frame, blocks the worker script and every external or mutation request, and
      // checks registrations. We retain all uncaught-exception assertions.
      {
        const context = await browser.newContext({
          viewport: { width, height }, deviceScaleFactor: 1, reducedMotion: "reduce",
        });
        await context.route("**/*", (route) => {
          const request = route.request();
          const url = new URL(request.url());
          if (url.origin !== origin || !["GET","HEAD"].includes(request.method()) ||
              /^\/(api|rpc)(\/|$)/.test(url.pathname) || url.pathname === "/sw.js") {
            return route.abort("blockedbyclient");
          }
          return route.continue();
        });
        await context.addInitScript(() => {
          if (window !== window.top) return;
          localStorage.setItem("og-dev-unlock", "1");
          localStorage.setItem("og-connectors-v1", JSON.stringify({ enabled: { ollama: false, comfyui: false, supabase: false }, config: {} }));
          if ("serviceWorker" in navigator) {
            navigator.serviceWorker.register = async () => {
              throw new Error("Service worker registration blocked in isolated visual verification");
            };
          }
        });
        const page = await context.newPage();
        const exceptions = [];
        const assets = [];
        page.on("pageerror", (error) => exceptions.push(error.message));
        page.on("response", (response) => {
          const type = response.request().resourceType();
          if (new URL(response.url()).origin === origin && response.status() >= 400 &&
              ["script","stylesheet","image","font"].includes(type)) {
            assets.push(response.status() + " " + new URL(response.url()).pathname);
          }
        });
        const shot = (suffix) => page.screenshot({ path: file(suffix), animations: "disabled" });
        try {
          async function targetBox(control, label) {
            await control.scrollIntoViewIfNeeded();
            const b = await control.boundingBox();
            assert.ok(b && b.width >= 44 && b.height >= 44 && b.x >= -1 &&
              b.x + b.width <= width + 1 && b.y >= -1 && b.y + b.height <= height + 1,
              label + " must be a reachable 44px control");
            return b;
          }
          // Build chat uses only the deterministic offline edit rules in this disposable
          // browser. Create a synthetic local project, inspect the real edit card, and
          // exercise Undo; never invoke an AI service, production account or device.
          await page.goto(base, { waitUntil: "domcontentloaded" });
          // The local-only dev entry appears only after client hydration. Do not click
          // the server-rendered Build button before its React handler is ready.
          await page.getByRole("button", { name: "Dev workbench", exact: true }).waitFor({ timeout: 30_000 });
          {
            const buildEntry = page.getByRole("button", { name: "Build", exact: true });
            await buildEntry.waitFor({ timeout: 30_000 });
            await buildEntry.click();
            await page.waitForFunction(() => document.querySelector('button[aria-label="Build"][aria-current="page"]'));
            const showBuildChat = page.getByRole("tab", { name: "Show Chat", exact: true });
            await showBuildChat.waitFor({ timeout: 30_000 });
            await showBuildChat.click();
            const chat = page.getByRole("region", { name: "Chat", exact: true });
            await chat.getByRole("heading", { name: "What shall we build?" }).waitFor();
            const project = chat.getByRole("combobox", { name: "Project", exact: true });
            const attach = chat.getByRole("button", { name: "Attach a screenshot", exact: true });
            const composer = chat.getByRole("textbox", { name: "Message OG BOT", exact: true });
            const send = chat.getByRole("button", { name: "Send", exact: true });
            await targetBox(project, "project picker");
            const suggestions = chat.getByRole("group", { name: "Quick build ideas" }).getByRole("button");
            assert.equal(await suggestions.count(), 6, "all original starting ideas remain");
            for (const suggestion of await suggestions.all()) await targetBox(suggestion, await suggestion.innerText());
            await shot("build-chat-ideas");
            await targetBox(attach, "attach screenshot");
            await targetBox(send, "send message");
            const composerPanel = chat.getByRole("group", { name: "Message composer", exact: true });
            const panelBox = await composerPanel.boundingBox();
            const chatBox = await chat.boundingBox();
            assert.ok(panelBox && chatBox && panelBox.x >= chatBox.x - 1 &&
              panelBox.x + panelBox.width <= chatBox.x + chatBox.width + 1,
              "composer must fit its pane");
            if (width === 1440) {
              assert.ok(panelBox.width <= 769 && Math.abs(panelBox.x + panelBox.width / 2 -
                (chatBox.x + chatBox.width / 2)) <= 2, "desktop composer aligns with centered conversation");
            }
            assert.equal(await send.isEnabled(), false, "empty prompt remains disabled");
            await checkLayout(page, name + " build chat");
            await shot("build-chat-composer");

            // This is a browser-local synthetic project, not an account or real stored workspace.
            await project.selectOption("__new");
            const projectName = chat.getByRole("textbox", { name: "New project name", exact: true });
            const create = chat.getByRole("button", { name: "Create project", exact: true });
            const cancel = chat.getByRole("button", { name: "Cancel", exact: true });
            await projectName.waitFor();
            await targetBox(create, "create project");
            await targetBox(cancel, "cancel project");
            const nameForTest = "forge-qa-long-project-name-for-responsive-checks";
            await projectName.fill(nameForTest);
            await create.focus();
            await page.keyboard.press("Enter");
            await project.waitFor();
            await page.waitForFunction(name => (document.querySelector('[aria-label="Project"]') || {}).value === name, nameForTest);
            await chat.getByRole("heading", { name: "What shall we build?" }).waitFor();

            // Attach an in-memory fixture only, and remove it without sending.
            await chat.locator('input[type="file"]').setInputFiles({
              name: "synthetic-screenshot-with-a-long-test-filename.png",
              mimeType: "image/png",
              buffer: Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jL1sAAAAASUVORK5CYII=", "base64"),
            });
            const remove = chat.getByRole("button", { name: "Remove screenshot", exact: true });
            await chat.getByRole("img", { name: "Attached screenshot", exact: true }).waitFor();
            await targetBox(remove, "remove screenshot");
            await shot("build-chat-attachment");
            await remove.focus();
            await page.keyboard.press("Enter");
            await remove.waitFor({ state: "detached" });
            await targetBox(composer, "message composer");
            await composer.focus();
            assert.equal(await composer.evaluate(el => document.activeElement === el), true);
            await composer.fill("Add a hero");
            assert.equal(await send.isEnabled(), true);
            await composer.press("Enter");
            const viewChanges = chat.getByRole("button", { name: "View changes", exact: true });
            await viewChanges.waitFor();
            const undo = chat.getByRole("button", { name: "Undo this edit", exact: true });
            await targetBox(viewChanges, "view changes");
            await targetBox(undo, "undo edit");
            const projectHtml = () => page.evaluate(name => JSON.parse(localStorage.getItem("og-workspace-v1") ?? "{}").projects?.[name]?.["index.html"] ?? "", nameForTest);
            assert.match(await projectHtml(), /og:start:hero/, "real offline rule changed only the fixture");
            await viewChanges.focus();
            await page.keyboard.press("Enter");
            const hideChanges = chat.getByRole("button", { name: "Hide changes", exact: true });
            assert.equal(await hideChanges.getAttribute("aria-expanded"), "true");
            await chat.getByText(/og:start:hero/).first().waitFor();
            await targetBox(hideChanges, "hide changes");
            await checkLayout(page, name + " build diff");
            await shot("build-chat-edit-diff");
            await undo.focus();
            await page.keyboard.press("Enter");
            await chat.getByText(/Undid an edit to/).waitFor();
            assert.doesNotMatch(await projectHtml(), /og:start:hero/, "Undo restored the local fixture");

            // Long, unbroken user text must wrap instead of forcing the shell offscreen.
            const longTitle = "FORGEQA".repeat(18);
            const longPrompt = "Set the title to " + longTitle;
            await composer.fill(longPrompt);
            await composer.press("Enter");
            const bubble = chat.getByText(longPrompt, { exact: true });
            await bubble.waitFor();
            await bubble.scrollIntoViewIfNeeded();
            assert.ok(await bubble.evaluate(el => el.scrollWidth <= el.clientWidth + 1),
              "long prompt must wrap within its bubble");
            await checkLayout(page, name + " build long text");
            await shot("build-chat-long-text");
            const quick = chat.getByRole("group", { name: "Quick edit ideas" }).getByRole("button");
            assert.equal(await quick.count(), 9, "all existing quick edit ideas remain");
            await targetBox(quick.last(), "last quick edit idea");
            await targetBox(chat.getByRole("button", { name: "New chat", exact: true }), "new Build chat");
            const split = page.getByRole("tab", { name: "Show Split", exact: true });
            if (await split.count()) {
              await split.click();
              await targetBox(attach, "split attach");
              await targetBox(send, "split send");
              await checkLayout(page, name + " build split");
              await shot("build-chat-split");
            }
          }

          // Exercise the actual Dev Workbench entry point with the local UI-only convenience
          // unlock in this isolated browser. No signed-in account, remote calls, device or jobs.
          const devEntry = page.getByRole("button", { name: "Dev workbench", exact: true });
          await devEntry.waitFor({ timeout: 30_000 });
          await devEntry.click();
          const showCode = page.getByRole("tab", { name: "Show Code & Preview", exact: true });
          await showCode.waitFor({ timeout: 30_000 });
          await showCode.click();
          const workbench = page.getByRole("region", { name: "Code & Preview", exact: true });
          const editorView = workbench.getByRole("group", { name: "Editor view" });
          const newFile = workbench.getByRole("button", { name: "New file", exact: true });
          const openFiles = workbench.getByRole("group", { name: "Open files" });
          const codeButton = editorView.getByRole("button", { name: "Code", exact: true });
          const previewButton = editorView.getByRole("button", { name: "Preview", exact: true });
          await newFile.waitFor();
          await codeButton.click();
          await workbench.getByRole("heading", { name: "Start building" }).waitFor();
          for (const control of [codeButton, previewButton, newFile]) {
            await targetBox(control, await control.getAttribute("aria-label") ?? await control.innerText());
          }
          await checkLayout(page, name + " dev empty");
          await shot("dev-workbench-empty");
          const lastSample = workbench.getByRole("button", { name: /Refactor: split a long React component/ });
          await targetBox(lastSample, "last starting-point sample");
          await shot("dev-workbench-samples");

          const makeFile = async (fileName) => {
            page.once("dialog", (dialog) => dialog.accept(fileName));
            await newFile.click();
            const group = openFiles.getByRole("group", { name: "File " + fileName, exact: true });
            await group.waitFor();
            return group;
          };
          const indexFile = await makeFile("index.html");
          const indexTab = indexFile.getByRole("button", { name: "index.html", exact: true });
          await indexTab.click();
          const editor = workbench.locator(".cm-content[contenteditable=true]");
          await editor.waitFor();
          await editor.click();
          await page.keyboard.insertText("<h1>Isolated Forge preview</h1>");
          await previewButton.click();
          await workbench.frameLocator("iframe[title='Live preview']").getByText("Isolated Forge preview").waitFor();
          assert.equal(await previewButton.getAttribute("aria-pressed"), "true");
          await checkLayout(page, name + " dev preview");
          await shot("dev-workbench-preview");

          const longName = "very-long-synthetic-project-notes-filename-for-responsive-file-tabs.md";
          await codeButton.click();
          const longFile = await makeFile(longName);
          const longTab = longFile.getByRole("button", { name: longName, exact: true });
          const closeLong = longFile.getByRole("button", { name: "Close file", exact: true });
          assert.equal(await longTab.getAttribute("aria-pressed"), "true", "new file still becomes active");
          await targetBox(closeLong, "close file");
          const closeDescription = await closeLong.getAttribute("aria-describedby");
          assert.ok(closeDescription);
          assert.equal(await longTab.locator("[id]").textContent(), longName, "full filename remains available");
          assert.equal(await longTab.locator("[id]").getAttribute("id"), closeDescription,
            "the separate close control is described by the correct filename");
          await targetBox(longTab, "long file tab");
          const closeBox = await targetBox(closeLong, "close file");
          const longTabBox = await longTab.boundingBox();
          assert.ok(longTabBox && longTabBox.x + longTabBox.width <= closeBox.x + 1,
            "file and close controls must not overlap");
          await shot("dev-workbench-open-files");
          assert.equal(await openFiles.locator("button button").count(), 0, "file control buttons must be siblings");
          await indexTab.click();
          assert.equal(await indexTab.getAttribute("aria-pressed"), "true");
          await targetBox(closeLong, "close long file");
          await closeLong.focus();
          assert.equal(await closeLong.evaluate(el => document.activeElement === el), true,
            "file close is keyboard reachable");
          await page.keyboard.press("Enter");
          await longFile.waitFor({ state: "detached" });
          assert.equal(await indexTab.getAttribute("aria-pressed"), "true",
            "closing another file must not activate it or remove the active file");
          await workbench.getByRole("button", { name: "Download file", exact: true }).waitFor();
          assert.equal(await workbench.getByRole("button", { name: "Download file", exact: true }).isEnabled(), true);
          await targetBox(workbench.getByRole("button", { name: "Download file", exact: true }), "download file");
          await checkLayout(page, name + " dev file tabs");
          await shot("dev-workbench-files");

          await page.getByRole("tab", { name: "Show Chat", exact: true }).click();
          const devChat = page.getByRole("region", { name: "Chat", exact: true });
          const modes = devChat.getByRole("group", { name: "Work mode", exact: true }).getByRole("button");
          assert.equal(await modes.count(), 3, "all work modes remain");
          for (const mode of await modes.all()) await targetBox(mode, await mode.innerText());
          await modes.first().focus();
          assert.equal(await modes.first().evaluate(el => document.activeElement === el), true);
          await page.keyboard.press("Enter");
          assert.equal(await modes.first().getAttribute("aria-pressed"), "true");
          const prompt = devChat.getByRole("textbox", { name: "Prompt", exact: true });
          await prompt.scrollIntoViewIfNeeded();
          await prompt.focus();
          assert.equal(await prompt.evaluate(el => document.activeElement === el), true,
            "chat composer remains reachable on short screens");
          const send = devChat.getByRole("button", { name: "Send prompt", exact: true });
          assert.equal(await send.isEnabled(), false, "empty prompt still cannot send");
          await targetBox(devChat.getByRole("button", { name: "Clear turns", exact: true }), "clear turns");
          await checkLayout(page, name + " dev chat");
          await shot("dev-workbench-chat");
          const showSplit = page.getByRole("tab", { name: "Show Split", exact: true });
          if (await showSplit.count()) {
            await showSplit.click();
            await targetBox(codeButton, "split editor code");
            await targetBox(newFile, "split editor new file");
            await targetBox(modes.first(), "split work mode");
            await checkLayout(page, name + " dev split");
            await shot("dev-workbench-split");
          }

          // Inspect settings presentation using synthetic local model marks only.
          // Do not click any model install/remove/default, refresh or workspace reset action.
          // Engine calls remain blocked by this isolated browser context.
          await page.evaluate(() => localStorage.setItem("og-models-v1", JSON.stringify({
            installed: { "qwen2.5-coder-14b": "installed", "qwen2.5-coder-7b": "installed" },
            active: "qwen2.5-coder-14b",
          })));
          await page.reload({ waitUntil: "domcontentloaded" });
          await page.getByRole("button", { name: "Dev workbench", exact: true }).waitFor({ timeout: 30_000 });
          // Native external navigation only; intercept activation inside the fixture.
          async function checkSharedGallery(label) {
            const link = page.getByRole("link", { name: /Shared Gallery/ });
            await link.waitFor();
            await targetBox(link, label);
            assert.equal(await link.getAttribute("href"), "https://vault.ogstreamz.co.uk/category/admin-apps");
            assert.equal(await link.getAttribute("target"), "_blank");
            assert.equal(await link.getAttribute("rel"), "noopener noreferrer");
            assert.match(await link.innerText(), /Admin\/Boss sign-in required/);
            assert.match(await link.innerText(), /internet required/);
            await link.focus();
            assert.equal(await link.evaluate(el => document.activeElement === el), true);
            await link.evaluate(el => {
              window.__galleryActivation = 0;
              el.addEventListener("click", e => { e.preventDefault(); window.__galleryActivation++; }, { once: true });
            });
            await page.keyboard.press("Enter");
            assert.equal(await page.evaluate(() => window.__galleryActivation), 1,
              "keyboard activation uses the existing link without opening Vault in the test");
            await checkLayout(page, name + " " + label);
            await shot(label);
          }
          await page.getByRole("button", { name: "Tools", exact: true }).click();
          const gallerySearch = page.getByRole("searchbox", { name: "Find a tool" });
          await gallerySearch.fill("Shared Gallery");
          await checkSharedGallery("shared-gallery-tools");
          await page.keyboard.press("Escape");
          await gallerySearch.waitFor({ state: "hidden" });
          await page.getByRole("button", { name: "Settings", exact: true }).click();
          const modelSettingsTabs = page.getByRole("tablist", { name: "Settings sections", exact: true });
          await modelSettingsTabs.getByRole("tab", { name: "AI models", exact: true }).click();
          await page.getByRole("heading", { name: "AI models on your drive", exact: true }).waitFor();
          const refresh = page.getByRole("button", { name: "Refresh installed models", exact: true });
          await page.getByText("engine offline", { exact: true }).waitFor();
          await targetBox(refresh, "refresh models");
          await checkLayout(page, name + " model overview");
          await shot("settings-models-overview");
          const coding = page.getByRole("region", { name: "Coding models", exact: true });
          const modelRoles = ["Coding", "Reasoning", "Writing & chat", "Strict JSON", "Vision", "Embeddings", "Image", "Music"];
          const modelGroups = modelRoles.map(role => page.getByRole("region", { name: role + " models", exact: true }));
          for (const group of modelGroups) {
            await group.waitFor();
            const problems = await group.getByRole("list").evaluate(list => {
              const cards = [...list.children];
              const clips = cards.filter(card => card.scrollWidth > card.clientWidth + 1).length;
              const overlaps = cards.some((card,i) => cards.slice(i+1).some(other => {
                const a = card.getBoundingClientRect(), b = other.getBoundingClientRect();
                return Math.min(a.right,b.right) - Math.max(a.left,b.left) > 1 &&
                  Math.min(a.bottom,b.bottom) - Math.max(a.top,b.top) > 1;
              }));
              return { grid: getComputedStyle(list).display, clips, overlaps };
            });
            assert.deepEqual(problems, { grid: "grid", clips: 0, overlaps: false },
              "model cards must wrap and not overlap");
            for (const control of await group.getByRole("button").all()) {
              await targetBox(control, (await control.getAttribute("aria-label")) ?? await control.innerText());
            }
          }
          await checkLayout(page, name + " model catalogue end");
          await shot("settings-models-end");

          const defaultModel = coding.getByText("default", { exact: true });
          assert.equal(await defaultModel.count(), 1, "the synthetic default model is still shown");
          const makeDefault = coding.getByRole("button", { name: "Make default", exact: true });
          const marked = coding.getByRole("button", { name: /Unmark Qwen 2\.5 Coder 7B/ });
          await targetBox(makeDefault, "make default");
          await targetBox(marked, "unmark model");
          await makeDefault.focus();
          assert.equal(await makeDefault.evaluate(el => document.activeElement === el), true);
          await page.keyboard.press("Tab");
          assert.equal(await marked.evaluate(el => document.activeElement === el), true,
            "existing model actions remain keyboard reachable as separate controls");
          await checkLayout(page, name + " model catalogue");
          await shot("settings-models-coding");

          await modelSettingsTabs.getByRole("tab", { name: "Account & device", exact: true }).click();
          await page.getByText("Cloud sign-in & sync", { exact: true }).waitFor();
          const device = page.locator('dl[aria-label="Device summary"]');
          await device.waitFor();
          assert.equal(await device.locator("dt").count(), 3, "tier, grace and device count retained");
          const deviceCards = await device.evaluate(list => ({
            clipping: [...list.children].some(el => el.scrollWidth > el.clientWidth + 1),
            columns: getComputedStyle(list).gridTemplateColumns,
          }));
          assert.equal(deviceCards.clipping, false, "device info must fit");
          await checkLayout(page, name + " device details");
          await shot("settings-device");

          await modelSettingsTabs.getByRole("tab", { name: "Workspace & data", exact: true }).click();
          await checkSharedGallery("shared-gallery-workspace");
          const workspaceActions = [
            page.getByRole("button", { name: "Reset current project to its template (undo brings it back)", exact: true }),
            page.getByRole("button", { name: /^Reset activity counts/ }),
            page.getByRole("button", { name: "Go back to the automatic default model", exact: true }),
          ];
          for (const control of workspaceActions) {
            await targetBox(control, await control.innerText());
            await control.focus();
            assert.equal(await control.evaluate(el => document.activeElement === el), true,
              "workspace action is keyboard reachable without invoking it");
          }
          await checkLayout(page, name + " workspace controls");
          await shot("settings-workspace");

          assert.equal(await page.evaluate(async () =>
            "serviceWorker" in navigator ? (await navigator.serviceWorker.getRegistrations()).length : 0), 0,
            "isolated Dev context must never register a service worker");
          assert.deepEqual(exceptions, [], "uncaught Dev browser exceptions");
          assert.deepEqual(assets, [], "broken local Dev assets");
        } catch (error) {
          await shot("isolated-build-dev-failure").catch(() => {});
          throw error;
        } finally {
          await context.close();
        }
      }

      // Lifecycle cards use only mocked drive status in an isolated browser.
      // All non-GET requests and all other external origins remain blocked; no switch is pressed.
      {
        const mock = await browser.newContext({
          viewport: { width, height }, deviceScaleFactor: 1,
          reducedMotion: "reduce", serviceWorkers: "block",
        });
        const fixtures = [
          [{ code: "OFF", off: true, label: "Game mode" }, { code: "STARTING", off: false, label: "Starting AI" }],
          [{ code: "READY", off: false, label: "AI ready" }, { code: "BUSY", off: false, label: "AI working" }],
          [{ code: "STOPPING", off: true, label: "Stopping AI" }, { code: "DEGRADED", off: false, label: "AI partly unavailable" }],
          [{ code: "ERROR", off: false, label: "Switch failed" }, { code: undefined, off: false, label: "Forge on" }],
          [{ code: undefined, off: true, label: "Game mode" }, { code: "FUTURE_UNKNOWN", off: false, label: "Forge on" }],
        ];
        let pair = fixtures[0], switchRequests = 0;
        const status = (id, fixture) => ({
          ok: true, version: "1.9.25", hardware: { machine: id, gpu: null, vram_gb: 0, rtx5080: false, tier: "handheld" },
          tier: "handheld", services: { ollama: !fixture.off, comfyui: false },
          online: true, public_url: null, registered: false, forge_off: fixture.off,
          forge_state: fixture.code,
        });
        await mock.route("**/*", async route => {
          const request = route.request(), url = new URL(request.url());
          if (url.origin === "http://127.0.0.1:11500") {
            if (url.pathname.endsWith("/og/forge")) switchRequests++;
            if (request.method() !== "GET") return route.abort("blockedbyclient");
            let payload;
            if (url.pathname === "/og/status") payload = status("intel", pair[0]);
            else if (url.pathname === "/og/lan") payload = { peers: [{ id: "pocket", trusted: true }] };
            else if (url.pathname === "/lan/pocket/og/status") payload = status("pocket", pair[1]);
            else if (url.pathname.endsWith("/ollama/api/tags")) payload = { models: [] };
            else return route.abort("blockedbyclient");
            return route.fulfill({ status: 200, headers: { "access-control-allow-origin": "*" }, json: payload });
          }
          if (url.origin !== origin || !["GET","HEAD"].includes(request.method()) ||
              /^\/(api|rpc)(\/|$)/.test(url.pathname)) return route.abort("blockedbyclient");
          return route.continue();
        });
        // Intercept the drive GETs before the app captures window.fetch. Chromium's
        // localhost private-network checks can reject a routed response before app code sees it.
        await mock.addInitScript(({ fixtures }) => {
          const original = window.fetch.bind(window);
          const pair = fixtures[Number(new URL(location.href).searchParams.get("forgeFixture") || "0")];
          const status = (id, fixture) => ({
            ok: true, version: "1.9.25", hardware: { machine: id, gpu: null, vram_gb: 0, rtx5080: false, tier: "handheld" },
            tier: "handheld", services: { ollama: !fixture.off, comfyui: false },
            online: true, public_url: null, registered: false, forge_off: fixture.off, forge_state: fixture.code,
          });
          window.__forgeFixtureStatusReads = 0;
          window.__forgeFixtureSwitchRequests = 0;
          window.fetch = (input, init) => {
            const url = new URL(typeof input === "string" ? input : input instanceof URL ? input.href : input.url, location.href);
            if (url.origin !== "http://127.0.0.1:11500") return original(input, init);
            const method = init?.method ?? (input instanceof Request ? input.method : "GET");
            if (url.pathname.endsWith("/og/forge")) window.__forgeFixtureSwitchRequests++;
            if (method !== "GET") return Promise.reject(new Error("Mock blocks every mutation"));
            let payload;
            if (url.pathname === "/og/status") { payload = status("intel", pair[0]); window.__forgeFixtureStatusReads++; }
            else if (url.pathname === "/og/lan") payload = { peers: [{ id: "pocket", trusted: true }] };
            else if (url.pathname === "/lan/pocket/og/status") { payload = status("pocket", pair[1]); window.__forgeFixtureStatusReads++; }
            else if (url.pathname.endsWith("/ollama/api/tags")) payload = { models: [] };
            else return Promise.reject(new Error("Mock blocks unsupported drive requests"));
            return Promise.resolve(new Response(JSON.stringify(payload), { status: 200, headers: { "content-type": "application/json" } }));
          };
        }, { fixtures });
        const p = await mock.newPage(), mockExceptions = [], mockAssets = [];
        p.on("pageerror", error => mockExceptions.push(error.message));
        p.on("response", response => {
          if (new URL(response.url()).origin === origin && response.status() >= 400 &&
              ["script","stylesheet","image","font"].includes(response.request().resourceType()))
            mockAssets.push(response.status() + " " + new URL(response.url()).pathname);
        });
        try {
          for (let index = 0; index < fixtures.length; index++) {
            pair = fixtures[index];
            await p.goto(base + "/?forgeFixture=" + index, { waitUntil: "domcontentloaded" });
            // Wait for the actual React drive resolution; the SSR Settings button can
            // exist before hydration and silently ignore the first click.
            await p.waitForFunction(() => window.__forgeFixtureStatusReads >= 2);
            await p.locator(".forge-studio-shell").waitFor();
            await p.getByRole("button", { name: "Settings", exact: true }).click();
            await p.getByRole("tablist", { name: "Settings sections" }).waitFor();
            const cards = p.getByRole("list", { name: "Forge switches" });
            await cards.waitFor({ timeout: 30_000 });
            for (const [i, machine] of ["Intel PC", "Pocket 4"].entries()) {
              const card = cards.getByRole("listitem", { name: machine, exact: true });
              await card.getByText(pair[i].label, { exact: true }).waitFor();
              if (!pair[i].code || pair[i].code === "FUTURE_UNKNOWN")
                await card.getByText("Detailed AI status is not available from this kit.", { exact: true }).waitFor();
              if (pair[i].code === "OFF") assert.equal(await card.getByText(/ready for gaming|memory freed/i).count(), 0);
              if (pair[i].off) {
                const hardware = p.getByRole("list", { name: "Your machines" }).getByRole("listitem").filter({ has: p.getByText(machine, { exact: true }) });
                assert.equal(await hardware.getByText(/memory free|ready for gaming/i).count(), 0,
                  "hardware summary must not infer memory release from the off flag");
              }
              const action = card.getByRole("button", { name: pair[i].off ? "Forge ON" : "Forge OFF", exact: true });
              await action.scrollIntoViewIfNeeded();
              const bounds = await action.boundingBox();
              assert.ok(bounds && bounds.height >= 44 && bounds.width >= 44 &&
                bounds.x >= 0 && bounds.x + bounds.width <= width + 1 && bounds.y >= 0 && bounds.y + bounds.height <= height + 1,
                "lifecycle action must be visible and reachable");
              await action.focus();
              assert.equal(await action.evaluate(el => document.activeElement === el), true);
              assert.equal(await card.evaluate(el => el.scrollWidth > el.clientWidth + 1), false,
                "status card cannot clip horizontally");
            }
            assert.ok(await p.evaluate(() => window.__forgeFixtureStatusReads >= 2), "both statuses came from the synthetic drive");
            assert.equal(await p.evaluate(() => window.__forgeFixtureSwitchRequests), 0, "no synthetic switch requests");
            await checkLayout(p, name + " lifecycle pair " + index);
            await cards.first().scrollIntoViewIfNeeded();
            await p.screenshot({ path: file("machines-lifecycle-" + index), animations: "disabled" });
          }
          assert.equal(switchRequests, 0, "never contact or switch real hardware");
          assert.deepEqual(mockExceptions, [], "uncaught mocked lifecycle browser exceptions");
          assert.deepEqual(mockAssets, [], "broken mocked lifecycle assets");
        } catch (error) {
          await p.screenshot({ path: file("machines-lifecycle-failure"), animations: "disabled" }).catch(() => {});
          throw error;
        } finally {
          await mock.close();
        }
      }

      // Create planner presentation: use an in-memory synthetic plan and exact drive
      // status only. A real planning, media, account, hardware or network request is forbidden.
      {
        const mock = await browser.newContext({
          viewport: { width, height }, deviceScaleFactor: 1,
          reducedMotion: "reduce", serviceWorkers: "block",
        });
        const idea = "A tiny local fixture website";
        const long = "fixture-model-" + "unbroken".repeat(11);
        const fakePlan = {
          studio: "build", machine: "intel", model: long,
          why: "A local website keeps the synthetic example simple.",
          prompt: "Create the fixture website with a clean title and a responsive layout.\n" + "fixture-long-segment-".repeat(8),
          steps: ["Create the layout.", "Add a responsive title and controls.", "Check the fixture on narrow and wide screens."],
        };
        let networkPlanRequests = 0;
        await mock.route("**/*", route => {
          const req = route.request(), url = new URL(req.url());
          if (url.pathname.endsWith("/og/plan")) networkPlanRequests++;
          if (!["GET","HEAD"].includes(req.method())) return route.abort("blockedbyclient");
          if (url.origin !== origin || /^\/(api|rpc)(\/|$)/.test(url.pathname)) return route.abort("blockedbyclient");
          return route.continue();
        });
        await mock.addInitScript(({ fakePlan, idea }) => {
          const original = window.fetch.bind(window);
          window.__planFixtureReads = 0;
          window.__planFixtureRequests = [];
          window.fetch = (input, init) => {
            const url = new URL(typeof input === "string" ? input : input instanceof URL ? input.href : input.url, location.href);
            if (url.origin !== "http://127.0.0.1:11500") return original(input, init);
            const method = init?.method ?? (input instanceof Request ? input.method : "GET");
            let payload;
            if (method === "POST" && url.pathname === "/og/plan") {
              const body = JSON.parse(init.body);
              if (body.idea !== idea) return Promise.reject(new Error("Unexpected planner fixture idea"));
              window.__planFixtureRequests.push(body);
              payload = { plan: fakePlan };
            } else if (method !== "GET") {
              // Other background calls may be attempted, but never leave this document.
              return Promise.reject(new Error("Mock blocks every non-planning drive mutation"));
            } else if (url.pathname === "/og/status") {
              window.__planFixtureReads++;
              payload = { ok: true, version: "1.9.33", hardware: { machine: "intel", gpu: null, rtx5080: false, vram_gb: 0, tier: "handheld" },
                services: { ollama: false, comfyui: false }, tier: "handheld", online: true, registered: false,
                public_url: null, forge_off: false, forge_state: "STARTING", planner: true,
                // At 30% Claude rests (no extra cost, ever); the second load has plenty left.
                claude_usage: sessionStorage.getItem("plan-fixture-rested")
                  ? { left: 70, window: "weekly", resets_at: "2030-01-01T12:00:00Z", warn: false }
                  : { left: 30, window: "weekly", resets_at: "2030-01-01T12:00:00Z", warn: true } };
            } else if (url.pathname === "/og/lan") payload = { peers: [] };
            else if (url.pathname.endsWith("/ollama/api/tags")) payload = { models: [] };
            else return Promise.reject(new Error("Mock blocks other drive endpoints"));
            return Promise.resolve(new Response(JSON.stringify(payload), { status: 200, headers: { "content-type": "application/json" } }));
          };
        }, { fakePlan, idea });
        const p = await mock.newPage(), mockExceptions = [], mockAssets = [];
        p.on("pageerror", error => mockExceptions.push(error.message));
        p.on("response", response => {
          if (new URL(response.url()).origin === origin && response.status() >= 400 &&
              ["script","stylesheet","image","font"].includes(response.request().resourceType()))
            mockAssets.push(response.status() + " " + new URL(response.url()).pathname);
        });
        try {
          await p.goto(base, { waitUntil: "domcontentloaded" });
          await p.waitForFunction(() => window.__planFixtureReads >= 1);
          const checkbox = p.getByRole("checkbox", { name: /Claude plans it/ });
          const warning = p.getByRole("alert").filter({ hasText: "Only 30% of your Claude weekly limit is left." });
          await warning.waitFor();
          assert.equal(await checkbox.count(), 0, "Claude isn't offered while it rests");
          await p.screenshot({ path: file("create-planner-warning"), animations: "disabled" });
          await p.evaluate(() => sessionStorage.setItem("plan-fixture-rested", "1"));
          await p.reload({ waitUntil: "domcontentloaded" });
          await checkbox.waitFor();
          assert.equal(await warning.count(), 0, "no warning with plenty left");
          await p.getByText("OG BOT's AI isn't answering yet.", { exact: true }).waitFor();
          const label = checkbox.locator("..");
          const labelBox = await label.boundingBox();
          assert.ok(labelBox && labelBox.height >= 44 && labelBox.width >= 44 && labelBox.x >= 0 && labelBox.x + labelBox.width <= width + 1);
          await checkbox.focus();
          await p.keyboard.press("Space");
          assert.equal(await checkbox.isChecked(), false);
          await p.keyboard.press("Space");
          assert.equal(await checkbox.isChecked(), true);
          const modes = p.getByRole("radiogroup", { name: "What to make" });
          await modes.getByRole("radio", { name: "Image", exact: true }).click();
          assert.equal(await checkbox.count(), 0, "planner stays restricted to Auto");
          await modes.getByRole("radio", { name: "Auto", exact: true }).click();
          await checkbox.waitFor();
          await label.scrollIntoViewIfNeeded();
          await p.screenshot({ path: file("create-planner"), animations: "disabled" });
          const input = p.getByRole("textbox", { name: "Describe what to create" });
          await input.fill(idea);
          await input.locator("..").getByRole("button", { name: "Create", exact: true }).click();
          const planCard = p.getByRole("region", { name: "Claude's plan" });
          await planCard.waitFor();
          assert.ok((await planCard.innerText()).includes(long), "the fixture model label must remain readable");
          assert.ok((await planCard.innerText()).includes("fixture-long-segment-"));
          assert.equal(await planCard.locator("ol li").count(), 3);
          assert.equal(await planCard.evaluate(el => el.scrollWidth > el.clientWidth + 1), false, "long plan must wrap");
          const planHead = planCard.getByRole("status");
          await planHead.scrollIntoViewIfNeeded();
          await checkLayout(p, name + " Create plan heading");
          await p.screenshot({ path: file("create-plan-heading"), animations: "disabled" });
          await planCard.scrollIntoViewIfNeeded();
          await checkLayout(p, name + " Create plan");
          await p.screenshot({ path: file("create-plan-card"), animations: "disabled" });
          const actions = planCard.getByRole("group", { name: "Plan actions" });
          const buttons = actions.getByRole("button");
          for (const control of await buttons.all()) {
            await control.scrollIntoViewIfNeeded();
            const box = await control.boundingBox();
            assert.ok(box && box.height >= 44 && box.width >= 44 && box.x >= 0 && box.x + box.width <= width + 1 &&
              box.y >= 0 && box.y + box.height <= height + 1, "plan action must fit and be scroll-reachable");
          }
          const go = actions.getByRole("button", { name: "Go: open Build", exact: true });
          const fallback = actions.getByRole("button", { name: "Let OG BOT decide", exact: true });
          const cancel = actions.getByRole("button", { name: "Cancel", exact: true });
          await go.focus();
          await p.keyboard.press("Tab");
          assert.equal(await fallback.evaluate(el => document.activeElement === el), true);
          await p.keyboard.press("Tab");
          assert.equal(await cancel.evaluate(el => document.activeElement === el), true);
          await p.screenshot({ path: file("create-plan-actions"), animations: "disabled" });
          await p.keyboard.press("Enter");
          assert.equal(await planCard.count(), 0, "Cancel closes the local synthetic plan");
          assert.equal(await input.inputValue(), idea, "Cancel preserves the idea");
          assert.equal(await p.evaluate(() => window.__planFixtureRequests.length), 1, "exactly one synthetic plan request");
          assert.equal(networkPlanRequests, 0, "the planner request never left the in-memory fixture");
          assert.deepEqual(mockExceptions, [], "uncaught mock planner browser exceptions");
          assert.deepEqual(mockAssets, [], "broken mock planner local assets");
        } catch (error) {
          await p.screenshot({ path: file("create-planner-failure"), animations: "disabled" }).catch(() => {});
          throw error;
        } finally {
          await mock.close();
        }
      }

      assert.deepEqual(exceptions, [], "uncaught browser exceptions");
      assert.deepEqual(assets, [], "broken local assets");
      result.push({ name, width, height, passed: true, exceptions, assets });
      console.log("PASS", name);
    } catch (error) {
      failures++;
      const message = String(error.message ?? error);
      result.push({ name, width, height, passed: false, message, exceptions, assets });
      console.error("FAIL", name, message);
      await shot("failure").catch(() => {});
    } finally {
      await context.close();
    }
  }
} finally {
  await browser.close();
  await writeFile(join(out, "results.json"), JSON.stringify(result, null, 2) + "\n");
}
if (failures) process.exitCode = 1;
