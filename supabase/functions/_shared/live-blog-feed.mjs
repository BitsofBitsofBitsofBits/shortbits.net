import { renderFeed, validateFeedPost } from "./blog-feed.mjs";

const fields = "slug,title,excerpt,published,published_at,tags";
const baseHeaders = {
  "Content-Type": "application/rss+xml; charset=utf-8",
  "X-Content-Type-Options": "nosniff",
  "Cache-Control": "public, max-age=0, must-revalidate",
};

function publicConfig(url, anonKey) {
  const origin = new URL(url);
  if (origin.protocol !== "https:" || origin.username || origin.password
    || origin.pathname !== "/" || origin.search || origin.hash) throw new Error("Invalid RSS project origin.");
  let publicKey = typeof anonKey === "string" && /^sb_publishable_[A-Za-z0-9_-]+$/.test(anonKey);
  if (!publicKey && typeof anonKey === "string" && /^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/.test(anonKey)) {
    try {
      const payload = anonKey.split(".")[1].replace(/-/g, "+").replace(/_/g, "/");
      publicKey = JSON.parse(atob(payload)).role === "anon";
    } catch { publicKey = false; }
  }
  if (!publicKey) throw new Error("Live RSS requires a public anonymous key.");
  return { origin: origin.origin, anonKey };
}

/** @param {{ url?: string, anonKey?: string, fetchImpl?: typeof fetch, logger?: Pick<Console, "error"> }} [options] */
export function createBlogFeedHandler({ url, anonKey, fetchImpl = fetch, logger = console } = {}) {
  return async request => {
    if (!["GET", "HEAD", "OPTIONS"].includes(request.method)) {
      return new Response("RSS supports GET and HEAD only.", { status: 405,
        headers: { "Allow": "GET, HEAD, OPTIONS", "Cache-Control": "no-store", "Content-Type": "text/plain; charset=utf-8" } });
    }
    if (request.method === "OPTIONS") return new Response(null, { status: 204,
      headers: { "Allow": "GET, HEAD, OPTIONS", "Cache-Control": "no-store" } });
    try {
      const config = publicConfig(url, anonKey);
      const posts = [], seen = new Set();
      const signal = AbortSignal.timeout(15_000);
      for (;;) {
        const query = new URLSearchParams({
          select: fields, published: "eq.true", order: "published_at.desc,slug.asc",
          limit: "500", offset: String(posts.length),
        });
        const response = await fetchImpl(`${config.origin}/rest/v1/site_blog_public_posts?${query}`, {
          headers: { apikey: config.anonKey }, signal, cache: "no-store", redirect: "error",
        });
        if (!response.ok) throw new Error(`Public RSS query failed with HTTP ${response.status}.`);
        const page = await response.json();
        if (!Array.isArray(page) || page.length > 500) throw new Error("Invalid public RSS response.");
        for (const post of page) {
          validateFeedPost(post);
          if (seen.has(post.slug)) throw new Error("Public RSS pagination repeated an article.");
          seen.add(post.slug);
        }
        posts.push(...page);
        if (!page.length) break;
      }
      const xml = renderFeed(posts);
      const hash = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(xml));
      const etag = `"${[...new Uint8Array(hash)].map(byte => byte.toString(16).padStart(2, "0")).join("")}"`;
      const headers = { ...baseHeaders, ETag: etag };
      const matches = request.headers.get("if-none-match")?.split(",")
        .some(value => value.trim() === "*" || value.trim().replace(/^W\//, "") === etag);
      if (matches) return new Response(null, { status: 304, headers });
      return new Response(request.method === "HEAD" ? null : xml, { headers });
    } catch (error) {
      logger.error("Live blog RSS could not be generated:", error instanceof Error ? error.message : "Unknown failure.");
      return new Response(request.method === "HEAD" ? null : "Blog RSS is temporarily unavailable. Please try again later.",
        { status: 503, headers: { "Content-Type": "text/plain; charset=utf-8",
          "X-Content-Type-Options": "nosniff", "Cache-Control": "no-store", "Retry-After": "60" } });
    }
  };
}
