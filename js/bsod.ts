// Blue Screen of Death for uncaught exceptions. Hooks the global `error`
// and `unhandledrejection` events. First fault wins — subsequent faults are
// swallowed so a recursive blow-up doesn't strobe the screen. Dismiss with
// ESC; dismissal reloads the page (classic NT behavior). Other keys and
// mouse clicks don't dismiss so the stack trace stays selectable for copying.
//
// The screen is intentionally outside the theme — solid NT blue regardless
// of light/dark mode. Sits above everything (saver + lock included) at a
// dedicated z-index so it's visible even mid-screensaver.

import { setDevHook } from "../sdk/platform/dev-hooks.ts";

let shown = false;

function fileLine(filename: string, lineno: number, colno: number) {
  if (!filename) return "";
  const short = filename.replace(location.origin + "/", "");
  const pos = lineno ? `:${lineno}${colno ? ":" + colno : ""}` : "";
  return short + pos;
}

function format(err: Error, source: string) {
  const name = err?.name || "Error";
  const message = err?.message || String(err ?? "Unknown error");
  const stack = err?.stack || "";
  // Strip "ErrorName: message" prefix the engine prepends to .stack so we
  // don't repeat it under the headline.
  const cleanStack = stack.startsWith(name) ? stack.split("\n").slice(1).join("\n") : stack;
  return { name, message, stack: cleanStack, source };
}

function el(tag: string, className?: string | null, text?: string | null) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text != null) node.textContent = text;
  return node;
}

function bsod({
  name,
  message,
  stack,
  source,
}: {
  name: string;
  message: string;
  stack: string;
  source: string;
}) {
  if (shown) return;
  shown = true;

  const root = el("div");
  root.id = "bsod";
  root.tabIndex = -1;

  const inner = el("div", "bsod-inner");
  inner.appendChild(el("div", "bsod-header", "Yore"));

  inner.appendChild(
    el(
      "p",
      null,
      "A problem has been detected and the desktop has been shut down to " +
        "prevent damage to your computer.",
    ),
  );

  const nameEl = el("p", "bsod-stop bsod-copy", name.toUpperCase());
  inner.appendChild(nameEl);

  const stopLines = [`*** ${message}`];
  if (source) stopLines.push(`*** ${source}`);
  const stopEl = el("p", "bsod-stop bsod-copy", stopLines.join("\n"));
  inner.appendChild(stopEl);

  const stackEl = stack ? el("pre", "bsod-stack bsod-copy", stack) : null;
  if (stackEl) inner.appendChild(stackEl);

  const promptEl = el("p", "bsod-prompt", "Press ESC to continue _");
  inner.appendChild(promptEl);

  const fullText = [name.toUpperCase(), stopLines.join("\n"), stack].filter(Boolean).join("\n\n");
  const copyables = [nameEl, stopEl, stackEl].filter((n): n is HTMLElement => Boolean(n));
  let promptResetTimer: ReturnType<typeof setTimeout> | undefined;
  for (const target of copyables) {
    target.addEventListener("click", async () => {
      if (window.getSelection()?.toString()) return;
      try {
        await navigator.clipboard.writeText(fullText);
      } catch {
        return;
      }
      const original = promptEl.textContent;
      promptEl.textContent = "Copied to clipboard _";
      clearTimeout(promptResetTimer);
      promptResetTimer = setTimeout(() => {
        promptEl.textContent = original;
      }, 1200);
    });
  }

  root.appendChild(inner);
  document.body.appendChild(root);
  root.focus();

  root.addEventListener("keydown", (e: { key: string }) => {
    if (e.key !== "Escape") return;
    root.remove();
    shown = false;
    location.reload();
  });
}

window.addEventListener("error", (e) => {
  // "ResizeObserver loop completed with undelivered notifications" is a benign
  // browser notice (not an error — `e.error` is null), fired when a RO callback
  // resizes its own observed element so not all notifications land in one frame;
  // the browser silently defers the rest to the next frame and recovers. It is
  // NOT a fault, so it must never trigger the screen of death — CodeMirror
  // measuring itself inside a freshly-sized SplitView pane (Text/Weave) trips it.
  if (!e.error && typeof e.message === "string" && e.message.includes("ResizeObserver loop")) {
    return;
  }
  try {
    bsod(
      format(
        e.error || new Error(e.message || "Script error"),
        fileLine(e.filename, e.lineno, e.colno),
      ),
    );
  } catch {
    /* never let the screen-of-death itself blow up */
  }
});

window.addEventListener("unhandledrejection", (e) => {
  try {
    const r = e.reason;
    const err = r instanceof Error ? r : new Error(String(r ?? "Unhandled rejection"));
    bsod(format(err, "unhandled promise rejection"));
  } catch {
    /* ditto */
  }
});

// Manual trigger for testing. From DevTools: __bsod() or __bsod('boom').
setDevHook("__bsod", (msg = "Manually triggered BSOD") => {
  bsod(format(new Error(msg), "console.__bsod()"));
});
