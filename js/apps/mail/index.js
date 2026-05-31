// Mail — Outlook Express–style three-pane client (folders / list / preview).
// Real-port to pc-ui: defineApp factory, Solid `createMutable` reactive
// state, declarative shell via the pc-ui widget catalog (Box / VStack /
// HStack / Label / Icon / Sidebar / Toolbar / Statusbar / Table / Webview /
// Empty / Button). The Table message list and the preview Webview stay
// imperative (refs + direct mutation in selectFolder/selectMessage) —
// Table's IDL setter API is set-columns/set-data, and the preview body is
// foreign HTML content piped into a sandboxed Webview via `iframe.srcdoc`.

import { createMutable, onMount, onCleanup } from "solid-js";
import {
  defineApp,
  importCss,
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

// Same per-URL-cached sheets the compose sub-window adopts (importCss
// dedupes by URL). The Table widget owns its own styling now (per-window
// emotion css() for declarative `Table()` calls — Mail's message list is
// pure declarative), so no cb-table.css adoption is needed here.
const styleSheet = importCss(import.meta.url, "./style.css");

const FOLDERS = ["Inbox", "Outbox", "Sent", "Drafts"];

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
            const status = document.createElement("span");
            status.className = "mail-list-status";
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
    nameInput.className = "mail-compose-paste-name";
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

  // Seed the welcome message in the Inbox on first launch. Idempotent
  // — guarded by localStorage so deleting it doesn't resurrect it.
  // Also kicks off network startup.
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
    { className: "mail-body" },
    Toolbar(
      { className: "mail-toolbar" },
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
      { className: "mail-main", flex: "1 1 auto" },
      // Folders sidebar — wrapped in a Box so the splitter handle has a
      // sizable target (it writes `flex` on the box).
      Box(
        {
          className: "mail-folders",
          ref: (el) => {
            foldersEl = el;
          },
        },
        Sidebar({
          className: "mail-folders-sidebar",
          sections: sidebarSections,
          value: () => state.currentFolder,
          onChange: (v) => {
            selectFolder(v).catch((e) => console.error("[mail] selectFolder:", e));
          },
        }),
      ),
      Box({
        className: "mail-splitter mail-splitter-v",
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
        { className: "mail-right", flex: "1 1 auto" },
        Box(
          {
            className: "mail-list-wrap",
            ref: (el) => {
              listWrapEl = el;
            },
          },
          Table({
            className: "mail-list",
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
          Empty({
            className: "mail-list-empty",
            overlay: true,
            hidden: true,
            text: "No messages.",
            ref: (el) => {
              listEmptyEl = el;
            },
          }),
        ),
        Box({
          className: "mail-splitter mail-splitter-h",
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
          { className: "mail-preview cb-selectable" },
          Empty({
            className: "mail-preview-empty",
            text: "Select a message to preview.",
            ref: (el) => {
              previewEmptyEl = el;
            },
          }),
          Box(
            {
              className: "mail-preview-content",
              hidden: true,
              ref: (el) => {
                previewContentEl = el;
              },
            },
            Box(
              { className: "mail-preview-headers" },
              Box(
                {},
                Label({ text: "From:", className: "mail-preview-key" }),
                Label({
                  text: () => state.previewFrom,
                  className: () =>
                    state.previewFromPubkey
                      ? "mail-preview-from mail-preview-from-link"
                      : "mail-preview-from",
                  onClick: () => {
                    onFromClick().catch((e) => console.error("[mail] from click:", e));
                  },
                }),
              ),
              Box(
                {},
                Label({ text: "To:", className: "mail-preview-key" }),
                Label({
                  text: () => state.previewTo,
                  className: "mail-preview-to",
                }),
              ),
              Box(
                {},
                Label({ text: "Subject:", className: "mail-preview-key" }),
                Label({
                  text: () => state.previewSubject,
                  className: "mail-preview-subject",
                }),
              ),
              Label({
                text: () => state.previewTime,
                className: "mail-preview-time",
              }),
            ),
            // Foreign HTML content lives inside a sandboxed Webview;
            // srcdoc gets written in showPreview().
            Webview({
              className: "mail-preview-body",
              ref: (el) => {
                previewBodyEl = /** @type {HTMLIFrameElement} */ (el);
              },
            }),
          ),
        ),
      ),
    ),
    Statusbar(
      { className: "mail-statusbar" },
      Box(
        { className: "mail-identity" },
        Label({ text: "Your address:", className: "mail-identity-label" }),
        Label({
          text: me.signingPubkey,
          className: "mail-identity-value",
          ref: (el) => {
            tooltip(
              el,
              me.screenName ? `${me.screenName} — click to copy` : "Click to copy",
            );
          },
          onClick: copyAddress,
        }),
        Button(
          {
            className: "mail-btn mail-identity-copy",
            ariaLabel: "Copy address",
            disabled: () => state.copied,
            onClick: copyAddress,
            ref: (el) => {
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

const factory = defineApp({
  id: "mail",
  title: "Mail",
  size: [720, 440],
  minWidth: 480,
  minHeight: 320,
  noResize: false,
  noMaximize: false,
  styles: [styleSheet],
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
