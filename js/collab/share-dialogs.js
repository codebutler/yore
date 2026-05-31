// Shared "collab info" dialog for collaborative apps (Text, Paint, …).
//
// A small square utility window, toggled from the cb-share-status chip in
// the statusbar. It shows who's connected, a Copy-link button (puts the
// portable web link on the clipboard — the raw link is never shown), and
// a Stop-collab / Leave button. One controller per collab session:
//
//   const info = makeShareInfo({ app: 'text', role: 'host', link, onStop });
//   info.open();                 // host auto-opens on Share
//   chip.addEventListener('click', () => info.toggle());
//   // on every status update:
//   info.update(participants);   // [{ name, role, isSelf }]
//   // when the session ends:
//   info.close();
//
// The window is mounted once and shown/hidden on toggle (no leak). Its ×
// button and Escape hide it — same as toggling the chip — so it can be
// reopened from the statusbar; only the session ending tears it down.

import { mountWindow } from "../app-mount.js";
import { showWindowGroup, hideWindowGroup, TOPIC_BEFORE_CLOSE } from "../window-actions.js";
import { on as busOn } from "../bus.js";
import { copyText } from "../clipboard.js";
import { injectGlobalCss } from "../lib/pc-ui-dom/inject-global.js";

// Share-info chrome — body of the share-info utility window (square window;
// the participant list fills the middle and is bordered; Copy-link + Stop/Leave
// sit at the bottom). The body lives in the dialog's shadow root, so this is
// adopted via a constructable sheet on mountWindow; we also inject globally for
// parity with the other dialog-body sheets. Selectors unchanged from the
// former css/cb-shareinfo.css.
const SHAREINFO_CSS = `
.cb-shareinfo {
  display: flex;
  flex-direction: column;
  gap: 8px;
  padding: 10px 12px;
  height: 100%;
  box-sizing: border-box;
}

.cb-shareinfo-heading {
  font-size: 13px;
  color: rgb(var(--c-fg) / 0.7);
  line-height: 1.3;
}
.cb-shareinfo-heading[data-state="connecting"] { color: rgb(var(--c-fg) / 0.5); font-style: italic; }
.cb-shareinfo-heading[data-state="disconnected"] { color: rgb(var(--c-warn)); }

.cb-shareinfo-list {
  list-style: none;
  margin: 0;
  padding: 4px;
  flex: 1 1 auto;
  overflow-y: auto;
  border: 1px solid rgb(var(--c-fg) / 0.3);
  background: var(--bg-input);
}

.cb-shareinfo-person {
  display: flex;
  align-items: center;
  gap: 6px;
  padding: 2px 4px;
}

.cb-shareinfo-name {
  flex: 1 1 auto;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.cb-shareinfo-badge {
  flex: 0 0 auto;
  font-size: 11px;
  color: rgb(var(--c-accent));
  border: 1px solid rgb(var(--c-accent) / 0.5);
  padding: 0 4px;
}

.cb-shareinfo-actions {
  display: flex;
  justify-content: space-between;
  gap: 8px;
}

.cb-shareinfo-actions button {
  font-family: 'VT323', monospace;
  font-size: 13px;
  padding: 2px 12px;
  background: var(--bg-button);
  border: 1px solid rgb(var(--c-fg) / 0.3);
  color: rgb(var(--c-fg) / 0.9);
  cursor: var(--cursor-pointer);
}

.cb-shareinfo-actions button:hover { background: rgb(var(--c-accent) / 0.1); }

.cb-shareinfo-stop { color: rgb(var(--c-warn)); }
`;

injectGlobalCss(SHAREINFO_CSS);

// Constructable copy for shadow-root adoption.
let _shareinfoShadowSheet = null;
function shareinfoShadowSheet() {
  if (_shareinfoShadowSheet) return _shareinfoShadowSheet;
  if (typeof CSSStyleSheet !== "function") return null;
  const sheet = new CSSStyleSheet();
  try {
    sheet.replaceSync(SHAREINFO_CSS);
  } catch {
    sheet.replace(SHAREINFO_CSS).catch(() => {});
  }
  _shareinfoShadowSheet = sheet;
  return _shareinfoShadowSheet;
}

/**
 * @param {{ app: string, role: 'host'|'peer', link: string, parentWin?: any, onStop?: () => void }} opts
 */
export function makeShareInfo({ app, role, link, parentWin, onStop }) {
  let win = null;
  let listEl = null;
  let headingEl = null;
  let shown = false;
  let opening = false;
  let participants = [];
  let state = role === "host" ? "connected" : "connecting";
  let hostName = "";
  let parentUnsub = null; // child-of-parentWin: tear down when it closes

  // The heading reflects live connection state (so it changes when the
  // host drops), not a fixed string.
  function renderHeading() {
    if (!headingEl) return;
    let text;
    if (role === "host") text = "Anyone with the link can join while you’re collaborating.";
    else if (state === "connecting") text = "Connecting to the host…";
    else if (state === "disconnected") text = "Disconnected — the host left.";
    else text = hostName ? `Hosted by ${hostName} ✓` : "Connected.";
    headingEl.textContent = text;
    headingEl.dataset.state = role === "host" ? "hosting" : state;
  }

  function renderList() {
    if (!listEl) return;
    const badge = (text) => {
      const b = document.createElement("span");
      b.className = "cb-shareinfo-badge";
      b.textContent = text;
      return b;
    };
    const frag = document.createDocumentFragment();
    for (const p of participants) {
      const li = document.createElement("li");
      li.className = "cb-shareinfo-person";
      const name = document.createElement("span");
      name.className = "cb-shareinfo-name";
      name.textContent = p.name;
      li.appendChild(name);
      if (p.role === "host") li.appendChild(badge("host"));
      if (p.isSelf) li.appendChild(badge("you"));
      frag.appendChild(li);
    }
    listEl.replaceChildren(frag);
  }

  async function mount() {
    const root = document.createElement("div");
    root.className = "cb-shareinfo";

    headingEl = document.createElement("div");
    headingEl.className = "cb-shareinfo-heading";

    listEl = document.createElement("ul");
    listEl.className = "cb-shareinfo-list";

    const actions = document.createElement("div");
    actions.className = "cb-shareinfo-actions";
    const copyBtn = document.createElement("button");
    copyBtn.textContent = "Copy link";
    const stopBtn = document.createElement("button");
    stopBtn.className = "cb-shareinfo-stop";
    stopBtn.textContent = role === "host" ? "Stop collab" : "Leave";
    actions.append(copyBtn, stopBtn);

    root.append(headingEl, listEl, actions);
    renderHeading();
    renderList();

    win = await mountWindow({
      app,
      title: "Collab",
      utility: true,
      noMinimize: true,
      noMaximize: true,
      noResize: true,
      noTaskButton: true,
      isolated: true,
      styles: shareinfoShadowSheet() ? [shareinfoShadowSheet()] : [],
      width: 260,
      height: 260,
      body: root,
      // The × hides (like toggling the chip), it doesn't end the session —
      // reopen from the statusbar. Real teardown happens in close().
      onClose: () => hide(),
    });
    shown = true;
    // Parent/child: the dialog dies with its document window.
    if (parentWin)
      parentUnsub = busOn(TOPIC_BEFORE_CLOSE, (w) => {
        if (w === parentWin) destroy();
      });
    let copiedTimer = null;
    copyBtn.addEventListener("click", () => {
      copyText(link);
      copyBtn.textContent = "Copied!";
      if (copiedTimer) clearTimeout(copiedTimer);
      copiedTimer = setTimeout(() => {
        copyBtn.textContent = "Copy link";
        copiedTimer = null;
      }, 1200);
    });
    stopBtn.addEventListener("click", () => {
      hide();
      try {
        onStop?.();
      } catch (e) {
        console.error("[share-info] onStop threw:", e);
      }
    });
    win.setKeyHandler?.((e) => {
      if (e.key === "Escape") {
        hide();
        return true;
      }
      return false;
    });
  }

  function hide() {
    if (win && shown) {
      hideWindowGroup(win);
      shown = false;
    }
  }

  async function open() {
    if (opening) return;
    if (!win) {
      opening = true;
      try {
        await mount();
      } finally {
        opening = false;
      }
      return;
    }
    if (!shown) {
      showWindowGroup(win);
      shown = true;
    }
  }

  // Definitive teardown — drop the parent subscription and remove the
  // window outright (bypassing the hide-only × handler) so dialogs don't
  // accumulate across sessions.
  function destroy() {
    if (parentUnsub) {
      parentUnsub();
      parentUnsub = null;
    }
    const w = win;
    win = null;
    listEl = null;
    headingEl = null;
    shown = false;
    if (w) {
      try {
        w.remove();
      } catch {}
    }
  }

  return {
    open,
    async toggle() {
      if (shown) hide();
      else await open();
    },
    update(s = {}) {
      participants = s.participants || [];
      if (s.state) state = s.state;
      if (s.hostName !== undefined) hostName = s.hostName;
      renderHeading();
      renderList();
    },
    close: destroy,
    get isOpen() {
      return shown;
    },
  };
}
