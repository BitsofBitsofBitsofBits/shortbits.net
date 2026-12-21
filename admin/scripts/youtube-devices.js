(() => {
  "use strict";
  const uuid = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i;
  function mount({ root, rpc }) {
    const form = root.querySelector("form");
    const name = root.querySelector("#youtube-device-name");
    const list = root.querySelector("#youtube-device-list");
    const status = root.querySelector("#youtube-device-status");
    const output = root.querySelector("#youtube-device-output");
    const token = root.querySelector("#youtube-device-token");
    const reveal = root.querySelector("#youtube-device-reveal");
    const refreshButton = root.querySelector("#youtube-device-refresh");
    let enabled = false, allowed = false, busy = false, epoch = 0, issuedId = null;
    const report = (message, error = false) => {
      status.textContent = message; status.dataset.state = error ? "error" : "";
    };
    const controls = () => {
      for (const button of root.querySelectorAll("button")) button.disabled = !enabled || busy || !allowed;
      refreshButton.disabled = !enabled || busy;
      root.querySelector("#youtube-device-create").disabled = !allowed || busy || !output.hidden;
    };
    const discard = () => {
      token.value = ""; token.type = "password"; issuedId = null;
      output.hidden = true; reveal.textContent = "Show token";
    };
    const fail = (operation, error) => {
      const code = ["42501", "22023", "PGRST202"].includes(error?.code) ? error.code : "unconfirmed";
      console.error(`YouTube device ${operation} failed:`, code);
      if (code === "42501") {
        allowed = false;
        report("An active allowlisted owner is required. Refresh after checking owner access; signed-in non-owners cannot manage devices.", true);
        return;
      }
      if (operation === "create" && code === "22023") {
        report("Device name must contain 1 to 80 characters without control characters. Correct the name and try again.", true);
        return;
      }
      report(operation === "create"
        ? "Token creation could not be confirmed. Refresh the list; if a device was created, revoke that device before trying again. Its token cannot be retrieved."
        : operation === "revoke"
          ? "Revocation could not be confirmed. Refresh the list before retrying."
          : "Devices could not be loaded. An active allowlisted owner and the compatible device-management migration are required. Refresh to retry.", true);
    };
    const date = value => value ? new Date(value).toLocaleString() : "Never reported";
    function valid(row) {
      return row && uuid.test(row.id) && typeof row.name === "string" && row.name.length > 0 && row.name.length <= 80
        && Number.isFinite(Date.parse(row.created_at))
        && (row.last_seen_at === null || Number.isFinite(Date.parse(row.last_seen_at)))
        && Object.keys(row).every(key => ["id", "name", "created_at", "last_seen_at"].includes(key));
    }
    async function load(request) {
      const rows = await rpc("list_youtube_presence_devices_admin", {});
      if (request !== epoch || !enabled) return false;
      if (!Array.isArray(rows) || !rows.every(valid) || new Set(rows.map(row => row.id)).size !== rows.length) throw new Error("Invalid device metadata");
      allowed = true;
      list.replaceChildren(...rows.map(row => {
        const item = document.createElement("li");
        const copy = document.createElement("span");
        const title = document.createElement("strong"); title.textContent = row.name;
        const meta = document.createElement("small");
        meta.textContent = `Created ${date(row.created_at)}. Last seen: ${date(row.last_seen_at)}. Device ${row.id.slice(-8)}.`;
        copy.append(title, meta);
        const revoke = document.createElement("button"); revoke.type = "button"; revoke.textContent = "Revoke";
        revoke.setAttribute("aria-label", `Revoke ${row.name}, device ${row.id.slice(-8)}`);
        revoke.addEventListener("click", () => void act(row));
        item.append(copy, revoke); return item;
      }));
      return true;
    }
    async function refresh() {
      enabled = true;
      if (busy) return;
      discard(); allowed = false; busy = true;
      const request = ++epoch; controls(); report("Loading YouTube devices...");
      try {
        if (await load(request)) report(list.children.length ? `${list.children.length} device(s). Tokens cannot be retrieved.` : "No YouTube devices. Create a token to pair your extension.");
      } catch (error) {
        if (request === epoch && enabled) { list.replaceChildren(); fail("load", error); }
      } finally { if (request === epoch) { busy = false; controls(); } }
    }
    async function act(row) {
      if (!enabled || !allowed || busy) return;
      if (!window.confirm(`Revoke "${row.name}" (device ${row.id.slice(-8)})?\n\nThat extension can no longer report. Its current public YouTube signal will be removed. This token cannot be recovered; create a new token to pair again.`)) return;
      const request = epoch; busy = true; controls(); report("Revoking device...");
      try {
        const result = await rpc("revoke_youtube_presence_device_admin", { p_id: row.id });
        if (request !== epoch || !enabled) return;
        if (result?.id !== row.id || result.revoked !== true) throw new Error("Invalid revocation receipt");
        if (issuedId === row.id) discard();
        try {
          if (await load(request)) report(`"${row.name}" revoked. The extension must be paired with a new token to report again.`);
        } catch {
          if (request === epoch && enabled) report(`"${row.name}" revoked, but the list could not refresh. Refresh devices to check the current list.`, true);
        }
      } catch (error) { if (request === epoch && enabled) fail("revoke", error); }
      finally { if (request === epoch) { busy = false; controls(); } }
    }
    form.addEventListener("submit", async event => {
      event.preventDefault();
      if (!enabled || !allowed || busy || !output.hidden || !form.reportValidity()) return;
      const request = epoch; busy = true; controls(); report("Creating device token...");
      try {
        const result = await rpc("create_youtube_presence_device_admin", { p_name: name.value.trim() });
        if (request !== epoch || !enabled) return;
        if (!result || !uuid.test(result.id) || !/^sbyt_[a-f0-9]{64}$/.test(result.token)
          || Object.keys(result).some(key => !["id", "token"].includes(key))) throw new Error("Invalid creation receipt");
        issuedId = result.id; token.value = result.token; output.hidden = false; name.value = "";
        report("Token created. Copy it directly into the extension, then discard it here. Only its hash is stored.");
        token.focus();
        try { await load(request); }
        catch (error) { if (request === epoch && enabled) report("Token created, but the device list could not refresh. Copy the token now; refreshing later discards it.", true); }
      } catch (error) { if (request === epoch && enabled) fail("create", error); }
      finally { if (request === epoch) { busy = false; controls(); } }
    });
    reveal.addEventListener("click", () => {
      token.type = token.type === "password" ? "text" : "password";
      reveal.textContent = token.type === "password" ? "Show token" : "Mask token";
    });
    root.querySelector("#youtube-device-copy").addEventListener("click", async () => {
      if (!enabled || !token.value) return;
      const request = epoch;
      try {
        await navigator.clipboard.writeText(token.value);
        if (request === epoch && enabled) report("Token copied. Paste it directly into the extension; do not share it.");
      } catch {
        if (request !== epoch || !enabled) return;
        token.type = "text"; reveal.textContent = "Mask token"; token.focus(); token.select();
        report("Clipboard copy failed. The token is selected: copy it manually and paste directly into the extension.", true);
      }
    });
    root.querySelector("#youtube-device-discard").addEventListener("click", () => {
      discard(); controls(); report("Token discarded here. It remains valid in the paired extension; if lost, revoke the device and create a new token.");
      name.focus();
    });
    refreshButton.addEventListener("click", () => void refresh());
    window.addEventListener("hashchange", () => {
      const pending = busy, hadToken = Boolean(token.value);
      epoch++; busy = false; discard();
      if (pending) {
        allowed = false;
        report("A request may still finish on the server. Refresh devices before creating or revoking again.", true);
      } else if (hadToken) report("Token cleared from this page. If lost, revoke its device and create a new token.");
      controls();
    });
    const clear = () => {
      epoch++; enabled = false; allowed = false; busy = false;
      discard(); list.replaceChildren(); status.textContent = ""; controls();
    };
    window.addEventListener("admin:logged-out", clear);
    window.addEventListener("pagehide", clear);
    window.addEventListener("pageshow", event => { if (event.persisted) void refresh(); });
    clear();
    return { refresh, clear };
  }
  window.BITS_YOUTUBE_DEVICES = Object.freeze({ mount });
})();
