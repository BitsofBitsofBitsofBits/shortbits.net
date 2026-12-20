import assert from "node:assert/strict";
import { mkdir, readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { resolve } from "node:path";
import { chromium } from "playwright";
import { database, save as saveDraft } from "./blog-drafts-db-helper.mjs";
import { startSiteServer } from "./site-server.mjs";

const db = await database({ taxonomy: true, recycle: true });
const postId = "00000000-0000-4000-8000-000000000011";
await db.exec(`reset role; insert into public.site_blog_posts (id,slug,title,excerpt,body_markdown,published,published_at)
  values ('${postId}','still-live','Still live','Synthetic browser fixture','# Original\\n\\nPublished body.',true,'2026-11-01'); set role authenticated;`);
const rootIndex = process.argv.indexOf("--root");
const server = await startSiteServer(resolve(rootIndex < 0 ? "." : process.argv[rootIndex + 1]));
const browser = await chromium.launch({ headless: true });
const axe = await readFile(createRequire(import.meta.url).resolve("axe-core/axe.min.js"), "utf8");
const screenshotIndex = process.argv.indexOf("--screenshots");
const screenshots = screenshotIndex < 0 ? null : resolve(process.argv[screenshotIndex + 1]);
if (screenshots) await mkdir(screenshots, { recursive: true });
const signatures = {
  load_blog_draft: [["p_id", "uuid"]],
  save_blog_draft: [["p_id", "uuid"], ["p_expected_version", "uuid"], ["p_base_public_version", "timestamptz"], ["p_snapshot", "jsonb"], ["p_request_id", "uuid"], ["p_checkpoint", "boolean"]],
  publish_blog_draft: [["p_id", "uuid"], ["p_expected_version", "uuid"], ["p_request_id", "uuid"], ["p_expected_public_version", "timestamptz"], ["p_accept_live_change", "boolean"]],
  list_blog_editor_entries: [],
  list_blog_taxonomy: [],
  delete_blog_draft: [["p_id", "uuid"], ["p_expected_version", "uuid"]],
  trash_blog_post: [["p_id", "uuid"], ["p_expected_version", "uuid"], ["p_expected_public_version", "timestamptz"], ["p_request_id", "uuid"]],
  list_blog_recycle_bin: [],
  restore_recycled_blog_post: [["p_id", "uuid"], ["p_deletion_version", "uuid"], ["p_request_id", "uuid"]],
  shred_recycled_blog_post: [["p_id", "uuid"], ["p_deletion_version", "uuid"], ["p_confirm_deletion", "uuid"], ["p_request_id", "uuid"]],
  list_blog_draft_history: [["p_id", "uuid"]],
  get_blog_draft_revision: [["p_id", "uuid"], ["p_revision_id", "uuid"]],
  restore_blog_draft_revision: [["p_id", "uuid"], ["p_revision_id", "uuid"], ["p_expected_version", "uuid"], ["p_request_id", "uuid"]],
  cancel_blog_draft_schedule: [["p_id", "uuid"], ["p_expected_version", "uuid"], ["p_request_id", "uuid"]],
  unpublish_blog_draft: [["p_id", "uuid"], ["p_expected_version", "uuid"], ["p_request_id", "uuid"]],
};
let queue = Promise.resolve();
function operation(role, run) {
  const result = queue.then(async () => { await db.exec(`set role ${role}`); return run(); });
  queue = result.then(() => undefined, () => undefined);
  return result;
}
const publicRows = () => operation("anon", async () => (await db.query("select * from public.site_blog_public_posts order by slug")).rows);
try {
  const context = await browser.newContext({ viewport: { width: 1440, height: 1000 }, timezoneId: "UTC" });
  await context.exposeBinding("__databaseRpc", async (_source, name, args) => {
    if (!Object.hasOwn(signatures, name)) throw new Error("Unexpected browser-fixture RPC");
    try {
      const signature = signatures[name];
      const values = signature.map(([key, type]) => type === "jsonb" ? JSON.stringify(args[key]) : args[key] ?? null);
      const parameters = signature.map(([key, type], index) => `${key} => $${index + 1}::${type}`).join(",");
      return await operation("authenticated", async () => ({ data: (await db.query(`select public.${name}(${parameters}) as result`, values)).rows[0].result }));
    } catch (error) { return { error: { message: error.message, code: error.code } }; }
  });
  await context.exposeBinding("__publicRows", publicRows);
  await context.addInitScript(() => {
    window.__writerClient = {
      auth: {
        getSession: async () => ({ data: { session: location.pathname === "/admin/" ? null : { user: { id: "synthetic-editor" } } } }),
        getUser: async () => ({ data: { user: { id: "synthetic-editor" } } }),
        onAuthStateChange: callback => { window.__signOut = () => callback("SIGNED_OUT"); },
      },
      rpc(name, args = {}) {
        const promise = window.__emptyDeletion && name === "trash_blog_post" ? Promise.resolve({ data: {} })
          : window.__binFailure && name === "list_blog_recycle_bin" ? Promise.resolve({ error: { message: "Synthetic offline bin", code: "503" } })
          : window.__missingCheckpoint && name === "get_blog_draft_revision" ? Promise.resolve({ error: { message: "Draft checkpoint not found", code: "P0002" } })
          : window.__databaseRpc(name, args);
        promise.abortSignal = () => promise; return promise;
      },
      from(table) {
        if (table !== "site_blog_public_posts") throw new Error("Unexpected direct editorial table access");
        return { select() { return this; }, order() { return this; }, async range() { return { data: await window.__publicRows() }; } };
      },
    };
  });
  await context.route("**/*", async route => {
    const url = new URL(route.request().url());
    if (url.origin === server.origin && url.pathname === "/admin/scripts/supabase-client.js") return route.fulfill({ contentType: "application/javascript", body: "window.supabase={createClient:()=>window.__writerClient};" });
    if (url.pathname.endsWith("/rest/v1/site_blog_public_posts")) {
      const slug = url.searchParams.get("slug")?.replace(/^eq\./, "");
      return route.fulfill({ contentType: "application/json", headers: { "Access-Control-Allow-Origin": "*" }, body: JSON.stringify((await publicRows()).filter(row => !slug || row.slug === slug)) });
    }
    return url.origin === server.origin ? route.continue() : route.abort();
  });
  const first = await context.newPage(), second = await context.newPage();
  for (const page of [first, second]) {
    await page.goto(`${server.origin}/admin/blog-writer/?post=${postId}`);
    await page.getByText("Original Markdown preserved.", { exact: false }).waitFor();
  }
  const original = await publicRows();
  await first.getByRole("textbox", { name: "Title", exact: true }).fill("Private SQL-backed edit");
  await first.getByText("Private draft saved. The live article is unchanged.", { exact: true }).waitFor();
  assert.deepEqual(await publicRows(), original);
  await second.getByRole("textbox", { name: "Title", exact: true }).fill("Conflicting tab keeps this locally");
  await second.getByText("Autosave paused: another editor changed this draft.", { exact: false }).waitFor();
  assert.equal(await second.getByRole("textbox", { name: "Title", exact: true }).inputValue(), "Conflicting tab keeps this locally");
  assert.deepEqual(await publicRows(), original);
  await first.getByRole("button", { name: "History", exact: true }).click();
  await first.locator("#writer-history-list button").last().click();
  await first.getByText("Preview only. Restore to draft does not publish.", { exact: true }).waitFor();
  await first.getByRole("button", { name: "Restore to draft", exact: true }).click();
  await first.getByText("Revision restored to the private draft.", { exact: false }).waitFor();
  assert.deepEqual(await publicRows(), original);
  await first.getByRole("textbox", { name: "Title", exact: true }).fill("Explicit SQL-backed publication");
  first.once("dialog", dialog => dialog.accept());
  await first.getByRole("button", { name: "Publish revision", exact: true }).click();
  await first.getByText("Revision published. Live readers use this version.", { exact: true }).waitFor();
  assert.equal((await publicRows())[0].title, "Explicit SQL-backed publication");
  const reader = await context.newPage();
  await reader.addInitScript(() => {
    const NativeDate = Date;
    window.Date = class extends NativeDate { constructor(...args) { super(...(args.length ? args : ["1990-01-01T00:00:00Z"])); } };
  });
  await reader.goto(`${server.origin}/blog/post.html?slug=still-live`);
  await reader.getByRole("heading", { name: "Explicit SQL-backed publication", exact: true }).waitFor();
  const admin = await context.newPage();
  await admin.goto(`${server.origin}/admin/#/blog`);
  await admin.evaluate(async id => {
    loginView.hidden = true; inboxView.hidden = false;
    window.dispatchEvent(new CustomEvent("admin:authenticated"));
    window.BITS_ADMIN_SHELL.navigate("blog");
    window.BITS_ADMIN_SHELL.showSubsection("blog", "posts");
    await loadBlogPosts(id);
  }, postId);
  assert.equal(await admin.locator("#blog-post-form").count(), 0);
  assert.equal(await admin.locator("#blog-post-markdown").count(), 0);
  const [managedWriter] = await Promise.all([admin.waitForEvent("popup"), admin.locator("#blog-writer-open").click()]);
  await managedWriter.getByText("Autosave ready.", { exact: false }).waitFor();
  assert.equal(new URL(managedWriter.url()).searchParams.get("draft"), postId);
  const otherDraft = await operation("authenticated", async () => {
    const state = (await db.query("select public.load_blog_draft() as state")).rows[0].state;
    return saveDraft(db, state, { ...state.snapshot, title: "Other private selection", slug: "other-private-selection", excerpt: "Private fixture", body_markdown: "Other private source" });
  });
  await admin.evaluate(async identity => loadBlogPosts(identity), otherDraft.draft_id);
  await managedWriter.getByRole("textbox", { name: "Title", exact: true }).fill("Private visual metadata edit");
  await managedWriter.locator("#writer-taxonomy > summary").click();
  await managedWriter.getByLabel("Tags", { exact: true }).fill("Colors");
  await managedWriter.getByLabel("Series", { exact: true }).fill("Visual writer fixture series");
  await managedWriter.getByLabel("Series reading order", { exact: true }).fill("1");
  await managedWriter.getByText("Private draft saved. The live article is unchanged.", { exact: true }).waitFor();
  await admin.waitForFunction(() => document.querySelector("#blog-selected-title").textContent === "Other private selection"
    && [...document.querySelectorAll("#blog-admin-list strong")].some(node => node.textContent === "Private visual metadata edit"));
  await admin.evaluate(async identity => loadBlogPosts(identity), postId);
  assert.equal(await admin.locator("#blog-selected-title").textContent(), "Private visual metadata edit");
  await operation("authenticated", () => db.query("select public.delete_blog_draft($1::uuid,$2::uuid)", [otherDraft.draft_id, otherDraft.version]));
  await admin.evaluate(async identity => loadBlogPosts(identity), postId);
  assert.equal(await admin.locator("#blog-admin-status").getAttribute("data-state"), "success");
  assert.equal((await publicRows())[0].title, "Explicit SQL-backed publication");
  const privateBeforeUnpublish = await operation("authenticated", async () =>
    (await db.query("select public.load_blog_draft($1::uuid) as state", [postId])).rows[0].state.snapshot);
  await managedWriter.close();
  for (const width of [1440, 390]) {
    await admin.setViewportSize({ width, height: 1000 });
    assert.ok(await admin.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1), `Visual post management overflows at ${width}px`);
    if (screenshots) await admin.screenshot({ path: resolve(screenshots, `visual-post-manager-${width}.png`), fullPage: true });
  }
  admin.once("dialog", dialog => dialog.accept());
  await admin.locator("#blog-post-unpublish").click();
  await admin.getByText("Article unpublished. Private draft and history retained.", { exact: true }).waitFor();
  assert.equal((await publicRows()).length, 0);
  assert.deepEqual(await operation("authenticated", async () =>
    (await db.query("select public.load_blog_draft($1::uuid) as state", [postId])).rows[0].state.snapshot), privateBeforeUnpublish);
  const [republish] = await Promise.all([admin.waitForEvent("popup"), admin.locator("#blog-writer-open").click()]);
  await republish.getByText("Autosave ready.", { exact: false }).waitFor();
  await republish.getByRole("textbox", { name: "Title", exact: true }).fill("Explicit SQL-backed publication");
  republish.once("dialog", dialog => dialog.accept());
  await republish.getByRole("button", { name: "Publish revision", exact: true }).click();
  await republish.getByText("Revision published. Live readers use this version.", { exact: true }).waitFor();
  await republish.close();
  await admin.evaluate(() => { window.__nativeOpen = window.open; window.open = () => null; });
  const countBeforeBlocked = await operation("authenticated", async () => (await db.query("select public.list_blog_editor_entries() as entries")).rows[0].entries.length);
  await admin.locator("#blog-post-new").click();
  await admin.getByText("Allow the writer window to open, then try again.", { exact: false }).waitFor();
  assert.equal(await operation("authenticated", async () => (await db.query("select public.list_blog_editor_entries() as entries")).rows[0].entries.length), countBeforeBlocked);
  await admin.evaluate(() => { window.open = window.__nativeOpen; });
  const scheduling = await context.newPage();
  await scheduling.goto(`${server.origin}/admin/blog-writer/?post=${postId}`);
  await scheduling.getByText("Autosave ready.", { exact: false }).waitFor();
  await scheduling.getByRole("textbox", { name: "Title", exact: true }).fill("Approved scheduled revision");
  await scheduling.getByLabel("Publish time", { exact: true }).fill(new Date(Date.now() + 3600000).toISOString().slice(0, 16));
  scheduling.once("dialog", dialog => dialog.accept());
  await scheduling.getByRole("button", { name: "Publish revision", exact: true }).click();
  await scheduling.getByText("Revision scheduled.", { exact: false }).waitFor();
  assert.equal((await publicRows())[0].title, "Explicit SQL-backed publication");
  await scheduling.getByRole("textbox", { name: "Title", exact: true }).fill("Later private changes");
  await scheduling.getByText("Private draft saved. The live article is unchanged.", { exact: true }).waitFor();
  assert.equal((await publicRows())[0].title, "Explicit SQL-backed publication");
  await scheduling.getByRole("button", { name: "History", exact: true }).click();
  scheduling.once("dialog", dialog => dialog.accept());
  await scheduling.getByRole("button", { name: "Cancel scheduled revision", exact: true }).click();
  await scheduling.getByText("Scheduled revision cancelled.", { exact: false }).waitFor();
  assert.equal((await publicRows())[0].title, "Explicit SQL-backed publication");
  const [fresh] = await Promise.all([admin.waitForEvent("popup"), admin.locator("#blog-post-new").click()]);
  await fresh.getByText("Autosave ready.", { exact: false }).waitFor();
  await fresh.getByRole("textbox", { name: "Title", exact: true }).fill("Incomplete new draft");
  await fresh.getByText("Private draft saved. The live article is unchanged.", { exact: true }).waitFor();
  assert.equal((await publicRows()).length, 1);
  await admin.waitForFunction(() => document.querySelector("#blog-selected-title").textContent === "Incomplete new draft");
  await fresh.close();
  admin.once("dialog", dialog => dialog.dismiss());
  await admin.locator("#blog-post-delete").click();
  assert.equal(await admin.locator("#blog-selected-title").textContent(), "Incomplete new draft");
  admin.once("dialog", dialog => dialog.accept());
  await admin.locator("#blog-post-delete").click();
  await admin.getByText("Post moved to the recycle bin for 30 days.", { exact: false }).waitFor();
  assert.equal((await publicRows()).length, 1);
  await admin.evaluate(async identity => loadBlogPosts(identity), postId);
  await admin.evaluate(() => { window.__emptyDeletion = true; });
  admin.once("dialog", dialog => dialog.accept());
  await admin.locator("#blog-post-delete").click();
  await admin.getByText("Deletion could not be confirmed.", { exact: false }).waitFor();
  assert.equal((await publicRows()).length, 1);
  await admin.evaluate(() => { window.__emptyDeletion = false; });
  admin.once("dialog", dialog => dialog.accept());
  await admin.locator("#blog-post-delete").click();
  await admin.getByText("Post moved to the recycle bin for 30 days.", { exact: false }).waitFor();
  assert.equal((await publicRows()).length, 0);
  assert.equal(await operation("authenticated", async () => (await db.query("select public.list_blog_editor_entries() as entries")).rows[0].entries.length), 0);
  for (const tab of [first, second]) {
    await tab.bringToFront();
    await tab.waitForFunction(() => !document.hidden);
    await tab.evaluate(() => document.dispatchEvent(new Event("visibilitychange")));
    await tab.getByText("This post was deleted or is no longer available.", { exact: false }).waitFor().catch(async error => {
      console.error("Stale writer state:", await tab.evaluate(() => ({
        hidden: document.hidden, status: document.querySelector("#writer-status").textContent,
        disabled: document.querySelector("#writer-save").disabled,
      })));
      throw error;
    });
    assert.equal(await tab.locator("#writer-save").isDisabled(), true);
    assert.equal(await tab.locator("#writer-publish").isDisabled(), true);
    assert.equal(await tab.locator("#writer-history-open").isDisabled(), true);
  }
  assert.equal(await second.getByRole("textbox", { name: "Title", exact: true }).inputValue(), "Conflicting tab keeps this locally");
  await reader.bringToFront();
  await reader.evaluate(() => document.dispatchEvent(new Event("visibilitychange")));
  await reader.getByText("That post does not exist or is not published.", { exact: false }).waitFor();
  await admin.locator("#blog-recycle-bin summary").click();
  const bin = admin.locator("#blog-recycle-bin");
  await bin.getByRole("button", { name: "Restore as draft: Later private changes", exact: true }).click();
  await bin.getByText("Restored as a private draft.", { exact: false }).waitFor();
  assert.equal((await publicRows()).length, 0);
  const restoredState = await operation("authenticated", async () =>
    (await db.query("select public.load_blog_draft($1::uuid) as state", [postId])).rows[0].state);
  assert.equal(restoredState.live, null);
  assert.equal(restoredState.scheduled_at, null);
  assert.equal(restoredState.snapshot.published_at, null);
  const restoredWriter = await context.newPage();
  await restoredWriter.goto(`${server.origin}/admin/blog-writer/?draft=${postId}`);
  await restoredWriter.getByText("Autosave ready.", { exact: false }).waitFor();
  await restoredWriter.getByRole("button", { name: "History", exact: true }).click();
  await restoredWriter.locator("#writer-history-list button").first().waitFor();
  await restoredWriter.evaluate(() => { window.__missingCheckpoint = true; });
  await restoredWriter.locator("#writer-history-list button").first().click();
  await restoredWriter.getByText("Preview failed: Draft checkpoint not found", { exact: true }).waitFor();
  assert.equal(await restoredWriter.locator("#writer-save").isDisabled(), false);
  await restoredWriter.evaluate(() => { window.__missingCheckpoint = false; });
  await restoredWriter.locator("#writer-history-close").click();
  restoredWriter.once("dialog", dialog => dialog.accept());
  await restoredWriter.getByRole("button", { name: "Move to recycle bin", exact: true }).click();
  await restoredWriter.getByText("Post moved to the recycle bin for 30 days.", { exact: false }).waitFor();
  await restoredWriter.locator("#writer-recycle-bin summary").click();
  await restoredWriter.getByRole("button", { name: "Restore as draft: Later private changes", exact: true }).click();
  await restoredWriter.getByText("Restored as a private draft.", { exact: false }).waitFor();
  assert.equal(await restoredWriter.locator("#writer-save").isDisabled(), false,
    await restoredWriter.evaluate(() => JSON.stringify({
      writerStatus: document.querySelector("#writer-status").textContent,
      binStatus: document.querySelector("#writer-recycle-bin").innerText,
      title: document.querySelector("#writer-title").value,
    })));
  assert.equal(await restoredWriter.locator("#writer-history-open").isDisabled(), false);
  assert.equal((await publicRows()).length, 0);
  restoredWriter.once("dialog", dialog => dialog.accept());
  await restoredWriter.getByRole("button", { name: "Move to recycle bin", exact: true }).click();
  await restoredWriter.getByText("Post moved to the recycle bin for 30 days.", { exact: false }).waitFor();
  await restoredWriter.getByRole("button", { name: "Shred: Later private changes", exact: true }).waitFor();
  restoredWriter.once("dialog", async dialog => {
    assert.match(dialog.message(), /Shred "Later private changes" permanently/);
    assert.match(dialog.message(), /no undo or recovery/);
    await dialog.dismiss();
  });
  await restoredWriter.getByRole("button", { name: "Shred: Later private changes", exact: true }).click();
  assert.equal(await restoredWriter.getByRole("button", { name: "Shred: Later private changes", exact: true }).count(), 1);
  for (const width of [1440, 390]) {
    await restoredWriter.setViewportSize({ width, height: 1000 });
    assert.ok(await restoredWriter.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1));
    await restoredWriter.addScriptTag({ content: axe });
    assert.deepEqual(await restoredWriter.evaluate(async () => (await window.axe.run(document.querySelector("#writer-recycle-bin"),
      { runOnly: ["wcag2a", "wcag2aa", "wcag21aa"] })).violations.map(item => ({ id: item.id, nodes: item.nodes.map(node => node.target) }))), []);
    if (screenshots) await restoredWriter.locator("#writer-recycle-bin").screenshot({ path: resolve(screenshots, `recycle-bin-writer-${width}.png`) });
    await admin.setViewportSize({ width, height: 1000 });
    await bin.getByRole("button", { name: "Refresh recycle bin", exact: true }).click();
    await bin.getByRole("button", { name: "Shred: Later private changes", exact: true }).waitFor();
    await admin.addScriptTag({ content: axe });
    assert.deepEqual(await admin.evaluate(async () => (await window.axe.run(document.querySelector("#blog-recycle-bin"),
      { runOnly: ["wcag2a", "wcag2aa", "wcag21aa"] })).violations.map(item => ({ id: item.id, nodes: item.nodes.map(node => node.target) }))), []);
    if (screenshots) await bin.screenshot({ path: resolve(screenshots, `recycle-bin-admin-${width}.png`) });
  }
  restoredWriter.once("dialog", dialog => dialog.accept());
  await restoredWriter.getByRole("button", { name: "Shred: Later private changes", exact: true }).click();
  await restoredWriter.getByText("Post shredded. Application recovery is no longer possible.", { exact: true }).waitFor();
  assert.equal(await restoredWriter.getByRole("button", { name: "Restore as draft: Later private changes", exact: true }).count(), 0);
  assert.equal((await publicRows()).length, 0);
  await assert.rejects(operation("authenticated", () => db.query("select public.load_blog_draft($1::uuid)", [postId])), /not found/);
  await restoredWriter.evaluate(() => { window.__binFailure = true; });
  await restoredWriter.getByRole("button", { name: "Refresh recycle bin", exact: true }).click();
  await restoredWriter.getByText("Recycle bin failed to load: Synthetic offline bin", { exact: false }).waitFor();
  assert.equal(await restoredWriter.locator("#writer-recycle-bin li").count(), 0);
  await restoredWriter.evaluate(() => { window.__binFailure = false; });
  await restoredWriter.getByRole("button", { name: "Refresh recycle bin", exact: true }).click();
  await restoredWriter.getByRole("button", { name: "Restore as draft: Incomplete new draft", exact: true }).waitFor();
  await restoredWriter.evaluate(() => window.__signOut());
  assert.equal(await restoredWriter.locator("#writer-recycle-bin").isVisible(), false);
  assert.equal(await restoredWriter.locator("#writer-recycle-bin li").count(), 0);
  await context.close();
  console.log("SQL-backed browser passed: private autosave/history, cross-tab conflict, explicit publication, live public removal, visual authoring, private metadata, no-save unpublish, scheduling, Admin/writer recycle deletion and private restore, stale-tab read-only text preservation, cancelled/confirmed identifying irreversible shred and desktop/mobile bin layout.");
} finally { await browser.close(); await server.close(); await db.close(); }
