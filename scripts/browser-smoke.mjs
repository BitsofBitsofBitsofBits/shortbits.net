import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { createRequire } from "node:module";
import { chromium } from "playwright";
import { startSiteServer } from "./site-server.mjs";

const require = createRequire(import.meta.url);
const axePath = require.resolve("axe-core/axe.min.js");
const resumeFixture = JSON.parse(await readFile(new URL("./fixtures/resume-data.json", import.meta.url), "utf8"));
const featuredFixture = JSON.parse(await readFile(new URL("./fixtures/featured-project.json", import.meta.url), "utf8"));
const args = process.argv.slice(2);
const rootIndex = args.indexOf("--root");
const root = resolve(rootIndex < 0 ? ".site-build" : args[rootIndex + 1]);
const server = await startSiteServer(root);
let browser;
const errors = [];
try {
  assert.equal((await fetch(`${server.origin}/?choose`)).status, 200, "Test server must be responsive");
  browser = await chromium.launch({
    ...(process.env.BITS_BROWSER_CHANNEL ? { channel: process.env.BITS_BROWSER_CHANNEL } : {}),
    headless: true,
  });
  for (const width of [390, 1440]) {
    const context = await browser.newContext({ viewport: { width, height: 900 } });
    const blogViews = [];
    await context.route(/cloudflareinsights|challenges\.cloudflare|lanyard\.rest/, (route) => route.abort());
    await context.route("**/rest/v1/**", async (route) => {
      const request = route.request();
      const name = new URL(request.url()).pathname.split("/").pop();
      let data = [];
      if (name === "site_resume_profile") data = [{
        id: "primary", enabled: true, location: "Carbondale, Kansas, US",
        availability: "Available for professional conversations", updated_at: "2026-10-22T00:00:00Z",
        headline: "IT Support & Systems", summary: "Practical support and dependable systems.",
      }];
      if (name === "site_resume_entries") data = [{
        position: 1, role: "IT Technician", organization: "Independent test fixture",
        period: "2024 - Present", summary: "Support and systems administration.", technologies: "PowerShell, Windows",
      }];
      if (name === "site_resume_skills") data = resumeFixture.skills;
      if (name === "site_featured_project") data = [featuredFixture];
      if (name === "site_blog_public_posts") {
        const slug = new URL(request.url()).searchParams.get("slug")?.slice(3);
        data = JSON.parse(await readFile(new URL("./fixtures/blog-posts.json", import.meta.url), "utf8"))
          .filter((post) => post.published && Date.parse(post.published_at) <= Date.now() && (!slug || post.slug === slug));
      }
      if (name === "record_site_analytics" || name === "hardware_watch") data = null;
      if (name === "get_blog_post_views") {
        blogViews.push(request.postDataJSON());
        data = 1;
      }
      await route.fulfill({ status: 200, contentType: "application/json", headers: { "Access-Control-Allow-Origin": "*" }, body: JSON.stringify(data) });
    });
    await context.route("**/functions/v1/**", (route) => route.fulfill({
      status: 503, contentType: "application/json", headers: { "Access-Control-Allow-Origin": "*" },
      body: JSON.stringify({ error: "Service unavailable in offline smoke test" }),
    }));
    await context.addInitScript(() => {
      sessionStorage.setItem("bits-boot-seen-v1", "true");
      localStorage.removeItem("bits-site-choice");
      window.__testLayoutShift = 0;
      new PerformanceObserver((list) => {
        for (const entry of list.getEntries()) if (!entry.hadRecentInput) window.__testLayoutShift += entry.value;
      }).observe({ type: "layout-shift", buffered: true });
    });
    const page = await context.newPage();
    page.on("pageerror", (error) => errors.push(`${width}px: ${error.message}`));
    await page.route(`${server.origin}/missing-bits-check`, async route => route.fulfill({
      status: 404, contentType: "text/html", body: await readFile(resolve(root, "404.html"), "utf8"),
    }));
    for (const path of [
      "/?choose", "/online/", "/professional/", "/professional/resume/",
      "/projects/", "/projects/homelab/", "/projects/shortbits/", "/blog/",
      "/blog/articles/first-lab-notes/", "/privacy/", "/missing-bits-check",
    ]) {
      await page.goto(`${server.origin}${path}`, { waitUntil: "networkidle" });
      await page.addScriptTag({ path: axePath });
      const violations = await page.evaluate(async () => (await axe.run(document, {
        runOnly: { type: "tag", values: ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"] },
      })).violations.map((violation) => ({ id: violation.id, nodes: violation.nodes.map((node) => node.target) })));
      assert.deepEqual(violations, [], `${width}px ${path}: accessibility violations`);
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 2), `${width}px ${path}: horizontal overflow`);
      if (path !== "/missing-bits-check") {
        const mobileMenu = page.locator("#profile-menu-toggle");
        const revealMenu = await mobileMenu.isVisible();
        if (revealMenu) await mobileMenu.click();
        const navigation = page.locator('nav.public-nav[aria-label="Public sections"]');
        for (const href of ["/professional/", "/online/", "/projects/", "/blog/", "/?choose", "/privacy/"]) {
          assert.equal(await navigation.locator(`a[href="${href}"]`).isVisible(), true,
            `${width}px ${path}: ${href} is discoverable`);
        }
        if (revealMenu) await page.keyboard.press("Escape");
      }
      if (path === "/online/") {
        const chrome = await page.evaluate(() => {
          const footer = document.querySelector("#interface-shell > footer");
          const nav = footer.querySelector(".online-public-nav");
          const style = getComputedStyle(nav);
          return {
            footerHeight: footer.getBoundingClientRect().height,
            footerFont: getComputedStyle(footer).fontSize,
            navFont: style.fontSize,
            navMargin: style.margin,
            linkHeights: [...nav.querySelectorAll("a")].map(link => link.getBoundingClientRect().height),
            commands: [...document.querySelector("#app-menu-bar .app-menu-popup").children]
              .map(command => command.getAttribute("data-window-target")),
          };
        });
        assert.equal(chrome.navFont, chrome.footerFont, "Online navigation inherits the compact footer typography");
        assert.equal(chrome.navMargin, "0px", "Article navigation spacing must not inflate the Online footer");
        assert.ok(chrome.footerHeight <= (width > 900 ? 64 : 150), `${width}px Online footer is ${chrome.footerHeight}px tall`);
        assert.ok(chrome.linkHeights.every(height => height >= 24), "Compact footer links retain accessible target height");
        assert.deepEqual(chrome.commands, ["about-window", "filesystem-window", "source-window"],
          "Online File menu retains its three native commands");
        const profileLink = page.locator(".online-public-nav a").first();
        await profileLink.focus();
        await page.keyboard.press("Tab");
        assert.equal(await page.evaluate(() => document.activeElement.getAttribute("href")), "/online/",
          "Compact public navigation remains keyboard navigable");
        assert.equal(await page.evaluate(() => document.activeElement.matches(":focus-visible")
          && getComputedStyle(document.activeElement).outlineStyle !== "none"), true,
        "Compact navigation retains a visible keyboard focus indicator");
        const largeTargets = await page.evaluate(() => {
          const previous = document.documentElement.dataset.largeControls;
          document.documentElement.dataset.largeControls = "on";
          const heights = [...document.querySelectorAll(".online-public-nav a")]
            .map(link => link.getBoundingClientRect().height);
          if (previous === undefined) delete document.documentElement.dataset.largeControls;
          else document.documentElement.dataset.largeControls = previous;
          return heights;
        });
        assert.ok(largeTargets.every(height => height >= 44), "Larger-controls preference still expands compact navigation");
      }
      if (path === "/missing-bits-check") {
        assert.equal(await page.locator("#not-found-bits").getAttribute("aria-hidden"), "true");
        assert.ok(await page.locator("#not-found-bits .falling-bit").count() > 0);
        assert.ok((await page.locator("#not-found-bits .falling-bit").allTextContents())
          .every(text => /^(404|4|0)$/.test(text)), "404 decoration uses only error-code particles");
        assert.equal(await page.locator("#not-found-bits .falling-bit").first().evaluate(bit => getComputedStyle(bit).animationName), "fall-bit");
        assert.ok(await page.locator(".error-window").evaluate(panel =>
          Number(getComputedStyle(panel).zIndex) > Number(getComputedStyle(document.querySelector("#not-found-bits")).zIndex)));
        const initialTransform = await page.locator("#not-found-bits .falling-bit").first().evaluate(bit => getComputedStyle(bit).transform);
        await page.waitForFunction(transform => {
          const bit = document.querySelector("#not-found-bits .falling-bit");
          return bit && getComputedStyle(bit).transform !== transform;
        }, initialTransform);
        assert.equal(await page.locator("#error-path").textContent(), "PATH: /missing-bits-check");
        await page.emulateMedia({ reducedMotion: "reduce" });
        await page.waitForFunction(() => document.querySelector("#not-found-bits").childElementCount === 0);
        assert.equal(await page.locator("#not-found-bits").isVisible(), false);
        await page.emulateMedia({ reducedMotion: "no-preference" });
        await page.waitForFunction(() => document.querySelector("#not-found-bits").childElementCount > 0);
        await page.evaluate(() => { document.documentElement.dataset.effects = "off"; });
        await page.waitForFunction(() => document.querySelector("#not-found-bits").childElementCount === 0);
      }
      if (path === "/online/") {
        const adminLink = page.locator("#interface-shell > footer > nav.public-nav a").last();
        assert.equal(await adminLink.textContent(), "ADMIN");
        assert.equal(await adminLink.getAttribute("href"), "/admin/");
        const picture = page.locator(".profile-picture");
        assert.ok(await picture.evaluate(img => img.complete && img.naturalWidth > 0), "Profile picture loads");
        assert.equal(await picture.getAttribute("src"), "/shared/images/profile.webp");
        assert.equal(await picture.getAttribute("fetchpriority"), "high");
        const portrait = await picture.boundingBox();
        const avatar = await page.locator("#avatar-wrap").boundingBox();
        const identity = await page.locator(".profile > .identity").boundingBox();
        assert.ok(portrait.x + portrait.width <= avatar.x, "Profile picture is left of the animated avatar");
        if (width <= 640) {
          assert.ok(identity.y >= Math.max(portrait.y + portrait.height, avatar.y + avatar.height),
            "Mobile profile text sits below the picture and avatar");
        } else {
          assert.ok(portrait.x + portrait.width <= identity.x && identity.x + identity.width <= avatar.x,
            "Desktop identity remains between the picture and animated avatar");
        }
        const reaction = await page.locator("#avatar-reaction").textContent();
        for (let poke = 0; poke < 3; poke++) await page.locator("#avatar-button").click();
        assert.notEqual(await page.locator("#avatar-reaction").textContent(), reaction,
          "Animated avatar still reacts to pokes");
        for (const theme of ["google", "m365", "youtube"]) {
          await page.locator("#interface-theme-select").selectOption(theme, { force: true });
          await page.waitForFunction(theme => {
            const sheet = document.querySelector("#bits-theme-stylesheet");
            return document.documentElement.dataset.interfaceTheme === theme
              && sheet?.href.includes(`/${theme}.css`) && sheet.sheet;
          }, theme);
          if (theme === "google") await page.locator(".google-panel-label").waitFor();
          const imageBox = await picture.boundingBox();
          const agentBox = await page.locator("#avatar-wrap").boundingBox();
          assert.ok(imageBox.x + imageBox.width <= agentBox.x,
            `${width}px ${theme}: profile picture stays left of the animated avatar`);
          assert.ok(await page.evaluate(() => {
            const panel = document.querySelector(".profile");
            return [...panel.children].every(child => {
              const box = child.getBoundingClientRect();
              const bounds = panel.getBoundingClientRect();
              return box.left >= bounds.left - 1 && box.right <= bounds.right + 1;
            });
          }), `${width}px ${theme}: header contents fit the profile panel`);
          assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 2),
            `${width}px ${theme}: no horizontal overflow`);
        }
        await page.locator("#interface-theme-select").selectOption("default", { force: true });
        await page.waitForFunction(() => document.documentElement.dataset.interfaceTheme === "default");
      }
      if (path === "/professional/resume/") {
        assert.equal(await page.locator("#resume-status").textContent(), "Saved resume is current.");
        assert.equal(await page.locator("#resume-refresh").isDisabled(), true);
      }
      if (path === "/blog/") {
        assert.equal(await page.locator("#blog-status").textContent(), "Archive synchronized.");
        assert.equal(blogViews.length, 0, "Archive impressions must not record views");
      }
      if (path === "/blog/articles/first-lab-notes/") {
        assert.equal(await page.locator("#blog-post-views").textContent(), "1 VIEW");
        assert.equal(blogViews.length, 1);
        assert.equal(blogViews[0].p_slug, "first-lab-notes");
        assert.ok(blogViews[0].p_token);
      }
      if (path === "/professional/") {
        const shift = await page.evaluate(() => window.__testLayoutShift);
        assert.ok(shift <= 0.1, `${width}px professional CLS ${shift} exceeds 0.1`);
        await page.locator('#contact-form input[name="name"]').focus();
        await page.locator('.contact-turnstile[data-state="error"]').waitFor();
        await page.route("https://challenges.cloudflare.com/turnstile/v0/api.js**", (route) => route.fulfill({
          status: 200, contentType: "text/javascript",
          body: `window.turnstile = {
            render: (slot, options) => { queueMicrotask(() => options.callback("test-token")); return 1; },
            remove: () => {}, reset: () => {}, getResponse: () => "test-token"
          }; window.bitsTurnstileReady();`,
        }));
        await page.locator(".contact-turnstile-retry").click();
        await page.locator('.contact-turnstile[data-state="verified"]').waitFor();
        await page.unroute("https://challenges.cloudflare.com/turnstile/v0/api.js**");
        console.log(`PASS ${width}px retryable contact verification`);
      }
      console.log(`PASS ${width}px ${path}: accessibility and overflow`);
    }
    const postRequest = page.waitForRequest(request => new URL(request.url()).pathname.endsWith("/site_blog_public_posts"));
    await page.goto(`${server.origin}/blog/post.html?slug=first-lab-notes`, { waitUntil: "networkidle" });
    const postQuery = new URL((await postRequest).url()).searchParams;
    assert.equal(postQuery.get("slug"), "eq.first-lab-notes");
    assert.equal(postQuery.get("published"), "eq.true");
    assert.equal(postQuery.get("published_at"), null, "The live projection uses server eligibility, not a second browser-clock cutoff");
    assert.equal(await page.locator("#blog-post").isVisible(), true);
    assert.equal(await page.locator("#blog-post-title").textContent(), "First lab notes");
    assert.equal(await page.locator("#blog-post-views").textContent(), "1 VIEW");
    assert.equal(blogViews.length, 2);
    assert.equal(blogViews[1].p_token, blogViews[0].p_token, "Static and live readers share the daily token");
    await page.goto(`${server.origin}/online/`, { waitUntil: "networkidle" });
    await page.waitForFunction(() => document.querySelector("#build-link")?.dataset.commit);
    assert.match(await page.locator("#build-link").getAttribute("title"), /^Deployed .* UTC$/);
    assert.equal(await page.evaluate(() => performance.getEntriesByType("resource").some((entry) => /\/online\/scripts\/arcade\.js/.test(entry.name))), false, "Arcade must not load before it is opened");
    await page.keyboard.press("Control+k");
    await page.addScriptTag({ path: axePath });
    const launcherViolations = await page.evaluate(async () => (
      await axe.run(document.querySelector("#bits-launcher"), {
        runOnly: { type: "tag", values: ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"] },
      })
    ).violations.map((violation) => violation.id));
    assert.deepEqual(launcherViolations, [], "Launcher dialog accessibility");
    await page.locator("#bits-launcher-search").fill("settings");
    await page.keyboard.press("Enter");
    await page.locator("#settings-window").waitFor({ state: "visible" });
    assert.ok(await page.evaluate(() => Boolean(document.activeElement.closest("#settings-window"))), "Opening a result must focus its window");
    await page.keyboard.press("Escape");
    await page.locator("#settings-window").waitFor({ state: "hidden" });
    await page.keyboard.press("Control+k");
    await page.locator("#bits-launcher-search").fill("no-such-bit-123");
    assert.equal(await page.locator("#bits-launcher-results button").count(), 0);
    await page.keyboard.press("Escape");
    assert.equal(await page.locator("#bits-launcher").evaluate((element) => element.open), false);
    await page.waitForFunction(() => document.activeElement.getClientRects().length > 0, undefined, { timeout: 5000 });
    if (width > 900) {
      await page.evaluate(() => window.BITS_DESKTOP_WINDOWS.open("arcade"));
      await page.waitForFunction(() => performance.getEntriesByType("resource").some((entry) => /\/online\/scripts\/arcade\.js/.test(entry.name)));
    }
    await page.goto(`${server.origin}/online/?window=about`, { waitUntil: "networkidle" });
    await page.locator("#about-window").waitFor({ state: "visible" });
    await page.waitForFunction(() => /\d/.test(document.querySelector("#operator-local-time").textContent));
    assert.match(await page.locator("#operator-age").textContent(), /^\d+Y \d+D/);
    await page.goto(`${server.origin}/professional/resume/`, { waitUntil: "networkidle" });
    await page.emulateMedia({ media: "print" });
    assert.equal(await page.locator(".public-nav").isVisible(), false, "Public navigation stays out of the printed resume");
    const pdf = await page.pdf({ format: "Letter" });
    assert.ok(pdf.length > 1000, "Printable résumé must produce a nonempty PDF");
    await page.emulateMedia({ media: "screen" });
    await page.route("**/rest/v1/site_resume_profile?**", async (route) => {
      await new Promise((resolveDelay) => setTimeout(resolveDelay, 1200));
      await route.fulfill({
        contentType: "application/json", headers: { "Access-Control-Allow-Origin": "*" },
        body: JSON.stringify([{
          headline: "An explicitly updated headline", summary: "Updated after deployment.",
          location: "Carbondale, Kansas, US", updated_at: "2026-10-23T00:00:00Z",
        }]),
      });
    });
    await page.goto(`${server.origin}/professional/resume/`, { waitUntil: "domcontentloaded" });
    assert.equal(await page.locator(".resume-sheet").evaluate((element) => element.classList.contains("is-loading")), false);
    await page.locator("#resume-summary").waitFor({ state: "visible" });
    assert.equal(await page.locator("#resume-summary").textContent(), "Practical support and dependable systems.");
    await page.waitForFunction(() => !document.querySelector("#resume-refresh").disabled);
    assert.equal(await page.locator("#resume-headline").textContent(), "IT Support & Systems");
    assert.ok(await page.evaluate(() => window.__testLayoutShift <= 0.1), `${width}px resume update prompt CLS`);
    await page.locator("#resume-refresh").click();
    assert.equal(await page.locator("#resume-headline").textContent(), "An explicitly updated headline");
    assert.equal(await page.locator("#resume-refresh").isDisabled(), true);
    await page.emulateMedia({ media: "print" });
    assert.equal(await page.locator("#resume-summary").textContent(), "Updated after deployment.");
    await page.emulateMedia({ media: "screen" });
    await page.unroute("**/rest/v1/site_resume_profile?**");
    await page.route("**/rest/v1/site_resume_education?**", (route) => route.fulfill({
      status: 503, contentType: "application/json", headers: { "Access-Control-Allow-Origin": "*" }, body: "{}",
    }));
    await page.goto(`${server.origin}/professional/resume/`, { waitUntil: "networkidle" });
    assert.match(await page.locator("#resume-status").textContent(), /incomplete/);
    assert.equal(await page.locator("#resume-refresh").isDisabled(), true);
    assert.equal(await page.locator("#resume-summary").textContent(), "Practical support and dependable systems.");
    await page.unroute("**/rest/v1/site_resume_education?**");
    await page.route("**/rest/v1/site_resume_profile?**", (route) => route.abort());
    await page.goto(`${server.origin}/professional/resume/`, { waitUntil: "networkidle" });
    assert.match(await page.locator("#resume-status").textContent(), /failed/);
    assert.equal(await page.locator("#resume-summary").isVisible(), true);
    assert.equal(await page.locator("#resume-refresh").isDisabled(), true);
    await page.unroute("**/rest/v1/site_resume_profile?**");
    const noScript = await browser.newContext({ javaScriptEnabled: false, viewport: { width, height: 900 } });
    const staticResume = await noScript.newPage();
    await staticResume.goto(`${server.origin}/professional/resume/`);
    assert.equal(await staticResume.locator("#resume-summary").isVisible(), true);
    await staticResume.emulateMedia({ media: "print" });
    assert.ok((await staticResume.pdf({ format: "Letter" })).length > 1000);
    await staticResume.emulateMedia({ media: "screen" });
    await staticResume.goto(`${server.origin}/?choose`);
    for (const href of ["/professional/", "/online/", "/projects/", "/blog/", "/professional/resume/", "/privacy/"]) {
      assert.equal(await staticResume.locator(`.chooser-resources a[href="${href}"]`).isVisible(), true,
        "Important content is discoverable through static links without JavaScript");
    }
    await staticResume.locator('.chooser-resources a[href="/projects/"]').click();
    await staticResume.locator('h2 a[href="/projects/homelab/"]').click();
    assert.equal(await staticResume.locator("#case-study h1").isVisible(), true);
    await staticResume.goto(`${server.origin}/blog/`);
    await staticResume.locator('#blog-post-list a[href="/blog/articles/first-lab-notes/"]').click();
    assert.equal(await staticResume.locator("#blog-post h1").textContent(), "First lab notes");
    const structured = JSON.parse(await staticResume.locator("script[data-seo]").textContent());
    assert.equal(structured["@graph"].find(item => item["@type"] === "BreadcrumbList").itemListElement.length, 3);
    await staticResume.locator('.public-nav a[href="/privacy/"]').click();
    assert.equal(await staticResume.locator("#privacy-content h1").textContent(), "Privacy");
    await staticResume.locator('.public-nav a[href="/professional/"]').click();
    assert.equal(await staticResume.locator("#profile-heading").isVisible(), true);
    await noScript.close();
    console.log(`PASS ${width}px immediate resume snapshot, explicit update, offline/partial data, no-JS and print`);
    console.log(`PASS ${width}px crawlable project/blog links and static article structured data without JavaScript`);
    await page.route(/\/admin\/scripts\/admin\.js(?:\?|$)/, (route) => route.fulfill({
      contentType: "text/javascript", body: "/* Admin writes disabled in the offline publishing-status test. */",
    }));
    await page.goto(`${server.origin}/admin/#/blog`, { waitUntil: "networkidle" });
    const savedPosts = JSON.parse(await readFile(new URL("./fixtures/blog-posts.json", import.meta.url), "utf8"));
    await page.evaluate(async (posts) => {
      document.querySelector("#login-view").hidden = true;
      document.querySelector("#inbox-view").hidden = false;
      window.dispatchEvent(new CustomEvent("admin:authenticated"));
      await window.BITS_PUBLISHING_UI.update(posts);
    }, savedPosts);
    await page.locator('#blog-editor [data-admin-subsection="publishing"]').click();
    await page.locator('#blog-deployment-status[data-state="success"]').waitFor();
    const pendingPosts = savedPosts.filter((post) => post.slug !== "safe-markdown").map((post) => (
      post.slug === "first-lab-notes" ? { ...post, title: `${post.title} updated` } : post
    ));
    pendingPosts.push({ ...savedPosts[0], slug: "new-browser-post" });
    await page.evaluate((posts) => window.BITS_PUBLISHING_UI.update(posts), pendingPosts);
    assert.match(await page.locator("#blog-deployment-status").textContent(), /1 new, 1 changed, 1 removed/);
    assert.match(await page.locator("#blog-deployment-details").textContent(), /Static copies remain public until deployment removes them: safe-markdown/);
    assert.match(await page.locator("#blog-deployment-details").textContent(), /scheduled post/);
    await page.addScriptTag({ path: axePath });
    const publishingViolations = await page.evaluate(async () => (
      await axe.run(document.querySelector("#blog-editor"), {
        runOnly: { type: "tag", values: ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"] },
      })
    ).violations.map((violation) => violation.id));
    assert.deepEqual(publishingViolations, [], "Publishing status accessibility");
    await page.route("**/blog/content-manifest.json?*", (route) => route.fulfill({ status: 503, body: "Unavailable" }));
    await page.evaluate((posts) => window.BITS_PUBLISHING_UI.update(posts), savedPosts);
    assert.equal(await page.locator("#blog-deployment-status").getAttribute("data-state"), "error");
    assert.equal(await page.locator("#blog-deployment-refresh").isDisabled(), false);
    await page.unroute("**/blog/content-manifest.json?*");
    await page.evaluate((posts) => window.BITS_PUBLISHING_UI.update(posts), savedPosts);
    assert.equal(await page.locator("#blog-deployment-status").getAttribute("data-state"), "success");
    await page.evaluate(() => window.BITS_PUBLISHING_UI.clear());
    assert.equal(await page.locator("#blog-deployment-refresh").isDisabled(), true);
    assert.equal(await page.locator("#blog-deployment-details li").count(), 0);
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 2), "Publishing status must not overflow");
    console.log(`PASS ${width}px read-only publishing status: synchronized, pending, scheduled, error/retry, and sign-out reset`);
    const runtimeScript = /\/online\/scripts\/script\.js(?:\?|$)/;
    await page.route(runtimeScript, (route) => route.abort("failed"));
    await page.goto(`${server.origin}/online/`, { waitUntil: "domcontentloaded" });
    await page.locator('html[data-runtime="error"]').waitFor();
    await page.locator("#bits-runtime-retry").waitFor({ state: "visible" });
    await page.unroute(runtimeScript);
    await page.locator("#bits-runtime-retry").click();
    await page.locator('html[data-runtime="ready"]').waitFor();
    console.log(`PASS ${width}px explicit startup failure and safe retry`);
    console.log(`PASS ${width}px launcher, linked windows, lazy arcade, résumé PDF`);
    await context.close();
    for (const choice of ["online", "professional"]) {
      const remembered = await browser.newContext({
        viewport: { width, height: 900 },
        storageState: { cookies: [], origins: [{
          origin: server.origin, localStorage: [{ name: "bits-site-choice", value: choice }],
        }] },
      });
      await remembered.route(/supabase\.co|cloudflareinsights|challenges\.cloudflare|lanyard\.rest/, route => route.abort());
      const journey = await remembered.newPage();
      await journey.goto(`${server.origin}/`, { waitUntil: "domcontentloaded" });
      await journey.waitForURL(`${server.origin}/${choice}/`);
      for (const path of ["/blog/", "/projects/", "/privacy/"]) {
        await journey.goto(`${server.origin}${path}`, { waitUntil: "domcontentloaded" });
        assert.equal(new URL(journey.url()).pathname, path, "Shared public pages do not force a remembered profile");
        await journey.locator('.public-nav a[href="/?choose"]').click();
        await journey.locator("#chooser-heading").waitFor({ state: "visible" });
        assert.equal(new URL(journey.url()).pathname, "/");
        assert.equal(await journey.evaluate(() => localStorage.getItem("bits-site-choice")), choice);
      }
      await remembered.close();
      console.log(`PASS ${width}px remembered ${choice}: explicit profile chooser from blog, projects, and privacy`);
    }
  }
  assert.deepEqual(errors, [], "Uncaught browser errors");
  console.log("Browser smoke checks passed. Third-party verification and live data are mocked; production integration still requires manual verification.");
} finally {
  if (browser) await browser.close();
  await server.close();
}
