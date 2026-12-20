import test from "node:test";
import assert from "node:assert/strict";
import { DOMParser } from "linkedom";
import { createBlogFeedHandler } from "../supabase/functions/_shared/live-blog-feed.mjs";
import { renderFeed } from "../supabase/functions/_shared/blog-feed.mjs";
import { database, rpc, save, publish, snapshot, nonce, future } from "./blog-drafts-db-helper.mjs";

const post = overrides => ({
  slug: "first", title: "Published", excerpt: "Public excerpt", published: true,
  published_at: "2026-01-01T00:00:00Z", tags: [], ...overrides,
});
const request = (headers = {}, method = "GET") => new Request("https://www.shortbits.net/blog/feed.xml", { method, headers });
const json = data => new Response(JSON.stringify(data), { headers: { "Content-Type": "application/json" } });
const parseXML = xml => new DOMParser().parseFromString(xml, "text/xml");
const config = { url: "https://example.supabase.co", anonKey: "sb_publishable_fixture" };
const revision = overrides => snapshot({ tags: [], series: null, series_order: null, ...overrides });

test("RSS XML preserves canonical GUIDs and categories, escapes markup, and rejects invalid XML", () => {
  const article = post({ title: 'Colors & <markup> "quoted"', excerpt: "]]><script> & 'literal'",
    tags: [{ name: "A & B", slug: "a-b" }] });
  const xml = renderFeed([article]);
  const doc = parseXML(xml);
  assert.equal(doc.querySelector("item title").textContent, article.title);
  assert.equal(doc.querySelector("item description").textContent, article.excerpt);
  assert.equal(doc.querySelector("item category").textContent, "A & B");
  assert.equal(doc.querySelector("guid").getAttribute("isPermaLink"), "true");
  assert.equal(doc.querySelector("guid").textContent, "https://www.shortbits.net/blog/articles/first/");
  assert.equal(doc.querySelector("guid").textContent, doc.querySelector("item link").textContent);
  assert.match(xml, /atom:link href="https:\/\/www.shortbits.net\/blog\/feed.xml"/);
  assert.throws(() => renderFeed([post({ excerpt: "Invalid\u0001" })]), /XML character/);
  assert.throws(() => renderFeed([post({ title: "\ud800" })]), /XML character/);
  assert.throws(() => renderFeed([article, article]), /Duplicate/);
  assert.throws(() => renderFeed([post({ slug: "../../private" })]), /Invalid published/);
});

test("conditional RSS queries fresh anonymous data before 304, handles HEAD, and strips caller credentials", async () => {
  const calls = [];
  let rows = [post()];
  const handler = createBlogFeedHandler({ ...config, fetchImpl: async (url, options) => {
    calls.push({ url: new URL(url), options });
    return json(new URL(url).searchParams.get("offset") === "0" ? rows : []);
  } });
  const first = await handler(request({ Authorization: "Bearer caller-fixture", Cookie: "private-fixture", apikey: "caller" }));
  assert.equal(first.status, 200);
  assert.equal(first.headers.get("cache-control"), "public, max-age=0, must-revalidate");
  assert.match(first.headers.get("content-type"), /application\/rss\+xml/);
  assert.deepEqual(calls[0].options.headers, { apikey: config.anonKey });
  assert.equal(calls[0].options.cache, "no-store");
  assert.equal(calls[0].url.pathname, "/rest/v1/site_blog_public_posts");
  assert.equal(calls[0].url.searchParams.get("published_at"), null, "Database time determines eligibility.");
  assert.equal(calls[0].url.searchParams.get("select"), "slug,title,excerpt,published,published_at,tags");
  const etag = first.headers.get("etag");
  assert.equal((await handler(request({ "If-None-Match": `W/${etag}` }))).status, 304);
  assert.equal(calls.length, 4, "304 requires a fresh completed public query.");
  rows = [post({ title: "Changed published title" })];
  const changed = await handler(request({ "If-None-Match": etag }));
  assert.equal(changed.status, 200);
  assert.notEqual(changed.headers.get("etag"), etag);
  const head = await handler(request({}, "HEAD"));
  assert.equal(head.status, 200);
  assert.equal(await head.text(), "");
  assert.equal(head.headers.get("etag"), changed.headers.get("etag"));
  assert.equal((await handler(request({}, "POST"))).status, 405);
});

test("backend/configuration/malformed failures return no-store 503, never stale XML or a conditional success", async () => {
  let response = json([post()]);
  const handler = createBlogFeedHandler({ ...config, logger: { error() {} },
    fetchImpl: async url => new URL(url).searchParams.get("offset") === "0" ? response : json([]) });
  const etag = (await handler(request())).headers.get("etag");
  for (const invalid of [
    new Response("Unavailable", { status: 503 }), json({ message: "not an array" }),
    json([post({ published: false })]), json([post({ excerpt: "\u0000" })]),
  ]) {
    response = invalid;
    const failed = await handler(request({ "If-None-Match": etag }));
    assert.equal(failed.status, 503);
    assert.equal(failed.headers.get("cache-control"), "no-store");
    assert.equal(failed.headers.get("etag"), null);
    assert.doesNotMatch(await failed.text(), /<rss/);
  }
  for (const key of ["sb_secret_not_allowed", `header.${Buffer.from('{"role":"service_role"}').toString("base64url")}.sig`]) {
    const denied = createBlogFeedHandler({ ...config, anonKey: key, logger: { error() {} },
      fetchImpl: async () => { throw new Error("A private key must never make a request."); } });
    assert.equal((await denied(request())).status, 503);
  }
  const unavailable = createBlogFeedHandler({ ...config, logger: { error() {} },
    fetchImpl: async () => { throw new Error("synthetic transport outage"); } });
  const head = await unavailable(request({}, "HEAD"));
  assert.equal(head.status, 503);
  assert.equal(await head.text(), "");
  assert.equal(head.headers.get("cache-control"), "no-store");
});

test("RSS pagination includes capped pages and fails on duplicate or partial data", async () => {
  const calls = [];
  const first = Array.from({ length: 500 }, (_, index) => post({ slug: `post-${index}` }));
  let pages = [first, [post({ slug: "last" })], []];
  const handler = createBlogFeedHandler({ ...config, logger: { error() {} }, fetchImpl: async url => {
    calls.push(new URL(url).searchParams.get("offset"));
    return json(pages.shift());
  } });
  const complete = await handler(request());
  assert.equal(complete.status, 200);
  assert.equal(parseXML(await complete.text()).querySelectorAll("item").length, 501);
  assert.deepEqual(calls, ["0", "500", "501"]);
  pages = [first.slice(0, 2), [post({ slug: "last" })], []];
  const capped = await handler(request());
  assert.equal(capped.status, 200);
  assert.equal(parseXML(await capped.text()).querySelectorAll("item").length, 3);
  pages = [first, first];
  assert.equal((await handler(request())).status, 503);
  pages = [first, { error: "failed later page" }];
  assert.equal((await handler(request())).status, 503);
});

test("anonymous RSS includes due approved revisions, excludes private/future/recycled content, and honors unpublish", async () => {
  const db = await database({ taxonomy: true, recycle: true });
  try {
    const handler = createBlogFeedHandler({ ...config, fetchImpl: async url => {
      await db.exec("set role anon");
      try {
        const rows = (await db.query("select slug,title,excerpt,published,published_at,tags from site_blog_public_posts order by published_at desc,slug asc")).rows;
        return json(rows.slice(Number(new URL(url).searchParams.get("offset"))));
      } finally { await db.exec("set role authenticated"); }
    } });
    const titles = async () => {
      const response = await handler(request());
      assert.equal(response.status, 200);
      return [...parseXML(await response.text()).querySelectorAll("item title")].map(node => node.textContent);
    };
    assert.deepEqual(await titles(), []);
    let state = await rpc(db, "load_blog_draft");
    state = await publish(db, await save(db, state, revision({ title: "Live first" })));
    assert.deepEqual(await titles(), ["Live first"]);
    const baseline = (await handler(request())).headers.get("etag");
    state = await save(db, state, revision({ title: "Private revision", excerpt: "Private summary",
      tags: [{ name: "Private category", slug: "private-category" }] }));
    assert.deepEqual(await titles(), ["Live first"]);
    assert.equal((await handler(request())).headers.get("etag"), baseline);
    state = await save(db, state, revision({ title: "Approved future", published_at: await future(db) }));
    state = await publish(db, state);
    assert.deepEqual(await titles(), ["Live first"]);
    await db.exec("reset role");
    await db.query("update site_blog_approved_revisions set published_at=now()-interval '1 minute' where id=$1", [state.post_id]);
    await db.exec("set role authenticated");
    assert.deepEqual(await titles(), ["Approved future"]);
    state = await rpc(db, "load_blog_draft", [state.draft_id]);
    state = await rpc(db, "unpublish_blog_draft", [state.draft_id, state.version, nonce()]);
    assert.deepEqual(await titles(), []);
    let fresh = await rpc(db, "load_blog_draft");
    fresh = await publish(db, await save(db, fresh, revision({ slug: "new-post", title: "New published post" })));
    assert.deepEqual(await titles(), ["New published post"]);
    await rpc(db, "trash_blog_post", [fresh.draft_id, fresh.version, fresh.live.updated_at, nonce()]);
    assert.equal((await rpc(db, "list_blog_recycle_bin")).length, 1);
    assert.deepEqual(await titles(), []);
  } finally { await db.close(); }
});
