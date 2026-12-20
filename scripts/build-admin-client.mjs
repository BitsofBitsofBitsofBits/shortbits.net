import { build } from "esbuild";
import { fileURLToPath } from "node:url";

export async function buildAdminClient() {
  await build({
    entryPoints: [fileURLToPath(new URL("./admin-client-entry.mjs", import.meta.url))],
    outfile: fileURLToPath(new URL("../admin/scripts/supabase-client.js", import.meta.url)),
    bundle: true,
    minify: true,
    platform: "browser",
    format: "iife",
    target: ["chrome105", "firefox102", "safari15.6"],
    legalComments: "eof",
  });
}
