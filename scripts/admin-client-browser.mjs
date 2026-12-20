import assert from "node:assert/strict";
import { resolve } from "node:path";
import { chromium } from "playwright";
import { startSiteServer } from "./site-server.mjs";

const rootIndex = process.argv.indexOf("--root");
const server = await startSiteServer(resolve(rootIndex < 0 ? ".site-build" : process.argv[rootIndex + 1]));
const browser = await chromium.launch({ headless: true });
try {
  const page = await browser.newPage();
  const requests = [];
  await page.route("**/*", async (route) => {
    const request = route.request();
    const url = new URL(request.url());
    if (url.origin === server.origin) return route.continue();
    if (url.hostname !== "synthetic-client.invalid") return route.abort();
    if (request.method() === "OPTIONS") return route.fulfill({
      status: 204, headers: { "Access-Control-Allow-Origin": "*", "Access-Control-Allow-Headers": "*", "Access-Control-Allow-Methods": "POST" },
    });
    requests.push({ path: url.pathname, authorization: request.headers().authorization, body: request.postDataJSON() });
    return route.fulfill({
      status: 403, contentType: "application/json",
      headers: { "Access-Control-Allow-Origin": "*", "Access-Control-Allow-Headers": "*" },
      body: JSON.stringify({ message: "Synthetic owner restriction", code: "42501" }),
    });
  });
  await page.goto(`${server.origin}/admin/`, { waitUntil: "networkidle" });
  const result = await page.evaluate(async () => {
    const client = window.supabase.createClient("https://synthetic-client.invalid", "synthetic-public-key", {
      auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
    });
    const session = await client.auth.getSession();
    const response = await client.rpc("load_blog_draft", { p_id: "00000000-0000-4000-8000-000000000011" });
    return { session: session.data.session, error: response.error, createClient: typeof window.supabase.createClient };
  });
  assert.equal(result.createClient, "function");
  assert.equal(result.session, null);
  assert.equal(result.error.code, "42501");
  assert.equal(requests.length, 1);
  assert.equal(requests[0].path, "/rest/v1/rpc/load_blog_draft");
  assert.equal(requests[0].authorization, "Bearer synthetic-public-key");
  assert.equal(await page.locator('script[src*="cdn.jsdelivr"]').count(), 0);
  await page.goto(`${server.origin}/admin/blog-writer/`, { waitUntil: "networkidle" });
  assert.equal(await page.evaluate(() => typeof window.supabase.createClient), "function");
  assert.equal(await page.locator('script[src*="cdn.jsdelivr"]').count(), 0);
  console.log("PASS both Admin routes load the actual pinned same-origin client; signed-out state and RPC permission errors remain explicit");
} finally {
  await browser.close();
  await server.close();
}
