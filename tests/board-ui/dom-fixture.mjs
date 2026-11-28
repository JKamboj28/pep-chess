// Isolate each exported app in Node VM realms. The tiny DOM only supplies native
// element/event operations. React, its delegated handlers, the UI and bot all run
// from the two script elements extracted from the delivered HTML.
import vm from "node:vm";
import { readFileSync } from "node:fs";
import { resolveObjectURL } from "node:buffer";
const htmlFile = process.argv[2];
if (!htmlFile)
  throw Error("Pass the exported PEP-Chess.html path as the first argument.");
const html = readFileSync(htmlFile, "utf8");
const scripts = ["pond-assets", "pond-app"].map((id) => {
  const prefix = '<script id="' + id + '">';
  const offset = html.indexOf(prefix);
  if (offset < 0) throw Error("Missing " + id);
  const start = offset + prefix.length;
  return new vm.Script(html.slice(start, html.indexOf("</script>", start)), {
    filename: id + ".js",
  });
});
const BOX = {
  left: 80,
  top: 120,
  width: 640,
  height: 640,
  right: 720,
  bottom: 760,
  x: 80,
  y: 120,
};
export const wait = (ms) => new Promise((r) => setTimeout(r, ms));
export async function until(fn, label, delay = 12) {
  const start = performance.now();
  for (;;) {
    const value = fn();
    if (value) return value;
    if (performance.now() - start > 4200)
      throw Error("Timed out waiting for " + label);
    await wait(delay);
  }
}
class Target {
  constructor() {
    this.handlers = {};
  }
  addEventListener(type, fn, opts) {
    (this.handlers[type] ??= []).push([
      fn,
      !!(opts === true || opts?.capture),
      !!opts?.once,
    ]);
  }
  removeEventListener(type, fn) {
    this.handlers[type] = (this.handlers[type] || []).filter(
      (h) => h[0] !== fn,
    );
  }
  fire(type, data = {}) {
    const nodes = [];
    for (let n = this; n; n = n.parentNode) nodes.push(n);
    const ev = {
      type,
      target: this,
      bubbles: true,
      cancelable: true,
      button: 0,
      buttons: 0,
      which: 1,
      defaultPrevented: false,
      stopPropagation() {
        this.stopped = true;
      },
      preventDefault() {
        this.defaultPrevented = true;
      },
      composedPath: () => nodes.slice(),
      ...data,
    };
    for (const [capture, order] of [
      [true, nodes.slice().reverse()],
      [false, nodes],
    ])
      for (const n of order) {
        ev.currentTarget = n;
        for (const [fn, c, once] of n.handlers[type] ?? [])
          if (c === capture) {
            fn.call(n, ev);
            if (once) n.removeEventListener(type, fn);
          }
        if (ev.stopped) return ev;
      }
    return ev;
  }
}
class Node extends Target {
  constructor(type, doc) {
    super();
    this.nodeType = type;
    this.ownerDocument = doc;
    this.parentNode = null;
    this.childNodes = [];
  }
  appendChild(ch) {
    if (ch.parentNode) ch.parentNode.removeChild(ch);
    this.childNodes.push(ch);
    ch.parentNode = this;
    return ch;
  }
  removeChild(ch) {
    const i = this.childNodes.indexOf(ch);
    if (i < 0) throw Error("Missing child");
    this.childNodes.splice(i, 1);
    ch.parentNode = null;
    return ch;
  }
  insertBefore(ch, before) {
    if (ch.parentNode) ch.parentNode.removeChild(ch);
    const i = this.childNodes.indexOf(before);
    if (i < 0) throw Error("Missing anchor");
    this.childNodes.splice(i, 0, ch);
    ch.parentNode = this;
    return ch;
  }
  get firstChild() {
    return this.childNodes[0] || null;
  }
  get lastChild() {
    return this.childNodes.at(-1) || null;
  }
  get nextSibling() {
    return (
      this.parentNode?.childNodes[
        this.parentNode.childNodes.indexOf(this) + 1
      ] || null
    );
  }
  get parentElement() {
    return this.parentNode?.nodeType === 1 ? this.parentNode : null;
  }
  get textContent() {
    return this.nodeType === 3
      ? this.nodeValue
      : this.childNodes.map((n) => n.textContent).join("");
  }
  set textContent(s) {
    this.childNodes.length = 0;
    if (s !== "")
      this.appendChild(this.ownerDocument.createTextNode(String(s)));
  }
  *desc() {
    for (const ch of this.childNodes) {
      yield ch;
      yield* ch.desc();
    }
  }
  contains(el) {
    for (let n = el; n; n = n.parentNode) if (n === this) return true;
    return false;
  }
  querySelectorAll(css) {
    return [...this.desc()].filter((e) => {
      if (!e.matches) return false;
      return css.split(",").some((raw) => {
        const parts = raw.trim().split(/\s+/);
        if (!e.matches(parts.pop())) return false;
        let n = e.parentElement;
        while (parts.length) {
          n = n?.closest(parts.pop());
          if (!n) return false;
          n = n.parentElement;
        }
        return true;
      });
    });
  }
  querySelector(css) {
    return this.querySelectorAll(css)[0] ?? null;
  }
}
class Text extends Node {
  constructor(value, doc) {
    super(3, doc);
    this.nodeValue = value;
    this.nodeName = "#text";
  }
}
function boxFor(element) {
  const square = element.closest?.("[data-square]");
  if (!square) return { ...BOX };
  const all = square.ownerDocument.querySelectorAll("[data-square]"),
    i = all.indexOf(square);
  const left = BOX.left + 80 * (i % 8),
    top = BOX.top + 80 * Math.floor(i / 8);
  return {
    left,
    top,
    width: 80,
    height: 80,
    right: left + 80,
    bottom: top + 80,
    x: left,
    y: top,
  };
}
class Element extends Node {
  constructor(tag, doc, ns = "http://www.w3.org/1999/xhtml") {
    super(1, doc);
    this.tagName = tag.toUpperCase();
    this.nodeName = this.tagName;
    this.localName = tag;
    this.namespaceURI = ns;
    this.attrs = {};
    this.style = {
      setProperty(k, v) {
        this[k] = v;
      },
      removeProperty(k) {
        delete this[k];
      },
      getPropertyValue(k) {
        return this[k] ?? "";
      },
    };
    this.relList = { supports: () => true };
    this.classList = {
      contains: (n) => (this.attrs.class || "").split(" ").includes(n),
    };
    const key = (k) =>
      "data-" + String(k).replace(/[A-Z]/g, (m) => "-" + m.toLowerCase());
    this.dataset = new Proxy(
      {},
      {
        get: (_, k) => this.attrs[key(k)],
        set: (_, k, v) => {
          this.setAttribute(key(k), v);
          return true;
        },
        deleteProperty: (_, k) => {
          this.removeAttribute(key(k));
          return true;
        },
      },
    );
  }
  setAttribute(k, v) {
    this.attrs[k] = String(v);
  }
  setAttributeNS(ns, k, v) {
    this.setAttribute(k, v);
  }
  getAttribute(k) {
    return this.attrs[k] ?? null;
  }
  removeAttribute(k) {
    delete this.attrs[k];
  }
  hasAttribute(k) {
    return k in this.attrs;
  }
  get className() {
    return this.attrs.class ?? "";
  }
  get options() {
    return [...this.desc()].filter((n) => n.localName === "option");
  }
  get value() {
    return this._value ?? this.attrs.value ?? this.textContent;
  }
  set value(v) {
    this._value = v;
  }
  get id() {
    return this.attrs.id ?? "";
  }
  getBoundingClientRect() {
    return boxFor(this);
  }
  get offsetWidth() {
    return this.getBoundingClientRect().width;
  }
  get offsetHeight() {
    return this.getBoundingClientRect().height;
  }
  get clientWidth() {
    return this.offsetWidth;
  }
  get clientHeight() {
    return this.offsetHeight;
  }
  animate(keyframes, options) {
    const anim = {
      element: this,
      keyframes,
      options,
      ended: false,
      cancel() {
        if (!this.ended) {
          this.ended = true;
          this.oncancel?.();
        }
      },
    };
    this.ownerDocument.animations.push(anim);
    this.ownerDocument.later(() => {
      if (!anim.ended) {
        anim.ended = true;
        anim.onfinish?.();
      }
    }, options.duration);
    return anim;
  }
  matches(css) {
    return css.split(",").some((raw) => {
      const s = raw.trim();
      if (!s) return false;
      const tag = s.match(/^[\w-]+/);
      if (tag && tag[0].toLowerCase() !== this.localName.toLowerCase())
        return false;
      const id = s.match(/#([\w-]+)/);
      if (id && this.id !== id[1]) return false;
      for (const [, cls] of s.matchAll(/\.([\w-]+)/g))
        if (!this.classList.contains(cls)) return false;
      for (const [, attr, val] of s.matchAll(
        /\[([\w-]+)(?:=["']?([^\]'"\s]+)["']?)?\]/g,
      ))
        if (
          !this.hasAttribute(attr) ||
          (val !== undefined && this.attrs[attr] !== val)
        )
          return false;
      return /^(?:[.#\[\w*-])/.test(s);
    });
  }
  closest(css) {
    for (let el = this; el?.nodeType === 1; el = el.parentNode)
      if (el.matches(css)) return el;
    return null;
  }
  setPointerCapture(id) {
    this.ownerDocument.captures.set(id, this);
  }
  releasePointerCapture(id) {
    this.ownerDocument.captures.delete(id);
  }
  hasPointerCapture(id) {
    return this.ownerDocument.captures.get(id) === this;
  }
  showModal() {
    this.setAttribute("open", "");
  }
  close() {
    this.removeAttribute("open");
  }
  focus() {
    this.ownerDocument.activeElement = this;
  }
  scrollIntoView() {}
  click() {
    return this.fire("click");
  }
}
class Document extends Node {
  constructor() {
    super(9, null);
    this.documentElement = this.appendChild(new Element("html", this));
    this.body = this.documentElement.appendChild(new Element("body", this));
    this.activeElement = this.body;
    this.location = new URL("file:///PEP-Chess.html");
    this.captures = new Map();
    this.animations = [];
  }
  createElement(tag) {
    return new Element(tag, this);
  }
  createElementNS(ns, tag) {
    return new Element(tag, this, ns);
  }
  createTextNode(s) {
    return new Text(s, this);
  }
  getElementById(id) {
    return [...this.desc()].find((e) => e.id === id) || null;
  }
  elementFromPoint(x, y) {
    if (x < BOX.left || y < BOX.top || x >= BOX.right || y >= BOX.bottom)
      return this.body;
    const all = this.querySelectorAll("[data-square]");
    return (
      all[
        Math.floor((y - BOX.top) / 80) * 8 + Math.floor((x - BOX.left) / 80)
      ] ?? this.body
    );
  }
}
export async function mount({
  memory = {},
  holdBot = false,
  reducedMotion = false,
  health = null,
} = {}) {
  const doc = new Document(),
    root = doc.body.appendChild(doc.createElement("div"));
  root.setAttribute("id", "root");
  const net = [],
    workers = [],
    pending = [],
    timers = new Set(),
    storage = new Map(
      Object.entries(memory).map(([k, v]) => [
        "pond.v1." + k,
        JSON.stringify(v),
      ]),
    );
  const windowEvents = new Target();
  doc.parentNode = windowEvents;
  const later = (fn, ms, ...args) => {
    const t = setTimeout(() => {
      timers.delete(t);
      fn(...args);
    }, ms);
    timers.add(t);
    return t;
  };
  doc.later = later;
  const interval = (fn, ms) => {
    const t = setInterval(fn, ms);
    timers.add(t);
    return t;
  };
  class TestWorker {
    constructor(url) {
      this.closed = false;
      workers.push(this);
      const body = url.startsWith("blob:")
        ? resolveObjectURL(url).text()
        : Promise.resolve(decodeURIComponent(url.slice(url.indexOf(",") + 1)));
      this.ready = body.then((text) => {
        const worker = vm.createContext({
          performance,
          console,
          URL,
          location: { href: url },
          setTimeout: later,
          clearTimeout,
          postMessage: (data) => {
            const item = {
              worker: this,
              data,
              deliver: () => {
                if (!this.closed) this.onmessage?.({ data });
              },
            };
            if (holdBot) pending.push(item);
            else later(item.deliver, 0);
          },
        });
        vm.runInContext("this.self=this", worker);
        new vm.Script(text, { filename: "embedded-bot.js" }).runInContext(
          worker,
        );
        this.scope = worker;
      });
    }
    postMessage(data) {
      this.ready
        .then(() => {
          if (!this.closed) this.scope.onmessage({ data });
        })
        .catch((e) => this.onerror?.(e));
    }
    terminate() {
      this.closed = true;
    }
  }
  if (health)
    doc.location = {
      protocol: "https:",
      href: "https://pond.test/",
      origin: "https://pond.test",
      pathname: "/",
      search: "",
    };
  const win = vm.createContext({
    document: doc,
    location: doc.location,
    navigator: { userAgent: "Isolated DOM fixture" },
    performance,
    crypto: globalThis.crypto,
    Element,
    HTMLElement: Element,
    HTMLIFrameElement: class extends Element {},
    Node,
    Text,
    console,
    TextEncoder,
    TextDecoder,
    Blob,
    URL,
    URLSearchParams,
    AbortController,
    AbortSignal,
    Worker: TestWorker,
    atob,
    btoa,
    PointerEvent: class {},
    getComputedStyle: (el) => el.style,
    requestAnimationFrame: (fn) => later(() => fn(performance.now()), 8),
    cancelAnimationFrame: clearTimeout,
    matchMedia: (q) => ({
      matches: reducedMotion && q.includes("reduced-motion"),
      addEventListener() {},
      removeEventListener() {},
    }),
    setInterval: interval,
    clearInterval,
    setTimeout: later,
    clearTimeout,
    addEventListener: windowEvents.addEventListener.bind(windowEvents),
    removeEventListener: windowEvents.removeEventListener.bind(windowEvents),
    fetch(...args) {
      if (health && args[0] === "/health")
        return Promise.resolve({ ok: true, json: async () => health });
      net.push(args);
      throw Error("No network in test");
    },
    localStorage: {
      getItem: (k) => storage.get(k) ?? null,
      setItem: (k, v) => storage.set(k, v),
      removeItem: (k) => storage.delete(k),
    },
  });
  doc.defaultView = win;
  vm.runInContext("this.window=this;this.self=this;this.globalThis=this", win);
  scripts[0].runInContext(win);
  if (health) win.POND_OFFLINE = false;
  scripts[1].runInContext(win);
  const query = (pred) =>
    [...root.desc()].filter((e) => e.nodeType === 1 && pred(e));
  const sq = (s) => root.querySelector(`[data-square="${s}"]`);
  const button = (s) =>
    query(
      (e) =>
        e.localName === "button" &&
        (e.attrs["aria-label"] === s || e.textContent.trim() === s),
    )[0];
  const read = (k) => JSON.parse(storage.get("pond.v1." + k) || "null");
  async function tap(s) {
    const el = sq(s);
    if (!el) throw Error("No square " + s);
    const r = el.getBoundingClientRect();
    const ev = {
      clientX: r.left + 40,
      clientY: r.top + 40,
      button: 0,
      pointerId: 1,
      pointerType: "mouse",
      isPrimary: true,
    };
    el.fire("pointerdown", { ...ev, buttons: 1 });
    el.fire("mousedown", { ...ev, buttons: 1 });
    const release = doc.captures.get(1) || el;
    release.fire("pointerup", { ...ev, buttons: 0 });
    release.fire("mouseup", { ...ev, buttons: 0 });
    doc.captures.delete(1);
    el.click();
    await wait(18);
  }
  async function right(from, to = from) {
    const a = sq(from),
      b = sq(to),
      r = a.getBoundingClientRect(),
      s = b.getBoundingClientRect();
    const at = (rect, buttons) => ({
      clientX: rect.left + rect.width / 2,
      clientY: rect.top + rect.height / 2,
      pageX: rect.left + rect.width / 2,
      pageY: rect.top + rect.height / 2,
      pointerId: 3,
      pointerType: "mouse",
      button: 2,
      which: 3,
      buttons,
      isPrimary: true,
    });
    const down = at(r, 2);
    a.fire("pointerdown", down);
    a.fire("mousedown", down);
    await wait(12);
    if (a !== b) {
      const el = doc.captures.get(3) || b;
      el.fire("pointermove", at(s, 2));
      el.fire("mousemove", at(s, 2));
      await wait(12);
    }
    const el = doc.captures.get(3) || b,
      up = at(s, 0);
    el.fire("pointerup", up);
    el.fire("mouseup", up);
    b.fire("contextmenu", up);
    doc.captures.delete(3);
    await wait(18);
  }
  const stop = () => {
    for (const w of workers) w.terminate();
    for (const t of timers) {
      clearInterval(t);
      clearTimeout(t);
    }
  };
  await until(
    () => query((e) => e.hasAttribute("data-square")).length === 64,
    "mounted board",
  );
  return {
    root,
    doc,
    query,
    sq,
    button,
    tap,
    right,
    read,
    pending,
    net,
    workers,
    stop,
    storage,
    win,
  };
}
