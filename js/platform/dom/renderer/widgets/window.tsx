// The `Window` widget — the pc-ui v2 window widget's HOST-SIDE half. The inert
// chrome BUILDERS (resolveWindowChrome / frameStyle / renderTitlebar / glyphs /
// windowPreview + the prop/ResolvedChrome types) live in the realm-agnostic
// js/ui/widgets/window-chrome.tsx; this file holds only what genuinely needs the
// DOM: Window() (builds the spec from those builders + registers the `_mount`
// hook) and wireWindow + the wire* handlers (drag/resize/min/max/close, modal
// scrim, window-manager registration, persisted geometry, document-title click,
// captureKeyboard). The widget still returns an INERT ElementSpec — realize() is
// the sole DOM-creation seam; the node reaches the wiring through the `_mount`
// host-callback (host-hooks.ts), never the app compartment.
import { Box } from "/js/ui/primitives.ts";
import { setMountHook } from "/js/platform/dom/renderer/host-hooks.ts";
// Reuse the realize seam's event projection so the document-title click handlers
// hand the app the SAME sanitized event shape every other handler gets — never a
// live DOM event (which would leak el.ownerDocument into the compartment).
import { safeInvoke } from "/js/platform/dom/renderer/primitives-impl.ts";
import { projectEvent } from "/js/platform/dom/projection/event.ts";
// The shared host Solid instance — the SAME runtime the app's createSignal/
// createEffect resolve to (pc-ui re-exports it from here). Used for the reactive
// `dirty` flag: a host effect toggles [data-dirty] when the app's dirty accessor
// changes, exactly as a function-child becomes a reactive slot.
import { createEffect } from "solid";
import type { ElementSpec, WidgetTree } from "/js/ui/types.ts";
import {
  resolveWindowChrome,
  deriveInstanceKey,
  renderTitlebar,
  renderBody,
  renderResizeHandle,
  frameStyle,
  withWindowAttrs,
  DEFAULT_W,
  DEFAULT_H,
} from "/js/ui/widgets/window-chrome.tsx";
import type { WindowProps, ResolvedChrome } from "/js/ui/widgets/window-chrome.tsx";
import {
  registerWindow,
  unregisterWindow,
  activate,
  minimizeWindow,
  toggleMaximize,
  pushModal,
  popModal,
  installDragHandlers,
  reflowCluster,
  notifyGeometryChange,
  type WindowEntry,
} from "/js/runtime/chrome-host/window-manager/index.ts";
import { removeWindowHandler } from "/js/runtime/capabilities/keyboard.ts";
import {
  isClustered,
  applyClusterAttrs,
  closeCascade,
} from "/js/runtime/chrome-host/window-manager/clusters.ts";
// The DOM platform's windowing seam: register the realized el with the shared
// service (the document titlebar-drag hit-test), and build the per-window
// WindowHandle the WM drives. Same realm (platform/dom) — a direct import.
import * as windowing from "/js/platform/dom/windowing/windows.ts";
import { makeWindowHandle } from "/js/platform/dom/windowing/window-dom.ts";

// ── The widget ───────────────────────────────────────────────────────────────
export function Window(props: WindowProps): ElementSpec {
  if (!props.width || !props.height) {
    console.warn(
      `[pc-ui] Window("${props.title}") missing width/height — falling back to ${DEFAULT_W}×${DEFAULT_H}`,
    );
  }
  const c = resolveWindowChrome(props, deriveInstanceKey(props));

  const titlebar = c.titlebar ? renderTitlebar(c, props) : null;
  const body = renderBody(c, props);
  const resize = c.resize ? renderResizeHandle(c) : null;

  // null is a valid WidgetTree leaf — no cast needed; type the array directly.
  const frameChildren: WidgetTree[] = [titlebar, body, resize].filter(
    (x): x is ElementSpec => x !== null,
  );
  const frame = (
    <Box class={c.className} style={frameStyle(c, props.style)}>
      {frameChildren}
    </Box>
  );
  // A clustered window's frame is realized as a `cb-window` element (not the
  // Box default `div`) so the carried window-clusters.js `cb-window[group]`
  // selectors match it. Box hardcodes kind:"div"; we override the inert spec's
  // kind host-side (this widget already lives in the DOM-exempt pc-ui-dom realm).
  if (isClustered(props)) frame.kind = "cb-window";
  // dragAnywhere: stamp data-wm-drag on the FRAME itself (in addition to the
  // titlebar) so the WM's composedPath() drag handler matches a drag started
  // anywhere in the window body — not just the titlebar. Interactive children
  // (form controls, [data-no-drag]) are excluded by the WM handler. The titlebar
  // keeps its own stamp for the normal case.
  const frameDrag = c.dragAnywhere ? { "data-wm-drag": c.instanceKey } : {};
  const frameWithAttrs = withWindowAttrs(frame, { ...c.attrs, ...frameDrag });
  // The host-realm element hook wires interaction once the frame is realized.
  // It is registered in a host-private WeakMap (host-hooks.ts) keyed by the
  // spec OBJECT — NOT on attrs — so an app cannot forge it on a fabricated spec
  // nor inject it by mutating a real one.
  setMountHook(frameWithAttrs, (el: HTMLElement) => wireWindow(el, props, c));
  return frameWithAttrs;
}

// ── Host-side wiring (DOM-coupled; Playwright-verified) ──────────────────────
// Collapse/shade easing (v1 css/cb-window.css `.settling` block).
const SETTLE_EASE = "cubic-bezier(0.2, 0.85, 0.3, 1)";
const SETTLE_DUR = "0.16s";

// Runs once when the frame element is realized. Registers the window with the
// window manager, applies center/persisted geometry, installs the resize drag,
// wires the chrome buttons and captureKeyboard, and (for a modal/sheet) calls
// pushModal — which both bumps z AND creates the pointer-blocking scrim
// (scrim DOM is WM-owned, see index.ts). The titlebar MOVE drag is owned by the
// window manager's global composedPath handlers (data-wm-drag), installed here
// idempotently.
function wireWindow(el: HTMLElement, props: WindowProps, c: ResolvedChrome): void {
  installDragHandlers();
  applyGeometry(el, c);

  // Window open fade-in (v1: opacity:0 → .fade-in.visible → opacity:1 after
  // fonts load; 0.5s ease). In v2 windows launch any time, so we set opacity:0
  // on the realized element and queue a rAF to flip to 1 (the CSS transition in
  // frameStyle drives the animation). A second rAF ensures the element is in the
  // document and the browser has committed the initial opacity:0 before the
  // transition fires — matching v1's "fonts loaded → trigger" one-frame gap.
  el.style.opacity = "0";
  requestAnimationFrame(() => {
    requestAnimationFrame(() => {
      el.style.opacity = "1";
    });
  });

  // Reactive dirty flag → [data-dirty] on the frame (drives the red close-button
  // tint, chromeGlyph('close')). A boolean sets it once; an accessor drives a host
  // effect on the shared Solid runtime — the SAME instance the app's signals use —
  // so edits toggle the tint live without remounting. Created synchronously inside
  // this _mount hook, so the effect is owned by the app's render root (and torn
  // down with it); deferring to the queueMicrotask below would orphan it.
  if (typeof props.dirty === "function") {
    const dirtyFn = props.dirty;
    createEffect(() => {
      el.toggleAttribute("data-dirty", dirtyFn() === true);
    });
  } else if (props.dirty === true) {
    el.setAttribute("data-dirty", "");
  }

  // Reactive per-window accent → `--c-accent` on the frame, so the border/shadow/
  // titlebar/close all retint (frameStyle reads rgb(var(--c-accent) / α)). An
  // accessor drives a host effect on the app's shared Solid runtime (same instance
  // its signals use), so a live recolor (stickies' palette menu) repaints the
  // chrome without remounting; a string sets it once. Owned by the app's render
  // root via this synchronous mount hook, exactly like the dirty effect above.
  if (typeof props.accent === "function") {
    const accentFn = props.accent;
    createEffect(() => {
      el.style.setProperty("--c-accent", accentFn());
    });
  } else if (typeof props.accent === "string") {
    el.style.setProperty("--c-accent", props.accent);
  }

  // Cluster/dock: stamp the carried-code attribute shape so
  // window-clusters.js can find + place this member, then reflow the group so
  // a freshly-mounted subordinate snaps to its dock target. Cluster moves on
  // drag/activate are driven by the WM's reflowCluster bridge.
  // isClustered guarantees props.group is a non-empty string; capture it here so
  // later references are narrowed without a non-null assertion.
  const clusteredGroup = isClustered(props) ? props.group : undefined;
  if (clusteredGroup !== undefined) {
    applyClusterAttrs(el, props);
    reflowCluster(clusteredGroup);
  }

  let closed = false;
  // Synchronous in-flight guard: close() awaits onBeforeClose, so two triggers
  // that arrive before that await resolves (a fast double-click on the close
  // button, a programmatic close() racing the user click) would BOTH pass a
  // `closed`-only guard while onBeforeClose is pending and run teardown twice —
  // onBeforeClose invoked twice, onClose fired twice (apps do real work there:
  // save / network teardown / tray cleanup). `closing` covers the await window.
  let closing = false;
  const close = async (): Promise<void> => {
    if (closed || closing) return;
    closing = true;
    if (props.onBeforeClose) {
      let ok: boolean | undefined;
      try {
        ok = await props.onBeforeClose();
      } catch (err) {
        // A REJECTED onBeforeClose (an app bug, or a save() that throws) must
        // not become an unhandled promise rejection that leaves the close
        // button silently dead. Surface it (devtools) and abort the close so
        // the window stays open and the user can retry — never swallow.
        console.error(`[pc-ui] Window("${props.title}") onBeforeClose threw — close aborted`, err);
        closing = false;
        return;
      }
      // Contract: only an explicit `false` aborts (matches v1). Any other
      // return (true / undefined / truthy) proceeds with the close.
      if (ok === false) {
        closing = false;
        return;
      }
    }
    closed = true;
    if (c.modal) popModal(c.instanceKey);
    // Fade the frame(s) out (the frame carries `transition: opacity 0.5s`), then
    // run the teardown — unregister, remove, onClose — AFTER the fade. Deferring
    // it means the focus hand-off inside unregisterWindow (activate the previous
    // window) fires when the fade COMPLETES, not at the start, so the next window
    // doesn't light up while this one is still fading (parity with minimize's
    // focus-in-onComplete). pointer-events:none stops a click landing on the
    // fading frame. Cluster close cascade: a lead close takes the whole cluster
    // down; a non-clustered window fades just `el`.
    const CLOSE_FADE_MS = 500;
    const closingEls = clusteredGroup !== undefined ? closeCascade(el) : [el];
    for (const m of closingEls) {
      m.style.opacity = "0";
      m.style.pointerEvents = "none";
    }
    setTimeout(() => {
      if (clusteredGroup !== undefined) {
        for (const member of closingEls) {
          const key = member.dataset.wmKey;
          if (key && key !== c.instanceKey) unregisterWindow(key);
          member.remove();
        }
      }
      unregisterWindow(c.instanceKey);
      // Safety-net cleanup: remove any broker window handler registered under this
      // instanceKey (the app's own off() is the happy path; this catches any window
      // that closes without explicit unregistration).
      removeWindowHandler(c.instanceKey);
      el.remove();
      props.onClose?.();
    }, CLOSE_FADE_MS);
  };

  const entry: WindowEntry = {
    instanceKey: c.instanceKey,
    title: props.title,
    icon: c.icon,
    taskbarEligible: c.taskbarEligible,
    group: props.group ?? null,
    sticky: c.sticky,
    alwaysOnTop: c.alwaysOnTop,
    minimized: props.minimized === true,
    // Task-button capability flags carried as DATA (the taskbar reads these off
    // the entry, never a frame el / DOM attr) — mirror the realized chrome.
    canMinimize: c.showMinimize,
    canMaximize: c.showMaximize,
    canClose: c.showClose,
    onActivate: props.onActivate,
    onDeactivate: props.onDeactivate,
    onGeometryChange: props.onGeometryChange,
    inactiveRollupTop: props.inactiveRollupTop,
    activeHeight: props.height,
    // Sheet glue is wired AGNOSTICALLY by the WM's injected sheet attacher on
    // register (so any `sheet`-prop Window self-glues, not just dialogs) — carry
    // the parent key + the dim-dismiss handler as data.
    ...(props.sheet ? { sheetParent: props.sheet.instanceKey } : {}),
    onScrimDismiss: props.onScrimDismiss,
    // Expose the local close() so window-manager.closeWindow(key) can trigger
    // the full teardown for a caller that only holds the instanceKey (dialog
    // host OK/Cancel, a Quit action).
    close,
  };
  // Register the el with the shared windowing service (the document titlebar-drag
  // hit-test, keyed by instanceKey) and the per-window control handle with the WM.
  // The WM entry carries neither — only the inert handle drives this window's DOM.
  windowing.register(c.instanceKey, el);
  registerWindow(entry, makeWindowHandle(el, c.instanceKey));
  if (props.minimized) el.style.display = "none";

  // Activate on any pointerdown inside the frame (cheap focus parity; the WM's
  // global handler already activates on titlebar drag, but a body click should
  // raise too).
  el.addEventListener(
    "pointerdown",
    () => {
      if (props.noActivate !== true) activate(c.instanceKey);
    },
    true,
  );

  // The chrome buttons + resize handle are realize()'d as CHILDREN of this
  // frame, appended AFTER this _mount hook fires (realize applies the spec, then
  // appends children). So defer the querySelector-based wiring to a microtask,
  // by which point the synchronous realize pass has attached every descendant.
  queueMicrotask(() => {
    if (closed) return;
    // Activate AFTER realize() has appended the frame to the document. activate()
    // fires the WM change notifier, and chrome (the taskbar) derives the active
    // window by isConnected eligibility — activating pre-connect (synchronously in
    // this _mount hook, before realize appends) would notify while the frame is
    // still detached, leaving a just-launched window un-highlighted in the taskbar
    // until the next interaction.
    if (props.noActivate !== true) activate(c.instanceKey);
    wireChromeButtons(el, c, { close, props });
    if (c.resize) wireResize(el, c, props);
    if (c.documentTitle) wireDocumentTitle(el, props);
  });
  if (c.modal) {
    pushModal({
      id: c.instanceKey,
      parentKey: props.sheet?.instanceKey ?? null,
      onDismiss: props.onScrimDismiss,
    });
  }
  if (props.captureKeyboard) wireCaptureKeyboard(el, c, props);
  // Hand the app its resolved instanceKey so it can register keyboard shortcuts
  // (pushWindowHandler) under the key the broker routes by.
  props.onInstanceKey?.(c.instanceKey);
}

// Apply initial geometry: restore persisted x/y/w/h, else center, else a small
// cascade offset. Geometry lives in inline style (the WM drag handler reads
// style.left/top).
function applyGeometry(el: HTMLElement, c: ResolvedChrome): void {
  const persisted = c.persistKey ? readPersisted(c.persistKey) : null;
  if (persisted) {
    el.style.left = `${persisted.x}px`;
    el.style.top = `${persisted.y}px`;
    if (persisted.w) el.style.width = `${persisted.w}px`;
    if (persisted.h) el.style.height = `${persisted.h}px`;
    return;
  }
  // App-restored position (props.x/props.y) — size comes from width/height props.
  if (c.x != null && c.y != null) {
    el.style.left = `${c.x}px`;
    el.style.top = `${c.y}px`;
    return;
  }
  if (c.center) {
    const vw = window.innerWidth || 1024;
    const vh = window.innerHeight || 768;
    el.style.left = `${Math.max(0, Math.round((vw - c.width) / 2))}px`;
    el.style.top = `${Math.max(0, Math.round((vh - c.height) / 2))}px`;
    return;
  }
  // Small cascade so successive windows don't stack exactly.
  const offset = (cascade++ % 8) * 24;
  el.style.left = `${40 + offset}px`;
  el.style.top = `${40 + offset}px`;
}
let cascade = 0;

interface PersistedGeometry {
  x: number;
  y: number;
  w?: number;
  h?: number;
}
function persistKeyFor(suffix: string): string {
  return `cb.window.pos:${suffix}`;
}
function readPersisted(suffix: string): PersistedGeometry | null {
  try {
    const raw = localStorage.getItem(persistKeyFor(suffix));
    if (!raw) return null;
    // JSON.parse returns unknown; narrow to Record before field access so no
    // blind cast silences missing-key errors.
    const parsed: unknown = JSON.parse(raw);
    if (parsed === null || typeof parsed !== "object") return null;
    // Once narrowed to object, index via Record<string, unknown> — TS narrows
    // further typeof checks on indexed reads (no field-level cast needed).
    // oxlint-disable-next-line typescript/consistent-type-assertions
    const rec: Record<string, unknown> = parsed as Record<string, unknown>;
    if (typeof rec.x !== "number" || typeof rec.y !== "number") return null;
    return {
      x: rec.x,
      y: rec.y,
      w: typeof rec.w === "number" ? rec.w : undefined,
      h: typeof rec.h === "number" ? rec.h : undefined,
    };
  } catch {
    /* corrupt entry → ignore */
  }
  return null;
}
function writePersisted(suffix: string, g: PersistedGeometry): void {
  try {
    localStorage.setItem(persistKeyFor(suffix), JSON.stringify(g));
  } catch {
    /* storage full / disabled → best-effort */
  }
}

// Wire the close / minimize / maximize / collapse chrome buttons by class.
function wireChromeButtons(
  el: HTMLElement,
  c: ResolvedChrome,
  ctx: { close: () => void; props: WindowProps },
): void {
  const closeBtn = el.querySelector('[data-chrome="close"]');
  closeBtn?.addEventListener("click", (e) => {
    e.stopPropagation();
    void ctx.close();
  });

  const minBtn = el.querySelector('[data-chrome="minimize"]');
  minBtn?.addEventListener("click", (e) => {
    e.stopPropagation();
    minimizeWindow(c.instanceKey);
  });

  // Maximize goes through the WM's single maximize seam (toggleMaximize), so the
  // button and the taskbar task-button context menu share one maximized state.
  // The WM fills the WORKING AREA (viewport minus the taskbar) — v1 parity — not
  // the full viewport, so a maximized window never covers the taskbar.
  const maxBtn = el.querySelector('[data-chrome="maximize"]');
  maxBtn?.addEventListener("click", (e) => {
    e.stopPropagation();
    toggleMaximize(c.instanceKey);
  });

  let collapsed = false;
  let preCollapseHeight = "";
  const collapseBtn = el.querySelector('[data-chrome="collapse"]');
  collapseBtn?.addEventListener("click", (e) => {
    e.stopPropagation();
    // realize() uses document.createElement → children are HTMLElement; instanceof
    // narrows from Element without a cast.
    const bodyEl = el.querySelector("[data-window-body]");
    const resizeEl = el.querySelector("[data-wm-resize]");
    const body = bodyEl instanceof HTMLElement ? bodyEl : null;
    const resize = resizeEl instanceof HTMLElement ? resizeEl : null;
    // Collapse / shade animation (v1 `.settling` block in css/cb-window.css):
    //   frame: transform + width 0.16s cubic-bezier(0.2, 0.85, 0.3, 1)
    //   body: height 0.16s cubic-bezier(0.2, 0.85, 0.3, 1)
    // The body height collapses from its natural size to 0 (the titlebar
    // covers the full frame height at rest), then on uncollapse expands back.
    const frameTransition = `height ${SETTLE_DUR} ${SETTLE_EASE}, transform ${SETTLE_DUR} ${SETTLE_EASE}, width ${SETTLE_DUR} ${SETTLE_EASE}, opacity 0.5s ease`;
    const bodyTransition = `height ${SETTLE_DUR} ${SETTLE_EASE}`;
    if (!collapsed) {
      preCollapseHeight = el.style.height;
      // Arm transitions before the state change so the browser animates.
      el.style.transition = frameTransition;
      if (body) {
        body.style.transition = bodyTransition;
        body.style.overflow = "hidden";
        body.style.height = body.offsetHeight + "px"; // snap to px before animating
        // Force reflow so transition picks up the px value, then collapse.
        void body.offsetHeight;
        body.style.height = "0";
        // The frame is a flex column with flex:1 1 auto on the body — without
        // pinning flex-grow to 0 the body re-fills the (min-height) frame and
        // height:0 never sticks.
        body.style.flexGrow = "0";
      }
      if (resize) resize.style.display = "none";
      // The frame's emotion min-height (80px) would clamp the collapse to ~80px;
      // override it so the frame rolls up to the titlebar + its 1px bottom border
      // (21px) — at the bare titlebar height the bottom edge line is clipped.
      const collapsedH = `calc(var(--cb-titlebar-height, ${c.titlebarHeight}px) + 1px)`;
      el.style.minHeight = collapsedH;
      el.style.height = collapsedH;
      // data-collapsed swaps the collapse glyph to the two-line "shade down"
      // form (chromeGlyph's &[data-collapsed] branches).
      collapseBtn.setAttribute("data-collapsed", "");
      collapsed = true;
    } else {
      el.style.transition = frameTransition;
      const targetH = preCollapseHeight || `${c.height}px`;
      el.style.minHeight = ""; // restore the emotion class min-height
      el.style.height = targetH;
      if (body) {
        // Measure the target height so height:0→Npx animates correctly.
        body.style.transition = bodyTransition;
        const targetBodyH = parseFloat(targetH) - c.titlebarHeight;
        body.style.height = targetBodyH > 0 ? targetBodyH + "px" : "";
        // After the animation completes, restore natural layout (overflow auto).
        const onEnd = (): void => {
          body.style.height = "";
          body.style.overflow = "";
          body.style.transition = "";
          body.style.flexGrow = ""; // restore so the body fills the frame again
          body.removeEventListener("transitionend", onEnd);
        };
        body.addEventListener("transitionend", onEnd);
      }
      if (resize) resize.style.display = "";
      collapseBtn.removeAttribute("data-collapsed");
      collapsed = false;
    }
  });
}

// Install the resize-handle pointer drag. Honors minWidth/minHeight and the
// resizeY-only axis. Persists the new size when persistPosition is set.
function wireResize(el: HTMLElement, c: ResolvedChrome, props: WindowProps): void {
  // realize() uses document.createElement → children are HTMLElement; instanceof
  // narrows from Element without a cast.
  const handleEl = el.querySelector("[data-wm-resize]");
  const handle = handleEl instanceof HTMLElement ? handleEl : null;
  if (!handle) return;
  let startX = 0;
  let startY = 0;
  let startW = 0;
  let startH = 0;
  let resizing = false;

  const onMove = (e: PointerEvent): void => {
    if (!resizing) return;
    if (c.resizeAxis !== "y") {
      el.style.width = `${Math.max(c.minWidth, startW + (e.clientX - startX))}px`;
    }
    el.style.height = `${Math.max(c.minHeight, startH + (e.clientY - startY))}px`;
  };
  const onUp = (e: PointerEvent): void => {
    if (!resizing) return;
    resizing = false;
    handle.releasePointerCapture?.(e.pointerId);
    window.removeEventListener("pointermove", onMove, true);
    window.removeEventListener("pointerup", onUp, true);
    if (c.persistKey) {
      writePersisted(c.persistKey, {
        x: parseFloat(el.style.left) || 0,
        y: parseFloat(el.style.top) || 0,
        w: el.offsetWidth,
        h: el.offsetHeight,
      });
    }
    // Notify the app of the committed geometry (same seam as a drag drop).
    notifyGeometryChange(c.instanceKey);
  };
  handle.addEventListener("pointerdown", (e) => {
    e.stopPropagation();
    resizing = true;
    startX = e.clientX;
    startY = e.clientY;
    startW = el.offsetWidth;
    startH = el.offsetHeight;
    try {
      handle.setPointerCapture(e.pointerId);
    } catch {
      /* synthetic pointer */
    }
    window.addEventListener("pointermove", onMove, true);
    window.addEventListener("pointerup", onUp, true);
    void props; // (reserved: future onResize hook)
  });
}

// Wire the document title's click affordances — v1's app-mount single/double
// disambiguation. A single click opens the document menu after a 250ms defer; a
// double-click pre-empts it (cancels the timer) so the menu never appears, and
// fires onTitleDoubleClick (the app begins inline rename there). The click target
// is the [data-document-title] zone; its [data-title-label] child is the rename
// field. Both app callbacks receive a PROJECTED event (no DOM ref crosses the
// membrane), invoked through safeInvoke so an app throw can't poison the dispatch.
function wireDocumentTitle(el: HTMLElement, props: WindowProps): void {
  // realize() uses document.createElement → children are HTMLElement; instanceof
  // narrows from Element without a cast.
  const zoneEl = el.querySelector("[data-document-title]");
  const zone = zoneEl instanceof HTMLElement ? zoneEl : null;
  if (!zone) return;
  let clickTimer: ReturnType<typeof setTimeout> | null = null;
  const clearTimer = (): void => {
    if (clickTimer != null) {
      clearTimeout(clickTimer);
      clickTimer = null;
    }
  };
  zone.addEventListener("click", (e) => {
    // While renaming (the label is contenteditable), a click belongs to the
    // editor, not the menu.
    const labelEl = zone.querySelector("[data-title-label]");
    const label = labelEl instanceof HTMLElement ? labelEl : null;
    if (label?.isContentEditable) return;
    clearTimer();
    const projected = projectEvent(e);
    clickTimer = setTimeout(() => {
      clickTimer = null;
      if (props.onTitleClick) {
        // v1 anchors the document menu to the title element's bottom-left, NOT
        // the cursor (legacy/document-window.js openDocumentMenu →
        // openMenu{x:rect.left,y:rect.bottom}). Override the projected click
        // position with the title zone's live anchor so the app's
        // openMenu({x:e.clientX,y:e.clientY}) lands flush under the title button,
        // regardless of where within the title the click fell.
        const r = zone.getBoundingClientRect();
        const anchored = { ...projected, clientX: Math.round(r.left), clientY: Math.round(r.bottom) };
        // Host-boundary: projectEvent yields SynthEvent; the prop declares
        // (e: MouseEvent) per editor ergonomics (types.ts §Events note). The cast
        // bridges the handler's declared input type to safeInvoke's (...unknown[]).
        // oxlint-disable-next-line typescript/consistent-type-assertions
        safeInvoke("titleClick", props.onTitleClick as (e: unknown) => void, [anchored]);
      }
    }, 250);
  });
  zone.addEventListener("dblclick", (e) => {
    clearTimer();
    e.preventDefault();
    e.stopPropagation();
    if (props.onTitleDoubleClick) {
      // Same host-boundary bridge as onTitleClick above.
      // oxlint-disable-next-line typescript/consistent-type-assertions
      safeInvoke("titleDoubleClick", props.onTitleDoubleClick as (e: unknown) => void, [projectEvent(e)]);
    }
  });
}

// captureKeyboard: when this window is the active one, its key handler runs
// capture-phase and can consume (return true). The broker routes keydown to the
// active window's registered handler (via pc-os/keyboard.pushWindowHandler)
// before the global stack, satisfying v1's "focus-priority: topmost/active
// handler first" contract.
//
// The window frame is also made focusable (tabindex=-1) so it can receive
// native keydown events — this pairs with the broker's document-level capture
// to ensure the window gets priority even without the broker installed.
function wireCaptureKeyboard(el: HTMLElement, c: ResolvedChrome, _props: WindowProps): void {
  if (!el.hasAttribute("tabindex")) el.setAttribute("tabindex", "-1");
  // Mark the instanceKey on the frame so an app's pushWindowHandler routing can
  // resolve the active window. The marker is data-only; no live DOM handler is
  // added here (the broker owns dispatch).
  el.setAttribute("data-capture-keyboard", c.instanceKey);
}
