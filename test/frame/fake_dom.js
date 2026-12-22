// A tiny stand-in DOM, just enough to run panel/chat.js for real in Node (no jsdom in this repo). Not a browser: no layout, no styles.
export class FakeEl {
  constructor(tag) { this.tagName = tag; this.children = []; this.attrs = {}; this.listeners = {}; this._text = ""; this.className = ""; this.style = {}; this.parent = null; this.centred = 0; this.value = ""; this.hidden = false; this.disabled = false; this.scrollTop = 0; }
  get scrollHeight() { return this._sh ?? 0; } set scrollHeight(v) { this._sh = v; }
  get clientHeight() { return this._ch ?? 0; } set clientHeight(v) { this._ch = v; }
  get textContent() { return this._text + this.children.map((c) => c.textContent).join(""); }
  set textContent(v) { this._text = String(v); this.children = []; }
  get firstChild() { return this.children[0] || null; }
  append(...kids) { for (const k of kids) { if (k == null) continue; if (typeof k === "string") this._text += k; else { k.parent = this; this.children.push(k); } } }
  setAttribute(k, v) { this.attrs[k] = String(v); if (k === "disabled") this.disabled = true; if (k === "id") this.id = String(v); }
  getAttribute(k) { return this.attrs[k] ?? null; }
  addEventListener(type, fn) { (this.listeners[type] ||= []).push(fn); }
  fire(type, init = {}) { const ev = { type, target: this, preventDefault() {}, ...init }; for (let n = this; n; n = n.parent) for (const f of n.listeners[type] || []) f(ev); }
  scrollIntoView() { throw new Error("scrollIntoView scrolls the parent page across the origin boundary"); }
  click() { if (!this.disabled) this.fire("click"); }
  walk(fn) { fn(this); for (const c of this.children) c.walk(fn); }
  find(pred) { let r = null; this.walk((n) => { if (!r && pred(n)) r = n; }); return r; }
  findAll(pred) { const r = []; this.walk((n) => { if (pred(n)) r.push(n); }); return r; }
  querySelector(sel) { const c = sel.slice(1); return this.find((n) => n.className.split(" ").includes(c)); }
  byId(id) { return this.find((n) => n.attrs.id === id); }
  text() { return this.textContent.replace(/\s+/g, " ").trim(); }
}

// Installs window/document/navigator on globalThis. Returns the handles a test needs.
export function installDom({ appOrigin, v2 = false }) {
  const body = new FakeEl("body");
  const app = new FakeEl("main");
  app.setAttribute("id", "app");
  body.append(app);
  const posted = [];      // everything the frame posted to its parent: [message, targetOrigin]
  const parent = { postMessage: (m, o) => posted.push([JSON.parse(JSON.stringify(m)), o]) };
  const winListeners = {};
  const win = { parent, addEventListener: (t, f) => { (winListeners[t] ||= []).push(f); } };
  globalThis.window = win;
  const docListeners = {};
  globalThis.document = { visibilityState: "visible", addEventListener: (t, f) => { (docListeners[t] ||= []).push(f); }, body, getElementById: (id) => (id === "app" ? app : body.byId(id)), createElement: (t) => new FakeEl(t) };
  Object.defineProperty(globalThis, "navigator", { configurable: true, writable: true, value: { credentials: { get: async () => { throw Object.assign(new Error("none"), { name: "NotAllowedError" }); } } } });
  const observers = [];
  const state = { seen: true, vis: true, respond: true };
  if (v2) {
    globalThis.IntersectionObserverEntry = class { get isVisible() { return true; } };
    globalThis.IntersectionObserver = class { constructor(cb, opts) { this.cb = cb; this.opts = opts; observers.push(this); } observe() { Promise.resolve().then(() => { if (state.respond) this.cb([{ isIntersecting: state.seen, isVisible: state.vis }]); }); } unobserve() {} };
  } else { delete globalThis.IntersectionObserverEntry; delete globalThis.IntersectionObserver; }
  return {
    observers,
    // what IntersectionObserver v2 reports for the frame: on screen and (v2) truly visible
    setSeen: (isIntersecting, isVisible = isIntersecting) => { state.seen = isIntersecting; state.vis = isVisible; for (const o of observers) o.cb([{ isIntersecting, isVisible }]); },
    ioState: state, resize: () => { for (const f of winListeners.resize || []) f(); },
    app, body, posted,
    setVisible: (v) => { globalThis.document.visibilityState = v ? "visible" : "hidden"; for (const f of docListeners.visibilitychange || []) f(); },
    // A message from BasalMind's page.
    fromPage: (data, over = {}) => { for (const f of winListeners.message || []) f({ origin: appOrigin, source: parent, data, ...over }); },
    fromElsewhere: (data) => { for (const f of winListeners.message || []) f({ origin: "https://evil.example", source: {}, data }); },
  };
}
