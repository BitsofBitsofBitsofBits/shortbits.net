import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID, createHash } from "node:crypto";
import { readFile, readdir } from "node:fs/promises";
import { PGlite } from "@electric-sql/pglite";
import { rpc, save, publish, snapshot, nonce, future } from "./blog-drafts-db-helper.mjs";

const staging = "20261211020000_stage_site_editor_allowlist.sql";
const enforcement = "20261211021000_enforce_site_editor_allowlist.sql";
const directory = new URL("../supabase/migrations/", import.meta.url);
const preparedDirectory = new URL("../supabase/prepared-migrations/", import.meta.url);
const migrate = async (db, name) => db.exec(await readFile(new URL(name,
  name === staging || name === enforcement ? preparedDirectory : directory), "utf8"));
const denied = /permission denied|Authorized site editor required|row-level security/;
const hash = (value) => createHash("sha256").update(value).digest("hex");

async function as(db, role, id = null, claims = {}) {
  await db.exec("reset role");
  await db.query("select set_config('request.jwt.claim.sub',$1,false), set_config('request.jwt.claims',$2,false)",
    [id ?? "", JSON.stringify({ sub: id, role, ...claims })]);
  await db.exec(`set role ${role}`);
}

async function database(t, activate = true) {
  const db = new PGlite();
  t.after(() => db.close());
  await db.exec(`
    create role anon; create role authenticated; create role service_role bypassrls;
    create schema auth;
    create table auth.users(id uuid primary key, deleted_at timestamptz, banned_until timestamptz);
    create function auth.uid() returns uuid language sql stable as $$
      select nullif(current_setting('request.jwt.claim.sub',true),'')::uuid
    $$;
    grant usage on schema public, auth to anon, authenticated, service_role;
    alter default privileges in schema public grant all on tables to anon, authenticated, service_role;
    alter default privileges in schema public grant all on sequences to anon, authenticated, service_role;
    alter default privileges in schema public grant execute on functions to service_role;
    create schema storage;
    create table storage.buckets(id text primary key,name text,public boolean,file_size_limit bigint,allowed_mime_types text[]);
    create table storage.objects(id uuid primary key default gen_random_uuid(),bucket_id text,name text);
    alter table storage.objects enable row level security;
    grant usage on schema storage to anon, authenticated, service_role;
    grant all on storage.objects to anon, authenticated, service_role;
    create table public.messages(id bigint generated always as identity primary key,
      name text not null,email text,message text not null,is_read boolean not null default false);
    alter table public.messages enable row level security;
    create policy legacy_inbox on public.messages for all to public using(true) with check(true);
  `);
  for (const name of (await readdir(directory)).filter(name => name.endsWith(".sql")).sort()) {
    if (name >= staging) break;
    await migrate(db, name);
  }
  const ids = { owner: randomUUID(), editor: randomUUID(), outsider: randomUUID(), replacement: randomUUID() };
  for (const id of Object.values(ids)) await db.query("insert into auth.users(id) values($1)", [id]);
  await migrate(db, staging);
  const originalPolicies = (await db.query(`select schemaname,tablename,policyname,roles,cmd,qual,with_check,permissive
    from pg_policies where schemaname in ('public','storage') order by schemaname,tablename,policyname`)).rows;
  const originalFunctions = (await db.query(`select oid::regprocedure::text as name,proacl::text,prosecdef,prosrc
    from pg_proc where pronamespace='public'::regnamespace
      and proname not in ('blog_editor_authorize','export_site_content')
    order by oid::regprocedure::text`)).rows;
  if (activate) {
    await db.query("insert into site_editor_private.editors(user_id,access_level) values($1,'owner'),($2,'editor')",
      [ids.owner, ids.editor]);
    await migrate(db, enforcement);
  }
  return { db, ids, originalPolicies, originalFunctions };
}

async function article(db, overrides = {}) {
  return publish(db, await save(db, await rpc(db, "load_blog_draft"), snapshot(overrides)));
}
const trash = (db, state) => rpc(db, "trash_blog_post",
  [state.draft_id, state.version, state.live?.updated_at ?? null, nonce()]);
const count = async (db, table) => (await db.query(`select count(*)::int as n from ${table}`)).rows[0].n;

test("owner authorization migrations remain outside the normal db push inventory", async () => {
  const automatic = await readdir(directory);
  const prepared = await readdir(preparedDirectory);
  for (const name of [staging, enforcement]) {
    assert.ok(!automatic.includes(name), `${name} must require explicit operator promotion`);
    assert.ok(prepared.includes(name));
  }
});

test("staging changes no existing authorization; enforcement rolls back without valid explicit owners", async (t) => {
  const { db, ids } = await database(t, false);
  await as(db, "authenticated", ids.outsider);
  assert.ok((await rpc(db, "load_blog_draft")).draft_id, "preparation must not activate restrictions");
  assert.equal(await rpc(db, "is_site_editor"), false);
  await db.exec("reset role");
  for (const seed of ["empty", "editor", "disabled", "banned", "deleted", "invalid-editor"]) {
    await db.exec("delete from site_editor_private.editors; update auth.users set deleted_at=null,banned_until=null");
    if (seed !== "empty") {
      await db.query("insert into site_editor_private.editors(user_id,access_level,enabled) values($1,$2,$3)",
        [ids.owner, seed === "editor" ? "editor" : "owner", seed !== "disabled"]);
    }
    if (seed === "banned") await db.query("update auth.users set banned_until=now()+interval '1 day' where id=$1", [ids.owner]);
    if (seed === "deleted") await db.query("update auth.users set deleted_at=now() where id=$1", [ids.owner]);
    if (seed === "invalid-editor") {
      await db.query("insert into site_editor_private.editors(user_id,access_level) values($1,'editor')", [ids.editor]);
      await db.query("update auth.users set deleted_at=now() where id=$1", [ids.editor]);
    }
    await assert.rejects(migrate(db, enforcement), /requires privately verified/);
    await db.exec("rollback");
    assert.equal((await db.query("select to_regprocedure('site_editor_private.require_active_owner()') as f")).rows[0].f, null);
    await as(db, "authenticated", ids.outsider);
    assert.ok((await rpc(db, "load_blog_draft")).draft_id, "failed activation must preserve old RPC guard");
    await db.exec("reset role");
  }
  await assert.rejects(db.query("insert into site_editor_private.editors(user_id,access_level) values($1,'owner')",
    [randomUUID()]), /foreign key/);
});

test("owner/editor authoring, history, schedules, recycle and exact backup restoration remain usable", async (t) => {
  const { db, ids } = await database(t);
  for (const name of ["owner", "editor"]) {
    await as(db, "authenticated", ids[name]);
    assert.equal(await rpc(db, "is_site_editor"), true);
    let state = await article(db, { slug: `synthetic-${name}`, tags: [], series: null, series_order: null });
    const id = state.draft_id;
    assert.ok((await rpc(db, "list_blog_editor_entries")).length);
    assert.ok(await rpc(db, "list_blog_taxonomy"));
    state = await save(db, state, { ...state.snapshot, title: "Synthetic checkpoint" }, nonce(), true);
    const history = await rpc(db, "list_blog_draft_history", [id]);
    assert.ok(history.length);
    assert.ok(await rpc(db, "get_blog_draft_revision", [id, history[0].id]));
    state = await rpc(db, "restore_blog_draft_revision", [id, history[0].id, state.version, nonce()]);
    state = await save(db, state, { ...state.snapshot, published_at: await future(db) });
    state = await publish(db, state);
    state = await rpc(db, "cancel_blog_draft_schedule", [id, state.version, nonce()]);
    state = await rpc(db, "unpublish_blog_draft", [id, state.version, nonce()]);
    state = await publish(db, state);
    const backup = await rpc(db, "export_site_content");
    assert.ok(!("editors" in backup.tables));
    assert.ok(!("messages" in backup.tables));
    assert.ok(await rpc(db, "restore_site_content", [backup]));
    state = await rpc(db, "load_blog_draft", [id]);
    let receipt = await trash(db, state);
    assert.ok((await rpc(db, "list_blog_recycle_bin")).length);
    await rpc(db, "restore_recycled_blog_post", [id, receipt.deletion_version, nonce()]);
    state = await rpc(db, "load_blog_draft", [id]);
    receipt = await trash(db, state);
    await rpc(db, "shred_recycled_blog_post", [id, receipt.deletion_version, receipt.deletion_version, nonce()]);
    assert.equal((await rpc(db, "list_blog_recycle_bin")).length, 0);
    await db.query("insert into storage.objects(bucket_id,name) values('blog-images',$1)", [`${name}.png`]);
    await db.query("update storage.objects set name=$1 where name=$2", [`${name}-edited.png`, `${name}.png`]);
    await db.query("delete from storage.objects where name=$1", [`${name}-edited.png`]);
    await assert.rejects(db.exec("insert into storage.objects(bucket_id,name) values('other-bucket','blocked.png')"), denied);
  }
});

test("unlisted/stale/anon editorial denial and existing service/helper role separation", async (t) => {
  const { db, ids } = await database(t);
  await as(db, "authenticated", ids.owner);
  const state = await article(db, { slug: "private-fixture", tags: [], series: null, series_order: null });
  const backup = await rpc(db, "export_site_content");
  const calls = [
    ["load_blog_draft", [state.draft_id]], ["list_blog_editor_entries"], ["list_blog_taxonomy"],
    ["save_blog_draft", [state.draft_id, state.version, state.base_public_version, state.snapshot, nonce(), false]],
    ["publish_blog_draft", [state.draft_id, state.version, nonce(), state.live.updated_at, false]],
    ["list_blog_draft_history", [state.draft_id]], ["get_blog_draft_revision", [state.draft_id, nonce()]],
    ["restore_blog_draft_revision", [state.draft_id, nonce(), state.version, nonce()]],
    ["cancel_blog_draft_schedule", [state.draft_id, state.version, nonce()]],
    ["unpublish_blog_draft", [state.draft_id, state.version, nonce()]],
    ["delete_blog_draft", [state.draft_id, state.version]],
    ["trash_blog_post", [state.draft_id, state.version, state.live.updated_at, nonce()]],
    ["list_blog_recycle_bin"], ["restore_recycled_blog_post", [state.draft_id, nonce(), nonce()]],
    ["shred_recycled_blog_post", [state.draft_id, nonce(), nonce(), state.draft_id]],
    ["export_site_content"], ["restore_site_content", [backup]],
    ["blog_effective_post", [state.draft_id]], ["blog_draft_state", [state.draft_id]],
    ["blog_editor_lock"], ["blog_restore_active_site_content", [backup]],
    ["blog_publish_content_draft", [state.draft_id, state.version, nonce(), state.live.updated_at, false]],
  ];
  for (const [role, id] of [
    ["authenticated", ids.outsider], ["authenticated", null],
    ["anon", ids.owner], ["service_role", ids.owner],
  ]) {
    await as(db, role, id, { is_editor: true, is_owner: true, app_metadata: { role: "owner" } });
    for (const [name, args] of role === "service_role" ? calls.slice(0, 17) : calls) {
      await assert.rejects(rpc(db, name, args), denied, `${role}: ${name}`);
    }
    for (const table of ["site_blog_recycle_bin", "site_blog_deleted_identities", "site_editor_private.editors"]) {
      // Service has its existing BYPASSRLS/default table grants, except the private allowlist.
      if (role !== "service_role" || table.includes("private")) await assert.rejects(count(db, table), denied);
    }
    if (role !== "service_role") await assert.rejects(rpc(db, "purge_blog_recycle_bin"), denied);
  }
  await as(db, "authenticated", ids.editor);
  assert.equal(await rpc(db, "is_site_editor"), true);
  const claimsBeforeRevocation = (await db.query("select current_setting('request.jwt.claims') as jwt")).rows[0].jwt;
  await db.exec("reset role");
  await db.query("update site_editor_private.editors set enabled=false where user_id=$1", [ids.editor]);
  await db.exec("set role authenticated");
  assert.equal((await db.query("select current_setting('request.jwt.claims') as jwt")).rows[0].jwt, claimsBeforeRevocation);
  assert.equal(await rpc(db, "is_site_editor"), false, "an existing JWT does not preserve revoked editorial rights");
  assert.equal(await count(db, "site_blog_drafts"), 0);
  for (const [name, args] of calls.slice(0, 17)) await assert.rejects(rpc(db, name, args), denied);
  for (const condition of ["deleted_at=now()", "banned_until=now()+interval '1 day'"]) {
    await db.exec("reset role");
    await db.query("update auth.users set deleted_at=null,banned_until=null where id=$1", [ids.owner]);
    await db.query(`update auth.users set ${condition} where id=$1`, [ids.owner]);
    await as(db, "authenticated", ids.owner);
    assert.equal(await rpc(db, "is_site_editor"), false);
    await assert.rejects(rpc(db, "load_blog_draft"), denied);
  }
});

test("RLS separates public eligible rows from drafts/admin data, including inbox legacy PUBLIC policies", async (t) => {
  const { db, ids } = await database(t);
  await as(db, "authenticated", ids.owner);
  let live = await article(db, { slug: "public-fixture", tags: [], series: null, series_order: null });
  live = await save(db, live, { ...live.snapshot, title: "Not yet public", published_at: await future(db) });
  await publish(db, live);
  await article(db, { slug: "future-fixture", published_at: await future(db), tags: [], series: null, series_order: null });
  await save(db, await rpc(db, "load_blog_draft"), snapshot({ slug: "draft-fixture", tags: [], series: null, series_order: null }));
  await db.exec("reset role");
  await db.exec(`
    insert into messages(name,message) values('Synthetic visitor','Private inbox');
    insert into site_short_links(slug,destination_url) values('synthetic','https://example.test/allowed');
    insert into site_hardware_devices(machine,token_hash) values('Synthetic machine',repeat('a',64));
    insert into storage.objects(bucket_id,name) values('blog-images','public.png'),('other-bucket','private.png');
    delete from site_message_catalog;
    insert into site_message_catalog(position,profile,category,text,enabled)
      values(1,'standard','messages','Private message draft',false),
            (2,'standard','messages','Public message',true);
  `);
  for (const role of ["anon", "authenticated"]) {
    await as(db, role, ids.outsider);
    assert.equal(await rpc(db, "is_site_editor"), false);
    for (const table of ["site_blog_posts", "site_blog_public_posts"]) {
      assert.deepEqual((await db.query(`select slug from ${table}`)).rows, [{ slug: "public-fixture" }]);
    }
    if (role === "authenticated") {
      for (const table of ["site_blog_drafts", "site_blog_draft_history", "site_hardware_devices", "site_short_links", "messages"]) {
        assert.equal(await count(db, table), 0, table);
      }
      assert.equal(await count(db, "site_message_catalog"), 1);
      assert.equal(await count(db, "site_blog_approved_revisions"), 0, "future approved revisions stay private");
      assert.equal((await db.query("delete from messages returning id")).rows.length, 0);
      assert.equal((await db.query("update site_hardware_devices set machine='Stolen' returning id")).rows.length, 0);
      await assert.rejects(db.exec("delete from site_blog_posts"), denied);
      await assert.rejects(db.exec("insert into site_short_links(slug,destination_url) values('stolen','https://example.test/')"), denied);
      await assert.rejects(db.exec("insert into site_message_catalog(position,profile,category,text) values(3,'standard','messages','Stolen')"), denied);
    }
    await assert.rejects(db.exec("insert into storage.objects(bucket_id,name) values('blog-images','blocked.png')"), denied);
    assert.deepEqual((await db.query("select name from storage.objects")).rows, [{ name: "public.png" }]);
    assert.equal((await db.query("update storage.objects set name='blocked.png' returning id")).rows.length, 0);
    assert.equal((await db.query("delete from storage.objects returning id")).rows.length, 0);
    await assert.rejects(db.exec("insert into messages(name,message) values('Synthetic','Bypass')"), denied);
    assert.equal((await db.query("select destination_url from public.resolve_short_link($1)", ["synthetic"]))
      .rows[0].destination_url, "https://example.test/allowed");
    assert.equal(await rpc(db, "get_blog_post_views", ["draft-fixture"]), null);
    assert.equal(await rpc(db, "get_blog_post_views", ["future-fixture"]), null);
    assert.equal((await db.query("select title from site_blog_public_posts")).rows[0].title, "Synthetic article");
    await db.exec("insert into site_guestbook(name,message) values('Synthetic visitor','Public signing remains open')");
    assert.ok(await count(db, "site_guestbook"));
  }
  await as(db, "authenticated", ids.owner);
  assert.equal(await count(db, "messages"), 1);
  await db.exec("update messages set is_read=true; delete from messages");
  assert.equal(await count(db, "messages"), 0);
  assert.equal(await count(db, "site_blog_drafts"), 3);
  await db.exec("reset role");
  await db.exec("update site_blog_approved_revisions set published_at=now()-interval '1 second'");
  for (const role of ["anon", "authenticated"]) {
    await as(db, role, ids.outsider);
    assert.equal(await count(db, "site_blog_approved_revisions"), 1);
    assert.equal((await db.query("select title from site_blog_public_posts")).rows[0].title, "Not yet public");
  }
});

test("enforcement preserves existing policy predicates, helper bodies and service/public RPC ACLs", async (t) => {
  const { db, originalPolicies, originalFunctions } = await database(t);
  const policies = (await db.query(`select schemaname,tablename,policyname,roles,cmd,qual,with_check,permissive
    from pg_policies where schemaname in ('public','storage') order by schemaname,tablename,policyname`)).rows;
  const authenticatedOnly = (roles) => roles.length === 1 && roles[0] === "authenticated";
  for (const before of originalPolicies) {
    const after = policies.find(p => p.schemaname === before.schemaname &&
      p.tablename === before.tablename && p.policyname === before.policyname);
    assert.ok(after, `policy retained: ${before.tablename}.${before.policyname}`);
    assert.equal(after.permissive, before.permissive);
    if (authenticatedOnly(before.roles)) {
      for (const field of ["qual", "with_check"]) {
        if (after[field]) assert.match(after[field], /is_site_editor\(\)/);
        if (before[field] && before[field] !== "true") assert.ok(after[field].includes(before[field]),
          `original ${field} retained: ${before.tablename}.${before.policyname}`);
      }
    } else {
      assert.equal(after.qual, before.qual);
      assert.equal(after.with_check, before.with_check);
      assert.ok(before.roles.every(role => after.roles.includes(role)));
    }
  }
  const functions = (await db.query(`select oid::regprocedure::text as name,proacl::text,prosecdef,prosrc
    from pg_proc where pronamespace='public'::regnamespace
      and proname not in ('blog_editor_authorize','export_site_content')
    order by oid::regprocedure::text`)).rows;
  assert.deepEqual(functions, originalFunctions, "public/service RPCs and dependent helpers are not replaced or regranted");
});

test("allowlist is private, last-owner safeguards are atomic, and SQL/claim flags cannot impersonate API roles", async (t) => {
  const { db, ids } = await database(t);
  for (const role of ["anon", "authenticated", "service_role"]) {
    await as(db, role, ids.owner);
    await assert.rejects(db.exec("select * from site_editor_private.editors"), denied);
    await assert.rejects(db.query("insert into site_editor_private.editors(user_id,access_level) values($1,'owner')",
      [ids.outsider]), denied);
  }
  await db.exec("reset role");
  for (const sql of [
    "delete from site_editor_private.editors where access_level='owner'",
    "update site_editor_private.editors set enabled=false",
    "update site_editor_private.editors set access_level='editor'",
    "truncate site_editor_private.editors",
  ]) await assert.rejects(db.exec(sql), /last active allowlisted owner/);
  await assert.rejects(db.query("delete from auth.users where id=$1", [ids.owner]), /foreign key/);
  await db.query("insert into site_editor_private.editors(user_id,access_level) values($1,'owner')", [ids.replacement]);
  await db.query("delete from site_editor_private.editors where user_id=$1", [ids.owner]);
  await as(db, "authenticated", ids.owner);
  assert.equal(await rpc(db, "is_site_editor"), false);
  await as(db, "authenticated", ids.replacement);
  assert.equal(await rpc(db, "is_site_editor"), true);
  await db.exec("reset role");
  assert.equal(await rpc(db, "is_site_editor"), false, "trusted SQL has no implicit application editor identity");
  await db.query("select set_config('request.jwt.claims',$1,false)",
    [JSON.stringify({ sub: ids.replacement, role: "authenticated", is_editor: true })]);
  assert.equal(await rpc(db, "is_site_editor"), false, "JSON role/owner flags do not replace the database role");
});

test("service-only ingestion, quota boundaries and system purge retain their original contracts", async (t) => {
  const { db, ids } = await database(t);
  for (const role of ["anon", "authenticated"]) {
    await as(db, role, ids.owner);
    await assert.rejects(rpc(db, "submit_contact_message", Array(5).fill(hash("synthetic")).concat(["Synthetic", null, "Synthetic"])), denied);
    await assert.rejects(rpc(db, "publish_site_changelog", [{}]), denied);
    await assert.rejects(rpc(db, "hardware_agent_report", [hash("synthetic"), {}, null]), denied);
    await assert.rejects(rpc(db, "create_youtube_presence_device", ["Synthetic"]), denied);
    await assert.rejects(count(db, "contact_rate_limits"), denied);
  }
  await as(db, "service_role");
  for (let i = 0; i < 4; i++) {
    const result = await rpc(db, "submit_contact_message", [
      hash("visitor"), hash("previous visitor"), hash(`submission ${i}`), hash(`previous ${i}`),
      hash(`token ${i}`), "Synthetic visitor", null, `Synthetic message ${i}`,
    ]);
    assert.equal(result.ok, i < 3);
  }
  await assert.rejects(db.exec("insert into messages(name,message) values('Synthetic','Direct bypass')"), denied);
  await assert.rejects(db.exec(`insert into contact_rate_limits(visitor_hash) values('${hash("bypass")}')`), denied);
  assert.ok((await rpc(db, "create_youtube_presence_device", ["Synthetic"])).id);
  await db.exec("reset role");
  assert.equal(await rpc(db, "purge_blog_recycle_bin"), 0, "scheduled trusted SQL still works without an editor JWT");
});
