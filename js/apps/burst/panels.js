// Burst — right-rail panels: Properties (fill / stroke / live effects /
// styles of the current selection) and Layers (a cb-tree of layers →
// objects). DOM-bound. The panel mutates the selected object directly and
// drives undo/save through the callbacks in `cb`:
//   cb.beginEdit() — snapshot for undo at the START of a drag gesture
//   cb.preview()   — re-render the canvas only (no undo, no save)
//   cb.endEdit()   — mark dirty + schedule save at gesture end
//   cb.commit(fn)  — discrete change: undo + fn + canvas + save + rebuild
//   cb.onSelect(id), cb.saveStyle(), cb.applyStyle(style)

import "../../components/cb-select.js";
import {
  convertFill,
  addEffect,
  removeEffect,
  moveEffect,
  alignInDoc,
  alignObjects,
  distributeObjects,
} from "./model.js";

function row(label, control) {
  const r = document.createElement("div");
  r.className = "burst-prop-row";
  const l = document.createElement("label");
  l.className = "burst-prop-label";
  l.textContent = label;
  r.append(l, control);
  return r;
}

function sectionTitle(text) {
  const d = document.createElement("div");
  d.className = "burst-prop-sub";
  d.textContent = text;
  return d;
}

// A color input that previews live (input) and commits on change. `get`/`set`
// read/write the model; `cb` drives undo/render/save.
function colorInput(get, set, cb) {
  const i = document.createElement("input");
  i.type = "color";
  i.className = "burst-prop-color";
  i.value = get() || "#000000";
  let editing = false;
  i.addEventListener("input", () => {
    if (!editing) {
      cb.beginEdit();
      editing = true;
    }
    set(i.value);
    cb.preview();
  });
  i.addEventListener("change", () => {
    editing = false;
    cb.endEdit();
  });
  return i;
}

/** @param {{ min?: number, step?: number }} [opts] */
function numberInput(get, set, cb, opts = {}) {
  const i = document.createElement("input");
  i.type = "number";
  i.className = "burst-prop-num";
  if (opts.min != null) i.min = String(opts.min);
  if (opts.step != null) i.step = String(opts.step);
  i.value = String(get());
  let editing = false;
  i.addEventListener("input", () => {
    if (!editing) {
      cb.beginEdit();
      editing = true;
    }
    set(Number(i.value));
    cb.preview();
  });
  i.addEventListener("change", () => {
    editing = false;
    cb.endEdit();
  });
  return i;
}

function select(options, value, onChange) {
  const s = document.createElement("cb-select");
  /** @type {any} */ (s).options = options;
  /** @type {any} */ (s).value = value;
  s.addEventListener("change", (/** @type {any} */ e) => onChange(e.detail.value));
  return s;
}

function iconButton(glyph, title, onClick) {
  const b = document.createElement("button");
  b.className = "burst-icon-btn";
  b.title = title;
  b.innerHTML = `<span class="px-icon ${glyph}"></span>`;
  b.addEventListener("click", onClick);
  return b;
}

/**
 * @param {Element} root  shadow content root
 * @param {object} cb     see header
 */
export function createPanels(root, cb) {
  const propsEl = root.querySelector(".burst-props");
  const emptyEl = /** @type {HTMLElement} */ (root.querySelector(".burst-props-empty"));
  const layersEl = root.querySelector(".burst-layers");

  root.querySelector(".burst-layer-add")?.addEventListener("click", () => cb.addLayer());
  root.querySelector(".burst-layer-del")?.addEventListener("click", () => cb.deleteLayer());

  // `objs` is the selected set: 0 → empty, 1 → full properties, >1 →
  // multi-object arrange (align between + distribute).
  function renderProps(objs, doc) {
    propsEl.replaceChildren();
    const list = Array.isArray(objs) ? objs : objs ? [objs] : [];
    if (emptyEl) emptyEl.hidden = true; // the Document section fills the gap
    if (list.length === 0) {
      buildDocSection(doc);
      buildSymbolsSection(doc);
      buildSlicesSection(doc);
      return;
    }
    if (list.length > 1) {
      buildMultiArrange(list);
      buildSymbolButton(false);
      return;
    }
    const obj = list[0];
    buildArrangeSection(obj, doc);
    if (obj.fill) buildFillSection(obj);
    if (obj.stroke) buildStrokeSection(obj);
    buildEffectsSection(obj);
    buildStylesSection(obj, doc);
    buildSymbolButton(obj.kind === "instance");

    propsEl.appendChild(
      row(
        "Rotation",
        numberInput(
          () => Math.round(obj.rotation || 0),
          (n) => (obj.rotation = ((n % 360) + 360) % 360),
          cb,
          { step: 15 },
        ),
      ),
    );
    propsEl.appendChild(
      row(
        "Opacity",
        numberInput(
          () => Math.round((obj.opacity ?? 1) * 100),
          (n) => (obj.opacity = Math.max(0, Math.min(1, n / 100))),
          cb,
          { min: 0, step: 5 },
        ),
      ),
    );
  }

  // Align/distribute controls for a multi-object selection.
  function buildMultiArrange(list) {
    const note = sectionTitle(`${list.length} selected`);
    propsEl.appendChild(note);
    propsEl.appendChild(sectionTitle("Align"));
    const bar = document.createElement("div");
    bar.className = "burst-align-bar";
    const aligns = [
      ["px-align-left", "Left", "left"],
      ["px-align-middle", "Center", "hcenter"],
      ["px-align-right", "Right", "right"],
      ["px-align-top", "Top", "top"],
      ["px-align-middle-vert", "Middle", "vcenter"],
      ["px-align-bottom", "Bottom", "bottom"],
    ];
    for (const [glyph, title, where] of aligns) {
      bar.appendChild(
        iconButton(glyph, title, () => cb.commitMany((objs) => alignObjects(objs, where))),
      );
    }
    propsEl.appendChild(bar);

    if (list.length >= 3) {
      propsEl.appendChild(sectionTitle("Distribute"));
      const dbar = document.createElement("div");
      dbar.className = "burst-align-bar";
      dbar.append(
        iconButton("px-align-middle", "Horizontally", () =>
          cb.commitMany((objs) => distributeObjects(objs, "h")),
        ),
        iconButton("px-align-middle-vert", "Vertically", () =>
          cb.commitMany((objs) => distributeObjects(objs, "v")),
        ),
      );
      propsEl.appendChild(dbar);
    }

    // Boolean path ops — combine the shapes into one compound path.
    propsEl.appendChild(sectionTitle("Combine"));
    const bbar = document.createElement("div");
    bbar.className = "burst-bool-bar";
    bbar.append(
      boolButton("Union", "union"),
      boolButton("Subtract", "subtract"),
      boolButton("Intersect", "intersect"),
      boolButton("Exclude", "exclude"),
    );
    propsEl.appendChild(bbar);
  }

  function boolButton(label, op) {
    const b = document.createElement("button");
    b.className = "cb-button burst-bool-btn";
    b.textContent = label;
    b.addEventListener("click", () => cb.booleanOp(op));
    return b;
  }

  // Document properties shown when nothing is selected: canvas size + bg.
  function buildDocSection(doc) {
    if (!doc) return;
    propsEl.appendChild(sectionTitle("Document"));
    propsEl.appendChild(
      row(
        "Width",
        numberInput(
          () => doc.width,
          (n) => (doc.width = Math.max(1, Math.round(n))),
          cb,
          { min: 1, step: 10 },
        ),
      ),
    );
    propsEl.appendChild(
      row(
        "Height",
        numberInput(
          () => doc.height,
          (n) => (doc.height = Math.max(1, Math.round(n))),
          cb,
          { min: 1, step: 10 },
        ),
      ),
    );
    propsEl.appendChild(
      row(
        "Background",
        select(
          [
            { value: "color", label: "Color" },
            { value: "transparent", label: "Transparent" },
          ],
          doc.bg ? "color" : "transparent",
          (v) => cb.commitDoc((d) => (d.bg = v === "transparent" ? null : d.bg || "#ffffff")),
        ),
      ),
    );
    if (doc.bg) {
      propsEl.appendChild(
        row(
          "Color",
          colorInput(
            () => doc.bg,
            (c) => (doc.bg = c),
            cb,
          ),
        ),
      );
    }
  }

  // "Create symbol" (any selection) + "Edit symbol" (when an instance).
  function buildSymbolButton(isInstance) {
    propsEl.appendChild(sectionTitle("Symbol"));
    const bar = document.createElement("div");
    bar.className = "burst-bool-bar";
    const create = document.createElement("button");
    create.className = "cb-button burst-bool-btn";
    create.textContent = "Create symbol";
    create.addEventListener("click", () => cb.createSymbol());
    bar.appendChild(create);
    if (isInstance) {
      const edit = document.createElement("button");
      edit.className = "cb-button burst-bool-btn";
      edit.textContent = "Edit symbol";
      edit.addEventListener("click", () => cb.editSymbol());
      bar.appendChild(edit);
    }
    propsEl.appendChild(bar);
  }

  // Symbols library (shown with nothing selected): place / delete each.
  function buildSymbolsSection(doc) {
    const symbols = doc?.symbols || [];
    if (!symbols.length) return;
    propsEl.appendChild(sectionTitle("Symbols"));
    for (const s of symbols) {
      const r = document.createElement("div");
      r.className = "burst-slice-row";
      const name = document.createElement("span");
      name.className = "burst-slice-name";
      name.textContent = `${s.name} (${Math.round(s.w)}×${Math.round(s.h)})`;
      const tools = document.createElement("span");
      tools.className = "burst-fx-tools";
      tools.append(
        iconButton("px-plus", "Place instance", () => cb.placeInstance(s.id)),
        iconButton("px-close", "Delete symbol", () => cb.deleteSymbol(s.id)),
      );
      r.append(name, tools);
      propsEl.appendChild(r);
    }
  }

  // Slices list (web-export regions) with per-slice export + delete.
  function buildSlicesSection(doc) {
    const slices = doc?.slices || [];
    if (!slices.length) return;
    propsEl.appendChild(sectionTitle("Slices"));
    for (const s of slices) {
      const r = document.createElement("div");
      r.className = "burst-slice-row";
      const name = document.createElement("span");
      name.className = "burst-slice-name";
      name.textContent = `${s.name} (${s.w}×${s.h})`;
      const tools = document.createElement("span");
      tools.className = "burst-fx-tools";
      tools.append(
        iconButton("px-download", "Export PNG", () => cb.exportSlice(s)),
        iconButton("px-close", "Delete slice", () => cb.deleteSlice(s.id)),
      );
      r.append(name, tools);
      propsEl.appendChild(r);
    }
  }

  // Align the selection within the document bounds.
  function buildArrangeSection(obj, doc) {
    propsEl.appendChild(sectionTitle("Align to canvas"));
    const bar = document.createElement("div");
    bar.className = "burst-align-bar";
    const btns = [
      ["px-align-left", "Left", "left"],
      ["px-align-middle", "Center", "hcenter"],
      ["px-align-right", "Right", "right"],
      ["px-align-top", "Top", "top"],
      ["px-align-middle-vert", "Middle", "vcenter"],
      ["px-align-bottom", "Bottom", "bottom"],
    ];
    for (const [glyph, title, where] of btns) {
      bar.appendChild(iconButton(glyph, title, () => cb.commit(() => alignInDoc(obj, doc, where))));
    }
    propsEl.appendChild(bar);
  }

  function buildFillSection(obj) {
    propsEl.appendChild(sectionTitle("Fill"));
    propsEl.appendChild(
      row(
        "Type",
        select(
          [
            { value: "solid", label: "Solid" },
            { value: "linear", label: "Linear" },
            { value: "radial", label: "Radial" },
          ],
          obj.fill.type,
          (v) => cb.commit(() => (obj.fill = convertFill(obj.fill, v))),
        ),
      ),
    );
    if (obj.fill.type === "solid") {
      propsEl.appendChild(
        row(
          "Color",
          colorInput(
            () => obj.fill.color,
            (c) => (obj.fill.color = c),
            cb,
          ),
        ),
      );
    } else {
      obj.fill.stops.forEach((stop, i) => {
        propsEl.appendChild(
          row(
            i === 0 ? "Start" : i === obj.fill.stops.length - 1 ? "End" : `Stop ${i}`,
            colorInput(
              () => stop.color,
              (c) => (stop.color = c),
              cb,
            ),
          ),
        );
      });
      if (obj.fill.type === "linear") {
        propsEl.appendChild(
          row(
            "Angle",
            numberInput(
              () => obj.fill.angle ?? 90,
              (n) => (obj.fill.angle = n),
              cb,
              { step: 15 },
            ),
          ),
        );
      }
    }
  }

  function buildStrokeSection(obj) {
    propsEl.appendChild(sectionTitle("Stroke"));
    propsEl.appendChild(
      row(
        "Color",
        colorInput(
          () => obj.stroke.color,
          (c) => (obj.stroke.color = c),
          cb,
        ),
      ),
    );
    propsEl.appendChild(
      row(
        "Width",
        numberInput(
          () => obj.stroke.width,
          (n) => (obj.stroke.width = Math.max(0, n)),
          cb,
          { min: 0, step: 1 },
        ),
      ),
    );
    propsEl.appendChild(
      row(
        "Align",
        select(
          [
            { value: "center", label: "Center" },
            { value: "inside", label: "Inside" },
            { value: "outside", label: "Outside" },
          ],
          obj.stroke.align || "center",
          (v) => cb.commit(() => (obj.stroke.align = v)),
        ),
      ),
    );
    propsEl.appendChild(
      row(
        "Cap",
        select(
          [
            { value: "butt", label: "Butt" },
            { value: "round", label: "Round" },
            { value: "square", label: "Square" },
          ],
          obj.stroke.cap || "butt",
          (v) => cb.commit(() => (obj.stroke.cap = v)),
        ),
      ),
    );
    propsEl.appendChild(
      row(
        "Join",
        select(
          [
            { value: "miter", label: "Miter" },
            { value: "round", label: "Round" },
            { value: "bevel", label: "Bevel" },
          ],
          obj.stroke.join || "miter",
          (v) => cb.commit(() => (obj.stroke.join = v)),
        ),
      ),
    );
    propsEl.appendChild(
      row(
        "Dashed",
        select(
          [
            { value: "no", label: "No" },
            { value: "yes", label: "Yes" },
          ],
          obj.stroke.dash?.length ? "yes" : "no",
          (v) => cb.commit(() => (obj.stroke.dash = v === "yes" ? [4, 3] : null)),
        ),
      ),
    );
  }

  function buildEffectsSection(obj) {
    const title = sectionTitle("Effects");
    const add = select(
      [
        { value: "", label: "+ Add" },
        { value: "shadow", label: "Drop Shadow" },
        { value: "glow", label: "Glow" },
        { value: "blur", label: "Blur" },
        { value: "adjust", label: "Color Adjust" },
      ],
      "",
      (v) => {
        if (v) cb.commit(() => addEffect(obj, v));
      },
    );
    add.className = "burst-fx-add";
    title.appendChild(add);
    propsEl.appendChild(title);

    (obj.effects || []).forEach((fx, i) => {
      const head = document.createElement("div");
      head.className = "burst-fx-head";
      const name = document.createElement("span");
      name.textContent = fxLabel(fx.type);
      const tools = document.createElement("span");
      tools.className = "burst-fx-tools";
      tools.append(
        iconButton("px-chevron-up", "Move up", () => cb.commit(() => moveEffect(obj, i, -1))),
        iconButton("px-chevron-down", "Move down", () => cb.commit(() => moveEffect(obj, i, 1))),
        iconButton("px-close", "Remove", () => cb.commit(() => removeEffect(obj, i))),
      );
      head.append(name, tools);
      propsEl.appendChild(head);
      buildEffectParams(fx);
    });
  }

  function buildEffectParams(fx) {
    if (fx.type === "shadow" || fx.type === "glow") {
      propsEl.appendChild(
        row(
          "Color",
          colorInput(
            () => fx.color,
            (c) => (fx.color = c),
            cb,
          ),
        ),
      );
      propsEl.appendChild(
        row(
          "Blur",
          numberInput(
            () => fx.blur,
            (n) => (fx.blur = Math.max(0, n)),
            cb,
            { min: 0, step: 1 },
          ),
        ),
      );
      if (fx.type === "shadow") {
        propsEl.appendChild(
          row(
            "Offset X",
            numberInput(
              () => fx.dx,
              (n) => (fx.dx = n),
              cb,
              { step: 1 },
            ),
          ),
        );
        propsEl.appendChild(
          row(
            "Offset Y",
            numberInput(
              () => fx.dy,
              (n) => (fx.dy = n),
              cb,
              { step: 1 },
            ),
          ),
        );
      }
    } else if (fx.type === "blur") {
      propsEl.appendChild(
        row(
          "Amount",
          numberInput(
            () => fx.amount,
            (n) => (fx.amount = Math.max(0, n)),
            cb,
            { min: 0, step: 1 },
          ),
        ),
      );
    } else if (fx.type === "adjust") {
      propsEl.appendChild(
        row(
          "Brightness",
          numberInput(
            () => Math.round(fx.brightness * 100),
            (n) => (fx.brightness = Math.max(0, n / 100)),
            cb,
            { min: 0, step: 10 },
          ),
        ),
      );
      propsEl.appendChild(
        row(
          "Saturation",
          numberInput(
            () => Math.round(fx.saturation * 100),
            (n) => (fx.saturation = Math.max(0, n / 100)),
            cb,
            { min: 0, step: 10 },
          ),
        ),
      );
    }
  }

  function buildStylesSection(obj, doc) {
    propsEl.appendChild(sectionTitle("Styles"));
    const save = document.createElement("button");
    save.className = "cb-button burst-style-save";
    save.textContent = "Save selection as style…";
    save.addEventListener("click", () => cb.saveStyle());
    propsEl.appendChild(save);
    const styles = doc?.styles || [];
    if (styles.length) {
      const list = document.createElement("div");
      list.className = "burst-style-list";
      for (const st of styles) {
        const chip = document.createElement("button");
        chip.className = "burst-style-chip";
        if (obj.styleRef === st.name) chip.classList.add("is-selected");
        const sw = document.createElement("span");
        sw.className = "burst-style-swatch";
        sw.style.background = st.fill?.color || st.fill?.stops?.[0]?.color || "transparent";
        chip.append(sw, document.createTextNode(st.name));
        chip.addEventListener("click", () => cb.applyStyle(st));
        list.appendChild(chip);
      }
      propsEl.appendChild(list);
    }
  }

  // Custom layers list: per-layer visibility + lock toggles, active-layer
  // highlight, and the layer's objects (front-to-back) as selectable rows.
  function renderLayers(doc, selectedId, activeLayerId) {
    layersEl.replaceChildren();
    // Front-most layer at the top of the list.
    for (const layer of [...doc.layers].reverse()) {
      const head = document.createElement("div");
      head.className = "burst-layer-head";
      if (layer.id === activeLayerId) head.classList.add("is-active");

      const vis = iconButton(layer.visible ? "px-eye" : "px-eye-off", "Show/hide layer", (e) => {
        e.stopPropagation();
        cb.toggleLayerVisible(layer.id);
      });
      const lock = iconButton(layer.locked ? "px-lock" : "px-unlock", "Lock/unlock layer", (e) => {
        e.stopPropagation();
        cb.toggleLayerLocked(layer.id);
      });
      const name = document.createElement("span");
      name.className = "burst-layer-name";
      name.textContent = layer.name;
      head.append(vis, lock, name);
      head.addEventListener("click", () => cb.activateLayer(layer.id));
      layersEl.appendChild(head);

      for (const o of [...layer.objects].reverse()) {
        const row = document.createElement("div");
        row.className = "burst-layer-obj";
        if (o.id === selectedId) row.classList.add("is-selected");
        row.textContent = o.name || o.kind;
        row.addEventListener("click", () => cb.onSelect(o.id));
        layersEl.appendChild(row);
      }
    }
  }

  return { renderProps, renderLayers };
}

function fxLabel(type) {
  return (
    { shadow: "Drop Shadow", glow: "Glow", blur: "Blur", adjust: "Color Adjust" }[type] || type
  );
}
