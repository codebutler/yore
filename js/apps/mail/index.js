// Mail — Outlook Express–style three-pane client (folders / list / preview).
// Real-port to pc-ui: defineApp factory, Solid `createMutable` reactive
// state, declarative shell via `h()` + Sidebar / Toolbar / Statusbar
// widgets. The cb-table message list and the preview body stay imperative
// (refs + direct mutation in selectFolder/selectMessage) — cb-table's API
// is set-columns/set-data, and the preview body must rebuild via the
// `getPreviewRenderer` registry into a container we own, so reactive
// child trees there don't pay off.

import { createMutable, onMount, onCleanup } from "solid-js";
import {
  defineApp,
  importCss,
  h,
  VStack,
  HStack,
  Sidebar,
  Toolbar,
  ToolButton,
  Statusbar,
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
// dedupes by URL). cb-table is not self-contained — adopt its CSS into
// the shadow alongside Mail's own stylesheet.
const styleSheet = importCss(import.meta.url, "./style.css");
const tableSheet = importCss(import.meta.url, "../../../css/cb-table.css");

const FOLDERS = ["Inbox", "Outbox", "Sent", "Drafts"];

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
  });

  // Imperative refs — the cb-table message list and the preview body
  // are filled by createEffect.
  /** @type {any} */
  let listEl = null;
  /** @type {HTMLElement | null} */
  let listEmptyEl = null;
  /** @type {HTMLElement | null} */
  let previewEmptyEl = null;
  /** @type {HTMLElement | null} */
  let previewContentEl = null;
  /** @type {HTMLElement | null} */
  let previewFromEl = null;
  /** @type {HTMLElement | null} */
  let previewToEl = null;
  /** @type {HTMLElement | null} */
  let previewSubjectEl = null;
  /** @type {HTMLElement | null} */
  let previewTimeEl = null;
  /** @type {HTMLElement | null} */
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
  }

  function showPreview(env) {
    if (!previewEmptyEl || !previewContentEl || !previewFromEl || !previewToEl ||
        !previewSubjectEl || !previewTimeEl || !previewBodyEl) return;
    previewEmptyEl.hidden = true;
    previewContentEl.hidden = false;
    previewFromEl.textContent = (env.fromName || "") + " <" + shortPub(env.from) + ">";
    previewFromEl.dataset.pubkey = env.from || "";
    previewFromEl.dataset.fromName = env.fromName || "";
    previewFromEl.classList.toggle("mail-preview-from-link", !!env.from);
    previewToEl.textContent = (env.toName || "") + " <" + shortPub(env.to) + ">";
    previewSubjectEl.textContent = env.subject || "(no subject)";
    previewTimeEl.textContent = new Date(env.sentAt).toLocaleString();
    // Custom-kind renderer (e.g. calendar-invite). The renderer owns the
    // body's DOM — Mail just hands over the container and the envelope.
    const renderer = env.kind ? getPreviewRenderer(env.kind) : null;
    previewBodyEl.replaceChildren();
    if (renderer) {
      try {
        renderer(env, previewBodyEl);
      } catch (e) {
        console.error("[mail] preview renderer threw:", e);
        previewBodyEl.textContent = env.body || "";
      }
    } else {
      previewBodyEl.textContent = env.body || "";
    }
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
    if (!previewFromEl) return;
    const pubkey = previewFromEl.dataset.pubkey || "";
    if (!/^[0-9a-f]{64}$/.test(pubkey)) return;
    const fromName = previewFromEl.dataset.fromName || "";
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
        h("span", { class: "px-icon px-pen-square" }),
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
        h("span", { class: "px-icon px-undo" }),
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
        h("span", { class: "px-icon px-forward" }),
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
        h("span", { class: "px-icon px-delete" }),
      ),
    ),
    HStack(
      { className: "mail-main", flex: "1 1 auto" },
      // Folders sidebar (declarative pc-ui Sidebar widget — own
      // shadow root, own CSS, doesn't need adoption).
      h(
        "div",
        {
          class: "mail-folders",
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
      h("div", {
        class: "mail-splitter mail-splitter-v",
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
      h(
        "div",
        { class: "mail-right", style: { flex: "1 1 auto" } },
        h(
          "div",
          {
            class: "mail-list-wrap",
            ref: (el) => {
              listWrapEl = el;
            },
          },
          h("cb-table", {
            class: "mail-list",
            persist: "mail.list",
            ref: (el) => {
              listEl = el;
              el.addEventListener("row-click", (e) => {
                const detail = /** @type {any} */ (e).detail;
                if (detail?.row?.id) {
                  selectMessage(detail.row.id).catch((err) =>
                    console.error("[mail] select:", err),
                  );
                }
              });
            },
          }),
          h("cb-empty", {
            class: "mail-list-empty",
            "data-overlay": "",
            hidden: true,
            ref: (el) => {
              listEmptyEl = el;
              el.textContent = "No messages.";
            },
          }),
        ),
        h("div", {
          class: "mail-splitter mail-splitter-h",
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
        h(
          "div",
          { class: "mail-preview cb-selectable" },
          h("cb-empty", {
            class: "mail-preview-empty",
            ref: (el) => {
              previewEmptyEl = el;
              el.textContent = "Select a message to preview.";
            },
          }),
          h(
            "div",
            {
              class: "mail-preview-content",
              hidden: true,
              ref: (el) => {
                previewContentEl = el;
              },
            },
            h(
              "div",
              { class: "mail-preview-headers" },
              h(
                "div",
                {},
                h("strong", {}, "From:"),
                " ",
                h("span", {
                  class: "mail-preview-from",
                  ref: (el) => {
                    previewFromEl = el;
                    el.addEventListener("click", () => {
                      onFromClick().catch((e) => console.error("[mail] from click:", e));
                    });
                  },
                }),
              ),
              h(
                "div",
                {},
                h("strong", {}, "To:"),
                " ",
                h("span", {
                  class: "mail-preview-to",
                  ref: (el) => {
                    previewToEl = el;
                  },
                }),
              ),
              h(
                "div",
                {},
                h("strong", {}, "Subject:"),
                " ",
                h("span", {
                  class: "mail-preview-subject",
                  ref: (el) => {
                    previewSubjectEl = el;
                  },
                }),
              ),
              h("div", {
                class: "mail-preview-time",
                ref: (el) => {
                  previewTimeEl = el;
                },
              }),
            ),
            h("hr", { class: "mail-preview-rule" }),
            h("div", {
              class: "mail-preview-body",
              ref: (el) => {
                previewBodyEl = el;
              },
            }),
          ),
        ),
      ),
    ),
    Statusbar(
      { className: "mail-statusbar" },
      h(
        "div",
        { class: "mail-identity" },
        h("span", { class: "mail-identity-label" }, "Your address:"),
        h(
          "span",
          {
            class: "mail-identity-value",
            ref: (el) => {
              tooltip(
                el,
                me.screenName ? `${me.screenName} — click to copy` : "Click to copy",
              );
              el.addEventListener("click", copyAddress);
            },
          },
          me.signingPubkey,
        ),
        h(
          "button",
          {
            type: "button",
            class: "mail-btn mail-identity-copy",
            "aria-label": "Copy address",
            disabled: () => state.copied,
            ref: (el) => {
              tooltip(el, "Copy full pubkey");
              el.addEventListener("click", copyAddress);
            },
          },
          h("span", {
            class: "px-icon px-copy",
            hidden: () => state.copied,
          }),
          h("span", {
            text: () => (state.copied ? "Copied!" : ""),
          }),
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
  styles: [styleSheet, tableSheet],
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
