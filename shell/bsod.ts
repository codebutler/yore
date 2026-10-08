import { desktopEnvironment } from "../sdk/system/environment/internal/ui-environment.ts";
// Blue Screen of Death for uncaught exceptions. First fault wins; ESC reloads.

import { Box, Surface, Text } from "../sdk/gui/toolkit.ts";
import { writeClipboardText } from "../sdk/platform/clipboard.ts";
import { setDevHook } from "../sdk/platform/dev-hooks.ts";
import { hasSelectedText } from "../sdk/platform/input.ts";
import {
  onBrowserFault,
  onUnhandledError,
  pageOrigin,
  reloadPage,
} from "../sdk/platform/lifecycle.ts";
import { widgetKernel } from "../sdk/gui/internal/widget-kernel-access.ts";

let shown = false;
let activeSurface: Surface | null = null;

function fileLine(filename: string, line: number, column: number): string {
  if (!filename) return "";
  const short = filename.replace(pageOrigin() + "/", "");
  const position = line ? `:${line}${column ? ":" + column : ""}` : "";
  return short + position;
}

function format(error: Error, source: string) {
  const name = error.name || "Error";
  const message = error.message || String(error ?? "Unknown error");
  const stack = error.stack || "";
  const cleanStack = stack.startsWith(name) ? stack.split("\n").slice(1).join("\n") : stack;
  return { name, message, stack: cleanStack, source };
}

function showBlueScreen({
  name,
  message,
  stack,
  source,
}: {
  name: string;
  message: string;
  stack: string;
  source: string;
}): void {
  if (shown) return;
  shown = true;

  const stopLines = [`*** ${message}`];
  if (source) stopLines.push(`*** ${source}`);
  const fullText = [name.toUpperCase(), stopLines.join("\n"), stack].filter(Boolean).join("\n\n");
  const prompt = new Text("Press ESC to continue _");
  let promptResetTimer: ReturnType<typeof setTimeout> | null = null;
  const copy = async (): Promise<void> => {
    if (hasSelectedText() || !(await writeClipboardText(fullText))) return;
    prompt.text("Copied to clipboard _");
    if (promptResetTimer) clearTimeout(promptResetTimer);
    promptResetTimer = setTimeout(() => prompt.text("Press ESC to continue _"), 1200);
  };

  const inner = new Box()
    .child(new Box().text("Yore"))
    .child(
      new Text(
        "A problem has been detected and the desktop has been shut down to " +
          "prevent damage to your computer.",
      ),
    )
    .child(new Text(name.toUpperCase()).onClick(copy))
    .child(new Text(stopLines.join("\n")).onClick(copy));
  if (stack) {
    inner.child(new Text(stack).style("codeBlock").uiFont().onClick(copy));
  }
  inner.child(prompt);

  const surface = widgetKernel(
    new Surface({ shadow: false }).controlId("bsod").tabIndex(-1).child(inner),
  )
    .onKeyEvent((event) => {
      if (event.kind !== "down" || event.key !== "Escape") return;
      if (promptResetTimer) clearTimeout(promptResetTimer);
      activeSurface?.close();
      activeSurface = null;
      shown = false;
      reloadPage();
      return { type: "consume" };
    })
    .open(desktopEnvironment());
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
  const kind = String(refusal.issue?.widget?.kind ?? "widget");
  const required = String(refusal.issue?.required ?? "an unsupported capability");
  console.warn("[renderer] a window was refused:", refusal.message);
  if (capabilityNotices.has(required)) return true;
  capabilityNotices.add(required);
  void import("../sdk/system/dialog.ts")
    .then(({ alertDialog }) =>
      alertDialog(
        `This program uses a ${kind} widget, which the Skia renderer cannot draw ` +
          `yet (it needs ${required}). Its window was not shown.`,
        { title: "Can't show this window", parent: null },
      ),
    )
    .finally(() => capabilityNotices.delete(required));
  return true;
}

onBrowserFault((fault) => {
  if (!fault.error && fault.message.includes("ResizeObserver loop")) return;
  if (reportCapabilityGap(fault.error)) return;
  try {
    const at = fileLine(fault.filename, fault.line, fault.column);
    const source = fault.rethrownAt ? `${at} (worker; rethrown at ${fault.rethrownAt})` : at;
    if (fault.error) {
      showBlueScreen(format(fault.error, source));
    } else {
      // No Error object crossed over (a worker fault, a cross-origin script):
      // a stack synthesized here would only point at this handler.
      showBlueScreen({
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

onUnhandledError((error) => {
  if (reportCapabilityGap(error)) return;
  try {
    showBlueScreen(format(error, "unhandled promise rejection"));
  } catch {
    // Never let the screen-of-death itself trigger another fault.
  }
});

setDevHook("__bsod", (message = "Manually triggered BSOD") => {
  showBlueScreen(format(new Error(message), "console.__bsod()"));
});
