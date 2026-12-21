# Development and validation

[Wiki home](https://github.com/BitsofBitsofBitsofBits/shortbits.net/wiki) | [Source repository](https://github.com/BitsofBitsofBitsofBits/shortbits.net)

## Local static server

The public site is dependency-free. Serve the directory with any static server:

```powershell
python -m http.server 8000
```

Then open `http://localhost:8000`.

Opening `index.html` directly also works for most development, but a local HTTP
server more closely matches production behavior.

## Validation and production builds

Use Node 22.19 or later, then:

```powershell
npm ci --ignore-scripts
npm test
npm run validate
npm run build
node scripts/validate-site.mjs --root .site-build
npx playwright install chromium
npm run test:browser
node scripts/resume-browser.mjs --root .site-build
node scripts/career-dates-browser.mjs --root .site-build
node scripts/social-links-browser.mjs --root .site-build
node scripts/hardware-layout-browser.mjs --root .site-build
node scripts/creators-browser.mjs --root .site-build
node scripts/media-player-browser.mjs --root .site-build
node scripts/nowplaying-browser.mjs --root .site-build
node scripts/youtube-extension-browser.mjs
node scripts/aero-variants-browser.mjs --root .site-build
node scripts/theme-collection-browser.mjs --root .site-build
node scripts/theme-picker-browser.mjs --root .site-build
node scripts/pride-themes-browser.mjs --root .site-build
node scripts/desktop-workspaces-browser.mjs --root .site-build
node scripts/messages-browser.mjs --root .site-build
node scripts/critical-css-browser.mjs --root .site-build
node scripts/online-demand-browser.mjs --root .site-build
node scripts/professional-header-browser.mjs --root .site-build
node scripts/admin-client-browser.mjs --root .site-build
node scripts/page-startup-browser.mjs --root .site-build
npm run audit
```

The unpacked-extension check requires Playwright's bundled Chromium rather
than branded Chrome. CI explicitly installs it with
`npx playwright install --with-deps chromium`. The extension check uses real
extension contexts with fixture YouTube playback and intercepted service
responses; it does not publish personal viewing data.

Message-browser snapshot assertions pause only the `updateMessage` timer chain
while reading quote and author text, including after cached reloads and
Mistype correction. Tests advance deletion ticks explicitly, avoiding a race
where animation erases the final Unicode grapheme before an assertion.
Other live widgets and production animation behavior are unchanged.

Keyboard and screen-reader support is always available, without an accessibility
toggle or first mouse click. Online initializes controls after first contentful
paint; early Ctrl/Cmd+K is queued while native navigation, reading keys, browser
shortcuts, and Tab remain available. Static main content is not marked busy
while enhancement scripts initialize. A skip link targets the main landmark.
The terminal exposes complete quote/author text to assistive technology while
visual typing remains decorative; automatic rotation is not a live announcement.
Terminal character commands and Easter-egg sequences require terminal focus.
Tab leaves the terminal; Ctrl+Space completes commands. Window activation follows
keyboard focus, Escape closes that window, and closing restores visible focus.
Keyboard navigation skips the decorative boot sequence, which also restores
focus when it finishes or when runtime initialization fails. Waiting for slow
enhancements cannot hold the page inert for more than 900ms.
Run `node scripts/keyboard-startup-browser.mjs --root .site-build` to exercise
first-visit startup with a delayed script, no-click Ctrl/Cmd+K, skip links,
accessible message snapshots, native keys, and window focus at desktop/mobile
widths. Automated checks cover semantics and keyboard behavior, not actual
speech output; manual NVDA/VoiceOver testing remains important.

Online's core navigation/window shell and contact controls do not wait for
optional feature scripts. Windows load their ordered shared dependencies before
opening; optional network failures have scoped retry feedback, while partial
execution/timeouts require a safe reload. Media and the featured-project
enhancement load when visible; a hidden project snapshot still checks live data
so publishing a project does not require rebuilding first.

The build inlines default first-screen CSS and emits versioned first-screen
styles for other themes. Theme startup selects the stored/seasonal theme before
paint; feature controls load the complete cascade before their first action.
No-JavaScript retains the complete stylesheet. The critical-CSS browser check
compares computed first-paint styles against the full cascade across themes and
mobile/desktop widths, rather than asserting only a byte-size target.
`BITS_UI_TICKER` shares compatible one-second clocks and suspends subscriptions
when their UI is hidden, minimized, offscreen, disconnected or in a hidden tab.
Resume callbacks use actual elapsed time, not accumulated timer ticks.

Admin's exact Supabase client dependency is pinned in the lockfile and bundled
by `scripts/build-admin-client.mjs` into a same-origin browser asset during every
site build. Source-only dependency updates must regenerate the bundle; no CDN
fallback is used. The approved grouped optimization notes are promoted to
`releases/changelog.json` for release 2.0.8. Existing publication receipts and
historical notes remain intact. Optional RSS activation remains off; owner-only
policy enforcement was separately approved after private identity and recovery
verification and is tracked at its actual applied migration version.

Run `node --test scripts/blog-views.test.mjs scripts/blog-client.test.mjs scripts/build-content.test.mjs`
for anonymous blog views: database permissions/publication, daily receipt
deduplication, browser storage/privacy/failure handling, and both reader routes.

Local and post-deployment Lighthouse audits share `scripts/audit-site.mjs`.
For live checks, run
`node scripts/audit-site.mjs --url https://www.shortbits.net --enforce --median-lcp`.
The post-deployment audit runs three independent measurements for each page and
device and enforces the 2.5-second LCP budget against their median. Other budgets
continue to use the first report. The three-run option increases audit duration;
local and pre-deployment audits use one measurement unless `--median-lcp` is passed.
All mobile page audits save their trace and DevTools network log, including
Professional (not only Online). If the pre-deployment performance step fails,
CI saves CPU profiles for both Online and Professional under
`lighthouse-reports/profiles/`. To profile either page directly, use
`node scripts/profile-startup.mjs --page professional --output lighthouse-reports/profiles/professional.cpuprofile`.
These profiles supplement Lighthouse's simulated mobile metrics; they do not
replace its thresholds or measurement settings.
For an intermittent live-only failure, run the **Diagnose live startup CPU**
workflow and select Online or Professional. Its isolated Linux runner captures
three fresh browser processes, including the first process before other browser
checks warm that runner. Profiles use Lighthouse's mobile viewport, device scale,
user agent, and 4x CPU slowdown, but do not simulate its network or replace the
production performance gate. Raw profiles are retained as `live-startup-cpu`.
Each page/device audit gets at most three attempts, but only for the observed
`NO_NAVSTART` trace-recording error or Chrome's `Target.getTargetInfo` missing-session
crash. Each retry starts a fresh Lighthouse process and waits briefly. Low measured
scores, page errors, and other failures are not retried. The existing performance
(90), accessibility/SEO (100), LCP (2.5 seconds), and CLS (0.1) budgets remain enforced.
Original reports and saved traces are retained under `lighthouse-reports/attempts/`;
additional measurements and their attempts are retained under `lighthouse-reports/samples/`.
The summary lists all LCP measurements and their median. Missing or invalid LCP
samples fail the median audit; other missing scores are shown as `N/A`, and exhausted
runner retries still fail the job. Pre-deployment
budgets and the separate deployed-site health checks remain enabled.

Professional builds inline the complete minified page CSS (with a 128 KiB
uncompressed guard), consolidate ordered theme initialization, and bundle
enhancements without changing their order. Enhancement execution follows first
contentful paint, as on Online, so the static profile remains readable while
live data loads. Dynamic theme styles remain lazy and existing preferences apply
before paint. The featured project is also rendered at build time using the same
safe renderer as live refresh; offline builds use a published fixture.
`page-startup-browser.mjs` verifies paint without enhancements, stable theme
hydration, and featured-project refresh, outage, and unpublishing behavior.
The hidden file explorer waits until it opens before rendering and initializing
locale-aware sorting; the startup browser check covers that first interaction.
Generated pages use a 64x64 tab icon with an 8 KiB regression budget rather than
downloading the full-resolution artwork. The original image remains available
at its existing URL for content and other uses. The smaller icon preserves the
artwork and is checked in, so deployment needs no additional image tooling.
On Online, the full stylesheet starts disabled (print media alone still
downloads it). Stylesheet activation and enhancement initialization follow
first contentful paint and a decoded primary portrait's paint opportunity.
Pointer/launcher/form actions and explicit window links start initialization immediately and
retain the existing queued-action replay; a slow image never blocks requested
controls. Image decode failures are logged and release initialization normally.

`npm run build` requires an empty output directory, copies only public site
assets, fetches published posts and enabled public career data, generates static content, versions local CSS/JS
URLs, and writes Brotli/gzip sidecars. Public Supabase configuration is read from
`shared/scripts/supabase-config.js`; optional `SUPABASE_URL` and `SUPABASE_ANON_KEY` overrides
must be public credentials, never service-role secrets. Failed content fetches
fail the build rather than deploying an empty archive or an incomplete resume snapshot.

The printable resume is rendered during deployment using the same DOM renderer
as the browser, so its saved content is visible immediately, including without
JavaScript or with slow/unavailable live data. Background checks bypass the
five-minute shared cache. New data is applied only after clicking "Update resume";
printing always uses the version currently visible. Failed or incomplete checks
leave the saved version intact and display an explicit status. Email and phone
links remain runtime-only and are not injected into the generated HTML.
Experience date ranges are also stored on their rendered period elements.
The shared formatter refreshes derived durations without replacing the saved
career content or requiring the explicit data-update button. The offline
snapshot includes the duration calculated at build time; a saved PDF is static.
`career-dates.test.mjs` verifies month arithmetic and refresh events, and
`career-dates-browser.mjs` advances the browser clock across a month boundary
on all three career views and exercises Admin date controls and validation.
The clock test uses a non-UTC browser timezone so UTC month rollover is tested
independently of the site's separate local-midnight theme reload.
The same browser check verifies shared Skills rendering, removal of per-role
technology lists, authoritative empty publishing states, and Admin skill-group
editing, disabling, and removal. Skills are required public career data: a
failed Skills fetch fails the snapshot build instead of publishing a partial
résumé. Migration and backup tests verify private drafts stay private and
Skills are restored atomically with the other editorial content.
The focused resume browser check verifies two-page PDF output with six
representative career entries, long headlines, aligned contact details and
dates, section-heading break rules, and preserved mobile screen styling.
It runs at mobile/desktop widths with JavaScript enabled and disabled.

Styles are minified with esbuild only in the staged output; source stylesheets
remain unchanged for authoring. The online page's four shared stylesheets are
bundled in their original cascade order into one stylesheet. A smaller, generated
subset for initially visible content and boot controls is inlined so first paint
does not wait for desktop, game, and Admin rules. The full stylesheet downloads
without blocking the initial render; interactive controls wait for it to load,
with explicit failure/timeout reporting. A noscript stylesheet preserves the
non-JavaScript view. Browser checks compare first-paint and fully loaded styles
across standard themes and color schemes. The printable
resume's minified CSS is inlined (including print rules), with an 8 KiB build
limit to prevent unbounded HTML growth. Both validation and deployment install
the pinned build dependencies with `npm ci --ignore-scripts`.
The online page's calendar, initial theme, and boot scripts are concatenated
in their original order and minified into one blocking startup request.
They remain classic scripts with shared globals, not isolated modules.

For an offline content build, use
`node scripts/build-site.mjs --output <empty-directory> --input scripts/fixtures/blog-posts.json`.
This also uses `scripts/fixtures/resume-data.json` for the career snapshot;
override it with `--resume-input <fixture.json>` when testing other resume data.
Pass that directory to validation, browser smoke, and `scripts/audit-site.mjs`
with `--root`. On Windows with Edge installed, set
`$env:BITS_BROWSER_CHANNEL = "msedge"` for browser smoke and
`$env:CHROME_PATH = "C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe"`
for Lighthouse. Browser smoke uses mocked live services and never sends
messages, publishes content, or modifies production data; real third-party
integrations still require deployment-time verification.

The online About clock creates its timezone formatters only while its desktop
window is visible, rather than doing expensive timezone initialization at startup
or updating a hidden clock every second. Opening it or restoring visibility
refreshes the clock immediately.
The online build tooltip uses an unambiguous UTC timestamp without initializing
locale/date formatting during startup; malformed timestamps are reported rather
than displayed as a successful deployment label.
The fixed uppercase ASCII theme catalog is sorted without locale initialization.
Tests verify identical alphabetical ordering across the complete catalog.

Message-catalog refresh yields between settings retrieval, first-use calendar
validation, catalog retrieval, atomic application, and cache persistence, so
independent initialization work does not accumulate in one microtask checkpoint.
Bundled messages remain active until a complete snapshot is ready. Calendar-day
selection happens after the pre-fetch yields, including across configured midnight.

To compare source and optimized online styles across the theme catalog at
mobile and desktop widths, run
`node scripts/style-optimization-browser.mjs --root <build-directory>`.
This offline check waits for experimental layout assets and uses reduced motion
to avoid differences caused by adaptive frame-rate detection.

The local mobile online-page audit and all production mobile audits retain their
Lighthouse traces and DevTools network logs in the report artifact to diagnose
runner-specific blocking tasks.
Validation pins Ubuntu 24.04 and uses the runner's preinstalled Chrome for
browser checks. Failed performance budgets also log a sampled startup CPU
profile; this diagnostic does not change or bypass the performance gate.
To profile the deployed page directly and retain raw CPU samples, run
`node scripts/profile-startup.mjs --url https://www.shortbits.net/online/ --output startup.cpuprofile`.
Omit `--url` and use `--root <build-directory>` to profile a staged build instead.

## Maintaining this Wiki

The versioned Wiki sources live in [`docs/wiki/`](https://github.com/BitsofBitsofBitsofBits/shortbits.net/tree/main/docs/wiki).
Edit those files with the site documentation, then publish their Markdown files
to the separate [GitHub Wiki repository](https://github.com/BitsofBitsofBitsofBits/shortbits.net.wiki.git). The site deployment
workflow does not publish Wiki changes.

To publish an update from the repository root, clone the Wiki into a separate
directory outside the source checkout, copy the source pages, review, commit,
and push:

```powershell
git clone https://github.com/BitsofBitsofBitsofBits/shortbits.net.wiki.git ..\shortbits-wiki
Copy-Item -Path .\docs\wiki\*.md -Destination ..\shortbits-wiki
git -C ..\shortbits-wiki diff --check
git -C ..\shortbits-wiki diff --stat
git -C ..\shortbits-wiki add -- "*.md"
git -C ..\shortbits-wiki commit -m "Update site documentation"
git -C ..\shortbits-wiki push
```

Use an existing Wiki clone instead of cloning again for later updates, and pull
it before copying. Review any conflicts with direct Wiki edits before publishing.
When removing or renaming a page, explicitly remove its old file from the Wiki
clone too; copying files alone does not remove retired pages. Keep Home and the
sidebar in sync with page names. Publish new source commits before relying on
their source links from the Wiki.
