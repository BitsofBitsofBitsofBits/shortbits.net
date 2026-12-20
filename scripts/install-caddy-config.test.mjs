import test from "node:test";
import assert from "node:assert/strict";
import { installCaddyConfig } from "./install-caddy-config.mjs";
import { updateCaddyConfig } from "./update-caddy-csp.mjs";

const original = `www.shortbits.net, shortbits.net {
  root * /srv/bitsofbits
  header Content-Security-Policy "default-src 'self';"
  file_server
}
`;
const input = { original, candidate: updateCaddyConfig(original), enableLiveRss: false };
function fixture(fail = "") {
  let persisted = original;
  const calls = [];
  const perform = (name, action = () => {}) => async () => {
    calls.push(name);
    if (name === fail && calls.filter(call => call === name).length === 1) throw new Error(`synthetic ${fail}`);
    action();
  };
  return {
    calls, persisted: () => persisted, change: value => { persisted = value; },
    io: {
      readPersisted: async () => { calls.push("read"); return persisted; },
      stage: perform("stage"), validateCandidate: perform("validateCandidate"),
      persistCandidate: perform("persistCandidate", () => { persisted = input.candidate; }),
      validatePersisted: perform("validatePersisted"), reloadPersisted: perform("reloadPersisted"),
      restoreOriginal: perform("restoreOriginal", () => { persisted = original; }),
    },
  };
}

test("installs only the scoped transform and verifies saved bytes before validating/reloading the startup file", async () => {
  const state = fixture();
  await installCaddyConfig(input, state.io);
  assert.equal(state.persisted(), input.candidate);
  assert.deepEqual(state.calls, ["read", "stage", "validateCandidate", "read", "persistCandidate",
    "read", "validatePersisted", "reloadPersisted", "read"]);
});

test("rejects arbitrary directives, malformed requests, and stale originals without installing", async () => {
  for (const request of [{ ...input, candidate: input.candidate + "evil.example { }\n" },
    { ...input, enableLiveRss: "true" }, { ...input, path: "/etc/other" }]) {
    const state = fixture();
    await assert.rejects(installCaddyConfig(request, state.io), /approved|Invalid/);
    assert.deepEqual(state.calls, []);
  }
  const state = fixture();
  state.change("owner changed config");
  await assert.rejects(installCaddyConfig(input, state.io), /stale release/);
  assert.deepEqual(state.calls, ["read"]);
});

test("candidate validation and a concurrent owner change fail before installation", async () => {
  const failed = fixture("validateCandidate");
  await assert.rejects(installCaddyConfig(input, failed.io), /synthetic/);
  assert.equal(failed.persisted(), original);
  assert.ok(!failed.calls.includes("persistCandidate"));
  const changed = fixture();
  changed.io.validateCandidate = async () => changed.change("owner changed config");
  await assert.rejects(installCaddyConfig(input, changed.io), /changed during validation/);
  assert.ok(!changed.calls.includes("persistCandidate"));
});

test("install, saved validation, and reload failures restore/compare/validate/reload the persisted original", async () => {
  for (const failure of ["persistCandidate", "validatePersisted", "reloadPersisted"]) {
    const state = fixture(failure);
    await assert.rejects(installCaddyConfig(input, state.io), /persisted original restored/);
    assert.equal(state.persisted(), original);
    assert.deepEqual(state.calls.slice(-5), ["restoreOriginal", "read", "validatePersisted", "reloadPersisted", "read"]);
  }
});

test("a persisted comparison failure cannot be treated as transient reload success", async () => {
  const state = fixture();
  state.io.persistCandidate = async () => state.change("wrong bytes");
  await assert.rejects(installCaddyConfig(input, state.io), /persisted original restored/);
  assert.equal(state.persisted(), original);
  assert.ok(state.calls.indexOf("restoreOriginal") < state.calls.indexOf("reloadPersisted"));
});

test("rollback failure is explicit and never reports successful recovery", async () => {
  const state = fixture("reloadPersisted");
  state.io.restoreOriginal = async () => { throw new Error("synthetic rollback failure"); };
  await assert.rejects(installCaddyConfig(input, state.io), /rollback could not be verified/);
});
