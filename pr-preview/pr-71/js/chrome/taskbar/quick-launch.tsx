// Quick-launch strip — pinned-app glyph row.
//
// QuickLaunchStrip() returns a reactive Box(data-quick-launch-strip) whose
// children are driven by a VFS subscription to /Home/Library/Launcher via
// pc-os/vfs. Pins are resolved async (alias chain) and displayed as 18×18
// glyph buttons. Click launches the app; right-click shows Open + Unpin.
// Drag-reorder reorders by patching VFS ordinals.
//
// Empty-state collapse (padding/border/opacity→0) is applied imperatively via
// BoxController when no pins are loaded. 0 DOM ops.
import { Box, Icon } from "pc-ui";
import type { BoxController, DragPayload } from "pc-ui";
import { createSignal, createEffect } from "solid";
import { timeout } from "pc-os/time";
import { list as vfsList, subscribe as vfsSubscribe, patch as vfsPatch, mkAlias as vfsMkAlias, remove as vfsRemove, resolveAlias } from "pc-os/vfs";
import { getJson as storageGet, setJson as storageSet } from "pc-os/storage";
import { launch as launchApp, toggleStartMenu, isStartMenuOpen } from "pc-os/apps";
import { openContextMenu } from "pc-os/menu";
import {
  quickLaunchStripRecipe,
  quickLaunchIconRecipe,
  brokenPinStyle,
} from "./quick-launch-recipe.ts";

// ── Constants ─────────────────────────────────────────────────────────────────

const PIN_DIR = "/Home/Library/Launcher";
const SEED_VERSION = 10;
const SEED_VERSION_KEY = "ql-seed-version"; // namespaced by pc-os/storage

/** Default pinned apps — v2 registered apps only. */
const DEFAULT_SEED = [
  { name: "Clock", target: "/Apps/Tools/Clock.app", icon: "px-clock",       ordinal: 100 },
  { name: "Text",  target: "/Apps/Tools/Text.app",  icon: "px-file-text",   ordinal: 200 },
  { name: "Calc",  target: "/Apps/Tools/Calc.app",  icon: "px-calculator",  ordinal: 300 },
] as const;

// ── Pin entry shape ───────────────────────────────────────────────────────────

interface PinEntry {
  path: string;
  name?: string;
  label?: string;
  type?: string;
  target?: string;
  icon?: string;
  ordinal?: number;
  appId?: string;
}

interface ResolvedPin {
  appId: string | null;
  icon: string;
}

// ── VFS helpers ───────────────────────────────────────────────────────────────

async function listPins(): Promise<PinEntry[]> {
  // oxlint-disable-next-line typescript/consistent-type-assertions
  return (await vfsList(PIN_DIR).catch(() => [])) as PinEntry[];
}

function nameOf(p: PinEntry): string {
  return (p.label ?? p.name ?? "").replace(/\.(app|wp|sav)$/, "");
}

async function resolvePin(pin: PinEntry): Promise<ResolvedPin | null> {
  try {
    // oxlint-disable-next-line typescript/consistent-type-assertions
    const target = await resolveAlias(pin.path) as PinEntry | null;
    if (!target) return null;
    const appId: string | null = typeof target.appId === "string" ? target.appId : null;
    const icon = pin.icon ?? target.icon ?? "";
    return { appId, icon };
  } catch {
    return null;
  }
}

// ── Seed ─────────────────────────────────────────────────────────────────────

async function seedIfNeeded(): Promise<void> {
  try {
    const stored = (storageGet<number>(SEED_VERSION_KEY) ?? 0);
    if (stored >= SEED_VERSION) return;
    for (const p of DEFAULT_SEED) {
      await vfsMkAlias(PIN_DIR + "/" + p.name, p.target, {
        ordinal: p.ordinal,
        icon: p.icon,
      }).catch(() => {});
    }
    storageSet(SEED_VERSION_KEY, SEED_VERSION);
  } catch {
    // Private mode or VFS not ready — continue without seeding.
  }
}

// ── Resolved pin spec (for rendering) ────────────────────────────────────────

interface PinSpec {
  path: string;
  name: string;
  icon: string;
  appId: string | null;
  broken: boolean;
  ordinal: number;
}

// ── Bootstrap suppression delay ───────────────────────────────────────────────
// v1 quick-launch.js:301-306: double-rAF guard to prevent enter animations on
// initial pin load. We use a 32ms timeout (two frames) the same as the tray.
const BOOTSTRAP_MS = 32;

// ── QuickLaunchStrip component ────────────────────────────────────────────────

/**
 * Quick-launch strip — reactive pin list from VFS.
 * Returns an inert reactive spec. 0 DOM ops.
 */
export function QuickLaunchStrip() {
  const stripStyle = quickLaunchStripRecipe();
  const iconStyle = quickLaunchIconRecipe();

  const [pins, setPins] = createSignal<PinSpec[]>([]);
  // During bootstrap, enter animations are suppressed on all icons.
  const [bootstrapping, setBootstrapping] = createSignal(true);

  // Track which paths are currently visible for enter/leave animation.
  const iconControllers = new Map<string, BoxController>();
  let prevPaths = new Set<string>();

  async function rebuild(): Promise<void> {
    const entries = await listPins();
    entries.sort((a, b) => (a.ordinal ?? 0) - (b.ordinal ?? 0));

    const specs: PinSpec[] = [];
    for (const e of entries) {
      const r = await resolvePin(e);
      specs.push({
        path: e.path,
        name: nameOf(e),
        icon: r?.icon ?? "",
        appId: r?.appId ?? null,
        broken: !r,
        ordinal: e.ordinal ?? 0,
      });
    }

    // Stamp leave animation on departing icons.
    if (!bootstrapping()) {
      const nextPaths = new Set(specs.map((p) => p.path));
      for (const path of prevPaths) {
        if (!nextPaths.has(path)) {
          const ctrl = iconControllers.get(path);
          if (ctrl) ctrl.setAttribute("data-state", "leaving");
        }
      }
      prevPaths = nextPaths;
    }

    setPins(specs);
  }

  // Seed + initial load; clear bootstrapping once the initial render settles.
  void seedIfNeeded().then(() => rebuild()).catch((err: unknown) => {
    console.error("[quick-launch] init failed:", err);
  });
  timeout(BOOTSTRAP_MS, () => setBootstrapping(false));

  // VFS subscription.
  vfsSubscribe(PIN_DIR, () => {
    void rebuild().catch((err: unknown) => {
      console.error("[quick-launch] rebuild failed:", err);
    });
  });

  // Drag reorder state.
  let dragSourcePath: string | null = null;

  function handleDrop(targetPath: string): void {
    if (!dragSourcePath || dragSourcePath === targetPath) return;
    const src = dragSourcePath;
    dragSourcePath = null;
    void (async () => {
      const entries = await listPins();
      entries.sort((a, b) => (a.ordinal ?? 0) - (b.ordinal ?? 0));
      const targetIdx = entries.findIndex((e) => e.path === targetPath);
      if (targetIdx < 0) return;
      const prev = entries[targetIdx - 1];
      const target = entries[targetIdx];
      if (prev?.path === src) return;
      const prevOrd = prev ? (prev.ordinal ?? 0) : 0;
      const targetOrd = target.ordinal ?? prevOrd + 200;
      const newOrd = (prevOrd + targetOrd) / 2;
      if (Math.abs(newOrd - prevOrd) < 1 || Math.abs(newOrd - targetOrd) < 1) {
        // Collision — renumber all.
        let n = 100;
        for (const e of entries) {
          if (e.path === src) continue;
          if (e.path === targetPath) {
            await vfsPatch(src, { ordinal: n }); n += 100;
          }
          await vfsPatch(e.path, { ordinal: n }); n += 100;
        }
        return;
      }
      await vfsPatch(src, { ordinal: newOrd });
    })().catch((err: unknown) => {
      console.error("[quick-launch] reorder failed:", err);
    });
  }

  return (
    <Box
      style={stripStyle}
      data-quick-launch-strip=""
      controllerRef={(ctrl: BoxController) => {
        createEffect(() => {
          const empty = pins().length === 0;
          if (empty) {
            ctrl.setStyle("paddingLeft", "0");
            ctrl.setStyle("paddingRight", "0");
            ctrl.setStyle("borderRightWidth", "0");
            ctrl.setStyle("opacity", "0");
          } else {
            ctrl.setStyle("paddingLeft", "");
            ctrl.setStyle("paddingRight", "");
            ctrl.setStyle("borderRightWidth", "");
            ctrl.setStyle("opacity", "");
          }
        });
      }}
    >
      {() =>
        pins().map((pin) => (
          <Box
            style={iconStyle}
            role="button"
            data-quick-launch={pin.path}
            data-tooltip={pin.name}
            aria-label={pin.name}
            draggable={true}
            onDragStart={(payload: DragPayload) => {
              payload.setData("application/x-cb-ql-reorder", pin.path);
              payload.effectAllowed = "move";
              dragSourcePath = pin.path;
              // Dim the dragged icon (v1: .dragging { opacity: 0.4 }).
              iconControllers.get(pin.path)?.setAttribute("data-dragging", "");
            }}
            onDragEnd={() => {
              iconControllers.get(pin.path)?.setAttribute("data-dragging", null);
            }}
            onDragOver={(payload: DragPayload) => {
              if (!payload.hasType("application/x-cb-ql-reorder")) return;
              payload.dropEffect = "move";
            }}
            onDrop={(payload: DragPayload) => {
              if (!payload.hasType("application/x-cb-ql-reorder")) return;
              const src = payload.getData("application/x-cb-ql-reorder");
              if (!src || src === pin.path) return;
              dragSourcePath = src;
              handleDrop(pin.path);
            }}
            onClick={(e: { stopPropagation(): void }) => {
              e.stopPropagation();
              // Dismiss Start menu first (v1: quick-launch.js:123-125).
              if (isStartMenuOpen()) toggleStartMenu();
              if (!pin.broken && pin.appId) {
                launchApp(pin.appId);
              }
            }}
            onContextMenu={(e: { preventDefault(): void; stopPropagation(): void; clientX: number; clientY: number }) => {
              e.preventDefault();
              e.stopPropagation();
              const canOpen = !pin.broken && Boolean(pin.appId);
              const appId = pin.appId;
              openContextMenu(e.clientX, e.clientY, [
                canOpen && appId
                  ? { label: "Open", onSelect: () => launchApp(appId) }
                  : { label: "Open", disabled: true, onSelect: () => {} },
                { separator: true },
                {
                  label: "Unpin from Taskbar",
                  onSelect: () => {
                    void vfsRemove(pin.path).catch((err: unknown) => {
                      console.error("[quick-launch] unpin failed:", err);
                    });
                  },
                },
              ]);
            }}
            controllerRef={(ctrl: BoxController) => {
              const isNew = !iconControllers.has(pin.path);
              iconControllers.set(pin.path, ctrl);
              // Enter animation for newly-added icons after bootstrap.
              if (isNew && !bootstrapping()) {
                ctrl.setAttribute("data-state", "entering");
                timeout(16, () => { ctrl.setAttribute("data-state", null); });
              }
              createEffect(() => {
                ctrl.setAttribute("data-broken", pin.broken ? "" : null);
              });
            }}
          >
            {pin.broken
              ? <Box style={brokenPinStyle} />
              : <Icon name={pin.icon || "px-window-frame"} size={16} />
            }
          </Box>
        ))
      }
    </Box>
  );
}
