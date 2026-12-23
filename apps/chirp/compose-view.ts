// compose-view.ts — the New Chirp window. Posting, replying and quoting all
// pop out into one of these small windows, the way an IM opens its own
// window: a To: line, the note being answered (if any), the text, and Send.
// index.ts mounts the window (mountToolkitWindow) and closes it on `onDone`.

import { createReadUrl } from "../../sdk/system/files/read-url.ts";
import {
  Box,
  Button,
  Icon,
  Image,
  TextArea,
  Text,
  VideoPlayer,
  AudioPlayer,
  MediaControls,
  accentColor as accent,
  foregroundColor as fg,
  windowColor as bgWindow,
  type MediaPlayer,
  type Window,
} from "../../sdk/gui/toolkit.ts";
import { computed, signal } from "../../sdk/std/signal.ts";
import { mountedEnvironmentOf } from "../../sdk/gui/environment.ts";
import { mountView, onCleanup, type ViewCx } from "../../sdk/gui/view.ts";
import { bindWidget } from "../../sdk/gui/reactive.ts";
import { alertDialog } from "../../sdk/system/dialog.ts";
import { saveMediaSource } from "../../sdk/system/media-save.ts";
import { post as netPost, reply as netReply, repost as netRepost } from "./service/net.ts";
import { putMedia } from "./service/store.ts";
import { MAX_MEDIA_BYTES, MediaTooLargeError, mediaKind, prepareMedia } from "./service/media.ts";
import { MAX_CHARS, shortPubkey, snippet } from "./chirp-model.ts";
import { attachAutocomplete, openFilePicker } from "./chirp-window.ts";
import { chirpAvatar } from "./avatar.ts";
import type { ChirpEvent, ChirpStore } from "./store.ts";

/** What a compose window is for: a new note, a reply, or a quote (a repost
 *  with a comment). */
export type ComposeRequest =
  | { readonly kind: "new" }
  | { readonly kind: "reply"; readonly target: ChirpEvent }
  | { readonly kind: "quote"; readonly target: ChirpEvent };

export interface ComposeViewOpts {
  store: ChirpStore;
  request: ComposeRequest;
  /** The note went out: close the window. */
  onDone(): unknown;
}

export interface ComposeViewHandle {
  dispose(): void;
  focus(): void;
}

/** The window's titlebar text for a request ("New Chirp", "Re: alice"). */
export function composeLabel(store: ChirpStore, request: ComposeRequest): string {
  if (request.kind === "new") return "New Chirp";
  const name = store.nameForAuthor(request.target.author) || shortPubkey(request.target.author);
  return (request.kind === "reply" ? "Re: " : "Quote: ") + name;
}

// A queued attachment, mirroring prepareMedia's resolved shape plus the local
// object URL used for the preview.
interface PendingMedia {
  hash: string;
  mime: string;
  w?: number;
  h?: number;
  url: string;
}

export function buildComposeView(window: Window, opts: ComposeViewOpts): ComposeViewHandle {
  const { handle: h, dispose } = mountView(window, (cx) => composeView(cx, opts));
  return { dispose, focus: h.focus };
}

function composeView(cx: ViewCx, opts: ComposeViewOpts) {
  const { store, request } = opts;
  let live = true;
  const isLive = (): boolean => live;
  onCleanup(() => {
    live = false;
  });
  function ownAttachment(start: () => Promise<void>): void {
    const owner = mountedEnvironmentOf(cx.window);
    const completion = start();
    if (owner) owner.retirement.own(completion);
    else
      void completion.catch(async (error: unknown) => {
        try {
          await console.error("[Chirp] attachment failed", error);
        } catch {
          /* Headless diagnostics cannot create another failed action. */
        }
      });
  }
  const text = signal("");
  const pendingMedia = signal<PendingMedia | null>(null);
  const sending = signal(false);
  const target = request.kind === "new" ? null : request.target;

  function candidates(fragment: string): string[] {
    const frag = fragment.toLowerCase();
    const seen = new Set<string>();
    const names: string[] = [];
    for (const r of [...store.getRosterList(), ...store.getFollowsList()]) {
      const s = (r.screenName || "").trim();
      if (s && s.toLowerCase().startsWith(frag) && !seen.has(s.toLowerCase())) {
        seen.add(s.toLowerCase());
        names.push(s);
      }
    }
    return names.slice(0, 6);
  }

  // ---- To: line -------------------------------------------------------------
  const chip = new Box()
    .inlineFlex()
    .items("center")
    .gap(4)
    .padX(6)
    .border(accent(0.45))
    .background(accent(0.12));
  if (target) {
    chip
      .child(chirpAvatar(store, target.author, 14))
      .child(
        new Text(store.nameForAuthor(target.author) || shortPubkey(target.author)).style("inline"),
      );
  } else {
    chip.child(new Icon("globe").w(14).h(14)).child(new Text("Everyone").style("inline"));
  }
  const toLine = new Box()
    .flexNone()
    .flexRow()
    .items("center")
    .gap(6)
    .padX(8)
    .padY(6)
    .borderBottom(accent(0.2))
    .child(new Text("To:").style("inline").opacity(0.6).w(26))
    .child(chip);
  if (target)
    toLine.child(
      new Text(request.kind === "reply" ? "reply" : "quote")
        .style("inline")
        .opacity(0.55)
        .mL("auto"),
    );

  // ---- The note being answered ----------------------------------------------
  const quoted = target
    ? new Box()
        .flexNone()
        .mL(8)
        .mR(8)
        .mT(8)
        .padX(8)
        .padY(2)
        .borderLeft(accent(0.6), 2)
        .opacity(0.8)
        .child(new Text(snippet(target.text || "")).style("inline"))
    : null;

  // ---- Text -----------------------------------------------------------------
  const ta = new TextArea()
    .maxLen(MAX_CHARS)
    .placeholder(
      request.kind === "new"
        ? "What's happening?"
        : request.kind === "reply"
          ? "Write your reply"
          : "Add a comment (optional)",
    )
    .resizable("none")
    .grow()
    .minH(56)
    .onInput((v) => {
      text.set(v);
    });
  onCleanup(attachAutocomplete(ta, { getCandidates: candidates }));

  // ---- Attachment (new notes only: a reply or quote carries none) -----------
  function clearAttachment(): void {
    const prev = pendingMedia.get();
    if (prev && prev.url) URL.revokeObjectURL(prev.url);
    pendingMedia.set(null);
  }
  onCleanup(clearAttachment);

  function mediaSlot(media: MediaPlayer): Box {
    const slot = new Box().flexCol().gap(4).wFull().maxW(240);
    if (media.mediaType === "audio") media.h(0);
    return slot.child(media).child(
      new MediaControls(media).onDownload(() => {
        const pending = pendingMedia.get();
        return saveMediaSource(media, `chirp-media.${pending?.mime.split("/")[1] || "bin"}`);
      }),
    );
  }

  function attach(): void {
    openFilePicker("image/*,video/*,audio/*", (file) => {
      if (!isLive()) return;
      ownAttachment(() => attachFile(file));
    });
  }
  async function attachFile(file: File): Promise<void> {
    try {
      const prepared = await prepareMedia(file);
      if (!isLive()) return;
      const w = "w" in prepared ? prepared.w : undefined;
      const h = "h" in prepared ? prepared.h : undefined;
      await putMedia(prepared.hash, { blob: prepared.blob, mime: prepared.mime, w, h });
      if (!isLive()) return;
      const { url, release } = await createReadUrl(prepared.blob);
      if (!isLive()) {
        release();
        return;
      }
      clearAttachment();
      pendingMedia.set({
        hash: prepared.hash,
        mime: prepared.mime,
        w,
        h,
        url,
      });
    } catch (e) {
      if (!isLive()) {
        // A retired view cannot show a sheet; its lifetime owner still receives the original failure.
        throw e;
      }
      if (e instanceof MediaTooLargeError) {
        await alertDialog(
          `That file is too large to attach. The limit is ${String(Math.round(MAX_MEDIA_BYTES / (1024 * 1024)))} MB.`,
          { parent: cx.window, title: "Attachment too large" },
        );
      } else {
        console.error("[Chirp] media attach failed", e);
        await alertDialog("Sorry, that file couldn't be attached.", {
          parent: cx.window,
          title: "Attach failed",
        });
      }
    }
  }

  const preview = new Box()
    .flexNone()
    .flexRow()
    .items("start")
    .gap(6)
    .mL(8)
    .mR(8)
    .child(
      bindWidget(() => {
        const m = pendingMedia.get();
        if (!m || !m.url) return new Box();
        const kind = mediaKind(m.mime);
        if (kind === "video")
          return mediaSlot(new VideoPlayer().source(m.url).maxW(120).maxH(90).border(fg(0.2)));
        if (kind === "audio") return mediaSlot(new AudioPlayer().source(m.url));
        return new Image()
          .lazy()
          .fill()
          .pixelated()
          .source(m.url)
          .maxW(120)
          .maxH(90)
          .border(fg(0.2));
      }),
    )
    .child(
      new Button()
        .look("icon")
        .icon("close")
        .text("Remove attachment")
        .onClick(() => {
          clearAttachment();
        }),
    )
    .bindVisible(computed(() => pendingMedia.get() != null));

  // ---- Send -----------------------------------------------------------------
  const canSend = computed(
    () =>
      !sending.get() &&
      (request.kind === "quote" || text.get().trim().length > 0 || pendingMedia.get() != null),
  );

  async function send(): Promise<void> {
    if (!isLive() || !canSend.get()) return;
    const body = text.get().trim();
    const media = pendingMedia.get();
    sending.set(true);
    let closed: unknown;
    try {
      if (request.kind === "reply") await netReply(body, request.target.id, request.target.author);
      else if (request.kind === "quote")
        await netRepost(request.target.id, request.target.author, body);
      else
        await netPost(
          body,
          media ? { hash: media.hash, mime: media.mime, w: media.w, h: media.h } : undefined,
        );
      if (isLive()) closed = opts.onDone();
    } catch (e) {
      if (!isLive()) {
        // A retired view cannot show a sheet; its lifetime owner still receives the original failure.
        throw e;
      }
      console.error("[Chirp] send failed", e);
      sending.set(false);
      await alertDialog("Sorry, that couldn't be sent. Check your relays and try again.", {
        parent: cx.window,
        title: "Send failed",
      });
    }
    // Keep successful posting separate from asynchronous window-close failure.
    // The native close receipt stays with the Send action's lifetime owner.
    if (closed instanceof Promise) await closed;
  }

  cx.action("send", () => send(), { label: "Send" });
  cx.bindKeys({ "mod+enter": "send" });

  const bar = new Box().flexNone().flexRow().items("center").gap(8).padX(8).padT(4).padB(8);
  if (request.kind === "new")
    bar.child(
      new Button()
        .look("icon")
        .icon("image")
        .text("Attach image, video, or audio")
        .onClick(() => {
          attach();
        }),
    );
  bar
    .child(
      new Text()
        .style("inline")
        .opacity(0.55)
        .tabularNums()
        .mL("auto")
        .bindText(computed(() => String(MAX_CHARS - text.get().length))),
    )
    .child(
      new Button("Send")
        .dialog({ primary: true })
        // Sending remains the explicit Mod+Enter command.
        .defaultButton(false)
        .shortcut(cx.shortcut("send"))
        .tooltip("Send")
        .bindEnabled(canSend)
        .onClick(() => send()),
    );

  const root = cx.window;
  root.flexCol().fill().background(bgWindow()).child(toLine);
  if (quoted) root.child(quoted);
  root.child(new Box().grow().minH(0).flexCol().m(8).child(ta)).child(preview).child(bar);

  return {
    root,
    focus: () => ta.focus(),
  };
}

// Adopt opaque host diagnostics only in the existing headless failure policy.
declare const console: Omit<typeof globalThis.console, "error"> & {
  error(...args: unknown[]): unknown;
};
