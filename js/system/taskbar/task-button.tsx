// Task button — a single window-switcher button in the task strip.
//
// Exports:
//   taskButtonSpec(entry, isActive, onClick): ElementSpec — pure spec builder.
//   injectTaskButtonKeyframes(): void    — one-time @keyframes injection.
//   wrapTaskButtonDnd(el, entry, onReorder): void — HTML5 DnD wiring.
//   openButtonContextMenu(el, entry, launch): void — right-click menu.
//
// Behavior owned here:
//   - v1 rest/active/minimized/attention/dragging/drop-before/drop-after styles.
//   - Hover background (rgb(var(--c-accent) / 0.08)).
//   - .min opacity:0.7 for minimized windows.
//   - cb-task-attention keyframes + animation.
//   - drag-reorder DnD (dragging opacity + drop-before/drop-after box-shadow).
//   - Right-click context menu (Restore/Minimize/Maximize or Unmaximize/Pin/Close).
//   - data-icon-img raster avatar support (Buddies IM).
//   - task-label attribute override (titleFor reads it first).
//
// Does NOT own the enter/leave animation (that is task-strip.tsx's concern —
// it stamps data-state=entering/leaving on the realized nodes).
import { Box, Text } from "/js/lib/pc-ui/primitives.ts";
import { Icon } from "/js/lib/pc-ui/widgets/icon.tsx";
import type { ElementSpec, StyleObject } from "/js/lib/pc-ui/types.ts";
import { SCANLINE } from "./types.ts";
import type { WindowTaskEntry } from "./types.ts";
import { appForTitle } from "./types.ts";
import { openMenuAt } from "/js/lib/pc-ui-dom/menu-host.ts";
import type { MenuItem, MenuSeparator } from "/js/lib/pc-ui-dom/menu-host.ts";
import {
  minimizeWindow,
  restoreWindow,
  closeWindow,
  activate,
  activeWindow,
  getWindow,
  toggleMaximize,
} from "/js/system/window-manager/index.ts";
import {
  isPinned,
  pinToQuickLaunch,
  unpinFromQuickLaunch,
  findPinByTarget,
} from "./quick-launch.tsx";

// ── Styles ────────────────────────────────────────────────────────────────────

// v1 cb-task-button rest: transparent bg + scanline, accent border, max-width
// 160px, flex:1 1 auto so buttons grow into the strip.
// Enter/leave animation (v1 css/cb-taskbar.css:128-145): all collapsing props
// transition 180ms ease-out; data-state=entering/leaving collapses to 0.
const TASK_BTN_BASE: StyleObject = {
  display: "inline-flex",
  alignItems: "center",
  flex: "1 1 auto",
  minWidth: "0",
  maxWidth: "160px",
  padding: "0 8px",
  cursor: "var(--cursor-pointer)",
  border: "1px solid rgb(var(--c-accent) / 0.35)",
  background: "transparent",
  color: "rgb(var(--c-fg) / 0.85)",
  overflow: "hidden",
  backgroundImage: SCANLINE(0.04),
  // Enter/leave slide — 180ms ease-out on all collapsing props.
  transition: [
    "max-width 180ms ease-out",
    "min-width 180ms ease-out",
    "opacity 180ms ease-out",
    "padding-left 180ms ease-out",
    "padding-right 180ms ease-out",
    "border-width 180ms ease-out",
    "margin-right 180ms ease-out",
  ].join(", "),
  '&[data-state="entering"], &[data-state="leaving"]': {
    maxWidth: "0",
    minWidth: "0",
    opacity: 0,
    paddingLeft: "0",
    paddingRight: "0",
    borderWidth: "0",
    marginRight: "0",
  },
  "&:hover": { background: "rgb(var(--c-accent) / 0.08)" },
};

// v1 cb-task-button.pressed — the active (focused) window. No :hover override
// (v1 cb-taskbar.css:172-175 defines no .pressed:hover rule).
const TASK_BTN_ACTIVE: StyleObject = {
  backgroundColor: "rgb(var(--c-accent) / 0.18)",
  borderColor: "rgb(var(--c-accent) / 0.6)",
};

// v1 .cb-task-glyph: 14×14px, accent-tinted, 6px right gap.
const TASK_GLYPH_STYLE: StyleObject = {
  flex: "0 0 auto",
  width: "14px",
  height: "14px",
  marginRight: "6px",
  color: "rgb(var(--c-accent) / 0.95)",
};

// Avatar image (Buddies IM: buddy identicon via data-icon-img).
const TASK_AVATAR_STYLE: StyleObject = {
  flex: "0 0 auto",
  width: "14px",
  height: "14px",
  marginRight: "6px",
  borderRadius: "2px",
  objectFit: "cover",
  display: "block",
};

// v1 .cb-task-label: uppercase, ellipsis, flex:1.
const TASK_LABEL_STYLE: StyleObject = {
  whiteSpace: "nowrap",
  overflow: "hidden",
  textOverflow: "ellipsis",
  flex: "1 1 auto",
  minWidth: "0",
  textTransform: "uppercase",
};

// ── @keyframes injection ──────────────────────────────────────────────────────

const REORDER_MIME = "application/x-cb-task-reorder";

let keyframesInjected = false;

/** Inject the one-time @keyframes for task-button attention and drop animations. */
export function injectTaskButtonKeyframes(): void {
  if (keyframesInjected) return;
  keyframesInjected = true;
  const style = document.createElement("style");
  // v1 cb-taskbar.css:194-206: only background-color pulses; border-color is
  // held at a static 0.85 (applied by applyAttentionStyle, not the keyframe).
  style.textContent = `
@keyframes cb-task-attention {
  0%, 100% { background-color: rgb(var(--c-accent) / 0.1); }
  50%       { background-color: rgb(var(--c-accent) / 0.4); }
}
`;
  document.head.appendChild(style);
}

// ── Spec builder ──────────────────────────────────────────────────────────────

/**
 * Build an inert ElementSpec for one task button. The caller (task-strip.tsx)
 * realizes it and applies enter/leave animation stamps.
 */
export function taskButtonSpec(
  entry: WindowTaskEntry,
  isActive: boolean,
  onClick: () => void,
): ElementSpec {
  const label = entry.taskLabel ?? entry.title;

  // Compose the final button style: base + active override if active.
  // Attention and minimized states are applied POST-REALIZE by task-strip
  // (direct style mutation on the live node), matching the optimization that
  // avoids full re-realize for active-state changes.
  const btnStyle: StyleObject = isActive
    ? { ...TASK_BTN_BASE, ...TASK_BTN_ACTIVE }
    : { ...TASK_BTN_BASE };

  // Build the leading glyph: raster avatar (data-icon-img) takes priority over
  // the SVG icon (matches v1 glyphForWindow: img src → SVG mask).
  const glyphChild: ElementSpec = entry.iconImg
    ? ({
        _pcui: "el",
        tag: "img",
        attrs: { src: entry.iconImg, alt: "", style: styleStr(TASK_AVATAR_STYLE) },
      } satisfies ElementSpec)
    : <Icon name={entry.icon} size={14} style={TASK_GLYPH_STYLE} />;

  return (
    <Box
      role="button"
      style={btnStyle}
      onClick={onClick}
      data-task-button={entry.instanceKey}
      {...(isActive ? { "data-active": "" } : {})}
      {...(entry.minimized ? { "data-min": "" } : {})}
      {...(entry.attention ? { "data-attention": "" } : {})}
    >
      {glyphChild}
      <Text style={TASK_LABEL_STYLE} data-task-label="">{label}</Text>
    </Box>
  );
}

// Inline style object → CSS string helper used only for the raw `img` element
// attrs path (the only node we build without JSX primitives, since Image widget
// is for decorative display images not inline avatar icons).
function styleStr(s: StyleObject): string {
  return Object.entries(s)
    .filter(([, v]) => typeof v === "string" || typeof v === "number")
    .map(([k, v]) => `${k.replace(/([A-Z])/g, "-$1").toLowerCase()}:${v}`)
    .join(";");
}

// ── State mutation helpers (called by task-strip after realize) ───────────────

/**
 * Apply or clear the active/inactive inline-style overrides on a live node.
 * task-strip.tsx calls this instead of re-realizing to avoid a full DOM diff.
 */
export function applyActiveStyle(node: HTMLElement, isActive: boolean): void {
  if (isActive) {
    node.style.backgroundColor = "rgb(var(--c-accent) / 0.18)";
    node.style.borderColor = "rgb(var(--c-accent) / 0.6)";
    node.dataset["active"] = "";
  } else {
    node.style.backgroundColor = "";
    node.style.borderColor = "";
    delete node.dataset["active"];
  }
}

/**
 * Apply or clear the minimized (.min) opacity on a live node.
 */
export function applyMinStyle(node: HTMLElement, minimized: boolean): void {
  node.style.opacity = minimized ? "0.7" : "";
  if (minimized) node.dataset["min"] = "";
  else delete node.dataset["min"];
}

/**
 * Apply or clear the attention pulse animation on a live node.
 * v1 cb-taskbar.css:194-206: background pulses 0.1↔0.4; border held static at 0.85.
 */
export function applyAttentionStyle(node: HTMLElement, attention: boolean): void {
  node.style.animation = attention
    ? "cb-task-attention 1.4s ease-in-out infinite"
    : "";
  // Hold static 0.85 border while pulsing; clear on dismiss.
  node.style.borderColor = attention ? "rgb(var(--c-accent) / 0.85)" : "";
  if (attention) node.dataset["attention"] = "";
  else delete node.dataset["attention"];
}

// ── HTML5 drag-reorder wiring ─────────────────────────────────────────────────

/**
 * Wire HTML5 DnD reorder behavior on a realized task button node.
 * onReorder(fromKey, toKey, before) — called when a valid drop happens.
 * Applies dragging opacity + drop-before/drop-after inset box-shadow.
 */
export function wrapTaskButtonDnd(
  el: HTMLElement,
  instanceKey: string,
  onReorder: (fromKey: string, toKey: string, before: boolean) => void,
): void {
  el.setAttribute("draggable", "true");

  el.addEventListener("dragstart", (e) => {
    if (!e.dataTransfer) return;
    e.dataTransfer.effectAllowed = "move";
    e.dataTransfer.setData(REORDER_MIME, instanceKey);
    el.style.opacity = "0.4";
  });

  el.addEventListener("dragend", () => {
    el.style.opacity = "";
    el.style.boxShadow = "";
  });

  el.addEventListener("dragover", (e) => {
    if (!e.dataTransfer?.types.includes(REORDER_MIME)) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = "move";
    const rect = el.getBoundingClientRect();
    const before = e.clientX < rect.left + rect.width / 2;
    el.style.boxShadow = before
      ? "inset 2px 0 0 0 rgb(var(--c-accent) / 0.95)"
      : "inset -2px 0 0 0 rgb(var(--c-accent) / 0.95)";
  });

  el.addEventListener("dragleave", () => {
    el.style.boxShadow = "";
  });

  el.addEventListener("drop", (e) => {
    e.preventDefault();
    const fromKey = e.dataTransfer?.getData(REORDER_MIME);
    if (!fromKey || fromKey === instanceKey) {
      el.style.boxShadow = "";
      return;
    }
    const rect = el.getBoundingClientRect();
    const before = e.clientX < rect.left + rect.width / 2;
    el.style.boxShadow = "";
    onReorder(fromKey, instanceKey, before);
  });
}

// ── Right-click context menu ──────────────────────────────────────────────────

// Maps v2 AppEntry category → VFS /Apps sub-folder (mirrors v1 CATEGORY_PATHS).
// "shell" (Filer/PC) and visual kinds are intentionally absent — those have no
// .app path and are excluded from the pin/unpin row.
const CATEGORY_PATHS: Record<string, string> = {
  app:      "/Apps/",
  tool:     "/Apps/Tools/",
  game:     "/Apps/Games/",
  internet: "/Apps/Internet/",
  media:    "/Apps/Media/",
  studio:   "/Apps/Studio/",
  desk:     "/Apps/Desk/",
  setting:  "/System/Settings/",
};

/**
 * Derive the canonical VFS path for an app by title (e.g. `/Apps/Tools/Calc.app`).
 * Returns null for shell apps (Filer/PC) and visual kinds not under /Apps.
 */
function appVfsPath(title: string): string | null {
  const app = appForTitle(title);
  if (!app) return null;
  const cat = app.category ?? app.kind;
  const base = typeof cat === "string" ? CATEGORY_PATHS[cat] : undefined;
  if (!base) return null;
  const name = app.label ?? app.title;
  return base + name + ".app";
}

/**
 * Open the v1-parity right-click context menu for a task button.
 * Items: Restore / Minimize / Maximize (or Unmaximize) / Pin to Taskbar / Close.
 *
 * Restore: enabled when minimized OR maximized OR not currently active (v1 task-buttons.js:282-290).
 * Restore action: restoreWindow if minimized; unmaximize if maximized; activate otherwise.
 * Maximize/Unmaximize: label toggles; disabled when window opts out via no-maximize attr.
 *   Calls toggleMaximize(instanceKey) from window-manager/index.ts.
 * Pin to Taskbar: present when the app has a canonical /Apps path; label toggles
 *   between "Pin to Taskbar" and "Unpin from Taskbar" based on current pin state.
 */
export function openButtonContextMenu(
  e: MouseEvent,
  instanceKey: string,
  _launchApp: (id: string) => void,
): void {
  e.preventDefault();
  e.stopPropagation();
  const entry = getWindow(instanceKey);
  const minimized = entry?.minimized ?? false;
  const el = entry?.el;
  const canMin = el ? !el.hasAttribute("no-minimize") : true;
  const canMax = el ? !el.hasAttribute("no-maximize") : true;
  const canClose = el ? !el.hasAttribute("no-close") : true;
  const isMaximized = entry?.maximized ?? false;
  // v1: Restore is enabled when minimized, OR maximized, OR not currently active.
  const isActive = activeWindow()?.instanceKey === instanceKey;
  const restoreDisabled = isActive && !minimized && !isMaximized;

  const x = e.clientX;
  const y = e.clientY;

  // Resolve pin state asynchronously, then open the menu (mirrors v1
  // task-buttons.js:277-280 which awaits isQlPinned before building items).
  const title = entry?.title ?? "";
  const pinTarget = appVfsPath(title);

  const buildAndOpen = async (): Promise<void> => {
    const pinned = pinTarget ? await isPinned(pinTarget) : false;

    const items: (MenuItem | MenuSeparator)[] = [
      {
        label: "Restore",
        disabled: restoreDisabled,
        onSelect: () => {
          if (minimized) restoreWindow(instanceKey);
          else if (isMaximized) toggleMaximize(instanceKey);
          else activate(instanceKey);
        },
      },
      {
        label: "Minimize",
        disabled: !canMin || minimized,
        onSelect: () => minimizeWindow(instanceKey),
      },
      {
        // Label flips between "Maximize" and "Unmaximize" (v1 task-buttons.js:298).
        // Disabled when the window opts out via no-maximize attr.
        label: isMaximized ? "Unmaximize" : "Maximize",
        disabled: !canMax,
        onSelect: () => toggleMaximize(instanceKey),
      },
    ];

    if (pinTarget) {
      items.push({ separator: true } satisfies MenuSeparator);
      items.push({
        label: pinned ? "Unpin from Taskbar" : "Pin to Taskbar",
        onSelect: () => {
          if (pinned) {
            void findPinByTarget(pinTarget).then((pinPath) => {
              if (pinPath) {
                void unpinFromQuickLaunch(pinPath).catch((err: unknown) => {
                  console.error("[task-button] unpin failed:", err);
                });
              }
            });
          } else {
            const app = appForTitle(title);
            void pinToQuickLaunch({
              name: app?.label ?? app?.title ?? title,
              target: pinTarget,
              icon: app?.icon,
            }).catch((err: unknown) => {
              console.error("[task-button] pin failed:", err);
            });
          }
        },
      });
    }

    items.push({ separator: true } satisfies MenuSeparator);
    items.push({
      label: "Close",
      disabled: !canClose,
      onSelect: () => closeWindow(instanceKey),
    });

    openMenuAt({ x, y, kind: "contextmenu", items });
  };

  void buildAndOpen().catch((err: unknown) => {
    console.error("[task-button] context menu failed:", err);
  });
}
