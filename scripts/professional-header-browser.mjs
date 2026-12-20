import assert from "node:assert/strict";
import { mkdir } from "node:fs/promises";
import { createRequire } from "node:module";
import { join, resolve } from "node:path";
import { chromium } from "playwright";
import { startSiteServer } from "./site-server.mjs";
import { applyThemeAndWait, chooseTheme } from "./theme-picker-helpers.mjs";

const option = name => {
  const index = process.argv.indexOf(`--${name}`);
  return index < 0 ? null : resolve(process.argv[index + 1]);
};
const output = option("output");
if (output) await mkdir(output, { recursive: true });
const server = await startSiteServer(option("root") ?? ".");
const axePath = createRequire(import.meta.url).resolve("axe-core/axe.min.js");
let browser;
try {
  browser = await chromium.launch({
    ...(process.env.BITS_BROWSER_CHANNEL ? { channel: process.env.BITS_BROWSER_CHANNEL } : {}),
    headless: true,
  });
  const context = await browser.newContext({ reducedMotion: "reduce" });
  await context.route("**/*", route => new URL(route.request().url()).origin === server.origin
    ? route.continue() : route.abort());
  const page = await context.newPage();
  const errors = [];
  page.on("pageerror", error => errors.push(error.message));
  await page.goto(`${server.origin}/professional/`, { waitUntil: "networkidle" });
  const menu = page.locator("#profile-mobile-menu");
  const menuToggle = page.locator("#profile-menu-toggle");
  const toggle = page.locator("#profile-theme-toggle");
  const appearance = page.locator("#profile-appearance");
  const picker = appearance.locator(".theme-picker");
  const themes = [
    { theme: "default", scheme: "dark" },
    { theme: "default", scheme: "light" },
    { theme: "aqua", scheme: "light", variant: "graphite" },
    { theme: "windows-95", scheme: "light" },
    { theme: "game-bit", scheme: "dark" },
    { theme: "aero-glass", scheme: "light" },
    { theme: "terminal", scheme: "dark", variant: "amber" },
  ];
  for (const width of [320, 390, 650, 768, 1000, 1024, 1440]) {
    await page.setViewportSize({ width, height: 900 });
    for (const entry of themes) {
      await applyThemeAndWait(page, entry);
      await page.waitForFunction(() => {
        const sheet = document.querySelector("#bits-theme-stylesheet");
        return !sheet || Boolean(sheet.sheet);
      });
      await page.evaluate(() => document.fonts.ready);
      const mobile = width <= 650;
      assert.equal(await menuToggle.isVisible(), mobile);
      assert.equal(await appearance.isVisible(), false);
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1),
        `${width}/${entry.theme}: page fits horizontally`);
      if (mobile) {
        await menuToggle.click();
        assert.equal(await menu.getAttribute("open"), "");
        assert.equal(await page.locator("#profile-menu-close").evaluate(el => el === document.activeElement), true);
        assert.equal(await menu.evaluate(el => getComputedStyle(el).animationName), "none");
        assert.equal(await page.locator("html").evaluate(el => getComputedStyle(el).overflowY), "hidden");
        const bounds = await menu.boundingBox();
        assert.ok(bounds.x >= 0 && bounds.x + bounds.width <= width + 1);
        assert.ok(await menu.evaluate(el => el.scrollWidth <= el.clientWidth + 1));
        const current = menu.locator('.public-nav a[aria-current="page"]');
        const colors = await current.evaluate(el => [getComputedStyle(el).color, getComputedStyle(el).backgroundColor]);
        assert.notEqual(colors[0], colors[1], "current page label contrasts with its background");
        await current.focus();
        await page.keyboard.press("Tab");
        await page.keyboard.press("Shift+Tab");
        assert.equal(await current.evaluate(el => el === document.activeElement), true);
        await page.locator("#profile-menu-close").focus();
        await page.keyboard.press("Shift+Tab");
        assert.equal(await menu.locator('.public-nav a[href="/privacy/"]').evaluate(el => el === document.activeElement), true);
        await page.keyboard.press("Tab");
        assert.equal(await page.locator("#profile-menu-close").evaluate(el => el === document.activeElement), true);
      }
      await toggle.click();
      assert.equal(await toggle.getAttribute("aria-expanded"), "true");
      assert.equal(await appearance.isVisible(), true);
      assert.equal(await appearance.locator("#profile-scheme-select").isVisible(),
        await appearance.locator("#profile-scheme-select").isEnabled(), "only fixed-scheme themes hide Mode");
      assert.equal(await appearance.locator("#profile-theme-random").isVisible(), true);
      assert.ok(await page.locator("#profile-theme-select option").count() > 10);
      const heights = await appearance.evaluate(el => {
        const header = el.closest(".profile-header");
        const open = header.getBoundingClientRect().height;
        el.hidden = true;
        const closed = header.getBoundingClientRect().height;
        el.hidden = false;
        return { open, closed };
      });
      assert.equal(heights.open, heights.closed, `${width}/${entry.theme}: appearance does not expand header`);
      if (width === 390) {
        await page.addScriptTag({ path: axePath });
        const violations = await menu.evaluate(async el => (await axe.run(el, {
          runOnly: { type: "tag", values: ["wcag2a", "wcag2aa", "wcag21aa"] },
        })).violations.map(item => ({ id: item.id, targets: item.nodes.map(node => node.target) })));
        assert.deepEqual(violations, [], `${entry.theme}: drawer accessibility`);
      }
      if (!mobile) {
        const bounds = await appearance.boundingBox();
        assert.ok(bounds.x >= 0 && bounds.x + bounds.width <= width + 1);
        assert.ok(bounds.y >= 0 && bounds.y + bounds.height <= 901);
      }
      if (output && [390, 1440].includes(width) && entry.theme === "default" && entry.scheme === "dark") {
        await page.screenshot({ path: join(output, `professional-theme-${width}.png`) });
      }
      await page.keyboard.press("Escape");
      assert.equal(await appearance.isVisible(), false);
      assert.equal(await toggle.evaluate(el => el === document.activeElement), true);
      if (mobile) {
        assert.equal(await menu.isVisible(), true, "first Escape closes Theme, not drawer");
        await page.keyboard.press("Escape");
        assert.equal(await menu.isVisible(), false);
        assert.equal(await menuToggle.evaluate(el => el === document.activeElement), true);
        assert.notEqual(await page.locator("html").evaluate(el => getComputedStyle(el).overflowY), "hidden");
      }
    }
    if (output && [390, 1440].includes(width)) {
      await applyThemeAndWait(page, themes[0]);
      await page.screenshot({ path: join(output, `professional-page-${width}.png`), fullPage: true });
    }
  }
  await page.setViewportSize({ width: 1440, height: 900 });
  await toggle.click();
  await chooseTheme(page, picker, "aqua", "graphite");
  assert.equal(await page.locator("html").getAttribute("data-interface-theme"), "aqua");
  await chooseTheme(page, picker, "default");
  await page.locator("#profile-scheme-select").selectOption("light");
  assert.equal(await page.locator("#profile-scheme-select").inputValue(), "light");
  await page.locator("#profile-theme-random").click();
  assert.ok(await page.locator("html").getAttribute("data-interface-theme"));
  await page.keyboard.press("Escape");
  await toggle.click();
  await page.locator("#profile-heading").click();
  assert.equal(await appearance.isVisible(), false, "outside click dismisses Theme");
  await toggle.click();
  await page.locator(".profile-brand").focus();
  assert.equal(await appearance.isVisible(), false, "focus leaving dismisses Theme");
  await page.setViewportSize({ width: 390, height: 600 });
  await menuToggle.click();
  await toggle.click();
  await picker.locator(":scope > summary").click();
  assert.ok(await menu.evaluate(el => el.scrollHeight > el.clientHeight), "short drawer scrolls");
  await page.keyboard.press("Escape");
  assert.equal(await picker.getAttribute("open"), null, "nested Escape closes theme families first");
  assert.equal(await appearance.isVisible(), true);
  await page.keyboard.press("Escape");
  assert.equal(await appearance.isVisible(), false);
  assert.equal(await menu.isVisible(), true);
  await page.keyboard.press("Escape");
  await menuToggle.click();
  await menu.locator('a[href="#experience"]').click();
  assert.equal(await menu.isVisible(), false);
  assert.equal(await page.locator("#experience").evaluate(el => el === document.activeElement), true);
  await menuToggle.click();
  await page.mouse.click(0, 450);
  assert.equal(await menu.isVisible(), false, "backdrop dismisses drawer");
  await menuToggle.click();
  await page.emulateMedia({ media: "print" });
  assert.equal(await menu.isVisible(), false, "drawer is omitted from print");
  assert.equal(await menuToggle.isVisible(), false, "Menu control is omitted from print");
  await page.emulateMedia({ media: "screen" });
  await page.setViewportSize({ width: 1440, height: 900 });
  assert.equal(await menu.isVisible(), false, "resize closes drawer");
  assert.equal(await toggle.isVisible(), true);
  assert.equal(await page.locator(".profile-layout > .public-nav").isVisible(), true);
  assert.ok(await page.locator(".profile-work-preview").evaluate(el =>
    Boolean(el.compareDocumentPosition(document.querySelector("#experience")) & Node.DOCUMENT_POSITION_FOLLOWING)));
  for (const selector of ["#experience", "#education", "#skills", "#projects", 'a[href="/professional/resume/"]']) {
    assert.ok(await page.locator(selector).count(), `${selector} retained`);
  }
  assert.deepEqual(errors, []);
  await context.close();
  for (const width of [390, 1440]) {
    const fallback = await browser.newContext({ javaScriptEnabled: false, viewport: { width, height: 900 } });
    await fallback.route("https://**/*", route => route.abort());
    const nojs = await fallback.newPage();
    await nojs.goto(`${server.origin}/professional/`, { waitUntil: "networkidle" });
    assert.equal(await nojs.locator(".profile-header-tools nav").isVisible(), true);
    assert.equal(await nojs.locator(".profile-layout > .public-nav").isVisible(), true);
    assert.equal(await nojs.locator("#profile-menu-toggle").isVisible(), false);
    assert.equal(await nojs.locator(".profile-work-preview").isVisible(), true);
    await fallback.close();
    const startup = await browser.newContext({ viewport: { width, height: 900 } });
    await startup.route("https://**/*", route => route.abort());
    let release;
    const runtimeReady = new Promise(resolve => { release = resolve; });
    await startup.route("**/professional/scripts/profile.js*", async route => {
      await runtimeReady;
      return route.continue();
    });
    const delayed = await startup.newPage();
    await delayed.goto(`${server.origin}/professional/`, { waitUntil: "commit" });
    await delayed.waitForFunction(() => document.querySelector(".profile-description")?.getBoundingClientRect().height > 0);
    const before = await delayed.locator("#main").boundingBox();
    release();
    await delayed.waitForLoadState("networkidle");
    const after = await delayed.locator("#main").boundingBox();
    assert.equal(after.y, before.y, `${width}: hydration leaves primary content in place`);
    await startup.close();
  }
  console.log("Professional header passed: 49 theme/viewport combinations; themed axe checks, appearance, focus, Escape, scrolling, resize, work preview, no-JS navigation and stable hydration.");
} finally {
  await browser?.close();
  await server.close();
}
