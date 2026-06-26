import { importCss } from "../../css-import.js";
// Adopted into the window's shadow root by mountWindow (manifest `styles`),
// not the global document — the window is isolated. cb-table renders its
// <table> into the host's light DOM (inside our shadow), so the globally
// loaded cb-table.css can't reach it — adopt it into the window too.
const styleSheet = importCss(import.meta.url, "./style.css");
const tableSheet = importCss(import.meta.url, "../../../css/cb-table.css");

import { mountWindow } from "../../app-mount.js";
import { isMobile } from "../../mobile.js";
import { tooltip } from "../../tooltip.js";
import { loadTemplate } from "../../template-loader.js";
import { showWindowGroup, hideWindowGroup } from "../../window-actions.js";
import { toggleAppVisibility } from "../../app-registry.js";
import { on as busOn, emit as busEmit } from "../../bus.js";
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

export function create() {
  let mainWin = null;
  // Content root of the main window. For this isolated app it's the shadow
  // root on cb-body; all body queries go through it rather than the window
  // element (which only owns the chrome). Captured in wireUp(win, root).
  let mainRoot = null;
  const els = {};
  let currentFolder = "Inbox";
  let currentList = [];
  let selectedId = null;
  const busUnsubs = [];

  function isVisible() {
    if (!mainWin || !mainWin.isConnected) return false;
    return !mainWin.classList.contains("minimized") && !mainWin.dataset.closed;
  }

  async function show() {
    const me = await loadIdentity();
    // Seed the welcome message in the Inbox on first launch. Idempotent
    // — guarded by localStorage so deleting it doesn't resurrect it.
    await ensureAllFolders();
    await seedDefaultsIfNeeded(me);
    const w = await mountWindow({
      app: "mail",
      singleton: true,
      title: "Mail",
      label: "Mail",
      minimized: true,
      isolated: true,
      // Tray-resident: × hides so Mail keeps receiving in the background
      // (and re-show is a cache hit, not a re-mount that would dup the bus
      // listeners wired in wireUp). See issue #90.
      onClose: hide,
      styles: [styleSheet, tableSheet],
      body: () => loadTemplate("js/apps/mail/template.html", "tpl-mail"),
      setup: wireUp,
    });
    ensureTray({ onClick: () => toggleAppVisibility("mail") });
    showWindowGroup(w);
    await refreshList();
    await refreshUnread();
    startNet().catch((e) => console.error("[mail] net start:", e));
  }

  function hide() {
    if (mainWin) hideWindowGroup(mainWin);
  }

  function openFile(entry) {
    if (!entry?.path) {
      show();
      return;
    }
    if (entry.path.startsWith("/Home/Library/Mail/Drafts/")) {
      openCompose({ draftId: entry.id }).catch((e) => console.error("[mail] open draft:", e));
      return;
    }
    show();
  }

  function onQuit() {
    for (const un of busUnsubs) {
      try {
        un();
      } catch {}
    }
    busUnsubs.length = 0;
  }

  function wireUp(w, root) {
    mainWin = w;
    mainRoot = root;
    if (!isMobile()) {
      mainWin.style.width = "720px";
      mainWin.style.height = "440px";
    }
    els.composeBtn = mainRoot.querySelector(".mail-compose-btn");
    els.replyBtn = mainRoot.querySelector(".mail-reply-btn");
    els.forwardBtn = mainRoot.querySelector(".mail-forward-btn");
    els.deleteBtn = mainRoot.querySelector(".mail-delete-btn");
    els.idValue = mainRoot.querySelector(".mail-identity-value");
    els.idCopy = mainRoot.querySelector(".mail-identity-copy");
    els.folders = mainRoot.querySelectorAll(".mail-folder");
    els.list = mainRoot.querySelector(".mail-list");
    els.listEmpty = mainRoot.querySelector(".mail-list-empty");
    els.previewEmpty = mainRoot.querySelector(".mail-preview-empty");
    els.previewContent = mainRoot.querySelector(".mail-preview-content");
    els.previewFrom = mainRoot.querySelector(".mail-preview-from");
    els.previewTo = mainRoot.querySelector(".mail-preview-to");
    els.previewSubject = mainRoot.querySelector(".mail-preview-subject");
    els.previewTime = mainRoot.querySelector(".mail-preview-time");
    els.previewBody = mainRoot.querySelector(".mail-preview-body");

    const me = currentIdentity();
    els.idValue.textContent = me.signingPubkey;
    // Tooltips: these elements live in the window's shadow root, so the
    // global data-tooltip scraper can't see them — wire each directly.
    tooltip(els.idValue, me.screenName ? `${me.screenName} — click to copy` : "Click to copy");
    tooltip(els.idCopy, "Copy full pubkey");
    tooltip(els.composeBtn, "Compose new message");
    tooltip(els.replyBtn, "Reply");
    tooltip(els.forwardBtn, "Forward");
    tooltip(els.deleteBtn, "Delete");
    const identityWrap = mainRoot.querySelector(".mail-identity");
    if (identityWrap)
      tooltip(identityWrap, "Your Mail address — share this so others can write to you");
    els.idValue.addEventListener("click", () => copyAddress(me.signingPubkey));
    els.idCopy.addEventListener("click", () => copyAddress(me.signingPubkey));

    els.composeBtn.addEventListener("click", () => {
      openCompose().catch((e) => console.error("[mail] compose:", e));
    });
    els.replyBtn.addEventListener("click", () => onReply());
    els.forwardBtn.addEventListener("click", () => onForward());
    els.deleteBtn.addEventListener("click", () => onDelete());
    els.previewFrom.addEventListener("click", () =>
      onFromClick().catch((e) => console.error("[mail] from click:", e)),
    );

    for (const f of els.folders) {
      f.addEventListener("click", () => selectFolder(f.dataset.folder));
    }
    highlightFolder();

    // Resizable panes: drag the splitter between folders and the right
    // side; drag the splitter between the message list and the preview.
    // Sizes persist in localStorage so they survive reloads.
    const splitterV = mainRoot.querySelector(".mail-splitter-v");
    const splitterH = mainRoot.querySelector(".mail-splitter-h");
    const foldersEl = mainRoot.querySelector(".mail-folders");
    const listWrap = /** @type {HTMLElement | null} */ (mainRoot.querySelector(".mail-list-wrap"));
    // Splitters are a desktop drag affordance; on mobile the panes stack and
    // applying a persisted flex-basis here would override the stacked layout.
    if (splitterV && foldersEl && !isMobile()) {
      wireSplitter(splitterV, {
        axis: "x",
        getSize: () => foldersEl.getBoundingClientRect().width,
        setSize: (px) => {
          foldersEl.style.flex = `0 0 ${px}px`;
        },
        min: 100,
        max: 360,
        persistKey: "mail.folders.w",
      });
    }
    if (splitterH && listWrap && !isMobile()) {
      wireSplitter(splitterH, {
        axis: "y",
        getSize: () => listWrap.getBoundingClientRect().height,
        setSize: (px) => {
          listWrap.style.flex = `0 0 ${px}px`;
        },
        min: 80,
        max: 600,
        persistKey: "mail.list.h",
      });
    }

    busUnsubs.push(
      busOn(TOPIC_RECEIVED, async ({ envelope }) => {
        if (envelope?.from) registerKnownPeer(envelope.from, envelope.fromName || "");
        await refreshUnread();
        if (isVisible() && currentFolder === "Inbox") await refreshList();
        // Re-emit on the script-public topic declared in the manifest.
        // Internal TOPIC_RECEIVED carries the full envelope JS object;
        // we strip to the declared payload shape (string-only fields).
        busEmit("mail.received", {
          from: envelope?.from || "",
          subject: envelope?.subject || "",
          body: typeof envelope?.body === "string" ? envelope.body : "",
        });
      }),
    );
    busUnsubs.push(
      busOn(TOPIC_SENT, async () => {
        if (isVisible() && (currentFolder === "Outbox" || currentFolder === "Sent"))
          await refreshList();
      }),
    );
    busUnsubs.push(
      busOn(TOPIC_OUTBOX, async () => {
        if (isVisible() && currentFolder === "Outbox") await refreshList();
      }),
    );
  }

  function highlightFolder() {
    for (const f of els.folders) {
      f.classList.toggle("is-selected", f.dataset.folder === currentFolder);
    }
  }

  async function selectFolder(folder) {
    currentFolder = folder;
    selectedId = null;
    highlightFolder();
    clearPreview();
    await refreshList();
  }

  function ensureListColumns() {
    if (els.list._columnsWiredFor === currentFolder) return;
    els.list._columnsWiredFor = currentFolder;
    const fromHeader = currentFolder === "Inbox" ? "From" : "To";
    /** @type {any} */ (els.list).columns = [
      { id: "from", header: fromHeader, sortable: true, width: 160, accessor: (r) => fromText(r) },
      {
        id: "subject",
        header: "Subject",
        sortable: true,
        width: 280,
        accessor: (r) => r.envelope.subject || "",
        cell: (r) => {
          const wrap = document.createElement("span");
          wrap.appendChild(document.createTextNode(r.envelope.subject || "(no subject)"));
          if (currentFolder === "Outbox") {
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
    /** @type {any} */ (els.list).rowClass = (r) => {
      const parts = [];
      if (r.id === selectedId) parts.push("is-selected");
      if (currentFolder === "Inbox" && !r.envelope.readAt) parts.push("is-unread");
      return parts.join(" ") || null;
    };
    if (!els.list._clickWired) {
      els.list.addEventListener("row-click", (e) => selectMessage(e.detail.row.id));
      els.list._clickWired = true;
    }
  }

  function fromText(item) {
    return currentFolder === "Inbox"
      ? item.envelope.fromName || shortPub(item.envelope.from)
      : "To: " + (item.envelope.toName || shortPub(item.envelope.to));
  }

  async function refreshList() {
    if (!els.list) return;
    currentList = await listFolder(currentFolder);
    ensureListColumns();
    els.listEmpty.hidden = currentList.length > 0;
    /** @type {any} */ (els.list).data = currentList;
    for (const item of currentList) {
      if (item.envelope.from) registerKnownPeer(item.envelope.from, item.envelope.fromName || "");
      if (item.envelope.to) registerKnownPeer(item.envelope.to, item.envelope.toName || "");
    }
  }

  async function selectMessage(id) {
    selectedId = id;
    /** @type {any} */ (els.list).refresh();
    const item = currentList.find((x) => x.id === id);
    if (!item) {
      clearPreview();
      return;
    }
    showPreview(item.envelope);
    if (currentFolder === "Inbox" && !item.envelope.readAt) {
      await markRead(id);
      item.envelope.readAt = Date.now();
      /** @type {any} */ (els.list).refresh();
      await refreshUnread();
    }
  }

  function showPreview(env) {
    els.previewEmpty.hidden = true;
    els.previewContent.hidden = false;
    els.previewFrom.textContent = (env.fromName || "") + " <" + shortPub(env.from) + ">";
    els.previewFrom.dataset.pubkey = env.from || "";
    els.previewFrom.dataset.fromName = env.fromName || "";
    els.previewFrom.classList.toggle("mail-preview-from-link", !!env.from);
    els.previewTo.textContent = (env.toName || "") + " <" + shortPub(env.to) + ">";
    els.previewSubject.textContent = env.subject || "(no subject)";
    els.previewTime.textContent = new Date(env.sentAt).toLocaleString();
    // Custom-kind renderer (e.g. calendar-invite). The renderer owns the
    // body's DOM — Mail just hands over the container and the envelope.
    const renderer = env.kind ? getPreviewRenderer(env.kind) : null;
    els.previewBody.replaceChildren();
    if (renderer) {
      try {
        renderer(env, els.previewBody);
      } catch (e) {
        console.error("[mail] preview renderer threw:", e);
        els.previewBody.textContent = env.body || "";
      }
    } else {
      els.previewBody.textContent = env.body || "";
    }
    els.replyBtn.disabled = false;
    els.forwardBtn.disabled = false;
    els.deleteBtn.disabled = false;
  }

  async function onFromClick() {
    const pubkey = els.previewFrom.dataset.pubkey || "";
    if (!/^[0-9a-f]{64}$/.test(pubkey)) return;
    const fromName = els.previewFrom.dataset.fromName || "";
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

  function clearPreview() {
    els.previewEmpty.hidden = false;
    els.previewContent.hidden = true;
    els.replyBtn.disabled = true;
    els.forwardBtn.disabled = true;
    els.deleteBtn.disabled = true;
  }

  function onReply() {
    const item = currentList.find((x) => x.id === selectedId);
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
    const item = currentList.find((x) => x.id === selectedId);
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
    const item = currentList.find((x) => x.id === selectedId);
    if (!item) return;
    const path = await pathFor(item.id);
    if (!path) return;
    try {
      await moveToTrash(path);
    } catch (e) {
      console.error("[mail] delete:", e);
      return;
    }
    selectedId = null;
    clearPreview();
    await refreshList();
    await refreshUnread();
  }

  async function refreshUnread() {
    try {
      const inbox = await listFolder("Inbox");
      const count = inbox.filter((x) => !x.envelope.readAt).length;
      const folderEl = mainRoot?.querySelector(
        '.mail-folder[data-folder="Inbox"] .mail-folder-count',
      );
      if (folderEl) {
        folderEl.textContent = String(count);
        folderEl.hidden = count === 0;
      }
      const outbox = await listFolder("Outbox");
      const outEl = mainRoot?.querySelector(
        '.mail-folder[data-folder="Outbox"] .mail-folder-count',
      );
      if (outEl) {
        outEl.textContent = String(outbox.length);
        outEl.hidden = outbox.length === 0;
      }
      updateUnread(count);
    } catch (e) {
      console.error("[mail] refreshUnread:", e);
    }
  }

  async function copyAddress(pubkey) {
    try {
      await navigator.clipboard.writeText(pubkey);
      const orig = els.idCopy.textContent;
      els.idCopy.textContent = "Copied!";
      els.idCopy.disabled = true;
      setTimeout(() => {
        els.idCopy.textContent = orig;
        els.idCopy.disabled = false;
      }, 1200);
    } catch (e) {
      console.error("[mail] copy:", e);
    }
  }

  // openCompose is exposed on the instance as the registry-level "compose
  // mail" intent: other apps open a compose window via
  // loadAppModule("mail").openCompose(...) instead of importing compose.js.
  return { show, hide, isVisible, openFile, onQuit, openCompose };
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
