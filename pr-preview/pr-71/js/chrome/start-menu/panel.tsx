// Start-menu panel — sidebar + scrolling category-folder list + bottom block.
//
// StartPanel() is the inner content box that appears inside the backdrop layer.
// Builds rows from appsByKind (typed AppInfo — no lazy unknown). 0 DOM ops.
//
// Highlight is applied IMPERATIVELY via controllerRef + createEffect so reading
// the highlight signal does NOT cause the whole panel to re-render. Reading a
// signal inside a JSX IIFE at spec-build time tracks it in the mounted slot's
// render effect — causing a full panel re-render on every ArrowDown.
import { Box, Text } from "pc-ui";
import { Icon } from "pc-ui";
import type { BoxController } from "pc-ui";
import { createSignal, createEffect } from "solid";
import { appsByKind, launch as launchAppCap } from "pc-os/apps";
import type { AppInfo } from "pc-os/apps";
import {
  PANEL_STYLE,
  SIDEBAR_STYLE,
  SIDEBAR_TEXT_STYLE,
  LIST_STYLE,
  ITEM_STYLE,
  ITEM_LABEL_STYLE,
  ITEM_ARROW_STYLE,
  SEPARATOR_STYLE,
  DISABLED_ITEM_STYLE,
  HIGHLIGHT_STYLE,
  TASKBAR_H,
} from "./start-menu-recipe.ts";
import type { RowRect } from "./start-menu-recipe.ts";
import type { FlyoutController } from "./flyout.tsx";
import { installStartMenuKeyboard } from "./keyboard.ts";
import type { NavRow } from "./keyboard.ts";

// ── Category definitions ──────────────────────────────────────────────────────
// v1's /Apps category folders, in listing order. Driven off the registry's
// `category` field — never a hard-coded per-app list.
interface CategoryDef {
  id: string;
  label: string;
  icon: string;
}

const CATEGORIES: CategoryDef[] = [
  { id: "desk",     label: "Desk",     icon: "px-file-text" },
  { id: "game",     label: "Games",    icon: "px-gamepad"   },
  { id: "internet", label: "Internet", icon: "px-cloud"     },
  { id: "media",    label: "Media",    icon: "px-media"     },
  { id: "studio",   label: "Studio",   icon: "px-image"     },
  { id: "tool",     label: "Tools",    icon: "px-toolcase"  },
];

// ── Panel props ───────────────────────────────────────────────────────────────

export interface StartPanelProps {
  /** Placeholder hostname shown in the sidebar (real identity is deferred). */
  hostName: string;
  /** Open state (true = open, drives the data-state animation). */
  isOpen: () => boolean;
  /** Called to close the menu (click on PC, Esc, etc.). */
  close: () => void;
  /** Flyout controller, created by Chrome() and passed down so the flyout renders
   *  as a direct sibling of the panel in the backdrop layer (not inside a nested
   *  reactive slot, which would prevent reactive re-renders). */
  flyout: FlyoutController;
}

// ── Helpers ───────────────────────────────────────────────────────────────────

function appsInCategory(catId: string): AppInfo[] {
  return [
    ...appsByKind("app"),
    ...appsByKind("game"),
  ]
    .filter((a) => a.category === catId)
    .sort((x, y) => (x.label ?? x.title).localeCompare(y.label ?? y.title));
}

// Apply HIGHLIGHT_STYLE properties imperatively to a BoxController.
// Called inside createEffect so only the affected row updates.
function applyHighlight(ctrl: BoxController, highlighted: boolean): void {
  if (highlighted) {
    ctrl.setStyle("background", HIGHLIGHT_STYLE.background);
    ctrl.setStyle("outline", HIGHLIGHT_STYLE.outline);
    ctrl.setStyle("outlineOffset", HIGHLIGHT_STYLE.outlineOffset);
    ctrl.setAttribute("data-kb-highlight", "");
  } else {
    ctrl.setStyle("background", "");
    ctrl.setStyle("outline", "");
    ctrl.setStyle("outlineOffset", "");
    ctrl.setAttribute("data-kb-highlight", null);
  }
}

// ── StartPanel component ──────────────────────────────────────────────────────

export function StartPanel(props: StartPanelProps) {
  const [highlight, setHighlight] = createSignal(-1);
  const flyout: FlyoutController = props.flyout;

  // ── Build the row model ───────────────────────────────────────────────────
  // One entry per interactive row (skipping separators for keyboard nav).
  // Built once at render time — appsByKind snapshot is stable per menu open.

  interface RowCtrl {
    ctrl: BoxController | null;
  }
  const rowCtrls: RowCtrl[] = [];
  const navRows: NavRow[] = [];

  // Category folder rows. Each row uses controllerRef + createEffect to apply
  // highlight imperatively — avoids reading highlight() at spec-build time, which
  // would track the signal in the mounted slot and re-render the whole panel on
  // every ArrowDown.
  const categoryRows = CATEGORIES.map((cat) => {
    const apps = appsInCategory(cat.id);
    const hasApps = apps.length > 0;
    const rowCtrlEntry: RowCtrl = { ctrl: null };
    rowCtrls.push(rowCtrlEntry);
    const idx = navRows.length;

    if (hasApps) {
      navRows.push({
        label: cat.label,
        activate: () => {
          // Enter on a folder row opens the flyout.
          openFlyoutForCat(cat, apps, idx, rowCtrlEntry);
        },
        expand: () => openFlyoutForCat(cat, apps, idx, rowCtrlEntry),
      });
    } else {
      navRows.push({ label: cat.label, activate: () => {}, skip: true });
    }

    if (!hasApps) {
      return (
        <Box
          role="menuitem"
          aria-disabled="true"
          style={DISABLED_ITEM_STYLE}
          data-start-folder-disabled={cat.label}
        >
          <Icon name={cat.icon} size={16} />
          <Text style={ITEM_LABEL_STYLE}>{cat.label}</Text>
        </Box>
      );
    }

    return (
      <Box
        role="menuitem"
        style={ITEM_STYLE}
        data-start-folder={cat.label}
        data-start-nav-item={cat.label}
        controllerRef={(ctrl: BoxController) => {
          rowCtrlEntry.ctrl = ctrl;
          // Highlight applied imperatively via createEffect — the highlight signal
          // is read ONLY inside this effect, not at spec-build time.
          createEffect(() => {
            applyHighlight(ctrl, highlight() === idx);
          });
        }}
        onPointerEnter={() => {
          setHighlight(idx);
          flyout.close();
          openFlyoutForCat(cat, apps, idx, rowCtrlEntry);
        }}
        onPointerLeave={() => setHighlight(-1)}
        onClick={() => openFlyoutForCat(cat, apps, idx, rowCtrlEntry)}
      >
        <Icon name={cat.icon} size={16} />
        <Text style={ITEM_LABEL_STYLE}>{cat.label}</Text>
        <Text style={ITEM_ARROW_STYLE}>{"▸"}</Text>
      </Box>
    );
  });

  // Bottom static block: PC + Settings/Run/Lock/Log Off rows.
  const pcApps = [...appsByKind("app"), ...appsByKind("game")];
  const pcEntry = pcApps.find((a) => a.id === "filer");
  const pcLabel = pcEntry?.label ?? "PC";
  const pcIcon = pcEntry?.icon ?? "px-computer";

  const pcIdx = navRows.length;
  navRows.push({ label: pcLabel, activate: () => { props.close(); launchFiler(); } });

  navRows.push({ label: "Settings", activate: () => {}, skip: true });
  navRows.push({ label: "Run…", activate: () => {}, skip: true });
  navRows.push({ label: "Lock", activate: () => {}, skip: true });
  navRows.push({ label: "Log Off…", activate: () => {}, skip: true });

  function launchFiler(): void {
    // Deferred: subpath launch needs a host→app channel. Filer opens at /.
    launchAppCap("filer");
  }

  const bottomRows = [
    <Box style={SEPARATOR_STYLE} />,

    // PC leaf row — highlight applied imperatively.
    <Box
      role="menuitem"
      style={ITEM_STYLE}
      data-start-nav-item={pcLabel}
      controllerRef={(ctrl: BoxController) => {
        createEffect(() => {
          applyHighlight(ctrl, highlight() === pcIdx);
        });
      }}
      onPointerEnter={() => { setHighlight(pcIdx); flyout.close(); }}
      onPointerLeave={() => setHighlight(-1)}
      onClick={() => { props.close(); launchFiler(); }}
    >
      <Icon name={pcIcon} size={16} />
      <Text style={ITEM_LABEL_STYLE}>{pcLabel}</Text>
    </Box>,

    <Box style={SEPARATOR_STYLE} />,

    // Settings — disabled (no v2 Settings facade; backlog: shell-settings).
    disabledRow("px-settings-cog", "Settings"),
    // Run… — disabled (backlog: shell-run-dialog).
    disabledRow("px-terminal", "Run…"),

    <Box style={SEPARATOR_STYLE} />,

    // Lock — disabled (backlog: shell-lock).
    disabledRow("px-lock", "Lock"),
    // Log Off… — disabled (backlog: shell-logoff).
    disabledRow("px-logout", "Log Off…"),
  ];

  // ── Keyboard handler ────────────────────────────────────────────────────────
  let unregisterKb: (() => void) | null = null;

  function attachKeyboard(): void {
    if (unregisterKb) return;
    unregisterKb = installStartMenuKeyboard({
      getRows: () => navRows,
      getFlyoutRows: () => flyout.openCatId() !== null ? flyout.getNavRows() : null,
      getHighlight: () => highlight(),
      setHighlight: (i) => setHighlight(i),
      getFlyoutHighlight: () => flyout.getHighlight(),
      setFlyoutHighlight: (i) => flyout.setHighlight(i),
      closeFlyout: () => flyout.close(),
      closeMenu: () => props.close(),
    });
  }

  function detachKeyboard(): void {
    unregisterKb?.();
    unregisterKb = null;
  }

  // ── Render ──────────────────────────────────────────────────────────────────

  const cssBottom = TASKBAR_H;

  // The flyout is rendered as a direct sibling of this panel in the backdrop
  // layer (by Chrome()) — NOT here in the Fragment. A function child inside a
  // Fragment would be wrapped in a second reactive slot (toInsertable eagerly
  // evaluates functions inside arrays), preventing the flyout from re-rendering
  // reactively when flyout.openCatId() changes.
  return (
    <Box
      role="menu"
      style={{
        ...PANEL_STYLE,
        bottom: `${cssBottom}px`,
      }}
      data-start-menu=""
      onPointerDown={(e: { stopPropagation: () => void }) => e.stopPropagation()}
      controllerRef={(ctrl: BoxController) => {
        createEffect(() => {
          const open = props.isOpen();
          ctrl.setAttribute("data-state", open ? "open" : "closing");
          if (open) {
            attachKeyboard();
          } else {
            detachKeyboard();
          }
        });
      }}
    >
      {/* Sidebar */}
      <Box style={SIDEBAR_STYLE}>
        <Text style={SIDEBAR_TEXT_STYLE}>{props.hostName}</Text>
      </Box>

      {/* Scrolling list */}
      <Box style={LIST_STYLE} data-start-list="">
        {categoryRows}
        {bottomRows}
      </Box>
    </Box>
  );

  // ── Helpers ────────────────────────────────────────────────────────────────

  function openFlyoutForCat(cat: CategoryDef, apps: AppInfo[], _rowIdx: number, rowCtrlEntry: RowCtrl): void {
    if (flyout.openCatId() === cat.id) return;
    // Measure the row rect via BoxController.getBoundingClientRect.
    const ctrl = rowCtrlEntry.ctrl;
    const rawRect = ctrl?.getBoundingClientRect();
    const rect: RowRect = rawRect
      ? { left: rawRect.left, right: rawRect.right, top: rawRect.top, width: rawRect.width, height: rawRect.height }
      : { left: 224, right: 224, top: 0, width: 0, height: 24 };
    flyout.open(cat.id, apps, rect);
  }
}

// ── Disabled row helper ───────────────────────────────────────────────────────
// Renders a row that is visually disabled (dim, no hover, aria-disabled).
function disabledRow(icon: string, label: string) {
  return (
    <Box
      role="menuitem"
      aria-disabled="true"
      style={DISABLED_ITEM_STYLE}
      data-start-disabled={label}
    >
      <Icon name={icon} size={16} />
      <Text style={ITEM_LABEL_STYLE}>{label}</Text>
    </Box>
  );
}
