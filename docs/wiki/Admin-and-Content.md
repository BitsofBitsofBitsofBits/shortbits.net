# Admin and content

[Wiki home](https://github.com/BitsofBitsofBitsofBits/shortbits.net/wiki) | [Source repository](https://github.com/BitsofBitsofBitsofBits/shortbits.net)

- A "Bits 365 admin center" at `/admin` (legacy `/admin.html` links
  redirect there), styled after the Microsoft 365 admin center and separate
  from the public site themes: a suite bar (app launcher, search, settings,
  help, account), a collapsible grouped left navigation that becomes a drawer
  on small screens, hash-routed pages such as `/admin/#/inbox`, a Home
  dashboard with quick actions and live counts, and right-side flyout panels
  for inbox messages and settings. Each module has its own subsection navigation,
  which wraps into horizontal buttons on smaller screens. Larger editors split
  into focused views (for example résumé profile/experience/education/certifications,
  blog posts/editor/publishing, and hardware machines/import/live agents).
  Switching subsections preserves unsaved form values; shared Save buttons still
  submit the complete form, and validation reveals hidden fields that need attention.
  Light, dark, or system appearance is saved per device
  The Supabase browser client is pinned and self-hosted with the site build;
  neither Admin entry point depends on a floating third-party CDN script.

- An accessible public `BLOG.LOG` with safe Markdown and rich-content readers.
  Admin creates and edits posts through the themed visual writer, rather than a
  separate Markdown form. It includes private autosave/history, tags, ordered
  series, preview-only appearance controls and explicit publishing/scheduling.
  Admin retains post listings, refresh, unpublish/recycle-bin actions and static publishing
  status. Existing Markdown is protected; explicit visual import requires
  equivalent supported rendering. Unsupported legacy sections retain their
  source compatibility control inside the writer. No posts or backups are
  automatically converted or deleted.
  The public layout uses available width with compact responsive gutters and
  preserves each theme's fonts, colors and reserved sidebars.
  Markdown storage continues to support up to 200,000 characters, including
  formatting. See [Publishing and recovery](Publishing-and-Recovery.md).
  **Move to recycle bin** retains deleted article content, private history and
  approved snapshots for 30 days from database-recorded deletion. The bin appears
  in both Admin and the writer, with deletion/expiry dates, **Restore as draft**
  (never automatic republishing or rescheduling) and confirmed irreversible
  **Shred**. Expired/shredded identities cannot be revived by stale editor tabs
  or portable content imports. Automatic expiry requires the separately approved
  database pg_cron setup documented under Publishing and recovery.
  Existing backups, static/cache/RSS-reader copies and uploaded images are outside
  application shredding; shared image files are not deleted automatically.

  Published article headers show live, anonymous **views**, on both generated
  article URLs and the live `post.html?slug=...` reader. No reader account is
  required. A view is an actual visible article open, not an archive impression
  or Admin preview. The same browser counts once per post per UTC calendar day;
  reloads and network retries reuse the same random daily token. Web Locks
  coordinate token creation across tabs where supported. Other browsers can
  rarely double-count simultaneous first opens. JavaScript-disabled readers
  and browser Do Not Track / Global Privacy Control opt-outs are not counted.
  If local storage is unavailable, totals are still readable but the visit is
  not counted; a count failure never blocks the article.

  These are approximate readership totals, **not unique people**. Clearing
  browser storage, private browsing, different devices/browsers, or deliberately
  generating tokens can add views. No IP, account, fingerprint, or cross-post
  visitor identifier is stored by this feature; hosting providers may retain
  ordinary request logs. The browser stores only the latest day/token per opened
  post. Database receipts are private and removed on the next recording request
  after their UTC day ends; if recording stops, they remain until recording resumes
  or an operator removes expired receipts. Counts persist separately and are tied
  to the post ID, so renaming keeps totals and deleting a post deletes its views.
  Analytics are not editorial content and are not included in content backups.
  Drafts/future posts expose no total. An already-deployed static copy can still
  be read until redeployment, but unpublished posts cannot receive new views.

- GUI controls for adding and removing résumé experiences, featured playlists,
  featured songs, and changelog entries without fixed slot limits
  - **Résumé > Profile** has separate **Headline** and **About** fields. The
    printable résumé displays them as distinct sections with a small gap,
    below the name/contact header. About reuses the existing summary data;
    no content migration or re-entry is required.
  - Experience entries support **Use start/end date selectors**, start/end
    months, and **I'm still here** for an active role. The generated period
    stores only the date range, not a duration that will become stale. End dates
    cannot precede the start, and role dates cannot be in the future.
    Existing month/year ranges prefill these controls; custom labels remain
    editable when date selectors are off. A label such as `Current` needs its
    actual start month entered once before tenure can be calculated.
    These controls reuse the existing `period` field, so no database migration
    or backup-format change is required.
  - **Résumé > Skills** manages the shared Skills/Technical Toolkit categories:
    add a category and comma-separated skills, edit the list, disable it as a
    private draft, or remove it. This replaces the per-experience Technologies
    fields; their existing database values remain stored but are no longer
    displayed or overwritten when saving an experience. The Skills migration
    seeds the six Toolkit categories and imports unique technologies from
    published experiences into an additional group, excluding private drafts.
    New skills are managed in Skills, not copied automatically from legacy fields.

- **Content > Social links** (`/admin/#/social-links`) manages the personal
  site's link grid and the professional profile, contact, and footer links.
  Add, edit, remove, or disable links as private drafts. Each entry has a label,
  description, HTTPS or `/local/path` destination, accent color, and separate
  personal/professional visibility checkboxes. Display order is a non-negative
  number: lower values appear first, with entry number breaking ties.
  Choose a bundled brand icon, enter a custom HTTPS/local image URL, or use
  text only. Custom images override the bundled icon; broken images show the
  text fallback. The editor previews the result before saving.
  Public pages fetch fresh links on load; successfully empty lists stay empty.
  Saved static/no-JavaScript copies and structured-data links update on deployment.
  Source/repository links within project descriptions and résumé contact details
  remain separate editorial content. Apply
  `supabase/migrations/20261028180000_social_links.sql` and export a fresh
  content backup, since the exact-schema format now requires `site_social_links`.

- **Showcase > Featured project** (`/admin/#/featured-project`) controls the
  Online `FEATURED_PROCESS` box: title, summary, optional status and comma-separated
  technology tags, HTTPS project link, link label, and publishing checkbox.
  It is disabled by default; disabling it hides the entire section while keeping
  the saved draft. Changes appear when Online is reloaded, without rebuilding.
  Apply `supabase/migrations/20261026090000_featured_project.sql` before using
  the editor. Production builds snapshot the enabled project into Online, so it
  appears at first paint rather than pushing the media player down after a network
  request. Live refresh keeps that snapshot visible while loading or on failure;
  a successful empty response hides it immediately after unpublishing. Without
  a published snapshot, the section stays hidden until a published project loads.
  Featured-project drafts and publishing state are included in content backups;
  export a fresh backup after applying the migration.

- A public `GUESTBOOK.LOG` with immediate publishing and authenticated Admin
  deletion controls

- The Message Library's **Desktop / returning notifications** category edits
  the fake Action Center notification that reappears after dismissal. Each
  entry keeps its title on the first line and body on subsequent lines; a
  single-line entry uses a default title. Variables and inline markup resolve
  to plain text. Entries cycle in position order instead of getting stuck on
  the final joke. Enabled filters, scheduled additive/exclusive pools, cache,
  and bundled fallbacks work as with other message categories. Do Not Disturb
  still suppresses returning notifications. Apply
  `supabase/migrations/20261028095000_desktop_notification_messages.sql` to
  enable editing and seed the 15 bundled title/body pairs.

- An Admin-managed `GAMES.EXE` library of favorite games with ordered,
  publishable entries and links to their official or storefront pages

- An Admin-only ShortBits manager for HTTPS redirects at
  `shortbits.net/go/<alias>`, with generated or custom aliases, expiration,
  enable/disable controls, aggregate click totals, masked landing pages, and
  YouTube, Vimeo, or Spotify embeds
