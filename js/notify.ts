// notify.js — minimal transient desktop notifications (toasts). pc had no
// notification surface; this is the small shared helper. Used by Linux's
// /Ctl/notify bridge (`echo hi > /mnt/yore/Ctl/notify`) and available to any app.
//
// notify(text, { title?, timeout?, actions? }) → a themed toast appears
// bottom-right (above the taskbar), then fades after `timeout` ms (default
// 4500). Toasts stack; click one to dismiss it. Pass `actions: [{ label,
// onClick }]` for buttons (e.g. "Remove", "New deal") — clicking a button
// runs onClick then dismisses, without bubbling to the dismiss-on-click.
// Body-mounted floater (like menus/dialogs): it styles itself from the global
// theme tokens, no per-app sheet. This is the ONE notification surface — apps
// must not hand-roll their own toast DOM.
//
// notifyProgress(text, { title?, actions? }) → a STICKY toast with a live
// <progress> bar; returns { update({text?, value?, max?}), done(text?),
// dismiss() }. Used for the Linux tool-load indicator (#141) and Network
// connect: update() during work (a real bar, or omit value → indeterminate),
// done() to finish + auto-fade. Optional actions (e.g. Cancel) match notify().

let container: HTMLDivElement | null = null;

function ensureContainer() {
  if (container && container.isConnected) return container;
  container = document.createElement("div");
  container.className = "yore-notify-stack";
  container.style.cssText =
    "position:fixed;right:12px;bottom:44px;z-index:9000;display:flex;" +
    "flex-direction:column;gap:8px;align-items:flex-end;pointer-events:none;";
  document.body.appendChild(container);
  return container;
}

// Build the shared toast shell (used by notify + notifyProgress) and return its
// element, body line, and a dismiss fn. The toast is faded in immediately.
function buildToast(opts: { title?: string } = {}) {
  const host = ensureContainer();
  const el = document.createElement("div");
  el.className = "yore-notify";
  el.style.cssText =
    "min-width:180px;max-width:320px;padding:8px 12px;" +
    "background:var(--bg-window);color:rgb(var(--c-fg));" +
    "border:1px solid rgb(var(--c-fg) / 0.35);box-shadow:2px 2px 0 rgb(0 0 0 / 0.25);" +
    "font:14px/1.35 'VT323', monospace;pointer-events:auto;cursor:var(--cursor-pointer);" +
    "opacity:0;transform:translateY(6px);transition:opacity .15s, transform .15s;";

  if (opts.title) {
    const h = document.createElement("div");
    h.textContent = opts.title;
    h.style.cssText = "font-weight:bold;margin-bottom:2px;color:rgb(var(--c-accent));";
    el.appendChild(h);
  }
  const body = document.createElement("div");
  body.style.whiteSpace = "pre-wrap";
  el.appendChild(body);
  host.appendChild(el);

  let done = false;
  const dismiss = () => {
    if (done) return;
    done = true;
    el.style.opacity = "0";
    el.style.transform = "translateY(6px)";
    setTimeout(() => {
      el.remove();
      if (container && !container.children.length) {
        container.remove();
        container = null;
      }
    }, 200);
  };

  el.addEventListener("click", dismiss);
  requestAnimationFrame(() => {
    el.style.opacity = "1";
    el.style.transform = "translateY(0)";
  });
  return { el, body, dismiss };
}

/**
 * Show a transient notification toast.
 * @param {string} text
 * @param {{ title?: string, timeout?: number, actions?: Array<{ label: string, onClick?: () => void }> }} [opts]
 * @returns {() => void} a dismiss function
 */
export function notify(
  text: string,
  opts: {
    title?: string;
    timeout?: number;
    actions?: Array<{ label: string; onClick?: () => void }>;
  } = {},
): () => void {
  const timeout = opts.timeout ?? 4500;
  const { el, body, dismiss } = buildToast(opts);
  body.textContent = text;
  if (opts.actions?.length) {
    const row = document.createElement("div");
    row.style.cssText = "display:flex;gap:6px;justify-content:flex-end;margin-top:8px;";
    for (const action of opts.actions) {
      const btn = document.createElement("button");
      btn.textContent = action.label;
      btn.style.cssText =
        "font:inherit;padding:2px 10px;cursor:var(--cursor-pointer);" +
        "color:rgb(var(--c-fg));background:var(--bg-button);" +
        "border:1px solid rgb(var(--c-fg) / 0.35);";
      btn.addEventListener("click", (e) => {
        e.stopPropagation(); // don't trigger the toast's dismiss-on-click
        action.onClick?.();
        dismiss();
      });
      row.appendChild(btn);
    }
    el.appendChild(row);
  }
  if (timeout > 0) setTimeout(dismiss, timeout);
  return dismiss;
}

/**
 * Show a sticky toast with a live <progress> bar (e.g. a download).
 * @param {string} text
 * @param {{ title?: string, actions?: Array<{ label: string, onClick?: () => void }> }} [opts]
 * @returns {{ update: (p?: { text?: string, value?: number, max?: number }) => void, done: (text?: string) => void, dismiss: () => void }}
 *   update: set the label and/or bar (omit value/max → indeterminate animated bar);
 *   done: set a final label, drop the bar, and auto-fade after ~2s.
 */
export function notifyProgress(
  text: string,
  opts: {
    title?: string;
    actions?: Array<{ label: string; onClick?: () => void }>;
  } = {},
): {
  update: (p?: { text?: string; value?: number; max?: number }) => void;
  done: (text?: string) => void;
  dismiss: () => void;
} {
  const { el, body, dismiss } = buildToast(opts);
  body.textContent = text;
  const bar = document.createElement("progress");
  bar.style.cssText = "width:100%;margin-top:6px;display:block;height:12px;";
  el.appendChild(bar);
  if (opts.actions?.length) {
    const row = document.createElement("div");
    row.style.cssText = "display:flex;gap:6px;justify-content:flex-end;margin-top:8px;";
    for (const action of opts.actions) {
      const btn = document.createElement("button");
      btn.textContent = action.label;
      btn.style.cssText =
        "font:inherit;padding:2px 10px;cursor:var(--cursor-pointer);" +
        "color:rgb(var(--c-fg));background:var(--bg-button);" +
        "border:1px solid rgb(var(--c-fg) / 0.35);";
      btn.addEventListener("click", (e) => {
        e.stopPropagation();
        action.onClick?.();
        dismiss();
      });
      row.appendChild(btn);
    }
    el.appendChild(row);
  }
  return {
    update(p = {}) {
      if (p.text != null) body.textContent = p.text;
      if (p.value == null || !p.max)
        bar.removeAttribute("value"); // indeterminate
      else {
        bar.max = p.max;
        bar.value = p.value;
      }
    },
    done(finalText) {
      if (finalText != null) body.textContent = finalText;
      bar.remove();
      // Drop action buttons (e.g. Cancel) once the work finished.
      el.querySelectorAll("button").forEach((b) => b.remove());
      setTimeout(dismiss, 2000);
    },
    dismiss,
  };
}
