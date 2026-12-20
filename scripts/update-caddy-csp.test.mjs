import test from "node:test";
import assert from "node:assert/strict";
import { updateCaddyCsp, updateCaddyConfig, liveRssRules } from "./update-caddy-csp.mjs";

test("adds only the Lanyard socket endpoint and preserves existing sources", () => {
  const input = `example.test {
  header Content-Security-Policy "default-src 'self'; script-src 'self' 'sha256-existing'; connect-src 'self' https://example.supabase.co;"
}`;
  const output = updateCaddyCsp(input);
  assert.match(output, /connect-src 'self' https:\/\/example\.supabase\.co https:\/\/cloudflareinsights\.com wss:\/\/api\.lanyard\.rest\/socket;/);
  assert.match(output, /'sha256-existing'/);
  assert.doesNotMatch(output, /unsafe-inline|wss:;|wss:\/\/\*/);
  assert.equal(updateCaddyCsp(output), output);
});

test("creates missing directives without widening script permission", () => {
  const output = updateCaddyCsp(`header Content-Security-Policy "default-src 'self'"`);
  assert.match(output, /connect-src 'self' https:\/\/cloudflareinsights\.com wss:\/\/api\.lanyard\.rest\/socket;/);
  assert.match(output, /script-src 'self' https:\/\/static\.cloudflareinsights\.com https:\/\/challenges\.cloudflare\.com;/);
  assert.doesNotMatch(output, /unsafe-inline/);
});

test("allows the same-origin blog preview while keeping external frame sources constrained", () => {
  const output = updateCaddyCsp(`header Content-Security-Policy "default-src 'self'; frame-src https://old.example;"`);
  assert.match(output, /frame-src 'self' https:\/\/www\.youtube-nocookie\.com https:\/\/player\.vimeo\.com https:\/\/open\.spotify\.com https:\/\/challenges\.cloudflare\.com;/);
  assert.doesNotMatch(output, /frame-src \*|https:\/\/old\.example/);
  assert.equal(updateCaddyCsp(output), output);
});

test("rejects Caddyfiles without a quoted CSP instead of silently changing nothing", () => {
  assert.throws(() => updateCaddyCsp("example.test { file_server }"), /does not contain/);
});

const site = `www.shortbits.net, shortbits.net {
  root * /srv/shortbits
  header {
    Content-Security-Policy "default-src 'self'; script-src 'self'; connect-src 'self';"
    X-Content-Type-Options nosniff
  }
  encode gzip
  file_server
}
`;

test("scopes precompression, caching, and CSP changes to the identified shortbits site", () => {
  const unrelated = `other.example {
  root * /srv/other
  header Content-Security-Policy "default-src 'none';"
  file_server
}
`;
  const output = updateCaddyConfig(unrelated + site);
  assert.ok(output.startsWith(unrelated));
  assert.match(output, /file_server \{\n    precompressed br gzip\n  \}/);
  assert.match(output, /path_regexp \\\.\(js\|css\)\$/);
  assert.match(output, /file \{path\}/);
  assert.ok(output.includes("expression `{http.request.uri.query.v}.matches('^[a-f0-9]{16}$')`"));
  assert.match(output, /header @bits_versioned_static >Cache-Control "public, max-age=31536000, immutable"/);
  assert.match(output, /wss:\/\/api\.lanyard\.rest\/socket/);
  assert.match(output, /encode gzip/);
  assert.doesNotMatch(output, /unsafe-inline/);
  assert.equal(updateCaddyConfig(output), output);
});

test("preserves existing simple file_server options and enables both sidecar formats", () => {
  const input = site.replace("  file_server", "  file_server {\n    hide .git\n    precompressed gzip\n  }");
  const output = updateCaddyConfig(input);
  assert.match(output, /hide \.git/);
  assert.match(output, /precompressed br gzip/);
  assert.equal(updateCaddyConfig(output), output);
});

test("accepts a single-line header directive with an absolute quoted site root", () => {
  const input = `https://www.shortbits.net {
  root * "/srv/shortbits site"
  header Content-Security-Policy "default-src 'self';"
  file_server
}
`;
  assert.match(updateCaddyConfig(input), /precompressed br gzip/);
});

test("permanently redirects only the alternate host and preserves the complete URI", () => {
  const output = updateCaddyConfig(site);
  assert.match(output, /@bits_noncanonical_host host shortbits\.net/);
  assert.ok(output.includes("redir @bits_noncanonical_host https://www.shortbits.net{uri} 308"));
  assert.equal(updateCaddyConfig(output), output);
  assert.throws(() => updateCaddyConfig(site.replace("www.shortbits.net, ", "")), /must declare www/);
  assert.throws(() => updateCaddyConfig(site.replace("  encode gzip",
    "  @bits_noncanonical_host host www.shortbits.net\n  encode gzip")), /unsafe redirect/);
});

test("fails explicitly for unknown or ambiguous deployment layouts", () => {
  for (const input of [
    site.replaceAll("shortbits.net", "unrelated.test"),
    site + site,
    site.replace("  root * /srv/shortbits\n", ""),
    site.replace("  file_server\n", ""),
    site.replace("  file_server", "  file_server\n  file_server"),
    site.replace("  file_server", "  handle {\n    file_server\n  }"),
    site.replace("  encode gzip", "  reverse_proxy /api/* localhost:8000"),
    site.replace("  encode gzip", "  import shared"),
    site.replace("  file_server", "  file_server {\n    precompressed zstd\n  }"),
    site.replace("  file_server", "  @bits_versioned_static path *.js\n  file_server"),
  ]) {
    assert.throws(() => updateCaddyConfig(input), /safely|needs exactly|needs one|differ/);
  }
});

test("ignores braces inside CSP hashes, quoted values, placeholders, and comments", () => {
  const input = site.replace("  encode gzip", '  # braces { } do not create blocks\n  log {\n    output file "/srv/log {site}.log"\n  }\n  encode gzip');
  assert.match(updateCaddyConfig(input), /precompressed br gzip/);
});

test("removes only the retired jsdelivr script origin while preserving other sources and directives", () => {
  const input = `header Content-Security-Policy "script-src 'self' https://cdn.jsdelivr.net https://other.example 'sha256-existing'; connect-src https://cdn.jsdelivr.net;"`;
  const output = updateCaddyCsp(input);
  assert.match(output, /script-src 'self' https:\/\/other\.example 'sha256-existing'/);
  assert.match(output, /connect-src https:\/\/cdn\.jsdelivr\.net/);
  assert.doesNotMatch(output, /script-src [^;]*cdn\.jsdelivr/);
});

test("HSTS is restricted to the two production hosts without subdomain or preload commitments", () => {
  const unrelated = `other.example {
  header Strict-Transport-Security "max-age=123"
}
`;
  const output = updateCaddyConfig(unrelated + site.replace("www.shortbits.net,", "other-alias.test, www.shortbits.net,"));
  assert.ok(output.startsWith(unrelated));
  assert.match(output, /@bits_hsts_hosts host www\.shortbits\.net shortbits\.net/);
  assert.match(output, /header @bits_hsts_hosts Strict-Transport-Security "max-age=31536000"/);
  assert.doesNotMatch(output, /includeSubDomains|preload/);
  assert.equal(updateCaddyConfig(output), output);
  assert.throws(() => updateCaddyConfig(site.replace("  encode gzip", '  header Strict-Transport-Security "max-age=123"')), /existing HSTS/);
});

test("live RSS is opt-in and the exact managed route survives ordinary updates", () => {
  assert.ok(!updateCaddyConfig(site).includes(liveRssRules));
  const output = updateCaddyConfig(site, { enableLiveRss: true });
  assert.ok(output.includes(liveRssRules));
  assert.match(output, /header_up -Authorization\n\s+header_up -Cookie\n\s+header_up -apikey/);
  assert.equal(updateCaddyConfig(output), output);
  assert.throws(() => updateCaddyConfig(output.replace("header_up -Cookie", "header_up Cookie secret")), /unsafe proxy/);
  assert.throws(() => updateCaddyConfig(output.replace(liveRssRules, liveRssRules + "\n" + liveRssRules)), /unsafe proxy/);
  assert.throws(() => updateCaddyConfig(site, { enableLiveRss: "true" }), /must be explicit/);
});
