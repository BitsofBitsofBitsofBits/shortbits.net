# Deployment

[Wiki home](https://github.com/BitsofBitsofBitsofBits/shortbits.net/wiki) | [Source repository](https://github.com/BitsofBitsofBitsofBits/shortbits.net)

The production site is served as static files from `/srv/bitsofbits/`.
When changing cached CSS or JavaScript, update its query-string version in the
HTML before publishing.

Pushes to `main` are validated and then deployed with
`.github/workflows/site.yml`. Configure the following repository environment
secrets for the `production` environment:

- `DEPLOY_HOST`: production server hostname
- `DEPLOY_USER`: SSH user with write access to `/srv/bitsofbits/`
- `DEPLOY_SSH_KEY`: private Ed25519 key for that user
- `DEPLOY_KNOWN_HOSTS`: pinned `known_hosts` entry for the production server

Set the optional `DEPLOY_PORT` environment variable when SSH does not use port
22.

Database and Edge Function changes ship from the same workflow. Add these
`Supabase` environment secrets to enable the `supabase` job:

- `SUPABASE_ACCESS_TOKEN`: a Supabase personal access token
- `SUPABASE_DB_PASSWORD`: the project's database password
- `TURNSTILE_SECRET_KEY` (required): synced to the Edge Function secrets;
  absence blocks release, never disables verification.
- `TURNSTILE_EXPECTED_HOSTNAMES` (required environment **variable**): approved
  CSV, normally `www.shortbits.net,shortbits.net`.
- `TURNSTILE_EXPECTED_ACTION` (required environment **variable**): `contact`,
  matching the widget action. Hostname/action are synced with the secret.
- `RESEND_API_KEY`, `CONTACT_EMAIL_FROM`, `CONTACT_EMAIL_TO` (optional as a
  complete set): synced to enable contact notifications and confirmations.
  When incomplete, the workflow leaves existing Supabase email secrets alone.
- `TWITCH_CLIENT_ID`, `TWITCH_CLIENT_SECRET` (optional as a complete set):
  synced for Twitch creator lookup, profile photos, live status, and offline VODs.
  If absent or incomplete, existing Supabase Twitch secrets are unchanged.

The job deploys `contact-message`, `creator-videos`, `creator-twitch`,
`spotify-now-playing`, `youtube-presence`, and `hardware-sync`. It runs
`supabase db push` before deploying the updated `contact-message`: the
`20261211010000_atomic_contact_submission.sql` RPC must exist first.
The approved owner-authorization migrations were applied separately and are
tracked at their actual versions. `--include-all` also applies the older reviewed
contact migration when those newer versions are already recorded; it does not
repair or discard migration history. Review the pending inventory before release.
The old contact function fails closed during this short transition; coordinate
an approved contact maintenance window and recovery plan. Do not restore
anonymous direct inserts as a workaround. Missing required credentials or
Turnstile configuration fail the job, and static deployment requires its success.
Supabase commands pass `--yes` explicitly so unattended deployments can confirm
secret synchronization, function deployment, linking, and migrations without a TTY.

The shared Skills editor requires
`20261028093000_resume_skills.sql` before the production content build.
It seeds the existing Toolkit categories, imports unique technologies only
from published experience entries, and leaves original per-role data intact.
The professional page, CAREER.SYS, and PDF use the same published Skills groups.
The managed social-link feature additionally requires
`20261028180000_social_links.sql`. It seeds the existing links, adds per-site
visibility and icon/order controls, and includes `site_social_links` in content
backups. Static builds require this table and render the published links into
both sites; live pages fetch fresh links on load. Export a fresh backup after
applying it.

Export a fresh content backup after this migration: the exact-schema backup
format now includes `site_resume_skills`, and older backups without that table
are rejected rather than silently dropping Skills.

YouTube watching presence additionally deploys `youtube-presence` and uses
the updated `spotify-now-playing` function for continuous session timing.
Apply both `20261026050000_youtube_presence.sql` and
`20261026060000_youtube_session_continuity.sql`; the latter is also required
when the first migration has already shipped. The browser extension is
installed unpacked from the repository, not copied into the public site build.
Provision its revocable device token in Supabase's SQL editor using the
[extension setup guide](https://github.com/BitsofBitsofBitsofBits/shortbits.net/tree/main/extensions/youtube-presence).
It requires no additional GitHub or YouTube secrets.

The updated `spotify-now-playing` function is required for media-session timing
and is deployed automatically alongside YouTube presence. The post-deployment
Spotify health check rejects missing session fields and session-database failures,
even when playback itself still works. An inactive response may have a null session
start; playing or paused items must include a valid session timestamp.

Pushing a commit starts validation; it does not apply migrations immediately.
Anonymous blog views require
`supabase/migrations/20261104160000_create_blog_views.sql`. Apply it with
`supabase db push` against the linked project (or let **Apply database migrations**
run with the configured Supabase secrets), then deploy/rebuild the static site
so generated articles load the new shared view script. There is no new Edge
Function, secret, reader account, or Admin setup. Before the migration is applied,
articles remain readable and show `VIEWS UNAVAILABLE` rather than invented totals.
The migration creates private count/receipt tables and a restricted
`get_blog_post_views` RPC; never grant browser roles direct writes to these tables.
Only published, non-future posts can be incremented, and callers cannot choose
the total or recording date. Random daily tokens deduplicate honest browsers,
not abusive clients: this is not bot-resistant or billing-grade analytics.

The Supabase job depends on successful validation and is skipped when validation
fails. Inspect **Apply database migrations** directly before trying newly added
database functions. An overall failed run may instead be a later Lighthouse
failure after a successful deploy, so distinguish job results.

The October 26 changelog catch-up is stored in
`20261026070000_recent_changes_changelog.sql`. It appends dated, enabled entries
after the highest existing position without replacing earlier releases or Admin
drafts. The public `CHANGELOG.LOG` updates after this migration, subject to the
existing five-minute content cache; publishing the Wiki alone does not update it.

Before deployment, the workflow builds an offline fixture site and runs browser
smoke checks, axe accessibility checks, and mobile/desktop Lighthouse budgets.
After each deploy, the `lighthouse` job also audits the chooser, `/online/`,
`/professional/`, and `/professional/resume/` on mobile and desktop. It writes
a score table to the run summary, logs failing audits, and uploads the JSON
reports as an artifact. Both audit runs require performance >= 90,
accessibility and SEO = 100, LCP <= 2.5 seconds, and CLS <= 0.1. Missing reports
and audit runtime errors fail the check. The pre-deployment check blocks
deployment; a failing post-deployment check marks the workflow unsuccessful
but does not automatically roll back the deployed site.

## Static files and Caddy

The workflow validates JavaScript and local asset references, scans for
committed secrets, generates `build-info.json`, and uploads only public static
site files from `.site-build`. It mirrors only the generated
`blog/articles/` directory with `rsync --delete`, so unpublished or removed
articles do not leave public HTML behind. Other production directories are
not deleted.

The production Caddy server must route missing paths to the themed error page
while retaining the HTTP 404 status. The active Caddy configuration supplies
that internal error handling for `/404.html`.

Before releasing static files, the workflow downloads
`/etc/caddy/Caddyfile`, updates its quoted Content Security Policy with the
approved YouTube, Vimeo, Spotify, and Cloudflare Turnstile `frame-src` values
plus the Cloudflare Web Analytics, Turnstile, and Lanyard WebSocket origins.
The `frame-src` allowlist includes `'self'` for the Admin blog's isolated,
same-origin draft preview; other frames remain limited to the approved providers.
The trusted preview HTML is fetched into a sandboxed frame's `srcdoc`; production
`X-Frame-Options: DENY` and `frame-ancestors 'none'` remain unchanged.
It enables precompressed Brotli/gzip files and year-long immutable caching
only for existing CSS/JS with a generated 16-hex asset version. It then
validates the candidate
configuration through the root-owned persistent installer described below.
It also removes only the retired `https://cdn.jsdelivr.net` **script-src**
permission after the Admin client moves to its pinned same-origin bundle;
other sources/directives remain unchanged. HSTS is host-matched only to
`www.shortbits.net` and `shortbits.net`, with `max-age=31536000` and no
`includeSubDomains` or `preload`. Existing unrecognized HSTS definitions fail
closed for owner review rather than silently broadening their scope.

The Caddy updater accepts one unambiguous top-level shortbits.net site with a
root, quoted CSP, and a simple file server. It rejects unsupported custom routing
instead of silently rewriting it; adapt the server configuration deliberately
if validation reports an unsupported layout. Never bypass `caddy validate`.

The updater also adds a permanent 308 redirect from `shortbits.net` to the
canonical `https://www.shortbits.net`, preserving the path and query string.
The site block must explicitly include `www.shortbits.net`; an apex-only
configuration is rejected instead of redirecting to an unconfigured host.
The build generates static search/social metadata and breadcrumbs, and site
validation checks sitemap/canonical consistency. See
[Search visibility and SEO](https://github.com/BitsofBitsofBitsofBits/shortbits.net/wiki/Search-and-SEO)
for Google Search Console and Bing Webmaster Tools setup after deployment.

Cloudflare JavaScript Detections can inject inline code that the site's strict
CSP rejects. Disable that injection for these static pages in Cloudflare, or
configure compatible nonce handling at the edge. Do not add `unsafe-inline` or
static hashes for Cloudflare's changing injected code. This dashboard setting
is separate from the repository and is not changed by deployment.

## Owner-approved persistent Caddy installation

**Prepared locally only; no server changes or authorization are implied.**
Production deployment is blocked until the owner sets the production
`CADDY_PERSISTENT_INSTALL_APPROVED=true` variable after completing this setup.
Review the service/container startup command, real config path, filesystem
mounts, file ownership, Caddy admin endpoint exposure and restart recovery.
This implementation supports the startup file `/etc/caddy/Caddyfile`,
`/usr/bin/caddy` and `/usr/bin/node` on Linux. It requires atomic rename inside
`/etc/caddy`; a file-level bind mount/symlink, imported mutable config tree, or
different container/service path requires a separately reviewed adaptation.
Never enable `--resume` or an autosaved temporary configuration in place of
the verified startup file. Verify that a service restart reads that exact file.

Provisioning is a **manual privileged owner operation**, not a CI step:

If the original deployment login is forgotten, manually run **Inspect persistent
Caddy readiness**. It uses the existing protected SSH connection for read-only
checks and reports only the numeric deployment UID, supported-path readiness and
helper permission, never keys, hostnames, usernames or Caddyfile contents. An
administrator can privately resolve that UID with `getent passwd UID` on the
server. This identifies the existing account; it does not grant administrator
access or provision the helper.

1. Retain a private, independently accessible recovery copy of the actual
   startup configuration and service definition. Approve a maintenance/recovery
   window and check that the config contains only the supported site layout.
2. Install the reviewed `scripts/install-caddy-config.mjs` and
   `scripts/update-caddy-csp.mjs` together in
   `/usr/local/libexec/shortbits-caddy/`, owned by `root:root`, mode `0644`.
   Their directory and all parent directories must be root-owned and not
   writable by the deployment user/group/others. Use trusted system binaries;
   the deploy account must not be able to replace Node, Caddy or either module.
   The installed updater is the policy pin: update it only after owner review
   when a later release changes the scoped transformation.
3. Install `/usr/local/sbin/shortbits-caddy-install` as root-owned mode `0755`,
   with exactly:

   ```sh
   #!/bin/sh
   exec /usr/bin/env -i PATH=/usr/bin:/bin HOME=/root /usr/bin/node /usr/local/libexec/shortbits-caddy/install-caddy-config.mjs
   ```

4. Use `visudo` to grant the deployment account **only** the exact no-argument
   command (replace `DEPLOY_ACCOUNT` with the actual account):

   ```sudoers
   Defaults:DEPLOY_ACCOUNT env_reset
   DEPLOY_ACCOUNT ALL=(root) NOPASSWD: NOSETENV: /usr/local/sbin/shortbits-caddy-install ""
   ```

   Do not grant arbitrary `cp`, `install`, shell, Node, `systemctl`, or Caddy
   commands. Give the deploy account approved read-only access to the startup
   Caddyfile and existing static-site write access, not config-directory writes.
   The startup file must be root-owned, singly linked, regular and not
   group/world writable. Keep the Caddy admin endpoint inaccessible to the
   deploy account; otherwise direct transient reloads could bypass this gate.

The workflow sends original/candidate JSON over SSH stdin, not an uploaded
executable. The fixed helper locks releases and recomputes its trusted updater,
rejects arbitrary directives and stale originals, stages exclusive files in
`/etc/caddy`, validates the candidate, compares the startup file again, atomically
persists and syncs, compares bytes, validates the saved file, then reloads **only
that saved path**. It compares again after reload. Any installation/comparison/
validation/reload failure attempts to atomically restore the persisted original,
compare, validate and reload that saved original. A release always fails on
these errors; an unverifiable rollback explicitly requires owner recovery.
There is no success fallback through a temporary Caddy admin-API reload.
Root-only staging ownership plus the fixed policy pin limits the approved
operation; it is not permission to install caller-supplied arbitrary config.

Failed operations retain any surviving `.shortbits-original`/
`.shortbits-candidate` recovery evidence in `/etc/caddy`. Stop and investigate
before owner-approved cleanup/retry; never blindly remove a live lock or
override failed comparisons. A killed helper can also leave
`.shortbits-release.lock`. Existing Caddy content, media/Turnstile CSP origins,
custom file-server options and unrelated site blocks are preserved; unsupported
layouts fail rather than being rewritten.

## Optional live blog RSS

This is a separate opt-in rollout. Until approval, `/blog/feed.xml` serves the
generated static snapshot. RSS adds no schema migration, secret, service-role
access or editorial changes. The prepared function and shared serializer were
integrated independently of stale Admin/changelog changes.

After review, use the repository variable `BLOG_LIVE_RSS_ENABLED=true` for both
Supabase and production jobs (do not shadow it inconsistently in environments).
The workflow deploys `blog-feed --no-verify-jwt` and generates the scoped proxy
candidate with `enableLiveRss=true`. The persistent installer must already be
approved and provisioned. The direct function uses platform `SUPABASE_URL` and
`SUPABASE_ANON_KEY`, rejects private keys, and queries only the existing eligible
`site_blog_public_posts` projection, using database time for due schedules.
Never forward visitor Authorization, Cookie or apikey to the database.

For a manual reviewed candidate, run
`node scripts/update-caddy-csp.mjs <candidate> --enable-live-rss`.
The managed `handle /blog/feed.xml` rewrites only that path to the existing
Supabase `/functions/v1/blog-feed`, sets its upstream Host and strips caller
credentials. Ordinary updates preserve the exact managed block; altered or
unrelated routing fails closed. It never falls back to the snapshot on a
function/backend outage.

Before approving activation, verify direct endpoint XML, public-only content,
stable canonical GUIDs/categories, GET/HEAD/ETag and the persistent startup
route using an approved owner test/restart plan. Configure Cloudflare to honor
`public, max-age=0, must-revalidate` and not serve stale `/blog/feed.xml`.
The function performs a successful fresh public query before 200/304; failures
return 503/no-store. Reader polling remains outside the site's control.
The static feed remains an explicit rollback only: regenerate its snapshot,
then remove the managed proxy through an owner-reviewed persisted config change.
Setting the opt-in variable false alone intentionally does not remove an
already installed proxy. This local work performs none of those live checks.
