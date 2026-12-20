(() => {
  const root = document.documentElement;
  const deferred = [...document.querySelectorAll('script[type="application/x-bits-runtime"][src]')];
  const featureFiles = {
    content: ["career-format.js", "career-data.js", "featured-project.js", "content.js"],
    creators: ["creators.js"],
    about: ["about.js"],
    pronouns: ["pronouns.js"],
    guestbook: ["guestbook.js"],
    media: ["media-player.js", "spotify.js", "discord.js", "jellyfin.js"],
    settings: ["settings.js"],
    arcade: ["arcade-loader.js"],
  };
  const windowFeatures = {
    resume: "content", now: "content", changelog: "content", hardware: "content",
    games: "content", monitor: "content", creators: "creators", about: "about",
    pronouns: "pronouns", guestbook: "guestbook", spotify: "media",
    settings: "settings", arcade: "arcade",
  };
  const featureFor = (source) => Object.keys(featureFiles).find((name) =>
    featureFiles[name].includes(source.split(/[?#]/)[0].split("/").pop()));
  const scripts = new Map();
  const features = new Map();
  let styles;
  let stylesReady = false;
  const queued = [];
  const failures = new Set();
  let notice;
  let settled = false;
  let timeout;
  let requested = false;
  root.dataset.runtime = "pending";

  function loadScript(placeholder) {
    if (scripts.has(placeholder.src)) return scripts.get(placeholder.src);
    const loading = new Promise((resolve, reject) => {
      const script = document.createElement("script");
      script.src = placeholder.src;
      script.async = true;
      const executionFailure = (event) => {
        if (event.filename === script.src) {
          const error = new Error("Feature initialization failed. Reload the page to retry safely.");
          error.reloadRequired = true;
          fail(error);
        }
      };
      window.addEventListener("error", executionFailure);
      const timer = setTimeout(() => {
        const error = new Error("Script loading timed out.");
        error.reloadRequired = true;
        fail(error);
      }, 15000);
      function fail(error) {
        clearTimeout(timer);
        window.removeEventListener("error", executionFailure);
        // A timed-out request may still execute later; do not inject it twice.
        reject(error);
      }
      script.addEventListener("load", () => {
        clearTimeout(timer);
        window.removeEventListener("error", executionFailure);
        resolve();
      }, { once: true });
      script.addEventListener("error", () => {
        script.remove();
        scripts.delete(placeholder.src);
        fail(new Error(`Unable to load ${new URL(script.src).pathname}.`));
      }, { once: true });
      document.head.append(script);
    });
    scripts.set(placeholder.src, loading);
    return loading;
  }

  function ensureStyles() {
    if (styles) return styles;
    const sheet = document.querySelector?.("[data-online-styles]");
    if (!sheet || (!sheet.disabled && sheet.media === "all" && sheet.sheet)) {
      stylesReady = true;
      return Promise.resolve();
    }
    styles = new Promise((resolve, reject) => {
      const fail = (message) => {
        const error = new Error(message);
        error.reloadRequired = true;
        reject(error);
      };
      const timer = setTimeout(() => fail("Window styles timed out. Reload to retry."), 15000);
      sheet.addEventListener("load", () => { clearTimeout(timer); stylesReady = true; resolve(); }, { once: true });
      sheet.addEventListener("error", () => {
        clearTimeout(timer);
        fail("Window styles could not load. Reload to retry.");
      }, { once: true });
      sheet.disabled = false;
      sheet.media = "all";
    });
    return styles;
  }

  async function ensureFeature(name) {
    if (!name) return;
    if (features.has(name)) return features.get(name);
    const loading = (async () => {
      await ensureStyles();
      for (const placeholder of deferred.filter((item) => featureFor(item.src) === name)) {
        await loadScript(placeholder);
      }
      root.dataset[`feature${name[0].toUpperCase()}${name.slice(1)}`] = "ready";
      window.dispatchEvent(new CustomEvent("bits:feature-ready", { detail: { name } }));
    })();
    features.set(name, loading);
    try { await loading; } catch (error) {
      features.delete(name);
      throw error;
    }
  }

  function featureNotice(name, error, retry) {
    const status = document.createElement("aside");
    status.className = "runtime-feature-status";
    status.setAttribute("role", "alert");
    status.textContent = `${name} could not load. Other controls are still available. `;
    const button = document.createElement("button");
    button.type = "button";
    button.textContent = error.reloadRequired ? "Reload to retry safely" : "Retry";
    button.addEventListener("click", () => {
      status.remove();
      if (error.reloadRequired) window.location.reload();
      else retry();
    }, { once: true });
    status.append(button);
    document.body.append(status);
    console.error(`Unable to initialize ${name}:`, error);
  }

  window.BITS_RUNTIME = {
    ensureFeature,
    async prepareWindow(id) {
      await ensureStyles();
      await ensureFeature(windowFeatures[id.replace(/-window$/, "")]);
    },
    featureNotice,
  };

  function showNotice(failed = false, message = "Loading controls… Your action is queued.") {
    if (!document.body) {
      return;
    }
    if (failed && notice?.getAttribute("role") === "alert") {
      return;
    }
    if (!notice) {
      notice = document.createElement("aside");
      notice.id = "bits-runtime-status";
      notice.style.cssText = "position:fixed;z-index:2147483647;right:12px;bottom:12px;max-width:320px;padding:10px 14px;border:1px solid var(--accent,#63d8ff);background:var(--panel,#0b1218);color:var(--ink,#e9f4ee);font:12px/1.5 monospace;box-shadow:0 4px 20px #0008";
      document.body.append(notice);
    }
    notice.setAttribute("role", failed ? "alert" : "status");
    notice.replaceChildren(document.createTextNode(failed
      ? "Some controls could not initialize. Reload to retry safely. "
      : message));
    if (failed) {
      const retry = document.createElement("button");
      retry.type = "button";
      retry.id = "bits-runtime-retry";
      retry.textContent = "Reload and retry";
      retry.style.cssText = "display:block;margin-top:8px;padding:6px 10px;border:1px solid currentColor;background:transparent;color:inherit;font:inherit;cursor:pointer";
      retry.addEventListener("click", () => window.location.reload());
      notice.append(retry);
    }
  }

  function intercept(event) {
    const launcherShortcut = event.type === "keydown" && (event.ctrlKey || event.metaKey)
      && !event.altKey && event.key.toLowerCase() === "k";
    if (notice?.contains(event.target) || (event.target.closest?.("#boot-screen") && !launcherShortcut)) {
      return;
    }
    const control = event.target.closest?.("button, [role=button], [data-window-target]");
    if (event.type === "keydown") {
      if (!launcherShortcut) return;
    } else if (event.type !== "submit" && !control) {
      return;
    }
    if (event.type === "pointerdown") {
      event.stopImmediatePropagation();
      requestRuntime();
      return;
    }
    event.preventDefault();
    event.stopImmediatePropagation();
    if (settled || failures.size) {
      showNotice(true);
      return;
    }
    if (event.type === "submit") {
      queued.push(() => {
        if (event.target.isConnected) {
          event.target.requestSubmit(event.submitter?.isConnected ? event.submitter : undefined);
          return true;
        }
        return false;
      });
    } else if (event.type === "click") {
      queued.push(() => {
        if (control.isConnected) {
          control.click();
          return true;
        }
        return false;
      });
    } else {
      const options = {
        key: event.key, code: event.code, ctrlKey: event.ctrlKey,
        altKey: event.altKey, shiftKey: event.shiftKey, metaKey: event.metaKey,
        bubbles: true, cancelable: true,
      };
      const target = event.target;
      queued.push(() => (target.isConnected ? target : document).dispatchEvent(new KeyboardEvent("keydown", options)));
    }
    showNotice();
    requestRuntime();
  }

  const eventTypes = ["click", "pointerdown", "keydown", "submit"];
  eventTypes.forEach((type) => document.addEventListener?.(type, intercept, true));

  function recordFailure(source) {
    failures.add(source);
    root.dataset.runtime = "error";
    showNotice(true);
  }

  function handleRuntimeError(event) {
    if (deferred.some((placeholder) => placeholder.src === event.filename && !featureFor(placeholder.src))) {
      recordFailure(event.filename);
    }
  }
  window.addEventListener?.("error", handleRuntimeError);

  function startRuntime() {
    const critical = deferred.filter((placeholder) => !featureFor(placeholder.src));
    timeout = window.setTimeout?.(() => {
      recordFailure("Initialization timed out");
      finishRuntime();
    }, 15000);
    if (!critical.length) return finishRuntime();
    let remaining = critical.length;
    critical.forEach((placeholder) => {
      const script = document.createElement("script");
      script.src = placeholder.src;
      script.async = false;
      const complete = () => { if (--remaining === 0) finishRuntime(); };
      script.addEventListener("load", complete, { once: true });
      script.addEventListener("error", () => { recordFailure(script.src); complete(); }, { once: true });
      document.head.append(script);
    });
  }

  function requestRuntime() {
    if (requested) return;
    requested = true;
    startRuntime();
  }

  function afterContentPaint() {
    if (requested) return;
    if (window.location?.search) {
      const params = new URLSearchParams(window.location.search);
      if (params.has("window") || params.has("windows")) {
        requestRuntime();
        return;
      }
    }
    const portrait = document.querySelector?.(".profile-picture");
    if (!portrait || typeof portrait.decode !== "function") {
      requestRuntime();
      return;
    }
    portrait.decode().then(() => {
      window.requestAnimationFrame(() => window.requestAnimationFrame(requestRuntime));
    }, error => {
      console.warn("Profile picture could not load; initializing controls without it:", error);
      requestRuntime();
    });
  }

  function finishRuntime() {
    if (settled) {
      return;
    }
    settled = true;
    window.clearTimeout?.(timeout);
    window.removeEventListener?.("error", handleRuntimeError);
    if (failures.size) {
      queued.length = 0;
      window.dispatchEvent(new CustomEvent("bits:runtime-error", {
        detail: { sources: [...failures] },
      }));
      return;
    }
    root.dataset.runtime = "ready";
    eventTypes.forEach((type) => document.removeEventListener?.(type, intercept, true));
    const prepareInteraction = (event) => {
      if (stylesReady || !event.target.closest?.("button,summary,select,[role=button]")) return;
      event.preventDefault();
      event.stopImmediatePropagation();
      const target = event.target;
      const replay = () => ensureStyles().then(() => {
        if (target.isConnected) {
          if (event.type === "click") target.click();
          else target.dispatchEvent(new Event(event.type, { bubbles: true }));
        }
      }).catch((error) => featureNotice("Window styles", error, replay));
      replay();
    };
    if (document.querySelector?.("[data-online-styles]")) {
      document.addEventListener?.("click", prepareInteraction, true);
      document.addEventListener?.("change", prepareInteraction, true);
    }
    notice?.remove();
    window.dispatchEvent(new CustomEvent("bits:runtime-ready"));
    queued.splice(0).forEach((replay) => {
      if (replay() === false) {
        showNotice(false, "Controls changed while loading. Please try the action again.");
      }
    });
    const observeFeature = (selector, name) => {
      const element = document.querySelector?.(selector);
      if (!element) return;
      const load = () => ensureFeature(name).catch((error) => featureNotice(name, error, load));
      if (element.hidden || typeof IntersectionObserver !== "function") return load();
      const observer = new IntersectionObserver((entries) => {
        if (entries.some((entry) => entry.isIntersecting)) {
          observer.disconnect();
          load();
        }
      });
      observer.observe(element);
    };
    observeFeature("#media-player", "media");
    observeFeature("#featured-project-section", "content");
  }

  // Animation frames can run before text is presented; wait for real content.
  if (typeof PerformanceObserver !== "undefined"
    && PerformanceObserver.supportedEntryTypes?.includes("paint")) {
    const observer = new PerformanceObserver((entries) => {
      if (entries.getEntries().some((entry) => entry.name === "first-contentful-paint")) {
        observer.disconnect();
        afterContentPaint();
      }
    });
    observer.observe({ type: "paint", buffered: true });
  } else {
    window.requestAnimationFrame(() => window.requestAnimationFrame(afterContentPaint));
  }
})();
