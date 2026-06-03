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
import "/legacy/components/cb-tree.js";
import "/legacy/components/cb-tabs.js";
import "/legacy/components/cb-sidebar.js";
import "/legacy/components/cb-empty.js";
import "/legacy/components/cb-select.js";
import "/legacy/components/cb-table.js";

import { identiconSvg } from "/legacy/apps/buzz/identicon.js";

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
    // v1's REAL buttons (audit): the DEFAULT base.css `button {}` look in its
    // four states (rest/hover/active/disabled) + v1's actual "primary" button,
    // which is .cb-dialog-btn.primary (css/cb-dialog.css) — NOT the dead
    // button[data-kind=primary|danger|ghost] / [data-compact] variants, which
    // no v1 markup ever sets. We force :hover/:active visuals (the gallery is a
    // static shot) by replaying the exact base.css state rules inline.
    const box = el("div", { style: "display:flex;flex-direction:column;gap:8px;align-items:flex-start" });

    // Default base button — rest.
    box.appendChild(el("button", { text: s.label }));
    // Default base button — hover (replays `button:hover` from base.css).
    box.appendChild(
      el("button", { text: s.label, style: "background:rgb(var(--c-accent) / 0.1)" }),
    );
    // Default base button — active (replays `button:active`).
    box.appendChild(
      el("button", { text: s.label, style: "background:rgb(var(--c-accent) / 0.18)" }),
    );
    // Default base button — disabled (the `button:disabled` rule applies live).
    box.appendChild(el("button", { text: s.label, disabled: true }));

    // v1's real affirmative button = .cb-dialog-btn.primary (cb-dialog.css).
    box.appendChild(el("button", { class: "cb-dialog-btn primary", text: s.label }));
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
    // v1's REAL autocomplete (audit): the Run-dialog typeahead — the
    // .cb-run-input text field with the .cb-context-menu.cb-run-popup
    // suggestions popup of .cb-run-suggestion rows (js/run-dialog.js
    // renderSuggestions; styled by css/cb-run-dialog.css + css/cb-menu.css),
    // one row .is-highlighted. Each row is icon-slot + label (the path-hint
    // span only appears for path suggestions; app-name suggestions omit it).
    const box = el("div", { style: `position:relative;display:inline-block;width:${s.width}px` });
    box.appendChild(
      el("input", {
        class: "cb-run-input",
        type: "text",
        value: s.value,
        spellcheck: false,
        autocomplete: "off",
      }),
    );
    const popup = el("div", {
      class: "cb-context-menu cb-run-popup open",
      style: `position:absolute;left:0;top:34px;transform:none;opacity:1;min-width:${s.width}px`,
    });
    s.options.forEach((opt, i) => {
      const row = el("div", {
        class: "cb-context-menu-item cb-run-suggestion" + (i === s.highlightedIndex ? " is-highlighted" : ""),
      });
      const ico = el("span", { class: "cb-run-suggestion-icon" });
      ico.appendChild(px("px-zap")); // run suggestions stamp a glyph via paintGlyph
      row.appendChild(ico);
      row.appendChild(el("span", { class: "cb-run-suggestion-label", text: opt }));
      popup.appendChild(row);
    });
    box.appendChild(popup);
    return box;
  },
  "token-field"(s) {
    // v1's REAL token field (audit) = Calendar event-editor attendee chips:
    // a flex-wrap row of .cal-editor-attendee-chip pills (accent-tinted, rounded,
    // each with a px-cancel "x") ABOVE a "+ Add invitee" <details>/<summary>
    // picker affordance. NOT Mail compose (whose To: is a single-recipient
    // dropdown, not a multi-token chip row).
    const box = el("div", { style: `display:flex;flex-direction:column;gap:4px;width:${s.width}px` });
    const chips = el("div", { style: "display:flex;flex-wrap:wrap;gap:4px" });
    for (const t of s.tokens) {
      const chip = el("span", {
        style:
          "background:rgb(var(--c-accent) / 0.18);border:1px solid rgb(var(--c-accent) / 0.3);" +
          "border-radius:10px;padding:1px 4px 1px 8px;font-size:12px;display:inline-flex;align-items:center;gap:4px",
      });
      chip.appendChild(document.createTextNode(t));
      const x = el("button", {
        style: "background:transparent;border:none;color:inherit;font:inherit;font-size:11px;padding:0 2px;cursor:var(--cursor-pointer)",
      });
      x.appendChild(px("px-cancel"));
      chip.appendChild(x);
      chips.appendChild(chip);
    }
    box.appendChild(chips);
    // "+ Add invitee" picker affordance (the <summary> of the attendee picker).
    box.appendChild(
      el("div", {
        text: s.placeholder,
        style: "font-size:13px;color:rgb(var(--c-accent) / 0.9);cursor:var(--cursor-pointer)",
      }),
    );
    return box;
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
    // v1's REAL badges (audit):
    //   count — the weave .console-badge count pill: accent-tinted
    //     (rgb(var(--c-accent)/0.25)) rounded (radius 8px) pill, rgb(var(--c-fg))
    //     text, 11px, padding 0 5px.
    //   dot   — the css/cb-taskbar.css .cb-tray-dot notification dot: 6px round
    //     #f44 dot with a soft red glow.
    const row = el("div", { style: "display:flex;align-items:center;gap:18px" });
    for (const mode of s.modes) {
      if (mode.dot) {
        row.appendChild(
          el("span", {
            style:
              "width:6px;height:6px;border-radius:50%;background:#f44;display:inline-block;" +
              "box-shadow:0 0 4px rgba(255, 80, 80, 0.7)",
          }),
        );
      } else {
        row.appendChild(
          el("span", {
            text: String(mode.count),
            style:
              "display:inline-block;padding:0 5px;border-radius:8px;font-size:11px;line-height:14px;" +
              "background:rgb(var(--c-accent) / 0.25);color:rgb(var(--c-fg))",
          }),
        );
      }
    }
    return row;
  },
  banner(s) {
    // v1's REAL banners (audit):
    //   readonly — the page/sheet/text accent-tint strip (.text-banner):
    //     padding 4px 10px, bg accent/0.12, border-bottom 1px accent/0.35.
    //   info     — the server notice (.server-banner): padding 6px 10px,
    //     border-left 3px accent/0.5, bg accent/0.06.
    //   warning  — the server warning (.server-banner-warn): same as info but
    //     border-left-color 220 60 60/0.7 + bg 220 60 60/0.08.
    const box = el("div", { style: "display:flex;flex-direction:column;gap:8px;width:240px" });
    const styles = {
      readonly:
        "padding:4px 10px;font-size:13px;line-height:1.2;background:rgb(var(--c-accent) / 0.12);" +
        "border-bottom:1px solid rgb(var(--c-accent) / 0.35);color:rgb(var(--c-fg) / 0.85)",
      info:
        "padding:6px 10px;font-size:13px;line-height:1.45;border-left:3px solid rgb(var(--c-accent) / 0.5);" +
        "background:rgb(var(--c-accent) / 0.06);color:rgb(var(--c-fg) / 0.78)",
      warning:
        "padding:6px 10px;font-size:13px;line-height:1.45;border-left:3px solid rgb(220 60 60 / 0.7);" +
        "background:rgb(220 60 60 / 0.08);color:rgb(var(--c-fg) / 0.78)",
    };
    const labels = {
      readonly: s.text,
      info: "Listening on port 8080.",
      warning: "This server is reachable by anyone on your network.",
    };
    for (const v of s.variants) {
      box.appendChild(el("div", { text: labels[v], style: styles[v] }));
    }
    return box;
  },
  chip(s) {
    // v1's REAL chip (audit) = Calendar event-editor attendee token
    // (.cal-editor-attendee-chip): accent-tinted (rgb(var(--c-accent)/0.18))
    // rounded (radius 10px) pill, 1px accent/0.3 border, 12px font, with a
    // px-cancel "x" remove button. NOT .filter-btn (dead CSS, no v1 markup).
    const row = el("div", { style: "display:flex;flex-wrap:wrap;gap:4px;align-items:center" });
    for (const c of s.chips) {
      const chip = el("span", {
        style:
          "background:rgb(var(--c-accent) / 0.18);border:1px solid rgb(var(--c-accent) / 0.3);" +
          "border-radius:10px;padding:1px 4px 1px 8px;font-size:12px;display:inline-flex;align-items:center;gap:4px",
      });
      chip.appendChild(document.createTextNode(c.label));
      const x = el("button", {
        style: "background:transparent;border:none;color:inherit;font:inherit;font-size:11px;padding:0 2px;cursor:var(--cursor-pointer)",
      });
      x.appendChild(px("px-cancel"));
      chip.appendChild(x);
      row.appendChild(chip);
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
    // v1's REAL divider (audit) = the canonical menu/start-menu separator
    // (.cb-context-menu-separator): a 1px horizontal rule, rgb(var(--c-accent)/0.35),
    // margin 2px 0. v1 only ever renders horizontal 1px rules — NOT the dead
    // #content h2 dashed rule, and there is no vertical-divider render site.
    return el("div", {
      style: "width:160px;height:1px;background:rgb(var(--c-accent) / 0.35);margin:2px 0",
    });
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
    // v1's REAL popover (audit) = Buzz's openPopover primitive panel
    // (.cb-buzz-smiley-popover, js/apps/buzz/popover-styles.css): a plain
    // body-mounted bordered panel — var(--bg-window) bg, 1px accent/0.55 border,
    // 2px 2px 0 accent/0.2 box-shadow, 4px padding. v1 has NO arrow tail.
    return el("div", {
      style:
        "background:var(--bg-window);border:1px solid rgb(var(--c-accent) / 0.55);" +
        "box-shadow:2px 2px 0 rgb(var(--c-accent) / 0.2);padding:4px 10px;min-width:200px;" +
        "font-family:'VT323',monospace;font-size:14px;color:rgb(var(--c-fg) / 0.85)",
      text: s.body,
    });
  },
  "list-tile"(s) {
    // v1 ListTile (audit) = the folder-view tile: icon + label ONLY (no subtitle/
    // trailing — size/date are separate cb-table columns, not baked into the
    // tile). grid layout = .cb-folder-view-tile (80px vertical cell, centered
    // glyph + name); list layout = .cb-folder-view-list-name (inline glyph+label).
    if (s.layout === "list") {
      const name = el("span", { class: "cb-folder-view-list-name" });
      name.appendChild(glyphWrap(s.icon, "cb-folder-view-list-glyph"));
      name.appendChild(el("span", { text: s.label }));
      return name;
    }
    const tile = el("div", {
      class: "cb-folder-view-tile" + (s.selected ? " is-selected" : ""),
      style: `width:${s.width}px`,
    });
    tile.appendChild(glyphWrap(s.icon, "cb-folder-view-glyph"));
    tile.appendChild(el("div", { class: "cb-folder-view-name", text: s.label }));
    return tile;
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
    // v1 <progress> (audit) styled by css/base.css: always 8px tall. Determinate
    // (wire value/max bar) + indeterminate (viewer, no value → -45deg hatch).
    // The "thin" variant has no v1 basis — dropped.
    const box = el("div", { style: "display:flex;flex-direction:column;gap:14px" });
    for (const v of s.variants) {
      if (v.variant === "indeterminate") {
        box.appendChild(el("progress", { style: `width:${s.width}px` })); // no value = indeterminate hatch
      } else {
        box.appendChild(el("progress", { value: v.value, max: 1, style: `width:${s.width}px` }));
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
    // v1's REAL video chrome (audit) = Flick's stage + transport, replicating
    // js/apps/flick/template.html + style.css. NOT an accent-overlay bar.
    //   .flick-body  — grid: [stage 1fr] / [transport auto]
    //   .flick-stage — #000 background, the native <video> object-fit:contain
    //   .flick-transport — a SEPARATE row BELOW the stage: var(--bg-button) bg,
    //     border-top 1px accent/0.4, padding 6px 8px, gap 8px
    //   .flick-btn   — bordered button (1px accent/0.4, var(--bg-window) bg,
    //     accent fg, h22 padding 0 10px) holding a px-play glyph
    //   .flick-seek-slot — flex:1 holding the cb-seek slider track
    //   .flick-progress  — right-aligned frame counter text "— / —"
    const body = el("div", {
      style:
        `width:${s.width}px;height:${s.height}px;display:grid;grid-template-rows:1fr auto;` +
        "box-sizing:border-box;background:var(--bg-window);border:1px solid rgb(var(--c-accent) / 0.4)",
    });
    // Stage — black box with the native <video> (poster frame; no src).
    const stage = el("div", {
      style: "background:#000;display:flex;align-items:center;justify-content:center;overflow:hidden",
    });
    stage.appendChild(
      el("video", {
        style: "display:block;max-width:100%;max-height:100%;width:100%;height:100%;object-fit:contain;background:#000",
      }),
    );
    body.appendChild(stage);
    // Transport row BELOW the stage.
    const transport = el("div", {
      style:
        "display:flex;align-items:center;gap:8px;padding:6px 8px;" +
        "border-top:1px solid rgb(var(--c-accent) / 0.4);background:var(--bg-button)",
    });
    const btn = el("button", {
      style:
        "height:22px;padding:0 10px;border:1px solid rgb(var(--c-accent) / 0.4);" +
        "background:var(--bg-window);color:rgb(var(--c-accent));font-family:'VT323',monospace;" +
        "font-size:14px;letter-spacing:0.04em;line-height:1;display:inline-flex;align-items:center;gap:6px",
    });
    const playIco = px("px-play");
    playIco.style.cssText = "font-size:11px;line-height:1";
    btn.appendChild(playIco);
    transport.appendChild(btn);
    // Seek slot (cb-seek slider) — flex-fill track.
    const seekSlot = el("div", { style: "flex:1;display:flex;align-items:center" });
    seekSlot.appendChild(el("input", { type: "range", min: 0, max: 100, value: 0, style: "flex:1;width:100%" }));
    transport.appendChild(seekSlot);
    // Progress counter.
    transport.appendChild(
      el("div", {
        text: "— / —",
        style:
          "font-family:'VT323',monospace;font-size:14px;color:rgb(var(--c-accent) / 0.85);" +
          "letter-spacing:0.04em;min-width:96px;text-align:right",
      }),
    );
    body.appendChild(transport);
    return body;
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
    // v1's affirmative button is .cb-dialog-btn.primary — there is NO .danger
    // variant in cb-dialog.css, so the affirmative action renders the primary
    // (accent-tinted) look regardless of its semantic kind.
    const btn = el("button", { class: "cb-dialog-btn" + (b.kind ? " primary" : ""), text: b.label });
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
