import { AsyncRetirement } from "../../sdk/std/async-retirement.ts";
import { Menu } from "../../sdk/gui/toolkit.ts";
import type { AppFactoryContext } from "../../sdk/system/apps.ts";
import { desktopEnvironment } from "../../sdk/system/environment.ts";
// Mail — the mailbox + compose windows on the sdk/gui toolkit. This file is the
// DOM-free lifecycle (the no-DOM gate): the singleton mailbox window (folder
// rail + message list + preview) and the per-session compose windows, both built
// from toolkit widgets (view.ts / compose-view.ts). The only DOM — the preview
// body's custom-kind renderer and the two rich dialogs — lives in the
// mail-window.ts driver. Pure logic is in sdk/system/mail/internal/mail-model.ts. The transport / store /
// identity / protocol are the shared sdk/system/mail/internal/ service dir (Calendar consumes it
// too) and stay .js. openCompose is re-exported as the registry-level "compose
// mail" intent (loadAppModule("mail").openCompose(...)).

import { mountToolkitWindow, onWindowClose } from "../../sdk/system/windows/toolkit-app.ts";
import { toolkitApp } from "../../sdk/system/windows/toolkit-app.ts";
import type { Window } from "../../sdk/gui/toolkit.ts";
import type { AddressBookCard } from "../../sdk/system/contacts.ts";
import { showWindowGroup, destroyWindowGroup } from "../../sdk/system/windows.ts";
import { toggleAppVisibility, loadAppModule } from "../../sdk/system/apps.ts";
import { emit as busEmit } from "../../sdk/system/bus.ts";
import { moveToTrash, pathFor, removeById, appDataFolder } from "../../sdk/system/files.ts";
import { openContextMenu } from "../../sdk/gui/menu.ts";
import {
  list as listFolder,
  markRead,
  saveDraft,
  read as readMessage,
  send as sendMail,
  connect as connectMail,
  addPeer as registerKnownPeer,
  peers as getKnownPeers,
  watch as watchMail,
  type MailFolder,
  type MailWatch,
  newMsgId,
  shortPub,
  replySubject,
  forwardSubject,
  replyBody,
  forwardBody,
  isMailPubkey,
  proofFor,
  type MailItem,
  type MailEnvelope,
  type MailDraft,
} from "../../sdk/system/mail.ts";
import {
  currentIdentity as loadedIdentity,
  publicIdentity as loadIdentity,
  type PublicIdentity,
} from "../../sdk/system/identity.ts";

/** The user's public identity; Mail's windows only open after show() loaded it. */
function currentIdentity(): PublicIdentity {
  const me = loadedIdentity();
  if (!me) throw new Error("identity not loaded");
  return me;
}
import { onPageHide } from "../../sdk/platform/lifecycle.ts";
import { createMailTray } from "./tray.ts";
import { composeDraft } from "./compose-draft.ts";
import { buildMailView, type MailViewHandle, type MailViewOpts } from "./view.ts";
import { buildComposeView, type ComposeViewHandle } from "./compose-view.ts";
import { createMailPreview, pubkeyDialog, newCardDialog, type MailPreview } from "./mail-window.ts";

// Promise rejection handlers forward the logger's opaque completion; keep
// runtime console member lookup, receiver and promise adoption unchanged.
declare const console: Omit<typeof globalThis.console, "error"> & {
  error(...args: unknown[]): unknown;
};

const AUTOSAVE_MS = 400;

export function create(context: AppFactoryContext) {
  let view: MailViewHandle["handle"] | undefined;
  let preview: MailPreview | undefined;
  let currentFolder: MailFolder = "Inbox";
  let currentList: MailItem[] = [];
  let selectedId: string | null = null;
  let selectedEnv: MailEnvelope | null = null;
  let mailWatch: MailWatch | null = null;
  let pageHideUnbind: (() => void) | null = null;
  const retirement = new AsyncRetirement();
  let retiring = false;
  const isRetiring = () => retiring;
  let quitReceipt: Promise<void> | undefined;
  // Keep the native receipt and its fulfillment intact for direct GUI callers;
  // the app also owns notifications whose producers ignore callback results.
  function ownTask<T>(completion: Promise<T>): Promise<T> {
    retirement.own(completion);
    return completion;
  }
  const tray = createMailTray({
    onClick: () => {
      retirement.own(toggleAppVisibility("mail"));
    },
  });

  // ── main window ─────────────────────────────────────────────────────────────
  // The mailbox window, captured at mount so dialogs raised from it (add
  // recipient, save sender) open as sheets on it rather than screen modals.
  let mailWin: Window | null = null;
  function mailViewOpts(): MailViewOpts {
    return {
      onCompose: () => openCompose(),
      onReply: () => onReply(),
      onForward: () => onForward(),
      onDelete: () => ownTask(onDelete()),
      onInspectSignature: () => ownTask(inspectSelectedSignature()),
      onSelectFolder: (f) => {
        retirement.own(selectFolder(f));
      },
      onRowClick: (id) => {
        retirement.own(selectMessage(id));
      },
      onFromClick: () => ownTask(onFromClick()),
      onCopyAddress: () => ownTask(copyAddress()),
    };
  }

  const app = toolkitApp(
    context,
    {
      app: "mail",
      title: "Mail",
      label: "Mail",
      singleton: true,
      width: 720,
      height: 440,
      minimized: true,
      hideOnClose: true,
    },
    (window) => {
      const v = buildMailView(window, mailViewOpts());
      preview = createMailPreview(v.handle.previewBodyHost, async (kind) => {
        const owner = context.catalog.list().find((app) => app.mailKinds?.includes(kind));
        if (!owner) return;
        const instance = await loadAppModule(owner.id);
        await instance.registerMailPreviews?.();
      });
      mailWin = window;
      const me = currentIdentity();
      v.handle.setIdentity(me.pubkey, me.screenName || "");
      view = v.handle;
      return v;
    },
    {
      onQuit: (mailView) => {
        mailView.dispose();
      },
    },
  );

  function show(): Promise<void> {
    return ownTask(showMailbox());
  }
  async function showMailbox(): Promise<void> {
    await loadIdentity();
    if (isRetiring()) return;
    await app.show();
    if (isRetiring()) {
      await app.onQuit();
      return;
    }
    tray.ensure();
    wireBusOnce();
    if (!pageHideUnbind) {
      pageHideUnbind = onPageHide(() => {
        for (const entry of composeWindows.values()) retirement.own(flushDraft(entry));
      });
    }
    await refreshList();
    await refreshUnread();
    if (!isRetiring())
      retirement.own(connectMail().catch((e: unknown) => console.error("[mail] net start:", e)));
  }

  function wireBusOnce(): void {
    if (mailWatch) return;
    mailWatch = watchMail((change) => {
      retirement.own(onMailChange(change.kind, change.item?.envelope));
    });
  }

  // Compose windows follow the "peers" changes (their recipient label).
  const rosterListeners = new Set<() => void>();

  async function onMailChange(kind: string, envelope: MailEnvelope | undefined): Promise<void> {
    if (kind === "received") {
      if (envelope?.from) registerKnownPeer(envelope.from, envelope.fromName || "");
      await refreshUnread();
      if (app.isVisible() && currentFolder === "Inbox") await refreshList();
      busEmit("mail.received", {
        from: envelope?.from || "",
        subject: envelope?.subject || "",
        body: envelope?.body || "",
      });
    } else if (kind === "sent") {
      if (app.isVisible() && (currentFolder === "Outbox" || currentFolder === "Sent"))
        await refreshList();
    } else if (kind === "outbox") {
      if (app.isVisible() && currentFolder === "Outbox") await refreshList();
    } else if (kind === "peers") {
      for (const fn of rosterListeners) fn();
    }
  }

  async function selectFolder(folder: MailFolder): Promise<void> {
    currentFolder = folder;
    selectedId = null;
    selectedEnv = null;
    view?.clearPreview();
    preview?.clear();
    await refreshList();
  }

  async function refreshList(): Promise<void> {
    if (!view) return;
    currentList = await listFolder(currentFolder);
    view.showFolder(currentFolder, currentList, Date.now());
    for (const item of currentList) {
      if (item.envelope.from) registerKnownPeer(item.envelope.from, item.envelope.fromName || "");
      if (item.envelope.to) registerKnownPeer(item.envelope.to, item.envelope.toName || "");
    }
  }

  async function selectMessage(id: string): Promise<void> {
    selectedId = id;
    view?.setSelected(id);
    const item = currentList.find((x) => x.id === id);
    if (!item) {
      selectedEnv = null;
      view?.clearPreview();
      preview?.clear();
      return;
    }
    selectedEnv = item.envelope;
    view?.showPreview(item.envelope);
    const body = preview?.setBody(item.envelope);
    if (body) retirement.own(body);
    if (currentFolder === "Inbox" && !item.envelope.readAt) {
      await markRead(id);
      const read = { ...item, envelope: { ...item.envelope, readAt: Date.now() } };
      currentList = currentList.map((x) => (x.id === id ? read : x));
      selectedEnv = read.envelope;
      view?.setSelected(id);
      await refreshUnread();
    }
  }

  async function inspectSelectedSignature(): Promise<void> {
    if (!selectedId) return;
    const proof = await proofFor(selectedId);
    if (!proof) {
      const { alertDialog } = await import("../../sdk/system/dialog.ts");
      await alertDialog("This letter has no inspectable signature.", {
        title: "Signature Inspector",
      });
      return;
    }
    const { inspectProof } = await import("../../sdk/system/proof-inspector.ts");
    await inspectProof(proof);
  }

  function onReply(): Promise<void> | undefined {
    const env = selectedEnv;
    if (!env) return;
    return openCompose({
      to: env.from,
      toName: env.fromName,
      subject: replySubject(env.subject),
      body: replyBody(env, env.sentAt ? new Date(env.sentAt).toLocaleString() : ""),
    });
  }

  function onForward(): Promise<void> | undefined {
    const env = selectedEnv;
    if (!env) return;
    return openCompose({
      subject: forwardSubject(env.subject),
      body: forwardBody(env, env.sentAt ? new Date(env.sentAt).toLocaleString() : ""),
    });
  }

  async function onDelete(): Promise<void> {
    if (!selectedId) return;
    const path = await pathFor(selectedId);
    if (!path) return;
    try {
      await moveToTrash(path);
    } catch (e) {
      console.error("[mail] delete:", e);
      return;
    }
    selectedId = null;
    selectedEnv = null;
    view?.clearPreview();
    preview?.clear();
    await refreshList();
    await refreshUnread();
  }

  async function onFromClick(): Promise<void> {
    const pubkey = selectedEnv?.from || "";
    if (!isMailPubkey(pubkey)) return;
    const fromName = selectedEnv?.fromName || "";
    const ab = await import("../../sdk/system/contacts.ts");
    await ab.load();
    const existing = ab.findByMailPubkey(pubkey);
    const cardsMod = (await loadAppModule("cards")) as {
      show: (opts?: { focusCardId?: string }) => Promise<void>;
    };
    if (existing) {
      await cardsMod.show({ focusCardId: existing.id });
      return;
    }
    const name = await newCardDialog(
      `Save ${fromName || shortPub(pubkey)} to Address Book?`,
      fromName,
      mailWin,
    );
    if (name == null) return;
    const title = name || fromName || "(unnamed)";
    const card = await ab.upsert({ title, mailPubkey: pubkey });
    await cardsMod.show({ focusCardId: card.id });
  }

  async function refreshUnread(): Promise<void> {
    try {
      const inbox = await listFolder("Inbox");
      const unread = inbox.filter((x: MailItem) => !x.envelope.readAt).length;
      const outbox = await listFolder("Outbox");
      view?.setCounts(unread, outbox.length);
      tray.updateUnread(unread);
    } catch (e) {
      console.error("[mail] refreshUnread:", e);
    }
  }

  async function copyAddress(): Promise<void> {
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
      await writeText.call(clipboard, currentIdentity().pubkey);
    } catch (e) {
      console.error("[mail] copy:", e);
    }
  }

  // ── compose windows (per session, no cache) ─────────────────────────────────
  interface ComposeEntry {
    sessionId: string;
    win: Window;
    cview: ComposeViewHandle;
    draftId: string | null;
    msgId: string;
    toValue: string;
    saveTimer: ReturnType<typeof setTimeout> | null;
    dirty: boolean;
    sending: boolean;
    sent: boolean;
    discarded: boolean;
    rosterUnsub: (() => void) | null;
    /** The letter's program kind (openCompose's `kind`, or the reopened draft's). */
    kind: string | null;
  }
  const composeWindows = new Map<string, ComposeEntry>();
  let counter = 0;

  function openCompose(optsIn: Parameters<typeof mountCompose>[0] = {}): Promise<void> {
    return ownTask(mountCompose(optsIn));
  }
  async function mountCompose(
    optsIn: {
      to?: string;
      toName?: string;
      subject?: string;
      body?: string;
      draftId?: string;
      /** What the letter is, for the program that will read it (Atlas's
       *  "atlas-directions"): kept with the draft and sent with the letter. */
      kind?: string;
    } = {},
  ): Promise<void> {
    await loadIdentity();
    if (isRetiring()) return;
    const { to, toName, subject, body, draftId, kind } = optsIn;
    if (draftId) {
      for (const entry of composeWindows.values()) {
        if (entry.draftId === draftId) {
          showWindowGroup(entry.win);
          return;
        }
      }
    }
    const sessionId = "compose-" + String(++counter) + "-" + Date.now().toString(36);
    let entryRef: ComposeEntry | undefined;
    const { win, value } = await mountToolkitWindow(
      {
        app: "mail",
        title: "mail:" + sessionId,
        label: "New Message",
        minimized: true,
        width: 480,
        height: 380,
        isolated: true,
      },
      (window) =>
        buildComposeView(window, {
          onPickRecipient: (bounds) => entryRef && ownTask(openToPicker(entryRef, bounds)),
          onSubjectInput: () => {
            if (entryRef) scheduleAutosave(entryRef);
          },
          onBodyInput: () => {
            if (entryRef) scheduleAutosave(entryRef);
          },
          onDiscard: () => entryRef && ownTask(discard(entryRef)),
          onSend: () => entryRef && ownTask(send(entryRef)),
        }),
    );
    if (!value) throw new TypeError("Mail compose view was not constructed");
    const cview = value;
    if (isRetiring()) {
      cview.dispose();
      destroyWindowGroup(win);
      return;
    }
    const entry: ComposeEntry = {
      sessionId,
      win,
      cview,
      draftId: draftId || null,
      msgId: newMsgId(),
      toValue: "",
      saveTimer: null,
      dirty: false,
      sending: false,
      sent: false,
      discarded: false,
      rosterUnsub: null,
      kind: kind || null,
    };
    composeWindows.set(sessionId, entry);
    entryRef = entry;
    const onRoster = () => {
      refreshToLabel(entry);
    };
    rosterListeners.add(onRoster);
    entry.rosterUnsub = () => rosterListeners.delete(onRoster);
    cview.handle.setSubject(subject || "");
    cview.handle.setBody(body || "");
    if (to) {
      registerKnownPeer(to, toName || "");
      setRecipient(entry, to, toName || "");
    }
    if (draftId) await loadDraftInto(entry, draftId);
    if (isRetiring()) {
      cleanupCompose(entry);
      return;
    }
    onWindowClose(win, () => {
      retirement.own(
        flushDraft(entry, true).catch((e: unknown) => console.error("[mail] flush on close:", e)),
      );
      entry.rosterUnsub?.();
      entry.rosterUnsub = null;
      entry.cview.dispose();
      composeWindows.delete(entry.sessionId);
    });
    showWindowGroup(win);
    setTimeout(() => {
      if (!isRetiring() && !win.isClosed()) cview.handle.focusBody();
    }, 80);
  }

  function setRecipient(entry: ComposeEntry, pubkey: string, name: string): void {
    entry.toValue = pubkey || "";
    refreshToLabel(entry, name);
    scheduleAutosave(entry);
  }

  function refreshToLabel(entry: ComposeEntry, knownName?: string): void {
    const pubkey = entry.toValue || "";
    if (!pubkey) {
      entry.cview.handle.setRecipientLabel("Select recipient…");
      return;
    }
    let name = knownName;
    if (name === undefined) {
      const peer = getKnownPeers().find((p) => p.pubkey === pubkey);
      name = peer?.screenName || "";
    }
    entry.cview.handle.setRecipientLabel(
      name ? `${name} · ${pubkey.slice(0, 12)}…` : `${pubkey.slice(0, 12)}…`,
    );
  }

  async function openToPicker(
    entry: ComposeEntry,
    bounds: { left: number; bottom: number },
  ): Promise<void> {
    const me = currentIdentity();
    const ab = await import("../../sdk/system/contacts.ts");
    await ab.load();
    const bookEntries = ab
      .getAll()
      .filter((c): c is AddressBookCard & { mailPubkey: string } => !!c.mailPubkey)
      .sort((a, b) => (a.title || "").localeCompare(b.title || ""));
    const bookKeys = new Set(bookEntries.map((c) => c.mailPubkey.toLowerCase()));
    const peers = getKnownPeers()
      .filter((p) => !bookKeys.has((p.pubkey || "").toLowerCase()))
      .sort((a, b) => (b.lastSeen || 0) - (a.lastSeen || 0));

    const items: Menu[] = [];
    if (bookEntries.length > 0) {
      items.push(new Menu("Address Book").header());
      for (const c of bookEntries) {
        const name = c.title || "(unnamed)";
        items.push(
          new Menu(`${name} · ${c.mailPubkey.slice(0, 12)}…`).onClick(() => {
            setRecipient(entry, c.mailPubkey, name);
          }),
        );
      }
    }
    if (peers.length > 0) {
      items.push(new Menu(bookEntries.length > 0 ? "Other peers" : "Known peers").header());
      for (const p of peers) {
        const isSelf = p.pubkey === me.pubkey;
        const name = p.screenName || "(unnamed)";
        items.push(
          new Menu(`${name} · ${p.pubkey.slice(0, 12)}…${isSelf ? " — yourself" : ""}`).onClick(
            () => {
              setRecipient(entry, p.pubkey, p.screenName || "");
            },
          ),
        );
      }
    }
    if (bookEntries.length === 0 && peers.length === 0)
      items.push(new Menu("No known peers yet").header());
    items.push(new Menu().separator());
    items.push(new Menu("Paste pubkey…").onClick(() => ownTask(promptForPubkey(entry))));
    openContextMenu(
      bounds.left,
      bounds.bottom + 2,
      new Menu().replaceItems(items),
      desktopEnvironment(),
    );
  }

  async function promptForPubkey(entry: ComposeEntry): Promise<void> {
    // Sheets onto the COMPOSE window this recipient is being added to — the
    // mailbox window is `hideOnClose` and may not even be showing.
    const res = await pubkeyDialog(entry.win);
    if (!res) return;
    const hex = res.hex;
    if (!isMailPubkey(hex)) {
      entry.cview.handle.setStatus("invalid pubkey");
      return;
    }
    registerKnownPeer(hex, "");
    let name = "";
    if (res.saveName) {
      name = res.saveName;
      try {
        const ab = await import("../../sdk/system/contacts.ts");
        await ab.load();
        const existing = ab.findByMailPubkey(hex);
        if (existing) await ab.upsert({ id: existing.id, title: name });
        else await ab.upsert({ title: name, mailPubkey: hex });
      } catch (e) {
        console.warn("[mail] save to address book:", e);
      }
    }
    setRecipient(entry, hex, name);
  }

  function scheduleAutosave(entry: ComposeEntry): void {
    entry.dirty = true;
    if (entry.saveTimer) clearTimeout(entry.saveTimer);
    entry.saveTimer = setTimeout(() => {
      retirement.own(flushDraft(entry).catch((e: unknown) => console.error("[mail] autosave:", e)));
    }, AUTOSAVE_MS);
  }

  function draftOf(entry: ComposeEntry): MailDraft {
    return composeDraft({
      msgId: entry.msgId,
      to: entry.toValue,
      subject: entry.cview.handle.getSubject(),
      body: entry.cview.handle.getBody(),
      kind: entry.kind,
    });
  }

  async function flushDraft(entry: ComposeEntry, quiet = false): Promise<void> {
    if (entry.saveTimer) {
      clearTimeout(entry.saveTimer);
      entry.saveTimer = null;
    }
    if (entry.sent || entry.discarded || !entry.dirty) return;
    entry.draftId = await saveDraft(draftOf(entry), entry.draftId ?? undefined);
    entry.dirty = false;
    if (!quiet) entry.cview.handle.setStatus("draft saved " + new Date().toLocaleTimeString());
  }

  async function loadDraftInto(entry: ComposeEntry, draftId: string): Promise<void> {
    const env = (await readMessage(draftId))?.envelope;
    if (!env) return;
    entry.msgId = env.msgId || entry.msgId;
    entry.kind = env.kind || entry.kind;
    entry.cview.handle.setSubject(env.subject || "");
    entry.cview.handle.setBody(env.body || "");
    if (env.to) {
      registerKnownPeer(env.to, env.toName || "");
      setRecipient(entry, env.to, env.toName || "");
    }
  }

  async function discard(entry: ComposeEntry): Promise<void> {
    if (entry.draftId) {
      try {
        await removeById(entry.draftId);
      } catch (e) {
        console.warn("[mail] discard remove:", e);
      }
    }
    entry.discarded = true;
    entry.dirty = false;
    cleanupCompose(entry);
  }

  async function send(entry: ComposeEntry): Promise<void> {
    if (entry.sending) return;
    const to = (entry.toValue || "").trim();
    if (!isMailPubkey(to)) {
      entry.cview.handle.setStatus("choose or paste a recipient pubkey");
      return;
    }
    entry.sending = true;
    entry.cview.handle.setSending(true);
    entry.cview.handle.setStatus("queueing…");
    await flushDraft(entry);
    try {
      await sendMail({ ...draftOf(entry), to }, { draftId: entry.draftId ?? undefined });
    } catch (e) {
      entry.sending = false;
      entry.cview.handle.setSending(false);
      entry.cview.handle.setStatus(
        "could not send: " + (e instanceof Error ? e.message : String(e)),
      );
      return;
    }
    entry.sent = true;
    entry.cview.handle.setStatus("queued");
    cleanupCompose(entry);
  }

  function cleanupCompose(entry: ComposeEntry): void {
    entry.rosterUnsub?.();
    entry.rosterUnsub = null;
    if (entry.saveTimer) {
      clearTimeout(entry.saveTimer);
      entry.saveTimer = null;
    }
    // The compose view is done for good (sent / discarded): dispose its
    // content and remove the ad-hoc window itself — a view's dispose only
    // clears content, it does not close the frame (sdk/gui/view.ts).
    entry.cview.dispose();
    destroyWindowGroup(entry.win);
    composeWindows.delete(entry.sessionId);
  }

  // ── app instance ────────────────────────────────────────────────────────────
  function hide(): void {
    app.hide();
  }
  function isVisible(): boolean {
    return app.isVisible();
  }
  function openFile(entry: { path?: string; id?: string } | null | undefined): void {
    if (!entry?.path) {
      retirement.own(show());
      return;
    }
    if (entry.path.startsWith(`${appDataFolder("mail")}/Drafts/`) && entry.id) {
      retirement.own(openCompose({ draftId: entry.id }));
      return;
    }
    retirement.own(show());
  }
  function onQuit(): Promise<void> {
    if (quitReceipt) return quitReceipt;
    retiring = true;
    let primary: unknown;
    let failed = false;
    // Publish before cleanup callbacks can reenter. The drain starts after the
    // original eager cleanup sequence has admitted all of its native receipts.
    quitReceipt = Promise.resolve().then(async () => {
      try {
        await retirement.settled();
      } catch (cleanup) {
        if (failed) throw new AggregateError([primary, cleanup], "Mail shutdown failed");
        throw cleanup;
      }
      if (failed) throw primary;
    });
    try {
      for (const entry of composeWindows.values()) {
        retirement.own(
          flushDraft(entry, true).catch((e: unknown) => console.error("[mail] flush on quit:", e)),
        );
        cleanupCompose(entry);
      }
      mailWatch?.cancel();
      mailWatch = null;
      rosterListeners.clear();
      pageHideUnbind?.();
      pageHideUnbind = null;
      tray.dispose();
      const mailboxQuit = app.onQuit();
      if (mailboxQuit) retirement.own(mailboxQuit);
    } catch (error) {
      primary = error;
      failed = true;
    }
    return quitReceipt;
  }

  return { show, hide, isVisible, openFile, onQuit, openCompose };
}
