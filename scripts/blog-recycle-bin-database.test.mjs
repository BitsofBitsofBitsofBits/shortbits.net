import test from "node:test";
import assert from "node:assert/strict";
import { database, rpc, nonce, save, publish, snapshot, future } from "./blog-drafts-db-helper.mjs";

const metadata = { tags: [{ name: "Colors", slug: "colors" }], series: { name: "Color series", slug: "color-series" }, series_order: 2 };
async function article(db) {
  return publish(db, await save(db, await rpc(db, "load_blog_draft"), snapshot({ ...metadata })));
}
const trash = (db, state, request = nonce()) => rpc(db, "trash_blog_post",
  [state.draft_id, state.version, state.live?.updated_at ?? null, request]);
const restore = (db, entry, request = nonce()) => rpc(db, "restore_recycled_blog_post", [entry.id, entry.deletion_version, request]);
const shred = (db, entry, confirmation = entry.deletion_version, request = nonce()) =>
  rpc(db, "shred_recycled_blog_post", [entry.id, entry.deletion_version, confirmation, request]);

test("private archive removes every public/scheduled dependency atomically and restores only a private draft", async () => {
  const db = await database({ taxonomy: true, recycle: true });
  try {
    let state = await article(db);
    const publishedId = state.draft_id;
    state = await save(db, state, snapshot({ ...metadata, title: "Approved tomorrow", published_at: await future(db) }));
    state = await publish(db, state);
    state = await save(db, state, snapshot({ ...metadata, title: "PRIVATE unscheduled working head", body_markdown: "private body" }));
    const prior = state;
    const request = nonce();
    const entry = await trash(db, state, request);
    assert.deepEqual(await trash(db, state, request), entry);
    assert.equal(new Date(entry.expires_at) - new Date(entry.deleted_at), 30 * 86400000);
    for (const table of ["site_blog_posts", "site_blog_drafts", "site_blog_draft_history", "site_blog_approved_revisions", "site_blog_public_posts"]) {
      assert.equal((await db.query(`select count(*)::int as n from ${table}`)).rows[0].n, 0);
    }
    assert.equal((await rpc(db, "list_blog_editor_entries")).length, 0);
    assert.deepEqual(await rpc(db, "list_blog_taxonomy"), { tags: [], series: [] });
    assert.equal((await rpc(db, "list_blog_recycle_bin"))[0].title, state.snapshot.title);
    await assert.rejects(save(db, prior, prior.snapshot), /deleted/);
    await assert.rejects(publish(db, prior), /deleted/);
    await assert.rejects(rpc(db, "load_blog_draft", [publishedId]), /not found/);
    await assert.rejects(rpc(db, "get_blog_draft_revision", [publishedId, nonce()]), /not found/);
    await db.exec("set role anon");
    assert.equal((await db.query("select count(*)::int as n from site_blog_public_posts")).rows[0].n, 0);
    assert.equal(await rpc(db, "get_blog_post_views", ["synthetic-article", null]), null);
    for (const table of ["site_blog_recycle_bin", "site_blog_deleted_identities"]) await assert.rejects(db.query(`select * from ${table}`), /permission denied/);
    await db.exec("set role authenticated");
    const restoreRequest = nonce();
    const receipt = await restore(db, entry, restoreRequest);
    assert.deepEqual(await restore(db, entry, restoreRequest), receipt);
    const restored = await rpc(db, "load_blog_draft", [publishedId]);
    assert.equal(restored.post_id, null);
    assert.equal(restored.live, null);
    assert.equal(restored.scheduled_at, null);
    assert.equal(restored.snapshot.published_at, null);
    assert.equal(restored.snapshot.title, "PRIVATE unscheduled working head");
    assert.equal(restored.snapshot.body_markdown, "private body");
    assert.deepEqual(restored.snapshot.tags, metadata.tags);
    assert.deepEqual(restored.snapshot.series, metadata.series);
    assert.notEqual(restored.version, prior.version);
    const history = await rpc(db, "list_blog_draft_history", [publishedId]);
    assert.ok(history.some(row => row.title === "Approved tomorrow"));
    assert.ok(history.some(row => row.title === "Synthetic article"));
    for (const row of history) {
      assert.equal((await rpc(db, "get_blog_draft_revision", [publishedId, row.id])).snapshot.published_at, null);
    }
    await assert.rejects(save(db, prior, prior.snapshot), /version conflict/);
    assert.equal((await rpc(db, "list_blog_recycle_bin")).length, 0);
    assert.equal((await db.query("select count(*)::int as n from site_blog_public_posts")).rows[0].n, 0);
    await publish(db, restored);
    assert.equal((await db.query("select count(*)::int as n from site_blog_public_posts")).rows[0].n, 1);
  } finally { await db.close(); }
});

test("expiry uses server time: inside the window restores, the exact boundary denies and owner purge removes payload", async () => {
  const db = await database({ taxonomy: true, recycle: true });
  try {
    let entry = await trash(db, await article(db));
    await db.exec("reset role");
    await db.query("update site_blog_deleted_identities set deleted_at=now()-interval '720 hours'+interval '1 second',expires_at=now()+interval '1 second' where id=$1", [entry.id]);
    await db.exec("set role authenticated");
    await restore(db, entry);
    entry = await trash(db, await rpc(db, "load_blog_draft", [entry.id]));
    await db.exec("reset role");
    await db.query("update site_blog_deleted_identities set deleted_at=now()-interval '720 hours',expires_at=now() where id=$1", [entry.id]);
    await db.exec("set role authenticated");
    assert.deepEqual(await rpc(db, "list_blog_recycle_bin"), []);
    await assert.rejects(restore(db, entry), /expired|shredded/);
    await db.exec("reset role");
    assert.equal(await rpc(db, "purge_blog_recycle_bin"), 1);
    assert.equal(await rpc(db, "purge_blog_recycle_bin"), 0);
    assert.equal((await db.query("select count(*)::int as n from site_blog_recycle_bin")).rows[0].n, 0);
    await db.exec("set role authenticated");
    await assert.rejects(restore(db, entry), /expired|shredded/);
  } finally { await db.close(); }
});

test("shred needs exact confirmation, permission and current deletion; removes payload but blocks stale resurrection", async () => {
  const db = await database({ taxonomy: true, recycle: true });
  try {
    const state = await article(db);
    const entry = await trash(db, state);
    await assert.rejects(shred(db, entry, null), /confirmation/);
    await assert.rejects(shred(db, entry, nonce()), /confirmation/);
    await assert.rejects(restore(db, { ...entry, deletion_version: nonce() }), /changed/);
    await assert.rejects(rpc(db, "purge_blog_recycle_bin"), /permission denied/);
    await assert.rejects(db.query("delete from site_blog_posts"), /permission denied/);
    await db.exec("set role anon");
    for (const [fn, args] of [
      ["list_blog_recycle_bin", []], ["restore_recycled_blog_post", [entry.id, entry.deletion_version, nonce()]],
      ["trash_blog_post", [state.draft_id, state.version, state.live.updated_at, nonce()]],
      ["shred_recycled_blog_post", [entry.id, entry.deletion_version, entry.deletion_version, nonce()]],
    ]) await assert.rejects(rpc(db, fn, args), /permission denied/);
    await db.exec("set role authenticated");
    const request = nonce();
    const receipt = await shred(db, entry, entry.deletion_version, request);
    assert.deepEqual(await shred(db, entry, entry.deletion_version, request), receipt);
    await assert.rejects(restore(db, entry), /expired|shredded/);
    await assert.rejects(save(db, { ...state, version: null, base_public_version: null }, state.snapshot), /deleted/);
    await db.exec("reset role");
    assert.equal((await db.query("select count(*)::int as n from site_blog_recycle_bin")).rows[0].n, 0);
    const tomb = (await db.query("select to_jsonb(t) as row from site_blog_deleted_identities t")).rows[0].row;
    assert.ok(!JSON.stringify(tomb).includes(state.snapshot.title));
    assert.ok(!JSON.stringify(tomb).includes(state.snapshot.body_markdown));
  } finally { await db.close(); }
});

test("batch purge changes only elapsed identities and leaves no shredded payload behind", async () => {
  const db = await database({ taxonomy: true, recycle: true });
  try {
    const entries = [];
    for (let i = 0; i < 3; i++) {
      const state = await save(db, await rpc(db, "load_blog_draft"), snapshot({ ...metadata, title: `Purge fixture ${i}` }));
      entries.push(await trash(db, state));
    }
    await db.exec("reset role");
    for (const entry of entries.slice(0, 2)) await db.query(
      "update site_blog_deleted_identities set deleted_at=now()-interval '720 hours',expires_at=now() where id=$1", [entry.id]);
    assert.equal(await rpc(db, "purge_blog_recycle_bin"), 2);
    assert.equal((await db.query("select count(*)::int as n from site_blog_recycle_bin")).rows[0].n, 1);
    assert.equal((await db.query("select count(*)::int as n from site_blog_recycle_bin b join site_blog_deleted_identities t using(id) where t.state='shredded'")).rows[0].n, 0);
    await db.exec("set role authenticated");
    assert.equal((await rpc(db, "list_blog_recycle_bin"))[0].id, entries[2].id);
    await restore(db, entries[2]);
  } finally { await db.close(); }
});

test("stale deletion and request reuse conflict; private legacy delete retains its history", async () => {
  const db = await database({ taxonomy: true, recycle: true });
  try {
    let state = await save(db, await rpc(db, "load_blog_draft"), snapshot({ ...metadata }));
    const stale = state;
    state = await save(db, state, snapshot({ ...metadata, title: "Newer edit" }));
    await assert.rejects(trash(db, stale), /changed/);
    await rpc(db, "delete_blog_draft", [state.draft_id, state.version]);
    const entry = (await rpc(db, "list_blog_recycle_bin"))[0];
    await restore(db, entry);
    state = await rpc(db, "load_blog_draft", [entry.id]);
    const request = nonce();
    const second = await trash(db, state, request);
    assert.notEqual(second.deletion_version, entry.deletion_version);
    await assert.rejects(restore(db, entry), /changed/);
    await assert.rejects(trash(db, { ...state, version: nonce() }, request), /payload conflict/);
  } finally { await db.close(); }
});

test("ordinary content backups cannot resurrect trash/shredded posts or undo a private restore", async () => {
  const db = await database({ backups: true, taxonomy: true, recycle: true });
  try {
    const state = await article(db);
    const backup = await rpc(db, "export_site_content");
    const entry = await trash(db, state);
    let result = await rpc(db, "restore_site_content", [backup]);
    assert.ok(result.protected_blog_rows > 0);
    assert.equal((await rpc(db, "list_blog_editor_entries")).length, 0);
    assert.equal((await rpc(db, "list_blog_recycle_bin")).length, 1);
    await restore(db, entry);
    result = await rpc(db, "restore_site_content", [backup]);
    assert.ok(result.protected_blog_rows > 0);
    const restored = await rpc(db, "load_blog_draft", [state.draft_id]);
    assert.equal(restored.live, null);
    assert.equal(restored.snapshot.published_at, null);
    const second = await trash(db, restored);
    await shred(db, second);
    await rpc(db, "restore_site_content", [backup]);
    assert.equal((await rpc(db, "list_blog_editor_entries")).length, 0);
    await assert.rejects(rpc(db, "load_blog_draft", [state.draft_id]), /not found/);
  } finally { await db.close(); }
});

test("a replacement at the old slug is a separate identity and cannot be overwritten or shredded by restoring the old post", async () => {
  const db = await database({ taxonomy: true, recycle: true });
  try {
    const old = await article(db);
    const entry = await trash(db, old);
    const replacement = await article(db);
    assert.notEqual(replacement.draft_id, old.draft_id);
    await restore(db, entry);
    const restored = await rpc(db, "load_blog_draft", [old.draft_id]);
    await assert.rejects(publish(db, restored), /slug reserved/);
    await shred(db, await trash(db, restored));
    const live = (await db.query("select id from site_blog_public_posts")).rows;
    assert.deepEqual(live, [{ id: replacement.draft_id }]);
  } finally { await db.close(); }
});
