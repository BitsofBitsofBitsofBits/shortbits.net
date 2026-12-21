import assert from "node:assert/strict";
import { createServer } from "node:http";
import { mkdir, readFile } from "node:fs/promises";
import { resolve, join } from "node:path";
import { chromium } from "playwright";
import { startSiteServer } from "./site-server.mjs";

const args = process.argv.slice(2);
const option = name => args.includes(name) ? args[args.indexOf(name) + 1] : null;
const root = resolve(option("--root") || ".");
const screenshots = option("--screenshots");
const requestedPort = option("--port");
if (requestedPort !== null && (!/^\d+$/.test(requestedPort) || Number(requestedPort) < 1 || Number(requestedPort) > 65535)) {
  throw new Error("--port requires an integer from 1 to 65535.");
}
const fixture = `(() => {
  window.SUPABASE_CONFIG = { url: location.origin, anonKey: "synthetic-not-a-key" };
  const ids = [1, 2].map(n => "00000000-0000-4000-8000-" + String(n).padStart(12, "0"));
  let nextDevice = 3;
  const row = (id, name) => ({ id, name, created_at: "2026-12-21T02:00:00Z", last_seen_at: null });
  const state = window.youtubeFixture = {
    devices: [row(ids[0], "Desktop browser"), row(ids[1], "Desktop browser")],
    calls: [], denied: false, failCreate: false, holdCreate: false, copyFails: false, copied: false,
  };
  Object.defineProperty(navigator, "clipboard", { configurable: true, value: {
    writeText: async value => { if (state.copyFails) throw Error("fixture clipboard unavailable"); state.copied = /^sbyt_[a-f0-9]{64}$/.test(value); },
  } });
  window.createSiteSupabaseClient = () => ({
    auth: { getSession: async () => ({ data: { session: null }, error: null }), signOut: async () => ({ error: null }) },
    rpc: async (name, params) => {
      state.calls.push({ name, params });
      if (state.denied) return { error: { code: "42501" }, data: null };
      if (name === "list_youtube_presence_devices_admin") return { data: structuredClone(state.devices), error: null };
      if (name === "create_youtube_presence_device_admin") {
        if (state.failCreate) throw Error("fixture transport failure");
        const create = () => {
          const id = "00000000-0000-4000-8000-" + String(nextDevice++).padStart(12, "0");
          state.devices.push(row(id, params.p_name));
          return { data: { id, token: "sbyt_" + "a".repeat(64) }, error: null };
        };
        if (state.holdCreate) return new Promise(resolve => { state.completeCreate = () => resolve(create()); });
        return create();
      }
      if (name === "revoke_youtube_presence_device_admin") {
        state.devices = state.devices.filter(device => device.id !== params.p_id);
        return { data: { id: params.p_id, revoked: true }, error: null };
      }
      return { data: null, error: { code: "fixture_unavailable" } };
    },
  });
  document.addEventListener("DOMContentLoaded", async () => {
    document.querySelector("#login-view").hidden = true;
    document.querySelector("#inbox-view").hidden = false;
    const banner = document.createElement("p");
    banner.textContent = "Synthetic review: no real accounts, device tokens or backend requests.";
    banner.className = "blog-markdown-help";
    document.querySelector("#youtube-devices-editor").prepend(banner);
    await youtubeDeviceTokens.refresh();
    window.dispatchEvent(new CustomEvent("admin:authenticated"));
  });
})();`;
const sourceServer = await startSiteServer(root);
const server = createServer(async (request, response) => {
  try {
    const url = new URL(request.url, "http://localhost");
    if (!["GET", "HEAD"].includes(request.method)) { response.writeHead(405).end(); return; }
    if (url.pathname === "/shared/scripts/supabase-config.js" || url.pathname === "/admin/scripts/supabase-client.js") {
      response.writeHead(200, { "Content-Type": "text/javascript; charset=utf-8", "Cache-Control": "no-store" });
      response.end(request.method === "HEAD" ? undefined : url.pathname.includes("supabase-config") ? fixture : "");
      return;
    }
    const result = await fetch(`${sourceServer.origin}${url.pathname}${url.search}`, { method: request.method });
    response.writeHead(result.status, { "Content-Type": result.headers.get("content-type") || "application/octet-stream", "Cache-Control": "no-store" });
    response.end(request.method === "HEAD" ? undefined : Buffer.from(await result.arrayBuffer()));
  } catch (error) {
    console.error("Synthetic Admin preview request failed:", error.code || error.name);
    response.writeHead(500).end("Synthetic preview unavailable");
  }
});
await new Promise((resolveListening, reject) => {
  server.once("error", reject);
  server.listen(requestedPort === null ? 0 : Number(requestedPort), "127.0.0.1", resolveListening);
});
const origin = `http://127.0.0.1:${server.address().port}`;
const close = async () => {
  await new Promise(resolveClosed => { server.close(resolveClosed); server.closeAllConnections(); });
  await sourceServer.close();
};
if (args.includes("--preview")) {
  console.log(`${origin}/admin/#/youtube-devices`);
  for (const signal of ["SIGINT", "SIGTERM"]) process.once(signal, async () => { await close(); process.exit(0); });
} else {
  let browser;
  try {
    browser = await chromium.launch({ headless: true });
    if (screenshots) await mkdir(resolve(screenshots), { recursive: true });
    for (const width of [1440, 390]) {
      const context = await browser.newContext({ viewport: { width, height: 1000 }, reducedMotion: "reduce" });
      await context.route("**/*", route => new URL(route.request().url()).origin === origin ? route.continue() : route.abort());
      const page = await context.newPage();
      const errors = [];
      page.on("pageerror", error => errors.push(error.message));
      await page.goto(`${origin}/admin/#/youtube-devices`);
      await page.locator("#youtube-device-list li").nth(1).waitFor({ state: "visible" });
      const downloadLink = page.getByRole("link", { name: "Download extension ZIP" });
      await downloadLink.focus();
      const downloaded = page.waitForEvent("download");
      await page.keyboard.press("Enter");
      const download = await downloaded;
      assert.equal(download.suggestedFilename(), "shortbits-youtube-presence.zip");
      assert.equal(await download.failure(), null);
      const archiveResponse = await fetch(new URL(await downloadLink.getAttribute("href"), origin));
      assert.equal(archiveResponse.status, 200);
      assert.match(archiveResponse.headers.get("content-type"), /application\/zip/);
      assert.equal(Buffer.from(await archiveResponse.arrayBuffer()).readUInt32LE(0), 0x04034b50);
      const token = page.locator("#youtube-device-token");
      const create = page.locator("#youtube-device-create");
      const status = page.locator("#youtube-device-status");
      assert.equal(await page.locator("#youtube-device-output").isVisible(), false, "Token controls stay hidden before creation");
      await page.locator("#youtube-device-name").fill("My browser");
      await create.focus(); await page.keyboard.press("Enter");
      await page.locator("#youtube-device-output").waitFor({ state: "visible" });
      assert.equal(await token.getAttribute("type"), "password");
      assert.equal(await token.evaluate(input => /^sbyt_[a-f0-9]{64}$/.test(input.value)), true);
      assert.equal(await create.isDisabled(), true, "A second creation requires deliberate token discard");
      assert.equal(await token.getAttribute("value"), null, "No plaintext HTML attribute");
      await page.locator("#youtube-device-copy").click();
      assert.equal(await page.evaluate(() => youtubeFixture.copied), true);
      await page.evaluate(() => { youtubeFixture.copyFails = true; });
      await page.locator("#youtube-device-copy").click();
      await page.waitForFunction(() => document.querySelector("#youtube-device-status").textContent.includes("copy it manually"));
      assert.equal(await token.getAttribute("type"), "text");
      await page.locator("#youtube-device-discard").click();
      assert.equal(await page.locator("#youtube-device-output").isVisible(), false, "Discard hides the token controls");
      assert.equal(await token.evaluate(input => input.value.length), 0);
      await page.locator("#youtube-device-refresh").click();
      await page.waitForFunction(() => document.querySelector("#youtube-device-create").disabled === false);
      assert.equal(await token.evaluate(input => input.value.length), 0, "Metadata refetch cannot recover a token");

      const revoke = page.locator("#youtube-device-list button").first();
      page.once("dialog", dialog => dialog.dismiss());
      await revoke.click();
      assert.equal(await page.locator("#youtube-device-list li").count(), 3, "Cancel preserves the exact device");
      page.once("dialog", dialog => dialog.accept());
      await revoke.click();
      await page.waitForFunction(() => document.querySelectorAll("#youtube-device-list li").length === 2);
      assert.equal(await page.evaluate(() => youtubeFixture.calls.find(call => call.name === "revoke_youtube_presence_device_admin").params.p_id),
        "00000000-0000-4000-8000-000000000001");

      await page.evaluate(() => { youtubeFixture.holdCreate = true; });
      await page.locator("#youtube-device-name").fill("Navigation race");
      await create.click();
      await page.waitForFunction(() => typeof youtubeFixture.completeCreate === "function");
      await page.evaluate(() => { location.hash = "#/home"; });
      await page.waitForFunction(() => document.querySelector("#youtube-devices-editor").hidden);
      await page.evaluate(() => youtubeFixture.completeCreate());
      assert.equal(await token.evaluate(input => input.value.length), 0, "Late creation cannot restore a navigated-away token");
      await page.evaluate(() => { location.hash = "#/youtube-devices"; youtubeFixture.holdCreate = false; });
      await page.locator("#youtube-devices-editor").waitFor({ state: "visible" });
      await page.locator("#youtube-device-refresh").click();
      await page.waitForFunction(() => document.querySelector("#youtube-device-create").disabled === false);

      await page.evaluate(() => { youtubeFixture.failCreate = true; });
      await page.locator("#youtube-device-name").fill("Failed request");
      await create.click();
      await page.waitForFunction(() => document.querySelector("#youtube-device-status").dataset.state === "error");
      assert.match(await status.textContent(), /could not be confirmed.*revoke.*before trying again/);
      await page.evaluate(() => { youtubeFixture.failCreate = false; youtubeFixture.denied = true; });
      await page.locator("#youtube-device-refresh").click();
      await page.waitForFunction(() => document.querySelector("#youtube-device-status").textContent.includes("allowlisted owner"));
      assert.equal(await create.isDisabled(), true);
      assert.equal(await page.locator("#youtube-device-list li").count(), 0);
      await page.evaluate(() => { youtubeFixture.denied = false; });
      await page.locator("#youtube-device-refresh").click();
      await page.waitForFunction(() => document.querySelector("#youtube-device-create").disabled === false);
      await page.locator("#youtube-device-name").fill("Sign-out race");
      await page.evaluate(() => { youtubeFixture.holdCreate = true; youtubeFixture.completeCreate = null; });
      await create.click();
      await page.waitForFunction(() => typeof youtubeFixture.completeCreate === "function");
      await page.evaluate(() => { youtubeDeviceTokens.clear(); window.dispatchEvent(new CustomEvent("admin:logged-out")); youtubeFixture.completeCreate(); });
      assert.equal(await token.evaluate(input => input.value.length), 0, "Late creation cannot restore signed-out secrets");
      await page.evaluate(async () => { youtubeFixture.holdCreate = false; await youtubeDeviceTokens.refresh(); window.dispatchEvent(new CustomEvent("admin:authenticated")); });
      await page.locator("#youtube-device-list li").first().waitFor({ state: "visible" });
      await page.evaluate(async () => {
        youtubeFixture.devices = [
          { id: "00000000-0000-4000-8000-000000000001", name: "Desktop browser", created_at: "2026-12-21T02:00:00Z", last_seen_at: "2026-12-21T02:05:00Z" },
          { id: "00000000-0000-4000-8000-000000000002", name: "Living room browser", created_at: "2026-12-21T02:00:00Z", last_seen_at: null },
        ];
        document.querySelector("#youtube-device-name").value = "";
        await youtubeDeviceTokens.refresh();
      });
      await page.addScriptTag({ content: await readFile(resolve("node_modules", "axe-core", "axe.min.js"), "utf8") });
      const violations = await page.evaluate(async () => (await axe.run("#youtube-devices-editor")).violations.map(entry => ({ id: entry.id, count: entry.nodes.length })));
      assert.deepEqual(violations, [], `${width}px device accessibility`);
      assert.equal(await page.locator("#youtube-devices-editor").evaluate(element => element.scrollWidth > element.clientWidth + 1), false);
      assert.deepEqual(errors, [], `${width}px page errors`);
      if (screenshots) {
        assert.equal(await token.evaluate(input => input.value.length), 0);
        await page.screenshot({ path: join(resolve(screenshots), `youtube-devices-${width}.png`), fullPage: true });
      }
      console.log(`PASS ${width}px: ZIP download, owner-only states, one-time copy, errors, exact revoke, navigation/sign-out races, and accessibility`);
      await context.close();
    }
  } finally {
    await browser?.close(); await close();
  }
}
