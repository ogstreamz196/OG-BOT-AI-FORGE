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
    const buttons = [...document.querySelectorAll(".forge-signature-header button")].filter(
      (el) => el.getBoundingClientRect().width > 0 && el.getBoundingClientRect().height > 0,
    );
    const boxes = buttons.map((el) => {
      const r = el.getBoundingClientRect();
      const name = el.getAttribute("aria-label") || el.getAttribute("title") || el.textContent?.trim();
      if (r.left < -1 || r.right > innerWidth + 1) issues.push("Off-screen header control: " + name);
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
      await page.locator(".forge-signature-shell").waitFor();
      await page.waitForFunction(() => document.documentElement.dataset.aiMode !== undefined);
      assert.equal(await page.locator("html").getAttribute("data-forge-design"), null);
      await shot("original-home");
      await checkLayout(page, name + " original");

      await settings().click();
      const group = page.getByRole("group", { name: "Studio appearance" });
      await group.waitFor();
      const original = group.getByRole("button", { name: /Original$/ });
      const signature = group.getByRole("button", { name: /Signature$/ });
      assert.equal(await original.getAttribute("aria-pressed"), "true");
      assert.equal(await signature.getAttribute("aria-pressed"), "false");
      for (const control of [original, signature]) {
        const box = await control.boundingBox();
        assert.ok(box && box.width >= 44 && box.height >= 44, "appearance touch target smaller than 44px");
      }
      const settingsTabs = page.getByRole("tablist", { name: "Settings sections" });
      await settingsTabs.waitFor();
      for (const tab of await settingsTabs.getByRole("tab").all()) {
        const b = await tab.boundingBox();
        assert.ok(b && b.height >= 44 && b.x >= 0 && b.x + b.width <= width + 1,
          "settings tabs must fit the viewport and meet the 44px target");
      }
      await shot("original-settings");
      const originalBackground = await page.locator("html").evaluate((el) =>
        getComputedStyle(el).getPropertyValue("--background").trim());
      // Native keyboard activation; the button state and root style must both update.
      await signature.focus();
      await page.keyboard.press("Enter");
      await page.waitForFunction(() => document.documentElement.dataset.forgeDesign === "signature");
      assert.equal(await signature.getAttribute("aria-pressed"), "true");
      assert.notEqual(await page.locator("html").evaluate((el) =>
        getComputedStyle(el).getPropertyValue("--background").trim()), originalBackground);
      await shot("signature-settings");
      await page.keyboard.press("Escape");
      await group.waitFor({ state: "hidden" });
      await shot("signature-home");
      await checkLayout(page, name + " signature");

      // Reopen after refresh and assert preference is still local to this browser.
      await page.reload({ waitUntil: "domcontentloaded" });
      await page.waitForFunction(() => document.documentElement.dataset.forgeDesign === "signature");
      await settings().click();
      await group.waitFor();
      assert.equal(await signature.getAttribute("aria-pressed"), "true");

      if (name === "desktop") {
        // CSS-only simulated machine attributes (never connect to physical machines).
        const colours = await page.evaluate(() => {
          const el = document.documentElement;
          const prior = [el.dataset.aiMode, el.dataset.beast, el.dataset.forgeDesign];
          const values = [];
          for (const mode of ["intel","laptop","docked"]) {
            el.dataset.aiMode = mode;
            el.dataset.beast = mode === "docked" ? "on" : "off";
            delete el.dataset.forgeDesign;
            const a = getComputedStyle(el).getPropertyValue("--primary").trim();
            el.dataset.forgeDesign = "signature";
            const b = getComputedStyle(el).getPropertyValue("--primary").trim();
            values.push({ mode, original: a, signature: b });
          }
          for (const [key, value] of [["aiMode",prior[0]],["beast",prior[1]],["forgeDesign",prior[2]]]) {
            if (value === undefined) delete el.dataset[key]; else el.dataset[key] = value;
          }
          return values;
        });
        for (const c of colours) assert.equal(c.original, c.signature, c.mode + " accent changed");
        assert.equal(new Set(colours.map((c) => c.original)).size, 3, "machine accent modes indistinguishable");
      }

      await original.click();
      await page.waitForFunction(() => !document.documentElement.dataset.forgeDesign);
      assert.equal(await original.getAttribute("aria-pressed"), "true");
      await page.keyboard.press("Escape");
      await group.waitFor({ state: "hidden" });
      await page.getByRole("button", { name: "Tools", exact: true }).click();
      const find = page.getByRole("searchbox", { name: "Find a tool" });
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
