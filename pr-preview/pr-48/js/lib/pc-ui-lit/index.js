// pc-ui-lit — high-level desktop primitives over Lit.
//
// The pc-ui experiment: apps describe their UI in terms of desktop
// widgets (Window/VStack/Grid/Label/Button), the library owns ALL DOM
// and CSS. Same surface as pc-ui-solid; only the import path differs.
//
// API contract (shared with pc-ui-solid):
//   defineApp({ id, title, size, noResize?, init, body, keyboard? })
//     → { create } matching pc's app surface ({ show, hide, isVisible,
//        onQuit }).
//   init()                 → plain object becomes reactive state
//   body(state)            → returns Lit template (or array of templates)
//   keyboard(e, state)     → optional, return true if handled
//
// Primitives:
//   VStack({ gap?, padding? }, ...children)
//   HStack({ gap?, padding? }, ...children)
//   Grid({ cols, gap? },        ...children)
//   Label(text|()=>text, { variant?, style?, className? })
//   Button(label|()=>label, { variant?, active?|()=>active, span?, onClick, style?, className? })
//
// Reactive reads inside the body should be passed as functions
// (`() => state.foo`) so both backends (Lit's re-render + Solid's
// fine-grained signals) can track them. Plain values work too in Lit
// because body() re-runs on every state change — but pass functions if
// you want code that is portable across the two backends without edits.
//
// Style override mechanism:
//   variant   — predefined visual (defined in pc-ui/style.css)
//   active    — boolean modifier; library adds `is-active`
//   span      — number; library emits `grid-column: span N`
//   style     — plain CSS object; escape hatch (use sparingly)
//   className — extra class; deeper escape hatch
// Apps SHOULD NOT bring a style.css — propose a new variant instead.

import { LitElement, html } from "../../../vendor/lit/lit.mjs";
import { importCss } from "../../css-import.js";
import { showWindowGroup, hideWindowGroup } from "../../window-actions.js";
import { mountWindow } from "../../app-mount.js";
import { isTextInput } from "../../keyboard.js";

const styleSheet = importCss(import.meta.url, "../pc-ui/style.css");

// ── helpers ──────────────────────────────────────────────────────────

function asValue(v) {
  return typeof v === "function" ? v() : v;
}

function buildClass(opts, base) {
  const classes = [base];
  if (opts.variant) classes.push(`${base}--${opts.variant}`);
  if (opts.active != null && asValue(opts.active)) classes.push("is-active");
  if (opts.className) classes.push(opts.className);
  return classes.join(" ");
}

function buildStyle(opts, extra) {
  const parts = [];
  if (extra) parts.push(extra);
  if (opts.span) parts.push(`grid-column: span ${opts.span}`);
  if (opts.style) {
    for (const [k, v] of Object.entries(opts.style)) {
      const kebab = k.replace(/[A-Z]/g, (m) => "-" + m.toLowerCase());
      parts.push(`${kebab}: ${v}`);
    }
  }
  return parts.join("; ");
}

// ── Layout ───────────────────────────────────────────────────────────

export function VStack(opts, ...children) {
  const style = buildStyle(opts, `gap: ${opts.gap ?? 0}px; padding: ${opts.padding ?? 0}px`);
  return html`<div class=${buildClass(opts, "pcui-vstack")} style=${style}>${children}</div>`;
}

export function HStack(opts, ...children) {
  const style = buildStyle(opts, `gap: ${opts.gap ?? 0}px; padding: ${opts.padding ?? 0}px`);
  return html`<div class=${buildClass(opts, "pcui-hstack")} style=${style}>${children}</div>`;
}

export function Grid(opts, ...children) {
  const cols = opts.cols ?? 1;
  const style = buildStyle(
    opts,
    `grid-template-columns: repeat(${cols}, 1fr); gap: ${opts.gap ?? 0}px`,
  );
  return html`<div class=${buildClass(opts, "pcui-grid")} style=${style}>${children}</div>`;
}

// ── Widgets ──────────────────────────────────────────────────────────

export function Label(text, opts = {}) {
  return html`<span class=${buildClass(opts, "pcui-label")} style=${buildStyle(opts, "")}
    >${asValue(text)}</span
  >`;
}

export function Button(label, opts = {}) {
  return html`<button
    class=${buildClass(opts, "pcui-button")}
    style=${buildStyle(opts, "")}
    @click=${opts.onClick}
  >
    ${asValue(label)}
  </button>`;
}

// ── App host ─────────────────────────────────────────────────────────

class PcuiAppHostLit extends LitElement {
  // Single internal-state property as the re-render trigger; the actual
  // app state lives on `this.state` as a Proxy that bumps `_gen` on write.
  static properties = { _gen: { state: true } };

  constructor() {
    super();
    /** @type {(s: any) => any} */
    this.bodyFn = () => html``;
    /** @type {any} */
    this.state = {};
    this._gen = 0;
  }

  // Render into light DOM so the cb-body shadow's adopted styles apply,
  // matching the convention used elsewhere in pc.
  createRenderRoot() {
    return this;
  }

  render() {
    // Read _gen to subscribe to bump triggers, then call body.
    void this._gen;
    return this.bodyFn(this.state);
  }
}

if (!customElements.get("pcui-app-host-lit")) {
  customElements.define("pcui-app-host-lit", PcuiAppHostLit);
}

function makeReactive(initial, host) {
  // Proxy: writes mutate the underlying object AND bump the host's
  // _gen so Lit re-renders. Reads pass through.
  return new Proxy(initial, {
    set(target, key, val) {
      target[key] = val;
      host._gen++;
      return true;
    },
  });
}

// ── defineApp ────────────────────────────────────────────────────────

export function defineApp(cfg) {
  return {
    create() {
      let win = /** @type {HTMLElement|null} */ (null);
      let host = /** @type {PcuiAppHostLit|null} */ (null);

      function isVisible() {
        return !!(win && win.isConnected && !win.classList.contains("minimized"));
      }

      async function show() {
        await mountWindow({
          app: cfg.id,
          title: cfg.title,
          singleton: true,
          minimized: true,
          noResize: cfg.noResize ?? true,
          noMaximize: cfg.noMaximize ?? true,
          isolated: true,
          width: cfg.size?.[0],
          height: cfg.size?.[1],
          styles: [styleSheet],
          body: () => {
            host = /** @type {PcuiAppHostLit} */ (document.createElement("pcui-app-host-lit"));
            host.bodyFn = cfg.body;
            host.state = makeReactive(cfg.init ? cfg.init() : {}, host);
            host.classList.add("pcui-app-body");
            return host;
          },
          setup: (w) => {
            win = w;
            if (cfg.keyboard) {
              w.setKeyHandler((e) => {
                if (isTextInput(e)) return false;
                return cfg.keyboard(e, host.state) === true;
              });
            }
          },
        });
        showWindowGroup(win);
      }

      function hide() {
        if (win) hideWindowGroup(win);
      }

      function onQuit() {
        win = null;
        host = null;
      }

      return { show, hide, isVisible, onQuit };
    },
  };
}
