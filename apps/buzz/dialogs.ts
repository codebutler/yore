import { shownName } from "../../sdk/std/shown-name.ts";
import { mountedEnvironmentOf } from "../../sdk/gui/environment.ts";
// dialogs.ts — Buzz's small secondary windows on the toolkit: Preferences,
// Edit Away Message, Get Info, Chat Invitation, and Join a Chat. Each is mounted
// by index.ts in a utility window via mountToolkitWindow; this file builds the
// widget tree and owns the thin service calls (identity / presence / warnings /
// sounds) each dialog needs.

import type { Window } from "../../sdk/gui/toolkit.ts";
import {
  Box,
  Button,
  Checkbox,
  Image,
  Input,
  TextArea,
  accentColor as accent,
  foregroundColor as fg,
  Text,
} from "../../sdk/gui/toolkit.ts";
import { signal } from "../../sdk/std/signal.ts";
import { mountView, type ViewCx } from "../../sdk/gui/view.ts";
import { isMobile } from "../../sdk/system/environment.ts";
import { slugifyRoomName } from "../../sdk/net/chat.ts";

function sizeDialogRoot(root: Window, desktopWidth: number): Window {
  if (isMobile()) return root.wFull().minW(0).flexCol().scrollY();
  return root.w(desktopWidth).flexCol();
}

const dialogTitle = (t: string) =>
  new Text()
    .style("inline")
    .size(16)
    .letterSpacing(0.05)
    .foreground(fg(0.95))
    .padB(6)
    .borderBottom(accent(0.3))
    .text(t);

const fieldLabel = (t: string) =>
  new Text().style("inline").size(12).uppercase().letterSpacing(0.05).foreground(fg(0.55)).text(t);

// Some dialog notifications discard return values. Capture their owner once
// before a callback can close the window, including multi-step actions.
function dialogDispatch(window: Window) {
  const owner = mountedEnvironmentOf(window);
  return (run: () => unknown): unknown => {
    const completion = run();
    if (completion instanceof Promise) {
      const pending: Promise<unknown> = completion;
      if (owner) owner.retirement.own(pending);
      else
        void pending.then(undefined, (error: unknown) => {
          try {
            console.error("[buzz] dialog action failed:", error);
          } catch {
            /* diagnostic sink */
          }
        });
    }
    return completion;
  };
}

export interface PrefsSnapshot {
  screenName: string;
  profile: string;
  autoConnect: boolean;
  soundsEnabled: boolean;
  sendReadReceipts: boolean;
  shareActivity: boolean;
  shareMeetings: boolean;
  awayDuringMeetings: boolean;
}

export interface PrefsViewOpts {
  read: () => PrefsSnapshot;
  onSave: (next: PrefsSnapshot) => unknown;
  onClose: () => unknown;
}

export interface AwayViewOpts {
  read: () => string;
  onConfirm: (message: string) => unknown;
  onClose: () => unknown;
}

export interface GetinfoViewOpts {
  pubkey: string;
  screenName?: string;
  status?: string;
  profile?: string;
  iconSvg: Promise<string>;
  warningLevel: Promise<number>;
}

// ── Preferences ────────────────────────────────────────────────────────────
export function buildPrefsView(
  window: Window,
  opts: PrefsViewOpts,
): { root: Window; dispose(): void; refresh(): void } {
  const { handle: h, dispose } = mountView(window, (cx: ViewCx) => {
    void cx;
    const nameInput = new Input().wFull();
    const profileInput = new TextArea().wFull().rows(3).resize("vertical");
    const autoConnect = new Checkbox("Automatically connect when Buzz starts");
    const sounds = new Checkbox("Play sounds");
    const receipts = new Checkbox("Send read receipts");
    const activity = new Checkbox("Share what I'm listening to and playing");
    const meetings = new Checkbox(
      'Share my meetings ("In a meeting until 3:00") with everyone on YoreNet',
    );
    const awayDuringMeetings = new Checkbox("Set me Away during meetings");

    function refresh(): void {
      const state = opts.read();
      nameInput.value(state.screenName);
      profileInput.value(state.profile);
      autoConnect.checked(state.autoConnect);
      sounds.checked(state.soundsEnabled);
      receipts.checked(state.sendReadReceipts);
      activity.checked(state.shareActivity);
      meetings.checked(state.shareMeetings);
      awayDuringMeetings.checked(state.awayDuringMeetings);
    }

    async function save(): Promise<void> {
      await opts.onSave({
        screenName: nameInput.getValue().trim(),
        profile: profileInput.getValue(),
        autoConnect: autoConnect.isChecked(),
        soundsEnabled: sounds.isChecked(),
        sendReadReceipts: receipts.isChecked(),
        shareActivity: activity.isChecked(),
        shareMeetings: meetings.isChecked(),
        awayDuringMeetings: awayDuringMeetings.isChecked(),
      });
    }

    const root = window;
    sizeDialogRoot(root, 300).gap(10).padX(14).padT(12).padB(14);
    root
      .child(dialogTitle("Preferences"))
      .child(new Box().flexCol().gap(3).child(fieldLabel("Screen Name")).child(nameInput))
      .child(new Box().flexCol().gap(3).child(fieldLabel("Profile")).child(profileInput))
      .child(autoConnect)
      .child(sounds)
      .child(receipts)
      .child(activity)
      .child(meetings)
      .child(awayDuringMeetings)
      .child(
        new Box()
          .flexRow()
          .justify("end")
          .gap(8)
          .child(new Button().text("Cancel").onClick(() => opts.onClose()))
          .child(new Button().text("Save").onClick(save)),
      );
    refresh();
    return { root, refresh };
  });
  return { root: h.root, dispose, refresh: h.refresh };
}
// ── Edit Away Message ────────────────────────────────────────────────────────
export function buildAwayView(
  window: Window,
  opts: AwayViewOpts,
): { root: Window; dispose(): void; refresh(): void; focus(): void } {
  const { handle: h, dispose } = mountView(window, (cx: ViewCx) => {
    void cx;
    const area = new TextArea()
      .wFull()
      .rows(4)
      .resize("vertical")
      .minH(90)
      .handwritingFont()
      .weight(700)
      .size(18)
      .lineHeight(1.35)
      .padX(12)
      .padY(10)
      .border(accent(0.4))
      .background(accent(0.08))
      .foreground(accent(1))
      .placeholder("I am away from my computer right now.");

    function refresh(): void {
      area.value(opts.read());
    }
    async function confirm(): Promise<void> {
      const msg = area.getValue().trim() || "I am away from my computer right now.";
      await opts.onConfirm(msg);
    }

    const root = window;
    sizeDialogRoot(root, 380).gap(10).padX(16).padY(14);
    root
      .child(dialogTitle("Edit Away Message"))
      .child(
        new Text()
          .style("inline")
          .size(12)
          .foreground(fg(0.55))
          .text("people who message you while you're away will see this:"),
      )
      .child(area)
      .child(
        new Box()
          .flexRow()
          .justify("end")
          .gap(8)
          .padT(4)
          .borderTop(accent(0.2))
          .child(new Button().text("Cancel").onClick(() => opts.onClose()))
          .child(new Button().text("I'm Away").onClick(confirm)),
      );
    refresh();
    return { root, refresh, focus: () => setTimeout(() => area.focus(), 80) };
  });
  return {
    root: h.root,
    dispose,
    refresh: h.refresh,
    focus: h.focus,
  };
}

// ── Get Info ─────────────────────────────────────────────────────────────────
export function buildGetinfoView(
  window: Window,
  opts: GetinfoViewOpts,
): { root: Window; dispose(): void } {
  const { handle: h, dispose } = mountView(window, (cx: ViewCx) => {
    void cx;
    const pubkey = opts.pubkey;
    const icon = new Image().w(48).h(48);
    const dispatch = dialogDispatch(window);
    dispatch(() =>
      opts.iconSvg.then((svg: string) => {
        if (icon.lifecycle !== "disposed")
          icon.source("data:image/svg+xml;utf8," + encodeURIComponent(svg));
      }),
    );
    const warn = signal("…");
    dispatch(() =>
      opts.warningLevel.then((level) => {
        if (icon.lifecycle !== "disposed") warn.set(String(level) + "%");
      }),
    );

    const section = (label: string, body: Box | Text) =>
      new Box()
        .flexCol()
        .child(
          new Text()
            .style("inline")
            .size(11)
            .uppercase()
            .letterSpacing(0.06)
            .foreground(fg(0.5))
            .text(label),
        )
        .child(body);

    const root = window;
    sizeDialogRoot(root, 300).gap(10).padX(14).padT(12).padB(14);
    root
      .child(
        new Box()
          .flexRow()
          .items("center")
          .gap(10)
          .child(icon)
          .child(
            new Box()
              .flexCol()
              .child(
                new Text()
                  .style("inline")
                  .size(16)
                  .foreground(fg(0.95))
                  .text(opts.screenName || "(unknown)"),
              )
              .child(
                new Text()
                  .style("inline")
                  .size(12)
                  .foreground(fg(0.55))
                  .text(opts.status ?? "offline"),
              ),
          ),
      )
      .child(
        section(
          "Profile",
          new Box()
            .size(13)
            .foreground(fg(0.9))
            .padX(7)
            .padY(5)
            .minH(30)
            .background(accent(0.04))
            .border(accent(0.2))
            .selectable()
            .child(new Text().style("inline").text(opts.profile || "(no profile)")),
        ),
      )
      .child(
        section(
          "Warning Level",
          new Text().style("inline").size(18).foreground(fg(0.85)).bindText(warn),
        ),
      )
      .child(
        section(
          "Pubkey",
          new Box()
            .size(10)
            .padX(7)
            .padY(5)
            .background(accent(0.04))
            .border(accent(0.2))
            .codeFont()
            .foreground(fg(0.75))
            .wrapAnywhere()
            .selectable()
            .child(new Text().style("inline").text(pubkey)),
        ),
      );
    return { root };
  });
  return { root: h.root, dispose };
}

// ── Chat Invitation ──────────────────────────────────────────────────────────
export function buildInviteView(
  window: Window,
  opts: {
    fromName: string;
    roomSlug: string;
    password: string | null;
    onAccept: (info: { roomSlug: string; password: string | null }) => unknown;
    onClose: () => unknown;
  },
): { root: Window; dispose(): void } {
  const { handle: h, dispose } = mountView(window, (cx: ViewCx) => {
    void cx;
    const room = shownName(opts.roomSlug);
    const roomLabel = room.startsWith("#") ? room : "#" + room;
    const root = window;
    sizeDialogRoot(root, 300).gap(10).padX(14).padT(12).padB(14);
    root
      .child(dialogTitle("Chat Invitation"))
      .child(
        new Box()
          .size(13)
          .lineHeight(1.5)
          .foreground(fg(0.9))
          .child(
            new Text()
              .style("inline")
              .weight(700)
              .text(shownName(opts.fromName) || "Someone"),
          )
          .child(new Text().style("inline").text(" has invited you to join "))
          .child(new Text().style("inline").weight(700).text(roomLabel))
          .child(new Text().style("inline").text(".")),
      )
      .child(
        new Box()
          .flexRow()
          .flexWrap("wrap")
          .justify("end")
          .gap(8)
          .child(new Button().text("Decline").onClick(() => opts.onClose()))
          .child(new Button().text("Block").onClick(() => opts.onClose()))
          .child(
            new Button().text("Accept").onClick(() => {
              const dispatch = dialogDispatch(window);
              dispatch(() => opts.onAccept({ roomSlug: opts.roomSlug, password: opts.password }));
              dispatch(() => opts.onClose());
            }),
          ),
      );
    return { root };
  });
  return { root: h.root, dispose };
}

// ── Join a Chat ──────────────────────────────────────────────────────────────
export function buildJoinChatView(
  window: Window,
  opts: { onJoin: (slug: string, password: string | null) => unknown; onClose: () => unknown },
): { root: Window; dispose(): void; focus(): void } {
  const { handle: h, dispose } = mountView(window, (cx: ViewCx) => {
    void cx;
    const nameInput = new Input().wFull().placeholder("#cool-lounge");
    const pwInput = new Input().wFull().password();
    function go(): void {
      const dispatch = dialogDispatch(window);
      const raw = nameInput.getValue().trim();
      if (!raw) return;
      const slug = slugifyRoomName(raw);
      const password = pwInput.getValue() || null;
      nameInput.value("");
      pwInput.value("");
      dispatch(() => opts.onJoin(slug, password));
      dispatch(() => opts.onClose());
    }
    nameInput.onEnter(() => {
      go();
    });
    pwInput.onEnter(() => {
      go();
    });
    const root = window;
    sizeDialogRoot(root, 300).gap(10).padX(14).padT(12).padB(14);
    root
      .child(dialogTitle("Join a Chat"))
      .child(new Box().flexCol().gap(3).child(fieldLabel("Chat name")).child(nameInput))
      .child(
        new Box()
          .flexCol()
          .gap(3)
          .child(fieldLabel("Password (optional, makes it private)"))
          .child(pwInput),
      )
      .child(
        new Box()
          .flexRow()
          .justify("end")
          .gap(8)
          .child(new Button().text("Cancel").onClick(() => opts.onClose()))
          .child(
            new Button().text("Go Chat").onClick(() => {
              go();
            }),
          ),
      );
    return { root, focus: () => setTimeout(() => nameInput.focus(), 80) };
  });
  return { root: h.root, dispose, focus: h.focus };
}
