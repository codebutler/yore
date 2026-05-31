// Blue Screen of Death for uncaught exceptions. Hooks the global `error`
// and `unhandledrejection` events. First fault wins — subsequent faults are
// swallowed so a recursive blow-up doesn't strobe the screen. Dismiss with
// ESC; dismissal reloads the page (classic NT behavior). Other keys and
// mouse clicks don't dismiss so the stack trace stays selectable for copying.
//
// The screen is intentionally outside the theme — solid NT blue regardless
// of light/dark mode. Sits above everything (saver + lock included) at a
// dedicated z-index so it's visible even mid-screensaver.

import { injectGlobalCss } from "./lib/pc-ui-dom/inject-global.js";

// BSOD chrome — NT-blue panel, monospaced text, top-of-everything. Injected
// at module load (bsod.js is imported first in main.js) so the styles are
// present when a fault fires during bootstrap. Selectors unchanged from the
// former css/bsod.css.
injectGlobalCss(`
#bsod {
  position: fixed;
  inset: 0;
  z-index: 2147483647;
  background: #0000AA;
  color: #FFFFFF;
  font-family: 'Share Tech Mono', 'VT323', monospace;
  font-size: 18px;
  line-height: 1.3;
  letter-spacing: 0.02em;
  padding: 6vh 8vw;
  overflow: auto;
  display: flex;
  flex-direction: column;
  justify-content: safe center;
  outline: none;
  cursor: var(--cursor-text);
  /* Disable any inherited text-shadow/scanline filters from base.css */
  text-shadow: none;
  -webkit-font-smoothing: none;
  font-smooth: never;
  /* Force LTR + standard rendering even if the host doc had filters */
  filter: none;
}

/* base.css applies \`* { user-select: none }\` to every descendant, which
   beats a single-selector rule on #bsod. Force selection back on for the
   whole subtree so users can copy the stack trace. */
#bsod, #bsod * {
  -webkit-user-select: text;
  user-select: text;
}

#bsod .bsod-inner {
  max-width: 920px;
  margin: 0 auto;
}

#bsod .bsod-header {
  background: #FFFFFF;
  color: #0000AA;
  padding: 0 10px;
  width: max-content;
  margin: 0 auto 1.4em;
  font-weight: bold;
}

#bsod p {
  margin: 0 0 1em;
  white-space: pre-wrap;
}

#bsod .bsod-stop {
  /* Slightly emphasized — matches the all-caps STOP block in the original. */
  margin: 1.2em 0;
}

#bsod .bsod-steps {
  margin: 0 0 1.4em;
}

#bsod .bsod-stack {
  margin: 0.6em 0 1.4em;
  padding: 0;
  font: inherit;
  color: #FFFFFF;
  white-space: pre;
  overflow-x: auto;
  opacity: 0.9;
}

#bsod .bsod-prompt {
  margin-top: 1.6em;
  /* Blinking trailing cursor. */
  animation: bsod-blink 1.1s steps(2, end) infinite;
}

#bsod .bsod-copy {
  cursor: var(--cursor-pointer);
}

@keyframes bsod-blink {
  0%, 60%   { opacity: 1; }
  61%, 100% { opacity: 0.55; }
}
`);

let shown = false;

function fileLine(filename, lineno, colno) {
  if (!filename) return "";
  const short = filename.replace(location.origin + "/", "");
  const pos = lineno ? `:${lineno}${colno ? ":" + colno : ""}` : "";
  return short + pos;
}

function format(err, source) {
  const name = err?.name || "Error";
  const message = err?.message || String(err ?? "Unknown error");
  const stack = err?.stack || "";
  // Strip "ErrorName: message" prefix the engine prepends to .stack so we
  // don't repeat it under the headline.
  const cleanStack = stack.startsWith(name) ? stack.split("\n").slice(1).join("\n") : stack;
  return { name, message, stack: cleanStack, source };
}

function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text != null) node.textContent = text;
  return node;
}

function bsod({ name, message, stack, source }) {
  if (shown) return;
  shown = true;

  const root = el("div");
  root.id = "bsod";
  root.tabIndex = -1;

  const inner = el("div", "bsod-inner");
  inner.appendChild(el("div", "bsod-header", "PC"));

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
  const copyables = [nameEl, stopEl, stackEl].filter(Boolean);
  let promptResetTimer = null;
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

  root.addEventListener("keydown", (e) => {
    if (e.key !== "Escape") return;
    root.remove();
    shown = false;
    location.reload();
  });
}

window.addEventListener("error", (e) => {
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
window.__bsod = (msg = "Manually triggered BSOD") => {
  bsod(format(new Error(msg), "console.__bsod()"));
};
