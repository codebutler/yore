// dialogs.ts — Buzz's small secondary windows on the toolkit: Preferences,
// Edit Away Message, Get Info, Chat Invitation, and Join a Chat. Each is mounted
// by index.ts in a utility window via mountToolkitWindow; this file builds the
// widget tree and owns the thin service calls (identity / presence / warnings /
// sounds) each dialog needs.

import type { WindowChrome } from "../../../sdk/gui/window-chrome.ts";
import {
  RBox as Box,
  RButton as Button,
  RCheckbox as Checkbox,
  RImage as Image,
  RInput as Input,
  RSpan as Span,
  RTextArea as TextArea,
  RWindow as Window,
  rAccent as accent,
  rForeground as fg,
} from "../../../sdk/gui/toolkit.ts";
import { signal } from "../../../sdk/gui/reactive.ts";
import { mountView, type ViewCx } from "../../../sdk/gui/view.ts";
import { slugifyRoomName } from "./room-name.ts";

const dialogTitle = (t: string) =>
  new Span().size(16).letterSpacing(0.05).color(fg(0.95)).padB(6).borderBottom(accent(0.3)).text(t);

const fieldLabel = (t: string) =>
  new Span().size(12).uppercase().letterSpacing(0.05).color(fg(0.55)).text(t);

export interface PrefsSnapshot {
  screenName: string;
  profile: string;
  soundsEnabled: boolean;
  sendReadReceipts: boolean;
  shareActivity: boolean;
}

export interface PrefsViewOpts {
  read: () => PrefsSnapshot;
  onSave: (next: PrefsSnapshot) => void | Promise<void>;
  onClose: () => void;
}

export interface AwayViewOpts {
  read: () => string;
  onConfirm: (message: string) => void | Promise<void>;
  onClose: () => void;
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
  chrome: WindowChrome,
  opts: PrefsViewOpts,
): { root: Window; dispose(): void; refresh(): void } {
  const h = mountView(chrome, (cx: ViewCx) => {
    void cx;
    const nameInput = new Input().wFull();
    const profileInput = new TextArea().wFull().rows(3).resize("vertical");
    const sounds = new Checkbox("Play sounds");
    const receipts = new Checkbox("Send read receipts");
    const activity = new Checkbox("Share what I'm listening to and playing");

    function refresh(): void {
      const state = opts.read();
      nameInput.value(state.screenName);
      profileInput.value(state.profile);
      sounds.checked(state.soundsEnabled);
      receipts.checked(state.sendReadReceipts);
      activity.checked(state.shareActivity);
    }

    async function save(): Promise<void> {
      await opts.onSave({
        screenName: nameInput.getValue().trim(),
        profile: profileInput.getValue(),
        soundsEnabled: sounds.isChecked(),
        sendReadReceipts: receipts.isChecked(),
        shareActivity: activity.isChecked(),
      });
    }

    const root = new Window(chrome)
      .w(300)
      .flexCol()
      .gap(10)
      .padX(14)
      .padT(12)
      .padB(14)
      .child(dialogTitle("Preferences"))
      .child(new Box().flexCol().gap(3).child(fieldLabel("Screen Name")).child(nameInput))
      .child(new Box().flexCol().gap(3).child(fieldLabel("Profile")).child(profileInput))
      .child(sounds)
      .child(receipts)
      .child(activity)
      .child(
        new Box()
          .flexRow()
          .justify("end")
          .gap(8)
          .child(new Button().text("Cancel").onClick(() => opts.onClose()))
          .child(new Button().text("Save").onClick(() => void save())),
      );
    refresh();
    return { root, refresh };
  });
  return { root: h.root, dispose: h.dispose, refresh: h.refresh };
}
// ── Edit Away Message ────────────────────────────────────────────────────────
export function buildAwayView(
  chrome: WindowChrome,
  opts: AwayViewOpts,
): { root: Window; dispose(): void; refresh(): void; focus(): void } {
  const h = mountView(chrome, (cx: ViewCx) => {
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
      .bg(accent(0.08))
      .color(accent(1))
      .placeholder("I am away from my computer right now.");

    function refresh(): void {
      area.value(opts.read());
    }
    async function confirm(): Promise<void> {
      const msg = area.getValue().trim() || "I am away from my computer right now.";
      await opts.onConfirm(msg);
    }

    const root = new Window(chrome)
      .w(380)
      .flexCol()
      .gap(10)
      .padX(16)
      .padY(14)
      .child(dialogTitle("Edit Away Message"))
      .child(
        new Span()
          .size(12)
          .color(fg(0.55))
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
          .child(new Button().text("I'm Away").onClick(() => void confirm())),
      );
    refresh();
    return { root, refresh, focus: () => setTimeout(() => area.focus(), 80) };
  });
  return { root: h.root, dispose: h.dispose, refresh: h.refresh, focus: h.focus };
}

// ── Get Info ─────────────────────────────────────────────────────────────────
export function buildGetinfoView(
  chrome: WindowChrome,
  opts: GetinfoViewOpts,
): { root: Window; dispose(): void } {
  const h = mountView(chrome, (cx: ViewCx) => {
    void cx;
    const pubkey = opts.pubkey;
    const icon = new Image().w(48).h(48);
    opts.iconSvg.then((svg: string) => {
      icon.source("data:image/svg+xml;utf8," + encodeURIComponent(svg));
    });
    const warn = signal("…");
    opts.warningLevel.then((level) => warn.set(level + "%"));

    const section = (label: string, body: Box | Span) =>
      new Box()
        .flexCol()
        .child(new Span().size(11).uppercase().letterSpacing(0.06).color(fg(0.5)).text(label))
        .child(body);

    const root = new Window(chrome)
      .w(300)
      .flexCol()
      .gap(10)
      .padX(14)
      .padT(12)
      .padB(14)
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
                new Span()
                  .size(16)
                  .color(fg(0.95))
                  .text(opts.screenName || "(unknown)"),
              )
              .child(
                new Span()
                  .size(12)
                  .color(fg(0.55))
                  .text(opts.status ?? "offline"),
              ),
          ),
      )
      .child(
        section(
          "Profile",
          new Box()
            .size(13)
            .color(fg(0.9))
            .padX(7)
            .padY(5)
            .minH(30)
            .bg(accent(0.04))
            .border(accent(0.2))
            .selectable()
            .child(new Span().text(opts.profile || "(no profile)")),
        ),
      )
      .child(section("Warning Level", new Span().size(18).color(fg(0.85)).bindText(warn)))
      .child(
        section(
          "Pubkey",
          new Box()
            .size(10)
            .padX(7)
            .padY(5)
            .bg(accent(0.04))
            .border(accent(0.2))
            .codeFont()
            .color(fg(0.75))
            .wrapAnywhere()
            .selectable()
            .child(new Span().text(pubkey)),
        ),
      );
    return { root };
  });
  return { root: h.root, dispose: h.dispose };
}

// ── Chat Invitation ──────────────────────────────────────────────────────────
export function buildInviteView(
  chrome: WindowChrome,
  opts: {
    fromName: string;
    roomSlug: string;
    password: string | null;
    onAccept: (info: { roomSlug: string; password: string | null }) => void;
    onClose: () => void;
  },
): { root: Window; dispose(): void } {
  const h = mountView(chrome, (cx: ViewCx) => {
    void cx;
    const roomLabel = opts.roomSlug.startsWith("#") ? opts.roomSlug : "#" + opts.roomSlug;
    const root = new Window(chrome)
      .w(300)
      .flexCol()
      .gap(10)
      .padX(14)
      .padT(12)
      .padB(14)
      .child(dialogTitle("Chat Invitation"))
      .child(
        new Box()
          .size(13)
          .lineHeight(1.5)
          .color(fg(0.9))
          .child(new Span().weight(700).text(opts.fromName || "Someone"))
          .child(new Span().text(" has invited you to join "))
          .child(new Span().weight(700).text(roomLabel))
          .child(new Span().text(".")),
      )
      .child(
        new Box()
          .flexRow()
          .justify("end")
          .gap(8)
          .child(new Button().text("Decline").onClick(() => opts.onClose()))
          .child(new Button().text("Block").onClick(() => opts.onClose()))
          .child(
            new Button().text("Accept").onClick(() => {
              opts.onAccept({ roomSlug: opts.roomSlug, password: opts.password });
              opts.onClose();
            }),
          ),
      );
    return { root };
  });
  return { root: h.root, dispose: h.dispose };
}

// ── Join a Chat ──────────────────────────────────────────────────────────────
export function buildJoinChatView(
  chrome: WindowChrome,
  opts: { onJoin: (slug: string, password: string | null) => void; onClose: () => void },
): { root: Window; dispose(): void; focus(): void } {
  const h = mountView(chrome, (cx: ViewCx) => {
    void cx;
    const nameInput = new Input().wFull().placeholder("#cool-lounge");
    const pwInput = new Input().wFull().password();
    function go(): void {
      const raw = nameInput.getValue().trim();
      if (!raw) return;
      const slug = slugifyRoomName(raw);
      const password = pwInput.getValue() || null;
      nameInput.value("");
      pwInput.value("");
      opts.onJoin(slug, password);
      opts.onClose();
    }
    nameInput.onEnter(() => go());
    pwInput.onEnter(() => go());
    const root = new Window(chrome)
      .w(300)
      .flexCol()
      .gap(10)
      .padX(14)
      .padT(12)
      .padB(14)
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
          .child(new Button().text("Go Chat").onClick(() => go())),
      );
    return { root, focus: () => setTimeout(() => nameInput.focus(), 80) };
  });
  return { root: h.root, dispose: h.dispose, focus: h.focus };
}
