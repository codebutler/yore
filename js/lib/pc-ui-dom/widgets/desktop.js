// Desktop — pc-ui widget family. Absorbs the former <cb-desktop> /
// <cb-desktop-icon> custom-element pair + css/cb-desktop-icon.css.
//
// The custom-element TAGS survive as Inert markers (registered in
// js/components/cb-desktop.js) because many modules query for them:
// the file-picker, walls/arkanoid/invaders/snow obstacle selectors,
// window-manager's nudge-out-of-the-way selector, crosshair's
// drag-detection, the global pointerdown deselect handler, and the
// desktop module's own DOM crawls. The styling + factory functions
// live here now.
//
// Public surface:
//
//   Desktop({ ref? }) → HTMLElement    — the <cb-desktop> root container.
//                                        Returns it without appending; the
//                                        caller decides where it mounts.
//
//   DesktopIcon({ … }) → HTMLElement   — one icon, positioned absolutely.
//                                        Builds the DOM (icon glyph +
//                                        label), wires double-click /
//                                        contextmenu / select via
//                                        wireTileBehaviors, attaches the
//                                        HTML5 drag source via
//                                        wireDesktopIconDrag, and
//                                        optionally makes it a folder /
//                                        trash drop target.
//
//   desktopIconSheet() → CSSStyleSheet | null
//     The body of the chrome CSS as a constructable sheet, for shadow-
//     root adoption by Filer + the file picker (both of which mount a
//     marquee + inline-rename input inside their own shadow boundary).
//
// CSS is injected globally at module-load (mirrors the Window widget):
// the page-level cb-desktop / cb-desktop-icon / .cb-marquee /
// .cb-tile-rename / .cb-toast / .cb-desktop-glyph / .cb-desktop-name /
// .cb-desktop-mini-window rules land in <head> via emotion's
// injectGlobal, and the same string is exposed via desktopIconSheet()
// for shadow-DOM adoption.

import { createGlyph } from "../../../icon-glyph.js";
import { wireDesktopIconDrag } from "../../../desktop/icon-drag.js";
import { wireTileBehaviors } from "../../../icon-tile.js";
import { makeFolderDropTarget } from "../../../drop-targets.js";
import { dropOnFolder } from "../../../drop-action.js";
import { extractDropFiles, importDropFilesInto } from "../../../external-drop.js";
import { injectGlobalCss } from "../inject-global.js";

// ── Global chrome CSS ───────────────────────────────────────────────
// Verbatim port of css/cb-desktop-icon.css. Selectors are unchanged
// so every existing selector that targeted cb-desktop / cb-desktop-icon
// / .cb-marquee / .cb-tile-rename / .cb-toast keeps matching.

const DESKTOP_CSS = `
/* Desktop icons: positioned absolutely inside <cb-desktop>, drag to
   reposition (icon-drag.js), double-click to open. */

cb-desktop {
  display: block;
  position: fixed;
  inset: 0;
  z-index: var(--z-desktop);
  /* Receive pointerdown so the rubber-band marquee can be scoped here
     rather than at the document level (where it would fight every other
     chrome surface). Windows / taskbar / menus stack above us via
     z-index so they still get their own clicks. Cursor stays the
     default arrow at rest — wireMarquee toggles body.cb-marquee-active
     during a drag-select, which swaps the cursor to crosshair globally
     (see css/cursors.css). */
  pointer-events: auto;
}
body.saver-active cb-desktop { display: none; }

cb-desktop-icon {
  position: absolute;
  width: 88px;
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 2px;
  padding: 4px;
  pointer-events: auto;
  color: rgb(var(--c-fg) / 0.85);
  font-family: 'VT323', monospace;
  font-size: 13px;
  letter-spacing: 0.03em;
}
cb-desktop-icon.dragging {
  /* Source dims while the OS-rendered drag image follows the cursor.
     No pointer-events: none — HTML5 DnD doesn't need it (the drag is
     tracked at the OS level, not via DOM pointer events), and toggling
     pointer-events on the source can cause some browsers to cancel
     the in-flight drag. */
  opacity: 0.5;
}
cb-desktop-icon.drop-target {
  background: rgb(var(--c-accent) / 0.28);
  outline: 1px dashed rgb(var(--c-accent) / 0.8);
}

/* Drag-select marquee. position: absolute relative to its appendTo
   container — the painter (icon-tile.js) converts viewport clientX/Y
   into container-local coords. pointer-events:none so it doesn't
   interfere with the underlying pointermove flow. Shared by the
   desktop and any other icon grid that wires wireMarquee(). Stacking
   is the caller's problem — pick an appendTo whose stacking context
   confines the marquee correctly (e.g. cb-desktop for the desktop, so
   the marquee can't paint over windows inside the sibling #content
   layer). The appendTo MUST be a positioning context (non-static
   position) so the marquee uses it as offsetParent. */
.cb-marquee {
  position: absolute;
  z-index: 1;
  pointer-events: none;
  border: 1px dashed rgb(var(--c-accent) / 0.7);
  background: rgb(var(--c-accent) / 0.12);
}
cb-desktop-icon.is-selected {
  background: rgb(var(--c-accent) / 0.18);
  outline: 1px dashed rgb(var(--c-accent) / 0.55);
}
/* Unfocused: any window has focus → desktop is "not the active surface",
   so muted gray rather than the accent color. */
body:has(cb-window.active) cb-desktop-icon.is-selected {
  background: rgb(var(--c-fg) / 0.08);
  outline-color: rgb(var(--c-fg) / 0.35);
}

/* Structural rules come from .cb-glyph in base.css — only the size
   vars are tuned here. */
.cb-desktop-glyph {
  --cb-glyph-size: 32px;
  --cb-glyph-icon: 28px;
  --cb-glyph-overlay: 14px;
}
/* Inline rename input — replaces the name label in-place. The renamer
   copies the label's classes + measured width/height onto the input so
   they occupy the same box. We zero padding/border, use OUTLINE for
   the focus ring (sits on top of the box, doesn't push text), and
   inherit font/color/align so the text doesn't shift on activate. */
.cb-tile-rename {
  font: inherit;
  color: inherit;
  background: var(--bg-window);
  border: 0;
  outline: 1px solid rgb(var(--c-accent) / 0.7);
  outline-offset: 0;
  padding: 0;
  margin: 0;
  box-sizing: border-box;
  display: block;
  text-align: inherit;
}
.cb-tile-rename:focus {
  outline-color: rgb(var(--c-accent) / 1);
}

/* Fallback glyph: tiny window shape (same vibe as the old dock-icon
   mini-window). Desktop-specific because the title-stripe gives it
   more character than the bare .cb-glyph-fallback box. */
.cb-desktop-mini-window {
  width: 26px;
  height: 20px;
  border: 1px solid rgb(var(--c-accent) / 0.55);
  background: var(--bg-window);
  position: relative;
}
.cb-desktop-mini-window::before {
  content: '';
  position: absolute;
  top: 0; left: 0; right: 0;
  height: 4px;
  border-bottom: 1px solid rgb(var(--c-accent) / 0.55);
  background: repeating-linear-gradient(
    0deg,
    transparent 0px, transparent 1px,
    rgb(var(--c-accent) / 0.25) 1px, rgb(var(--c-accent) / 0.25) 2px
  );
}

.cb-desktop-name {
  max-width: 88px;
  text-align: center;
  line-height: 1.1;
  word-break: break-word;
}

/* Toast (broken alias, etc.) */
.cb-toast {
  position: fixed;
  bottom: 40px;
  left: 50%;
  transform: translateX(-50%);
  z-index: var(--z-modal);
  padding: 10px 14px;
  background: var(--bg-window);
  border: 1px solid rgb(var(--c-accent) / 0.6);
  color: rgb(var(--c-fg) / 0.95);
  font-family: 'VT323', monospace;
  font-size: 14px;
  display: flex;
  align-items: center;
  gap: 10px;
  box-shadow: 2px 2px 0 rgb(var(--c-accent) / 0.2);
}
`;

// Inject into document <head> so the chrome rules apply to the
// light-DOM cb-desktop host, every cb-desktop-icon, transient
// `.cb-toast`s appended to body, and the marquee div mounted into
// cb-desktop's stacking context.
injectGlobalCss(DESKTOP_CSS);

// Also expose the same rules as a constructable CSSStyleSheet so Filer
// and the file picker — both of which mount a marquee + inline-rename
// input inside their own shadow boundary — can adopt them too. Built
// lazily so we don't pay the parse cost in headless `bun test`
// environments where CSSStyleSheet isn't always available.
let _desktopIconSheet = null;
export function desktopIconSheet() {
  if (_desktopIconSheet) return _desktopIconSheet;
  if (typeof CSSStyleSheet !== "function") return null;
  const sheet = new CSSStyleSheet();
  try {
    sheet.replaceSync(DESKTOP_CSS);
  } catch {
    // replaceSync rejects @import; we have none, but be defensive —
    // fall back to the async replace.
    sheet.replace(DESKTOP_CSS).catch(() => {});
  }
  _desktopIconSheet = sheet;
  return _desktopIconSheet;
}

// ── Desktop ──────────────────────────────────────────────────────────

/**
 * Build the desktop root container. Returns the element without
 * appending — the caller decides placement (today: replaces the
 * static <cb-desktop> stamped in index.html, or `Desktop()` from
 * any future programmatic mount path).
 *
 * Single instance per page; the desktop module caches the live element.
 *
 * @param {{ ref?: (el: HTMLElement) => void } | undefined} [props]
 * @returns {HTMLElement}
 */
export function Desktop(props) {
  const el = document.createElement("cb-desktop");
  if (props && typeof props.ref === "function") props.ref(el);
  return el;
}

// ── DesktopIcon ──────────────────────────────────────────────────────

/**
 * Build a single desktop icon. The spec is the same normalized shape
 * the desktop renderer already builds (see js/desktop/index.js's
 * vfsEntryToSpec / pcSpec / trashSpec / networkSpec): each spec carries
 * the icon's identity, glyph, position, and the open / contextMenu /
 * persistPosition callbacks. The widget wires all the standard tile
 * behaviors so the desktop module no longer has to do it inline.
 *
 * @param {{
 *   id: string,
 *   name: string,
 *   glyph: string | null,
 *   position: { x: number, y: number },
 *   isBuiltin?: boolean,
 *   isAlias?: boolean,
 *   isShared?: boolean,
 *   fixed?: boolean,
 *   srcPath?: string | null,
 *   folderDropPath?: string | null,
 *   isTrashItself?: boolean,
 *   onOpen: (e?: Event) => void,
 *   onContextMenu: (clientX: number, clientY: number) => void,
 *   onReposition?: (pos: { x: number, y: number }) => void,
 *   onAcceptDrop?: (srcPath: string) => Promise<void> | void,
 *   container?: HTMLElement | null,
 * }} spec
 * @returns {HTMLElement}
 */
export function DesktopIcon(spec) {
  const icon = document.createElement("cb-desktop-icon");
  icon.dataset.id = spec.id;
  if (spec.isBuiltin) {
    icon.dataset.builtin = spec.id;
    icon.classList.add("is-builtin");
  } else {
    // VFS-backed icons carry their path on dataset.path — used by
    // multi-drag, by Quick Look's spec lookup, and by inline rename.
    icon.dataset.path = spec.srcPath || spec.id;
  }
  // Position uses the top-right anchor model (x = distance from the
  // working area's right edge, y = distance from its top). The
  // section-layout resolver upstream produces these directly.
  icon.style.right = spec.position.x + "px";
  icon.style.top = spec.position.y + "px";
  icon.title = spec.name;

  icon.appendChild(
    createGlyph(spec.glyph, {
      className: "cb-desktop-glyph",
      isAlias: spec.isAlias,
      isShared: spec.isShared,
      fallbackClass: "cb-desktop-mini-window",
    }),
  );

  const label = document.createElement("div");
  label.className = "cb-desktop-name";
  label.dataset.role = "name";
  label.textContent = spec.name;
  icon.appendChild(label);

  // Shared click / dblclick / contextmenu wiring. Container is the
  // desktop root — wireTileBehaviors uses it for single-selection
  // sibling deselection. The desktop module passes its cached
  // desktopEl through `container`; if omitted the helper falls back
  // to the parent at click time.
  wireTileBehaviors(icon, spec.container || null, {
    onOpen: (e) => spec.onOpen(e),
    onContextMenu: (e) => spec.onContextMenu(e.clientX, e.clientY),
  });

  // Source side: dragging the icon to reposition within the main
  // section. The Trash is fixed to its own section, so it gets no
  // drag wiring. File icons carry their srcPath so folder/Trash drop
  // targets can move them; built-ins (PC, Network) carry no path
  // (reposition only).
  if (!spec.fixed) {
    wireDesktopIconDrag(icon, {
      srcPath: spec.isBuiltin ? null : spec.srcPath || spec.id,
      onReposition: spec.onReposition,
    });
  }

  // Target side: dropping ON this icon when it's a folder.
  if (spec.folderDropPath) {
    icon.dataset.folderDropPath = spec.folderDropPath;
    const folderPath = spec.folderDropPath;
    makeFolderDropTarget(
      icon,
      async (srcPaths) => {
        for (const sp of srcPaths) await dropOnFolder(sp, folderPath);
      },
      {
        accept: (sps) => sps.every((sp) => sp !== spec.id),
        onExternalDrop: async (dt) => {
          const files = await extractDropFiles(dt);
          if (files.length) await importDropFilesInto(files, folderPath);
        },
      },
    );
  }
  // Target side: Trash. Receives any dropped file and moves it to trash.
  if (spec.isTrashItself && spec.onAcceptDrop) {
    const onAccept = spec.onAcceptDrop;
    makeFolderDropTarget(
      icon,
      async (srcPaths) => {
        for (const sp of srcPaths) await onAccept(sp);
      },
      { dropEffect: "move" },
    );
  }
  return icon;
}
