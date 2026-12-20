# Configuration and integrations

[Wiki home](https://github.com/BitsofBitsofBitsofBits/shortbits.net/wiki) | [Source repository](https://github.com/BitsofBitsofBitsofBits/shortbits.net)

## Public configuration and services

### Private Jellyfin watching presence

The optional outbound [Jellyfin collector](https://github.com/BitsofBitsofBitsofBits/shortbits.net/blob/main/agents/jellyfin/README.md)
keeps the server LAN-only. It filters the exact immutable primary session user
ID locally before transmission. Authenticated `jellyfin-presence` ingestion
checks the same `JELLYFIN_USER_ID` and a private `JELLYFIN_INGEST_TOKEN`, then
stores a single allowlisted report. Both values are private Supabase secrets;
Jellyfin credentials and its LAN URL remain only on the collector.

Other accounts, additional-user memberships and remote-control access are never
fallbacks. Missing/invalid owner configuration fails closed. Public reads hide
owner IDs, item IDs, devices, server addresses, raw sessions and credentials.
Reports expire after 90 seconds; expired/unavailable status contains no media.
The browser never requests Jellyfin artwork or playback URLs.

Deploy the new migration/function only with release authorization, provision
private configuration, and verify the real collector before enabling
`jellyfinPresenceEnabled` in `shared/scripts/site-config.js` (default false).
Online includes active Jellyfin in the existing source arrows; `/nowplaying/`
adds its simultaneous card with update age, not a session-length estimate.
See the collector README for secure Node setup and revocation, and its
[Unraid / Docker host setup](https://github.com/BitsofBitsofBitsofBits/shortbits.net/blob/main/agents/jellyfin/README.md#unraid--docker-host-setup)
for protected config mounts, local-only checks and deployment prerequisites.
The display flag is not an access-control boundary: starting the collector
publishes through the public backend even if the website card is disabled.

### YouTube watching presence

An opt-in Chromium extension reports playing and paused YouTube videos to
`youtube-presence`. The online page uses arrows to switch between YouTube
and Spotify in the existing player area. Playing media is prioritized over
paused media; otherwise the earlier continuous listening/watching session
appears first. Track and video changes do not reset the session.

See [YouTube watching presence](https://github.com/BitsofBitsofBitsofBits/shortbits.net/wiki/YouTube-Presence)
for unpacked installation, device-token provisioning/revocation, migrations,
and observation-gap limitations. Sharing is off by default; reports expire
after 90 seconds without updates. No YouTube API credentials are required.

### Spotify and public configuration

`shared/scripts/supabase-config.js` contains the public Supabase project URL and publishable
key used by the browser. Spotify credentials are not stored in this repository;
the Edge Function reads them from Supabase secrets:

- `SPOTIFY_CLIENT_ID`
- `SPOTIFY_CLIENT_SECRET`
- `SPOTIFY_REFRESH_TOKEN`

The refresh token needs these scopes:

- `user-read-currently-playing`
- `user-read-playback-state`
- `user-read-recently-played`
- `user-top-read`

Generate and store a replacement token with `scripts/spotify-auth-helper.mjs`
after setting `SPOTIFY_CLIENT_ID` and `SPOTIFY_CLIENT_SECRET` in the local
shell. The helper completes OAuth locally and writes the refresh token directly
to the linked Supabase project without printing it.

The Admin Portal also manages the public résumé profile and career entries,
the singleton NOW profile, and ten ordered changelog entries. Draft rows remain
hidden from anonymous Supabase clients through row-level security until their
publish controls are enabled.

Blog posts are authored as Markdown in the Admin Portal. The shared renderer
supports headings, emphasis, links, lists, blockquotes, inline code, and fenced
code blocks, along with images, tables, task lists, highlighting, constrained
named and hex colors, rainbow text, text sizes, and curated font choices. Use
`{{color:#ff8800|colored text}}` for a custom color; supported hex formats are
`#RGB`, `#RGBA`, `#RRGGBB`, and `#RRGGBBAA` (including optional transparency).
Choose **CUSTOM HEX...** in the toolbar's color menu, enter a hex code, and
apply it to selected text. Hex codes may also omit the leading `#`, both in
the custom-color field and in Markdown. Formatting preserves the editor's
selection and scroll position, including when using custom-color controls.
Invalid codes are displayed literally when typed
in Markdown and rejected with an error by the toolbar. A formatting
toolbar inserts the underlying markup for authors who do not want to write it
manually. The text area is full-width and vertically resizable; its attached
toolbar stays visible below the Admin suite bar while scrolling the editor.
**Show preview** reveals a live article preview below the text area, with
independent Theme, Variant, and Color scheme selectors. The selectors include
all public themes and out-of-season themes without changing saved preferences
or Admin appearance. Single-scheme themes lock their color scheme; themes
without variants disable that selector. Experimental layouts show article
styling only. Preview is hidden by default; updates resume with the latest
unsaved title, excerpt, and body when reopened. Authenticated image uploads accept JPEG, PNG, WebP, or GIF files up to
5 MB and require alternative text before insertion. The renderer creates DOM
nodes directly instead of injecting HTML. Only attribute-free `<br>`, `<br/>`,
and `<br />` tags (case-insensitive) create explicit line breaks; other raw HTML
is displayed as text, including inside code blocks.
Pasting rich text into Blog Markdown converts supported HTML formatting to
Markdown: bold, italics, underline, strike, highlight, inline colors and fonts,
headings, paragraphs, line breaks, blockquotes, lists, tables, links, and code. Use
the toolbar's Quote option for selected lines, or prefix a line with `> `.
Clipboard
scripts and active content are never executed. External stylesheets and arbitrary
layouts are not imported; nested lists are flattened and link labels are plain
text. Images are not uploaded by paste. Use browser plain-text paste
(usually Ctrl+Shift+V or Command+Shift+V) to bypass conversion. Oversized pastes
are rejected with an error without changing the draft. Plain-text clipboard
content, including existing Markdown, is pasted unchanged.
Draft and future-dated posts remain hidden from anonymous clients
through row-level security.

### Formatting keyboard shortcuts

Shortcuts work while focused in the Blog **Markdown** field or the Message
Library's **Message text** / **Corrected text** fields. Use **Ctrl** on
Windows/Linux and **Command** on macOS. The same hints appear beside each
editor and in toolbar tooltips.

| Shortcut (Ctrl or Command) | Action | Editors |
| --- | --- | --- |
| B | Bold | Blog and messages |
| I | Emphasis / italic | Blog and messages |
| U | Underline | Blog and messages |
| Shift+X | Strikethrough | Blog and messages |
| Shift+C | Inline code | Blog and messages |
| Shift+H | Highlight | Blog only |
| K | Insert a link; prompts for an HTTP/HTTPS URL | Blog only |

Select text to wrap it in formatting markup; with no selection, the editor
inserts and selects placeholder text. These apply the same actions as the
toolbar, not formatting-off toggles. Message shortcuts automatically enable
inline markup, respect the 2,000-character limit, and affect only the focused
message or correction. Formatting retains the editor's selection and scroll
position. Shortcuts edit the unsaved draft; they do not save or publish it.

Plain-text fields (résumé summaries, excerpts, authors, contact/guestbook
forms, and JSON/script fields) do not render inline formatting and therefore
do not intercept these shortcuts. Unsupported combinations and normal
copy/paste, select-all, undo/redo, and save shortcuts keep their existing
browser behavior. Shortcuts are inactive in disabled/read-only fields or
during input-method composition.

ShortBit records remain private to authenticated Admin sessions. Anonymous
visitors can resolve only an exact enabled, unexpired alias through the
restricted `resolve_short_link` function; the public API cannot list the link
inventory. Redirects use the server's internal custom-404 handling so the
visitor-facing URL can remain `/go/<alias>` on this static deployment. They
therefore require JavaScript and initially return HTTP 404 before the browser
redirects; click totals are approximate and can include link-preview bots.
Masked ShortBits retain the `/go/<alias>` address. Embed mode accepts only
YouTube, Vimeo, and Spotify URLs; Landing mode presents any HTTPS destination
behind an explicit open button.

Deploy the function with:

```powershell
npx --yes supabase@latest functions deploy "spotify-now-playing" `
  --project-ref "arjwrycitgobvlodmkeo" `
  --no-verify-jwt
```

Discord presence requires the Discord account to be enrolled in Lanyard. Deploy
its cached public-presence proxy with:

```powershell
npx --yes supabase@latest functions deploy "discord-presence" `
  --project-ref "arjwrycitgobvlodmkeo" `
  --no-verify-jwt
```

Set `DISCORD_USER_ID` as a Supabase function secret before deployment. It is a
public Discord identifier used as configuration, not a bot token.

The site displays public presence, custom status, and activities. A Lanyard
WebSocket also pushes Spotify track and pause changes to the player while the
existing cached Spotify API remains the authoritative fallback.

The Spotify popup loads the most recently played track, five short-term top
tracks, and five long-term top tracks only when opened. Spotify's long-term
range covers several years and is its closest available equivalent to all-time
history. The response is cached in the browser, Edge Function, and CDN for five
minutes, so it does not change the now-playing poll rate.

## Prepared owner/editor database authorization (separate rollout)

Closing public signup and restricting existing authenticated sessions are
**separate changes**. The prepared migrations below have only been tested
locally; this section is not deployment approval or evidence that any real
account is an owner. Closing signup does not revoke existing sessions or repair
the previous authenticated-wide database policies.

### Staging and identity prerequisites

Both SQL files live in `supabase\prepared-migrations\`, **outside**
`supabase\migrations\`. Normal `supabase db push` does not discover or apply
them, and normal releases do not depend on activating editor enforcement.
Leave both there until their individual rollout approvals; never promote both
into the automatic migration directory together. Owner sign-in is currently
unverified/unavailable: recover and verify it before enforcement. No signup
closure or production authorization change is implied by this preparation.

1. Obtain approval for the preparation migration
   `supabase\prepared-migrations\20261211020000_stage_site_editor_allowlist.sql`.
   An approved operator may copy **only that file** into the migration runner's
   `supabase\migrations\` directory or apply only its SQL through the approved
   dashboard, maintaining the
   migration history. All earlier reviewed migrations (including private blog
   drafts/taxonomy/recycle and atomic contact submission) must already be
   present. It creates an empty, non-API `site_editor_private.editors`
   table and `public.is_site_editor()`; it does not change existing access.
2. Independently confirm the known owner's exact **Supabase Auth user UUID**
   through a private, trusted administrative channel and a successful owner
   sign-in. Privately verify every identity to be authorized; never infer an
   owner from account age, signup order, existing authenticated status, email,
   or the first account. Do not copy account records, UUIDs, credentials or
   tokens into source control, release notes, logs or chat.
3. In the trusted SQL dashboard, privately insert the verified UUID with
   `access_level = 'owner'` and `enabled = true` into
   `site_editor_private.editors(user_id, access_level, enabled)`. There is no
   default identity, automatic bootstrap, client-side enrollment or service-role
   allowlist-management endpoint. Initially authorize only confirmed owners.
   An optional `'editor'` entry requires its own explicit identity approval;
   it has the same editorial permissions but cannot satisfy the last-owner
   safeguard. Neither level can manage this allowlist through the application.
4. Confirm the seeded users exist in `auth.users`, are not soft-deleted or
   currently banned, and include at least one enabled owner. Confirm a tested,
   independent SQL/dashboard recovery path and retain a protected database
   backup. Use a disposable/local environment to rehearse owner sign-in and
   editing, a noneditor's denial, public reads and backend ingestion.
5. Obtain **separate enforcement approval** before applying
   `supabase\prepared-migrations\20261211021000_enforce_site_editor_allowlist.sql`.
   Only after seed verification, successful owner sign-in and recovery checks,
   an approved operator may copy that file into the migration runner's directory
   or apply its SQL through the approved dashboard, maintaining migration history.
   It locks the allowlist,
   rejects an empty/no-active-owner seed or any invalid enabled seed, and
   performs all enforcement changes in one transaction. Failure must roll back
   the whole transaction; it must not be bypassed by removing the preflight.
   Keep enforcement outside the automatic directory during staging: the required
   private seed/verification/approval checkpoint is between the two operations.

No sign-in, recovery, OAuth/provider, password, session-lifetime or MFA
configuration is changed. No MFA enrollment or actual ownership has been
verified by these files. If MFA enforcement is desired, first verify enrollment
and recovery separately; these migrations deliberately do not require an
unconfirmed factor.

### Authorization boundary and compatibility

After enforcement, authentication alone is not editorial authorization.
`public.is_site_editor()` checks the trusted gateway's actual database role
(`authenticated`), `auth.uid()`, an enabled explicit allowlist entry and a live,
non-banned Auth user. It does **not** trust a JSON `role`, `is_owner`, `is_editor`
or user/app-metadata flag. Inside a security-definer function `current_user` is
the function owner, not the signed-in user; it is deliberately not used to
authorize an editor. The helper has a fixed search path and the allowlist is
RLS-protected with no client/service grants. Superuser/table-owner SQL and
`BYPASSRLS` service credentials remain trusted infrastructure, not public
application identities. Arbitrary SQL execution or compromised gateway/service
credentials is outside this boundary; clients must never receive those powers.

The enforcement migration adds the helper to existing authenticated-only
policies in `public` and to the three blog-image write policies, retaining their
original predicates. Existing anon-only public SELECT policies also become
available to authenticated noneditors **with exactly the same publication,
enabled, date and visibility checks**. Guestbook/arcade public permissions,
public presence, exact ShortBit resolution, eligible blog views and approved
public snapshots remain public; draft/future content does not become public.
The inbox also gets a restrictive guard, including against legacy `PUBLIC`
policies. Its authorized read/delete path is explicit; existing update
permissions are retained. The contact migration's service-only insertion and
quota permissions are unchanged.

The existing shared `blog_editor_authorize()` now checks the allowlist, covering
security-definer draft, history, taxonomy, publish/schedule, recycle and full
restore RPCs and their existing guarded delegates. Export remains
security-invoker, uses RLS, and now explicitly rejects noneditors rather than
returning a partial backup. Backup formats, tombstone protections, restore
validation and concurrency/version checks are unchanged. Service ingestion,
changelog publishing, rate limits and system/service purge retain their
existing ACLs and contracts; service-only access is not newly granted to owners.

### Revocation, recovery and local verification

Disable or remove an entry only in trusted SQL. A stale authenticated JWT does
not retain editorial access: checks use the current database allowlist on
subsequent requests, without waiting for token expiry. Already-running statements
retain normal PostgreSQL snapshot semantics. Allowlist changes are serialized;
deleting, disabling, demoting or truncating the last active owner is rejected.
Add and privately verify a replacement owner **before** removing the previous
one. Foreign keys reject hard deletion of referenced Auth users.

These are safeguards, not proof that someone can still log in. An Auth ban,
soft deletion, lost provider/recovery access, or privileged trigger/schema
changes can still remove usable access. Trusted SQL/dashboard recovery must
remain available to repair the verified identity/entry or add an independently
verified replacement; do not restore authenticated-wide policies as an
application recovery shortcut. Content exports deliberately exclude the
allowlist, inbox, Auth records and service secrets; they are not database
disaster recovery.

Run the synthetic authorization regression suite with:

```powershell
node --test scripts\site-editor-authorization.test.mjs
```

It checks that both prepared files are absent from the automatic migration
inventory, then explicitly loads them from `supabase\prepared-migrations\`.
It replays the migration history in local PGlite with synthetic Auth identities
and gateway/storage stubs, testing owner/editor workflows, nonowner and stale
sessions, anon/service separation, lockout/preflight rollback, private helpers,
public eligibility, inbox and quota protections. It cannot certify hosted
PostgREST/Storage gateway behavior, provider sign-in/recovery, actual identity
verification, concurrent hosted requests, or the absence of production schema
drift. Before approval, compare the deployed policy/function inventory privately
against the reviewed migrations and verify local/staging behavior through the
real API. Future administrative policies/RPCs must use the shared helper; this
one-time catalog rewrite does not automatically secure future migrations.

Five manually curated playlist slots are stored in
`spotify_featured_playlists` and edited through the authenticated Admin Portal.
They load with the popup from Supabase's public read-only API and do not create
additional Spotify API requests.

Five manually curated song slots are stored in `spotify_featured_tracks` and
use the same Admin Portal and public read-only pattern. Song data is loaded
directly from Supabase, so it also creates no Spotify API requests.

The public pronoun reference is stored in the `pronoun_profiles` Supabase table.
Anonymous visitors can read its single profile row, while authenticated Admin
Portal sessions can update it. Apply migrations with:

```powershell
npx --yes supabase@latest db push --linked
```

Site statistics use daily aggregate counters updated through restricted
Supabase functions. The browser counts a daily session once with
`sessionStorage`, honors Global Privacy Control and Do Not Track, and never
transmits or stores a visitor identifier in these Online aggregate events.
Blog views are separate: `shared/scripts/blog-views.js` stores a random token
per article and UTC day in `localStorage`, sends it with the slug to
`get_blog_post_views`, and requests totals without a token under either privacy
signal. The database keeps aggregate totals and clears earlier-day duplicate
receipts on new counted views. These claims do not describe hosting/service
logs. The [public privacy page](https://www.shortbits.net/privacy/) explains all
three measurement paths, local state, contact handling, and third-party
requests without requiring visitors to read this Wiki.

`shared/scripts/site-config.js` holds optional public third-party identifiers:

- `cloudflareAnalyticsToken`: the Cloudflare Web Analytics site token.
  `shared/scripts/cf-analytics.js` loads the cookieless beacon on public pages only when the
  token is set, and skips it on localhost or when Global Privacy Control or
  Do Not Track is enabled.
- `turnstileSiteKey`: the public Cloudflare Turnstile site key. When set, the
  contact form runs a Turnstile check in the background (`interaction-only`),
  showing a one-line themed status. Cloudflare's box only expands when it needs
  a click (or fails) and collapses again after success; it uses Cloudflare's
  light or dark skin to match the active site theme. Store the matching secret as the
  `TURNSTILE_SECRET_KEY` Supabase secret so `contact-message` enforces it.
  If the browser verifies but submission is rejected, the form and Edge
  Function logs now include Cloudflare's standard Siteverify error codes.
  `invalid-input-secret` indicates a server configuration issue;
  `invalid-input-response` or `timeout-or-duplicate` requires a fresh check.
  Siteverify network/HTTP/invalid-JSON failures return a service error and never
  allow storage or email. Logs exclude tokens, secrets, IPs, and raw responses.
  Match the secret to the public widget key in `shared/scripts/site-config.js`; if GitHub's
  Supabase environment also defines the secret, update it there so deployment
  does not overwrite a dashboard-only correction.

The contact form posts to the `contact-message` Edge Function, which inserts
messages with the service role after its spam checks. The
`20261021030000_protect_contact_messages.sql` migration then revokes direct
anonymous inserts into `messages`. When the function returns 404 and no Turnstile site key is configured, the browser
can fall back to the previous direct insert (subject to database permissions).
With the configured Turnstile key it never bypasses verification through this fallback.

## Spotify request caching

The Spotify integration polls from the browser every 30 seconds while updating
the visible playback timeline locally once per second. The Edge Function caches
successful playback for 30 seconds, coalesces simultaneous refreshes, and serves
the last known playback while honoring Spotify's full `Retry-After` cooldown.
This greatly reduces the number of separate upstream Spotify requests created
by visitors and open tabs.
