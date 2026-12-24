// Sync settings — create/join/leave synced folders; read-only invites;
// same-account device roster; opt-in Blossom offline blob relay.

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
  warningColor as warn,
} from "../../sdk/gui/toolkit.ts";
import { mountView, onCleanup, type ViewCx } from "../../sdk/gui/view.ts";
import { confirmDialog, promptDialog, openFolderDialog } from "../../sdk/system/dialog.ts";
import {
  answerShare,
  loadShares,
  loadDevices,
  addShare,
  failureText,
  joinWithLink,
  syncDeviceFolder,
  removeShare,
  pauseShare,
  toggleOfflineRelay,
  linkFor,
  putShareIn,
  type SyncDevice,
  type SyncShare,
} from "./store.ts";
import { agreesToSync } from "../../sdk/system/sync/hidden-folder.ts";
import { parseSyncJoinParams } from "../../sdk/system/sync/invite.ts";
import { watchShares } from "../../sdk/system/sync/watch.ts";
import { folder } from "../../sdk/system/files.ts";
import { copyText as copySystemClipboardText } from "../../sdk/system/clipboard.ts";

export interface SyncView {
  refresh(): Promise<void>;
  dispose(): void;
}

interface Hooks {
  requestHide(): void;
}

/** How long news is gathered before it is shown. */
const REFRESH_MS = 500;
/** How many files that are not in step are named for a folder. */
const PROBLEMS_SHOWN = 8;

async function copyText(text: string): Promise<boolean> {
  try {
    await copySystemClipboardText(text);
    return true;
  } catch (e) {
    console.warn("[settings-sync] clipboard:", e);
    return false;
  }
}

function shareTitle(s: SyncShare): string {
  const tags: string[] = [];
  if (s.role === "read-only") tags.push("read-only");
  if (s.paused) tags.push("paused");
  else if (!s.online) tags.push("offline");
  if (s.offlineRelay) tags.push("relay");
  return tags.length ? `${s.name} (${tags.join(", ")})` : s.name;
}

function syncView(cx: ViewCx, hooks: Hooks): { root: Window } & Omit<SyncView, "dispose"> {
  // The new-folder prompt belongs to this control panel's window.
  const shares = signal<SyncShare[]>([]);
  const deviceList = signal<SyncDevice[]>([]);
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
    // The link carries the folder's key.
    .secret()
    .spellcheck(false)
    .onInput((value) => {
      joinDraft.set(value);
    })
    .onEscape(() => {
      hooks.requestHide();
    });

  async function refresh(): Promise<void> {
    const [nextShares, nextDevices] = await Promise.all([loadShares(), loadDevices()]);
    // A row that says the same stays, with the button being pressed in it.
    const shown = (list: readonly SyncShare[]) =>
      JSON.stringify(list.map((share) => ({ ...share, lastSyncAt: 0 })));
    if (shown(nextShares) !== shown(shares.get())) shares.set(nextShares);
    if (JSON.stringify(nextDevices) !== JSON.stringify(deviceList.get()))
      deviceList.set(nextDevices);
  }

  let soon: ReturnType<typeof setTimeout> | null = null;
  const unwatch = watchShares(() => {
    soon ??= setTimeout(() => {
      soon = null;
      void refresh();
    }, REFRESH_MS);
  });
  onCleanup(() => {
    unwatch();
    if (soon) clearTimeout(soon);
  });

  /** Makes a new folder of the name the user gives, and syncs it. */
  async function onCreate(): Promise<void> {
    const name = await promptDialog("Name:", {
      parent: cx.window,
      title: "New Synced Folder",
      defaultValue: "Documents Sync",
      okLabel: "Create",
    });
    if (!name) return;
    await add(name.trim(), undefined, "Couldn’t create the folder.");
  }

  /** Syncs a folder there is already, under its own name. */
  async function onChoose(): Promise<void> {
    const picked = await openFolderDialog({
      parent: cx.window,
      title: "Sync a Folder",
      folder: folder("home"),
      okLabel: "Sync This Folder",
    });
    if (!picked || !(await agreesToSync(picked, { parent: cx.window }))) return;
    const name = picked.slice(picked.lastIndexOf("/") + 1);
    await add(name, picked, "Couldn’t sync this folder.");
  }

  async function add(name: string, localRoot: string | undefined, failed: string): Promise<void> {
    try {
      const rec = await addShare(name, localRoot);
      await refresh();
      status.set(`Syncing “${rec.name}”. Copy the invite link to share it.`);
    } catch (e) {
      console.warn("[settings-sync] create failed", e);
      status.set(failureText(failed, e));
    }
  }

  /** Asks first: joining again makes another folder, and a row that shrinks
   *  can put this button under the pointer. */
  async function onLeave(s: SyncShare): Promise<void> {
    const leaves = await confirmDialog(`Leave “${s.name}”? Its files stay on this computer.`, {
      parent: cx.window,
      title: "Leave Synced Folder",
      okLabel: "Leave",
      cancelLabel: "Cancel",
    });
    if (!leaves) return;
    await removeShare(s.id);
    await refresh();
    status.set("Left the folder.");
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
      status.set("This is not an invite link.");
      return;
    }
    const params = parseSyncJoinParams(url);
    if (!params) {
      status.set("This invite link is incomplete. Copy it again.");
      return;
    }
    try {
      const rec = await joinWithLink(url.href);
      joinInput.value("");
      joinDraft.set("");
      await refresh();
      const roleNote = params.role === "read-only" ? " (read-only)" : "";
      status.set(`Joined “${rec.name}”${roleNote}.`);
    } catch (e) {
      console.warn("[settings-sync] join failed", e);
      status.set(failureText("Couldn’t join the folder.", e));
    }
  }

  /** What the user says to a folder that asks something. */
  async function say(what: () => Promise<void>): Promise<void> {
    try {
      await what();
      await refresh();
    } catch (e) {
      console.warn("[settings-sync] answer failed", e);
      status.set(failureText("Couldn’t resume this folder.", e));
    }
  }

  function questionRows(s: SyncShare): Box[] {
    const { question } = s;
    if (!question) return [];
    const answers = new Box().flexRow().flexWrap("wrap").gap(6);
    for (const { id, label } of question.answers)
      answers.child(new Button(label).onClick(() => void say(() => answerShare(s, id))));
    if (question.folderMissing)
      answers.child(
        new Button("Choose Folder…").onClick(async () => {
          const picked = await openFolderDialog({
            title: `Where is “${s.name}” now?`,
            folder: folder("home"),
            okLabel: "Sync This Folder",
          });
          if (picked && (await agreesToSync(picked, { parent: cx.window })))
            await say(() => putShareIn(s.id, picked));
        }),
      );
    return [new Box().foreground(warn()).lineHeight(1.35).text(question.text), answers];
  }

  function problemRows({ problems }: SyncShare): Text[] {
    const shown = problems.slice(0, PROBLEMS_SHOWN);
    const more = problems.length - shown.length;
    if (more) shown.push(`And ${String(more)} more.`);
    return shown.map((text) => new Text(text).foreground(warn()).size(13));
  }

  const shareList = each(
    computed(() => (shares.get().length ? shares.get() : [null])),
    (item) => {
      if (!item) return new EmptyState("No synced folders");
      const s = item;
      const isReadOnly = s.role === "read-only";
      const inviteRow = new Box().flexRow().gap(6);
      if (!isReadOnly) {
        inviteRow.child(
          tintBtn("Copy invite").onClick(async () => {
            const ok = await copyText(await linkFor(s));
            status.set(ok ? "Invite link copied." : "Clipboard unavailable.");
          }),
        );
      }
      inviteRow.child(
        tintBtn("Copy read-only").onClick(async () => {
          const ok = await copyText(await linkFor(s, { readOnly: true }));
          status.set(ok ? "Read-only link copied." : "Clipboard unavailable.");
        }),
      );

      const controlRow = new Box().flexRow().gap(6);
      if (!isReadOnly) {
        controlRow.child(
          tintBtn(s.offlineRelay ? "Relay: On" : "Relay: Off")
            .tooltip("Also sync while the others are offline")
            .onClick(async () => {
              const next = !s.offlineRelay;
              await toggleOfflineRelay(s.id, next);
              await refresh();
              status.set(next ? `Relay on for “${s.name}”.` : `Relay off for “${s.name}”.`);
            }),
        );
      }
      controlRow
        .child(
          tintBtn(s.paused ? "Resume" : "Pause").onClick(async () => {
            await pauseShare(s.id, !s.paused);
            await refresh();
          }),
        )
        .child(tintBtn("Leave").onClick(() => onLeave(s)));

      return new Box()
        .flexCol()
        .gap(4)
        .padY(6)
        .padX(4)
        .hover(new Style().background(accent(0.08)))
        .child(new Text().style("inline").foreground(fg(0.95)).text(shareTitle(s)))
        .child(new Text().style("inline").opacity(0.7).size(13).ellipsis().text(s.localRoot))
        .children([...questionRows(s), ...problemRows(s)])
        .child(inviteRow)
        .child(controlRow);
    },
  );

  const devicesView = each(
    computed(() => (deviceList.get().length ? deviceList.get() : [null])),
    (item) => {
      if (!item) {
        return new Text().style("inline").opacity(0.65).size(13).text("None online");
      }
      const dev = item;
      const block = new Box()
        .flexCol()
        .gap(4)
        .padY(4)
        .padX(4)
        .child(
          new Text()
            .style("inline")
            .foreground(fg(0.95))
            .text(`${dev.hostname}${dev.online ? " (online)" : ""}`),
        );
      if (dev.unproven) {
        block.child(new Text().style("inline").opacity(0.65).size(13).text(dev.unproven));
      } else if (!dev.shares.length) {
        block.child(new Text().style("inline").opacity(0.65).size(13).text("No shared folders"));
      } else {
        for (const ds of dev.shares) {
          const row = new Box()
            .flexRow()
            .justify("between")
            .gap(6)
            .child(
              new Text()
                .style("inline")
                .opacity(0.85)
                .size(13)
                .text(ds.role === "read-only" ? `${ds.name} (read-only)` : ds.name),
            );
          if (ds.joined) {
            row.child(new Text().style("inline").opacity(0.65).size(13).text("Synced here"));
          } else {
            row.child(
              tintBtn("Sync here").onClick(async () => {
                try {
                  const rec = await syncDeviceFolder(dev.deviceId, ds.roomId);
                  await refresh();
                  status.set(`Started syncing “${rec.name}” from ${dev.hostname}.`);
                } catch (e) {
                  console.warn("[settings-sync] device sync failed", e);
                  status.set(failureText(`Couldn’t sync “${ds.name}” from ${dev.hostname}.`, e));
                }
              }),
            );
          }
          block.child(row);
        }
      }
      return block;
    },
  );

  const body = new Box()
    .flexCol()
    .gap(10)
    .minW(340)
    .overflowY("auto")
    .padX(12)
    .padY(12)
    .child(sectionLabel("Synced folders"))
    .child(
      new Box()
        .flexRow()
        .flexWrap("wrap")
        .gap(6)
        .child(tintBtn("New synced folder…").onClick(() => void onCreate()))
        .child(tintBtn("Sync existing folder…").onClick(() => void onChoose())),
    )
    .child(new Box().flexCol().gap(4).child(shareList))
    .child(
      new Box()
        .flexRow()
        .justify("between")
        .child(sectionLabel("Your other devices"))
        .child(tintBtn("Refresh").onClick(() => void refresh())),
    )
    .child(new Box().flexCol().gap(4).child(devicesView))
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
