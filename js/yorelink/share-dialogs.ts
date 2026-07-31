// Shared "collab info" dialog for collaborative apps (Text, Paint, …).
//
// A small square utility window, toggled from the yore-share-status chip in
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

import { mountWindow } from "../app-mount.ts";
import { showWindowGroup, hideWindowGroup, TOPIC_BEFORE_CLOSE } from "../window-actions.ts";
import { on as busOn } from "../bus.ts";
import { copyText } from "../clipboard.ts";
import { importCss } from "../css-import.ts";
// Adopted into the dialog's shadow root (it's an isolated yore-window now).
const styleSheet = importCss(import.meta.url, "../../css/yore-shareinfo.css");

// A collab session participant, as reported by y-session's onStatusChange
// (js/yorelink/y-session.ts's `participants()`).
interface Participant {
  name: string;
  role: string;
  isSelf: boolean;
}

/**
 * @param {{ app: string, role: 'host'|'peer', link: string, parentWin?: unknown, onStop?: () => void }} opts
 */
interface ShareInfoWin {
  setKeyHandler?: (fn: (e: { key: string }) => boolean) => void;
  remove: () => void;
}

export function makeShareInfo({
  app,
  role,
  link,
  parentWin,
  onStop,
}: {
  app: string;
  role: "host" | "peer";
  link: string;
  // Opaque document-window handle (a `yore-window`/toolkit window instance
  // from the calling app) — only ever reference-compared against the value
  // TOPIC_BEFORE_CLOSE fires with, never called upon here.
  parentWin?: unknown;
  onStop?: () => void;
}) {
  let win: ShareInfoWin | null = null;
  let listEl: HTMLElement | null = null;
  let headingEl: HTMLElement | null = null;
  let shown = false;
  let opening = false;
  let participants: Participant[] = [];
  let state = role === "host" ? "connected" : "connecting";
  let hostName = "";
  let parentUnsub: (() => void) | null = null; // child-of-parentWin: tear down when it closes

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
    const badge = (text: string) => {
      const b = document.createElement("span");
      b.className = "yore-shareinfo-badge";
      b.textContent = text;
      return b;
    };
    const frag = document.createDocumentFragment();
    for (const p of participants) {
      const li = document.createElement("li");
      li.className = "yore-shareinfo-person";
      const name = document.createElement("span");
      name.className = "yore-shareinfo-name";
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
    root.className = "yore-shareinfo";

    headingEl = document.createElement("div");
    headingEl.className = "yore-shareinfo-heading";

    listEl = document.createElement("ul");
    listEl.className = "yore-shareinfo-list";

    const actions = document.createElement("div");
    actions.className = "yore-shareinfo-actions";
    const copyBtn = document.createElement("button");
    copyBtn.textContent = "Copy link";
    const stopBtn = document.createElement("button");
    stopBtn.className = "yore-shareinfo-stop";
    stopBtn.textContent = role === "host" ? "Stop collab" : "Leave";
    actions.append(copyBtn, stopBtn);

    root.append(headingEl, listEl, actions);
    renderHeading();
    renderList();

    win = await mountWindow({
      app,
      title: "YoreLink",
      utility: true,
      noMinimize: true,
      noMaximize: true,
      noResize: true,
      noTaskButton: true,
      isolated: true,
      styles: [styleSheet],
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
      parentUnsub = busOn(TOPIC_BEFORE_CLOSE, (w: unknown) => {
        if (w === parentWin) destroy();
      });
    let copiedTimer: number | null = null;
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
    win?.setKeyHandler?.((e: { key: string }) => {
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
    update(s: { participants?: Participant[]; state?: string; hostName?: string } = {}) {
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
