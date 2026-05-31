// Mail — Outlook Express–style three-pane client (folders / list / preview).
// Phase 2 styling port: every className is gone — styling lives entirely
// in inline `style: {}` bags plus a single `styled(Box, …)` helper for
// the splitter divider (the only repeating shape, two orientation
// variants). The Table message list and the preview Webview stay
// imperative (refs + direct mutation in selectFolder/selectMessage) —
// Table's IDL setter API is set-columns/set-data, and the preview body
// is foreign HTML content piped into a sandboxed Webview via
// `iframe.srcdoc`.

import { createMutable, onMount, onCleanup } from "solid-js";
import {
  defineApp,
  Box,
  VStack,
  HStack,
  Label,
  Icon,
  Sidebar,
  Toolbar,
  ToolButton,
  Statusbar,
  Button,
  Empty,
  Table,
  Webview,
  styled,
} from "pc-ui";

import { tooltip } from "../../tooltip.js";
import { toggleAppVisibility } from "../../app-registry.js";
import { on as busOn } from "../../bus.js";
import { moveToTrash, pathFor } from "../../vfs/index.js";
import { listFolder, markRead, ensureAllFolders, seedDefaultsIfNeeded } from "../../mail/store.js";
import {
  start as startNet,
  registerKnownPeer,
  TOPIC_RECEIVED,
  TOPIC_SENT,
  TOPIC_OUTBOX,
} from "../../mail/net.js";
import { current as currentIdentity, loadOrCreate as loadIdentity } from "../../mail/identity.js";
import { getPreviewRenderer } from "../../mail/preview-renderers.js";
import { openCompose } from "./compose.js";
import { ensureTray, updateUnread } from "./tray.js";
import { wireSplitter } from "../../splitter.js";

const FOLDERS = ["Inbox", "Outbox", "Sent", "Drafts"];

// Splitter divider — the thin draggable bar between two resizable panes.
// Repeats with two orientation variants (vertical / horizontal); the
// styled() helper captures the shared base (hover tint + the
// .is-dragging state class js/splitter.js stamps during pointer
// capture) and each call site supplies the orientation-specific cursor.
const SplitterBase = styled(Box, {
  background: "transparent",
  flex: "0 0 4px",
  zIndex: 1,
  "&:hover, &.is-dragging": {
    background: "rgb(var(--c-accent) / 0.4)",
  },
});

// Base srcdoc styling for the preview Webview. Foreign content runs in
// a sandboxed iframe — adopted parent-shadow stylesheets can't reach it —
// so the typography and the few colors the body relies on are inlined
// here. Custom-kind renderers (calendar invites etc.) include their own
// markup; we wrap whatever the renderer produced in this base shell.
const PREVIEW_BASE_CSS = `
  :root { color-scheme: light dark; }
  html, body {
    margin: 0;
    padding: 0;
    background: transparent;
    color: inherit;
    font-family: 'VT323', monospace;
    font-size: 13px;
    line-height: 1.45;
    word-wrap: break-word;
  }
  body { padding: 4px 2px; }
  pre.mail-preview-text {
    margin: 0;
    white-space: pre-wrap;
    font-family: inherit;
    font-size: inherit;
    line-height: inherit;
  }
`;

function escapeHtml(s) {
  return String(s ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

// Render an envelope to an HTML string suitable for `iframe.srcdoc`.
// Custom-kind renderers (e.g. calendar-invite) mutate a host node
// imperatively — we run them into a detached div and capture the
// resulting innerHTML. Plain text falls back to a <pre> wrapper that
// preserves whitespace.
function envelopeToSrcdoc(env) {
  let bodyHtml;
  const renderer = env.kind ? getPreviewRenderer(env.kind) : null;
  if (renderer) {
    try {
      const sandbox = document.createElement("div");
      renderer(env, sandbox);
      bodyHtml = sandbox.innerHTML;
    } catch (e) {
      console.error("[mail] preview renderer threw:", e);
      bodyHtml = `<pre class="mail-preview-text">${escapeHtml(env.body || "")}</pre>`;
    }
  } else {
    bodyHtml = `<pre class="mail-preview-text">${escapeHtml(env.body || "")}</pre>`;
  }
  return `<!doctype html><html><head><meta charset="utf-8"><style>${PREVIEW_BASE_CSS}</style></head><body>${bodyHtml}</body></html>`;
}

function shortPub(p) {
  if (!p) return "";
  return p.slice(0, 12) + "…";
}

function relTime(ts) {
  if (!ts) return "";
  const diff = Date.now() - ts;
  const mins = Math.floor(diff / 60_000);
  if (mins < 1) return "just now";
  if (mins < 60) return mins + "m ago";
  const hrs = Math.floor(mins / 60);
  if (hrs < 24) return hrs + "h ago";
  const days = Math.floor(hrs / 24);
  if (days < 7) return days + "d ago";
  return new Date(ts).toLocaleDateString();
}

function Mail() {
  const me = currentIdentity();

  const state = createMutable({
    currentFolder: "Inbox",
    /** @type {Array<any>} */
    currentList: [],
    /** @type {string | null} */
    selectedId: null,
    /** @type {{ Inbox: number, Outbox: number }} */
    counts: { Inbox: 0, Outbox: 0 },
    hasSelection: false,
    copied: false,
    // Reactive header values + the From-link's pubkey/name backing the
    // address-book intent — exposing these on `state` keeps the header
    // labels declarative (Label({ text: () => state.previewFrom })).
    previewFrom: "",
    previewTo: "",
    previewSubject: "",
    previewTime: "",
    previewFromPubkey: "",
    previewFromName: "",
  });

  // Imperative refs — the Table message list needs `el.columns` /
  // `el.data` writes; the Webview needs `iframe.srcdoc` writes; the
  // splitter handles need their target's bounding rect.
  /** @type {any} */
  let listEl = null;
  /** @type {HTMLElement | null} */
  let listEmptyEl = null;
  /** @type {HTMLElement | null} */
  let previewEmptyEl = null;
  /** @type {HTMLElement | null} */
  let previewContentEl = null;
  /** @type {HTMLIFrameElement | null} */
  let previewBodyEl = null;
  /** @type {HTMLElement | null} */
  let foldersEl = null;
  /** @type {HTMLElement | null} */
  let listWrapEl = null;

  /** @type {Array<() => void>} */
  const busUnsubs = [];
  let copyResetTimer = /** @type {ReturnType<typeof setTimeout>|null} */ (null);

  // ── helpers ────────────────────────────────────────────────────────

  function fromText(item) {
    return state.currentFolder === "Inbox"
      ? item.envelope.fromName || shortPub(item.envelope.from)
      : "To: " + (item.envelope.toName || shortPub(item.envelope.to));
  }

  function ensureListColumns() {
    if (!listEl) return;
    const folder = state.currentFolder;
    if (listEl._columnsWiredFor === folder) return;
    listEl._columnsWiredFor = folder;
    const fromHeader = folder === "Inbox" ? "From" : "To";
    listEl.columns = [
      {
        id: "from",
        header: fromHeader,
        sortable: true,
        width: 160,
        accessor: (r) => fromText(r),
      },
      {
        id: "subject",
        header: "Subject",
        sortable: true,
        width: 280,
        accessor: (r) => r.envelope.subject || "",
        cell: (r) => {
          const wrap = document.createElement("span");
          wrap.appendChild(document.createTextNode(r.envelope.subject || "(no subject)"));
          if (folder === "Outbox") {
            // Outbox "queued" / "attempts: N" status chip — styled
            // inline (no external rule to chase).
            const status = document.createElement("span");
            status.style.display = "inline-block";
            status.style.marginLeft = "6px";
            status.style.fontSize = "10px";
            status.style.padding = "0 4px";
            status.style.background = "rgb(var(--c-accent) / 0.2)";
            status.style.borderRadius = "3px";
            status.textContent =
              r.envelope.attempts > 0 ? "attempts: " + r.envelope.attempts : "queued";
            wrap.appendChild(status);
          }
          return wrap;
        },
      },
      {
        id: "received",
        header: "Received",
        sortable: true,
        width: 120,
        accessor: (r) => r.envelope.sentAt || 0,
        cell: (r) => relTime(r.envelope.sentAt),
      },
    ];
    listEl.rowClass = (r) => {
      const parts = [];
      if (r.id === state.selectedId) parts.push("is-selected");
      if (folder === "Inbox" && !r.envelope.readAt) parts.push("is-unread");
      return parts.join(" ") || null;
    };
  }

  async function refreshList() {
    if (!listEl) return;
    const items = await listFolder(state.currentFolder);
    state.currentList = items;
    ensureListColumns();
    if (listEmptyEl) listEmptyEl.hidden = items.length > 0;
    listEl.data = items;
    for (const item of items) {
      if (item.envelope.from) registerKnownPeer(item.envelope.from, item.envelope.fromName || "");
      if (item.envelope.to) registerKnownPeer(item.envelope.to, item.envelope.toName || "");
    }
  }

  async function refreshUnread() {
    try {
      const inbox = await listFolder("Inbox");
      const inboxUnread = inbox.filter((x) => !x.envelope.readAt).length;
      const outbox = await listFolder("Outbox");
      state.counts = { Inbox: inboxUnread, Outbox: outbox.length };
      updateUnread(inboxUnread);
    } catch (e) {
      console.error("[mail] refreshUnread:", e);
    }
  }

  async function selectFolder(folder) {
    state.currentFolder = folder;
    state.selectedId = null;
    state.hasSelection = false;
    clearPreview();
    await refreshList();
  }

  function clearPreview() {
    if (previewEmptyEl) previewEmptyEl.hidden = false;
    if (previewContentEl) previewContentEl.hidden = true;
    if (previewBodyEl) previewBodyEl.srcdoc = "";
    state.previewFrom = "";
    state.previewTo = "";
    state.previewSubject = "";
    state.previewTime = "";
    state.previewFromPubkey = "";
    state.previewFromName = "";
  }

  function showPreview(env) {
    if (!previewEmptyEl || !previewContentEl || !previewBodyEl) return;
    previewEmptyEl.hidden = true;
    previewContentEl.hidden = false;
    state.previewFrom = (env.fromName || "") + " <" + shortPub(env.from) + ">";
    state.previewFromPubkey = env.from || "";
    state.previewFromName = env.fromName || "";
    state.previewTo = (env.toName || "") + " <" + shortPub(env.to) + ">";
    state.previewSubject = env.subject || "(no subject)";
    state.previewTime = new Date(env.sentAt).toLocaleString();
    // Foreign HTML body lives in the sandboxed Webview — see envelopeToSrcdoc.
    previewBodyEl.srcdoc = envelopeToSrcdoc(env);
  }

  async function selectMessage(id) {
    state.selectedId = id;
    state.hasSelection = true;
    listEl?.refresh();
    const item = state.currentList.find((x) => x.id === id);
    if (!item) {
      clearPreview();
      state.hasSelection = false;
      return;
    }
    showPreview(item.envelope);
    if (state.currentFolder === "Inbox" && !item.envelope.readAt) {
      await markRead(id);
      item.envelope.readAt = Date.now();
      listEl?.refresh();
      await refreshUnread();
    }
  }

  // ── toolbar actions ────────────────────────────────────────────────

  function onCompose() {
    openCompose().catch((e) => console.error("[mail] compose:", e));
  }

  function onReply() {
    const item = state.currentList.find((x) => x.id === state.selectedId);
    if (!item) return;
    const env = item.envelope;
    const quoted = (env.body || "")
      .split("\n")
      .map((l) => "> " + l)
      .join("\n");
    openCompose({
      to: env.from,
      toName: env.fromName,
      subject: env.subject?.startsWith("Re: ") ? env.subject : "Re: " + (env.subject || ""),
      body:
        "\n\nOn " +
        new Date(env.sentAt).toLocaleString() +
        ", " +
        (env.fromName || shortPub(env.from)) +
        " wrote:\n" +
        quoted,
    }).catch((e) => console.error("[mail] reply:", e));
  }

  function onForward() {
    const item = state.currentList.find((x) => x.id === state.selectedId);
    if (!item) return;
    const env = item.envelope;
    const header =
      "---------- Forwarded message ----------\nFrom: " +
      (env.fromName || "") +
      " <" +
      env.from +
      ">\nDate: " +
      new Date(env.sentAt).toLocaleString() +
      "\nSubject: " +
      (env.subject || "") +
      "\n\n";
    openCompose({
      subject: env.subject?.startsWith("Fwd: ") ? env.subject : "Fwd: " + (env.subject || ""),
      body: header + (env.body || ""),
    }).catch((e) => console.error("[mail] forward:", e));
  }

  async function onDelete() {
    const item = state.currentList.find((x) => x.id === state.selectedId);
    if (!item) return;
    const path = await pathFor(item.id);
    if (!path) return;
    try {
      await moveToTrash(path);
    } catch (e) {
      console.error("[mail] delete:", e);
      return;
    }
    state.selectedId = null;
    state.hasSelection = false;
    clearPreview();
    await refreshList();
    await refreshUnread();
  }

  async function onFromClick() {
    const pubkey = state.previewFromPubkey;
    if (!/^[0-9a-f]{64}$/.test(pubkey)) return;
    const fromName = state.previewFromName;
    const ab = await import("../../address-book.js");
    await ab.load();
    const existing = ab.findByMailPubkey(pubkey);
    const { loadAppModule } = await import("../../app-registry.js");
    const cardsMod = await loadAppModule("cards");
    if (existing) {
      await cardsMod.show({ focusCardId: existing.id });
      return;
    }
    const { customDialog } = await import("../../dialog.js");
    const body = document.createElement("div");
    const intro = document.createElement("div");
    intro.textContent = `Save ${fromName || shortPub(pubkey)} to Address Book?`;
    body.appendChild(intro);
    const nameRow = document.createElement("div");
    nameRow.style.marginTop = "8px";
    const lbl = document.createElement("label");
    lbl.textContent = "Name: ";
    const nameInput = document.createElement("input");
    nameInput.type = "text";
    nameInput.value = fromName || "";
    applyTextInputStyle(nameInput);
    nameInput.spellcheck = false;
    nameRow.appendChild(lbl);
    nameRow.appendChild(nameInput);
    body.appendChild(nameRow);
    setTimeout(() => nameInput.focus(), 0);
    const ok = await customDialog({
      title: "New card",
      body,
      okLabel: "Open Card",
      cancelLabel: "Cancel",
    });
    if (!ok) return;
    const title = nameInput.value.trim() || fromName || "(unnamed)";
    const card = await ab.upsert({ title, mailPubkey: pubkey });
    await cardsMod.show({ focusCardId: card.id });
  }

  async function copyAddress() {
    try {
      await navigator.clipboard.writeText(me.signingPubkey);
      state.copied = true;
      if (copyResetTimer) clearTimeout(copyResetTimer);
      copyResetTimer = setTimeout(() => {
        state.copied = false;
        copyResetTimer = null;
      }, 1200);
    } catch (e) {
      console.error("[mail] copy:", e);
    }
  }

  // ── lifecycle ──────────────────────────────────────────────────────

  // Bus subscriptions are registered synchronously so onCleanup can
  // always release them — otherwise a quit during the seed/refresh
  // async chain in onMount would land the busOn calls after onCleanup
  // had already run, leaking the closures over disposed `state`.
  busUnsubs.push(
    busOn(TOPIC_RECEIVED, async ({ envelope }) => {
      if (envelope?.from) registerKnownPeer(envelope.from, envelope.fromName || "");
      await refreshUnread();
      if (state.currentFolder === "Inbox") await refreshList();
    }),
  );
  busUnsubs.push(
    busOn(TOPIC_SENT, async () => {
      if (state.currentFolder === "Outbox" || state.currentFolder === "Sent")
        await refreshList();
    }),
  );
  busUnsubs.push(
    busOn(TOPIC_OUTBOX, async () => {
      if (state.currentFolder === "Outbox") await refreshList();
      await refreshUnread();
    }),
  );

  // Seed the welcome message in the Inbox on first launch. Idempotent
  // — guarded by localStorage so deleting it doesn't resurrect it.
  // Also kicks off network startup.
  onMount(async () => {
    try {
      const ident = await loadIdentity();
      await ensureAllFolders();
      await seedDefaultsIfNeeded(ident);
    } catch (e) {
      console.error("[mail] seed:", e);
    }

    ensureTray({ onClick: () => toggleAppVisibility("mail") });

    await refreshList();
    await refreshUnread();
    startNet().catch((e) => console.error("[mail] net start:", e));
  });

  onCleanup(() => {
    for (const un of busUnsubs) {
      try {
        un();
      } catch {}
    }
    busUnsubs.length = 0;
    if (copyResetTimer) clearTimeout(copyResetTimer);
  });


  // Sidebar sections (reactive — folder counts update on bus events).
  // No section header — Mail's folder list runs flush against the top
  // of the pane, matching Outlook Express's chrome.
  const sidebarSections = () => [
    {
      header: null,
      items: FOLDERS.map((f) => ({
        value: f,
        label: f,
        count: f === "Inbox" ? state.counts.Inbox || undefined :
               f === "Outbox" ? state.counts.Outbox || undefined : undefined,
      })),
    },
  ];

  // ── render ─────────────────────────────────────────────────────────

  return VStack(
    {
      style: {
        width: "100%",
        height: "100%",
        minWidth: 0,
        minHeight: 0,
        boxSizing: "border-box",
        background: "var(--bg-window)",
        color: "rgb(var(--c-fg))",
        fontFamily: "'VT323', monospace",
      },
    },
    Toolbar(
      { style: { fontSize: "12px" } },
      ToolButton(
        {
          title: "Compose new message",
          ref: (el) => {
            tooltip(el, "Compose new message");
            el.addEventListener("click", onCompose);
          },
        },
        Icon({ name: "px-pen-square" }),
      ),
      ToolButton(
        {
          title: "Reply",
          disabled: () => !state.hasSelection,
          ref: (el) => {
            tooltip(el, "Reply");
            el.addEventListener("click", onReply);
          },
        },
        Icon({ name: "px-undo" }),
      ),
      ToolButton(
        {
          title: "Forward",
          disabled: () => !state.hasSelection,
          ref: (el) => {
            tooltip(el, "Forward");
            el.addEventListener("click", onForward);
          },
        },
        Icon({ name: "px-forward" }),
      ),
      ToolButton(
        {
          title: "Delete",
          disabled: () => !state.hasSelection,
          ref: (el) => {
            tooltip(el, "Delete");
            el.addEventListener("click", onDelete);
          },
        },
        Icon({ name: "px-delete" }),
      ),
    ),
    HStack(
      {
        flex: "1 1 auto",
        style: {
          flexDirection: "row",
          minHeight: 0,
          overflow: "hidden",
        },
      },
      // Folders sidebar — wrapped in a Box so the splitter handle has a
      // sizable target (it writes `flex` on the box). The Sidebar widget
      // owns its own chrome (background, padding) — this wrapper just
      // carries the flex sizing + the border that separates it from the
      // splitter / list. On mobile, the wrapper collapses into a
      // horizontally-scrollable strip at the top.
      Box(
        {
          ref: (el) => {
            foldersEl = el;
          },
          style: {
            flex: "0 0 160px",
            borderRight: "1px solid rgb(var(--c-accent) / 0.3)",
            overflowY: "auto",
            minWidth: 0,
            padding: "4px 0",
            ":host([mobile]) &": {
              display: "flex",
              flexDirection: "row",
              overflowX: "auto",
              overflowY: "hidden",
              borderRight: 0,
              borderBottom: "1px solid rgb(var(--c-accent) / 0.3)",
              padding: 0,
            },
          },
        },
        Sidebar({
          sections: sidebarSections,
          value: () => state.currentFolder,
          onChange: (v) => {
            selectFolder(v).catch((e) => console.error("[mail] selectFolder:", e));
          },
        }),
      ),
      SplitterBase({
        style: {
          cursor: "var(--cursor-col-resize)",
          // Reserve a narrow visual gutter alongside the folder border.
          marginLeft: "-1px",
        },
        ref: (el) => {
          wireSplitter(el, {
            axis: "x",
            getSize: () => (foldersEl ? foldersEl.getBoundingClientRect().width : 0),
            setSize: (px) => {
              if (foldersEl) foldersEl.style.flex = `0 0 ${px}px`;
            },
            min: 100,
            max: 360,
            persistKey: "mail.folders.w",
          });
        },
      }),
      Box(
        {
          flex: "1 1 auto",
          style: {
            display: "flex",
            flexDirection: "column",
            minWidth: 0,
            minHeight: 0,
          },
        },
        // Wrap the message list + empty-state overlay in one positioned
        // box; the splitter resizes this whole box, and the empty-state
        // overlay anchors against it when there are no messages.
        Box(
          {
            ref: (el) => {
              listWrapEl = el;
            },
            style: {
              position: "relative",
              flex: "0 0 240px",
              minHeight: 0,
              display: "flex",
              flexDirection: "column",
              borderBottom: "1px solid rgb(var(--c-accent) / 0.35)",
            },
          },
          // Wrap the Table in a Box so the mail-specific row tinting
          // selectors (read = dim, unread = full strength, unread
          // From/Subject cells = accent, selected = boosted accent) ride
          // on the wrapper's emotion class. The Table widget hard-codes
          // its own host style; nesting these inside a wrapper sidesteps
          // that, and emotion's `&` resolves to the wrapper class so the
          // descendant selectors hit the table inside.
          // VT323 has no bold weight, so we lean on color contrast.
          Box(
            {
              style: {
                flex: "1 1 auto",
                minHeight: 0,
                display: "flex",
                flexDirection: "column",
                "& tbody tr td": { color: "rgb(var(--c-fg) / 0.65)" },
                "& tbody tr.is-unread td": { color: "rgb(var(--c-fg))" },
                "& tbody tr.is-unread td:nth-child(1), & tbody tr.is-unread td:nth-child(2)": {
                  color: "rgb(var(--c-accent))",
                },
                "& tbody tr.is-selected, & tbody tr.is-selected:hover": {
                  background: "rgb(var(--c-accent) / 0.28) !important",
                },
                "& tbody tr.is-selected td": { color: "rgb(var(--c-fg)) !important" },
              },
            },
            Table({
              persist: "mail.list",
              onRowClick: (detail) => {
                if (detail?.row?.id) {
                  selectMessage(detail.row.id).catch((err) =>
                    console.error("[mail] select:", err),
                  );
                }
              },
              ref: (el) => {
                listEl = el;
              },
            }),
          ),
          Empty({
            overlay: true,
            hidden: true,
            text: "No messages.",
            ref: (el) => {
              listEmptyEl = el;
              // cb-empty's default chrome layouts as a block; mail's
              // empty-state is anchored as a flex sibling to the table,
              // so override the flex behavior on the host element.
              el.style.flex = "0 0 auto";
            },
          }),
        ),
        SplitterBase({
          style: { cursor: "var(--cursor-row-resize)" },
          ref: (el) => {
            wireSplitter(el, {
              axis: "y",
              getSize: () => (listWrapEl ? listWrapEl.getBoundingClientRect().height : 0),
              setSize: (px) => {
                if (listWrapEl) listWrapEl.style.flex = `0 0 ${px}px`;
              },
              min: 80,
              max: 600,
              persistKey: "mail.list.h",
            });
          },
        }),
        Box(
          {
            style: {
              flex: "1 1 auto",
              overflow: "auto",
              padding: "10px 14px",
              minWidth: 0,
              minHeight: 0,
              display: "flex",
              flexDirection: "column",
              // Mail preview is copyable — opt back into selectable text
              // for the host AND all descendants (the app-wide reset in
              // css/base.css disables user-select on `*`, and replicating
              // .cb-selectable's "host + everything inside" coverage
              // needs `& *` here).
              userSelect: "text",
              "& *": { userSelect: "text" },
              ":host([mobile]) &": { padding: "12px 16px" },
            },
          },
          Empty({
            text: "Select a message to preview.",
            ref: (el) => {
              previewEmptyEl = el;
            },
          }),
          Box(
            {
              hidden: true,
              ref: (el) => {
                previewContentEl = el;
              },
              style: {
                flex: "1 1 auto",
                display: "flex",
                flexDirection: "column",
                minHeight: 0,
              },
            },
            Box(
              {
                style: {
                  fontSize: "12px",
                  lineHeight: 1.5,
                  flex: "0 0 auto",
                  ":host([mobile]) &": { fontSize: "14px" },
                },
              },
              // "From:" / "To:" / "Subject:" rows. Each row is a Box
              // (div) carrying inline Labels (spans) — the prompt is
              // bold + trailing-space, the value runs inline alongside.
              // labelRecipe stamps display:block on Labels by default;
              // we force display:inline on the prompt + value Labels
              // via the `inlineLabel` helper so prompt + value read as
              // one line.
              Box(
                {},
                MailHeaderKey("From:"),
                Label({
                  text: () => state.previewFrom,
                  onClick: () => {
                    onFromClick().catch((e) => console.error("[mail] from click:", e));
                  },
                  ref: (el) => {
                    el.style.display = "inline";
                    // From label flips between plain text and a dotted-
                    // underline "link" treatment based on whether the
                    // envelope has a pubkey. Solid effects let us track
                    // the reactive flag — install a small reactive
                    // updater via a getter dance through the closure
                    // (the state object is a Solid `createMutable`, so
                    // reads track inside any effect scope).
                    queueMicrotask(() => trackFromLinkStyle(el, state));
                  },
                }),
              ),
              Box(
                {},
                MailHeaderKey("To:"),
                Label({ text: () => state.previewTo, ref: inlineLabel }),
              ),
              Box(
                {},
                MailHeaderKey("Subject:"),
                Label({ text: () => state.previewSubject, ref: inlineLabel }),
              ),
              Label({
                text: () => state.previewTime,
                ref: (el) => {
                  el.style.display = "block";
                  el.style.fontSize = "11px";
                  el.style.opacity = "0.65";
                  el.style.marginTop = "2px";
                },
              }),
            ),
            // Foreign HTML content lives inside a sandboxed Webview;
            // srcdoc gets written in showPreview().
            Webview({
              style: {
                display: "block",
                width: "100%",
                boxSizing: "border-box",
                minHeight: "200px",
                flex: "1 1 auto",
                border: "none",
                borderTop: "1px solid rgb(var(--c-accent) / 0.25)",
                marginTop: "8px",
                paddingTop: "8px",
                background: "transparent",
              },
              ref: (el) => {
                previewBodyEl = /** @type {HTMLIFrameElement} */ (el);
              },
            }),
          ),
        ),
      ),
    ),
    Statusbar(
      { style: { gap: "8px" } },
      Box(
        {
          style: {
            display: "flex",
            alignItems: "center",
            gap: "6px",
            fontSize: "12px",
            minWidth: 0,
          },
        },
        Label({
          text: "Your address:",
          ref: (el) => {
            el.style.opacity = "0.6";
            el.style.whiteSpace = "nowrap";
            el.style.flex = "0 0 auto";
          },
        }),
        Label({
          text: me.signingPubkey,
          onClick: copyAddress,
          ref: (el) => {
            // The pubkey label is a click-to-copy "chip" — bordered,
            // monospace, ellipsis on overflow. Hover tint toggles the
            // background. Label doesn't accept `style:`, so style
            // imperatively on the ref.
            el.style.fontFamily = "'VT323', monospace";
            el.style.fontSize = "13px";
            el.style.padding = "2px 6px";
            el.style.background = "rgb(var(--c-accent) / 0.10)";
            el.style.border = "1px solid rgb(var(--c-accent) / 0.25)";
            el.style.cursor = "var(--cursor-pointer)";
            el.style.userSelect = "all";
            el.style.flex = "0 1 auto";
            el.style.minWidth = "0";
            el.style.overflow = "hidden";
            el.style.textOverflow = "ellipsis";
            el.style.whiteSpace = "nowrap";
            el.addEventListener("mouseenter", () => {
              el.style.background = "rgb(var(--c-accent) / 0.18)";
            });
            el.addEventListener("mouseleave", () => {
              el.style.background = "rgb(var(--c-accent) / 0.10)";
            });
            tooltip(
              el,
              me.screenName ? `${me.screenName} — click to copy` : "Click to copy",
            );
          },
        }),
        Button(
          {
            ariaLabel: "Copy address",
            disabled: () => state.copied,
            onClick: copyAddress,
            ref: (el) => {
              // Inline status-bar pill — override Button's recipe
              // height/padding to match the surrounding chrome height.
              el.style.height = "22px";
              el.style.minHeight = "0";
              el.style.padding = "0 8px";
              el.style.fontSize = "11px";
              el.style.flex = "0 0 auto";
              el.style.lineHeight = "1";
              tooltip(el, "Copy full pubkey");
            },
          },
          Icon({ name: "px-copy", hidden: () => state.copied }),
          Label({ text: () => (state.copied ? "Copied!" : "") }),
        ),
      ),
    ),
  );
}

// ── Inline helpers ────────────────────────────────────────────────────

// Bold inline label for the "Foo:" prompt at the start of each header
// row. Stamped as a plain Box(..., text) so the renderer creates a
// `<box>`-tagged element with the prompt as its only text child — no
// labelRecipe means no display:block default to fight, so the inline
// flow + bold + trailing space just work.
function MailHeaderKey(text) {
  return Box(
    {
      style: {
        display: "inline",
        fontWeight: "bold",
        marginRight: "0.35em",
      },
    },
    text,
  );
}

// Shared `ref` callback for header VALUE Labels — flip them to inline
// flow so prompt + value read as one line. Label's recipe stamps
// display:block by default; we override on the underlying <span>.
function inlineLabel(el) {
  el.style.display = "inline";
}

// Reactive style updater for the From-link label. Mail's state.previewFromPubkey
// flips when the user selects a message; when it's a valid pubkey, the
// From label takes on a dotted-underline link treatment + hover color.
// We use a Solid effect to keep the inline styles in sync with the
// reactive flag — but we can't import createEffect at top level without
// a Solid scope, so we attach a manual MutationObserver-free hook: a
// requestAnimationFrame loop is too heavy; instead, we track the
// reactive read inside createEffect using a dynamic import.
function trackFromLinkStyle(el, state) {
  // Dynamic import inside microtask: Solid's createEffect is already
  // active in the Mail() component's reactive root since we're being
  // called from inside the body render — re-using it here lets the
  // effect dispose with the rest of the app.
  import("solid-js")
    .then(({ createEffect }) => {
      createEffect(() => {
        const hasLink = !!state.previewFromPubkey;
        if (hasLink) {
          el.style.cursor = "var(--cursor-pointer)";
          el.style.textDecoration = "underline";
          el.style.textDecorationStyle = "dotted";
          el.style.textUnderlineOffset = "2px";
        } else {
          el.style.cursor = "";
          el.style.textDecoration = "";
          el.style.textDecorationStyle = "";
          el.style.textUnderlineOffset = "";
        }
      });
    })
    .catch(() => {});
}

// Apply the shared "in-dialog text field" inline styling. Used by the
// New-card dialog's name input (above) and by the compose dialog's
// paste-pubkey input (in compose.js).
export function applyTextInputStyle(input) {
  input.style.flex = "1 1 auto";
  input.style.minWidth = "0";
  input.style.height = "22px";
  input.style.padding = "0 6px";
  input.style.background = "var(--bg-window)";
  input.style.color = "rgb(var(--c-fg))";
  input.style.border = "1px solid rgb(var(--c-accent) / 0.4)";
  input.style.fontFamily = "'VT323', monospace";
  input.style.fontSize = "13px";
}

const factory = defineApp({
  id: "mail",
  title: "Mail",
  size: [720, 440],
  minWidth: 480,
  minHeight: 320,
  noResize: false,
  noMaximize: false,
  component: Mail,
});

// Wrap defineApp's create() so `openFile` can route a draft to compose
// without opening the main window (drafts open in their own compose
// sub-window), and so the registry-level `openCompose` intent stays
// callable. Same shape as Flick.
//
// `show()` ensures the identity record is loaded BEFORE the component
// mounts (the synchronous `currentIdentity()` call inside Mail() throws
// otherwise). loadIdentity is idempotent + concurrency-safe (shares an
// in-flight load promise) so multiple show()s before identity is cached
// don't race.
export function create() {
  const inst = factory.create();
  const origShow = inst.show;
  async function show() {
    // Identity must be cached BEFORE the component mounts — the
    // synchronous currentIdentity() call inside Mail() throws otherwise.
    // loadIdentity shares an in-flight promise across concurrent
    // callers, so multiple show()s are safe.
    await loadIdentity();
    await origShow();
  }
  return {
    ...inst,
    show,
    openFile: async (entry) => {
      if (!entry?.path) {
        await show();
        return;
      }
      if (entry.path.startsWith("/Home/Library/Mail/Drafts/")) {
        // Drafts open in compose sub-windows — don't open the main window.
        openCompose({ draftId: entry.id }).catch((e) => console.error("[mail] open draft:", e));
        return;
      }
      await show();
    },
    // openCompose stays exposed on the instance as the registry-level
    // "compose mail" intent. Other apps call
    // loadAppModule("mail").openCompose(...).
    openCompose,
  };
}
