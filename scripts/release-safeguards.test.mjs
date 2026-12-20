import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { spawnSync } from "node:child_process";

const workflow = (await readFile(new URL("../.github/workflows/site.yml", import.meta.url), "utf8")).replaceAll("\r\n", "\n");
const bash = process.platform === "win32" ? "C:\\Program Files\\Git\\bin\\bash.exe" : "bash";
const available = spawnSync(bash, ["--version"], { stdio: "ignore" }).status === 0;
const step = name => {
  const section = workflow.split(`      - name: ${name}\n`)[1]?.split("\n      - name: ")[0];
  assert.ok(section, `Missing workflow step: ${name}`);
  const script = section.split("        run: |\n")[1];
  assert.ok(script, `Missing shell script: ${name}`);
  return script.split("\n").map(line => line.replace(/^          /, "")).join("\n");
};

test("production contact credential gate rejects missing/test keys and unapproved hostname/action context", { skip: !available }, () => {
  const script = step("Check Supabase credentials").replaceAll('>> "$GITHUB_OUTPUT"', "> /dev/null");
  const valid = { SUPABASE_ACCESS_TOKEN: "synthetic-token", SUPABASE_DB_PASSWORD: "synthetic-password",
    TURNSTILE_SECRET_KEY: "synthetic-non-test-secret", TURNSTILE_EXPECTED_HOSTNAMES: "www.shortbits.net,shortbits.net",
    TURNSTILE_EXPECTED_ACTION: "contact" };
  const run = overrides => spawnSync(bash, ["-c", script], {
    env: { ...process.env, ...valid, ...overrides }, encoding: "utf8",
  });
  assert.equal(run({}).status, 0);
  for (const overrides of [
    { SUPABASE_ACCESS_TOKEN: "" }, { SUPABASE_DB_PASSWORD: "" },
    { TURNSTILE_SECRET_KEY: "" }, { TURNSTILE_SECRET_KEY: " " },
    { TURNSTILE_SECRET_KEY: "1x0000000000000000000000000000000AA" },
    { TURNSTILE_SECRET_KEY: "2x0000000000000000000000000000000AA" },
    { TURNSTILE_SECRET_KEY: "3x0000000000000000000000000000000AA" },
    { TURNSTILE_EXPECTED_HOSTNAMES: "" }, { TURNSTILE_EXPECTED_HOSTNAMES: "evil.example" },
    { TURNSTILE_EXPECTED_HOSTNAMES: "shortbits.net.evil.example" }, { TURNSTILE_EXPECTED_ACTION: "login" },
  ]) assert.notEqual(run(overrides).status, 0, JSON.stringify(Object.keys(overrides)));
});

test("Caddy owner approval is required and migration precedes dependent contact deployment", { skip: !available }, () => {
  const script = step("Require owner-approved persistent Caddy setup");
  for (const value of ["", "false", "true"]) {
    const result = spawnSync(bash, ["-c", script], {
      env: { ...process.env, CADDY_PERSISTENT_INSTALL_APPROVED: value }, encoding: "utf8",
    });
    assert.equal(result.status, value === "true" ? 0 : 1);
  }
  assert.ok(workflow.indexOf("- name: Apply database migrations")
    < workflow.indexOf("- name: Deploy contact Edge Function after atomic quota migration"));
  assert.ok(workflow.indexOf("- name: Persist and verify scoped Caddy configuration")
    < workflow.indexOf("- name: Deploy static site"));
});
