// Sync settings — create/join/leave synced folders; copy invite links.

import { signal, computed } from "../../sdk/std/signal.ts";
import type { Window } from "../../sdk/gui/toolkit.ts";
import {
  Box,
  Button,
  Input,
  EmptyState,
  each,
  accentColor as accent,
  autoLength,
  foregroundColor as fg,
  Style,
  Text,
} from "../../sdk/gui/toolkit.ts";
import { mountView, type ViewCx } from "../../sdk/gui/view.ts";
import { promptDialog, openFolderDialog } from "../../sdk/system/dialog.ts";
import {
  loadShares,
  addShare,
  joinWithLink,
  removeShare,
  pauseShare,
  linkFor,
  type SyncShare,
} from "./store.ts";
import { parseJoinParams } from "../../sdk/system/sync/invite.ts";
import { folder } from "../../sdk/system/files.ts";

export interface SyncView {
  refresh(): Promise<void>;
  dispose(): void;
}

interface Hooks {
  requestHide(): void;
}

async function copyText(text: string): Promise<boolean> {
  try {
    const navigatorValue: unknown = Reflect.get(globalThis, "navigator");
    const clipboard: unknown =
      typeof navigatorValue === "object" && navigatorValue !== null
        ? Reflect.get(navigatorValue, "clipboard")
        : undefined;
    if (typeof clipboard !== "object" || clipboard === null || !("writeText" in clipboard))
      throw new Error("Clipboard unavailable");
    const writeText = clipboard.writeText;
    if (typeof writeText !== "function") throw new Error("Clipboard unavailable");
    await writeText.call(clipboard, text);
    return true;
  } catch (e) {
    console.warn("[settings-sync] clipboard:", e);
    return false;
  }
}

function syncView(cx: ViewCx, hooks: Hooks): { root: Window } & Omit<SyncView, "dispose"> {
  // The new-folder prompt belongs to this control panel's window.
  const shares = signal<SyncShare[]>([]);
  const status = signal("");
  const joinDraft = signal("");

  function tintBtn(label: string): Button {
    return new Button().text(label).tint();
  }

  function sectionLabel(text: string): Text {
    return new Text().style("inline").opacity(0.7).size(16).text(text);
  }

  const joinInput = new Input()
    .size(14)
    .h(autoLength())
    .padY(4)
    .padX(6)
    .placeholder("sync:join?s=…&k=…")
    .spellcheck(false)
    .onInput((value) => {
      joinDraft.set(value);
    })
    .onEscape(() => {
      hooks.requestHide();
    });

  async function refresh(): Promise<void> {
    shares.set(await loadShares());
  }

  async function onCreate(): Promise<void> {
    const name = await promptDialog("Name for this synced folder:", {
      parent: cx.window,
      title: "New Synced Folder",
      defaultValue: "Documents Sync",
      okLabel: "Create",
    });
    if (!name) return;
    const picked = await openFolderDialog({
      title: "Folder to sync (Cancel = /Home/Sync/<name>)",
      folder: folder("home"),
      okLabel: "Use Folder",
    });
    try {
      const rec = await addShare(name.trim(), picked || undefined);
      shares.set(await loadShares());
      status.set(`Created “${rec.name}”. Copy the invite link to share it.`);
    } catch (e) {
      console.warn("[settings-sync] create failed", e);
      status.set("Could not create share.");
    }
  }

  async function onJoin(): Promise<void> {
    const raw = joinDraft.get().trim();
    if (!raw) {
      status.set("Paste an invite link first.");
      return;
    }
    let url: URL;
    try {
      url = new URL(raw);
    } catch {
      status.set("That doesn’t look like a sync:join link.");
      return;
    }
    const params = parseJoinParams(url);
    if (!params) {
      status.set("Missing s= or k= in the invite link.");
      return;
    }
    try {
      const rec = await joinWithLink(url.href);
      joinInput.value("");
      joinDraft.set("");
      shares.set(await loadShares());
      status.set(`Joined “${rec.name}”.`);
    } catch (e) {
      console.warn("[settings-sync] join failed", e);
      status.set("Could not join share.");
    }
  }

  const shareList = each(
    computed(() => (shares.get().length ? shares.get() : [null])),
    (item) => {
      if (!item) return new EmptyState("No synced folders yet.");
      const s = item;
      return new Box()
        .flexCol()
        .gap(4)
        .padY(6)
        .padX(4)
        .hover(new Style().background(accent(0.08)))
        .child(
          new Text()
            .style("inline")
            .foreground(fg(0.95))
            .text(s.paused ? `${s.name} (paused)` : s.name),
        )
        .child(new Text().style("inline").opacity(0.7).size(13).ellipsis().text(s.localRoot))
        .child(
          new Box()
            .flexRow()
            .gap(6)
            .child(
              tintBtn("Copy invite").onClick(async () => {
                const ok = await copyText(await linkFor(s));
                status.set(ok ? "Invite link copied." : "Clipboard unavailable.");
              }),
            )
            .child(
              tintBtn(s.paused ? "Resume" : "Pause").onClick(async () => {
                await pauseShare(s.id, !s.paused);
                shares.set(await loadShares());
              }),
            )
            .child(
              tintBtn("Leave").onClick(async () => {
                await removeShare(s.id);
                shares.set(await loadShares());
                status.set("Left share.");
              }),
            ),
        );
    },
  );

  const body = new Box()
    .flexCol()
    .gap(10)
    .w(320)
    .padX(12)
    .padY(12)
    .child(sectionLabel("Synced folders"))
    .child(
      new Text()
        .opacity(0.75)
        .lineHeight(1.4)
        .child(
          new Text()
            .style("inline")
            .text(
              "Folders stay in sync with anyone who has the invite link — while you’re both online.",
            ),
        ),
    )
    .child(tintBtn("New synced folder…").onClick(() => void onCreate()))
    .child(new Box().flexCol().gap(4).child(shareList))
    .child(sectionLabel("Join with link"))
    .child(
      new Box()
        .flexRow()
        .gap(6)
        .child(joinInput)
        .child(tintBtn("Join").onClick(() => void onJoin())),
    )
    .child(
      new Text()
        .style("inline")
        .opacity(0.7)
        .size(13)
        .bindText(computed(() => status.get())),
    );

  const root = cx.window.title("Sync").child(body);
  return { root, refresh };
}

export function buildSyncView(window: Window, hooks: Hooks): SyncView {
  const {
    handle: { refresh },
    dispose,
  } = mountView(window, (cx) => syncView(cx, hooks));
  return { refresh, dispose };
}
