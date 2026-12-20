import test from "node:test";
import assert from "node:assert/strict";
import vm from "node:vm";
import { readFile } from "node:fs/promises";

const source = await readFile(new URL("../shared/scripts/ui-ticker.js", import.meta.url), "utf8");

test("one visible ticker suspends hidden/minimized/offscreen work and catches up without duplicate timers", () => {
  const listeners = new Map(), intervals = new Map(), microtasks = [];
  let nextTimer = 0, intersections, mutations;
  const window = {
    addEventListener: (name, callback) => listeners.set(name, callback),
  };
  const document = { hidden: false, documentElement: {},
    addEventListener: (name, callback) => listeners.set(name, callback) };
  const context = {
    window, document, console, innerHeight: 900, innerWidth: 1400,
    setInterval(callback) { const id = ++nextTimer; intervals.set(id, callback); return id; },
    clearInterval: (id) => intervals.delete(id),
    queueMicrotask: (callback) => microtasks.push(callback),
    IntersectionObserver: class { constructor(callback) { intersections = callback; } observe() {} unobserve() {} },
    MutationObserver: class { constructor(callback) { mutations = callback; } observe() {} },
  };
  vm.runInNewContext(source, context);
  const visible = { isConnected: true, hidden: false, offscreen: false,
    closest() { return this.hidden; },
    getBoundingClientRect() { return { width: 100, height: 100, left: 0, right: 100, top: this.offscreen ? 1200 : 0, bottom: 1300 }; } };
  let first = 0, second = 0;
  const remove = window.BITS_UI_TICKER.subscribe(() => first++, [visible]);
  const removeSecond = window.BITS_UI_TICKER.subscribe(() => second++, [visible]);
  assert.equal(intervals.size, 1);
  assert.deepEqual([first, second], [1, 1]);
  const flush = () => { while (microtasks.length) microtasks.shift()(); };
  visible.hidden = true;
  mutations(); flush();
  assert.equal(intervals.size, 0);
  visible.hidden = false;
  mutations(); flush();
  assert.deepEqual([first, second], [2, 2]);
  visible.offscreen = true;
  intersections(); flush();
  assert.equal(intervals.size, 0);
  visible.offscreen = false;
  intersections(); flush();
  assert.equal(intervals.size, 1);
  document.hidden = true;
  listeners.get("visibilitychange")(); flush();
  assert.equal(intervals.size, 0);
  document.hidden = false;
  listeners.get("visibilitychange")(); flush();
  assert.deepEqual([first, second], [4, 4]);
  remove(); removeSecond();
  assert.equal(intervals.size, 0);
  const before = listeners.size;
  vm.runInNewContext(source, context);
  assert.equal(listeners.size, before);
});
