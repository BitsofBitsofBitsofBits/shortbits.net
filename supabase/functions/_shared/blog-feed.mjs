const siteUrl = "https://www.shortbits.net";
const slugPattern = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

function xmlText(value) {
  if (typeof value !== "string") throw new Error("RSS text must be a string.");
  for (const character of value) {
    const code = character.codePointAt(0);
    if (!(code === 9 || code === 10 || code === 13 || code >= 32 && code <= 0xd7ff
      || code >= 0xe000 && code <= 0xfffd || code >= 0x10000 && code <= 0x10ffff)) {
      throw new Error("RSS text contains an unsupported XML character.");
    }
  }
  return value.replace(/[&<>"']/g, character => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&apos;",
  })[character]);
}

export function validateFeedPost(post) {
  if (!post || typeof post !== "object" || post.published !== true
    || typeof post.slug !== "string" || post.slug.length > 100 || !slugPattern.test(post.slug)
    || ["title", "excerpt"].some(key => typeof post[key] !== "string" || !post[key].trim())
    || typeof post.published_at !== "string" || !Number.isFinite(Date.parse(post.published_at)))
    throw new Error("Invalid published RSS article.");
  for (const field of [post.title, post.excerpt]) xmlText(field);
  const tags = post.tags ?? [];
  if (!Array.isArray(tags) || tags.length > 10
    || tags.some(tag => !tag || typeof tag.name !== "string" || !tag.name.trim()
      || Array.from(tag.name).length > 80 || typeof tag.slug !== "string"
      || tag.slug.length > 80 || !slugPattern.test(tag.slug))
    || new Set(tags.map(tag => tag.slug)).size !== tags.length) throw new Error("Invalid RSS categories.");
  for (const tag of tags) xmlText(tag.name);
  return post;
}

export function renderFeed(posts) {
  if (!Array.isArray(posts)) throw new Error("RSS articles must be an array.");
  const slugs = new Set();
  for (const post of posts) {
    validateFeedPost(post);
    if (slugs.has(post.slug)) throw new Error("Duplicate RSS article.");
    slugs.add(post.slug);
  }
  return `<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0" xmlns:atom="http://www.w3.org/2005/Atom">
  <channel>
    <title>BitsofBitsofBits // BLOG.LOG</title>
    <link>${siteUrl}/blog/</link>
    <description>Personal thoughts, project ideas, and whatever else is on my mind. A blog by Caleb K Masters (BitsofBitsofBits).</description>
    <language>en</language>
    <atom:link href="${siteUrl}/blog/feed.xml" rel="self" type="application/rss+xml"/>
${posts.map(post => `    <item>
      <title>${xmlText(post.title)}</title>
      <link>${siteUrl}/blog/articles/${post.slug}/</link>
      <guid isPermaLink="true">${siteUrl}/blog/articles/${post.slug}/</guid>
      <description>${xmlText(post.excerpt)}</description>
${(post.tags ?? []).map(tag => `      <category>${xmlText(tag.name)}</category>`).join("\n")}
      <pubDate>${new Date(post.published_at).toUTCString()}</pubDate>
    </item>`).join("\n")}
  </channel>
</rss>
`;
}
