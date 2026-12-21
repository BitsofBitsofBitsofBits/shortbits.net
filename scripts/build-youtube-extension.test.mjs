import test from "node:test";
import assert from "node:assert/strict";
import { cp, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { crc32, inflateRawSync } from "node:zlib";
import { buildYouTubeExtension } from "./build-youtube-extension.mjs";

function unpack(zip) {
  const entries = new Map();
  let offset = 0;
  while (zip.readUInt32LE(offset) === 0x04034b50) {
    assert.equal(zip.readUInt16LE(offset + 8), 8);
    const size = zip.readUInt32LE(offset + 18);
    const start = offset + 30 + zip.readUInt16LE(offset + 26) + zip.readUInt16LE(offset + 28);
    const name = zip.subarray(offset + 30, offset + 30 + zip.readUInt16LE(offset + 26)).toString();
    const data = inflateRawSync(zip.subarray(start, start + size));
    assert.equal(data.length, zip.readUInt32LE(offset + 22));
    assert.equal(crc32(data), zip.readUInt32LE(offset + 14));
    entries.set(name, data); offset = start + size;
  }
  assert.equal(zip.readUInt32LE(offset), 0x02014b50);
  assert.equal(zip.readUInt32LE(zip.length - 22), 0x06054b50);
  assert.equal(zip.readUInt32LE(zip.length - 6), offset);
  return entries;
}

test("extension ZIP includes only exact runtime assets and accurate unpacked-install guidance", async () => {
  const directory = await mkdtemp(join(tmpdir(), "shortbits-extension-"));
  try {
    const source = join(directory, "source");
    await cp(new URL("../extensions/youtube-presence/", import.meta.url), source, { recursive: true });
    await writeFile(join(source, ".env"), "fixture must never ship");
    await writeFile(join(source, "fixture.json"), "fixture must never ship");
    const output = join(directory, "extension.zip");
    await buildYouTubeExtension({ source, output });
    const zip = await readFile(output);
    const entries = unpack(zip);
    const assets = ["manifest.json", "background.js", "playback.js", "content.js", "popup.html", "popup.css", "popup.js"];
    assert.deepEqual([...entries.keys()], [...assets, "INSTALL.txt"].map(name => `shortbits-youtube-presence/${name}`));
    for (const name of assets) assert.deepEqual(entries.get(`shortbits-youtube-presence/${name}`), await readFile(join(source, name)));
    const manifest = JSON.parse(entries.get("shortbits-youtube-presence/manifest.json"));
    assert.equal(manifest.manifest_version, 3);
    for (const asset of [manifest.background.service_worker, manifest.action.default_popup, ...manifest.content_scripts.flatMap(script => script.js)]) {
      assert.ok(entries.has(`shortbits-youtube-presence/${asset}`), "Every required manifest asset is packaged");
    }
    const guidance = entries.get("shortbits-youtube-presence/INSTALL.txt").toString();
    assert.match(guidance, /Unzip[\s\S]*Developer mode[\s\S]*Load unpacked[\s\S]*manifest\.json/);
    assert.match(guidance, /not a signed or store-installed extension/);
    await buildYouTubeExtension({ source, output });
    assert.deepEqual(await readFile(output), zip, "The archive is reproducible");
    await writeFile(join(source, "manifest.json"), JSON.stringify({ ...manifest, icons: { 48: "not-reviewed.png" } }));
    await assert.rejects(buildYouTubeExtension({ source, output }), /outside the reviewed runtime package/);
    await writeFile(join(source, "manifest.json"), JSON.stringify(manifest));
    await writeFile(join(source, "background.js"), `const token = "sbyt_${"a".repeat(64)}";`);
    await assert.rejects(buildYouTubeExtension({ source, output }), /contains a token or private credential/);
    assert.deepEqual(await readFile(output), zip, "A rejected package cannot overwrite the last valid archive");
  } finally { await rm(directory, { recursive: true, force: true }); }
});
