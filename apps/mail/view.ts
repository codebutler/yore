// Mail main-window view — the toolkit window for the singleton mailbox: the
// action toolbar (Compose/Reply/Forward/Delete), a resizable SplitView of the
// folder rail (a Sidebar with reactive unread/queued count badges) against a
// vertical SplitView of the message list (DataTable) over the preview pane, and
// a statusbar showing the local Mail address. The preview is retained end to
// end: mail-window.ts swaps either plain text or a registered custom-kind
// widget subtree (calendar invites) into its body slot. All folder/list/send/net logic
// lives in index.ts (it reads/writes the shared sdk/system/mail/internal/ services). Zero app CSS.

import {
  Box,
  Label,
  Span,
  Toolbar,
  ToolButton,
  Badge,
  Sidebar,
  DataTable,
  SplitView,
  EmptyState,
  Spacer,
  accentColor as accent,
  foregroundColor as fg,
  windowColor as bgWindow,
  Box as TableCellBox,
  Span as TableCellSpan,
  type SidebarGroup,
} from "../../sdk/gui/toolkit.ts";
import { computed, signal } from "../../sdk/std/signal.ts";
import { mountView } from "../../sdk/gui/view.ts";
import type { Window } from "../../sdk/gui/toolkit.ts";
import {
  fromText,
  relTime,
  shortPub,
  type MailItem,
  type MailEnvelope,
  type MailFolder,
} from "../../sdk/system/mail.ts";

const MAIL_FOLDERS: readonly MailFolder[] = ["Inbox", "Outbox", "Sent", "Drafts"];

export interface MailViewOpts {
  onCompose: () => void;
  onReply: () => void;
  onForward: () => void;
  onDelete: () => void;
  onSelectFolder: (folder: MailFolder) => void;
  onRowClick: (id: string) => void;
  onFromClick: () => void;
  onCopyAddress: () => void;
}

export interface MailViewHandle {
  root: Window;
  dispose(): void;
  /** Reflect the current folder (rebuilds columns — From/To header + Outbox
   *  status column change per folder) and the rows. */
  showFolder(folder: MailFolder, items: MailItem[], nowMs: number): void;
  setData(items: MailItem[]): void;
  /** The selected row id (drives the `.is-selected` rowClass) or null. */
  setSelected(id: string | null): void;
  setCounts(inbox: number, outbox: number): void;
  setIdentity(pubkey: string, screenName: string): void;
  showPreview(env: MailEnvelope): void;
  clearPreview(): void;
  previewBodyHost: Box;
}

function mailView(window: Window, opts: MailViewOpts): Omit<MailViewHandle, "dispose"> {
  const folderSig = signal<string>("Inbox");
  const selectedSig = signal<string | null>(null);
  const inboxCount = signal(0);
  const outboxCount = signal(0);
  let currentFolder = "Inbox";
  let nowMs = 0;

  // ── toolbar ───────────────────────────────────────────────────────────────
  const composeBtn = new ToolButton()
    .icon("pen-square")
    .tooltip("Compose new message")
    .onClick(() => opts.onCompose());
  const replyBtn = new ToolButton()
    .icon("undo")
    .tooltip("Reply")
    .enabled(false)
    .onClick(() => opts.onReply());
  const forwardBtn = new ToolButton()
    .icon("forward")
    .tooltip("Forward")
    .enabled(false)
    .onClick(() => opts.onForward());
  const deleteBtn = new ToolButton()
    .icon("delete")
    .tooltip("Delete")
    .enabled(false)
    .onClick(() => opts.onDelete());
  const toolbar = new Toolbar().children([composeBtn, replyBtn, forwardBtn, deleteBtn]);

  function setActionsEnabled(on: boolean): void {
    replyBtn.enabled(on);
    forwardBtn.enabled(on);
    deleteBtn.enabled(on);
  }

  // ── folder rail (Sidebar with reactive count badges) ────────────────────────
  const countBadge = (sig: () => number) =>
    new Badge()
      .bindText(computed(() => String(sig())))
      .bindHidden(computed(() => sig() === 0))
      .bg(accent(0.25))
      .color(fg(0.85));
  const folderGroups: SidebarGroup[] = [
    {
      items: [
        { id: "Inbox", label: "Inbox", trailing: countBadge(() => inboxCount.get()) },
        { id: "Outbox", label: "Outbox", trailing: countBadge(() => outboxCount.get()) },
        { id: "Sent", label: "Sent" },
        { id: "Drafts", label: "Drafts" },
      ],
    },
  ];
  const folders = new Sidebar(folderGroups)
    .bindValue(folderSig)
    .onChange((value) => folderSig.set(value))
    .onChange((v) => {
      const folder = MAIL_FOLDERS.find((f) => f === v);
      if (folder) opts.onSelectFolder(folder);
    })
    .grow();
  const foldersSlot = new Box().flexCol().minH(0).bg(bgWindow());
  foldersSlot.child(folders);

  // ── message list ────────────────────────────────────────────────────────────
  const emptyShown = signal(false);
  const table = new DataTable<MailItem>().persist("mail.list");
  table.rowClass((r) => {
    const parts: string[] = [];
    if (r.id === selectedSig.get()) parts.push("is-selected");
    if (currentFolder === "Inbox" && !r.envelope.readAt) parts.push("is-unread");
    return parts.join(" ") || null;
  });
  table.onRowClick((r) => opts.onRowClick(r.id));
  const listEmpty = new EmptyState("No messages.", { overlay: true }).bindVisible(emptyShown);
  const listWrap = new Box().flexCol().grow().minH(0).relative().child(table);
  listWrap.child(listEmpty);

  function applyColumns(folder: MailFolder): void {
    const fromHeader = folder === "Inbox" ? "From" : "To";
    table.columns([
      {
        id: "from",
        header: fromHeader,
        sortable: true,
        width: 160,
        accessor: (r) => fromText(r, folder),
      },
      {
        id: "subject",
        header: "Subject",
        sortable: true,
        width: 280,
        accessor: (r) => r.envelope.subject || "",
        cell: (r) => {
          const label = new TableCellSpan(r.envelope.subject || "(no subject)");
          if (folder !== "Outbox") return label;
          const attempts = r.envelope.attempts;
          return new TableCellBox()
            .flexRow()
            .gap(6)
            .items("center")
            .children([
              label,
              new TableCellSpan(attempts > 0 ? "attempts: " + attempts : "queued")
                .size(11)
                .color(fg(0.5)),
            ]);
        },
      },
      {
        id: "received",
        header: "Received",
        sortable: true,
        width: 120,
        accessor: (r) => r.envelope.sentAt || 0,
        cell: (r) => relTime(r.envelope.sentAt, nowMs),
      },
    ]);
  }

  // ── preview pane ────────────────────────────────────────────────────────────
  const headLabel = (t: string) => new Span().text(t).weight(700).color(fg(0.7));
  const fromValue = new Span()
    .cursor("pointer")
    .color(accent())
    .onClick(() => opts.onFromClick());
  const toValue = new Span();
  const subjValue = new Span();
  const timeValue = new Label().size(12).color(fg(0.55));
  const previewBodyHost = new Box().grow().minH(0).scroll().preWrap().wordBreak("break-word");
  const previewContent = new Box()
    .flexCol()
    .gap(4)
    .grow()
    .minH(0)
    .p(10)
    .children([
      new Box().children([headLabel("From: "), fromValue]),
      new Box().children([headLabel("To: "), toValue]),
      new Box().children([headLabel("Subject: "), subjValue]),
      timeValue,
      new Box().h(1).bg(accent(0.25)).marginY(6),
      previewBodyHost,
    ]);
  const previewEmpty = new EmptyState("Select a message to preview.");
  const previewShown = signal(false);
  previewContent.bindVisible(previewShown);
  previewEmpty.bindVisible(computed(() => !previewShown.get()));
  const preview = new Box().flexCol().grow().minH(0).relative().selectable();
  preview.child(previewEmpty);
  preview.child(previewContent);

  // ── layout: folders | (list / preview) ──────────────────────────────────────
  const listOverPreview = new SplitView(listWrap, preview, {
    mode: "px",
    axis: "y",
    persistKey: "mail.list.h",
    defaultPx: 200,
    min: 80,
    max: 600,
  });
  const main = new SplitView(foldersSlot, listOverPreview, {
    mode: "px",
    axis: "x",
    persistKey: "mail.folders.w",
    defaultPx: 140,
    min: 100,
    max: 360,
  });

  // ── statusbar (identity) ─────────────────────────────────────────────────────
  const idValue = new Span()
    .cursor("pointer")
    .color(fg(0.85))
    .ellipsis()
    .onClick(() => opts.onCopyAddress());
  const copyBtn = new ToolButton()
    .icon("copy")
    .tooltip("Copy full pubkey")
    .onClick(() => opts.onCopyAddress());
  const statusbar = new Box()
    .flexRow()
    .items("center")
    .gap(6)
    .minH(26)
    .padX(10)
    .padY(4)
    .borderTop(accent(0.3))
    .bg(accent(0.06))
    .size(14)
    .color(fg(0.5))
    .children([new Span().text("Your address:").color(fg(0.6)), idValue, new Spacer(), copyBtn]);

  const root = window;
  root.flexCol().fill().bg(bgWindow()).color(fg()).children([toolbar, main, statusbar]);

  applyColumns("Inbox");

  return {
    root,
    showFolder: (folder, items, now) => {
      currentFolder = folder;
      nowMs = now;
      folderSig.set(folder);
      applyColumns(folder);
      table.data(items);
      emptyShown.set(items.length === 0);
    },
    setData: (items) => {
      table.data(items);
      emptyShown.set(items.length === 0);
    },
    setSelected: (id) => {
      selectedSig.set(id);
      table.refresh();
      setActionsEnabled(id != null);
    },
    setCounts: (inbox, outbox) => {
      inboxCount.set(inbox);
      outboxCount.set(outbox);
    },
    setIdentity: (pubkey, screenName) => {
      idValue.text(pubkey);
      void screenName;
    },
    showPreview: (env) => {
      fromValue.text((env.fromName || "") + " <" + shortPub(env.from) + ">");
      toValue.text((env.toName || "") + " <" + shortPub(env.to) + ">");
      subjValue.text(env.subject || "(no subject)");
      timeValue.text(env.sentAt ? new Date(env.sentAt).toLocaleString() : "");
      previewShown.set(true);
      setActionsEnabled(true);
    },
    clearPreview: () => {
      previewShown.set(false);
      setActionsEnabled(false);
    },
    previewBodyHost,
  };
}

export function buildMailView(window: Window, opts: MailViewOpts): MailViewHandle {
  return mountView(window, () => mailView(window, opts));
}
