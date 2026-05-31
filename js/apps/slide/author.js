// Author-mode controller: tool selection, drag-to-place, select/move/
// resize, double-click-to-edit. Mutates the live stack on win._instance
// and re-renders on every committed change.

import { renderCard, applyLayerDim } from "./render.js";
import { newObject, bgForCard } from "./model.js";
import { savedRangeWithin, restoreRange } from "../../shadow-selection.js";
import { tooltip } from "../../tooltip.js";
import { applyIconMaskStyle } from "../../lib/pc-ui-recipes/icon.js";

// `root` is the window's content root — a ShadowRoot for isolated windows
// (win.$root) — so body queries pierce the boundary and the inline-text
// selection helpers operate on the right Selection across engines.
export function attachAuthor(win, root, { scheduleSave }) {
  const cardEl = root.querySelector('[data-slide="card"]');
  // Window-state attributes (data-play, data-paint-active, data-edit-layer)
  // live on the shadow host (cb-body). Author/paint/play modules toggle
  // them imperatively, then react to them in JS — no more :host()-driven
  // CSS, the styling is inline.
  const host = /** @type {HTMLElement} */ (root.host || win);
  // The card must be focusable so it can hold keyboard focus after a
  // pointer interaction — that's what lets the window-level Ctrl+Z / Delete
  // handlers receive keydowns once you've dragged an object (see the
  // pointerdown handler below). Mirrors Sheet's focusable grid.
  cardEl.setAttribute("tabindex", "0");
  let tool = "pointer";
  let selectedId = null;

  function setTool(name) {
    const prev = tool;
    tool = name;
    cardEl.dataset.tool = name;
    // Inline cursor: object-insert tools draw a crosshair over the card so
    // the user sees they're about to plop something. Pointer mode clears it.
    cardEl.style.cursor = name === "pointer" || name === "paint" ? "" : "var(--cursor-crosshair)";
    root.querySelectorAll("[data-tool-btn]").forEach((b) => {
      if (b.dataset.tool === name) b.setAttribute("data-active", "true");
      else b.removeAttribute("data-active");
    });
    if (name !== "pointer") select(null);
    // Paint hook (Task 6) — index.js sets these on win._instance.
    if (name === "paint") win._instance.paintTool?.activate();
    else if (prev === "paint") {
      win._instance.paintTool?.deactivate();
      rerender();
    }
  }
  root.querySelectorAll("[data-tool-btn]").forEach((b) => {
    b.addEventListener("click", () => setTool(b.dataset.tool));
  });
  setTool("pointer");

  // Layer toggle ("Edit Background" button). Flips win._instance.editLayer
  // between 'card' and 'bg'. Clears selection on flip — selection IDs are
  // not unique across layers, so the previous selectedId may belong to
  // the now-hidden-from-editing layer.
  const bgToggleBtn = root.querySelector('[data-slide="bg-toggle"]');
  bgToggleBtn?.addEventListener("click", () => {
    if (host.dataset.play === "1") return;
    const entry = win._instance;
    // Order matters when paint is active: deactivate FIRST (commits the
    // OLD layer's canvas to the OLD layer's .paint), THEN flip, THEN
    // re-activate against the NEW layer. Flipping first would cause
    // commit() to read the new editLayer and save the wrong canvas.
    if (tool === "paint") win._instance.paintTool?.deactivate();
    entry.editLayer = entry.editLayer === "bg" ? "card" : "bg";
    syncLayerUI();
    select(null);
    if (tool === "paint") win._instance.paintTool?.activate();
    win._instance.updateStatusLabel?.();
  });

  function syncLayerUI() {
    const { editLayer } = win._instance;
    if (editLayer === "bg") {
      host.dataset.editLayer = "bg";
      bgToggleBtn?.setAttribute("data-active", "true");
    } else {
      delete host.dataset.editLayer;
      bgToggleBtn?.removeAttribute("data-active");
    }
    // render.js's helper recomputes the dim opacity for every layered
    // child based on the host's data-edit-layer.
    applyLayerDim(cardEl);
  }
  // Default state.
  syncLayerUI();

  root.querySelector('[data-slide="clipart"]')?.addEventListener("click", async () => {
    if (host.dataset.play === "1") return;
    setTool("pointer");
    const { openClipartPicker } = await import("../../clipart.js");
    const result = await openClipartPicker();
    if (!result) return;
    const { stack } = win._instance;
    const dim = await imgDimensions(result.dataUrl);
    const w = Math.min(dim.w, stack.width);
    const h = Math.min(dim.h, stack.height);
    const x = Math.max(0, Math.round((stack.width - w) / 2));
    const y = Math.max(0, Math.round((stack.height - h) / 2));
    const obj = newObject("image", { x, y, w, h, src: result.dataUrl });
    currentLayer().objects.push(obj);
    rerender();
    select(obj.id);
    scheduleSave(win);
  });

  function select(id) {
    selectedId = id;
    const activeLayer = win._instance.editLayer;
    cardEl.querySelectorAll("[data-obj]").forEach((el) => {
      const hit = el.dataset.id === id && el.dataset.layer === activeLayer;
      // Selection outline (former .slide-obj.is-selected rule).
      el.style.outline = hit ? "1px dashed rgb(var(--c-accent))" : "";
      el.style.outlineOffset = hit ? "2px" : "";
      // Resize handle is hidden by default (set in render.js); flip to
      // display:block on the selected object so the corner grabber shows.
      const handle = /** @type {HTMLElement | null} */ (el.querySelector("[data-resize]"));
      if (handle) handle.style.display = hit ? "block" : "none";
    });
  }
  function currentCard() {
    const { stack } = win._instance;
    return stack.cards[stack.current];
  }
  // The container whose `.objects` array gets mutated by drag-to-place,
  // move, resize, delete. Driven by editLayer on the window instance.
  function currentLayer() {
    const { stack, editLayer } = win._instance;
    if (editLayer === "bg") return bgForCard(stack, currentCard());
    return currentCard();
  }
  function findObj(id) {
    return currentLayer().objects.find((o) => o.id === id);
  }
  function rerender() {
    const { stack } = win._instance;
    const card = currentCard();
    renderCard(cardEl, card, bgForCard(stack, card), {
      mode: "author",
      width: stack.width,
      height: stack.height,
    });
    if (selectedId) select(selectedId);
  }

  cardEl.addEventListener("pointerdown", (e) => {
    // Play mode owns clicks while active — bail.
    if (host.dataset.play === "1") return;
    // While a text field is being edited, let the browser handle caret
    // placement and drag-selection (so you can select a word to format)
    // instead of starting an object move — and don't steal its focus.
    if (/** @type {HTMLElement} */ (e.target).closest('[contenteditable="true"]')) return;
    // Pull keyboard focus into the window so the window-level Ctrl+Z /
    // Delete listeners fire after a pointer drag. The card is a plain div;
    // clicking it would otherwise blur focus to <body> and the keydown
    // would never reach the window (bringToFront only restacks z-index).
    cardEl.focus();
    // Paint mode owns its own pointerdown — bail.
    if (tool === "paint") return;
    const activeLayer = win._instance.editLayer; // 'card' | 'bg'
    const objEl = /** @type {HTMLElement | null} */ (e.target.closest("[data-obj]"));
    const handle = e.target.closest("[data-resize]");
    // Ignore clicks on objects that belong to the inactive layer.
    if (objEl && objEl.dataset.layer !== activeLayer) {
      select(null);
      return;
    }

    if (tool === "pointer") {
      if (handle && objEl) {
        beginResize(objEl, e);
      } else if (objEl) {
        select(objEl.dataset.id);
        beginMove(objEl, e);
      } else select(null);
      return;
    }

    if (tool === "image") {
      e.preventDefault();
      (async () => {
        const { pickPath } = await import("../../file-picker.js");
        const path = await pickPath({ mode: "open", accept: ["image"] });
        if (!path) {
          setTool("pointer");
          return;
        }
        const { readBlob } = await import("../../vfs/index.js");
        const blob = await readBlob(path);
        const src = await blobToDataURL(blob);
        const dim = await imgDimensions(src);
        const { stack } = win._instance;
        const r2 = cardEl.getBoundingClientRect();
        const x = Math.round(e.clientX - r2.left);
        const y = Math.round(e.clientY - r2.top);
        const w = Math.min(dim.w, stack.width - x);
        const h = Math.min(dim.h, stack.height - y);
        const obj = newObject("image", { x, y, w, h, src });
        currentLayer().objects.push(obj);
        rerender();
        select(obj.id);
        setTool("pointer");
        scheduleSave(win);
      })();
      return;
    }

    const r = cardEl.getBoundingClientRect();
    const x = Math.round(e.clientX - r.left);
    const y = Math.round(e.clientY - r.top);

    const obj = newObject(tool, { x, y, w: 1, h: 1 });
    currentLayer().objects.push(obj);
    rerender();
    select(obj.id);
    const newEl = cardEl.querySelector(`[data-obj][data-id="${obj.id}"]`);
    beginResize(newEl, e, /*fromZero*/ true);
  });

  function beginMove(objEl, downEv) {
    const obj = findObj(objEl.dataset.id);
    const startX = downEv.clientX,
      startY = downEv.clientY;
    const ox = obj.x,
      oy = obj.y;
    const { stack } = win._instance;
    const move = (ev) => {
      obj.x = clamp(ox + ev.clientX - startX, 0, stack.width - obj.w);
      obj.y = clamp(oy + ev.clientY - startY, 0, stack.height - obj.h);
      objEl.style.left = obj.x + "px";
      objEl.style.top = obj.y + "px";
    };
    const up = () => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
      scheduleSave(win);
    };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
  }

  function beginResize(objEl, downEv, fromZero = false) {
    const obj = findObj(objEl.dataset.id);
    const r = cardEl.getBoundingClientRect();
    const ow = obj.w,
      oh = obj.h;
    const startX = downEv.clientX,
      startY = downEv.clientY;
    const move = (ev) => {
      if (fromZero) {
        obj.w = Math.max(10, Math.round(ev.clientX - r.left - obj.x));
        obj.h = Math.max(10, Math.round(ev.clientY - r.top - obj.y));
      } else {
        obj.w = Math.max(10, ow + ev.clientX - startX);
        obj.h = Math.max(10, oh + ev.clientY - startY);
      }
      objEl.style.width = obj.w + "px";
      objEl.style.height = obj.h + "px";
    };
    const up = () => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
      if (fromZero && tool !== "pointer") setTool("pointer");
      // Vector shapes redraw their SVG at the committed size so the
      // stroke stops scaling with the box; cheap for every kind.
      rerender();
      scheduleSave(win);
    };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
  }

  // Double-click on a text field → contenteditable inline edit with a
  // floating Bold/Italic/Underline bar. On blur the contenteditable DOM
  // is serialized back into rich runs (never stored as raw HTML).
  cardEl.addEventListener("dblclick", (e) => {
    if (host.dataset.play === "1") return;
    const objEl = /** @type {HTMLElement | null} */ (
      /** @type {HTMLElement} */ (e.target).closest('[data-kind="text"]')
    );
    if (!objEl) return;
    const obj = findObj(objEl.dataset.id);
    if (!obj) return;
    objEl.setAttribute("contenteditable", "true");
    // Former .slide-obj-text[contenteditable="true"] rule: lift the
    // background + accent halo while typing.
    objEl.style.background = "var(--bg-input)";
    objEl.style.boxShadow = "0 0 0 1px rgb(var(--c-accent))";
    objEl.style.outline = "none";
    objEl.focus();
    editingEl = objEl;
    showFormatBar(obj);
    const endEdit = async () => {
      objEl.removeEventListener("blur", endEdit);
      objEl.removeAttribute("contenteditable");
      objEl.style.background = "";
      objEl.style.boxShadow = "";
      // Don't blank objEl.style.outline — select() applies the dashed
      // selection outline through the same property.
      if (editingEl === objEl) editingEl = null;
      hideFormatBar();
      const { serializeRich, hasFormatting, richToPlain } = await import("./rich.js");
      const rich = serializeRich(objEl);
      obj.content = richToPlain(rich) || objEl.textContent || "";
      if (hasFormatting(rich)) obj.rich = rich;
      else delete obj.rich;
      rerender();
      select(obj.id);
      scheduleSave(win);
    };
    objEl.addEventListener("blur", endEdit);
  });

  // Floating text-format bar — created once, parked in the card frame
  // (which survives card re-renders, unlike the card element itself).
  // `editingEl` is the contenteditable text object currently being edited;
  // the format buttons read/restore its selection through the shadow-aware
  // helper so execCommand formats the right run on Safari/Firefox (where
  // document.getSelection() reports the shadow host, not the editor).
  let formatBar = null;
  let editingEl = null;
  function ensureFormatBar() {
    if (formatBar) return formatBar;
    const frame = root.querySelector('[data-slide="card-frame"]');
    const bar = document.createElement("div");
    // Former .slide-text-format rule. Inline so style.css can stay deleted.
    bar.style.position = "absolute";
    bar.style.display = "none";
    bar.style.zIndex = "20";
    bar.style.gap = "2px";
    bar.style.padding = "2px";
    bar.style.background = "var(--bg-window)";
    bar.style.border = "1px solid rgb(var(--c-fg) / 0.4)";
    bar.style.borderRadius = "4px";
    bar.style.boxShadow = "0 2px 6px rgb(0 0 0 / 0.25)";
    const mkBtn = (cmd, icon, tip) => {
      const b = document.createElement("button");
      b.type = "button";
      // Former .slide-text-format button rule — square format buttons.
      b.style.width = "26px";
      b.style.height = "22px";
      b.style.display = "flex";
      b.style.alignItems = "center";
      b.style.justifyContent = "center";
      b.style.padding = "0";
      const ic = document.createElement("span");
      applyIconMaskStyle(ic, icon);
      b.appendChild(ic);
      // Tooltip via the per-element API — the global data-tooltip scraper
      // is a document-level delegate that can't see into the shadow root.
      tooltip(b, tip);
      // mousedown + preventDefault keeps the contenteditable selection so
      // execCommand formats the highlighted run instead of losing focus.
      // Re-assert that selection on the editor's root first: across engines
      // execCommand acts on the active Selection, which inside a shadow must
      // be restored from the shadow-spanning range (Safari/Firefox).
      b.addEventListener("mousedown", (ev) => {
        ev.preventDefault();
        if (editingEl) {
          const range = savedRangeWithin(root, editingEl);
          editingEl.focus();
          restoreRange(root, range);
        }
        document.execCommand(cmd);
      });
      return b;
    };
    bar.append(
      mkBtn("bold", "px-bold-solid", "Bold"),
      mkBtn("italic", "px-italics-solid", "Italic"),
      mkBtn("underline", "px-underline-solid", "Underline"),
    );
    frame?.appendChild(bar);
    formatBar = bar;
    return bar;
  }
  function showFormatBar(obj) {
    const bar = ensureFormatBar();
    bar.style.left = obj.x + "px";
    bar.style.top = (obj.y >= 28 ? obj.y - 28 : obj.y + obj.h + 4) + "px";
    bar.style.display = "flex";
  }
  function hideFormatBar() {
    if (formatBar) formatBar.style.display = "none";
  }

  // Double-click on a button → open properties dialog.
  cardEl.addEventListener("dblclick", async (e) => {
    if (host.dataset.play === "1") return;
    const objEl = e.target.closest('[data-kind="button"]');
    if (!objEl) return;
    const obj = findObj(objEl.dataset.id);
    if (!obj) return;
    e.stopPropagation();
    await openButtonDialog(obj);
  });

  // Double-click on a shape → open shape properties dialog.
  cardEl.addEventListener("dblclick", async (e) => {
    if (host.dataset.play === "1") return;
    const objEl = /** @type {HTMLElement | null} */ (
      /** @type {HTMLElement} */ (e.target).closest('[data-kind="shape"]')
    );
    if (!objEl) return;
    const obj = findObj(objEl.dataset.id);
    if (!obj) return;
    e.stopPropagation();
    await openShapeDialog(obj);
  });

  async function openShapeDialog(obj) {
    const { customDialog } = await import("../../dialog.js");
    const wrap = document.createElement("div");

    const typeRow = document.createElement("label");
    typeRow.append("Shape");
    typeRow.appendChild(document.createElement("br"));
    const typeSel = document.createElement("cb-select");
    typeSel.style.width = "100%";
    /** @type {any} */ (typeSel).options = [
      { value: "rect", label: "Rectangle" },
      { value: "ellipse", label: "Ellipse" },
      { value: "line", label: "Line" },
    ];
    /** @type {any} */ (typeSel).value = obj.shape || "rect";
    typeRow.appendChild(typeSel);
    wrap.appendChild(typeRow);

    wrap.appendChild(document.createElement("br"));

    const strokeRow = document.createElement("label");
    strokeRow.append("Stroke");
    strokeRow.appendChild(document.createElement("br"));
    const strokeColor = document.createElement("input");
    strokeColor.type = "color";
    strokeColor.value = obj.stroke || "#000000";
    const strokeWidth = document.createElement("input");
    strokeWidth.type = "range";
    strokeWidth.min = "1";
    strokeWidth.max = "20";
    strokeWidth.value = String(obj.strokeWidth ?? 2);
    strokeWidth.style.marginLeft = "8px";
    strokeWidth.style.verticalAlign = "middle";
    strokeRow.appendChild(strokeColor);
    strokeRow.appendChild(strokeWidth);
    wrap.appendChild(strokeRow);

    wrap.appendChild(document.createElement("br"));

    const fillRow = document.createElement("label");
    fillRow.append("Fill");
    fillRow.appendChild(document.createElement("br"));
    const fillSel = document.createElement("cb-select");
    /** @type {any} */ (fillSel).options = [
      { value: "none", label: "No fill" },
      { value: "solid", label: "Solid" },
    ];
    const hasFill = obj.fill && obj.fill !== "none";
    /** @type {any} */ (fillSel).value = hasFill ? "solid" : "none";
    const fillColor = document.createElement("input");
    fillColor.type = "color";
    fillColor.value = hasFill ? obj.fill : "#cccccc";
    fillColor.style.marginLeft = "8px";
    fillRow.appendChild(fillSel);
    fillRow.appendChild(fillColor);
    wrap.appendChild(fillRow);

    const syncFill = () => {
      const isLine = /** @type {any} */ (typeSel).value === "line";
      fillRow.hidden = isLine;
      fillColor.style.display =
        /** @type {any} */ (fillSel).value === "solid" && !isLine ? "" : "none";
    };
    typeSel.addEventListener("change", syncFill);
    fillSel.addEventListener("change", syncFill);
    syncFill();

    const ok = await customDialog({
      title: "Shape",
      body: wrap,
      okLabel: "OK",
      cancelLabel: "Cancel",
    });
    if (!ok) return;
    obj.shape = /** @type {any} */ (typeSel).value;
    obj.stroke = strokeColor.value;
    obj.strokeWidth = Number(strokeWidth.value) || 1;
    obj.fill = /** @type {any} */ (fillSel).value === "solid" ? fillColor.value : "none";
    rerender();
    scheduleSave(win);
  }

  async function openButtonDialog(obj) {
    // dialog.js only allows one custom dialog at a time — opening
    // pickPath would force-close this one, dropping unsaved edits. So
    // when the user clicks "Choose…" we deliberately close this dialog,
    // run pickPath, then reopen pre-populated with the picked path
    // (and whatever else they had typed). The driver below loops over
    // that round-trip until the user OKs or Cancels.
    /** @type {{ label: string, linkKey: string, url: string, path: string, script: string }} */
    let draft = {
      label: obj.label || "",
      linkKey: linkToKey(obj.link),
      url: obj.link?.kind === "url" ? obj.link.url : "",
      path: obj.link?.kind === "file" ? obj.link.path : "",
      script: obj.link?.kind === "script" ? obj.link.src : "",
    };

    while (true) {
      const result = await runButtonDialog(draft);
      if (result.action === "cancel") return;
      if (result.action === "pickFile") {
        draft = result.draft;
        const { pickPath } = await import("../../file-picker.js");
        const p = await pickPath({ mode: "open" });
        if (p) draft.path = p;
        continue; // reopen the dialog with the new path filled in
      }
      // action === 'ok'
      draft = result.draft;
      obj.label = draft.label;
      if (draft.linkKey === "url") obj.link = { kind: "url", url: draft.url };
      else if (draft.linkKey === "file") obj.link = { kind: "file", path: draft.path };
      else if (draft.linkKey === "script") obj.link = { kind: "script", src: draft.script };
      else obj.link = parseLinkKey(draft.linkKey);
      rerender();
      scheduleSave(win);
      return;
    }
  }

  /**
   * Build and show one pass of the Button dialog.
   * @param {{ label: string, linkKey: string, url: string, path: string, script: string }} draft
   * @returns {Promise<{ action: 'ok' | 'cancel' | 'pickFile', draft: { label: string, linkKey: string, url: string, path: string, script: string } }>}
   */
  async function runButtonDialog(draft) {
    const { customDialog } = await import("../../dialog.js");
    const { stack } = win._instance;

    const wrap = document.createElement("div");

    const labelRow = document.createElement("label");
    labelRow.append("Label");
    labelRow.appendChild(document.createElement("br"));
    const labelInput = document.createElement("input");
    labelInput.type = "text";
    labelInput.value = draft.label;
    labelInput.style.width = "100%";
    labelRow.appendChild(labelInput);
    wrap.appendChild(labelRow);

    wrap.appendChild(document.createElement("br"));

    const linkRow = document.createElement("label");
    linkRow.append("Link to");
    linkRow.appendChild(document.createElement("br"));
    const linkSel = document.createElement("cb-select");
    linkSel.style.width = "100%";
    /** @type {any} */ (linkSel).options = [
      { value: "rel:next", label: "Next card" },
      { value: "rel:prev", label: "Previous card" },
      { value: "rel:first", label: "First card" },
      { value: "rel:last", label: "Last card" },
      ...stack.cards.map((_, i) => ({ value: "card:" + i, label: `Card ${i + 1}` })),
      { value: "url", label: "Open URL…" },
      { value: "file", label: "Open file…" },
      { value: "script", label: "Run script…" },
    ];
    /** @type {any} */ (linkSel).value = draft.linkKey;
    linkRow.appendChild(linkSel);
    wrap.appendChild(linkRow);

    // URL row
    const urlRow = document.createElement("div");
    urlRow.hidden = true;
    const urlLab = document.createElement("label");
    urlLab.append("URL");
    urlLab.appendChild(document.createElement("br"));
    const urlInput = document.createElement("input");
    urlInput.type = "url";
    urlInput.placeholder = "https://…";
    urlInput.style.width = "100%";
    urlInput.value = draft.url;
    urlLab.appendChild(urlInput);
    urlRow.appendChild(urlLab);
    wrap.appendChild(urlRow);

    // File row
    const fileRow = document.createElement("div");
    fileRow.hidden = true;
    const fileLab = document.createElement("label");
    fileLab.append("File");
    fileLab.appendChild(document.createElement("br"));
    const fileInput = document.createElement("input");
    fileInput.type = "text";
    fileInput.readOnly = true;
    fileInput.style.width = "80%";
    fileInput.value = draft.path;
    const filePick = document.createElement("button");
    filePick.type = "button";
    filePick.textContent = "Choose…";
    let pickRequested = false;
    filePick.addEventListener("click", () => {
      pickRequested = true;
      // Force-close the dialog by clicking its primary button — that
      // resolves the customDialog promise with the current state, then
      // the driver loop sees pickRequested=true and runs pickPath.
      /** @type {HTMLElement | null} */ (
        document.querySelector(".cb-dialog .cb-dialog-btn.primary")
      )?.click();
    });
    fileLab.appendChild(fileInput);
    fileLab.appendChild(filePick);
    fileRow.appendChild(fileLab);
    wrap.appendChild(fileRow);

    // Script row
    const scriptRow = document.createElement("div");
    scriptRow.hidden = true;
    const scriptLab = document.createElement("label");
    scriptLab.append("Script (Wren)");
    scriptLab.appendChild(document.createElement("br"));
    const scriptArea = document.createElement("textarea");
    scriptArea.rows = 6;
    scriptArea.spellcheck = false;
    scriptArea.placeholder =
      'Slide.next()\nSlide.answer("Hello!")\nSlide.openUrl("https://example.com")';
    scriptArea.value = draft.script;
    scriptArea.style.width = "100%";
    scriptArea.style.fontFamily = "'VT323', monospace";
    scriptArea.style.resize = "vertical";
    scriptLab.appendChild(scriptArea);
    scriptRow.appendChild(scriptLab);
    wrap.appendChild(scriptRow);

    const syncRows = () => {
      urlRow.hidden = /** @type {any} */ (linkSel).value !== "url";
      fileRow.hidden = /** @type {any} */ (linkSel).value !== "file";
      scriptRow.hidden = /** @type {any} */ (linkSel).value !== "script";
    };
    linkSel.addEventListener("change", syncRows);
    syncRows();

    const ok = await customDialog({
      title: "Button",
      body: wrap,
      okLabel: "OK",
      cancelLabel: "Cancel",
    });

    const snapshot = {
      label: labelInput.value,
      linkKey: /** @type {any} */ (linkSel).value,
      url: urlInput.value,
      path: fileInput.value,
      script: scriptArea.value,
    };
    if (pickRequested) return { action: "pickFile", draft: snapshot };
    if (!ok) return { action: "cancel", draft: snapshot };
    return { action: "ok", draft: snapshot };
  }

  function linkToKey(link) {
    if (!link) return "rel:next";
    if (link.kind === "rel") return "rel:" + link.dir;
    if (link.kind === "card") return "card:" + link.index;
    if (link.kind === "url") return "url";
    if (link.kind === "file") return "file";
    if (link.kind === "script") return "script";
    return "rel:next";
  }
  function parseLinkKey(key) {
    if (key.startsWith("rel:")) return { kind: "rel", dir: key.slice(4) };
    if (key.startsWith("card:")) return { kind: "card", index: Number(key.slice(5)) };
    return { kind: "rel", dir: "next" };
  }

  // Delete / Backspace removes current selection (but not while editing text).
  // The listener is on the light-DOM cb-window, so a keydown from inside the
  // shadow retargets its `target` to the host — walk the composed path to
  // find the real contenteditable (e.target.closest can't see into the shadow).
  win.addEventListener("keydown", (e) => {
    if (e.key !== "Delete" && e.key !== "Backspace") return;
    if (!selectedId) return;
    if (host.dataset.play === "1") return;
    if (
      e.composedPath().some((el) => el instanceof Element && el.matches('[contenteditable="true"]'))
    )
      return;
    const layer = currentLayer();
    layer.objects = layer.objects.filter((o) => o.id !== selectedId);
    select(null);
    rerender();
    scheduleSave(win);
  });

  function onCardChange() {
    select(null);
  }

  return { setTool, rerender, select, onCardChange, syncLayerUI };
}

function clamp(n, lo, hi) {
  return Math.max(lo, Math.min(hi, n));
}

function blobToDataURL(blob) {
  return new Promise((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => resolve(r.result);
    r.onerror = reject;
    r.readAsDataURL(blob);
  });
}

function imgDimensions(src) {
  return new Promise((resolve) => {
    const i = new Image();
    i.onload = () => resolve({ w: i.naturalWidth, h: i.naturalHeight });
    i.onerror = () => resolve({ w: 200, h: 150 });
    i.src = src;
  });
}
