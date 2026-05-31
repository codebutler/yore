// Slide — HyperCard-style stack editor. One window per VFS inode, JSON
// body, debounced save. Uses the Document Window opt-in (`document:` on
// mountWindow) — same chrome/draft/dirty/rename as Doc/Sheet/Text.
//
// Real-port to pc-ui: defineApp is singleton-only and doesn't fit a
// multi-instance document app, so Slide drives mountWindow directly per
// file but builds each window's body declaratively via the pc-ui widget catalog.
// Reactive state (createMutable on entry.ui) drives the status-bar
// "Card N of M" label and the layer chip ("Background" while editing
// bg). The slide CARD itself (its stacked paint canvases, the objects
// dragged on top, the floating text-format bar) stays imperative inside
// a ref-captured `[data-slide="card"]` host — that surface is driven by
// author.js / paint-tool.js / render.js, which read/write the DOM
// directly via shadow-root queries. The toolbar's [data-active] flags
// (current tool, layer toggle) are also imperative — the author /
// paint-tool helpers own that state and toggle the attribute through
// the same root.querySelectorAll path. `entry.stack` (the document data
// model) stays a plain object because share.js / model.js / author.js
// mutate it directly. The play / present modes mount their own overlays
// (present mode body-appended per CLAUDE.md); they stay imperative.
//
// Phase 2: every former rule in style.css has been inlined onto the
// element it styled — there's no per-app sheet anymore. Marker hooks
// for the helper modules' queries use `data-slide` / `data-tool-btn` /
// `data-paint-tool` attributes, not class names. style.css is deleted.

import { createMutable } from "solid-js";
import {
  importCss,
  Statusbar,
  Box,
  Text,
  Label,
  Icon,
  Button,
  Color,
  Slider,
  Toolbar,
  ShareStatus,
} from "pc-ui";
import { render } from "../../lib/pc-ui-dom/renderer.js";
import { activeWin } from "../../lib/pc-ui-dom/active-win.js";
import { activeCss } from "../../lib/pc-ui-dom/active-emotion.js";
import { makeEmotionInstance } from "../../lib/pc-ui-dom/emotion-css.js";
import { tooltip } from "../../tooltip.js";

// pc-ui's body wrapper sheet (defineApp's default; multi-instance apps
// can't use defineApp, but they still want the same `.pcui-app-body`
// reset/flex column behavior since the body component uses it).
const appBodySheet = importCss(import.meta.url, "../../lib/pc-ui-styles/app-body.css");

// Phase 2 — style.css is deleted. Every former rule lives inline on the
// element it targets: the declarative shell below stamps inline `style:`
// onto each widget call; render.js writes element.style.X on the elements
// it builds (canvas, .slide-obj equivalent); author.js / paint-tool.js /
// play.js own their own state-driven inline writes (selection outline,
// paint-mode cursor, play-mode chrome hide). Only the present overlay
// (body-mounted) keeps a tiny CSS file because its backdrop can't be
// styled inline on something that doesn't exist yet.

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
// root.querySelectorAll('[data-tool-btn]') / [data-paint-tool] sweeps.
const AUTHOR_TOOL_BTNS = [
  { tool: "pointer", icon: "cursor-minimal", title: "Pointer" },
  { tool: "text", icon: "text-cursor-input", title: "Text" },
  { tool: "button", icon: "square", title: "Button" },
  { tool: "image", icon: "image", title: "Image" },
  { tool: "shape", icon: "shapes", title: "Shape" },
];

const PAINT_TOOL_BTNS = [
  { ptool: "pencil", icon: "noun-project:pencil", title: "Pencil" },
  { ptool: "brush", icon: "brush", title: "Brush" },
  { ptool: "eraser", icon: "delete", title: "Eraser" },
  { ptool: "line", icon: "magic-edit", title: "Line" },
  { ptool: "rect", icon: "square", title: "Rect" },
  { ptool: "ellipse", icon: "circle", title: "Ellipse" },
  { ptool: "fill", icon: "zap", title: "Fill" },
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
      styles: [appBodySheet],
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
      styles: [appBodySheet],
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
      // Chrome refs — play.js toggles display on these directly to enter /
      // exit play mode (formerly handled by :host(.slide-play-active) CSS
      // rules in style.css).
      toolbarEl: null,
      paintToolbarEl: null,
      statusEl: null,
      playBarEl: null,
      stageEl: null,
      frameEl: null,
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
    // drag-to-place on the card host, the floating text format bar). They
    // query the shadow root via [data-tool-btn] / [data-slide="bg-toggle"] /
    // [data-paint-tool] / [data-slide="card"] so the declarative shell
    // above mirrors those data-attribute names exactly.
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
  // Marker hooks the helper modules query via data-attributes:
  //   data-slide="card" / "card-frame" / "paint-toolbar" / "bg-toggle" /
  //                "clipart" / "play-stop" / "paint-color" / "paint-size"
  //   data-tool-btn + data-tool="<name>"        (author.js bulk-wires)
  //   data-paint-tool + data-ptool="<name>"     (paint-tool.js bulk-wires)
  // Chrome rows (toolbar / play-bar / paint-toolbar / status / stage /
  // frame) are captured via ref callbacks onto `entry.*El` so play.js can
  // toggle their inline `display` to enter / exit play mode (formerly the
  // `:host(.slide-play-active)` rules in style.css).
  // The pieces driven by reactive state are limited to the status-bar
  // card label and the layer chip; toolbar [data-active] flags are
  // toggled imperatively by the helper modules as part of tool selection.

  function SlideBody(entry) {
    const ui = entry.ui;
    return Box(
      // Former .slide-body rule. .pcui-app-body is already flex-column, so
      // we just need flex:1 to stretch into the available space so the
      // stage (also flex:1) can claim the leftover height.
      {
        style: { display: "flex", flexDirection: "column", flex: "1 1 auto", minHeight: 0 },
      },
      // Row 1: author tools + format + card ops + play / present.
      Toolbar(
        {
          ref: (el) => {
            entry.toolbarEl = /** @type {HTMLElement} */ (el);
          },
        },
        ...AUTHOR_TOOL_BTNS.map((spec) => toolBtn(spec)),
        iconBtn({
          slot: "clipart",
          icon: "images",
          title: "Insert Clipart",
        }),
        toolBtn({ tool: "paint", icon: "magic-edit", title: "Paint" }),
        sep(),
        iconBtn({
          slot: "bg-toggle",
          icon: "section-copy",
          title: "Edit Background",
        }),
        sep(),
        iconBtn({
          slot: "newcard",
          icon: "plus",
          title: "New Card",
          onClick: () => onNewCard(entry),
        }),
        iconBtn({
          slot: "newbg",
          icon: "section-plus",
          title: "New Background",
          onClick: () => onNewBackground(entry),
        }),
        iconBtn({
          slot: "dupcard",
          icon: "copy",
          title: "Duplicate Card",
          onClick: () => onDupCard(entry),
        }),
        iconBtn({
          slot: "deletecard",
          icon: "trash",
          title: "Delete Card",
          onClick: () => onDeleteCard(entry),
        }),
        sep(),
        iconBtn({
          slot: "play",
          icon: "play",
          title: "Play",
          onClick: () => onPlay(entry),
        }),
        iconBtn({
          slot: "present",
          icon: "expand",
          title: "Present (Fullscreen)",
          onClick: () => onPresent(entry),
        }),
      ),
      // Play-mode status row — hidden by default. play.js flips its
      // display to "flex" when entering play mode and back to "" on stop.
      Box(
        {
          ref: (el) => {
            entry.playBarEl = /** @type {HTMLElement} */ (el);
          },
          style: {
            display: "none",
            alignItems: "center",
            justifyContent: "space-between",
            padding: "2px 6px",
            background: "rgb(var(--c-accent) / 0.18)",
            borderBottom: "1px solid rgb(var(--c-accent) / 0.4)",
            font: "12px/1 'VT323', monospace",
            color: "rgb(var(--c-fg) / 0.85)",
            letterSpacing: "0.08em",
            textTransform: "uppercase",
            flex: "0 0 auto",
          },
        },
        Label({ text: "Playing" }),
        Button({
          "data-slide": "play-stop",
          ref: (el) => tooltip(el, "Stop"),
          label: "Stop",
          style: {
            font: "13px/1 'VT323', monospace",
            padding: "2px 10px",
            letterSpacing: "0.06em",
          },
        }),
      ),
      // Row 2: paint sub-toolbar. Hidden by default; paint-tool.js sets
      // display="flex" on activate() and clears it on deactivate().
      Toolbar(
        {
          "data-slide": "paint-toolbar",
          ref: (el) => {
            entry.paintToolbarEl = /** @type {HTMLElement} */ (el);
          },
          style: { display: "none" },
        },
        ...PAINT_TOOL_BTNS.map((spec) => paintToolBtn(spec)),
        Color({
          "data-slide": "paint-color",
          value: "#000000",
          ref: (el) => tooltip(el, "Color"),
        }),
        Slider({
          min: 1,
          max: 12,
          value: 1,
          // Slider only forwards a known prop allowlist (no `...rest`),
          // so stamp the [data-slide] marker via ref instead — that's
          // where paint-tool.js's `[data-slide="paint-size"]` listener
          // looks for the input element.
          ref: (el) => {
            el.dataset.slide = "paint-size";
            tooltip(el, "Size");
          },
        }),
      ),
      // Stage — flex-1 scrolling area that holds the slide card frame +
      // the slide card itself (driven imperatively by render.js). Former
      // .slide-stage / .slide-card-frame rules baked in.
      Box(
        {
          ref: (el) => {
            entry.stageEl = /** @type {HTMLElement} */ (el);
          },
          style: {
            flex: "1 1 auto",
            minHeight: 0,
            overflow: "auto",
            display: "flex",
            alignItems: "center",
            justifyContent: "center",
            background: "rgb(var(--c-fg) / 0.06)",
            padding: "20px",
          },
        },
        Box(
          {
            "data-slide": "card-frame",
            ref: (el) => {
              entry.frameEl = /** @type {HTMLElement} */ (el);
            },
            style: {
              position: "relative",
              background: "var(--bg-input)",
              border: "1px solid rgb(var(--c-fg) / 0.3)",
              boxShadow: "0 4px 12px rgb(0 0 0 / 0.2)",
            },
          },
          Box({
            "data-slide": "card",
            ref: (el) => {
              entry.cardEl = /** @type {HTMLDivElement} */ (el);
            },
          }),
        ),
      ),
      Statusbar(
        {
          ref: (el) => {
            entry.statusEl = /** @type {HTMLElement} */ (el);
          },
        },
        iconBtn({
          slot: "prev",
          icon: "chevron-left",
          title: "Previous Card",
          onClick: () => onPrev(entry),
        }),
        // Former .slide-card-label rule. Text primitive so we can attach
        // an inline style and a click handler; userSelect:text reproduces
        // the `.cb-selectable` opt-in that lets the card-of-N text be
        // copy-pasted.
        Text(
          {
            flex: 1,
            textAlign: "center",
            cursor: "var(--cursor-pointer)",
            userSelect: "text",
            ref: (el) => {
              el.addEventListener("click", (ev) => openJumpMenu(entry.win, ev));
            },
          },
          () => ui.cardLabel,
        ),
        // Former .slide-layer-chip rule. Empty by default; hides itself
        // via the `&:empty { display: none }` nested selector when the
        // reactive `layerLabel` is the empty string.
        Text(
          {
            font: "12px/1 'VT323', monospace",
            letterSpacing: "0.08em",
            textTransform: "uppercase",
            color: "rgb(var(--c-accent))",
            padding: "2px 6px",
            border: "1px solid rgb(var(--c-accent) / 0.5)",
            borderRadius: "3px",
            marginRight: "6px",
            "&:empty": { display: "none" },
          },
          () => ui.layerLabel,
        ),
        iconBtn({
          slot: "next",
          icon: "chevron-right",
          title: "Next Card",
          onClick: () => onNext(entry),
        }),
        ShareStatus({
          hidden: true,
          ref: (el) => {
            entry.shareStatusEl = el;
            el.addEventListener("click", () => entry.shareInfo?.toggle());
          },
        }),
      ),
    );
  }

  // Author-tool button. `data-tool-btn` is the bulk-query marker
  // (`root.querySelectorAll('[data-tool-btn]')` in author.js); `data-tool`
  // carries the tool name so the helper can both route the click and
  // toggle the [data-active] flag on the matching node.
  function toolBtn({ tool, icon, title }) {
    return Button({
      "data-tool-btn": "1",
      "data-tool": tool,
      ref: (el) => tooltip(el, title),
      label: Icon({ name: icon, size: 14 }),
    });
  }

  // Paint sub-toolbar button — same shape but with `data-paint-tool` and
  // `data-ptool` so paint-tool.js can bulk-wire + toggle active.
  function paintToolBtn({ ptool, icon, title }) {
    return Button({
      "data-paint-tool": "1",
      "data-ptool": ptool,
      ref: (el) => tooltip(el, title),
      label: Icon({ name: icon, size: 14 }),
    });
  }

  // Generic icon button used for the non-tool toolbar entries (clipart,
  // bg toggle, card ops, play/present, prev/next chevrons). Marker
  // `data-slide` tags the slot so author.js can locate clipart/bg-toggle
  // by attribute selector instead of class name.
  /**
   * @param {{ slot: string, icon: string, title?: string, onClick?: (e: any) => any }} opts
   */
  function iconBtn(opts) {
    const { slot, icon, title, onClick } = opts;
    return Button({
      "data-slide": slot,
      onClick,
      ref: (el) => {
        if (title) tooltip(el, title);
      },
      label: Icon({ name: icon, size: 14 }),
    });
  }

  // Former .slide-sep — a thin vertical accent-tinted line that visually
  // groups toolbar buttons. Rendered enough to fit the 4+ uses
  // (`styled(Box, ...)` doesn't help much here — the call sites already
  // pass nothing else, so a 0-arg helper reads cleaner).
  function sep() {
    return Box({
      style: {
        width: "1px",
        alignSelf: "stretch",
        background: "rgb(var(--c-fg) / 0.2)",
        margin: "0 4px",
      },
    });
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
// Cards are rendered into a hidden container *inside the window* — every
// rendered element carries its own inline styles (render.js writes them
// directly), so the host card div just needs position/overflow/dimensions.
// Present mode drops the author resize handles.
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
      // Tag the card host so drawPaintLayer's `[data-paint][data-layer=…]`
      // selector below can find its canvases. renderCard sets the host's
      // own position/overflow/width/height inline, so no CSS rule needed.
      el.dataset.slide = "card";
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
  const canvas = cardEl.querySelector(`canvas[data-paint][data-layer="${layer}"]`);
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
