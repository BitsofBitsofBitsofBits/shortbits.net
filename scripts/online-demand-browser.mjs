import assert from "node:assert/strict";
import { resolve } from "node:path";
import { chromium } from "playwright";
import { startSiteServer } from "./site-server.mjs";

const root = process.argv[process.argv.indexOf("--root") + 1] || ".site-build";
const server = await startSiteServer(resolve(root));
const browser = await chromium.launch({ headless: true });
try {
  for (const width of [390, 1440]) {
    const context = await browser.newContext({ viewport: { width, height: 900 }, reducedMotion: "reduce" });
    await context.addInitScript(() => {
      sessionStorage.setItem("bits-boot-seen-v1", "true");
      localStorage.setItem("bits-interface-theme", "default");
      Math.random = () => .5;
    });
    await context.route("**/*", (route) => new URL(route.request().url()).origin === server.origin
      ? route.continue() : route.abort());
    const page = await context.newPage();
    const errors = [];
    page.on("pageerror", (error) => errors.push(error.message));
    await page.goto(`${server.origin}/online/`, { waitUntil: "networkidle" });
    await page.waitForFunction(() => document.documentElement.dataset.runtime === "ready");
    const initial = await page.evaluate(() => performance.getEntriesByType("resource")
      .filter((entry) => new URL(entry.name).pathname.endsWith(".js")).map((entry) => new URL(entry.name).pathname));
    for (const file of ["creators.js", "about.js", "pronouns.js", "guestbook.js", "arcade-loader.js"]) {
      assert.equal(initial.some((path) => path.endsWith(`/${file}`)), false, `${file} stays demand-loaded`);
    }
    await page.keyboard.press("Control+k");
    await page.locator("#bits-launcher").waitFor({ state: "visible" });
    await page.keyboard.press("Escape");
    const windows = await page.evaluate(() => window.BITS_DESKTOP_WINDOWS.catalog());
    for (const item of windows.filter((entry) => width > 900 || !entry.desktopOnly)) {
      await page.evaluate((slug) => window.BITS_DESKTOP_WINDOWS.open(slug), item.slug);
      await page.locator(`#${item.slug}-window`).waitFor({ state: "visible" });
      await page.evaluate((slug) => window.BITS_DESKTOP_WINDOWS.close(slug), item.slug);
    }
    assert.deepEqual(errors, [], "Every window loads its ordered dependencies without execution errors");
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth + 2), false);
    console.log(`PASS ${width}px: ${initial.length} initial scripts; ${windows.length} catalog entries; Ctrl+K and demand-open paths`);
    await context.close();
  }
  const context = await browser.newContext({ reducedMotion: "reduce" });
  let blocked = true;
  await context.route("**/*", (route) => {
    const url = new URL(route.request().url());
    return url.origin !== server.origin || blocked && url.pathname.endsWith("/about.js")
      ? route.abort() : route.continue();
  });
  const page = await context.newPage();
  await page.goto(`${server.origin}/online/?window=about`, { waitUntil: "networkidle" });
  await page.waitForFunction(() => document.documentElement.dataset.runtime === "ready");
  await page.locator(".runtime-feature-status").waitFor();
  await page.evaluate(() => window.BITS_DESKTOP_WINDOWS.open("settings"));
  await page.locator("#settings-window").waitFor({ state: "visible" });
  blocked = false;
  await page.locator(".runtime-feature-status button").click();
  await page.locator("#about-window").waitFor({ state: "visible" });
  assert.equal(await page.locator(".runtime-feature-status").count(), 0);
  console.log("PASS optional network failure stays scoped; settings work; retry opens the original deep link");
  await context.close();
  const failed = await browser.newContext({ reducedMotion: "reduce" });
  let evaluations = 0;
  await failed.route("**/*", (route) => {
    const url = new URL(route.request().url());
    if (url.origin !== server.origin) return route.abort();
    if (url.pathname.endsWith("/about.js")) {
      evaluations++;
      return route.fulfill({ contentType: "application/javascript", body: 'throw new Error("Synthetic partial initialization");' });
    }
    return route.continue();
  });
  const failedPage = await failed.newPage();
  await failedPage.goto(`${server.origin}/online/?window=about`, { waitUntil: "networkidle" });
  await failedPage.waitForFunction(() => document.documentElement.dataset.runtime === "ready");
  await failedPage.getByRole("button", { name: "Reload to retry safely" }).waitFor({ state: "visible" });
  await failedPage.evaluate(() => window.BITS_DESKTOP_WINDOWS.open("settings"));
  await failedPage.locator("#settings-window").waitFor({ state: "visible" });
  assert.equal(evaluations, 1);
  console.log("PASS optional evaluation failure does not disable core or permit unsafe reinjection");
  await failed.close();
  const delayed = await browser.newContext({ reducedMotion: "reduce" });
  let releaseAbout, requestedAbout;
  const aboutGate = new Promise((resolveGate) => { releaseAbout = resolveGate; });
  const aboutRequest = new Promise((resolveRequest) => { requestedAbout = resolveRequest; });
  await delayed.route("**/*", async (route) => {
    const url = new URL(route.request().url());
    if (url.origin !== server.origin) return route.abort();
    if (url.pathname.endsWith("/about.js")) { requestedAbout(); await aboutGate; }
    return route.continue();
  });
  const delayedPage = await delayed.newPage();
  await delayedPage.goto(`${server.origin}/online/`, { waitUntil: "networkidle" });
  await delayedPage.evaluate(() => { window.BITS_DESKTOP_WINDOWS.open("about"); });
  await aboutRequest;
  await delayedPage.evaluate(() => window.BITS_DESKTOP_WINDOWS.open("settings"));
  await delayedPage.locator("#settings-text-size").focus();
  releaseAbout();
  await delayedPage.locator("#about-window").waitFor({ state: "visible" });
  assert.equal(await delayedPage.evaluate(() => document.activeElement.id), "settings-text-size");
  assert.equal(await delayedPage.evaluate(() => window.BITS_DESKTOP_WINDOWS.state().find((entry) => entry.active)?.slug), "settings");
  console.log("PASS delayed optional open preserves a subsequent explicit focus choice");
  await delayed.close();
} finally {
  await browser.close();
  await server.close();
}
