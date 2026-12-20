#!/usr/bin/node
import { constants } from "node:fs";
import { open, lstat, readFile, rename, unlink } from "node:fs/promises";
import { execFileSync } from "node:child_process";
import { pathToFileURL } from "node:url";
import { updateCaddyConfig } from "./update-caddy-csp.mjs";

const configPath = "/etc/caddy/Caddyfile";
const stagePath = "/etc/caddy/.shortbits-candidate";
const backupPath = "/etc/caddy/.shortbits-original";
const lockPath = "/etc/caddy/.shortbits-release.lock";
const maxBytes = 1024 * 1024;

// The privileged copy recomputes the allowed transform; callers cannot install arbitrary Caddy directives.
export async function installCaddyConfig(input, io) {
  if (!input || Object.keys(input).some(key => !["original", "candidate", "enableLiveRss"].includes(key))
    || typeof input.original !== "string" || typeof input.candidate !== "string"
    || Buffer.byteLength(input.original) > maxBytes || Buffer.byteLength(input.candidate) > maxBytes
    || typeof input.enableLiveRss !== "boolean") throw new Error("Invalid Caddy installation request.");
  if (input.candidate !== updateCaddyConfig(input.original, { enableLiveRss: input.enableLiveRss })) {
    throw new Error("Candidate differs from the approved scoped transform.");
  }
  if (await io.readPersisted() !== input.original) throw new Error("Startup Caddyfile changed; refusing stale release.");
  await io.stage(input.original, input.candidate);
  await io.validateCandidate();
  if (await io.readPersisted() !== input.original) throw new Error("Startup Caddyfile changed during validation.");
  let installationAttempted = false;
  try {
    installationAttempted = true;
    await io.persistCandidate();
    if (await io.readPersisted() !== input.candidate) throw new Error("Persisted candidate comparison failed.");
    await io.validatePersisted();
    await io.reloadPersisted();
    if (await io.readPersisted() !== input.candidate) throw new Error("Startup Caddyfile changed during reload.");
  } catch (error) {
    if (installationAttempted) {
      try {
        await io.restoreOriginal();
        if (await io.readPersisted() !== input.original) throw new Error("Restored original comparison failed.");
        await io.validatePersisted();
        await io.reloadPersisted();
        if (await io.readPersisted() !== input.original) throw new Error("Restored original changed during reload.");
      } catch (rollbackError) {
        throw new AggregateError([error, rollbackError], "Caddy release failed and rollback could not be verified; owner recovery required.");
      }
    }
    throw new Error("Caddy release failed; persisted original restored and reloaded.", { cause: error });
  }
}

async function rootFile(path) {
  const stat = await lstat(path);
  if (!stat.isFile() || stat.uid !== 0 || (stat.mode & 0o022) || stat.nlink !== 1) {
    throw new Error("Startup config and installed helpers must be root-owned regular files, not group/world writable or hard-linked.");
  }
  return stat;
}

async function writeExclusive(path, contents, metadata) {
  const file = await open(path, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW, 0o600);
  try {
    await file.writeFile(contents, "utf8");
    await file.chown(metadata.uid, metadata.gid);
    await file.chmod(metadata.mode & 0o777);
    await file.sync();
  } finally { await file.close(); }
}

async function runInstaller() {
  if (process.platform !== "linux" || process.getuid?.() !== 0 || process.argv.length !== 2) {
    throw new Error("This fixed-path installer requires Linux root and takes no arguments.");
  }
  for (const directory of ["/etc", "/etc/caddy", "/usr/local", "/usr/local/libexec", "/usr/local/libexec/shortbits-caddy"]) {
    const stat = await lstat(directory);
    if (!stat.isDirectory() || stat.uid !== 0 || (stat.mode & 0o022)) throw new Error("Installer directories must be root-owned and not writable by the deploy user.");
  }
  await rootFile(new URL(import.meta.url));
  await rootFile(new URL("./update-caddy-csp.mjs", import.meta.url));
  const lock = await open(lockPath, "wx", 0o600);
  const created = new Set();
  let success = false;
  try {
    let input = "";
    process.stdin.setEncoding("utf8");
    for await (const chunk of process.stdin) {
      input += chunk;
      if (Buffer.byteLength(input) > maxBytes * 3) throw new Error("Caddy installation request too large.");
    }
    const metadata = await rootFile(configPath);
    const caddy = path => execFileSync("/usr/bin/caddy", ["validate", "--config", path, "--adapter", "caddyfile"], { stdio: ["ignore", "ignore", "pipe"], env: { PATH: "/usr/bin:/bin", HOME: "/root" } });
    const syncDirectory = async () => {
      const directory = await open("/etc/caddy", "r");
      try { await directory.sync(); } finally { await directory.close(); }
    };
    const persist = async path => {
      await rootFile(configPath);
      await rename(path, configPath);
      created.delete(path);
      await syncDirectory();
    };
    await installCaddyConfig(JSON.parse(input), {
      readPersisted: async () => { await rootFile(configPath); return readFile(configPath, "utf8"); },
      stage: async (original, candidate) => {
        await writeExclusive(backupPath, original, metadata); created.add(backupPath);
        await writeExclusive(stagePath, candidate, metadata); created.add(stagePath);
        await syncDirectory();
      },
      validateCandidate: () => caddy(stagePath),
      persistCandidate: () => persist(stagePath),
      validatePersisted: () => caddy(configPath),
      reloadPersisted: () => execFileSync("/usr/bin/caddy", ["reload", "--config", configPath, "--adapter", "caddyfile"],
        { stdio: ["ignore", "ignore", "pipe"], env: { PATH: "/usr/bin:/bin", HOME: "/root" } }),
      restoreOriginal: () => persist(backupPath),
    });
    success = true;
    console.log("Verified persistent Caddy installation and reload.");
  } finally {
    // Keep recovery evidence after any failed installation, including an unverified rollback.
    for (const path of created) if (success) await unlink(path);
    await lock.close();
    await unlink(lockPath);
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try { await runInstaller(); }
  catch (error) {
    // Never echo Caddy diagnostics/configuration, which may contain private directives.
    console.error(error.message);
    process.exitCode = 1;
  }
}
