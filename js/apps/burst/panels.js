// Burst — right-rail panels: Properties (fill/stroke/geometry of the current
// selection) and Layers (a cb-tree of layers → objects). DOM-bound. The
// panel emits intent through the callbacks passed to createPanels; it never
// mutates the document itself, so undo/save stay funnelled through index.js.

import "../../components/cb-tree.js";

function row(label, control) {
  const r = document.createElement("div");
  r.className = "burst-prop-row";
  const l = document.createElement("label");
  l.className = "burst-prop-label";
  l.textContent = label;
  r.append(l, control);
  return r;
}

function colorInput(value, onInput) {
  const i = document.createElement("input");
  i.type = "color";
  i.className = "burst-prop-color";
  i.value = value || "#000000";
  i.addEventListener("input", () => onInput(i.value));
  return i;
}

/** @param {{ min?: number, step?: number }} [opts] */
function numberInput(value, onChange, opts = {}) {
  const i = document.createElement("input");
  i.type = "number";
  i.className = "burst-prop-num";
  if (opts.min != null) i.min = String(opts.min);
  if (opts.step != null) i.step = String(opts.step);
  i.value = String(value);
  i.addEventListener("change", () => onChange(Number(i.value)));
  return i;
}

/**
 * @param {Element} root  shadow content root
 * @param {object} cb     { onFill, onStroke, onStrokeWidth, onOpacity, onSelect }
 */
export function createPanels(root, cb) {
  const propsEl = root.querySelector(".burst-props");
  const emptyEl = /** @type {HTMLElement} */ (root.querySelector(".burst-props-empty"));
  const tree = /** @type {any} */ (root.querySelector(".burst-layers"));

  tree.addEventListener("tree-select", (/** @type {CustomEvent} */ e) => {
    if (e.detail.kind === "leaf") cb.onSelect(Number(e.detail.id));
  });

  function renderProps(obj) {
    propsEl.replaceChildren();
    const has = !!obj;
    if (emptyEl) emptyEl.hidden = has;
    if (!has) return;

    if (obj.fill && obj.fill.type === "solid") {
      propsEl.appendChild(
        row(
          "Fill",
          colorInput(obj.fill.color, (c) => cb.onFill(c)),
        ),
      );
    }
    if (obj.stroke) {
      propsEl.appendChild(
        row(
          "Stroke",
          colorInput(obj.stroke.color, (c) => cb.onStroke(c)),
        ),
      );
      propsEl.appendChild(
        row(
          "Width",
          numberInput(obj.stroke.width, (n) => cb.onStrokeWidth(n), { min: 0, step: 1 }),
        ),
      );
    }
    propsEl.appendChild(
      row(
        "Opacity",
        numberInput(Math.round((obj.opacity ?? 1) * 100), (n) => cb.onOpacity(n / 100), {
          min: 0,
          step: 5,
        }),
      ),
    );
  }

  function renderLayers(doc, selectedId) {
    tree.nodes = doc.layers.map((layer) => ({
      id: "layer:" + layer.id,
      label: layer.name,
      // Objects top-to-bottom so the tree's visual order matches z-order
      // (front-most at top).
      children: [...layer.objects].reverse().map((o) => ({
        id: String(o.id),
        label: o.name || o.kind,
      })),
    }));
    tree.expanded = new Set(doc.layers.map((l) => "layer:" + l.id));
    tree.value = selectedId != null ? String(selectedId) : null;
  }

  return { renderProps, renderLayers };
}
