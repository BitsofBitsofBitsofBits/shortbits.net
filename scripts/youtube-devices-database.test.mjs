import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { PGlite } from "@electric-sql/pglite";

const migrations = await Promise.all([
  "migrations/20261026050000_youtube_presence.sql",
  "migrations/20261026060000_youtube_session_continuity.sql",
  "migrations/20261026080000_youtube_channel_artwork.sql",
  "migrations/20261220235707_stage_site_editor_allowlist.sql",
  "prepared-migrations/20261221020000_admin_youtube_devices.sql",
].map(path => readFile(new URL(`../supabase/${path}`, import.meta.url), "utf8")));
const owner = "00000000-0000-4000-8000-000000000001";
const editor = "00000000-0000-4000-8000-000000000002";
const outsider = "00000000-0000-4000-8000-000000000003";
const item = { videoId: "abcdefghijk", title: "Fixture video", channel: "Fixture channel", isPlaying: true, progressMs: 1000, durationMs: 180000 };

async function setup() {
  const db = new PGlite();
  await db.exec(`
    create role anon; create role authenticated; create role service_role;
    create schema auth;
    create table auth.users(id uuid primary key, deleted_at timestamptz, banned_until timestamptz);
    create function auth.uid() returns uuid language sql as
      $$ select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid $$;
    grant usage on schema auth, public to anon, authenticated, service_role;
  `);
  for (const migration of migrations) await db.exec(migration);
  await db.query("insert into auth.users(id) values ($1), ($2), ($3)", [owner, editor, outsider]);
  await db.query("insert into site_editor_private.editors(user_id, access_level) values ($1, 'owner'), ($2, 'editor')", [owner, editor]);
  return db;
}
async function login(db, id = owner, role = "authenticated") {
  await db.exec(`reset role; set role ${role}`);
  await db.query("select set_config('request.jwt.claim.sub', $1, false)", [id]);
}
async function rpc(db, name, args = [], params = "") {
  return (await db.query(`select public.${name}(${params}) as result`, args)).rows[0].result;
}

test("YouTube Admin RPCs require an active allowlisted owner, not just a signed-in editor", async () => {
  const db = await setup();
  try {
    for (const [role, id] of [["anon", owner], ["authenticated", outsider], ["authenticated", editor]]) {
      await login(db, id, role);
      await assert.rejects(db.exec("select * from list_youtube_presence_devices_admin()"), /permission denied|Authorized site owner required/);
      await assert.rejects(rpc(db, "create_youtube_presence_device_admin", ["Blocked"], "$1"), /permission denied|Authorized site owner required/);
      await assert.rejects(rpc(db, "revoke_youtube_presence_device_admin", [owner], "$1"), /permission denied|Authorized site owner required/);
      await assert.rejects(db.exec("select * from youtube_presence_devices"), /permission denied/);
    }
    for (const change of [
      "update site_editor_private.editors set enabled = false",
      "update auth.users set deleted_at = now()",
      "update auth.users set banned_until = now() + interval '1 day'",
    ]) {
      await db.exec("reset role; update site_editor_private.editors set enabled = true; update auth.users set deleted_at = null, banned_until = null");
      await db.exec(change);
      await login(db);
      await assert.rejects(rpc(db, "create_youtube_presence_device_admin", ["Blocked"], "$1"), /Authorized site owner required/);
    }
    await db.exec("reset role");
    assert.equal((await db.query("select count(*)::int as count from youtube_presence_devices")).rows[0].count, 0);
  } finally { await db.close(); }
});

test("owner creation returns a token once; metadata refetch has no raw token or hash", async () => {
  const db = await setup();
  try {
    await login(db);
    for (const name of [null, " ", "x".repeat(81), "bad\nname"]) {
      await assert.rejects(rpc(db, "create_youtube_presence_device_admin", [name], "$1"), /Device name must contain/);
    }
    const device = await rpc(db, "create_youtube_presence_device_admin", ["  Desktop  "], "$1");
    assert.equal(/^sbyt_[a-f0-9]{64}$/.test(device.token), true);
    const rows = (await db.query("select * from list_youtube_presence_devices_admin()")).rows;
    assert.deepEqual(Object.keys(rows[0]).sort(), ["created_at", "id", "last_seen_at", "name"]);
    assert.equal(rows[0].name, "Desktop"); assert.equal(rows[0].id, device.id);
    assert.equal(JSON.stringify(rows).includes(device.token), false);
    await assert.rejects(rpc(db, "create_youtube_presence_device", ["Direct"], "$1"), /permission denied/);
    await db.exec("reset role");
    const stored = (await db.query("select * from youtube_presence_devices")).rows[0];
    assert.equal(Object.keys(stored).includes("token"), false);
    assert.equal(stored.token_hash === device.token, false);
    await db.exec("set role service_role");
    assert.equal(typeof (await rpc(db, "create_youtube_presence_device", ["Trusted SQL"], "$1")).id, "string");
  } finally { await db.close(); }
});

test("exact-device revoke preserves other playback, clears its own report/session, and prevents later reports", async () => {
  const db = await setup();
  try {
    await login(db);
    const first = await rpc(db, "create_youtube_presence_device_admin", ["Same name"], "$1");
    const second = await rpc(db, "create_youtube_presence_device_admin", ["Same name"], "$1");
    await db.exec("reset role");
    const hashes = (await db.query("select id, token_hash from youtube_presence_devices")).rows;
    const hash = id => hashes.find(row => row.id === id).token_hash;
    await db.exec("set role service_role");
    await rpc(db, "report_youtube_presence", [hash(second.id), item], "$1, $2");
    await login(db);
    await rpc(db, "revoke_youtube_presence_device_admin", [first.id], "$1");
    assert.equal((await rpc(db, "read_youtube_presence")).item.title, item.title);
    await db.exec("reset role");
    assert.equal((await db.query("select count(*)::int as count from media_sessions where provider = 'youtube'")).rows[0].count, 1);
    await db.exec("update youtube_presence set expires_at = now() - interval '1 second'");
    await login(db);
    assert.deepEqual(await rpc(db, "read_youtube_presence"), { item: null });
    const receipt = await rpc(db, "revoke_youtube_presence_device_admin", [second.id], "$1");
    assert.equal(receipt.id, second.id); assert.equal(receipt.revoked, true);
    assert.equal((await rpc(db, "revoke_youtube_presence_device_admin", [second.id], "$1")).already_revoked, true);
    await db.exec("reset role");
    assert.equal((await db.query("select count(*)::int as count from youtube_presence")).rows[0].count, 0);
    assert.equal((await db.query("select count(*)::int as count from media_sessions where provider = 'youtube'")).rows[0].count, 0);
    await db.exec("set role service_role");
    assert.deepEqual(await rpc(db, "report_youtube_presence", [hash(second.id), item], "$1, $2"), { error: "invalid_token" });
  } finally { await db.close(); }
});

test("reporting and owner revocation acquire the same transaction-scoped serialization lock", async () => {
  const db = await setup();
  try {
    await login(db);
    const device = await rpc(db, "create_youtube_presence_device_admin", ["Concurrent fixture"], "$1");
    await db.exec("reset role");
    const hash = (await db.query("select token_hash from youtube_presence_devices where id = $1", [device.id])).rows[0].token_hash;
    const locks = () => db.query("select classid, objid, objsubid from pg_locks where locktype = 'advisory' and granted and pid = pg_backend_pid()");
    await db.exec("begin; set role service_role");
    await rpc(db, "report_youtube_presence", [hash, item], "$1, $2");
    const reportLocks = (await locks()).rows;
    assert.equal(reportLocks.length, 1);
    await db.exec("commit");
    assert.equal((await locks()).rows.length, 0, "The report releases its lock on commit");
    await login(db);
    await db.exec("begin");
    await rpc(db, "revoke_youtube_presence_device_admin", [device.id], "$1");
    assert.deepEqual((await locks()).rows, reportLocks);
    await db.exec("commit");
    assert.equal((await locks()).rows.length, 0, "Revocation releases its lock on commit");
    assert.deepEqual(await rpc(db, "read_youtube_presence"), { item: null });
  } finally { await db.close(); }
});
