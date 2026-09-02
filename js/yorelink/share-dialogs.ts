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
import { RBox as Box } from "../../sdk/gui/widgets/box.ts";
import { RButton as Button } from "../../sdk/gui/widgets/button.ts";
import { RLabel as Label } from "../../sdk/gui/widgets/label.ts";
import { RSpan as Span } from "../../sdk/gui/widgets/span.ts";
import { rAccent, rButton, rForeground, rInput, rWarning } from "../../sdk/gui/widgets/widget.ts";
import type { WindowHandle } from "../../sdk/platform/window.ts";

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
  let win: WindowHandle | null = null;
  let listEl: Box | null = null;
  let headingEl: Box | null = null;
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
    const heading = new Label().text(text).size(13).lineHeight(1.3);
    if (role !== "host" && state === "connecting") {
      heading.color(rForeground(0.5)).italic();
    } else if (role !== "host" && state === "disconnected") {
      heading.color(rWarning());
    } else {
      heading.color(rForeground(0.7));
    }
    headingEl.clearChildren().child(heading);
  }

  function renderList() {
    if (!listEl) return;
    const badge = (text: string) =>
      new Span(text).flexNone().size(11).color(rAccent()).border(rAccent(0.5)).padX(4);
    listEl.replaceChildren(
      participants.map((p) => {
        const row = new Box()
          .flexRow()
          .gap(6)
          .padY(2)
          .padX(4)
          .child(new Span(p.name).growAuto().nowrap().ellipsis());
        if (p.role === "host") row.child(badge("host"));
        if (p.isSelf) row.child(badge("you"));
        return row;
      }),
    );
  }

  async function mount() {
    headingEl = new Box();
    listEl = new Box().m(0).p(4).growAuto().scrollY().border(rForeground(0.3)).bg(rInput());
    const copyBtn = new Button("Copy link")
      .size(13)
      .padY(2)
      .padX(12)
      .bg(rButton())
      .border(rForeground(0.3))
      .color(rForeground(0.9))
      .hover((button) => button.bg(rAccent(0.1)));
    const stopBtn = new Button(role === "host" ? "Stop collab" : "Leave")
      .size(13)
      .padY(2)
      .padX(12)
      .bg(rButton())
      .border(rForeground(0.3))
      .color(rForeground(0.9))
      .hover((button) => button.bg(rAccent(0.1)));
    const actions = new Box().flexRow().justify("between").gap(8).children([copyBtn, stopBtn]);
    const root = new Box()
      .flexCol()
      .gap(8)
      .padY(10)
      .padX(12)
      .h("100%")
      .boxBorder()
      .children([headingEl, listEl, actions]);
    renderHeading();
    renderList();

    const mounted = await mountWindow({
      app,
      title: "YoreLink",
      utility: true,
      noMinimize: true,
      noMaximize: true,
      noResize: true,
      noTaskButton: true,
      isolated: true,
      width: 260,
      height: 260,
      body: root,
      // The × hides (like toggling the chip), it doesn't end the session —
      // reopen from the statusbar. Real teardown happens in close().
      onClose: () => hide(),
    });
    win = mounted;
    shown = true;
    // Parent/child: the dialog dies with its document window.
    if (parentWin)
      parentUnsub = busOn(TOPIC_BEFORE_CLOSE, (w: unknown) => {
        if (w === parentWin) destroy();
      });
    let copiedTimer: number | null = null;
    copyBtn.onClick(() => {
      copyText(link);
      copyBtn.text("Copied!");
      if (copiedTimer) clearTimeout(copiedTimer);
      copiedTimer = setTimeout(() => {
        copyBtn.text("Copy link");
        copiedTimer = null;
      }, 1200);
    });
    stopBtn.onClick(() => {
      hide();
      try {
        onStop?.();
      } catch (e) {
        console.error("[share-info] onStop threw:", e);
      }
    });
    mounted.setKeyHandler((e) => {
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
