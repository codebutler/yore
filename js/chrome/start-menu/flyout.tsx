// Start-menu flyout — single-level category app-list panel.
//
// Positioned to the right of the parent row, flipped left if it would overflow
// the viewport. Opens with a slide-in animation (data-state="open") and closes
// with a brief reverse animation before teardown. 0 DOM ops: position computed
// from pc-os/viewport.size() + a passed row rect; data-state applied via
// BoxController.setAttribute inside a createEffect.
import { Box, Text } from "pc-ui";
import { Icon } from "pc-ui";
import type { BoxController, WidgetTree } from "pc-ui";
import { createSignal, createEffect } from "solid";
import type { AppInfo } from "pc-os/apps";
import { launch as launchApp } from "pc-os/apps";
import { size as viewportSize } from "pc-os/viewport";
import { timeout } from "pc-os/time";
import {
  SUBMENU_STYLE,
  ITEM_STYLE,
  ITEM_LABEL_STYLE,
  EMPTY_ITEM_STYLE,
  HIGHLIGHT_STYLE,
  computeFlyoutPos,
  TASKBAR_H,
} from "./start-menu-recipe.ts";
import type { RowRect } from "./start-menu-recipe.ts";
import type { NavRow } from "./keyboard.ts";

// ── Types ─────────────────────────────────────────────────────────────────────

export interface FlyoutRow {
  app: AppInfo;
}

export interface FlyoutProps {
  /** Apps to display. Empty → shows "(empty)" row. */
  apps: AppInfo[];
  /** Called when the flyout is ready to be removed (after close animation). */
  onClose: () => void;
  /** Called when an app is launched. */
  onLaunch: () => void;
  /** Called with the nav row list so the keyboard handler can navigate it. */
  onNavRows: (rows: NavRow[]) => void;
  /** Called with the highlight setter so keyboard can move it. */
  onHighlightRef: (ref: { get: () => number; set: (i: number) => void }) => void;
  /** Pixel rect of the parent row (for positioning). */
  rowRect: RowRect;
}

// ── Flyout component ──────────────────────────────────────────────────────────

/** Single-level category flyout panel. */
export function Flyout(props: FlyoutProps) {
  const [highlight, setHighlight] = createSignal(-1);
  const [open, setOpen] = createSignal(false);

  // Expose the highlight ref to the keyboard handler.
  props.onHighlightRef({ get: () => highlight(), set: (i) => setHighlight(i) });

  function launchAndClose(id: string): void {
    launchApp(id);
    props.onLaunch();
  }

  // Build nav row model. Empty flyout has no activatable rows.
  const navRows: NavRow[] = props.apps.map((a): NavRow => ({
    label: a.label ?? a.title,
    activate: () => launchAndClose(a.id),
  }));
  props.onNavRows(navRows);

  // Compute position from viewport + parent row rect.
  const vp = viewportSize();
  // Use a placeholder flyout size for pre-layout positioning; clamp after mount.
  const FLYOUT_W_ESTIMATE = 200;
  const FLYOUT_H_ESTIMATE = Math.min(props.apps.length * 26 + 16, Math.round(vp.height * 0.7));
  const pos = computeFlyoutPos({
    rowLeft: props.rowRect.left,
    rowRight: props.rowRect.right,
    rowTop: props.rowRect.top,
    flyoutW: FLYOUT_W_ESTIMATE,
    flyoutH: FLYOUT_H_ESTIMATE,
    vpW: vp.width,
    vpH: vp.height,
    taskbarH: TASKBAR_H,
  });

  // Build row specs. Highlight is applied imperatively via controllerRef +
  // createEffect — avoids reading highlight() at spec-build time, which would
  // cause the flyout reactive slot to re-render entirely on every ArrowDown.
  const rows = props.apps.length === 0
    ? [<Box style={EMPTY_ITEM_STYLE}><Text>{" (empty)"}</Text></Box>]
    : props.apps.map((app, i) => {
        const label = app.label ?? app.title;
        return (
          <Box
            role="menuitem"
            style={ITEM_STYLE}
            data-flyout-item={app.id}
            controllerRef={(ctrl: BoxController) => {
              createEffect(() => {
                const isHi = highlight() === i;
                if (isHi) {
                  ctrl.setStyle("background", HIGHLIGHT_STYLE.background);
                  ctrl.setStyle("outline", HIGHLIGHT_STYLE.outline);
                  ctrl.setStyle("outlineOffset", HIGHLIGHT_STYLE.outlineOffset);
                } else {
                  ctrl.setStyle("background", "");
                  ctrl.setStyle("outline", "");
                  ctrl.setStyle("outlineOffset", "");
                }
              });
            }}
            onClick={() => launchAndClose(app.id)}
            onPointerEnter={() => setHighlight(i)}
            onPointerLeave={() => setHighlight(-1)}
          >
            {app.icon ? <Icon name={app.icon} size={16} /> : null}
            <Text style={ITEM_LABEL_STYLE}>{label}</Text>
          </Box>
        );
      });

  return (
    <Box
      role="menu"
      style={{
        ...SUBMENU_STYLE,
        left: `${pos.left}px`,
        top: `${pos.top}px`,
      }}
      data-start-flyout=""
      onPointerDown={(e: { stopPropagation: () => void }) => e.stopPropagation()}
      controllerRef={(ctrl: BoxController) => {
        // Trigger open animation on the next frame so the transition fires.
        timeout(16, () => setOpen(true));

        createEffect(() => {
          ctrl.setAttribute("data-state", open() ? "open" : null);
        });
      }}
    >
      {rows}
    </Box>
  );
}

// ── useFlyout: manages mount/unmount lifecycle of the flyout ──────────────────
// Returns signals + actions consumed by StartPanel.

export interface FlyoutController {
  /** Currently open category id, or null. */
  openCatId: () => string | null;
  /** Open the flyout for a category. rowRect is the bounding box of the row. */
  open: (catId: string, apps: AppInfo[], rowRect: RowRect) => void;
  /** Close with animation. */
  close: () => void;
  /** Rendered flyout spec (or null). Returns WidgetTree so callers can use it as a reactive JSX child. */
  renderFlyout: () => WidgetTree;
  /** Nav rows of the current flyout (for keyboard nav). */
  getNavRows: () => NavRow[];
  /** Highlight index. */
  getHighlight: () => number;
  setHighlight: (i: number) => void;
}

export function createFlyoutController(onLaunch: () => void): FlyoutController {
  const [openCatId, setOpenCatId] = createSignal<string | null>(null);
  const [mounted, setMounted] = createSignal(false);

  // Current apps and row rect for the open flyout.
  let currentApps: AppInfo[] = [];
  let currentRect: RowRect = { left: 0, right: 0, top: 0, width: 0, height: 0 };

  // Nav rows exposed for keyboard.
  let navRows: NavRow[] = [];
  let highlightRef = { get: () => -1, set: (_i: number) => {} };

  function open(catId: string, apps: AppInfo[], rowRect: RowRect): void {
    currentApps = apps;
    currentRect = rowRect;
    navRows = [];
    highlightRef = { get: () => -1, set: () => {} };
    setOpenCatId(catId);
    setMounted(true);
  }

  function close(): void {
    // Animate out, then unmount.
    setMounted(false);
    setOpenCatId(null);
  }

  function renderFlyout(): WidgetTree {
    if (!mounted()) return null;
    const catId = openCatId();
    if (catId === null) return null;
    return (
      <Flyout
        apps={currentApps}
        rowRect={currentRect}
        onClose={() => {
          setMounted(false);
          setOpenCatId(null);
        }}
        onLaunch={onLaunch}
        onNavRows={(rows) => { navRows = rows; }}
        onHighlightRef={(ref) => { highlightRef = ref; }}
      />
    );
  }

  return {
    openCatId,
    open,
    close,
    renderFlyout,
    getNavRows: () => navRows,
    getHighlight: () => highlightRef.get(),
    setHighlight: (i) => highlightRef.set(i),
  };
}
