// notify.js — minimal transient desktop notifications (toasts). pc had no
// notification surface; this is the small shared helper. Used by Linux's
// /Ctl/notify bridge (`echo hi > /mnt/pc/Ctl/notify`) and available to any app.
//
// notify(text, { title?, timeout? }) → a themed toast appears bottom-right
// (above the taskbar), then fades after `timeout` ms (default 4500). Toasts
// stack; click one to dismiss it. Body-mounted floater (like menus/dialogs):
// it styles itself from the global theme tokens, no per-app sheet.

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

/**
 * Show a transient notification toast.
 * @param {string} text
 * @param {{ title?: string, timeout?: number }} [opts]
 * @returns {() => void} a dismiss function
 */
export function notify(text, opts = {}) {
  const timeout = opts.timeout ?? 4500;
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
  body.textContent = text;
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
  if (timeout > 0) setTimeout(dismiss, timeout);
  return dismiss;
}
