// notify.js — minimal transient desktop notifications (toasts). pc had no
// notification surface; this is the small shared helper. Used by Linux's
// /Ctl/notify bridge (`echo hi > /mnt/pc/Ctl/notify`) and available to any app.
//
// notify(text, { title?, timeout? }) → a themed toast appears bottom-right
// (above the taskbar), then fades after `timeout` ms (default 4500). Toasts
// stack; click one to dismiss it. Body-mounted floater (like menus/dialogs):
// it styles itself from the global theme tokens, no per-app sheet.
//
// notifyProgress(text, { title? }) → a STICKY toast with a live <progress> bar;
// returns { update({text?, value?, max?}), done(text?), dismiss() }. Used for
// the Linux tool-load indicator (#141): update() during the download (a real
// bar) / compile tail (omit value → indeterminate), done() to finish + auto-fade.

let container = null;

function ensureContainer() {
  if (container && container.isConnected) return container;
  container = document.createElement("div");
  container.className = "cb-notify-stack";
  container.style.cssText =
    "position:fixed;right:12px;bottom:44px;z-index:9000;display:flex;" +
    "flex-direction:column;gap:8px;align-items:flex-end;pointer-events:none;";
  document.body.appendChild(container);
  return container;
}

// Build the shared toast shell (used by notify + notifyProgress) and return its
// element, body line, and a dismiss fn. The toast is faded in immediately.
function buildToast(opts = {}) {
  const host = ensureContainer();
  const el = document.createElement("div");
  el.className = "cb-notify";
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
 * @param {{ title?: string, timeout?: number }} [opts]
 * @returns {() => void} a dismiss function
 */
export function notify(text, opts = {}) {
  const timeout = opts.timeout ?? 4500;
  const { body, dismiss } = buildToast(opts);
  body.textContent = text;
  if (timeout > 0) setTimeout(dismiss, timeout);
  return dismiss;
}

/**
 * Show a sticky toast with a live <progress> bar (e.g. a download).
 * @param {string} text
 * @param {{ title?: string }} [opts]
 * @returns {{ update: (p?: { text?: string, value?: number, max?: number }) => void, done: (text?: string) => void, dismiss: () => void }}
 *   update: set the label and/or bar (omit value/max → indeterminate animated bar);
 *   done: set a final label, drop the bar, and auto-fade after ~2s.
 */
export function notifyProgress(text, opts = {}) {
  const { el, body, dismiss } = buildToast(opts);
  body.textContent = text;
  const bar = document.createElement("progress");
  bar.style.cssText = "width:100%;margin-top:6px;display:block;height:12px;";
  el.appendChild(bar);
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
      setTimeout(dismiss, 2000);
    },
    dismiss,
  };
}
