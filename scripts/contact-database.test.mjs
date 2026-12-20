import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { PGlite } from "@electric-sql/pglite";

const hash = (value) => createHash("sha256").update(String(value)).digest("hex");
const args = (visitor, submission, overrides = {}) => ({
  visitor: hash(`today:${visitor}`), previousVisitor: hash(`yesterday:${visitor}`),
  submission: hash(`today:${visitor}:${submission}`), previousSubmission: hash(`yesterday:${visitor}:${submission}`),
  token: hash(`token:${visitor}:${submission}`), name: "Synthetic visitor", email: null, message: `Synthetic message ${submission}`,
  ...overrides,
});
const submit = async (db, input) => (await db.query(
  "select public.submit_contact_message($1,$2,$3,$4,$5,$6,$7,$8) as result",
  [input.visitor, input.previousVisitor, input.submission, input.previousSubmission,
    input.token, input.name, input.email, input.message],
)).rows[0].result;
const counts = async (db) => (await db.query(`select
  (select count(*)::int from public.messages) as messages,
  (select count(*)::int from public.contact_rate_limits) as attempts`)).rows[0];

async function database(t) {
  const db = new PGlite();
  t.after(() => db.close());
  await db.exec(`create role anon; create role authenticated; create role service_role;
    create table public.messages(
      id bigint generated always as identity primary key,
      name text not null, email text, message text not null
    );
    grant insert on public.messages to anon, authenticated, service_role;`);
  for (const name of ["20261021030000_protect_contact_messages.sql", "20261211010000_atomic_contact_submission.sql"]) {
    await db.exec(await readFile(new URL(`../supabase/migrations/${name}`, import.meta.url), "utf8"));
  }
  return db;
}

test("queued concurrent visitor submissions cannot exceed three stored messages or attempts", async (t) => {
  const db = await database(t);
  const results = await Promise.all(Array.from({ length: 20 }, (_, i) => submit(db, args("one", i))));
  assert.equal(results.filter((result) => result.ok).length, 3);
  assert.equal(results.filter((result) => result.reason === "rate_limited").length, 17);
  assert.deepEqual(await counts(db), { messages: 3, attempts: 3 });
});

test("queued cross-visitor submissions share one global quota of forty", async (t) => {
  const db = await database(t);
  const results = await Promise.all(Array.from({ length: 55 }, (_, i) => submit(db, args(i, 0))));
  assert.equal(results.filter((result) => result.ok).length, 40);
  assert.equal(results.filter((result) => result.reason === "rate_limited").length, 15);
  assert.deepEqual(await counts(db), { messages: 40, attempts: 40 });
});

test("replays and same-content retries with fresh tokens are idempotent before quota checks", async (t) => {
  const db = await database(t);
  const first = args("one", "first");
  const results = await Promise.all(Array.from({ length: 12 }, (_, i) =>
    submit(db, { ...first, token: hash(`fresh-token-${i}`) })));
  assert.equal(results.filter((result) => !result.duplicate).length, 1);
  assert.equal(results.filter((result) => result.duplicate).length, 11);
  await submit(db, args("one", "second"));
  await submit(db, args("one", "third"));
  assert.deepEqual(await submit(db, first), { ok: true, duplicate: true });
  assert.deepEqual(await submit(db, { ...args("other", "different"), token: hash("fresh-token-0") }),
    { ok: false, reason: "verification_reused" });
  assert.deepEqual(await counts(db), { messages: 3, attempts: 3 });
});

test("previous-day visitor and submission hashes preserve quotas and deduplication at midnight", async (t) => {
  const db = await database(t);
  const today = args("one", "first");
  await submit(db, { ...today, visitor: today.previousVisitor, submission: today.previousSubmission });
  assert.deepEqual(await submit(db, { ...today, token: hash("new-token") }), { ok: true, duplicate: true });
  for (const submission of ["second", "third"]) {
    const input = args("one", submission);
    await submit(db, { ...input, visitor: input.previousVisitor });
  }
  assert.deepEqual(await submit(db, args("one", "fourth")), { ok: false, reason: "rate_limited" });
  assert.deepEqual(await counts(db), { messages: 3, attempts: 3 });
});

test("expired windows release quotas and hashes older than 24h are pruned", async (t) => {
  const db = await database(t);
  for (const label of ["first", "second", "third"]) await submit(db, args("one", label));
  await db.exec("update contact_rate_limits set created_at=clock_timestamp()-interval '11 minutes'");
  assert.deepEqual(await submit(db, args("one", "fourth")), { ok: true, duplicate: false });
  await db.exec(`insert into contact_rate_limits(visitor_hash,created_at)
    select '${hash("old")}',clock_timestamp()-interval '61 minutes' from generate_series(1,40);
    insert into contact_rate_limits(visitor_hash,created_at) values
    ('${hash("expired")}',clock_timestamp()-interval '25 hours');`);
  assert.deepEqual(await submit(db, args("different", "fresh")), { ok: true, duplicate: false });
  assert.equal((await db.query("select count(*)::int as n from contact_rate_limits where created_at < clock_timestamp()-interval '24 hours'")).rows[0].n, 0);
});

test("recording, storage and cleanup failures roll back the entire contact transaction", async (t) => {
  const db = await database(t);
  await db.exec(`create function public.reject_contact_write() returns trigger language plpgsql as $$
    begin raise exception 'synthetic write failure'; end; $$;`);
  for (const [table, operation] of [["contact_rate_limits", "INSERT"], ["messages", "INSERT"], ["contact_rate_limits", "DELETE"]]) {
    await db.exec(`insert into contact_rate_limits(visitor_hash,created_at) values
      ('${hash("expired")}',clock_timestamp()-interval '25 hours');
      create trigger reject_write before ${operation} on public.${table}
      for each row execute function public.reject_contact_write();`);
    const before = await counts(db);
    await assert.rejects(submit(db, args("one", operation + table)), /synthetic write failure/);
    assert.deepEqual(await counts(db), before, "failed writes must not consume quotas, store messages or partially prune");
    await db.exec(`drop trigger reject_write on public.${table}; delete from contact_rate_limits;`);
  }
  assert.deepEqual(await submit(db, args("one", "recovered")), { ok: true, duplicate: false });
  assert.deepEqual(await counts(db), { messages: 1, attempts: 1 });
});

test("only service RPC execution can write contact records, not public or direct service inserts", async (t) => {
  const db = await database(t);
  for (const role of ["anon", "authenticated"]) {
    await db.exec(`set role ${role}`);
    await assert.rejects(submit(db, args(role, "blocked")), /permission denied/);
    await assert.rejects(db.exec("insert into messages(name,message) values('Synthetic','Blocked')"), /permission denied/);
    await db.exec("reset role");
  }
  await db.exec("set role service_role");
  await assert.rejects(db.exec("insert into messages(name,message) values('Synthetic','Blocked')"), /permission denied/);
  await assert.rejects(db.exec(`insert into contact_rate_limits(visitor_hash) values('${hash("blocked")}')`), /permission denied/);
  assert.deepEqual(await submit(db, args("service", "allowed")), { ok: true, duplicate: false });
  await db.exec("reset role");
  assert.deepEqual(await counts(db), { messages: 1, attempts: 1 });
  await db.exec("begin");
  await submit(db, args("service", "lock"));
  const locks = await db.query("select count(*)::int as n from pg_locks where locktype='advisory' and granted");
  assert.equal(locks.rows[0].n, 1, "the quota transaction holds a database advisory lock");
  await db.exec("rollback");
});

test("malformed hashes or data fail without consuming quotas or writing an inbox record", async (t) => {
  const db = await database(t);
  for (const override of [
    { visitor: null }, { visitor: "raw-ip" }, { previousVisitor: "" },
    { submission: null }, { previousSubmission: "invalid" }, { token: null },
    { name: "" }, { message: "x".repeat(2001) }, { email: "x".repeat(321) },
  ]) await assert.rejects(submit(db, args("one", "invalid", override)), /Invalid contact submission/);
  assert.deepEqual(await counts(db), { messages: 0, attempts: 0 });
});
