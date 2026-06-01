// V1 widget gallery boot.
//
// For each visual widget in the manifest, render its AUTHENTIC v1 form into
// the matching [data-widget="<id>"] cell. "Authentic" means: instantiate the
// real v1 web component (cb-tree / cb-tabs / cb-sidebar / cb-empty / cb-table /
// cb-select — imported so the custom elements register), OR apply the exact
// base.css / icons.css class markup the v1 apps use (buttons / inputs / labels
// / px- glyphs), OR stamp the exact DOM the v1 JS modules build (menu.js's
// .cb-context-menu rows, dialog.js's .cb-dialog body, cb-window.js's titlebar +
// body chrome, folder-view.js's tiles + list rows, identicon.js's SVG).
//
// Served as a plain static file from an origin/main worktree — NO SES, no v2
// runtime, no app-mount. The page loads v1's real stylesheets (base/icons/
// tokens/cursors + the relevant cb-*.css) so each cell renders exactly as v1
// would. Self-contained components fetch their own CSS via import.meta.url
// against /js/components/, so importing them by absolute path resolves the
// relative ../../css/*.css paths correctly.

import { WIDGETS } from "../manifest.mjs";

// Register the self-contained v1 web components (custom-element side effects).
// These each top-level `await importCss(...)` their own sheet, so the import
// itself is what makes the tag render correctly.
import "/js/components/cb-tree.js";
import "/js/components/cb-tabs.js";
import "/js/components/cb-sidebar.js";
import "/js/components/cb-empty.js";
import "/js/components/cb-select.js";
import "/js/components/cb-table.js";

import { identiconSvg } from "/js/apps/buzz/identicon.js";

// ── small DOM helpers ────────────────────────────────────────────────
function el(tag, attrs = {}, children = []) {
  const node = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v == null) continue;
    if (k === "class") node.className = v;
    else if (k === "text") node.textContent = v;
    else if (k === "html") node.innerHTML = v;
    else if (k === "style") node.setAttribute("style", v);
    else if (k.startsWith("data-") || k === "role" || k === "value" || k === "header")
      node.setAttribute(k, v);
    else if (k in node) {
      try {
        node[k] = v;
      } catch {
        node.setAttribute(k, v);
      }
    } else node.setAttribute(k, v);
  }
  for (const c of [].concat(children)) {
    if (c == null) continue;
    node.appendChild(typeof c === "string" ? document.createTextNode(c) : c);
  }
  return node;
}
const px = (cls) => el("span", { class: "px-icon " + cls });

// createGlyph clone (icon-glyph.js) — the `.cb-glyph` wrap used by folder tiles.
function glyphWrap(iconClass, className) {
  const wrap = el("div", { class: className ? `cb-glyph ${className}` : "cb-glyph" });
  wrap.appendChild(px(iconClass));
  return wrap;
}

// ── per-widget renderers ─────────────────────────────────────────────
// Each returns the v1 DOM for a manifest sample. Keyed by manifest id.
const RENDER = {
  // ── Primitives ──────────────────────────────────────────────────
  input(s) {
    const i = el("input", {
      type: "text",
      value: s.value,
      placeholder: s.placeholder,
      style: `width:${s.width}px`,
    });
    return i;
  },
  textarea(s) {
    return el("textarea", {
      rows: s.rows,
      placeholder: s.placeholder,
      style: `width:${s.width}px;resize:none`,
      value: s.value,
    });
  },
  checkbox(s) {
    const row = el("div", { style: "display:flex;gap:14px;align-items:center" });
    for (const st of s.states) {
      const cb = el("input", { type: "checkbox" });
      cb.checked = !!st.checked;
      cb.disabled = !!st.disabled;
      row.appendChild(cb);
    }
    return row;
  },
  radio(s) {
    const row = el("div", { style: "display:flex;gap:14px;align-items:center" });
    for (const o of s.options) {
      const r = el("input", { type: "radio", name: s.name, value: o.value });
      r.checked = !!o.checked;
      row.appendChild(r);
    }
    return row;
  },
  range(s) {
    const r = el("input", { type: "range", min: s.min, max: s.max, style: `width:${s.width}px` });
    r.value = String(s.value);
    return r;
  },
  "native-select"(s) {
    const sel = el("select", { style: `width:${s.width}px` });
    for (const o of s.options) {
      const opt = el("option", { value: o.value, text: o.label });
      if (o.value === s.value) opt.selected = true;
      sel.appendChild(opt);
    }
    return sel;
  },
  "file-input"(s) {
    // v1: native <input type=file> is hidden; the chrome is a trigger <button>.
    return el("button", { text: s.triggerLabel });
  },
  canvas(s) {
    const c = el("canvas", { width: s.width, height: s.height });
    const ctx = c.getContext("2d");
    // Deterministic accent rect + diagonal line (token-driven accent color).
    const accent = getComputedStyle(document.documentElement).getPropertyValue("--c-accent").trim();
    ctx.fillStyle = `rgb(${accent.replace(/\s+/g, ",")})`;
    ctx.globalAlpha = 0.4;
    ctx.fillRect(8, 8, s.width - 16, s.height - 16);
    ctx.globalAlpha = 1;
    ctx.strokeStyle = `rgb(${accent.replace(/\s+/g, ",")})`;
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.moveTo(0, 0);
    ctx.lineTo(s.width, s.height);
    ctx.stroke();
    return c;
  },
  image(s) {
    return el("img", {
      src: "/" + s.src,
      width: s.width,
      height: s.height,
      alt: s.alt,
      style: "image-rendering:pixelated",
    });
  },

  // ── Foundation ──────────────────────────────────────────────────
  label(s) {
    // v1 has no Label component — text is styled by base.css typography +
    // a handful of utility looks. Render one line per variant in the v1 idiom.
    const box = el("div", { style: "display:flex;flex-direction:column;gap:8px" });
    const styles = {
      default: "color:rgb(var(--c-fg) / 0.9)",
      muted: "color:rgb(var(--c-fg) / 0.55)",
      caption: "font-size:11px;text-transform:uppercase;letter-spacing:0.06em;color:rgb(var(--c-fg) / 0.55)",
      heading: "font-size:18px;color:rgb(var(--c-fg) / 0.95)",
      code: "font-family:'VT323',monospace;color:rgb(var(--c-fg) / 0.9)",
      link: "color:rgb(var(--c-accent) / 0.95);text-decoration:underline;cursor:var(--cursor-pointer)",
      value: "font-size:18px;color:rgb(var(--c-fg) / 0.95);font-variant-numeric:tabular-nums",
      error: "color:rgb(200 60 60)",
    };
    for (const v of s.variants) {
      box.appendChild(el("div", { style: styles[v] || styles.default, text: s.text }));
    }
    return box;
  },
  button(s) {
    // v1 button variants from base.css (plain + data-kind + data-compact +
    // .cb-toolbar-btn + .cb-mini-btn + .filter-btn). One per row.
    const box = el("div", { style: "display:flex;flex-direction:column;gap:8px;align-items:flex-start" });
    const make = (cfg) => {
      const b = el("button", { text: cfg.text == null ? s.label : cfg.text });
      if (cfg.kind) b.setAttribute("data-kind", cfg.kind);
      if (cfg.compact) b.setAttribute("data-compact", "");
      if (cfg.class) b.className = cfg.class;
      if (cfg.html != null) b.innerHTML = cfg.html;
      return b;
    };
    box.appendChild(make({})); // default
    box.appendChild(make({ kind: "primary" })); // primary
    box.appendChild(make({ class: "cb-mini-btn", text: s.label })); // subtle/mini look
    box.appendChild(make({ kind: "ghost" })); // ghost
    box.appendChild(make({ class: "filter-btn", text: s.label })); // link/filter
    box.appendChild(make({ class: "cb-toolbar-btn", text: s.label })); // toolbar
    box.appendChild(make({ compact: true })); // mini (compact)
    const iconOnly = el("button", { class: "cb-toolbar-btn cb-toolbar-btn--icon" });
    iconOnly.appendChild(px(s.iconOnlyGlyph));
    box.appendChild(iconOnly); // iconOnly
    box.appendChild(make({ kind: "ghost", text: s.helpGlyph })); // help
    return box;
  },
  icon(s) {
    const row = el("div", {
      style: `display:flex;gap:10px;align-items:center;font-size:${s.size}px;color:rgb(var(--c-accent) / 0.9)`,
    });
    for (const n of s.names) row.appendChild(px(n));
    return row;
  },
  tooltip(s) {
    // v1 tooltip bubble (tooltip.js → .cb-tooltip on body, styled in
    // cb-taskbar.css). Render the anchor + the real .cb-tooltip bubble above it.
    const wrap = el("div", { style: "position:relative;display:inline-block;padding-top:34px" });
    const anchor = el("button", { text: s.anchorLabel });
    const bubble = el("div", {
      class: "cb-tooltip open",
      text: s.tooltipText,
      // Override the component's position:fixed for the in-cell layout; the
      // appearance (border/bg/shadow/font/padding) all comes from cb-taskbar.css.
      style: "position:absolute;top:0;left:50%;transform:translateX(-50%)",
    });
    wrap.appendChild(bubble);
    wrap.appendChild(anchor);
    return wrap;
  },

  // ── Form ────────────────────────────────────────────────────────
  "text-field"(s) {
    const box = el("div", { style: "display:flex;flex-direction:column;gap:10px" });
    // default: plain input
    box.appendChild(el("input", { type: "text", value: s.value, style: `width:${s.width}px` }));
    // search: leading glyph + input + clear, in a bordered frame (v1 search rows)
    const frame = el("div", {
      style:
        `display:inline-flex;align-items:center;gap:6px;width:${s.width}px;` +
        "border:1px solid rgb(var(--c-accent) / 0.4);background:var(--bg-input);padding:3px 6px",
    });
    const sg = px(s.searchGlyph);
    sg.style.cssText = "width:14px;height:14px;opacity:0.6;flex:0 0 auto";
    const inp = el("input", {
      type: "text",
      placeholder: s.placeholder,
      style:
        "flex:1 1 auto;min-width:0;border:0;background:transparent;padding:0;outline:none",
    });
    const cg = px(s.clearGlyph);
    cg.style.cssText = "width:13px;height:13px;opacity:0.55;flex:0 0 auto;cursor:var(--cursor-pointer)";
    frame.append(sg, inp, cg);
    box.appendChild(frame);
    return box;
  },
  slider(s) {
    const wrap = el("div", { style: "display:flex;align-items:center;gap:8px" });
    const r = el("input", { type: "range", min: s.min, max: s.max, style: `width:${s.width}px` });
    r.value = String(s.value);
    wrap.appendChild(r);
    if (s.showValue)
      wrap.appendChild(
        el("span", {
          text: String(s.value),
          style: "font-variant-numeric:tabular-nums;color:rgb(var(--c-fg) / 0.7)",
        }),
      );
    return wrap;
  },
  select(s) {
    // v1 cb-select custom dropdown.
    const sel = el("cb-select", { style: `width:${s.width}px` });
    sel.options = s.options;
    sel.value = s.value;
    return sel;
  },
  "color-picker"(s) {
    // v1 has no custom color picker — base.css form aesthetic: a swatch + hex field.
    const box = el("div", { style: "display:flex;flex-direction:column;gap:10px" });
    const top = el("div", { style: "display:flex;align-items:center;gap:8px" });
    top.appendChild(
      el("div", {
        style:
          `width:${s.swatchSize}px;height:${s.swatchSize}px;background:${s.value};` +
          "border:1px solid rgb(var(--c-accent) / 0.5)",
      }),
    );
    if (s.showHexField)
      top.appendChild(el("input", { type: "text", value: s.value, style: "width:90px" }));
    box.appendChild(top);
    // a simple hue strip + brightness square approximation (chrome we own)
    box.appendChild(
      el("div", {
        style:
          "width:200px;height:90px;border:1px solid rgb(var(--c-accent) / 0.4);" +
          `background:linear-gradient(to right,#fff,${s.value}),linear-gradient(to top,#000,transparent);background-blend-mode:multiply`,
      }),
    );
    box.appendChild(
      el("div", {
        style:
          "width:200px;height:12px;border:1px solid rgb(var(--c-accent) / 0.4);" +
          "background:linear-gradient(to right,red,#ff0,#0f0,#0ff,#00f,#f0f,red)",
      }),
    );
    return box;
  },
  "date-picker"(s) {
    // v1: calendar month grid markup (base.css form aesthetic).
    const [y, m] = s.month.split("-").map(Number);
    const selDay = Number(s.selected.split("-")[2]);
    const box = el("div", {
      style:
        "width:220px;border:1px solid rgb(var(--c-accent) / 0.4);background:var(--bg-input);padding:8px",
    });
    box.appendChild(
      el("div", {
        text: "June 2003",
        style: "text-align:center;color:rgb(var(--c-fg) / 0.9);margin-bottom:6px",
      }),
    );
    const grid = el("div", {
      style: "display:grid;grid-template-columns:repeat(7,1fr);gap:2px;text-align:center;font-size:13px",
    });
    for (const d of ["S", "M", "T", "W", "T", "F", "S"])
      grid.appendChild(el("div", { text: d, style: "color:rgb(var(--c-fg) / 0.5);font-size:11px" }));
    const first = new Date(y, m - 1, 1).getDay();
    const days = new Date(y, m, 0).getDate();
    for (let i = 0; i < first; i++) grid.appendChild(el("div", {}));
    for (let d = 1; d <= days; d++) {
      const cell = el("div", {
        text: String(d),
        style:
          "padding:2px 0;cursor:var(--cursor-pointer);color:rgb(var(--c-fg) / 0.85)" +
          (d === selDay
            ? ";background:rgb(var(--c-accent) / 0.22);color:rgb(var(--c-fg));outline:1px solid rgb(var(--c-accent) / 0.55)"
            : ""),
      });
      grid.appendChild(cell);
    }
    box.appendChild(grid);
    return box;
  },
  "time-picker"(s) {
    // v1 has no custom time picker — base.css form aesthetic (two number fields).
    const box = el("div", { style: "display:flex;align-items:center;gap:4px" });
    const [hh, mm] = s.value.split(":");
    box.appendChild(el("input", { type: "text", value: hh, style: "width:46px;text-align:center" }));
    box.appendChild(el("span", { text: ":", style: "color:rgb(var(--c-fg) / 0.7)" }));
    box.appendChild(el("input", { type: "text", value: mm, style: "width:46px;text-align:center" }));
    return box;
  },
  autocomplete(s) {
    // v1: input chrome + the menu styling (cb-menu.css) for the filtered popover.
    const box = el("div", { style: "position:relative;display:inline-block" });
    box.appendChild(el("input", { type: "text", value: s.value, style: `width:${s.width}px` }));
    const menu = el("div", {
      class: "cb-context-menu open",
      style: `position:absolute;left:0;top:30px;transform:none;opacity:1;min-width:${s.width}px`,
    });
    s.options.forEach((opt, i) => {
      menu.appendChild(
        el("div", {
          class: "cb-context-menu-item" + (i === s.highlightedIndex ? " is-highlighted" : ""),
          text: opt,
        }),
      );
    });
    box.appendChild(menu);
    return box;
  },
  "token-field"(s) {
    // v1: mail compose recipient row — pill tokens inside a bordered field.
    const frame = el("div", {
      style:
        `display:flex;flex-wrap:wrap;align-items:center;gap:4px;width:${s.width}px;` +
        "border:1px solid rgb(var(--c-accent) / 0.4);background:var(--bg-input);padding:4px 6px;min-height:30px",
    });
    for (const t of s.tokens) {
      const pill = el("span", {
        style:
          "display:inline-flex;align-items:center;gap:3px;padding:1px 6px;font-size:13px;" +
          "background:rgb(var(--c-accent) / 0.16);border:1px solid rgb(var(--c-accent) / 0.4);color:rgb(var(--c-fg) / 0.9)",
      });
      pill.appendChild(document.createTextNode(t));
      const x = px("px-close");
      x.style.cssText = "width:11px;height:11px;opacity:0.6";
      pill.appendChild(x);
      frame.appendChild(pill);
    }
    frame.appendChild(
      el("input", {
        type: "text",
        placeholder: s.placeholder,
        style: "flex:1 1 60px;min-width:60px;border:0;background:transparent;padding:0;outline:none",
      }),
    );
    return frame;
  },
  "form-field"(s) {
    // v1: label + input + helper (base.css typography/spacing).
    const box = el("div", { style: `display:flex;flex-direction:column;gap:4px;width:${s.width}px` });
    box.appendChild(el("div", { text: s.label, style: "color:rgb(var(--c-fg) / 0.9)" }));
    box.appendChild(el("input", { type: "text", value: s.inputValue, style: "width:100%" }));
    box.appendChild(
      el("div", { text: s.helper, style: "font-size:12px;color:rgb(var(--c-fg) / 0.55)" }),
    );
    return box;
  },

  // ── Content ─────────────────────────────────────────────────────
  async identicon(s) {
    const svg = await identiconSvg(s.seed, s.size);
    const img = el("img", {
      width: s.size,
      height: s.size,
      src: "data:image/svg+xml;utf8," + encodeURIComponent(svg),
      style: "image-rendering:pixelated",
    });
    return img;
  },
  badge(s) {
    // v1: ad-hoc count/dot badge — accent pill (cb-share-status / base aesthetic).
    const row = el("div", { style: "display:flex;align-items:center;gap:18px" });
    for (const mode of s.modes) {
      if (mode.dot) {
        row.appendChild(
          el("span", {
            style:
              "width:9px;height:9px;border-radius:50%;background:rgb(var(--c-alert));display:inline-block",
          }),
        );
      } else {
        row.appendChild(
          el("span", {
            text: String(mode.count),
            style:
              "display:inline-flex;align-items:center;justify-content:center;min-width:18px;height:18px;" +
              "padding:0 5px;border-radius:9px;background:rgb(var(--c-alert));color:#fff;font-size:12px;line-height:1",
          }),
        );
      }
    }
    return row;
  },
  banner(s) {
    // v1: read-only banner (cb-share-status) + accent info/warning tints.
    const box = el("div", { style: "display:flex;flex-direction:column;gap:8px;width:240px" });
    const styles = {
      readonly:
        "background:rgb(var(--c-accent) / 0.1);border:1px solid rgb(var(--c-accent) / 0.4);color:rgb(var(--c-fg) / 0.8)",
      unsaved:
        "background:rgb(var(--c-warn) / 0.12);border:1px solid rgb(var(--c-warn) / 0.45);color:rgb(var(--c-warn))",
      info:
        "background:rgb(var(--c-accent) / 0.1);border:1px solid rgb(var(--c-accent) / 0.4);color:rgb(var(--c-fg) / 0.85)",
      warning:
        "background:rgb(var(--c-warn) / 0.12);border:1px solid rgb(var(--c-warn) / 0.45);color:rgb(var(--c-warn))",
    };
    const labels = {
      readonly: s.text,
      unsaved: "Unsaved changes.",
      info: "Heads up: this is informational.",
      warning: "Warning: check your input.",
    };
    for (const v of s.variants) {
      box.appendChild(
        el("div", { text: labels[v], style: "padding:5px 10px;font-size:13px;" + styles[v] }),
      );
    }
    return box;
  },
  chip(s) {
    // v1 filter pill (.filter-btn / .filter-btn.active from cb-window.css).
    const row = el("div", { style: "display:flex;gap:6px;align-items:center" });
    for (const c of s.chips) {
      row.appendChild(
        el("button", { class: "filter-btn" + (c.active ? " active" : ""), text: c.label }),
      );
    }
    return row;
  },

  // ── Layout / chrome ─────────────────────────────────────────────
  card(s) {
    // v1 .cb-panel (titled bordered panel, base.css).
    const panel = el("div", { class: "cb-panel", style: "width:220px" });
    panel.appendChild(el("div", { class: "cb-panel-title", text: s.title }));
    const body = el("div", { style: "color:rgb(var(--c-fg) / 0.85);white-space:pre-line" });
    body.textContent = s.body;
    panel.appendChild(body);
    return panel;
  },
  expander(s) {
    // v1: disclosure triangle (px-chevron) + ad-hoc header/body markup.
    const box = el("div", { style: "width:220px;border:1px solid rgb(var(--c-accent) / 0.3)" });
    const header = el("div", {
      style:
        "display:flex;align-items:center;gap:6px;padding:5px 8px;background:rgb(var(--c-accent) / 0.06);cursor:var(--cursor-pointer)",
    });
    const chev = px(s.expanded ? "px-chevron-down" : "px-chevron-right");
    chev.style.cssText = "width:14px;height:14px;opacity:0.7";
    header.append(chev, el("span", { text: s.title, style: "color:rgb(var(--c-fg) / 0.9)" }));
    box.appendChild(header);
    if (s.expanded)
      box.appendChild(
        el("div", { text: s.body, style: "padding:8px;color:rgb(var(--c-fg) / 0.8)" }),
      );
    return box;
  },
  splitter(s) {
    // v1: .cb-split layout (base.css) with the splitter.js divider seam.
    const split = el("div", {
      style: "display:flex;width:220px;height:90px;border:1px solid rgb(var(--c-accent) / 0.3)",
    });
    split.appendChild(
      el("div", {
        text: s.leftLabel,
        style:
          "flex:0 0 90px;padding:8px;background:rgb(var(--c-accent) / 0.04);border-right:1px solid rgb(var(--c-accent) / 0.25);color:rgb(var(--c-fg) / 0.8)",
      }),
    );
    // The drag seam (4px gutter, col-resize cursor).
    split.appendChild(
      el("div", { style: "flex:0 0 4px;background:rgb(var(--c-accent) / 0.2);cursor:var(--cursor-col-resize)" }),
    );
    split.appendChild(
      el("div", {
        text: s.rightLabel,
        style: "flex:1 1 auto;padding:8px;color:rgb(var(--c-fg) / 0.8)",
      }),
    );
    return split;
  },
  divider(s) {
    // v1: dashed rule (base.css #content h2::before) + menu separator look.
    const box = el("div", { style: "display:flex;align-items:center;gap:20px" });
    box.appendChild(
      el("div", {
        style: "width:120px;border-top:1px dashed rgb(var(--c-accent) / 0.3);height:0",
      }),
    );
    box.appendChild(
      el("div", { style: "height:50px;border-left:1px dashed rgb(var(--c-accent) / 0.3);width:0" }),
    );
    return box;
  },
  sidebar(s) {
    const sb = el("cb-sidebar", { style: "width:160px;height:100%" });
    for (const sec of s.sections) {
      const section = el("cb-sidebar-section", { header: sec.header });
      for (const it of sec.items) {
        const item = el("cb-sidebar-item", { value: it.value, text: it.label });
        if (it.active) item.setAttribute("active", "");
        section.appendChild(item);
      }
      sb.appendChild(section);
    }
    return sb;
  },
  toolbar(s) {
    const tb = el("cb-toolbar", { style: "width:240px" });
    for (const b of s.buttons) {
      const btn = el("button", {});
      btn.appendChild(px(b.glyph));
      btn.appendChild(document.createTextNode(b.label));
      tb.appendChild(btn);
    }
    return tb;
  },
  statusbar(s) {
    const sb = el("cb-statusbar", { text: s.text, style: `width:${s.width}px` });
    return sb;
  },
  "app-bar"(s) {
    // v1: top action bar built from cb-toolbar (document apps).
    const tb = el("cb-toolbar", { style: "width:240px" });
    tb.appendChild(
      el("span", {
        text: s.title,
        style: "color:rgb(var(--c-fg) / 0.9);font-size:15px;flex:1 1 auto",
      }),
    );
    for (const a of s.actions) {
      const btn = el("button", {});
      btn.appendChild(px(a.glyph));
      btn.appendChild(document.createTextNode(a.label));
      tb.appendChild(btn);
    }
    return tb;
  },

  // ── Navigation / selection ──────────────────────────────────────
  tabs(s) {
    const tabs = el("cb-tabs", { style: "width:240px" });
    for (const t of s.tabs) {
      const tab = el("cb-tab", { value: t.value, text: t.label });
      if (t.active) tab.setAttribute("active", "");
      tabs.appendChild(tab);
    }
    return tabs;
  },
  menu(s) {
    return buildMenu(s.items, "cb-context-menu");
  },
  "context-menu"(s) {
    return buildMenu(s.items, "cb-context-menu");
  },
  popover(s) {
    // v1: popovers reuse the menu/dialog floating-panel chrome (cb-menu.css).
    const wrap = el("div", { style: "position:relative;padding-top:14px" });
    const pop = el("div", {
      class: "cb-context-menu open",
      style: "position:relative;transform:none;opacity:1;min-width:200px;padding:8px 10px",
    });
    pop.textContent = s.body;
    if (s.arrow) {
      const arrow = el("div", {
        style:
          "position:absolute;top:-6px;left:24px;width:10px;height:10px;background:var(--bg-window);" +
          "border-left:1px solid rgb(var(--c-accent) / 0.55);border-top:1px solid rgb(var(--c-accent) / 0.55);transform:rotate(45deg)",
      });
      pop.appendChild(arrow);
    }
    wrap.appendChild(pop);
    return wrap;
  },
  "list-tile"(s) {
    // v1: folder-view list row idiom — leading glyph + title + subtitle + trailing.
    const row = el("div", {
      class: "cb-list-item" + (s.selected ? " is-selected" : ""),
      style: `width:${s.width}px;gap:8px`,
    });
    row.appendChild(glyphWrap(s.leadingGlyph, "cb-folder-view-list-glyph"));
    const main = el("div", { style: "flex:1 1 auto;min-width:0;display:flex;flex-direction:column" });
    main.appendChild(el("span", { text: s.title }));
    main.appendChild(
      el("span", { text: s.subtitle, style: "font-size:12px;color:rgb(var(--c-fg) / 0.55)" }),
    );
    row.appendChild(main);
    row.appendChild(
      el("span", { text: s.trailing, style: "font-size:12px;color:rgb(var(--c-fg) / 0.55)" }),
    );
    return row;
  },
  "list-view"(s) {
    // v1: folder-view list layout (cb-table-backed) — but the manifest sample
    // is a simple stacked row list, which v1 renders as folder-view-list-name
    // rows. Use the cb-table folder-view list idiom.
    const wrap = el("div", {
      class: "cb-folder-view-list-wrap",
      style: `width:${s.width}px;height:120px;border:1px solid rgb(var(--c-accent) / 0.3)`,
    });
    const table = el("cb-table", {});
    table.columns = [
      {
        id: "name",
        header: "Name",
        sortable: false,
        resizable: false,
        width: s.width,
        cell: (r) => {
          const nameWrap = el("span", { class: "cb-folder-view-list-name" });
          nameWrap.appendChild(glyphWrap(r.glyph, "cb-folder-view-list-glyph"));
          nameWrap.appendChild(el("span", { text: r.title }));
          return nameWrap;
        },
      },
    ];
    table.data = s.rows;
    table.rowClass = (row) => (row.selected ? "is-selected" : null);
    wrap.appendChild(table);
    return wrap;
  },
  "virtual-grid"(s) {
    // v1: folder-view icon grid (cb-folder-view-grid + tiles).
    const grid = el("div", {
      class: "cb-folder-view-grid",
      style: `width:${s.width}px;height:160px`,
    });
    for (const t of s.tiles) {
      const tile = el("div", { class: "cb-folder-view-tile" + (t.selected ? " is-selected" : "") });
      tile.appendChild(glyphWrap(t.glyph, "cb-folder-view-glyph"));
      tile.appendChild(el("div", { class: "cb-folder-view-name", text: t.title }));
      grid.appendChild(tile);
    }
    return grid;
  },
  tree(s) {
    const tree = el("cb-tree", { style: "width:200px;height:110px" });
    const expanded = new Set();
    const toNodes = (nodes) =>
      nodes.map((n) => {
        if (n.expanded) expanded.add(n.id);
        return {
          id: n.id,
          label: n.label,
          icon: "px-folder",
          ...(n.children ? { children: toNodes(n.children) } : {}),
        };
      });
    tree.nodes = toNodes(s.nodes);
    tree.expanded = expanded;
    // selected leaf
    const findSelected = (nodes) => {
      for (const n of nodes) {
        if (n.selected) return n.id;
        if (n.children) {
          const hit = findSelected(n.children);
          if (hit) return hit;
        }
      }
      return null;
    };
    const sel = findSelected(s.nodes);
    if (sel) tree.value = sel;
    return tree;
  },

  // ── Data ────────────────────────────────────────────────────────
  table(s) {
    const wrap = el("div", { style: `width:${s.width}px;height:120px;overflow:auto` });
    const table = el("cb-table", {});
    table.columns = s.columns.map((c) => ({
      id: c.id,
      header: c.header,
      align: c.align,
      width: c.id === "name" ? 180 : 80,
    }));
    table.data = s.rows;
    // Pre-apply the sample's sort so the sort indicator renders.
    if (s.sortCol) {
      table.addEventListener("connect-done", () => {});
    }
    wrap.appendChild(table);
    // Apply sort after the element upgrades (next microtask).
    queueMicrotask(() => {
      try {
        if (table._table && s.sortCol) {
          table._state.sorting = [{ id: s.sortCol, desc: s.sortDir === "desc" }];
          table._table.setOptions((prev) => ({ ...prev, state: table._state }));
          table._render();
        }
      } catch {}
    });
    return wrap;
  },
  spreadsheet(s) {
    // v1: sheet app editable grid (cb-table-style chrome).
    const tbl = el("table", {
      style:
        "border-collapse:collapse;font-family:'VT323',monospace;font-size:14px;color:rgb(var(--c-fg) / 0.9)",
    });
    const head = el("tr", {});
    head.appendChild(cellTd("", true, false));
    for (const c of s.cols) head.appendChild(cellTd(c, true, false));
    tbl.appendChild(head);
    for (let r = 1; r <= s.rowCount; r++) {
      const tr = el("tr", {});
      tr.appendChild(cellTd(String(r), true, false));
      for (const c of s.cols) {
        const key = c + r;
        const active = key === s.activeCell;
        tr.appendChild(cellTd(s.cells[key] || "", false, active));
      }
      tbl.appendChild(tr);
    }
    return tbl;

    function cellTd(text, header, active) {
      return el("td", {
        text,
        style:
          "border:1px solid rgb(var(--c-accent) / 0.3);padding:2px 8px;min-width:54px;height:22px;" +
          (header
            ? "background:rgb(var(--c-accent) / 0.12);text-align:center;color:rgb(var(--c-fg) / 0.7)"
            : "background:var(--bg-input)") +
          (active ? ";outline:2px solid rgb(var(--c-accent) / 0.8);outline-offset:-2px" : ""),
      });
    }
  },
  empty(s) {
    return el("cb-empty", { text: s.text, style: "width:220px" });
  },
  progress(s) {
    const box = el("div", { style: "display:flex;flex-direction:column;gap:14px" });
    for (const v of s.variants) {
      if (v.variant === "indeterminate-pulse") {
        box.appendChild(el("progress", { style: `width:${s.width}px` })); // no value = indeterminate
      } else {
        const p = el("progress", {
          value: v.value,
          max: 1,
          style: `width:${s.width}px` + (v.variant === "thin" ? ";height:4px" : ""),
        });
        box.appendChild(p);
      }
    }
    return box;
  },

  // ── Window / app root ───────────────────────────────────────────
  window(s) {
    return buildWindow({ title: s.title, width: s.width, height: s.height, body: s.body });
  },
  "document-window"(s) {
    return buildWindow({
      title: s.title,
      width: s.width,
      height: s.height,
      body: s.body,
      document: true,
      fileIcon: s.fileIcon,
      dirty: s.dirty,
    });
  },
  dialog(s) {
    return buildDialog(s);
  },

  // ── Media ───────────────────────────────────────────────────────
  img(s) {
    return el("img", {
      src: "/" + s.src,
      width: s.width,
      height: s.height,
      style: `object-fit:${s.fit};image-rendering:pixelated`,
    });
  },

  // ── DOM-only (chrome we own around the inner surface) ───────────
  "rich-text-editor"(s) {
    const box = el("div", {
      style:
        `width:${s.width}px;height:${s.height}px;border:1px solid rgb(var(--c-accent) / 0.4);` +
        "background:var(--bg-input);padding:8px;font-family:'Cairo',sans-serif;color:rgb(var(--c-fg) / 0.9);overflow:auto",
    });
    box.textContent = s.content;
    return box;
  },
  "code-editor"(s) {
    // v1 CodeMirror chrome: gutter + line area; we own the box.
    const box = el("div", {
      style:
        `width:${s.width}px;height:${s.height}px;border:1px solid rgb(var(--c-accent) / 0.4);` +
        "background:var(--bg-input);display:flex;font-family:'VT323',monospace;font-size:14px;overflow:hidden",
    });
    const lines = s.content.split("\n");
    const gutter = el("div", {
      style:
        "flex:0 0 auto;padding:6px 6px;background:rgb(var(--c-accent) / 0.06);color:rgb(var(--c-fg) / 0.45);text-align:right;border-right:1px solid rgb(var(--c-accent) / 0.25)",
    });
    const code = el("div", { style: "flex:1 1 auto;padding:6px 8px;color:rgb(var(--c-fg) / 0.9);white-space:pre" });
    lines.forEach((ln, i) => {
      gutter.appendChild(el("div", { text: String(i + 1) }));
      code.appendChild(el("div", { text: ln }));
    });
    box.append(gutter, code);
    return box;
  },
  video(s) {
    // v1: native <video> + control bar; we own the box + bar chrome.
    const box = el("div", {
      style: `width:${s.width}px;height:${s.height}px;background:#000;position:relative;border:1px solid rgb(var(--c-accent) / 0.4)`,
    });
    const bar = el("div", {
      style:
        "position:absolute;left:0;right:0;bottom:0;height:24px;background:rgb(var(--c-accent) / 0.85);display:flex;align-items:center;gap:8px;padding:0 8px",
    });
    const play = px("px-play");
    play.style.cssText = "width:14px;height:14px;color:#fff";
    bar.appendChild(play);
    bar.appendChild(
      el("div", { style: "flex:1 1 auto;height:4px;background:rgba(255,255,255,0.35)" }),
    );
    box.appendChild(bar);
    return box;
  },
  webview(s) {
    // v1: native <iframe sandbox>; chrome we own is the bordered frame.
    return el("div", {
      style:
        `width:${s.width}px;height:${s.height}px;border:1px solid rgb(var(--c-accent) / 0.5);` +
        "background:var(--bg-input);box-shadow:inset 0 0 0 1px rgb(var(--c-accent) / 0.12)",
    });
  },
};

// ── shared builders ──────────────────────────────────────────────────

// Stamp the exact DOM menu.js builds for a flat menu (no submenu/lazy bits).
function buildMenu(items, className) {
  const menu = el("div", { class: className + " open", style: "position:relative;transform:none;opacity:1" });
  for (const it of items) {
    if (it.separator) {
      menu.appendChild(el("div", { class: "cb-context-menu-separator" }));
      continue;
    }
    if (it.header) {
      menu.appendChild(el("div", { class: "cb-context-menu-header", text: it.header }));
      continue;
    }
    const item = el("div", {
      class:
        "cb-context-menu-item" +
        (it.disabled ? " is-disabled" : "") +
        (it.danger ? " cb-context-menu-danger" : ""),
    });
    const label = el("span", { class: "cb-context-menu-label", text: it.label });
    if (it.danger) label.style.color = "rgb(200 60 60)";
    item.appendChild(label);
    menu.appendChild(item);
  }
  return menu;
}

// Stamp the exact DOM cb-window.js builds (titlebar + body chrome). We do NOT
// instantiate the live cb-window element here — it absolute-positions, clamps
// to the viewport, and registers in the window manager, none of which suits a
// fixed-size gallery cell. The DOM + cb-window.css give the identical render.
function buildWindow({ title, width, height, body, document: isDoc, fileIcon, dirty }) {
  const win = el("cb-window", {
    class: "fade-in visible active",
    style: `position:relative;width:${width}px;height:${height}px;opacity:1`,
  });
  if (isDoc) win.setAttribute("document", "");
  if (dirty) win.setAttribute("data-dirty", "");

  const titlebar = el("cb-titlebar", {});
  titlebar.appendChild(el("cb-close", {}));
  titlebar.appendChild(el("cb-minimize", {}));
  titlebar.appendChild(el("cb-maximize", {}));

  const titleSpan = el("span", { class: "cb-title" });
  if (isDoc) {
    titleSpan.setAttribute("data-document-title", "");
    if (fileIcon) titleSpan.appendChild(el("span", { class: "cb-title-icon px-icon " + fileIcon }));
  }
  const labelEl = el("span", { class: "cb-title-label", text: title });
  titleSpan.appendChild(labelEl);
  if (isDoc) titleSpan.appendChild(el("span", { class: "cb-title-chevron", text: "▾" }));
  titlebar.appendChild(titleSpan);
  titlebar.appendChild(el("cb-collapse", {}));
  win.appendChild(titlebar);

  // Body. The live cb-window puts content in a shadow root on cb-body; for the
  // gallery the visible chrome is the cb-body box + the content, so render the
  // content as a light child (cb-window.css styles the cb-body box the same).
  const bodyEl = el("cb-body", {});
  const inner = el("div", { style: "padding:10px 12px;color:rgb(var(--c-fg) / 0.85)" });
  inner.textContent = body;
  bodyEl.appendChild(inner);
  win.appendChild(bodyEl);

  win.appendChild(el("cb-resize", {}));
  return win;
}

// Stamp the exact dialog DOM: a cb-window.cb-dialog with .cb-dialog-body +
// .cb-dialog-buttons (matching dialog.js). cb-window.css + cb-dialog.css style it.
function buildDialog(s) {
  const win = el("cb-window", {
    class: "cb-dialog fade-in visible",
    style: `position:relative;width:${s.width}px;opacity:1`,
  });
  const titlebar = el("cb-titlebar", {});
  titlebar.appendChild(el("cb-close", {}));
  const titleSpan = el("span", { class: "cb-title", text: s.title });
  titlebar.appendChild(titleSpan);
  titlebar.appendChild(el("cb-collapse", {}));
  win.appendChild(titlebar);

  const bodyEl = el("cb-body", {});
  const dlgBody = el("div", { class: "cb-dialog-body", text: s.message });
  bodyEl.appendChild(dlgBody);
  const btns = el("div", { class: "cb-actions cb-dialog-buttons" });
  for (const b of s.buttons) {
    const btn = el("button", { class: "cb-dialog-btn" + (b.kind ? " primary" : ""), text: b.label });
    if (b.kind === "danger") {
      btn.style.cssText =
        "border-color:rgb(200 60 60 / 0.7);color:rgb(200 60 60);background:rgb(200 60 60 / 0.12)";
    }
    btns.appendChild(btn);
  }
  bodyEl.appendChild(btns);
  win.appendChild(bodyEl);
  return win;
}

// ── mount ────────────────────────────────────────────────────────────
async function main() {
  const root = document.getElementById("gallery");
  for (const w of WIDGETS) {
    const cell = el("div", { class: "wcell", "data-widget": w.id });
    cell.style.width = w.size.w + "px";
    cell.style.height = w.size.h + "px";
    const label = el("div", { class: "wlabel", text: w.name });
    const stage = el("div", { class: "wstage" });
    cell.append(label, stage);
    const group = el("div", { class: "wgroup" });
    group.append(el("div", { class: "wgroup-id", text: w.id }), cell);
    root.appendChild(group);

    const fn = RENDER[w.id];
    if (!fn) {
      stage.appendChild(el("div", { class: "wmiss", text: "(no renderer)" }));
      continue;
    }
    try {
      const node = await fn(w.sample, w);
      if (node) stage.appendChild(node);
    } catch (err) {
      console.error("[v1-gallery] render failed for", w.id, err);
      stage.appendChild(el("div", { class: "wmiss", text: "ERR: " + err.message }));
    }
  }
  // Signal readiness for the capture script.
  document.documentElement.setAttribute("data-gallery-ready", "1");
}

main();
