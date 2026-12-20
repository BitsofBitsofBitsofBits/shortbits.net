(() => {
  const themeSelect = document.querySelector("#profile-theme-select");
  const themes = window.BITS_INTERFACE_THEMES ?? [];
  if (!themeSelect || themes.length === 0) {
    return;
  }

  const formatThemeName = (name) => name
    .toLowerCase()
    .replace(/\b[a-z]/g, (letter) => letter.toUpperCase())
    .replace(/\b(Rgb|Oled|Crt|Dos|Y2k|Macos|Xp)\b/g, (word) => (
      word === "Macos" ? "macOS" : word.toUpperCase()
    ))
    .replace(/\bYoutube\b/, "YouTube");
  themeSelect.replaceChildren(...(window.BITS_THEME_PREFERENCE?.buildOptions(formatThemeName)
    ?? themes.map((theme) => {
      const option = document.createElement("option");
      option.value = theme.id;
      option.textContent = formatThemeName(theme.name);
      return option;
    })));
  themeSelect.value = document.documentElement.dataset.interfaceTheme ?? themes[0].id;
  themeSelect.closest("label").hidden = false;

  const applyTheme = (themeId) => {
    const theme = themes.find((entry) => entry.id === themeId);
    if (!theme) {
      return;
    }
    if (window.BITS_THEME_PREFERENCE?.apply) {
      window.BITS_THEME_PREFERENCE.apply(theme.id);
    } else {
      document.documentElement.dataset.interfaceTheme = theme.id;
      document.documentElement.classList.toggle("is-rgb-mode", theme.id === "rgb");
    }
    themeSelect.value = theme.id;
    if (window.BITS_THEME_PREFERENCE) {
      window.BITS_THEME_PREFERENCE.select(theme.id);
    } else {
      localStorage.setItem("bits-interface-theme", theme.id);
    }
  };

  themeSelect.addEventListener("change", () => applyTheme(themeSelect.value));

  const schemeSelect = document.querySelector("#profile-scheme-select");
  const randomButton = document.querySelector("#profile-theme-random");
  if (window.BITS_THEME_PREFERENCE?.bindColorSchemeSelect && schemeSelect) {
    schemeSelect.closest("label").hidden = false;
    window.BITS_THEME_PREFERENCE.bindColorSchemeSelect(
      schemeSelect,
      (label) => label.charAt(0) + label.slice(1).toLowerCase(),
    );
    window.BITS_THEME_PREFERENCE.bindVariantSelect?.(
      document.querySelector("#profile-variant-select"),
      (label) => label.split(" ").map((word) => (word.startsWith("(") ? word.charAt(0) + word.charAt(1) + word.slice(2).toLowerCase() : word.charAt(0) + word.slice(1).toLowerCase())).join(" "),
    );
    window.BITS_THEME_PICKER.bind(themeSelect, document.querySelector("#profile-variant-select"));
    window.addEventListener("storage", event => {
      const preference = window.BITS_THEME_PREFERENCE;
      if (event.key === null || ["bits-interface-theme", preference.choiceKey, preference.dismissalKey].includes(event.key)) {
        preference.apply(preference.resolve());
      }
    });
  }
  if (window.BITS_THEME_PREFERENCE?.pickRandom && randomButton) {
    randomButton.hidden = false;
    randomButton.addEventListener("click", () => {
      applyTheme(window.BITS_THEME_PREFERENCE.pickRandom());
    });
  }

  const toggle = document.querySelector("#profile-theme-toggle");
  const appearance = document.querySelector("#profile-appearance");
  if (toggle && appearance) {
    const positionAppearance = () => {
      if (appearance.hidden) return;
      if (toggle.closest("dialog")?.open) {
        appearance.classList.remove("is-above");
        appearance.style.removeProperty("--profile-appearance-space");
        return;
      }
      const anchor = toggle.closest(".profile-header-tools").getBoundingClientRect();
      const below = window.innerHeight - anchor.bottom - 16;
      const above = anchor.top - 16;
      const openAbove = below < 180 && above > below;
      appearance.classList.toggle("is-above", openAbove);
      appearance.style.setProperty("--profile-appearance-space", `${Math.max(0, openAbove ? above : below)}px`);
    };
    const closeAppearance = (restoreFocus = false) => {
      appearance.hidden = true;
      toggle.setAttribute("aria-expanded", "false");
      const picker = appearance.querySelector(".theme-picker");
      if (picker) picker.open = false;
      if (restoreFocus) toggle.focus();
    };
    toggle.addEventListener("click", () => {
      if (!appearance.hidden) {
        closeAppearance();
        return;
      }
      appearance.hidden = false;
      toggle.setAttribute("aria-expanded", "true");
      positionAppearance();
    });
    document.addEventListener("keydown", event => {
      if (event.key === "Escape" && !appearance.hidden) {
        closeAppearance(true);
        event.preventDefault();
      }
    });
    document.addEventListener("pointerdown", event => {
      if (!appearance.hidden && !appearance.contains(event.target) && !toggle.contains(event.target)) {
        closeAppearance(appearance.contains(document.activeElement));
      }
    });
    document.addEventListener("focusin", event => {
      if (!appearance.hidden && !appearance.contains(event.target) && !toggle.contains(event.target)) {
        closeAppearance();
      }
    });
    window.addEventListener("resize", positionAppearance);
    window.addEventListener("scroll", positionAppearance, { passive: true });
    window.addEventListener("bits:theme-applied", positionAppearance);
    toggle.hidden = false;

    const menuToggle = document.querySelector("#profile-menu-toggle");
    const menu = document.querySelector("#profile-mobile-menu");
    const menuClose = document.querySelector("#profile-menu-close");
    const menuContent = document.querySelector("#profile-menu-content");
    const tools = toggle.closest(".profile-header-tools");
    const header = tools.parentElement;
    const publicNav = document.querySelector(".public-nav");
    const main = document.querySelector("#main");
    if (menuToggle && menu && menuClose && menuContent && publicNav && main && typeof menu.showModal === "function") {
      const mobile = window.matchMedia("(max-width: 650px)");
      const closeMenu = (restoreFocus = true) => {
        closeAppearance();
        if (menu.open) menu.close();
        menuToggle.setAttribute("aria-expanded", "false");
        if (restoreFocus) menuToggle.focus();
      };
      const syncMenuLayout = () => {
        const wasOpen = menu.open;
        const hadNavigationFocus = tools.contains(document.activeElement) || publicNav.contains(document.activeElement);
        closeMenu(false);
        if (mobile.matches) {
          menuContent.append(tools, publicNav);
          if (hadNavigationFocus) menuToggle.focus();
        } else {
          header.append(tools);
          main.before(publicNav);
          if (wasOpen) toggle.focus();
        }
      };
      menuToggle.addEventListener("click", () => {
        menu.showModal();
        menuToggle.setAttribute("aria-expanded", "true");
      });
      menuClose.addEventListener("click", () => closeMenu());
      menu.addEventListener("keydown", event => {
        if (event.key !== "Tab") return;
        const controls = [...menu.querySelectorAll("a[href], button, select, summary, [tabindex]")]
          .filter(element => element.tabIndex >= 0 && !element.disabled && element.getClientRects().length
            && getComputedStyle(element).visibility !== "hidden");
        const first = controls[0];
        const last = controls.at(-1);
        if (event.shiftKey && document.activeElement === first) {
          event.preventDefault();
          last.focus();
        } else if (!event.shiftKey && document.activeElement === last) {
          event.preventDefault();
          first.focus();
        }
      });
      menu.addEventListener("cancel", event => {
        event.preventDefault();
        if (!appearance.hidden) closeAppearance(true);
        else closeMenu();
      });
      menu.addEventListener("close", () => {
        closeAppearance();
        menuToggle.setAttribute("aria-expanded", "false");
      });
      menu.addEventListener("click", event => {
        if (event.target !== menu) return;
        const rect = menu.getBoundingClientRect();
        if (event.clientX < rect.left || event.clientX > rect.right
          || event.clientY < rect.top || event.clientY > rect.bottom) closeMenu();
      });
      menuContent.addEventListener("click", event => {
        const link = event.target.closest("a");
        if (!link || !menu.open) return;
        closeMenu(false);
        if (link.hash) {
          const section = document.getElementById(link.hash.slice(1));
          if (section) {
            section.tabIndex = -1;
            section.focus({ preventScroll: true });
          }
        }
      });
      mobile.addEventListener("change", syncMenuLayout);
      syncMenuLayout();
      menuToggle.hidden = false;
    }
  }
})();

(() => {
  const timeline = document.querySelector("#profile-timeline");
  const fallback = document.querySelector("#profile-experience-fallback");
  const updated = document.querySelector("#profile-experience-updated");
  const location = document.querySelector("#profile-location");
  const availability = document.querySelector("#profile-availability");
  const availabilityRow = document.querySelector("#profile-availability-row");
  const educationList = document.querySelector("#profile-education");
  const certificationList = document.querySelector("#profile-certifications");
  const skillsList = document.querySelector("#profile-skills");

  if (!timeline || !window.CareerFormat || !window.CareerData) {
    return;
  }

  function createCertificationEntry(entry) {
    const item = document.createElement("li");
    const meta = document.createElement("p");
    const name = document.createElement("h4");
    meta.className = "profile-kicker";
    meta.textContent = `${entry.issuer} · ${entry.issued}`;
    name.textContent = entry.name;
    item.append(meta, name);
    if (entry.credential_id) {
      const id = document.createElement("p");
      id.className = "profile-certification-id";
      id.textContent = `Credential ID ${entry.credential_id}`;
      item.append(id);
    }
    if (window.CareerData.isSafeUrl(entry.credential_url)) {
      const link = document.createElement("a");
      link.className = "profile-text-link";
      link.href = entry.credential_url;
      link.target = "_blank";
      link.rel = "noreferrer";
      link.textContent = "Verify credential ↗";
      item.append(link);
    }
    return item;
  }

  function createEducationEntry(entry) {
    const item = document.createElement("li");
    const meta = document.createElement("div");
    const period = document.createElement("p");
    const body = document.createElement("article");
    const credential = document.createElement("h3");
    const school = document.createElement("p");

    meta.className = "profile-timeline-meta";
    period.className = "profile-kicker";
    window.CareerFormat.buildPeriod(period, entry.period);
    meta.append(period);

    credential.textContent = entry.credential;
    school.className = "profile-subtitle";
    school.textContent = entry.school;
    body.append(credential, school);
    if (entry.details) {
      body.append(window.CareerFormat.buildSummary(entry.details, {
        list: "profile-timeline-bullets",
      }));
    }
    item.append(meta, body);
    return item;
  }

  function createEntry(entry, index) {
    const item = document.createElement("li");
    const meta = document.createElement("div");
    const number = document.createElement("span");
    const period = document.createElement("p");
    const body = document.createElement("article");
    const role = document.createElement("h3");
    const organization = document.createElement("p");

    meta.className = "profile-timeline-meta";
    number.className = "profile-card-index";
    number.setAttribute("aria-hidden", "true");
    number.textContent = `${String(index + 1).padStart(2, "0")} /`;
    period.className = "profile-kicker";
    window.CareerFormat.buildPeriod(period, entry.period, { live: true });
    meta.append(number, period);

    role.textContent = entry.role;
    organization.className = "profile-subtitle";
    organization.textContent = entry.organization;
    body.append(
      role,
      organization,
      window.CareerFormat.buildSummary(entry.summary, {
        list: "profile-timeline-bullets",
      }),
    );
    item.append(meta, body);
    return item;
  }

  function render({ profile, entries, education, certifications, skills }) {
    if (!profile) {
      return;
    }
    if (educationList && Array.isArray(education) && education.length > 0) {
      educationList.replaceChildren(...education.map(createEducationEntry));
    }
    if (certificationList && Array.isArray(certifications) && certifications.length > 0) {
      certificationList.replaceChildren(...certifications.map(createCertificationEntry));
    }
    skillsList.replaceChildren(...skills.map((entry, index) => {
      const card = document.createElement("article");
      const number = document.createElement("span");
      const heading = document.createElement("h3");
      const values = document.createElement("p");
      number.className = "profile-card-index";
      number.setAttribute("aria-hidden", "true");
      number.textContent = `${String(index + 1).padStart(2, "0")} /`;
      heading.textContent = entry.category;
      values.textContent = window.CareerFormat.splitTechnologies(entry.skills).join(", ");
      card.append(number, heading, values);
      return card;
    }));
    document.querySelector("#skills").hidden = skills.length === 0;
    document.querySelector('a[href="#skills"]').hidden = skills.length === 0;
    if (profile.location) {
      location.textContent = profile.location;
    }
    availability.textContent = profile.availability ?? "";
    availabilityRow.hidden = !profile.availability;

    if (!Array.isArray(entries) || entries.length === 0) {
      return;
    }
    timeline.replaceChildren(...entries.map(createEntry));
    timeline.hidden = false;
    fallback.hidden = true;

    const updatedAt = new Date(profile.updated_at);
    if (!Number.isNaN(updatedAt.getTime())) {
      updated.textContent = `Last updated ${updatedAt.toLocaleDateString(undefined, {
        month: "long",
        year: "numeric",
      })}`;
      updated.hidden = false;
    }
  }

  window.CareerData.load()
    .then(render)
    .catch((error) => {
      console.warn("Unable to load career history:", error);
    });
})();
