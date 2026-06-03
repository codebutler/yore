// Tray — reactive system tray icon row.
//
// Tray() returns a reactive Box(data-tray) whose children are driven by a
// createSignal<TrayIconSpec[]> updated via onTrayChange(). Per-icon reactive
// state (attention/playing/bootstrapping) is handled via BoxController.setAttribute
// / BoxController.setStyle in createEffect. 0 DOM ops.
//
// Capabilities: pc-os/tray (trayIcons/onTrayChange/getTrayCallbacks).
// Host callbacks (onClick/contextMenu) are retrieved via getTrayCallbacks() —
// they are host-realm functions that never cross the membrane; the compartment
// only knows their existence and calls through the cap.
import { Box, Icon } from "pc-ui";
import type { BoxController } from "pc-ui";
import { createSignal, createEffect } from "solid";
import type { TrayIconSpec } from "pc-os/tray";
import {
  trayIcons,
  onTrayChange,
  getTrayCallbacks,
} from "pc-os/tray";
import { openContextMenu } from "pc-os/menu";
import { timeout } from "pc-os/time";
import {
  trayRecipe,
  trayIconRecipe,
  trayDotStyle,
  trayEqStyle,
  trayEqBarStyle,
  trayGlyphStyle,
} from "./tray-recipe.ts";

// ── Bootstrap suppression delay ───────────────────────────────────────────────
// v1 cb-taskbar.css:230-236 suppresses enter animations on the container AND
// all descendants for a double-rAF guard. We use 32ms (same as QL).
const BOOTSTRAP_MS = 32;

// ── Empty-state transition helpers ────────────────────────────────────────────

function applyEmptyState(ctrl: BoxController, empty: boolean): void {
  if (empty) {
    ctrl.setStyle("paddingLeft", "0");
    ctrl.setStyle("paddingRight", "0");
    ctrl.setStyle("borderLeftWidth", "0");
    ctrl.setStyle("opacity", "0");
  } else {
    ctrl.setStyle("paddingLeft", "");
    ctrl.setStyle("paddingRight", "");
    ctrl.setStyle("borderLeftWidth", "");
    ctrl.setStyle("opacity", "");
  }
}

// ── TrayIcon component ────────────────────────────────────────────────────────

interface TrayIconProps {
  spec: TrayIconSpec;
  bootstrapping: () => boolean;
  /** Wires the icon's controller into the parent's enter/leave animation map. */
  onControllerReady: (ctrl: BoxController, id: string) => void;
}

function TrayIcon({ spec, bootstrapping, onControllerReady }: TrayIconProps) {
  const iconStyle = trayIconRecipe();
  const { onClick, contextMenu } = getTrayCallbacks(spec.id);

  return (
    <Box
      style={{
        ...iconStyle,
        // Suppress enter animation during bootstrap (v1: cb-taskbar.css:230-236).
        ...(bootstrapping() ? { transition: "none" } : {}),
      }}
      data-tray-icon={spec.id}
      aria-label={spec.tooltip ?? ""}
      data-tooltip={spec.tooltip ?? ""}
      onClick={onClick ? () => onClick() : undefined}
      onContextMenu={
        (e: { preventDefault(): void; stopPropagation(): void; clientX: number; clientY: number }) => {
          // Always stopPropagation so tray icon right-clicks never fall through
          // to the bar background context menu (v1 context-menu.js:108 exemption).
          e.preventDefault();
          e.stopPropagation();
          if (contextMenu && contextMenu.length > 0) {
            openContextMenu(
              e.clientX,
              e.clientY,
              contextMenu.map((item) => ({ label: item.label, onSelect: item.onSelect })),
            );
          }
        }
      }
      controllerRef={(ctrl: BoxController) => {
        onControllerReady(ctrl, spec.id);

        // Attention dot.
        createEffect(() => {
          const current = trayIcons().find((i) => i.id === spec.id);
          const attention = current?.attention ?? spec.attention ?? false;
          ctrl.setAttribute("data-attention", attention ? "" : null);
        });

        // Playing EQ overlay.
        createEffect(() => {
          const current = trayIcons().find((i) => i.id === spec.id);
          const playing = current?.playing ?? spec.playing ?? false;
          ctrl.setAttribute("data-playing", playing ? "" : null);
        });

        // Apply styleVars (EQ custom properties from Amp, etc.) reactively so
        // the node reflects the current vars on each spec update. The host
        // setStyleVars() also writes to the live DOM node directly on each call
        // for realtime animation ticks (rAF-rate --eq-N updates); this effect
        // covers the initial paint and any spec-level updates.
        createEffect(() => {
          const current = trayIcons().find((i) => i.id === spec.id);
          const vars = current?.styleVars ?? spec.styleVars;
          if (vars) {
            for (const [k, v] of Object.entries(vars)) {
              ctrl.setStyle(k, v);
            }
          }
        });
      }}
    >
      {/* Glyph (mask-image icon — hidden while playing) */}
      <Box
        style={trayGlyphStyle}
        data-tray-glyph={spec.id}
      >
        <Icon name={spec.icon} size={16} />
      </Box>
      {/* Attention dot — visible when [attention] */}
      <Box style={trayDotStyle} data-tray-dot={spec.id} />
      {/* EQ bars — visible when [playing]; per-bar scaleY from --eq-N */}
      <Box style={trayEqStyle} data-tray-eq={spec.id}>
        <Box style={trayEqBarStyle(1)} />
        <Box style={trayEqBarStyle(2)} />
        <Box style={trayEqBarStyle(3)} />
      </Box>
    </Box>
  );
}

// ── Tray component ────────────────────────────────────────────────────────────

/**
 * Tray — reactive icon row. Returns an inert reactive spec.
 * 0 DOM ops — all state changes via BoxController.
 */
export function Tray() {
  const containerStyle = trayRecipe();
  const [icons, setIcons] = createSignal<TrayIconSpec[]>(trayIcons());
  // bootstrapping: suppress enter transitions on the container and its children
  // (v1 cb-taskbar.css:230-236 suppresses both container + descendants).
  const [bootstrapping, setBootstrapping] = createSignal(true);

  // Map of id → BoxController for enter/leave animation, plus the previous
  // key set to detect departures (mirrors the task strip's leaving-slot walk).
  const controllers = new Map<string, BoxController>();
  let prevKeys = new Set<string>();

  function onControllerReady(ctrl: BoxController, id: string): void {
    const isNew = !controllers.has(id);
    controllers.set(id, ctrl);
    // Enter slide-in for icons added after bootstrap (v1: .entering rAF clear).
    if (isNew && !bootstrapping()) {
      ctrl.setAttribute("data-state", "entering");
      timeout(16, () => { ctrl.setAttribute("data-state", null); });
    }
  }

  function refresh(): void {
    const fresh = trayIcons();
    const nextKeys = new Set(fresh.map((i) => i.id));
    // Stamp leave animation on departing icons; the empty-state collapse driven
    // by the signal below still keys off the live registry count (v1 parity).
    if (!bootstrapping()) {
      for (const key of prevKeys) {
        if (!nextKeys.has(key)) {
          const ctrl = controllers.get(key);
          if (ctrl) ctrl.setAttribute("data-state", "leaving");
          const captured = key;
          timeout(200, () => { controllers.delete(captured); });
        }
      }
    }
    prevKeys = nextKeys;
    setIcons(fresh);
  }

  // Permanent subscription.
  onTrayChange(() => refresh());

  // Clear bootstrapping after double-rAF equivalent.
  timeout(BOOTSTRAP_MS, () => setBootstrapping(false));

  return (
    <Box
      style={{
        ...containerStyle,
        // Suppress transitions on the container itself during bootstrap.
        ...(bootstrapping() ? { transition: "none" } : {}),
      }}
      data-tray=""
      controllerRef={(ctrl: BoxController) => {
        createEffect(() => {
          applyEmptyState(ctrl, icons().length === 0);
        });
        // Once bootstrap clears, restore the transition by unsetting the inline style.
        createEffect(() => {
          if (!bootstrapping()) ctrl.setStyle("transition", "");
        });
      }}
    >
      {() =>
        icons().map((spec) => (
          <TrayIcon spec={spec} bootstrapping={bootstrapping} onControllerReady={onControllerReady} />
        ))
      }
    </Box>
  );
}
