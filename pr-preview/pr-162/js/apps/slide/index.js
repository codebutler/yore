// Slide — HyperCard-style stack editor. One window per VFS inode, JSON
// body, debounced save. Uses the Document Window opt-in (`document:` on
// mountWindow) — same chrome/draft/dirty/rename as Doc/Sheet/Text.

import { importCss } from "../../css-import.js";
import { tooltip } from "../../tooltip.js";
// Adopted into this window's shadow root by mountWindow (via the manifest's
// `styles`), not the global document — the window is isolated. Tokens/cursor
// vars still inherit through the boundary. Kept as a promise; resolveAppSheets
// awaits it.
const styleSheet = importCss(import.meta.url, "./style.css");

import {
  stat as vfsStat,
  readById,
  writeById,
  write as vfsWrite,
  mkdir as vfsMkdir,
  isWritablePath,
} from "../../vfs/index.js";
import { followById } from "../../follow-by-id.js";
import { showWindowGroup, hideWindowGroup, TOPIC_BEFORE_CLOSE } from "../../window-actions.js";
import { on as busOn } from "../../bus.js";
import { mountWindow, getAllInstanceWindows } from "../../app-mount.js";
import { loadTemplate } from "../../template-loader.js";
import { markDocumentEdited } from "../../document-window.js";
import { createHistory, historyKeydown } from "../../undo-history.js";
import { parseStack, serializeStack, addCardAfter, deleteCard, duplicateCard } from "./model.js";
import { makeShareInfo } from "../../collab/share-dialogs.js";
import { buildJoinUrl } from "../../collab/invite.js";

const SAVE_DEBOUNCE_MS = 400;

// Undo equality: the serialized stack carries `current` (which card is
// shown), but plain navigation isn't an undoable edit. Normalize it out
// so commit() only records steps when actual content changed.
function stripSlideNav(json) {
  return json.replace(/"current":\s*\d+/, '"current":0');
}

function pathLabel(path) {
  if (!path) return "Slide";
  const base = path.slice(path.lastIndexOf("/") + 1);
  return base || "Slide";
}

// True when a keyboard event originated inside an inline contenteditable
// text field. The window-level keydown listeners live in light DOM, so the
// event's `target` retargets to the shadow host — walk the composed path
// (which crosses the boundary) to find the real editing element.
function editingText(e) {
  return e
    .composedPath()
    .some((el) => el instanceof Element && el.matches('[contenteditable="true"]'));
}

// Toolbar/statusbar buttons declare their hover text via `data-tooltip` in
// the template, but the global tooltip scraper is a document-level delegate
// that can't see into the shadow root. Re-wire each one through the proper
// per-element tooltip() API (and strip the now-dead attribute).
function wireToolbarTooltips(root) {
  root.querySelectorAll("[data-tooltip]").forEach((el) => {
    const text = el.getAttribute("data-tooltip");
    el.removeAttribute("data-tooltip");
    tooltip(/** @type {HTMLElement} */ (el), text);
  });
}

function liveSlides() {
  return getAllInstanceWindows("slide");
}
function isWinVisible(win) {
  return !win.classList.contains("minimized") && !win.dataset.closed;
}

async function ensureParentFolders(path) {
  const parts = path.split("/").slice(1, -1);
  let cur = "";
  for (const seg of parts) {
    cur += "/" + seg;
    if (cur === "/Home") continue;
    try {
      await vfsMkdir(cur);
    } catch (err) {
      if (err?.code !== "EEXIST" && err?.code !== "EISDIR") throw err;
    }
  }
}

export function create() {
  const slideDocumentCfg = {
    type: "slide",
    appLabel: "Slide",
    fileIcon: "px-card",
    folderIcon: "px-card",
    draftBody: () => ({
      type: "slide",
      creator: "slide",
      body: serializeStack({
        version: 1,
        width: 640,
        height: 400,
        current: 0,
        cards: [{ id: "card-" + Math.random().toString(36).slice(2, 10), paint: "", objects: [] }],
      }),
    }),
    open: (p) => show(p),
    exporter: {
      formats: ["pdf"],
      build: (win) => buildDeckPdf(win._instance),
    },
    extraMenuItems: (win) => [
      { type: "separator" },
      {
        label: win._instance?.shareMod?.isSharing(win._instance) ? "Stop Collab" : "Collab…",
        action: () => onShareClick(win._instance),
      },
    ],
  };

  // Collab module is lazy — the network stack stays offline until the user
  // actually starts a collab. Cached for this app instance's lifetime.
  let _share = null;
  async function shareModule() {
    if (!_share) _share = await import("./share.js");
    return _share;
  }

  async function onShareClick(entry) {
    if (!entry) return;
    const mod = await shareModule();
    entry.shareMod = mod;
    if (mod.isSharing(entry)) {
      await mod.stopSharing(entry);
      return;
    }
    const link = await mod.startHost(entry, {
      onStatus: (s) => onShareStatus(entry, s),
      onStop: () => onShareStopped(entry),
    });
    if (link) {
      entry.shareInfo = makeShareInfo({
        app: "slide",
        role: "host",
        link,
        parentWin: entry.win,
        onStop: () => mod.stopSharing(entry),
      });
      entry.shareInfo.open();
    }
  }

  function onShareStatus(entry, s) {
    const { role, state, memberCount, hostName, hostDocName } = s;
    entry.shareStatus?.set({ role, state, memberCount, hostName });
    entry.shareInfo?.update(s);
    if (role !== "peer") return;
    if (hostDocName) setPeerTitle(entry, hostDocName);
  }

  function onShareStopped(entry) {
    entry.shareInfo?.close();
    entry.shareInfo = null;
    entry.shareStatus?.clear();
  }

  function setPeerTitle(entry, name) {
    if (!entry.win || !name) return;
    entry.win.setTitle(name);
  }

  // Mount a transient fileless window for a joining peer. No instanceKey →
  // fresh window; no document config → no draft/rename/recents.
  async function mountPeerWindow(descriptor) {
    bindLifecycleListeners();
    const win = await mountWindow({
      app: "slide",
      title: "slide-peer:" + (descriptor.hostPubkey?.slice(0, 8) || "session"),
      label: "Connecting…",
      minimized: true,
      width: 720,
      height: 540,
      isolated: true,
      styles: [styleSheet],
      body: () => loadTemplate("js/apps/slide/template.html", "tpl-slide"),
      setup: (mountedWin, root) => {
        const entry = {
          win: mountedWin,
          root,
          id: null,
          path: null,
          stack: null,
          saveTimer: null,
          editLayer: "card",
          isPeer: true,
        };
        mountedWin._instance = entry;
        entry.ready = wireSlideWindow(entry, { peer: true })
          .then(async () => {
            const mod = await shareModule();
            entry.shareMod = mod;
            entry.shareInfo = makeShareInfo({
              app: "slide",
              role: "peer",
              parentWin: entry.win,
              link: buildJoinUrl({
                scheme: "slide",
                secret: descriptor.secret,
                hostPubkey: descriptor.hostPubkey,
              }),
              onStop: () => mod.stopSharing(entry),
            });
            await mod.startPeer(entry, descriptor, {
              onStatus: (s) => onShareStatus(entry, s),
              onStop: () => {
                try {
                  entry.shareInfo?.close();
                } catch {}
                entry.shareInfo = null;
                try {
                  entry.win.dataset.closed = "1";
                } catch {}
                hideWindowGroup(entry.win);
              },
            });
          })
          .catch((e) => console.error("[slide] peer join failed:", e));
      },
    });
    showWindowGroup(win);
  }

  async function openUrl(url) {
    const u = url instanceof URL ? url : null;
    if (!u) {
      show();
      return;
    }
    const { parseJoinParams, roomIdForSecret } = await import("../../collab/invite.js");
    const params = parseJoinParams(u);
    if (!params) {
      show();
      return;
    }
    const roomId = await roomIdForSecret(params.secret);
    await mountPeerWindow({ roomId, secret: params.secret, hostPubkey: params.hostPubkey });
  }

  let beforeCloseUnsub = null;
  const onPageHide = () => {
    for (const win of liveSlides()) flushSave(win._instance);
  };

  function isVisible() {
    return liveSlides().some(isWinVisible);
  }

  function bindLifecycleListeners() {
    if (beforeCloseUnsub) return;
    beforeCloseUnsub = busOn(TOPIC_BEFORE_CLOSE, (win) => {
      const entry = win._instance;
      if (!entry || win.getAttribute("app") !== "slide") return;
      flushSave(entry);
      entry.unfollow?.();
      if (entry.saveTimer) {
        clearTimeout(entry.saveTimer);
        entry.saveTimer = null;
      }
      // Stop any active collab so peers are notified when the owner closes.
      if (entry.shareMod?.isSharing(entry)) entry.shareMod.stopSharing(entry);
    });
    window.addEventListener("pagehide", onPageHide);
  }

  async function show(path) {
    bindLifecycleListeners();
    let target = path;
    if (!target) {
      const { restoreDrafts, createDraft } = await import("../../document-window.js");
      if (liveSlides().length === 0) {
        const opened = await restoreDrafts(slideDocumentCfg);
        if (opened > 0) return;
      }
      target = await createDraft(slideDocumentCfg);
    }
    let entryStat = await vfsStat(target).catch(() => null);
    if (!entryStat) {
      if (!isWritablePath(target)) return;
      await ensureParentFolders(target).catch(() => null);
      const created = await vfsWrite(target, slideDocumentCfg.draftBody());
      entryStat = created;
    }
    const id = entryStat.id;
    const win = await mountWindow({
      app: "slide",
      instanceKey: id,
      title: "slide:" + id,
      label: pathLabel(entryStat.path),
      document: slideDocumentCfg,
      minimized: true,
      width: 720,
      height: 540,
      isolated: true,
      styles: [styleSheet],
      body: () => loadTemplate("js/apps/slide/template.html", "tpl-slide"),
      setup: (mountedWin, root) => {
        const entry = {
          win: mountedWin,
          root,
          id,
          path: entryStat.path,
          stack: null,
          saveTimer: null,
          editLayer: "card",
        };
        mountedWin._instance = entry;
        entry.ready = wireSlideWindow(entry);
      },
    });
    await win._instance.ready;
    showWindowGroup(win);
    return win;
  }

  function hide() {
    for (const win of liveSlides()) {
      if (isWinVisible(win)) {
        flushSave(win._instance);
        hideWindowGroup(win);
      }
    }
  }

  function openFile(entry) {
    if (entry?.path) show(entry.path);
  }

  function onQuit() {
    try {
      _share?.stopActive();
    } catch {}
    try {
      beforeCloseUnsub?.();
    } catch {}
    beforeCloseUnsub = null;
    window.removeEventListener("pagehide", onPageHide);
  }

  async function wireSlideWindow(entry, opts = {}) {
    if (opts.peer) {
      entry.stack = parseStack(""); // empty stack until the session syncs
    } else {
      const rec = await readById(entry.id);
      entry.stack = parseStack(rec?.body || "");
    }

    wireToolbarTooltips(entry.root);

    const cardEl = entry.root.querySelector(".slide-card");
    const { renderCard } = await import("./render.js");
    const { bgForCard } = await import("./model.js");
    const card0 = entry.stack.cards[entry.stack.current];
    renderCard(cardEl, card0, bgForCard(entry.stack, card0), {
      mode: "author",
      width: entry.stack.width,
      height: entry.stack.height,
    });

    updateStatusLabel(entry.win);
    wireStatusbar(entry.win);

    // Collab status chip — hidden until a session starts; click toggles the
    // collab-info dialog. applyCollab re-renders the current card after a
    // remote change lands (the binding rebuilds entry.stack, then calls this).
    entry.shareStatus = entry.root.querySelector("cb-share-status");
    entry.shareStatus?.addEventListener("click", () => entry.shareInfo?.toggle());
    entry.applyCollab = async () => {
      const el = entry.root.querySelector(".slide-card");
      const { renderCard: render } = await import("./render.js");
      const { bgForCard: bgFor } = await import("./model.js");
      const stack = entry.stack;
      const card = stack.cards[stack.current];
      if (!card) return;
      render(el, card, bgFor(stack, card), {
        mode: "author",
        width: stack.width,
        height: stack.height,
      });
      entry.author?.onCardChange?.();
      updateStatusLabel(entry.win);
    };

    // Undo history over the serialized stack. Every content mutation
    // (toolbar, object author, paint tool) funnels through scheduleSave →
    // commit(); navigation between cards is ignored via stripSlideNav.
    // restore() replays through gotoCard so the card re-renders. Disabled
    // during a live collab session (a whole-stack restore would clobber
    // peers — the Yjs binding owns undo then).
    entry.history = createHistory({
      snapshot: () => serializeStack(entry.stack),
      restore: (json) => {
        entry.stack = parseStack(json);
        gotoCard(entry.win, entry.stack.current);
      },
      equals: (a, b) => stripSlideNav(a) === stripSlideNav(b),
      enabled: () => !entry.shareMod?.isSharing(entry),
      max: 100,
    });
    entry.win._history = entry.history;
    entry.history.sync();
    entry.win.addEventListener("keydown", (e) => {
      if (editingText(e)) return; // inline text edit owns its keys
      historyKeydown(entry.history, e);
    });

    if (!opts.peer) {
      entry.unfollow = followById(
        entry.id,
        /** @type {any} */ ({
          onPath: (newPath) => {
            entry.path = newPath;
            entry.win.setTitle(pathLabel(newPath));
          },
          onGone: () => {
            hideWindowGroup(entry.win);
            entry.unfollow?.();
          },
        }),
      );
    }

    entry.goto = (i) => gotoCard(entry.win, i);
    entry.updateStatusLabel = () => updateStatusLabel(entry.win);

    entry.root.querySelector(".slide-newcard")?.addEventListener("click", () => {
      addCardAfter(entry.stack, entry.stack.current);
      gotoCard(entry.win, entry.stack.current);
      scheduleSave(entry.win);
    });

    entry.root.querySelector(".slide-newbg")?.addEventListener("click", async () => {
      const { addBackgroundAfter } = await import("./model.js");
      addBackgroundAfter(entry.stack, entry.stack.current);
      gotoCard(entry.win, entry.stack.current);
      scheduleSave(entry.win);
    });

    entry.root.querySelector(".slide-card-label")?.addEventListener("click", (ev) => {
      openJumpMenu(entry.win, ev);
    });

    entry.root.querySelector(".slide-dupcard")?.addEventListener("click", () => {
      duplicateCard(entry.stack, entry.stack.current);
      gotoCard(entry.win, entry.stack.current);
      scheduleSave(entry.win);
    });

    entry.root.querySelector(".slide-deletecard")?.addEventListener("click", async () => {
      if (entry.stack.cards.length <= 1) return;
      const { confirmDialog } = await import("../../dialog.js");
      const ok = await confirmDialog(`Delete card ${entry.stack.current + 1}?`);
      if (!ok) return;
      deleteCard(entry.stack, entry.stack.current);
      gotoCard(entry.win, entry.stack.current);
      scheduleSave(entry.win);
    });

    const { attachAuthor } = await import("./author.js");
    entry.author = attachAuthor(entry.win, entry.root, { scheduleSave: (w) => scheduleSave(w) });

    const { attachPaintTool } = await import("./paint-tool.js");
    entry.paintTool = attachPaintTool(entry.win, entry.root, {
      scheduleSave: (w) => scheduleSave(w),
    });

    entry.root.querySelector(".slide-play")?.addEventListener("click", async () => {
      const { startPlay } = await import("./play.js");
      startPlay(entry.win);
    });

    entry.root.querySelector(".slide-present")?.addEventListener("click", async () => {
      const { startPresentation } = await import("./present.js");
      startPresentation(entry.win);
    });
  }

  function wireStatusbar(win) {
    const root = win._instance.root;
    root.querySelector(".slide-prev")?.addEventListener("click", () => {
      const { stack } = win._instance;
      if (stack.current > 0) gotoCard(win, stack.current - 1);
    });
    root.querySelector(".slide-next")?.addEventListener("click", () => {
      const { stack } = win._instance;
      if (stack.current < stack.cards.length - 1) gotoCard(win, stack.current + 1);
    });
  }

  async function gotoCard(win, index) {
    const { stack } = win._instance;
    stack.current = Math.max(0, Math.min(index, stack.cards.length - 1));
    const cardEl = win._instance.root.querySelector(".slide-card");
    const { renderCard } = await import("./render.js");
    const { bgForCard } = await import("./model.js");
    const card = stack.cards[stack.current];
    renderCard(cardEl, card, bgForCard(stack, card), {
      mode: "author",
      width: stack.width,
      height: stack.height,
    });
    win._instance.author?.onCardChange?.();
    updateStatusLabel(win);
    scheduleSave(win);
  }

  function updateStatusLabel(win) {
    const { stack, editLayer, root } = win._instance;
    const label = root.querySelector(".slide-card-label");
    if (label) label.textContent = `Card ${stack.current + 1} of ${stack.cards.length}`;
    const chip = root.querySelector(".slide-layer-chip");
    if (chip) {
      chip.textContent = editLayer === "bg" ? "Background" : "";
    }
  }

  function scheduleSave(win) {
    const entry = win._instance;
    if (!entry) return;
    // Push live edits to collab peers first (works for fileless peer
    // windows too, which return at the writable check below). No-op unless
    // a session is active.
    if (entry.shareMod?.isSharing(entry)) entry.shareMod.pushLocal(entry);
    if (!isWritablePath(entry.path)) return;
    markDocumentEdited(entry.win);
    entry.history?.commit();
    if (entry.saveTimer) clearTimeout(entry.saveTimer);
    entry.saveTimer = setTimeout(() => flushSave(entry), SAVE_DEBOUNCE_MS);
  }

  function flushSave(entry) {
    if (!entry) return;
    if (entry.saveTimer) {
      clearTimeout(entry.saveTimer);
      entry.saveTimer = null;
    }
    if (!isWritablePath(entry.path)) return;
    writeById(entry.id, {
      type: "slide",
      creator: "slide",
      body: serializeStack(entry.stack),
    }).catch((e) => console.error("[slide] save failed:", e));
  }

  async function openJumpMenu(win, ev) {
    // Capture the anchor before any await — event.currentTarget is
    // nulled out as soon as the synchronous dispatch returns.
    const anchor = /** @type {HTMLElement} */ (ev.currentTarget);
    const r = anchor.getBoundingClientRect();
    const { openMenu } = await import("../../menu.js");
    const { assignBg, TRANSITIONS } = await import("./model.js");
    const { stack } = win._instance;
    const items = stack.cards.map((c, i) => {
      const firstText = c.objects.find((o) => o.kind === "text" && o.content);
      const hint = firstText ? ` — ${truncate(firstText.content, 30)}` : "";
      return {
        label: `Card ${i + 1}${hint}`,
        indicator: "radio",
        current: i === stack.current,
        action: () => gotoCard(win, i),
      };
    });

    // Reassign the current card to a different background. Only offered
    // when the stack has more than one background to choose between.
    if (stack.backgrounds.length > 1) {
      const curCard = stack.cards[stack.current];
      const bgItems = stack.backgrounds.map((bg, i) => {
        const count = stack.cards.filter((c) => c.bgId === bg.id).length;
        return {
          label: `Background ${i + 1} (${count} card${count === 1 ? "" : "s"})`,
          indicator: "radio",
          current: bg.id === curCard.bgId,
          action: () => {
            assignBg(stack, stack.current, bg.id);
            gotoCard(win, stack.current);
          },
        };
      });
      items.push({ separator: true });
      items.push({ label: `Background of Card ${stack.current + 1}`, items: bgItems });
    }

    // Entry transition for the current card (plays in Play / Present).
    const curCard = stack.cards[stack.current];
    const transItems = TRANSITIONS.map((t) => ({
      label: t.label,
      indicator: "radio",
      current: (curCard.transition || "none") === t.id,
      action: () => {
        curCard.transition = t.id;
        scheduleSave(win);
      },
    }));
    items.push({ separator: true });
    items.push({ label: `Transition entering Card ${stack.current + 1}`, items: transItems });

    openMenu({ x: r.left, y: r.bottom, items });
  }

  function truncate(s, n) {
    s = String(s).replace(/\s+/g, " ").trim();
    return s.length > n ? s.slice(0, n - 1) + "…" : s;
  }

  // ── Scripting verbs (manifest `verbs:` — docs/cross-app-scripting.md) ──
  // All act on the frontmost visible stack window; without one they throw
  // APP_NOT_RUNNING so scripts get a typed error instead of a silent no-op.
  function frontStack() {
    const wins = liveSlides().filter(isWinVisible);
    const win = wins.find((w) => w.classList.contains("active")) || wins[wins.length - 1];
    if (!win) {
      const err = new Error("no Slide stack window is open");
      /** @type {any} */ (err).code = "APP_NOT_RUNNING";
      throw err;
    }
    return win;
  }

  async function next() {
    const win = frontStack();
    await gotoCard(win, win._instance.stack.current + 1);
  }
  async function previous() {
    const win = frontStack();
    await gotoCard(win, win._instance.stack.current - 1);
  }
  async function first() {
    await gotoCard(frontStack(), 0);
  }
  async function last() {
    const win = frontStack();
    await gotoCard(win, win._instance.stack.cards.length - 1);
  }
  async function goTo({ card }) {
    await gotoCard(frontStack(), card - 1);
  }
  function count() {
    return frontStack()._instance.stack.cards.length;
  }
  function current() {
    return frontStack()._instance.stack.current + 1;
  }

  // Re-exposed for later modules.
  return {
    show,
    hide,
    isVisible,
    openFile,
    openUrl,
    onQuit,
    // Declared verbs (manifest `verbs:` block).
    next,
    previous,
    first,
    last,
    goTo,
    count,
    current,
    _internal: { gotoCard, scheduleSave, updateStatusLabel },
  };
}

// Render the whole deck to a PDF (one card per page) and return the Blob.
// Cards are rendered into a hidden container *inside the window* so the
// scoped .slide-card / .slide-obj CSS applies, then rasterized by the
// shared PDF helper. Present mode drops the author resize handles.
async function buildDeckPdf(entry) {
  if (!entry?.stack) return null;
  const stack = entry.stack;
  const { renderCard } = await import("./render.js");
  const { bgForCard } = await import("./model.js");
  const { pdfFromElementPages } = await import("../../export-pdf.js");

  const holder = document.createElement("div");
  holder.style.cssText = "position:absolute;left:-100000px;top:0;pointer-events:none;";
  entry.win.appendChild(holder);
  try {
    const els = [];
    for (const card of stack.cards) {
      const bg = bgForCard(stack, card);
      const el = document.createElement("div");
      el.className = "slide-card";
      holder.appendChild(el);
      renderCard(el, card, bg, { mode: "present", width: stack.width, height: stack.height });
      // renderCard paints its canvases on async image load; redraw here
      // and await so the bitmaps exist before the snapshot.
      await drawPaintLayer(el, "bg", bg?.paint);
      await drawPaintLayer(el, "card", card.paint);
      els.push(el);
    }
    return await pdfFromElementPages(els, { background: "#ffffff" });
  } finally {
    holder.remove();
  }
}

function drawPaintLayer(cardEl, layer, dataURL) {
  if (!dataURL) return Promise.resolve();
  const canvas = cardEl.querySelector(`canvas.slide-paint[data-layer="${layer}"]`);
  if (!canvas) return Promise.resolve();
  return new Promise((resolve) => {
    const img = new Image();
    img.onload = () => {
      try {
        canvas.getContext("2d").drawImage(img, 0, 0);
      } catch {}
      resolve();
    };
    img.onerror = () => resolve();
    img.src = dataURL;
  });
}
