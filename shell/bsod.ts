// Blue Screen of Death for uncaught exceptions. First fault wins; ESC starts
// the desktop over. Every host installs it (shell/desktop-runtime.ts) with its
// own fault source: the browser's error events, the native process's
// uncaught exceptions and rejections.

import { desktopEnvironment } from "../sdk/system/environment/internal/ui-environment.ts";

import { Box, Color, Surface, Text } from "../sdk/gui/toolkit.ts";
import { followScreen } from "../sdk/platform/screens.ts";
import { Z_LAYERS } from "../sdk/platform/z-bands.ts";
import { writeClipboardText } from "../sdk/platform/clipboard.ts";
import { setDevHook } from "../sdk/platform/dev-hooks.ts";
import { hasSelectedText } from "../sdk/platform/input.ts";
import { pageOrigin, type BrowserFault, type Dispose } from "../sdk/platform/lifecycle.ts";
import { widgetKernel } from "../sdk/gui/internal/widget-kernel-access.ts";
import { systemLayer } from "../sdk/gui/internal/system-layer.ts";

/** Where a host's uncaught faults come from, and how it starts over. */
export interface FaultHost {
  /** Uncaught exceptions. */
  onFault(fn: (fault: BrowserFault) => void): Dispose;
  /** Promise rejections nobody handled. */
  onUnhandled(fn: (error: Error) => void): Dispose;
  /** Leave the crash screen: start the desktop over. */
  restart(this: void): void;
}

let shown = false;
let activeSurface: Surface | null = null;
let report: { name: string; message: string; source: string } | null = null;

/** What the crash screen is showing, or null while the desktop is up. Read by
 * diagnostics (the renderer parity harness) that must not screenshot it as if
 * it were the desktop. */
export function crashScreenReport(): { name: string; message: string; source: string } | null {
  return shown ? report : null;
}

const watchers = new Set<() => void>();

/** Hears of the crash screen just before it opens, to get out of its way: it
 *  needs the keys and the pointer to start the desktop over. */
export function onCrashScreen(coming: () => void): Dispose {
  watchers.add(coming);
  return () => {
    watchers.delete(coming);
  };
}

// NT's blue screen: solid #0000AA whatever the theme, white technical text.
const BSOD_BLUE = Color.hex("#0000AA");
const BSOD_WHITE = Color.hex("#FFFFFF");

function fileLine(filename: string, line: number, column: number): string {
  if (!filename) return "";
  const short = filename.replace(pageOrigin() + "/", "");
  const position = line ? `:${String(line)}${column ? ":" + String(column) : ""}` : "";
  return short + position;
}

function format(error: Error, source: string) {
  const name = error.name || "Error";
  const message = error.message || String(error);
  const stack = error.stack || "";
  const cleanStack = stack.startsWith(name) ? stack.split("\n").slice(1).join("\n") : stack;
  return { name, message, stack: cleanStack, source };
}

function showBlueScreen(
  restart: () => void,
  {
    name,
    message,
    stack,
    source,
  }: {
    name: string;
    message: string;
    stack: string;
    source: string;
  },
): void {
  if (shown) return;
  shown = true;
  report = { name, message, source };
  for (const coming of watchers) {
    try {
      coming();
    } catch (error) {
      console.error("[bsod]", error);
    }
  }

  const stopLines = [`*** ${message}`];
  if (source) stopLines.push(`*** ${source}`);
  const fullText = [name.toUpperCase(), stopLines.join("\n"), stack].filter(Boolean).join("\n\n");
  const prompt = new Text("Press ESC to continue _").mT(8).selectable();
  let promptResetTimer: ReturnType<typeof setTimeout> | null = null;
  const copy = async (): Promise<void> => {
    if (hasSelectedText() || !(await writeClipboardText(fullText))) return;
    prompt.text("Copied to clipboard _");
    if (promptResetTimer) clearTimeout(promptResetTimer);
    promptResetTimer = setTimeout(() => prompt.text("Press ESC to continue _"), 1200);
  };
  // The prompt dims once a beat, like a blinking cursor.
  let dim = false;
  const blink = setInterval(() => {
    dim = !dim;
    prompt.opacity(dim ? 0.55 : 1);
  }, 550);
  // Selection is per widget (the desktop's base face turns it off below
  // every root), so each piece of the report opts in.
  const paragraph = (text: string) => new Text(text).preWrap().mB(18).selectable();
  const copyable = (text: string) => paragraph(text).cursor("pointer").onClick(copy);

  const inner = new Box()
    .flexCol()
    .flexNone()
    .w("100%")
    .maxW(920)
    .alignSelf("center")
    .selectable()
    .child(
      new Text("Yore")
        .alignSelf("center")
        .background(BSOD_WHITE)
        .foreground(BSOD_BLUE)
        .weight("bold")
        .padX(10)
        .mB(25)
        .selectable(),
    )
    .child(
      paragraph(
        "A problem has been detected and the desktop has been shut down to " +
          "prevent damage to your computer.",
      ),
    )
    .child(copyable(name.toUpperCase()).mT(4))
    .child(copyable(stopLines.join("\n")).mT(4));
  if (stack) {
    inner.child(copyable(stack).opacity(0.9).mT(4));
  }
  inner.child(prompt);

  const surface = widgetKernel(
    systemLayer(new Surface({ shadow: false }), Z_LAYERS.crash)
      .controlId("bsod")
      .tabIndex(-1)
      .noOutline()
      .fixed()
      .inset(0)
      .background(BSOD_BLUE)
      .foreground(BSOD_WHITE)
      .technicalFont()
      .size(18)
      .lineHeight(1.3)
      .flexCol()
      .scrollY()
      .selectable()
      // Centred while it fits; a report taller than the screen starts at the
      // top (the spacers shrink to nothing) so its first lines stay reachable.
      .child(new Box().grow())
      .child(inner)
      .child(new Box().grow()),
  )
    .onKeyEvent((event) => {
      if (event.kind !== "down" || event.key !== "Escape") return;
      if (promptResetTimer) clearTimeout(promptResetTimer);
      clearInterval(blink);
      activeSurface?.close();
      activeSurface = null;
      shown = false;
      restart();
      return { type: "consume" };
    })
    .open(desktopEnvironment());
  surface.own(() => {
    clearInterval(blink);
  });
  // Every screen is blue; the report is on the primary one.
  surface.own(
    followScreen((_, { top, right, bottom, left }) => {
      surface
        .padT(top + 48)
        .padR(right + 64)
        .padB(bottom + 48)
        .padL(left + 64);
    }),
  );
  activeSurface = surface;
  surface.focus();
}

/** A renderer that cannot draw a widget refused one window; the desktop is
 * fine. Say which widget and what it needs instead of shutting down. Matched
 * by the rejection's stable code and issue, not its class, and one dialog per
 * missing capability is up at a time (a double launch refuses twice). */
const capabilityNotices = new Set<string>();
function reportCapabilityGap(error: unknown): boolean {
  const refusal = error as {
    code?: unknown;
    message?: unknown;
    issue?: { widget?: { kind?: unknown }; required?: unknown };
  } | null;
  if (refusal?.code !== "ERR_SKIA_CAPABILITY_UNSUPPORTED") return false;
  // Capability diagnostics accept legacy structured values and their original String formatting.
  // oxlint-disable-next-line typescript/no-base-to-string
  const kind = String(refusal.issue?.widget?.kind ?? "widget");
  // oxlint-disable-next-line typescript/no-base-to-string -- Same legacy diagnostic formatting as kind.
  const required = String(refusal.issue?.required ?? "an unsupported capability");
  console.warn("[renderer] a window was refused:", refusal.message);
  if (capabilityNotices.has(required)) return true;
  capabilityNotices.add(required);
  void import("../sdk/system/dialog.ts")
    .then(({ alertDialog }) =>
      alertDialog(`This window can’t be shown here: its ${kind} needs ${required}.`, {
        title: "Can’t Show Window",
        parent: null,
      }),
    )
    .finally(() => capabilityNotices.delete(required));
  return true;
}

/** Show the crash screen on the host's first uncaught fault. */
export function installCrashScreen(faults: FaultHost): Dispose {
  const offFault = faults.onFault((fault) => {
    if (!fault.error && fault.message.includes("ResizeObserver loop")) return;
    if (reportCapabilityGap(fault.error)) return;
    try {
      const at = fileLine(fault.filename, fault.line, fault.column);
      const source = fault.rethrownAt ? `${at} (worker; rethrown at ${fault.rethrownAt})` : at;
      if (fault.error) {
        showBlueScreen(faults.restart, format(fault.error, source));
      } else {
        // No Error object crossed over (a worker fault, a cross-origin script):
        // a stack synthesized here would only point at this handler.
        showBlueScreen(faults.restart, {
          name: "Error",
          message: fault.message || "Script error",
          stack: "",
          source,
        });
      }
    } catch {
      // Never let the screen-of-death itself trigger another fault.
    }
  });

  const offUnhandled = faults.onUnhandled((error) => {
    if (reportCapabilityGap(error)) return;
    try {
      showBlueScreen(faults.restart, format(error, "unhandled promise rejection"));
    } catch {
      // Never let the screen-of-death itself trigger another fault.
    }
  });

  setDevHook("__bsod", (message = "Manually triggered BSOD") => {
    showBlueScreen(faults.restart, format(new Error(message), "console.__bsod()"));
  });
  return () => {
    offFault();
    offUnhandled();
    activeSurface?.close();
    activeSurface = null;
    shown = false;
  };
}
