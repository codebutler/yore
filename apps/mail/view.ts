// Mail main-window view — the toolkit window for the singleton mailbox: the
// toolbar slot (Compose/Reply/Forward/Delete/View Signature), a resizable SplitView of the
// folder rail (a Sidebar with reactive unread/queued count badges) against a
// vertical SplitView of the message list (DataTable) over the preview pane, and
// a statusbar showing the local Mail address. The preview is retained end to
// end: mail-window.ts swaps either plain text or a registered custom-kind
// widget subtree (calendar invites) into its body slot. All folder/list/send/net logic
// lives in index.ts (it reads/writes the shared sdk/system/mail/internal/ services). Zero app CSS.

import {
  Box,
  Command,
  Badge,
  Icon,
  Sidebar,
  DataTable,
  SplitView,
  EmptyState,
  Spacer,
  each,
  accentColor as accent,
  foregroundColor as fg,
  windowColor as bgWindow,
  Box as TableCellBox,
  type SidebarGroup,
  Style,
  Text,
  Button,
} from "../../sdk/gui/toolkit.ts";
import { computed, signal } from "../../sdk/std/signal.ts";
import { mountView, type MountedView } from "../../sdk/gui/view.ts";
import { isMobile } from "../../sdk/system/environment.ts";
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
  onCompose: () => unknown;
  onReply: () => unknown;
  onForward: () => unknown;
  onDelete: () => unknown;
  onInspectSignature: () => unknown;
  onSelectFolder: (folder: MailFolder) => void;
  onRowClick: (id: string) => void;
  onFromClick: () => unknown;
  onCopyAddress: () => unknown;
}

export type MailViewHandle = MountedView<MailViewControls>;

interface MailViewControls {
  root: Window;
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

function mailView(window: Window, opts: MailViewOpts): MailViewControls {
  const mobile = isMobile();
  const mobileScreen = signal<"list" | "reader" | "folders">("list");
  const folderSig = signal<string>("Inbox");
  const selectedSig = signal<string | null>(null);
  const inboxCount = signal(0);
  const outboxCount = signal(0);
  let nowMs = 0;

  // ── commands and the toolbar slot ────────────────────────────────────────
  // Compose is always available; the other four act on the selected message.
  // Delete is a plain key, so it never fires while typing (a compose field
  // is another window; the preview is read-only text).
  const hasSelection = signal(false);
  const compose = new Command("mail.compose", "New Message")
    .icon("pen-square")
    .group("Message")
    .tooltip("Compose new message")
    .shortcut("mod+n")
    .onRun(() => opts.onCompose());
  // Delete answers Backspace too: the Mac key labelled delete reports
  // Backspace (Burst, Groove and Brush bind both). It is a plain-key command,
  // so it also runs from the folder rail; it moves the selected message to
  // the Trash, which is recoverable.
  const messageCommands: Array<[string, string, string, string, string[], () => unknown]> = [
    ["mail.reply", "Reply", "undo", "Reply", ["mod+r"], opts.onReply],
    ["mail.forward", "Forward", "forward", "Forward", [], opts.onForward],
    ["mail.delete", "Delete", "delete", "Delete", ["delete", "backspace"], opts.onDelete],
    [
      "mail.view-signature",
      "View Signature",
      "lock",
      "View Signature",
      [],
      opts.onInspectSignature,
    ],
  ];
  window.addCommand(compose);
  for (const [id, label, icon, tip, chords, run] of messageCommands) {
    const command = new Command(id, label)
      .icon(icon)
      .group("Message")
      .tooltip(tip)
      .bindEnabled(hasSelection)
      .onRun(() => run());
    const firstChord = chords[0];
    if (firstChord !== undefined) command.shortcut(firstChord, ...chords.slice(1));
    window.addCommand(command);
  }
  window.titleCommands([]);
  window.toolbar(
    ["mail.compose", "mail.reply", "mail.forward", "mail.delete", "mail.view-signature"],
    { id: "main" },
  );

  // ── folder rail (Sidebar with reactive count badges) ────────────────────────
  const countBadge = (sig: () => number) =>
    new Badge()
      .bindText(computed(() => String(sig())))
      .bindHidden(computed(() => sig() === 0))
      .background(accent(0.25))
      .foreground(fg(0.85));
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
    .onChange((value) => {
      folderSig.set(value);
    })
    .onChange((v) => {
      const folder = MAIL_FOLDERS.find((f) => f === v);
      if (folder) {
        opts.onSelectFolder(folder);
        if (mobile) mobileScreen.set("list");
      }
    })
    .grow();
  const foldersSlot = new Box().flexCol().minH(0).background(bgWindow());
  foldersSlot.child(folders);

  // ── message list ────────────────────────────────────────────────────────────
  const emptyShown = signal(false);
  const items = signal<MailItem[]>([]);
  function subjectCell(r: MailItem, folder: string) {
    const label = new Text(r.envelope.subject || "(no subject)").style("inline");
    if (folder !== "Outbox") return label;
    const attempts = r.envelope.attempts;
    return new TableCellBox()
      .flexRow()
      .gap(6)
      .items("center")
      .children([
        label,
        new Text(attempts > 0 ? "attempts: " + String(attempts) : "queued")
          .style("inline")
          .size(11)
          .foreground(fg(0.5)),
      ]);
  }
  const tableRows = computed(() => {
    const folder = MAIL_FOLDERS.find((f) => f === folderSig.get()) ?? "Inbox";
    const selected = selectedSig.get();
    return items.get().map((r) => ({
      id: r.id,
      cells: [fromText(r, folder), subjectCell(r, folder), relTime(r.envelope.sentAt, nowMs)],
      sortKeys: [fromText(r, folder), r.envelope.subject || "", r.envelope.sentAt || 0],
      selected: r.id === selected,
    }));
  });
  const table = new DataTable()
    .persist("mail.list")
    .bindData(tableRows)
    .rowSelection()
    .onRowClick(({ id }) => {
      opts.onRowClick(id);
    });
  const listEmpty = new EmptyState("No messages.", { overlay: true }).bindVisible(emptyShown);
  const listWrap = new Box().flexCol().grow().minH(0).relative().child(table);
  listWrap.child(listEmpty);

  function applyColumns(folder: MailFolder): void {
    const fromHeader = folder === "Inbox" ? "From" : "To";
    table.columns([
      { id: "from", header: fromHeader, sortable: true, width: 160 },
      { id: "subject", header: "Subject", sortable: true, width: 280 },
      { id: "received", header: "Received", sortable: true, width: 120 },
    ]);
  }

  // ── preview pane ────────────────────────────────────────────────────────────
  const headLabel = (t: string) =>
    new Text().style("inline").text(t).weight(700).foreground(fg(0.7));
  const fromValue = new Text()
    .style("inline")
    .cursor("pointer")
    .foreground(accent())
    .onClick(() => opts.onFromClick());
  const toValue = new Text().style("inline");
  const subjValue = new Text().style("inline");
  const timeValue = new Text().size(12).foreground(fg(0.55));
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
      new Box().h(1).background(accent(0.25)).marginY(6),
      previewBodyHost,
    ]);
  const previewEmpty = new EmptyState("Select a message to preview.");
  const previewShown = signal(false);
  previewContent.bindVisible(previewShown);
  previewEmpty.bindVisible(computed(() => !previewShown.get()));
  const preview = new Box().flexCol().grow().minH(0).relative().selectable();
  preview.child(previewEmpty);
  preview.child(previewContent);

  // ── statusbar (identity) ─────────────────────────────────────────────────────
  const idValue = new Text()
    .style("inline")
    .cursor("pointer")
    .foreground(fg(0.85))
    .minW(0)
    .ellipsis()
    .onClick(() => opts.onCopyAddress());
  const copyBtn = new Button()
    .look("tool")
    .icon("copy")
    .tooltip("Copy full pubkey")
    .onClick(() => opts.onCopyAddress());
  if (mobile) copyBtn.minW(36).h(36);
  const statusbar = new Box()
    .flexRow()
    .items("center")
    .gap(6)
    .minH(26)
    .padX(10)
    .padY(4)
    .borderTop(accent(0.3))
    .background(accent(0.06))
    .size(14)
    .foreground(fg(0.5))
    .children([
      new Text().style("inline").flexNone().text("Your address:").foreground(fg(0.6)),
      idValue,
      new Spacer(),
      copyBtn,
    ]);

  const root = window;
  if (mobile) {
    // Compact stacked message list (Sender + Subject + Date) with full-height
    // master → reader drill-down and a dedicated Folders switcher screen.
    const folderBtn = new Button()
      .look("ghost")
      .flexRow()
      .items("center")
      .gap(6)
      .minH(38)
      .padX(8)
      .onClick(() => {
        mobileScreen.set("folders");
      })
      .children([
        new Icon("folder").w(16).h(16),
        new Text().style("inline").weight(700).size(15).bindText(folderSig),
        new Icon("chevron-down").w(14).h(14).opacity(0.65),
      ]);
    const listHeader = new Box()
      .flexRow()
      .items("center")
      .gap(6)
      .padX(6)
      .padY(4)
      .flexNone()
      .background(accent(0.05))
      .borderBottom(accent(0.2))
      .children([folderBtn, new Spacer()]);

    const mobileRows = each(items, (r) => {
      const folder = MAIL_FOLDERS.find((f) => f === folderSig.get()) ?? "Inbox";
      const sender = fromText(r, folder);
      const subject = r.envelope.subject || "(no subject)";
      const time = relTime(r.envelope.sentAt, nowMs);
      const isSelected = computed(() => selectedSig.get() === r.id);
      const row = new Box()
        .flexCol()
        .gap(3)
        .padX(12)
        .padY(10)
        .minH(56)
        .minW(0)
        .wFull()
        .cursor("pointer")
        .borderBottom(accent(0.16))
        .bindSelected(isSelected)
        .selectedStyle(new Style().background(accent(0.16)))
        .children([
          new Box()
            .flexRow()
            .items("center")
            .gap(8)
            .minW(0)
            .children([
              new Text(sender)
                .style("inline")
                .weight(700)
                .size(15)
                .grow()
                .minW(0)
                .nowrap()
                .ellipsis(),
              new Text(time).style("inline").flexNone().size(12).foreground(fg(0.55)),
            ]),
          new Box()
            .flexRow()
            .items("center")
            .gap(6)
            .minW(0)
            .children([
              new Text(subject)
                .style("inline")
                .size(14)
                .foreground(fg(0.8))
                .grow()
                .minW(0)
                .nowrap()
                .ellipsis(),
              ...(folder === "Outbox"
                ? [
                    new Text(
                      r.envelope.attempts > 0
                        ? `attempts: ${String(r.envelope.attempts)}`
                        : "queued",
                    )
                      .style("inline")
                      .flexNone()
                      .size(11)
                      .foreground(fg(0.5)),
                  ]
                : []),
            ]),
        ])
        .onClick(() => {
          opts.onRowClick(r.id);
          mobileScreen.set("reader");
        });
      return row;
    })
      .flexCol()
      .grow()
      .minH(0)
      .minW(0)
      .scrollY();

    const mobileListEmpty = new EmptyState("No messages.", { overlay: true }).bindVisible(
      emptyShown,
    );
    const mobileListScreen = new Box()
      .flexCol()
      .grow()
      .minH(0)
      .minW(0)
      .bindVisible(computed(() => mobileScreen.get() === "list"))
      .children([
        listHeader,
        new Box()
          .flexCol()
          .grow()
          .minH(0)
          .minW(0)
          .relative()
          .children([mobileRows, mobileListEmpty]),
      ]);

    const backToListBtn = new Button()
      .look("ghost")
      .flexRow()
      .items("center")
      .gap(4)
      .minH(38)
      .padX(8)
      .ariaLabel("Back to messages")
      .children([new Icon("chevron-left").w(16).h(16), new Text("Back").style("inline").size(14)])
      .onClick(() => {
        mobileScreen.set("list");
      });
    const quickReplyBtn = new Button()
      .look("ghost")
      .flexRow()
      .items("center")
      .gap(4)
      .minH(38)
      .padX(8)
      .ariaLabel("Reply")
      .children([new Icon("undo").w(16).h(16), new Text("Reply").style("inline").size(14)])
      .onClick(() => opts.onReply());
    const quickDeleteBtn = new Button()
      .look("ghost")
      .minW(38)
      .minH(38)
      .padX(8)
      .ariaLabel("Delete message")
      .tooltip("Delete")
      .child(new Icon("delete").w(16).h(16))
      .onClick(() => opts.onDelete());
    const readerHeader = new Box()
      .flexRow()
      .items("center")
      .gap(4)
      .padX(6)
      .padY(4)
      .flexNone()
      .background(accent(0.05))
      .borderBottom(accent(0.2))
      .children([backToListBtn, new Spacer(), quickReplyBtn, quickDeleteBtn]);
    const mobileReaderScreen = new Box()
      .flexCol()
      .grow()
      .minH(0)
      .minW(0)
      .bindVisible(computed(() => mobileScreen.get() === "reader"))
      .children([readerHeader, preview]);

    const foldersHeader = new Box()
      .flexRow()
      .items("center")
      .gap(6)
      .padX(6)
      .padY(4)
      .flexNone()
      .background(accent(0.05))
      .borderBottom(accent(0.2))
      .children([
        new Button()
          .look("ghost")
          .flexRow()
          .items("center")
          .gap(4)
          .minH(38)
          .padX(8)
          .children([
            new Icon("chevron-left").w(16).h(16),
            new Text("Back").style("inline").size(14),
          ])
          .onClick(() => {
            mobileScreen.set("list");
          }),
        new Text("Folders").style("inline").weight(700).size(15),
      ]);
    const mobileFoldersScreen = new Box()
      .flexCol()
      .grow()
      .minH(0)
      .minW(0)
      .bindVisible(computed(() => mobileScreen.get() === "folders"))
      .children([foldersHeader, foldersSlot.grow()]);

    root
      .flexCol()
      .fill()
      .background(bgWindow())
      .foreground(fg())
      .children([mobileListScreen, mobileReaderScreen, mobileFoldersScreen, statusbar]);
  } else {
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
    root.flexCol().fill().background(bgWindow()).foreground(fg()).children([main, statusbar]);
  }

  applyColumns("Inbox");

  return {
    root,
    showFolder: (folder, list, now) => {
      nowMs = now;
      folderSig.set(folder);
      applyColumns(folder);
      items.set(list);
      emptyShown.set(list.length === 0);
    },
    setData: (list) => {
      items.set(list);
      emptyShown.set(list.length === 0);
    },
    setSelected: (id) => {
      selectedSig.set(id);
      hasSelection.set(id != null);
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
      hasSelection.set(true);
    },
    clearPreview: () => {
      previewShown.set(false);
      hasSelection.set(false);
      if (mobile) mobileScreen.set("list");
    },
    previewBodyHost,
  };
}

export function buildMailView(window: Window, opts: MailViewOpts): MailViewHandle {
  return mountView(window, () => mailView(window, opts));
}
