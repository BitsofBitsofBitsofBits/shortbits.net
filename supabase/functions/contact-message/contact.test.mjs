import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { stripTypeScriptTypes } from "node:module";
import vm from "node:vm";

const source = stripTypeScriptTypes(readFileSync(new URL("./index.ts", import.meta.url), "utf8"));
const message = { name: "<Visitor>", email: "visitor@example.com", message: "Hello <script>test</script>", turnstileToken: "fixture-token" };

function setup(options = {}) {
  const env = {
    SUPABASE_URL: "https://database.example",
    SUPABASE_SERVICE_ROLE_KEY: "test-service-key",
    TURNSTILE_SECRET_KEY: "fixture-secret",
    TURNSTILE_EXPECTED_HOSTNAMES: "www.shortbits.net,shortbits.net",
    TURNSTILE_EXPECTED_ACTION: "contact",
    RESEND_API_KEY: "test-resend-key",
    CONTACT_EMAIL_FROM: "shortbits.net <contact@shortbits.net>",
    CONTACT_EMAIL_TO: "owner@example.com",
    ...options.env,
  };
  const calls = [];
  const logs = [];
  let handler;
  const context = {
    Request, Response, FormData, TextEncoder, crypto, AbortSignal,
    ...(options.now === undefined ? {} : { Date: class extends Date { static now() { return options.now; } } }),
    Deno: { env: { get: (key) => env[key] }, serve: (callback) => { handler = callback; } },
    console: {
      error: (...args) => logs.push(args.join(" ")),
      info: (...args) => logs.push(args.join(" ")),
    },
    fetch: async (url, init = {}) => {
      const body = init.body && typeof init.body === "string" ? JSON.parse(init.body) : null;
      calls.push({ url, init, body });
      if (url.includes("siteverify")) {
        if (options.siteverifyError) throw options.siteverifyError;
        return options.siteverifyResponse?.()
          ?? Response.json({ success: options.verified !== false, hostname: "www.shortbits.net", action: "contact" });
      }
      if (url.endsWith("/rpc/submit_contact_message")) {
        if (options.rpcError) throw options.rpcError;
        if (options.rpcResponse) return options.rpcResponse();
        return Response.json(options.rateCount
          ? { ok: false, reason: "rate_limited" }
          : { ok: true, duplicate: false }, { status: options.insertStatus ?? 200 });
      }
      if (url === "https://api.resend.com/emails") {
        assert.ok(calls.some((call) => call.url.endsWith("/rpc/submit_contact_message")), "store before sending");
        assert.equal(init.headers.Authorization, "Bearer test-resend-key");
        assert.ok(init.signal instanceof AbortSignal);
        if (options.resendError) throw options.resendError;
        if (options.resendResponse) return options.resendResponse(body);
        return Response.json({ id: `email-${calls.length}` });
      }
      throw new Error(`Unexpected mocked URL: ${url}`);
    },
  };
  vm.runInNewContext(source, context);
  return {
    calls, logs,
    emails: () => calls.filter((call) => call.url === "https://api.resend.com/emails"),
    submit: (body = message, method = "POST", ip = "192.0.2.1") => handler(new Request("https://function.example", {
      method,
      headers: { "Content-Type": "application/json", origin: "https://www.shortbits.net", "cf-connecting-ip": ip },
      ...(method === "POST" ? { body: JSON.stringify(body) } : {}),
    })),
  };
}

test("stores before sending notification and a safe confirmation with correct reply addresses", async () => {
  const app = setup();
  const response = await app.submit();
  assert.equal(response.status, 200);
  assert.deepEqual((await response.json()).emailDelivery, { notification: "accepted", confirmation: "accepted" });
  const [notification, confirmation] = app.emails().map((call) => call.body);
  assert.equal(notification.from, "shortbits.net <contact@shortbits.net>");
  assert.deepEqual(notification.to, ["owner@example.com"]);
  assert.equal(notification.reply_to, message.email);
  assert.ok(notification.text.includes(message.message));
  assert.equal(notification.html, undefined);
  assert.deepEqual(confirmation.to, [message.email]);
  assert.equal(confirmation.reply_to, "owner@example.com");
  assert.ok(!confirmation.text.includes(message.name));
  assert.ok(!confirmation.text.includes(message.message));
});

test("email is optional: notify owner without sending a confirmation or setting reply-to", async () => {
  const app = setup();
  const result = await (await app.submit({ ...message, email: "" })).json();
  assert.equal(result.emailDelivery.confirmation, "not_requested");
  assert.equal(app.emails().length, 1);
  assert.equal(app.emails()[0].body.reply_to, undefined);
});

for (const key of ["RESEND_API_KEY", "CONTACT_EMAIL_FROM", "CONTACT_EMAIL_TO"]) {
  test(`missing ${key} does not lose the saved message and is reported explicitly`, async () => {
    const app = setup({ env: { [key]: undefined } });
    const response = await app.submit();
    assert.equal(response.status, 200);
    assert.deepEqual((await response.json()).emailDelivery, {
      notification: "not_configured", confirmation: "not_configured",
    });
    assert.equal(app.emails().length, 0);
    assert.ok(app.logs.some((entry) => entry.includes("not configured")));
  });
}

test("Resend rejection preserves stored message and reports both email failures", async () => {
  const app = setup({ resendResponse: () => new Response(null, { status: 429 }) });
  const response = await app.submit();
  assert.equal(response.status, 200);
  assert.deepEqual((await response.json()).emailDelivery, { notification: "failed", confirmation: "failed" });
  assert.ok(app.logs.some((entry) => entry.includes("HTTP 429")));
});

test("confirmation failure does not mask successful owner notification", async () => {
  const app = setup({
    resendResponse: (body) => body.to[0] === message.email
      ? new Response(null, { status: 422 })
      : Response.json({ id: "owner-email" }),
  });
  assert.deepEqual((await (await app.submit()).json()).emailDelivery, {
    notification: "accepted", confirmation: "failed",
  });
});

for (const resendError of [new Error("Network unavailable"), new DOMException("Timed out", "TimeoutError")]) {
  test(`email request failure is explicit without rejecting saved contact: ${resendError.name}`, async () => {
    const app = setup({ resendError });
    const response = await app.submit();
    assert.equal(response.status, 200);
    assert.equal((await response.json()).emailDelivery.notification, "failed");
    assert.ok(app.logs.some((entry) => entry.includes("request failed")));
  });
}

test("an invalid provider success response is not treated as accepted", async () => {
  const app = setup({ resendResponse: () => Response.json({}) });
  assert.equal((await (await app.submit()).json()).emailDelivery.notification, "failed");
});

test("failed storage never sends either email", async () => {
  const app = setup({ insertStatus: 503 });
  assert.equal((await app.submit()).status, 502);
  assert.equal(app.emails().length, 0);
});

for (const body of [
  { ...message, website: "spam.example" },
  { ...message, email: "invalid\r\nBcc: victim@example.com" },
  { ...message, name: "" },
  { ...message, message: "x".repeat(2001) },
  { ...message, message: "https://one.example https://two.example https://three.example https://four.example" },
]) {
  test(`spam/invalid submissions never store or email: ${JSON.stringify(body).slice(0, 90)}`, async () => {
    const app = setup();
    const response = await app.submit(body);
    assert.equal(response.status, body.website ? 200 : 400);
    assert.equal(app.calls.length, 0);
  });
}

test("rate-limited requests do not store or email", async () => {
  const app = setup({ rateCount: 40 });
  assert.equal((await app.submit()).status, 429);
  assert.ok(!app.calls.some((call) => call.url.endsWith("/messages")));
  assert.equal(app.calls.filter((call) => call.url.endsWith("/rpc/submit_contact_message")).length, 1);
  assert.equal(app.emails().length, 0);
});

test("failed Turnstile prevents storage and email", async () => {
  const app = setup({ env: { TURNSTILE_SECRET_KEY: "test-turnstile" }, verified: false });
  assert.equal((await app.submit({ ...message, turnstileToken: "test-token" })).status, 403);
  assert.equal(app.emails().length, 0);
  assert.ok(!app.calls.some((call) => call.url.endsWith("/rpc/submit_contact_message")));
});

for (const [code, status] of [
  ["invalid-input-secret", 503],
  ["missing-input-secret", 503],
  ["invalid-input-response", 403],
  ["timeout-or-duplicate", 403],
  ["internal-error", 503],
]) {
  test(`Siteverify rejection is diagnostic and fail-closed: ${code}`, async () => {
    const app = setup({
      env: { TURNSTILE_SECRET_KEY: "private-test-secret" },
      siteverifyResponse: () => Response.json({
        success: false, "error-codes": [code], secret: "never-log-this",
      }),
    });
    const response = await app.submit({ ...message, turnstileToken: "private-test-token" });
    assert.equal(response.status, status);
    assert.ok((await response.json()).error.includes(code));
    assert.ok(app.logs.some((entry) => entry.includes(`Siteverify rejected: ${code}`)));
    assert.ok(!app.logs.join(" ").match(/private-test-secret|private-test-token|never-log-this/));
    assert.equal(app.emails().length, 0);
    assert.ok(!app.calls.some((call) => call.url.endsWith("/rpc/submit_contact_message")));
  });
}

test("Siteverify sends the configured secret and token, and logs successful validation", async () => {
  const app = setup({ env: { TURNSTILE_SECRET_KEY: "private-test-secret" } });
  assert.equal((await app.submit({ ...message, turnstileToken: "private-test-token" })).status, 200);
  const request = app.calls.find((call) => call.url.includes("siteverify"));
  assert.equal(request.init.body.get("secret"), "private-test-secret");
  assert.equal(request.init.body.get("response"), "private-test-token");
  assert.ok(request.init.signal instanceof AbortSignal);
  assert.ok(app.logs.includes("Contact Siteverify accepted."));
});

test("missing tokens are diagnosed without calling Siteverify, storing, or emailing", async () => {
  const app = setup({ env: { TURNSTILE_SECRET_KEY: "private-test-secret" } });
  const response = await app.submit({ ...message, turnstileToken: "" });
  assert.equal(response.status, 403);
  assert.ok((await response.json()).error.includes("missing-input-response"));
  assert.equal(app.calls.length, 0);
});

for (const options of [
  { siteverifyResponse: () => new Response(null, { status: 502 }) },
  { siteverifyResponse: () => new Response("not JSON") },
  { siteverifyError: new DOMException("Timed out", "TimeoutError") },
]) {
  test("Siteverify outages fail closed with an explicit service error", async () => {
    const app = setup({ env: { TURNSTILE_SECRET_KEY: "private-test-secret" }, ...options });
    const response = await app.submit({ ...message, turnstileToken: "private-test-token" });
    assert.equal(response.status, 503);
    assert.ok((await response.json()).error.includes("siteverify-unavailable"));
    assert.ok(app.logs.some((entry) => entry.includes("Siteverify request failed")));
    assert.equal(app.emails().length, 0);
    assert.ok(!app.calls.some((call) => call.url.endsWith("/rpc/submit_contact_message")));
  });
}

test("unexpected Siteverify diagnostics cannot leak provider response fields", async () => {
  const app = setup({
    env: { TURNSTILE_SECRET_KEY: "private-test-secret" },
    siteverifyResponse: () => Response.json({
      success: false, "error-codes": ["private-test-token", { unexpected: true }],
    }),
  });
  const response = await app.submit({ ...message, turnstileToken: "private-test-token" });
  assert.ok((await response.json()).error.includes("unknown-error"));
  assert.ok(!app.logs.join(" ").includes("private-test-token"));
});

test("preflight and unsupported methods never send email", async () => {
  const app = setup();
  const preflight = await app.submit(null, "OPTIONS");
  assert.equal(preflight.status, 204);
  assert.equal(preflight.headers.get("Access-Control-Allow-Origin"), "https://www.shortbits.net");
  assert.equal((await app.submit(null, "GET")).status, 405);
  assert.equal(app.calls.length, 0);
});

for (const env of [
  { TURNSTILE_SECRET_KEY: undefined }, { TURNSTILE_SECRET_KEY: "   " },
  { TURNSTILE_SECRET_KEY: "1x0000000000000000000000000000000AA" },
  { TURNSTILE_SECRET_KEY: "2x0000000000000000000000000000000AA" },
  { TURNSTILE_SECRET_KEY: "3x0000000000000000000000000000000AA" },
  { TURNSTILE_EXPECTED_HOSTNAMES: undefined }, { TURNSTILE_EXPECTED_HOSTNAMES: "" },
  { TURNSTILE_EXPECTED_HOSTNAMES: "www.shortbits.net,attacker.example" },
  { TURNSTILE_EXPECTED_HOSTNAMES: "www.shortbits.net/" },
  { TURNSTILE_EXPECTED_ACTION: undefined }, { TURNSTILE_EXPECTED_ACTION: "login" },
  { TURNSTILE_SECRET_KEY: undefined, CONTACT_TEST_BYPASS: "true", DENO_ENV: "test" },
]) {
  test(`invalid verification configuration fails closed: ${JSON.stringify(env)}`, async () => {
    const app = setup({ env });
    assert.equal((await app.submit()).status, 503);
    assert.equal(app.calls.length, 0);
    assert.equal(app.emails().length, 0);
  });
}

for (const result of [
  { success: true }, { success: true, hostname: "attacker.example", action: "contact" },
  { success: true, hostname: "www.shortbits.net", action: "login" },
  { success: true, hostname: "www.shortbits.net.attacker.example", action: "contact" },
  { success: true, hostname: "www.shortbits.net", action: "" },
]) {
  test(`Siteverify binds success to the actual site and widget action: ${JSON.stringify(result)}`, async () => {
    const app = setup({ siteverifyResponse: () => Response.json(result) });
    assert.equal((await app.submit()).status, 403);
    assert.equal(app.calls.length, 1);
    assert.equal(app.emails().length, 0);
  });
}

test("both real site hostnames match the existing contact widget without HTML changes", async () => {
  const widget = readFileSync(new URL("../../../shared/scripts/contact.js", import.meta.url), "utf8");
  assert.match(widget, /action:\s*"contact"/);
  for (const hostname of ["shortbits.net", "www.shortbits.net"]) {
    const app = setup({ siteverifyResponse: () => Response.json({ success: true, hostname, action: "contact" }) });
    assert.equal((await app.submit()).status, 200);
  }
});

for (const options of [
  { insertStatus: 500 }, { insertStatus: 403 },
  { rpcError: new Error("private-upstream-body fixture-secret visitor@example.com") },
  { rpcResponse: () => new Response("invalid JSON") },
  { rpcResponse: () => Response.json({}) },
  { rpcResponse: () => Response.json({ ok: true }) },
  { rpcResponse: () => Response.json({ ok: false, reason: "recording_failed" }) },
]) {
  test("transaction/recording errors and malformed receipts never email or claim success", async () => {
    const app = setup(options);
    const response = await app.submit();
    assert.equal(response.status, 502);
    const body = await response.json();
    assert.equal(body.ok, undefined);
    assert.match(body.error, /could not be confirmed/);
    assert.equal(app.emails().length, 0);
    assert.doesNotMatch(app.logs.join(" "), /private-upstream-body|fixture-secret|visitor@example.com/);
  });
}

test("duplicate storage receipts never resend email or claim provider acceptance", async () => {
  const app = setup({ rpcResponse: () => Response.json({ ok: true, duplicate: true }) });
  const response = await app.submit();
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), {
    ok: true, duplicate: true, emailDelivery: { notification: "not_retried", confirmation: "not_retried" },
  });
  assert.equal(app.emails().length, 0);
});

test("a reused verification token cannot claim that different content was saved", async () => {
  const app = setup({ rpcResponse: () => Response.json({ ok: false, reason: "verification_reused" }) });
  const response = await app.submit();
  assert.equal(response.status, 403);
  assert.match((await response.json()).error, /already used/);
  assert.equal(app.emails().length, 0);
});

test("one atomic storage RPC uses private daily HMACs and covers UTC rollover", async () => {
  const timestamp = Date.parse("2026-12-10T23:59:30.000Z");
  async function hashes(now, ip = "192.0.2.1", body = message, env = {}) {
    const app = setup({ now, env });
    assert.equal((await app.submit(body, "POST", ip)).status, 200);
    const databaseCalls = app.calls.filter((call) => call.url.includes("database.example"));
    assert.equal(databaseCalls.length, 1);
    const { body: args, init } = databaseCalls[0];
    assert.equal(init.redirect, "error");
    assert.ok(init.signal instanceof AbortSignal);
    for (const key of ["p_visitor_hash", "p_previous_visitor_hash", "p_submission_hash", "p_previous_submission_hash", "p_token_hash"]) {
      assert.match(args[key], /^[a-f0-9]{64}$/);
    }
    assert.ok(!JSON.stringify(args).includes(ip));
    assert.ok(!JSON.stringify(args).includes("fixture-token"));
    assert.equal(args.p_name, message.name);
    assert.equal(args.p_email, message.email);
    assert.equal(args.p_message, message.message);
    return args;
  }
  const before = await hashes(timestamp);
  const after = await hashes(timestamp + 60_000);
  assert.equal(before.p_visitor_hash, after.p_previous_visitor_hash);
  assert.equal(before.p_submission_hash, after.p_previous_submission_hash);
  assert.notEqual(before.p_visitor_hash, after.p_visitor_hash);
  assert.notEqual(before.p_submission_hash, after.p_submission_hash);
  assert.equal(before.p_submission_hash, (await hashes(timestamp, undefined, { ...message, turnstileToken: "fresh-token" })).p_submission_hash);
  assert.notEqual(before.p_visitor_hash, (await hashes(timestamp, "192.0.2.2")).p_visitor_hash);
  assert.notEqual(before.p_visitor_hash, (await hashes(timestamp, undefined, message, { SUPABASE_SERVICE_ROLE_KEY: "different-service-key" })).p_visitor_hash);
});

test("new-style service keys are only sent as apikey and missing credentials fail safely", async () => {
  const app = setup({ env: { SUPABASE_SERVICE_ROLE_KEY: undefined, SUPABASE_SECRET_KEYS: '{"default":"sb_secret_fixture"}' } });
  assert.equal((await app.submit()).status, 200);
  const call = app.calls.find((call) => call.url.endsWith("/rpc/submit_contact_message"));
  assert.equal(call.init.headers.apikey, "sb_secret_fixture");
  assert.equal(call.init.headers.Authorization, undefined);
  for (const env of [
    { SUPABASE_SERVICE_ROLE_KEY: undefined },
    { SUPABASE_SERVICE_ROLE_KEY: undefined, SUPABASE_SECRET_KEYS: "not JSON" },
    { SUPABASE_URL: undefined },
  ]) {
    const broken = setup({ env });
    assert.equal((await broken.submit()).status, 502);
    assert.equal(broken.emails().length, 0);
    assert.equal(broken.calls.filter((entry) => entry.url.includes("/rest/v1")).length, 0);
  }
});

test("non-object bodies and oversized verification tokens never reach upstream services", async () => {
  for (const body of [null, [], "invalid", { ...message, turnstileToken: "x".repeat(2049) }]) {
    const app = setup();
    assert.equal((await app.submit(body)).status, 400);
    assert.equal(app.calls.length, 0);
  }
});
