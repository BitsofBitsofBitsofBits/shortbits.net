(() => {
  if (window.BITS_UI_TICKER) return;
  const entries = new Set();
  let timer = null;
  let scheduled = false;
  function isVisible(element) {
    if (document.hidden || !element?.isConnected || element.closest("[hidden],.is-minimized")) return false;
    const rect = element.getBoundingClientRect();
    return rect.width > 0 && rect.height > 0 && rect.bottom > 0 && rect.right > 0
      && rect.top < innerHeight && rect.left < innerWidth;
  }
  function eligible(entry) {
    return !document.hidden && (!entry.elements.length || entry.elements.some(isVisible));
  }
  function invoke(callback, value) {
    try { callback(value); } catch (error) {
      console.error("Visible UI update failed:", error);
      window.reportError?.(error);
    }
  }
  function reconcile(tick = true) {
    scheduled = false;
    for (const entry of entries) {
      const active = eligible(entry);
      if (active !== entry.active) {
        entry.active = active;
        if (entry.change) invoke(entry.change, active);
        if (active && entry.tick && tick) invoke(entry.tick, Date.now());
      }
    }
    const needed = [...entries].some((entry) => entry.active && entry.tick);
    if (needed && timer === null) timer = setInterval(() => {
      reconcile(false);
      for (const entry of entries) if (entry.active && entry.tick) invoke(entry.tick, Date.now());
    }, 1000);
    if (!needed && timer !== null) { clearInterval(timer); timer = null; }
  }
  function queue() {
    if (!scheduled) { scheduled = true; queueMicrotask(reconcile); }
  }
  const observer = new IntersectionObserver(queue);
  const mutations = new MutationObserver(queue);
  mutations.observe(document.documentElement, { subtree: true, attributes: true, attributeFilter: ["hidden", "class"] });
  document.addEventListener("visibilitychange", queue);
  window.addEventListener("focus", queue);
  window.addEventListener("pageshow", queue);
  window.addEventListener("resize", queue);
  window.addEventListener("desktop-window:state", queue);
  window.addEventListener("scroll", queue, { passive: true, capture: true });
  function add(tick, elements, change) {
    const entry = { tick, elements: elements.filter(Boolean), change, active: undefined };
    entries.add(entry);
    entry.elements.forEach((element) => observer.observe(element));
    reconcile();
    return () => {
      entries.delete(entry);
      for (const element of entry.elements) {
        if (![...entries].some((other) => other.elements.includes(element))) observer.unobserve(element);
      }
      reconcile();
    };
  }
  window.BITS_UI_TICKER = {
    subscribe: (tick, elements = []) => add(tick, elements),
    watch: (elements, change) => add(null, elements, change),
    isVisible,
  };
})();
