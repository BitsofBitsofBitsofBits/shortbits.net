import { lstat, mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { crc32, deflateRawSync } from "node:zlib";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const assets = ["manifest.json", "background.js", "playback.js", "content.js", "popup.html", "popup.css", "popup.js"];
const install = `ShortBits YouTube Presence - Chromium source extension

This is source for Load unpacked, not a signed or store-installed extension.
Requires Chrome, Edge or Brave based on Chromium 120 or newer.

1. Unzip this download into a folder you intend to keep.
2. Open chrome://extensions, edge://extensions or brave://extensions.
3. Enable Developer mode and choose Load unpacked.
4. Select the extracted shortbits-youtube-presence folder containing manifest.json.
5. Pin the extension and reload existing YouTube tabs.
6. Create a device token in shortbits.net Admin -> Tools -> YouTube devices.
   Paste it directly into the extension popup and enable sharing when ready.

Sharing starts off. Keep the extracted folder; moving/deleting it breaks loading.
Paused videos stay public while sharing is enabled: turn sharing off before
watching anything private. Incognito is excluded. Lost tokens must be revoked
and replaced. No device tokens or privileged credentials are included here.
The extension uses the site's existing public endpoint/publishable configuration.
`;

export async function buildYouTubeExtension({
  source = join(root, "extensions", "youtube-presence"),
  output = join(root, "admin", "downloads", "shortbits-youtube-presence.zip"),
} = {}) {
  const entries = await Promise.all(assets.map(async name => {
    const file = join(source, name);
    if (!(await lstat(file)).isFile()) throw new Error(`Extension asset must be a regular file: ${name}`);
    const data = await readFile(file);
    if (/(?:sbyt_|sbhw_|sb_secret_)[A-Za-z0-9_-]{32,}|-----BEGIN (?:RSA |EC |OPENSSH )?PRIVATE KEY-----/.test(data.toString("utf8"))) {
      throw new Error(`Extension asset contains a token or private credential: ${name}`);
    }
    return { name, data };
  }));
  const manifest = JSON.parse(entries.find(entry => entry.name === "manifest.json").data);
  const required = [
    manifest.background?.service_worker, manifest.action?.default_popup,
    ...(manifest.content_scripts || []).flatMap(script => [...(script.js || []), ...(script.css || [])]),
    ...Object.values(manifest.icons || {}),
  ];
  if (manifest.manifest_version !== 3 || required.some(name => !assets.includes(name))) {
    throw new Error("Extension manifest references assets outside the reviewed runtime package.");
  }
  entries.push({ name: "INSTALL.txt", data: Buffer.from(install) });
  const localParts = [], centralParts = [];
  let offset = 0;
  // Fixed timestamps and order keep this small, standard ZIP reproducible.
  for (const entry of entries) {
    const name = Buffer.from(`shortbits-youtube-presence/${entry.name}`);
    const compressed = deflateRawSync(entry.data, { level: 9 });
    const checksum = crc32(entry.data);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0); local.writeUInt16LE(20, 4);
    local.writeUInt16LE(0x800, 6); local.writeUInt16LE(8, 8); local.writeUInt16LE(33, 12);
    local.writeUInt32LE(checksum, 14); local.writeUInt32LE(compressed.length, 18);
    local.writeUInt32LE(entry.data.length, 22); local.writeUInt16LE(name.length, 26);
    localParts.push(local, name, compressed);
    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0); central.writeUInt16LE(20, 4); central.writeUInt16LE(20, 6);
    central.writeUInt16LE(0x800, 8); central.writeUInt16LE(8, 10); central.writeUInt16LE(33, 14);
    central.writeUInt32LE(checksum, 16); central.writeUInt32LE(compressed.length, 20);
    central.writeUInt32LE(entry.data.length, 24); central.writeUInt16LE(name.length, 28);
    central.writeUInt32LE(offset, 42);
    centralParts.push(central, name);
    offset += local.length + name.length + compressed.length;
  }
  const central = Buffer.concat(centralParts);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(entries.length, 8); end.writeUInt16LE(entries.length, 10);
  end.writeUInt32LE(central.length, 12); end.writeUInt32LE(offset, 16);
  await mkdir(dirname(output), { recursive: true });
  await writeFile(output, Buffer.concat([...localParts, central, end]));
  return output;
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  console.log(`Built extension source ZIP at ${await buildYouTubeExtension()}.`);
}
