// Slide — HyperCard-style stack editor. One window per VFS inode, JSON
// body, debounced save. Uses the Document Window opt-in (`document:` on
// mountWindow) — same chrome/draft/dirty/rename as Doc/Sheet/Text.
//
// Real-port to pc-ui: defineApp is singleton-only and doesn't fit a
// multi-instance document app, so Slide drives mountWindow directly per
// file but builds each window's body declaratively via h() / Statusbar.
// Reactive state (createMutable on entry.ui) drives the status-bar
// "Card N of M" label and the layer chip ("Background" while editing
// bg). The slide CARD itself (its stacked paint canvases, the objects
// dragged on top, the floating text-format bar) stays imperative inside
// a ref-captured `.slide-card` host — that surface is driven by
// author.js / paint-tool.js / render.js, which read/write the DOM
// directly via shadow-root queries. The toolbar's [data-active] flags
// (current tool, layer toggle) are also imperative — the author /
// paint-tool helpers own that state and toggle the attribute through
// the same root.querySelectorAll path. `entry.stack` (the document data
// model) stays a plain object because share.js / model.js / author.js
// mutate it directly. The play / present modes mount their own overlays
// (present mode body-appended per CLAUDE.md); they stay imperative.

import { createMutable } from "solid-js";
import { importCss, h, Statusbar } from "pc-ui";
import { render } from "../../lib/pc-ui-dom/renderer.js";
import { activeWin } from "../../lib/pc-ui-dom/active-win.js";
import { activeCss } from "../../lib/pc-ui-dom/active-emotion.js";
import { makeEmotionInstance } from "../../lib/pc-ui-dom/emotion-css.js";
import { tooltip } from "../../tooltip.js";

// pc-ui's body wrapper sheet (defineApp's default; multi-instance apps
// can't use defineApp, but they still want the same `.pcui-app-body`
// reset/flex column behavior since the body component uses it).
const appBodySheet = importCss(import.meta.url, "../../lib/pc-ui-styles/app-body.css");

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
import { markDocumentEdited } from "../../document-window.js";
import { createHistory, historyKeydown } from "../../undo-history.js";
import { parseStack, serializeStack, addCardAfter, deleteCard, duplicateCard } from "./model.js";
import { makeShareInfo } from "../../collab/share-dialogs.js";
import { buildJoinUrl } from "../../collab/invite.js";

const SAVE_DEBOUNCE_MS = 400;

// Toolbar button specs — small declarative descriptors consumed by the
// body component below. Behaviour is wired through ref callbacks and
// (for the author/paint tool buttons) the helper modules' own
// root.querySelectorAll(".slide-tool"/"…paint-tool") sweeps.
const AUTHOR_TOOL_BTNS = [
  { tool: "pointer", icon: "px-cursor", title: "Pointer" },
  { tool: "text", icon: "px-text-box", title: "Text" },
  { tool: "button", icon: "px-square", title: "Button" },
  { tool: "image", icon: "px-image", title: "Image" },
  { tool: "shape", icon: "px-shapes", title: "Shape" },
];

const PAINT_TOOL_BTNS = [
  { ptool: "pencil", icon: "px-pencil", title: "Pencil" },
  { ptool: "brush", icon: "px-brush", title: "Brush" },
  { ptool: "eraser", icon: "px-delete", title: "Eraser" },
  { ptool: "line", icon: "px-edit", title: "Line" },
  { ptool: "rect", icon: "px-square", title: "Rect" },
  { ptool: "ellipse", icon: "px-circle", title: "Ellipse" },
  { ptool: "fill", icon: "px-zap", title: "Fill" },
];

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
    entry.shareStatusEl?.set({ role, state, memberCount, hostName });
    entry.shareInfo?.update(s);
    if (role !== "peer") return;
    if (hostDocName) setPeerTitle(entry, hostDocName);
  }

  function onShareStopped(entry) {
    entry.shareInfo?.close();
    entry.shareInfo = null;
    entry.shareStatusEl?.clear();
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
      styles: [appBodySheet, styleSheet],
      body: () => {
        const container = document.createElement("div");
        container.classList.add("pcui-app-body");
        return container;
      },
      setup: (mountedWin, root) => {
        const entry = makeEntry(mountedWin, root, { id: null, path: null, isPeer: true });
        mountedWin._instance = entry;
        mountBody(entry);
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
      // Tear down the Solid root so reactive bindings / effects are GC'd
      // along with the cb-window.
      try {
        entry.disposeRoot?.();
      } catch {}
      entry.disposeRoot = null;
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
      styles: [appBodySheet, styleSheet],
      body: () => {
        const container = document.createElement("div");
        container.classList.add("pcui-app-body");
        return container;
      },
      setup: (mountedWin, root) => {
        const entry = makeEntry(mountedWin, root, { id, path: entryStat.path });
        mountedWin._instance = entry;
        mountBody(entry);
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

  // ── Per-window state container ───────────────────────────────────────
  // `ui` is the reactive Solid mutable that drives the declarative shell
  // (status-bar labels, layer chip). `stack` (the document data model) is
  // a plain object — model.js / share.js / author.js mutate it directly.
  function makeEntry(win, root, { id, path, isPeer = false }) {
    const ui = createMutable({
      cardLabel: "Card 1 of 1",
      layerLabel: "",
    });
    return {
      win,
      root,
      ui,
      id,
      isPeer,
      path,
      // Document data model — populated in wireSlideWindow.
      stack: null,
      // Editor state.
      editLayer: "card",
      saveTimer: null,
      disposeRoot: null,
      // Refs captured via ref callbacks during mountBody.
      cardEl: null,
      shareStatusEl: null,
      // Optional handles installed by author / paint-tool / share.
      author: null,
      paintTool: null,
      history: null,
    };
  }

  // Render the declarative shell into the .pcui-app-body container. The
  // active emotion css instance lives on the per-window shadow root so
  // emotion's generated classes land in the right sheet.
  function mountBody(entry) {
    const prevWin = activeWin.current;
    const prevCss = activeCss.current;
    activeWin.current = entry.win;
    activeCss.current = makeEmotionInstance(/** @type {any} */ (entry.win).$root);
    try {
      const container = entry.root.querySelector(".pcui-app-body");
      entry.disposeRoot = render(() => SlideBody(entry), container);
    } finally {
      activeWin.current = prevWin;
      activeCss.current = prevCss;
    }
  }

  async function wireSlideWindow(entry, opts = {}) {
    if (opts.peer) {
      entry.stack = parseStack(""); // empty stack until the session syncs
    } else {
      const rec = await readById(entry.id);
      entry.stack = parseStack(rec?.body || "");
    }

    const cardEl = entry.cardEl;
    const { renderCard } = await import("./render.js");
    const { bgForCard } = await import("./model.js");
    const card0 = entry.stack.cards[entry.stack.current];
    renderCard(cardEl, card0, bgForCard(entry.stack, card0), {
      mode: "author",
      width: entry.stack.width,
      height: entry.stack.height,
    });

    updateStatusLabel(entry.win);

    // applyCollab re-renders the current card after a remote change lands
    // (share.js rebuilds entry.stack, then calls this).
    entry.applyCollab = async () => {
      const el = entry.cardEl;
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

    // author.js + paint-tool.js still drive their own DOM (tool buttons,
    // drag-to-place on the .slide-card host, the floating text format
    // bar). They query the shadow root via .slide-tool / .slide-bg-toggle /
    // .slide-paint-tool / .slide-card so the declarative shell above
    // mirrors those class names exactly.
    const { attachAuthor } = await import("./author.js");
    entry.author = attachAuthor(entry.win, entry.root, { scheduleSave: (w) => scheduleSave(w) });

    const { attachPaintTool } = await import("./paint-tool.js");
    entry.paintTool = attachPaintTool(entry.win, entry.root, {
      scheduleSave: (w) => scheduleSave(w),
    });
  }

  async function gotoCard(win, index) {
    const { stack } = win._instance;
    stack.current = Math.max(0, Math.min(index, stack.cards.length - 1));
    const cardEl = win._instance.cardEl;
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
    const entry = win._instance;
    if (!entry?.stack) return;
    const { stack, editLayer } = entry;
    entry.ui.cardLabel = `Card ${stack.current + 1} of ${stack.cards.length}`;
    entry.ui.layerLabel = editLayer === "bg" ? "Background" : "";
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

  // ── declarative body component ───────────────────────────────────────
  // Mirrors the structure the helper modules expect (.slide-card,
  // .slide-tool[data-tool], .slide-paint-tool[data-ptool], .slide-bg-toggle,
  // etc.) since author.js / paint-tool.js / play.js look these up by
  // class via root.querySelectorAll. The pieces driven by reactive state
  // are limited to the status-bar card label and the layer chip — none
  // of the toolbar [data-active] flags, which the helpers toggle
  // imperatively as part of tool selection.

  function SlideBody(entry) {
    const ui = entry.ui;
    return h(
      "div",
      { class: "slide-body" },
      // Row 1: author tools + format + card ops + play / present.
      h(
        "cb-toolbar",
        { class: "slide-toolbar" },
        ...AUTHOR_TOOL_BTNS.map((spec) => toolBtn(spec)),
        iconBtn({
          className: "slide-clipart",
          icon: "px-images",
          title: "Insert Clipart",
        }),
        toolBtn({ tool: "paint", icon: "px-edit", title: "Paint" }),
        h("span", { class: "slide-sep" }),
        iconBtn({
          className: "slide-bg-toggle",
          icon: "px-section-copy",
          title: "Edit Background",
        }),
        h("span", { class: "slide-sep" }),
        iconBtn({
          className: "slide-newcard",
          icon: "px-plus",
          title: "New Card",
          onClick: () => onNewCard(entry),
        }),
        iconBtn({
          className: "slide-newbg",
          icon: "px-section-plus",
          title: "New Background",
          onClick: () => onNewBackground(entry),
        }),
        iconBtn({
          className: "slide-dupcard",
          icon: "px-copy",
          title: "Duplicate Card",
          onClick: () => onDupCard(entry),
        }),
        iconBtn({
          className: "slide-deletecard",
          icon: "px-trash",
          title: "Delete Card",
          onClick: () => onDeleteCard(entry),
        }),
        h("span", { class: "slide-sep" }),
        iconBtn({
          className: "slide-play",
          icon: "px-play",
          title: "Play",
          onClick: () => onPlay(entry),
        }),
        iconBtn({
          className: "slide-present",
          icon: "px-expand",
          title: "Present (Fullscreen)",
          onClick: () => onPresent(entry),
        }),
      ),
      // Play-mode status row — only visible when host carries `.slide-play-active`.
      h(
        "div",
        { class: "slide-play-bar" },
        h("span", { class: "slide-play-label" }, "Playing"),
        h(
          "button",
          {
            type: "button",
            class: "slide-play-stop",
            ref: (el) => tooltip(el, "Stop"),
          },
          "Stop",
        ),
      ),
      // Row 2: paint sub-toolbar (visibility driven by :host(.slide-paint-active)).
      h(
        "cb-toolbar",
        { class: "slide-paint-toolbar" },
        ...PAINT_TOOL_BTNS.map((spec) => paintToolBtn(spec)),
        h("input", {
          class: "slide-paint-color",
          type: "color",
          value: "#000000",
          ref: (el) => tooltip(el, "Color"),
        }),
        h("input", {
          class: "slide-paint-size",
          type: "range",
          min: "1",
          max: "12",
          value: "1",
          ref: (el) => tooltip(el, "Size"),
        }),
      ),
      // Stage — flex-1 scrolling area that holds the slide card frame +
      // the slide card itself (driven imperatively by render.js).
      h(
        "div",
        { class: "slide-stage" },
        h(
          "div",
          { class: "slide-card-frame" },
          h("div", {
            class: "slide-card",
            "data-role": "card",
            ref: (el) => {
              entry.cardEl = /** @type {HTMLDivElement} */ (el);
            },
          }),
        ),
      ),
      Statusbar(
        { className: "slide-status" },
        iconBtn({
          className: "slide-prev",
          icon: "px-chevron-left",
          title: "Previous Card",
          onClick: () => onPrev(entry),
        }),
        h("span", {
          class: "slide-card-label cb-selectable",
          text: () => ui.cardLabel,
          ref: (el) => {
            el.addEventListener("click", (ev) => openJumpMenu(entry.win, ev));
          },
        }),
        h("span", { class: "slide-layer-chip", text: () => ui.layerLabel }),
        iconBtn({
          className: "slide-next",
          icon: "px-chevron-right",
          title: "Next Card",
          onClick: () => onNext(entry),
        }),
        h("cb-share-status", {
          hidden: true,
          ref: (el) => {
            entry.shareStatusEl = el;
            el.addEventListener("click", () => entry.shareInfo?.toggle());
          },
        }),
      ),
    );
  }

  // Author-tool button. The class name keeps `slide-tool` + the
  // `data-tool` attribute so author.js can both bulk-wire click handlers
  // and toggle the [data-active] flag against the matching node.
  function toolBtn({ tool, icon, title }) {
    return h(
      "button",
      {
        type: "button",
        class: "slide-tool",
        "data-tool": tool,
        ref: (el) => tooltip(el, title),
      },
      h("span", { class: "px-icon " + icon }),
    );
  }

  // Paint sub-toolbar button — same shape but with `slide-paint-tool`
  // + `data-ptool` so paint-tool.js can route clicks and toggle active.
  function paintToolBtn({ ptool, icon, title }) {
    return h(
      "button",
      {
        type: "button",
        class: "slide-paint-tool",
        "data-ptool": ptool,
        ref: (el) => tooltip(el, title),
      },
      h("span", { class: "px-icon " + icon }),
    );
  }

  // Generic icon button used for the non-tool toolbar entries (clipart,
  // bg toggle, card ops, play/present, prev/next chevrons). Tooltip is
  // installed via the per-element API; onClick stays optional so author.js
  // can wire .slide-bg-toggle / .slide-clipart later through its own query.
  /**
   * @param {{ className: string, icon: string, title?: string, onClick?: (e: any) => any }} opts
   */
  function iconBtn(opts) {
    const { className, icon, title, onClick } = opts;
    return h(
      "button",
      {
        type: "button",
        class: className,
        onClick,
        ref: (el) => {
          if (title) tooltip(el, title);
        },
      },
      h("span", { class: "px-icon " + icon }),
    );
  }

  // ── Card-op handlers ─────────────────────────────────────────────────
  // Used to be event-listener bodies inside wireSlideWindow; pulled out so
  // the declarative buttons can wire onClick directly. Each is a thin
  // shim — the actual mutation runs through model.js / scheduleSave.

  function onNewCard(entry) {
    addCardAfter(entry.stack, entry.stack.current);
    gotoCard(entry.win, entry.stack.current);
    scheduleSave(entry.win);
  }

  async function onNewBackground(entry) {
    const { addBackgroundAfter } = await import("./model.js");
    addBackgroundAfter(entry.stack, entry.stack.current);
    gotoCard(entry.win, entry.stack.current);
    scheduleSave(entry.win);
  }

  function onDupCard(entry) {
    duplicateCard(entry.stack, entry.stack.current);
    gotoCard(entry.win, entry.stack.current);
    scheduleSave(entry.win);
  }

  async function onDeleteCard(entry) {
    if (entry.stack.cards.length <= 1) return;
    const { confirmDialog } = await import("../../dialog.js");
    const ok = await confirmDialog(`Delete card ${entry.stack.current + 1}?`);
    if (!ok) return;
    deleteCard(entry.stack, entry.stack.current);
    gotoCard(entry.win, entry.stack.current);
    scheduleSave(entry.win);
  }

  async function onPlay(entry) {
    const { startPlay } = await import("./play.js");
    startPlay(entry.win);
  }

  async function onPresent(entry) {
    const { startPresentation } = await import("./present.js");
    startPresentation(entry.win);
  }

  function onPrev(entry) {
    const { stack } = entry;
    if (stack.current > 0) gotoCard(entry.win, stack.current - 1);
  }

  function onNext(entry) {
    const { stack } = entry;
    if (stack.current < stack.cards.length - 1) gotoCard(entry.win, stack.current + 1);
  }

  // Re-exposed for later modules.
  return {
    show,
    hide,
    isVisible,
    openFile,
    openUrl,
    onQuit,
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
