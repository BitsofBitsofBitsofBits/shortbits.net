import assert from "node:assert/strict";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { resolve, join } from "node:path";
import { chromium } from "playwright";
import { startSiteServer } from "./site-server.mjs";

const option = (name) => resolve(process.argv[process.argv.indexOf(`--${name}`) + 1]);
const output = option("output");
await mkdir(output, { recursive: true });
const browser = await chromium.launch({ headless: true });
const results = [];
try {
  for (const [label, directory] of [["before", option("baseline")], ["after", option("root")]]) {
    const server = await startSiteServer(directory);
    try {
      const html = await readFile(join(directory, "online", "index.html"));
      const critical = /<style[^>]*data-online-critical[^>]*>([\s\S]*?)<\/style>/.exec(html.toString())?.[1] || "";
      const sizes = { html: html.length, critical: Buffer.byteLength(critical) };
      for (const suffix of ["br", "gz"]) sizes[suffix] = (await readFile(join(directory, "online", `index.html.${suffix}`))).length;
      for (const width of [390, 1440]) {
        const context = await browser.newContext({ viewport: { width, height: 1000 }, reducedMotion: "reduce" });
        await context.addInitScript(() => {
          sessionStorage.setItem("bits-boot-seen-v1", "true");
          localStorage.setItem("bits-interface-theme", "default");
          Math.random = () => .5;
          window.addEventListener("bits:runtime-ready", () => { window.__runtimeReadyAt = performance.now(); });
        });
        await context.route("**/*", (route) => new URL(route.request().url()).origin === server.origin
          ? route.continue() : route.abort());
        const page = await context.newPage();
        await page.goto(`${server.origin}/online/`, { waitUntil: "networkidle" });
        await page.waitForFunction(() => document.documentElement.dataset.runtime === "ready");
        const startup = await page.evaluate(() => ({
          readinessMs: window.__runtimeReadyAt,
          measurementAtNetworkIdleMs: performance.now(),
          theme: document.documentElement.dataset.interfaceTheme,
          scripts: performance.getEntriesByType("resource").filter((entry) => new URL(entry.name).pathname.endsWith(".js")).length,
          javascriptBytes: performance.getEntriesByType("resource").filter((entry) => new URL(entry.name).pathname.endsWith(".js")).reduce((sum, entry) => sum + entry.encodedBodySize, 0),
          stylesheets: performance.getEntriesByType("resource").filter((entry) => new URL(entry.name).pathname.endsWith(".css")).map((entry) => new URL(entry.name).pathname),
        }));
        if (!process.argv.includes("--metrics-only")) await page.screenshot({ path: join(output, `${label}-online-${width}.png`), fullPage: true });
        const start = performance.now();
        await page.evaluate(() => window.BITS_DESKTOP_WINDOWS.open("about"));
        await page.locator("#about-window").waitFor({ state: "visible" });
        const firstUseMs = Math.round(performance.now() - start);
        await page.evaluate(() => window.BITS_DESKTOP_WINDOWS.close("about"));
        await page.goto(`${server.origin}/professional/`, { waitUntil: "networkidle" });
        if (!process.argv.includes("--metrics-only")) await page.screenshot({ path: join(output, `${label}-professional-${width}.png`), fullPage: true });
        if (label === "after") {
          await page.evaluate(() => window.BITS_THEME_PREFERENCE.apply("aqua"));
          await page.waitForFunction(() => !document.querySelector("#bits-theme-stylesheet") || document.querySelector("#bits-theme-stylesheet").sheet);
          if (!process.argv.includes("--metrics-only")) await page.screenshot({ path: join(output, `after-professional-aqua-${width}.png`), fullPage: true });
        }
        assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth + 2), false);
        results.push({ label, width, ...sizes, ...startup, firstUseMs });
        await context.close();
      }
    } finally { await server.close(); }
  }
  await writeFile(join(output, "performance.json"), JSON.stringify(results, null, 2));
  console.log(JSON.stringify(results, null, 2));
} finally { await browser.close(); }
