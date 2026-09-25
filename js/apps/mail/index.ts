import { desktopEnvironment } from "../../../sdk/system/environment/internal/ui-environment.ts";
// Mail — the mailbox + compose windows on the sdk/gui toolkit. This file is the
// DOM-free lifecycle (the no-DOM gate): the singleton mailbox window (folder
// rail + message list + preview) and the per-session compose windows, both built
// from toolkit widgets (view.ts / compose-view.ts). The only DOM — the preview
// body's custom-kind renderer and the two rich dialogs — lives in the
// mail-window.ts driver. Pure logic is in sdk/system/mail/internal/mail-model.ts. The transport / store /
// identity / protocol are the shared sdk/system/mail/internal/ service dir (Calendar consumes it
// too) and stay .js. openCompose is re-exported as the registry-level "compose
// mail" intent (loadAppModule("mail").openCompose(...)).

import {
  toolkitApp,
  mountToolkitWindow,
  onWindowClose,
} from "../../../sdk/system/windows/toolkit-app.ts";
import type { Window } from "../../../sdk/gui/toolkit.ts";
import type { AddressBookCard } from "../../../sdk/system/contacts.ts";
import { showWindowGroup, destroyWindowGroup } from "../../../sdk/system/windows.ts";
import { toggleAppVisibility, loadAppModule } from "../../../sdk/system/apps.ts";
import { on as busOn, emit as busEmit } from "../../../sdk/system/bus.ts";
import {
  moveToTrash,
  pathFor,
  removeById,
  move as vfsMove,
  stat as vfsStat,
} from "../../../sdk/system/files.ts";
import { openContextMenu, type MenuItem } from "../../../sdk/gui/menu.ts";
import {
  listFolder,
  markRead,
  ensureAllFolders,
  seedDefaultsIfNeeded,
  writeMessage,
  updateEnvelope,
  readEnvelope,
} from "../../../sdk/system/mail/internal/store.ts";
import {
  start as startNet,
  registerKnownPeer,
  getKnownPeers,
  retryAllPending,
  TOPIC_RECEIVED,
  TOPIC_SENT,
  TOPIC_OUTBOX,
  TOPIC_ROSTER,
} from "../../../sdk/system/mail/internal/net.ts";
import {
  currentIdentity as loadedIdentity,
  publicIdentity as loadIdentity,
  type PublicIdentity,
} from "../../../sdk/system/identity.ts";
import { signEnvelopeAsMe, newMsgId } from "../../../sdk/system/mail/internal/protocol.ts";

/** The user's public identity; Mail's windows only open after show() loaded it. */
function currentIdentity(): PublicIdentity {
  const me = loadedIdentity();
  if (!me) throw new Error("identity not loaded");
  return me;
}
import { onPageHide } from "../../../sdk/platform/lifecycle.ts";
import { createMailTray } from "./tray.ts";
import { buildMailView, type MailViewHandle, type MailViewOpts } from "./view.ts";
import { buildComposeView, type ComposeViewHandle } from "./compose-view.ts";
import { createMailPreview, pubkeyDialog, newCardDialog, type MailPreview } from "./mail-window.ts";
import {
  shortPub,
  replySubject,
  forwardSubject,
  replyBody,
  forwardBody,
  isMailPubkey,
  type MailItem,
  type MailEnvelope,
} from "../../../sdk/system/mail/internal/mail-model.ts";

const AUTOSAVE_MS = 400;

export function create() {
  let view: MailViewHandle | undefined;
  let preview: MailPreview | undefined;
  let currentFolder = "Inbox";
  let currentList: MailItem[] = [];
  let selectedId: string | null = null;
  let selectedEnv: MailEnvelope | null = null;
  const busUnsubs: Array<() => void> = [];
  let busWired = false;
  let pageHideUnbind: (() => void) | null = null;
  const tray = createMailTray({ onClick: () => toggleAppVisibility("mail") });

  // ── main window ─────────────────────────────────────────────────────────────
  // The mailbox window, captured at mount so dialogs raised from it (add
  // recipient, save sender) open as sheets on it rather than screen modals.
  let mailWin: Window | null = null;
  function mailViewOpts(): MailViewOpts {
    return {
      onCompose: () => void openCompose(),
      onReply: () => onReply(),
      onForward: () => onForward(),
      onDelete: () => void onDelete(),
      onSelectFolder: (f) => void selectFolder(f),
      onRowClick: (id) => void selectMessage(id),
      onFromClick: () => void onFromClick(),
      onCopyAddress: () => void copyAddress(),
    };
  }

  const app = toolkitApp(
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
      preview = createMailPreview(v.previewBodyHost);
      mailWin = window;
      const me = currentIdentity();
      v.setIdentity(me.pubkey, me.screenName || "");
      view = v;
      return v;
    },
    {
      onQuit: (mailView) => mailView.dispose(),
    },
  );

  async function show(): Promise<void> {
    const me = await loadIdentity();
    await ensureAllFolders();
    await seedDefaultsIfNeeded(me);
    await app.show();
    tray.ensure();
    wireBusOnce();
    if (!pageHideUnbind) {
      pageHideUnbind = onPageHide(() => {
        for (const entry of composeWindows.values()) void flushDraft(entry);
      });
    }
    await refreshList();
    await refreshUnread();
    startNet().catch((e: unknown) => console.error("[mail] net start:", e));
  }

  function wireBusOnce(): void {
    if (busWired) return;
    busWired = true;
    busUnsubs.push(
      busOn(TOPIC_RECEIVED, async ({ envelope }: { envelope?: MailEnvelope }) => {
        if (envelope?.from) registerKnownPeer(envelope.from, envelope.fromName || "");
        await refreshUnread();
        if (app.isVisible() && currentFolder === "Inbox") await refreshList();
        busEmit("mail.received", {
          from: envelope?.from || "",
          subject: envelope?.subject || "",
          body: typeof envelope?.body === "string" ? envelope.body : "",
        });
      }),
    );
    busUnsubs.push(
      busOn(TOPIC_SENT, async () => {
        if (app.isVisible() && (currentFolder === "Outbox" || currentFolder === "Sent"))
          await refreshList();
      }),
    );
    busUnsubs.push(
      busOn(TOPIC_OUTBOX, async () => {
        if (app.isVisible() && currentFolder === "Outbox") await refreshList();
      }),
    );
  }

  async function selectFolder(folder: string): Promise<void> {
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
    preview?.setBody(item.envelope);
    if (currentFolder === "Inbox" && !item.envelope.readAt) {
      await markRead(id);
      item.envelope.readAt = Date.now();
      view?.setSelected(id);
      await refreshUnread();
    }
  }

  function onReply(): void {
    const env = selectedEnv;
    if (!env) return;
    void openCompose({
      to: env.from,
      toName: env.fromName,
      subject: replySubject(env.subject),
      body: replyBody(env, env.sentAt ? new Date(env.sentAt).toLocaleString() : ""),
    });
  }

  function onForward(): void {
    const env = selectedEnv;
    if (!env) return;
    void openCompose({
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
    const ab = await import("../../../sdk/system/contacts.ts");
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
    const nav = globalThis.navigator as { clipboard?: { writeText(s: string): Promise<void> } };
    try {
      await nav.clipboard?.writeText(currentIdentity().pubkey);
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
  }
  const composeWindows = new Map<string, ComposeEntry>();
  let counter = 0;

  async function openCompose(
    optsIn: {
      to?: string;
      toName?: string;
      subject?: string;
      body?: string;
      draftId?: string;
    } = {},
  ): Promise<void> {
    await loadIdentity();
    const { to, toName, subject, body, draftId } = optsIn;
    if (draftId) {
      for (const entry of composeWindows.values()) {
        if (entry.draftId === draftId) {
          showWindowGroup(entry.win);
          return;
        }
      }
    }
    const sessionId = "compose-" + ++counter + "-" + Date.now().toString(36);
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
          onPickRecipient: (bounds) => entryRef && openToPicker(entryRef, bounds),
          onSubjectInput: () => entryRef && scheduleAutosave(entryRef),
          onBodyInput: () => entryRef && scheduleAutosave(entryRef),
          onDiscard: () => entryRef && void discard(entryRef),
          onSend: () => entryRef && void send(entryRef),
        }),
    );
    const cview = value as ComposeViewHandle;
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
    };
    composeWindows.set(sessionId, entry);
    entryRef = entry;
    entry.rosterUnsub = busOn(TOPIC_ROSTER, () => refreshToLabel(entry));
    cview.setSubject(subject || "");
    cview.setBody(body || "");
    if (to) {
      registerKnownPeer(to, toName || "");
      setRecipient(entry, to, toName || "");
    }
    if (draftId) await loadDraftInto(entry, draftId);
    onWindowClose(win, () => {
      flushDraft(entry, true).catch((e) => console.error("[mail] flush on close:", e));
      entry.rosterUnsub?.();
      entry.rosterUnsub = null;
      entry.cview.dispose();
      composeWindows.delete(entry.sessionId);
    });
    showWindowGroup(win);
    setTimeout(() => cview.focusBody(), 80);
  }

  function setRecipient(entry: ComposeEntry, pubkey: string, name: string): void {
    entry.toValue = pubkey || "";
    refreshToLabel(entry, name);
    scheduleAutosave(entry);
  }

  function refreshToLabel(entry: ComposeEntry, knownName?: string): void {
    const pubkey = entry.toValue || "";
    if (!pubkey) {
      entry.cview.setRecipientLabel("Select recipient…");
      return;
    }
    let name = knownName;
    if (name === undefined) {
      const peer = getKnownPeers().find((p) => p.pubkey === pubkey);
      name = peer?.screenName || "";
    }
    entry.cview.setRecipientLabel(
      name ? `${name} · ${pubkey.slice(0, 12)}…` : `${pubkey.slice(0, 12)}…`,
    );
  }

  async function openToPicker(
    entry: ComposeEntry,
    bounds: { left: number; bottom: number },
  ): Promise<void> {
    const me = currentIdentity();
    const ab = await import("../../../sdk/system/contacts.ts");
    await ab.load();
    const bookEntries = ab
      .getAll()
      .filter((c): c is AddressBookCard & { mailPubkey: string } => !!c.mailPubkey)
      .sort((a, b) => (a.title || "").localeCompare(b.title || ""));
    const bookKeys = new Set(bookEntries.map((c) => c.mailPubkey.toLowerCase()));
    const peers = getKnownPeers()
      .filter((p) => !bookKeys.has((p.pubkey || "").toLowerCase()))
      .sort((a, b) => (b.lastSeen || 0) - (a.lastSeen || 0));

    const items: MenuItem[] = [];
    if (bookEntries.length > 0) {
      items.push({ header: "Address Book" });
      for (const c of bookEntries) {
        const name = c.title || "(unnamed)";
        items.push({
          label: `${name} · ${c.mailPubkey.slice(0, 12)}…`,
          action: () => setRecipient(entry, c.mailPubkey, name),
        });
      }
    }
    if (peers.length > 0) {
      items.push({ header: bookEntries.length > 0 ? "Other peers" : "Known peers" });
      for (const p of peers) {
        const isSelf = p.pubkey === me.pubkey;
        const name = p.screenName || "(unnamed)";
        items.push({
          label: `${name} · ${p.pubkey.slice(0, 12)}…${isSelf ? " — yourself" : ""}`,
          action: () => setRecipient(entry, p.pubkey, p.screenName || ""),
        });
      }
    }
    if (bookEntries.length === 0 && peers.length === 0)
      items.push({ header: "No known peers yet" });
    items.push({ separator: true });
    items.push({ label: "Paste pubkey…", action: () => void promptForPubkey(entry) });
    openContextMenu(bounds.left, bounds.bottom + 2, items, desktopEnvironment());
  }

  async function promptForPubkey(entry: ComposeEntry): Promise<void> {
    // Sheets onto the COMPOSE window this recipient is being added to — the
    // mailbox window is `hideOnClose` and may not even be showing.
    const res = await pubkeyDialog(entry.win);
    if (!res) return;
    const hex = res.hex;
    if (!isMailPubkey(hex)) {
      entry.cview.setStatus("invalid pubkey");
      return;
    }
    registerKnownPeer(hex, "");
    let name = "";
    if (res.saveName) {
      name = res.saveName;
      try {
        const ab = await import("../../../sdk/system/contacts.ts");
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
    entry.saveTimer = setTimeout(
      () => flushDraft(entry).catch((e) => console.error("[mail] autosave:", e)),
      AUTOSAVE_MS,
    );
  }

  function composeEnvelope(entry: ComposeEntry): MailEnvelope {
    const me = currentIdentity();
    return {
      v: 1,
      msgId: entry.msgId,
      from: me.pubkey,
      fromName: me.screenName || "",
      to: entry.toValue || "",
      toName: "",
      subject: entry.cview.getSubject() || "",
      body: entry.cview.getBody() || "",
      sentAt: Date.now(),
    };
  }

  async function flushDraft(entry: ComposeEntry, quiet = false): Promise<void> {
    if (entry.saveTimer) {
      clearTimeout(entry.saveTimer);
      entry.saveTimer = null;
    }
    if (entry.sent || entry.discarded || !entry.dirty) return;
    const envelope = composeEnvelope(entry);
    if (entry.draftId) {
      await updateEnvelope(entry.draftId, envelope);
    } else {
      const { id } = await writeMessage("Drafts", envelope);
      entry.draftId = id;
    }
    entry.dirty = false;
    if (!quiet) entry.cview.setStatus("draft saved " + new Date().toLocaleTimeString());
  }

  async function loadDraftInto(entry: ComposeEntry, draftId: string): Promise<void> {
    const env = await readEnvelope(draftId);
    if (!env) return;
    entry.msgId = env.msgId || entry.msgId;
    entry.cview.setSubject(env.subject || "");
    entry.cview.setBody(env.body || "");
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
      entry.cview.setStatus("choose or paste a recipient pubkey");
      return;
    }
    entry.sending = true;
    entry.cview.setSending(true);
    entry.cview.setStatus("queueing…");
    await flushDraft(entry);
    const envelope: MailEnvelope = {
      ...composeEnvelope(entry),
      to,
      attempts: 0,
      lastAttemptAt: 0,
    };
    envelope.sig = await signEnvelopeAsMe(envelope);
    if (entry.draftId) {
      await updateEnvelope(entry.draftId, envelope);
      const srcPath = await pathFor(entry.draftId);
      if (srcPath) {
        const sanitized =
          (envelope.subject || "(no subject)").replace(/[/\\:*?"<>|\n\r\t]+/g, " ").trim() ||
          "(no subject)";
        await vfsMove(srcPath, await uniqueOutboxPath(sanitized));
      }
    } else {
      await writeMessage("Outbox", envelope);
    }
    entry.sent = true;
    entry.cview.setStatus("queued");
    busEmit(TOPIC_OUTBOX);
    retryAllPending().catch((e: unknown) => console.error("[mail] kick retry:", e));
    cleanupCompose(entry);
  }

  async function uniqueOutboxPath(name: string): Promise<string> {
    const base = "/Home/Library/Mail/Outbox/" + name;
    if (!(await vfsStat(base).catch(() => null))) return base;
    for (let i = 2; i < 1000; i++) {
      const candidate = base + "-" + i;
      if (!(await vfsStat(candidate).catch(() => null))) return candidate;
    }
    return base;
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
    if (entry.win) destroyWindowGroup(entry.win);
    composeWindows.delete(entry.sessionId);
  }

  // ── app instance ────────────────────────────────────────────────────────────
  function hide(): void {
    app.hide();
  }
  function isVisible(): boolean {
    return app.isVisible();
  }
  function openFile(entry: { path?: string; id?: string }): void {
    if (!entry?.path) {
      void show();
      return;
    }
    if (entry.path.startsWith("/Home/Library/Mail/Drafts/") && entry.id) {
      void openCompose({ draftId: entry.id });
      return;
    }
    void show();
  }
  function onQuit(): void {
    for (const entry of composeWindows.values()) {
      void flushDraft(entry, true).catch((e) => console.error("[mail] flush on quit:", e));
      cleanupCompose(entry);
    }
    for (const un of busUnsubs) {
      try {
        un();
      } catch {
        /* ignore */
      }
    }
    busUnsubs.length = 0;
    pageHideUnbind?.();
    pageHideUnbind = null;
    tray.dispose();
    app.onQuit();
  }

  return { show, hide, isVisible, openFile, onQuit, openCompose };
}
