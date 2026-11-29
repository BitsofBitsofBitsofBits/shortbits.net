(() => {
  "use strict";
  const uuid = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i;
  function mount({ root, rpc, onChange }) {
    const details = document.createElement("details");
    const summary = document.createElement("summary");
    summary.textContent = "Recycle bin";
    const help = document.createElement("p");
    help.textContent = "Deleted posts are retained for 30 days from server-recorded deletion. Restore returns a private draft, with no publication or active schedule. Shred permanently removes application content and history with no undo. Existing backups, cached copies and uploaded images are not erased.";
    const refreshButton = document.createElement("button");
    refreshButton.type = "button"; refreshButton.textContent = "Refresh recycle bin";
    const status = document.createElement("p");
    status.setAttribute("role", "status"); status.setAttribute("aria-live", "polite");
    const list = document.createElement("ul");
    let sequence = 0, busy = false, enabled = false;
    function report(message, error = false) {
      status.textContent = message; status.dataset.state = error ? "error" : "";
    }
    function controls(disabled) {
      for (const button of details.querySelectorAll("button")) button.disabled = disabled;
    }
    function valid(entry) {
      return entry && uuid.test(entry.id) && uuid.test(entry.deletion_version) && typeof entry.title === "string"
        && Number.isFinite(Date.parse(entry.deleted_at)) && Number.isFinite(Date.parse(entry.expires_at))
        && Date.parse(entry.expires_at) - Date.parse(entry.deleted_at) === 30 * 86400000;
    }
    async function refresh() {
      enabled = true; root.hidden = false;
      if (busy) return;
      const request = ++sequence;
      report("Loading recycle bin..."); controls(true);
      try {
        const entries = await rpc("list_blog_recycle_bin", {});
        if (request !== sequence || !enabled) return;
        if (!Array.isArray(entries) || !entries.every(valid)) throw new Error("The recycle bin response could not be confirmed. Reload after the compatible migration is installed.");
        const rows = entries.map(entry => {
          const row = document.createElement("li");
          const title = document.createElement("strong"); title.textContent = entry.title || "Untitled draft";
          const dates = document.createElement("p");
          const format = date => new Intl.DateTimeFormat(undefined, { dateStyle: "medium", timeStyle: "short", timeZone: "UTC" }).format(new Date(date));
          dates.textContent = `Deleted ${format(entry.deleted_at)} UTC. Expires ${format(entry.expires_at)} UTC.`;
          for (const [label, operation] of [["Restore as draft", "restore"], ["Shred", "shred"]]) {
            const button = document.createElement("button"); button.type = "button"; button.textContent = label;
            button.setAttribute("aria-label", `${label}: ${entry.title || "Untitled draft"}`);
            button.addEventListener("click", () => void act(entry, operation));
            row.append(button);
          }
          row.prepend(title, dates);
          return row;
        });
        list.replaceChildren(...rows);
        report(entries.length ? `${entries.length} deleted post${entries.length === 1 ? "" : "s"}. Expired posts cannot be restored.` : "Recycle bin is empty.");
      } catch (error) {
        if (request !== sequence || !enabled) return;
        console.error("Unable to load blog recycle bin:", error);
        list.replaceChildren(); report(`Recycle bin failed to load: ${error.message}. Refresh to retry.`, true);
      } finally { if (request === sequence && enabled) controls(false); }
    }
    async function act(entry, operation) {
      if (busy || !enabled) return;
      if (operation === "shred" && !window.confirm(`Shred "${entry.title || "Untitled draft"}" permanently?\n\nIts article content, private draft, history and approved revisions will be removed from application storage. There is no undo or recovery in the application. Existing backups, caches and uploaded images are not erased.`)) return;
      const request = sequence;
      busy = true; controls(true);
      const requestId = crypto.randomUUID();
      report(operation === "shred" ? "Shredding post..." : "Restoring a private draft...");
      try {
        const result = await rpc(operation === "shred" ? "shred_recycled_blog_post" : "restore_recycled_blog_post", {
          p_id: entry.id, p_deletion_version: entry.deletion_version, p_request_id: requestId,
          ...(operation === "shred" ? { p_confirm_deletion: entry.deletion_version } : {}),
        });
        if (request !== sequence || !enabled) return;
        if (result?.id !== entry.id || result.request_id !== requestId || result.state !== (operation === "shred" ? "shredded" : "restored")) {
          throw new Error("The operation response could not be confirmed. Refresh to check its actual result before retrying.");
        }
        await onChange(result);
        busy = false;
        await refresh();
        if (enabled) report(operation === "shred" ? "Post shredded. Application recovery is no longer possible." : "Restored as a private draft. Publishing and scheduling remain explicit.");
      } catch (error) {
        if (request !== sequence || !enabled) return;
        console.error(`Blog recycle bin ${operation} failed:`, error);
        report(`${operation === "shred" ? "Shred" : "Restore"} failed: ${error.message}. Refresh the bin before retrying.`, true);
      } finally { busy = false; if (enabled) controls(false); }
    }
    details.append(summary, help, refreshButton, status, list);
    root.append(details); root.classList.add("blog-recycle-bin");
    refreshButton.addEventListener("click", () => void refresh());
    details.addEventListener("toggle", () => { if (details.open && enabled) void refresh(); });
    return {
      refresh,
      clear() { enabled = false; sequence++; root.hidden = true; list.replaceChildren(); status.textContent = ""; details.open = false; },
    };
  }
  window.BITS_BLOG_RECYCLE_BIN = Object.freeze({ mount });
})();
