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

import { destroyWindowGroup, showWindowGroup, hideWindowGroup } from "../../system/windows.ts";
import { mountToolkitWindow, onAppWindowClose } from "../../system/windows/toolkit-app.ts";
import { copyText } from "../../system/clipboard.ts";
import {
  Box,
  Button,
  accentColor as accent,
  buttonColor as bgButton,
  foregroundColor as fg,
  inputColor as input,
  warningColor as warning,
  type Window,
  Style,
  Text,
} from "../../gui/toolkit.ts";
import type { LinkParticipant } from "./internal/session-link.ts";

const UNPROVEN_TIP = "Their computer did not prove that this name and key are theirs.";

/** One session's collab info window: open, toggle, hide, update, close. */
export interface ShareInfo {
  open(): Promise<void>;
  toggle(): Promise<void>;
  hide(): void;
  update(s?: {
    participants?: readonly LinkParticipant[];
    state?: string;
    hostName?: string;
    hostProblem?: string;
  }): void;
  close(): void;
  readonly isOpen: boolean;
}

/**
 * @param {{ app: string, role: 'host'|'peer', link: string, parentWin?: Window, onStop?: () => void }} opts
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
  // Semantic document-window identity from the calling app. The shared
  // lifecycle helper translates the app's close event to this identity.
  parentWin?: Window;
  onStop?: () => void;
}): ShareInfo {
  let win: Window | null = null;
  let listEl: Box | null = null;
  let headingEl: Box | null = null;
  let shown = false;
  let opening = false;
  let participants: readonly LinkParticipant[] = [];
  let state = role === "host" ? "connected" : "connecting";
  let hostName = "";
  let hostProblem = "";
  let parentUnsub: (() => void) | null = null; // child-of-parentWin: tear down when it closes

  // The heading reflects live connection state (so it changes when the
  // host drops), not a fixed string.
  function renderHeading() {
    if (!headingEl) return;
    let text;
    if (role === "host") text = "Anyone with the link can join while you’re collaborating.";
    else if (state === "connecting") text = "Connecting to the host…";
    else if (state === "disconnected") text = hostProblem || "Disconnected — the host left.";
    else text = hostName ? `Hosted by ${hostName} ✓` : "Connected.";
    const heading = new Text().text(text).size(13).lineHeight(1.3);
    if (role !== "host" && state === "connecting") {
      heading.foreground(fg(0.5)).italic();
    } else if (role !== "host" && state === "disconnected") {
      heading.foreground(warning());
    } else {
      heading.foreground(fg(0.7));
    }
    headingEl.clearChildren().child(heading);
  }

  function renderList() {
    if (!listEl) return;
    const badge = (text: string) =>
      new Text(text)
        .style("inline")
        .flexNone()
        .size(11)
        .foreground(accent())
        .border(accent(0.5))
        .padX(4);
    listEl.replaceChildren(
      participants.map((p) => {
        const row = new Box()
          .flexRow()
          .gap(6)
          .padY(2)
          .padX(4)
          .child(new Text(p.name).style("inline").growAuto().nowrap().ellipsis());
        if (p.role === "host") row.child(badge("host"));
        if (p.isSelf) row.child(badge("you"));
        if (p.unproven)
          row.child(
            badge(p.unproven).foreground(warning()).border(warning(0.5)).tooltip(UNPROVEN_TIP),
          );
        return row;
      }),
    );
  }

  async function mount() {
    headingEl = new Box();
    listEl = new Box().m(0).p(4).growAuto().scrollY().border(fg(0.3)).background(input());
    const copyBtn = new Button("Copy link")
      .size(13)
      .minW(0)
      .padY(2)
      .padX(12)
      .background(bgButton())
      .border(fg(0.3))
      .foreground(fg(0.9))
      .hover(new Style().background(accent(0.1)));
    const stopBtn = new Button(role === "host" ? "Stop collab" : "Leave")
      .size(13)
      .minW(0)
      .padY(2)
      .padX(12)
      .background(bgButton())
      .border(fg(0.3))
      .foreground(fg(0.9))
      .hover(new Style().background(accent(0.1)));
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

    const mounted = await mountToolkitWindow(
      {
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
        // The × hides (like toggling the chip), it doesn't end the session —
        // reopen from the statusbar. Real teardown happens in close().
        onClose: () => {
          hide();
        },
      },
      (dialog) => {
        dialog.child(root);
        return null;
      },
    );
    win = mounted.win;
    shown = true;
    // Parent/child: the dialog dies with its document window.
    if (parentWin)
      parentUnsub = onAppWindowClose(app, (w) => {
        if (w === parentWin) destroy();
      });
    let copiedTimer: ReturnType<typeof setTimeout> | null = null;
    copyBtn.onClick(() => {
      const copied = copyText(link);
      copyBtn.text("Copied!");
      if (copiedTimer) clearTimeout(copiedTimer);
      copiedTimer = setTimeout(() => {
        copyBtn.text("Copy link");
        copiedTimer = null;
      }, 1200);
      return copied;
    });
    stopBtn.onClick(() => {
      hide();
      try {
        onStop?.();
      } catch (e) {
        console.error("[share-info] onStop threw:", e);
      }
    });
    win.onKey((e) => {
      if (e.key === "Escape") {
        hide();
        e.consume();
        return;
      }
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
        destroyWindowGroup(w);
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
      hostProblem = s.hostProblem ?? "";
      if (s.state) state = s.state;
      if (s.hostName !== undefined) hostName = s.hostName;
      renderHeading();
      renderList();
    },
    hide,
    close: destroy,
    get isOpen() {
      return shown;
    },
  };
}
