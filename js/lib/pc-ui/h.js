// Shared hyperscript factory. Each backend's renderer.js calls
// makeHyperscript(...) with its createRenderer-bound primitives; the
// returned h() is identical in behavior regardless of backend.
//
//   h(kind, props, ...children)
//
// where `kind` is the universal primitive type — "box" | "text" |
// "image" | "canvas". Function-valued non-event props become reactive
// (wrapped in `effect`); children pass through `insert` so Solid's
// reconciliation (arrays / signals / mapArray output) just works.
//
// Solid ships solid-js/h, solid-js/html, and the JSX runtime, but all
// three are hard-coded to solid-js/web (DOM). For universal
// renderers, the intended path is JSX with a build step
// (babel-preset-solid pointing at the renderer's module). Since we
// don't have a build step, this ~25-line wrapper is the missing
// universal hyperscript adapter.
//
// `draw` is special-cased — the value is an imperative callback that
// needs a rendering context, not a getter whose return value is set
// on the node. The backend handles re-tracking inside its
// setProperty for that prop.

export function makeHyperscript({ createElement, setProp, insert, effect }) {
  return function h(kind, props, ...children) {
    const node = createElement(kind);

    if (props) {
      for (const [name, value] of Object.entries(props)) {
        if (name === "children" || name === "ref") continue;
        if (typeof value === "function" && !name.startsWith("on") && name !== "draw") {
          effect((prev) => {
            const v = value();
            setProp(node, name, v, prev);
            return v;
          });
        } else {
          setProp(node, name, value);
        }
      }
      if (typeof props.ref === "function") props.ref(node);
    }

    const all = children.length > 0 ? children : (props?.children ?? []);
    for (const c of all) {
      if (c == null) continue;
      insert(node, c);
    }

    return node;
  };
}
