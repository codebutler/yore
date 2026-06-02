// System tray — live tray icon registry replacing the static TRAY_ICONS array.
//
// Provides the same API surface as v1 js/taskbar/tray.js:
//   add(spec), update(id, patch), remove(id), has(id),
//   setStyleVars(id, vars), flashActivity(id), flushPending(), finishBootstrap().
//
// Internal render(id) inserts/updates/removes realized icon elements inside the
// realized <div data-tray> container. Icons support:
//   - [attention]: red pulse dot overlay (cb-tray-pulse keyframes).
//   - [playing]: EQ-bar overlay (three <i> bars driven by --eq-1/2/3 CSS vars).
//   - enter animation: width:0→18px + opacity:0→1.
//   - leave animation: width→0, opacity→0, margin-right→-4px; remove after 200ms.
//
// Exports:
//   Tray(): ElementSpec  — the container spec (no children at build time).
//   startTray(el): TrayAPI  — wires the live registry; returns the API.
//   type TraySpec / TrayAPI.
import { Box } from "/js/lib/pc-ui/primitives.ts";
import { Icon } from "/js/lib/pc-ui/widgets/icon.tsx";
import type { ElementSpec, StyleObject } from "/js/lib/pc-ui/types.ts";
import { realize } from "/js/lib/pc-ui-dom/renderer.ts";
import { withActiveCss } from "/js/lib/pc-ui-dom/active-emotion.ts";
import { globalCss } from "/js/lib/pc-ui-dom/global-emotion.ts";
import { openMenuAt } from "/js/lib/pc-ui-dom/menu-host.ts";

// ── Types ─────────────────────────────────────────────────────────────────────

/** A tray icon registration. */
export interface TraySpec {
  id: string;
  /** px-class string or DOM node glyph (e.g. a small <canvas>). */
  icon: string;
  /** Tooltip label + aria-label. */
  tooltip?: string;
  /** When truthy, shows the pulsing red attention dot overlay. */
  attention?: boolean;
  /** When truthy, shows the animated EQ-bar overlay (replaces the glyph). */
  playing?: boolean;
  /** Click handler (host realm). */
  onClick?: () => void;
  /** Right-click menu items. */
  contextMenu?: { label: string; onSelect: () => void }[];
  /** Custom CSS variables to set on the icon element (e.g. --eq-1, --eq-2, --eq-3). */
  styleVars?: Record<string, string>;
}

export interface TrayAPI {
  add(spec: TraySpec): void;
  update(id: string, patch: Partial<TraySpec>): void;
  remove(id: string): void;
  has(id: string): boolean;
  setStyleVars(id: string, vars: Record<string, string>): void;
  flashActivity(id: string): void;
  flushPending(): void;
  finishBootstrap(): void;
}

// ── Styles ────────────────────────────────────────────────────────────────────

// v1 cb-tray: gap:4px, padding:0 8px, border-left, overflow:hidden.
const TRAY_STYLE: StyleObject = {
  display: "inline-flex",
  alignItems: "center",
  flex: "0 0 auto",
  gap: "4px",
  padding: "0 8px",
  borderLeft: "1px solid rgb(var(--c-accent) / 0.35)",
  overflow: "hidden",
  transition: "padding-left 180ms ease-out, padding-right 180ms ease-out, border-left-width 180ms ease-out, opacity 180ms ease-out",
};

// v1 cb-tray.is-empty: padding→0, border-width→0, opacity→0.
const TRAY_EMPTY_STYLE: Partial<CSSStyleDeclaration> = {
  paddingLeft: "0",
  paddingRight: "0",
  borderLeftWidth: "0",
  opacity: "0",
};

// v1 cb-tray-icon: 18×18px, pointer, color fg/0.85, overflow:hidden.
// Hover is color-only (no background) per v1 cb-taskbar.css:255-257.
const ICON_BASE_CSS = `
  display:inline-flex;
  align-items:center;
  justify-content:center;
  position:relative;
  width:18px;
  height:18px;
  cursor:var(--cursor-pointer);
  color:rgb(var(--c-fg)/0.85);
  overflow:hidden;
  flex:0 0 auto;
  transition:width 180ms ease-out,opacity 180ms ease-out,margin-right 180ms ease-out;
`;

let keyframesInjected = false;

function injectTrayKeyframes(): void {
  if (keyframesInjected) return;
  keyframesInjected = true;
  const style = document.createElement("style");
  style.textContent = `
@keyframes cb-tray-pulse {
  0%,100% { transform:scale(1); opacity:1; }
  50%      { transform:scale(1.3); opacity:0.6; }
}
@keyframes cb-network-activity {
  0%   { filter: brightness(1.8); }
  100% { filter: brightness(1); }
}
`;
  document.head.appendChild(style);
}

// ── Container spec ────────────────────────────────────────────────────────────

/**
 * Inert container spec. startTray() populates it live.
 */
export function Tray(): ElementSpec {
  return <Box style={TRAY_STYLE} data-tray="" />;
}

// ── Live registry ─────────────────────────────────────────────────────────────

/**
 * Wire the tray registry on the realized [data-tray] container.
 * Returns the TrayAPI that apps and the taskbar boot call.
 */
export function startTray(container: HTMLElement): TrayAPI {
  injectTrayKeyframes();

  const registry = new Map<string, TraySpec>();
  const nodes = new Map<string, HTMLElement>();
  let bootstrapping = true;

  function updateEmptyState(): void {
    // v1 syncEmptyState: exclude .leaving icons from the "has any" check.
    // In v2, nodes.size already excludes leaving icons (we delete from the map
    // immediately in render() before the leave animation). This matches v1's
    // `:not(.leaving)` DOM query result.
    const empty = nodes.size === 0;
    if (empty) {
      Object.assign(container.style, TRAY_EMPTY_STYLE);
    } else {
      container.style.paddingLeft = "";
      container.style.paddingRight = "";
      container.style.borderLeftWidth = "";
      container.style.opacity = "";
    }
  }

  function applyAttentionState(el: HTMLElement, spec: TraySpec): void {
    if (spec.attention) el.setAttribute("attention", "");
    else el.removeAttribute("attention");
    const dot = el.querySelector<HTMLElement>(`[data-tray-dot="${spec.id}"]`);
    if (dot) {
      if (spec.attention) {
        dot.style.opacity = "1";
        dot.style.animation = "cb-tray-pulse 1.4s ease-in-out infinite";
      } else {
        dot.style.opacity = "0";
        dot.style.animation = "";
      }
    }
  }

  function applyPlayingState(el: HTMLElement, spec: TraySpec): void {
    if (spec.playing) el.setAttribute("playing", "");
    else el.removeAttribute("playing");
    const eq = el.querySelector<HTMLElement>(`[data-tray-eq="${spec.id}"]`);
    const glyph = el.querySelector<HTMLElement>(`[data-tray-glyph="${spec.id}"]`);
    if (eq) eq.style.opacity = spec.playing ? "1" : "0";
    if (glyph) glyph.style.opacity = spec.playing ? "0" : "";
  }

  function buildGlyph(spec: TraySpec): HTMLElement | null {
    const glyphSpec = <Icon name={spec.icon} size={16} />;
    const glyph = withActiveCss(globalCss, () => realize(glyphSpec));
    if (glyph instanceof HTMLElement) {
      glyph.setAttribute("data-tray-glyph", spec.id);
      // Stamp icon name so update() can detect when a rebuild is needed.
      glyph.dataset.iconName = spec.icon;
      // v1 .cb-tray-glyph: 16×16 display:inline-block + opacity transition.
      glyph.style.cssText += ";display:inline-block;width:16px;height:16px;transition:opacity 120ms ease-out;";
      return glyph;
    }
    return null;
  }

  function buildIconEl(spec: TraySpec): HTMLElement {
    const el = document.createElement("div");
    el.setAttribute("data-tray-icon", spec.id);
    el.style.cssText = ICON_BASE_CSS;

    // Tooltip + aria-label (v1 cb-taskbar.js:87-92 + tooltip.js).
    if (spec.tooltip) {
      el.dataset.tooltip = spec.tooltip;
      el.setAttribute("aria-label", spec.tooltip);
    }

    // v1 hover: color only — NO background change (v1 cb-taskbar.css:255-257).
    el.addEventListener("mouseenter", () => {
      el.style.color = "rgb(var(--c-accent) / 0.95)";
    });
    el.addEventListener("mouseleave", () => {
      el.style.color = "";
    });

    // Glyph span (mask-image icon).
    const glyph = buildGlyph(spec);
    if (glyph) el.appendChild(glyph);

    // Attention dot (v1 .cb-tray-dot): hidden by default (opacity:0, no animation).
    // Animation is attached only when attention is active (see applyAttentionState).
    const dot = document.createElement("span");
    dot.setAttribute("data-tray-dot", spec.id);
    dot.style.cssText = `
      position:absolute;
      top:1px;
      right:1px;
      width:6px;
      height:6px;
      border-radius:50%;
      background:#f44;
      box-shadow:0 0 4px rgba(255,80,80,0.7);
      opacity:0;
      pointer-events:none;
    `;
    el.appendChild(dot);

    // EQ bars (v1 .cb-tray-eq): opacity:0, shown under [playing].
    // Geometry: padding:2px 1px, gap:2px, align-items:flex-end.
    const eq = document.createElement("span");
    eq.setAttribute("data-tray-eq", spec.id);
    eq.style.cssText = `
      position:absolute;
      inset:0;
      display:flex;
      align-items:flex-end;
      justify-content:center;
      gap:2px;
      padding:2px 1px;
      box-sizing:border-box;
      opacity:0;
      pointer-events:none;
      transition:opacity 120ms ease-out;
    `;
    // Three bars: width:4px, accent/0.95, no border-radius, no transition.
    // Default scaleY(0.15) — the clamp floor so silence shows a stub.
    for (let i = 1; i <= 3; i++) {
      const bar = document.createElement("i");
      bar.style.cssText = `
        display:block;
        width:4px;
        height:100%;
        background:rgb(var(--c-accent)/0.95);
        transform-origin:bottom;
        transform:scaleY(0.15);
      `;
      eq.appendChild(bar);
    }
    el.appendChild(eq);

    // Apply attention + playing initial state.
    applyAttentionState(el, spec);
    applyPlayingState(el, spec);

    // Apply style vars.
    if (spec.styleVars) {
      for (const [k, v] of Object.entries(spec.styleVars)) {
        el.style.setProperty(k, v);
      }
    }

    // Bootstrapping suppression: no entry transition on page load.
    if (bootstrapping) {
      el.style.transition = "none";
    }

    // Click handler.
    if (spec.onClick) {
      el.addEventListener("click", spec.onClick);
    }

    // Right-click context menu.
    if (spec.contextMenu && spec.contextMenu.length > 0) {
      const items = spec.contextMenu.map((row) => ({
        label: row.label,
        onSelect: row.onSelect,
      }));
      el.addEventListener("contextmenu", (e: MouseEvent) => {
        e.preventDefault();
        openMenuAt({ x: e.clientX, y: e.clientY, kind: "contextmenu", items });
      });
    }

    return el;
  }

  function render(id: string): void {
    const spec = registry.get(id);
    if (!spec) {
      // Remove.
      const el = nodes.get(id);
      if (el) {
        nodes.delete(id);
        el.setAttribute("data-state", "leaving");
        el.style.width = "0";
        el.style.opacity = "0";
        el.style.marginRight = "-4px";
        setTimeout(() => {
          if (el.parentNode === container) container.removeChild(el);
          updateEmptyState();
        }, 200);
      }
      return;
    }

    const existing = nodes.get(id);
    if (existing) {
      // Update existing: refresh attention, playing state, tooltip, style vars.
      // Also rebuild glyph if icon changed (v1 tray.js:98-99 setGlyph on update).
      applyAttentionState(existing, spec);
      applyPlayingState(existing, spec);

      // Tooltip + aria-label update.
      if (spec.tooltip) {
        existing.dataset.tooltip = spec.tooltip;
        existing.setAttribute("aria-label", spec.tooltip);
      }

      // Rebuild glyph if icon changed — detected by data-icon-name stamp.
      const existingGlyph = existing.querySelector<HTMLElement>(`[data-tray-glyph="${id}"]`);
      const glyphNeedsRebuild = !!existingGlyph && existingGlyph.dataset.iconName !== spec.icon;
      if (glyphNeedsRebuild) {
        if (existingGlyph) existing.removeChild(existingGlyph);
        const newGlyph = buildGlyph(spec);
        if (newGlyph) {
          // Insert before dot (first child after glyph slot).
          const dot = existing.querySelector<HTMLElement>(`[data-tray-dot="${id}"]`);
          existing.insertBefore(newGlyph, dot);
          // Re-apply playing opacity on the new glyph.
          newGlyph.style.opacity = spec.playing ? "0" : "";
        }
      }

      if (spec.styleVars) {
        for (const [k, v] of Object.entries(spec.styleVars)) {
          existing.style.setProperty(k, v);
        }
      }
      return;
    }

    // New icon — build + enter animation.
    const el = buildIconEl(spec);
    if (!bootstrapping) {
      // Enter animation: start collapsed, then rAF to full width.
      el.style.width = "0";
      el.style.opacity = "0";
    }
    container.appendChild(el);
    nodes.set(id, el);
    updateEmptyState();

    if (!bootstrapping) {
      requestAnimationFrame(() => {
        el.style.width = "18px";
        el.style.opacity = "";
      });
    }
  }

  return {
    add(spec: TraySpec): void {
      registry.set(spec.id, spec);
      render(spec.id);
    },

    update(id: string, patch: Partial<TraySpec>): void {
      const existing = registry.get(id);
      if (!existing) return;
      registry.set(id, { ...existing, ...patch });
      render(id);
    },

    remove(id: string): void {
      registry.delete(id);
      render(id);
    },

    has(id: string): boolean {
      return registry.has(id);
    },

    setStyleVars(id: string, vars: Record<string, string>): void {
      const el = nodes.get(id);
      if (!el) return;
      for (const [k, v] of Object.entries(vars)) {
        el.style.setProperty(k, v);
      }
      const spec = registry.get(id);
      if (spec) registry.set(id, { ...spec, styleVars: { ...spec.styleVars, ...vars } });
    },

    flashActivity(id: string): void {
      const el = nodes.get(id);
      if (!el) return;
      const glyph = el.querySelector<HTMLElement>(`[data-tray-glyph="${id}"]`);
      if (!glyph) return;
      glyph.classList.remove("is-active");
      // Force reflow to restart the animation.
      void glyph.offsetWidth;
      glyph.classList.add("is-active");
      glyph.style.animation = "cb-network-activity 220ms ease-out";
      const cleanup = (): void => {
        glyph.style.animation = "";
        glyph.removeEventListener("animationend", cleanup);
      };
      glyph.addEventListener("animationend", cleanup);
    },

    flushPending(): void {
      // v1 flushPending flushes pre-mount registrations. In v2, render() is called
      // synchronously on add() so no buffering is needed. Re-render all to sync DOM.
      for (const id of registry.keys()) render(id);
      updateEmptyState();
    },

    finishBootstrap(): void {
      // Clear bootstrapping suppression so subsequent adds animate.
      bootstrapping = false;
      for (const el of nodes.values()) {
        el.style.transition = "";
      }
    },
  };
}

/** Global tray API singleton, set by taskbar.tsx after startTray(). */
let _trayApi: TrayAPI | null = null;

export function getTrayApi(): TrayAPI | null {
  return _trayApi;
}

export function setTrayApi(api: TrayAPI): void {
  _trayApi = api;
}
