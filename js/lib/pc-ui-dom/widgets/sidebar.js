// Sidebar — pc-ui widget wrapping the OS-level <cb-sidebar> +
// <cb-sidebar-section> + <cb-sidebar-item> custom elements.
//
// Two shapes:
//   1. sections: [{ header?, items: [{ value, label, count?, disabled? }] }]
//      — declarative item list, rebuilt reactively if `sections` is a
//        function.
//   2. children:  pass children directly, app builds its own item DOM.
//
// Props:
//   sections    — array OR () => array (reactive)
//   value       — currently active item value
//   onChange    — (value: string) => void
//   className   — extra class
//   ref         — (el) => void; the <cb-sidebar> host

import { h } from "../renderer.js";

/** @param {any} props */
export function Sidebar(props) {
  const { sections, value, onChange, className, ariaLabel, hidden, ref } = props;
  return h(
    "cb-sidebar",
    {
      class: className,
      "aria-label": ariaLabel,
      hidden,
      ref: (el) => {
        el.addEventListener("sidebar-change", (e) => {
          onChange?.(/** @type {any} */ (e).detail.value);
        });
        if (typeof ref === "function") ref(el);
      },
    },
    () => {
      const groups = typeof sections === "function" ? sections() : sections;
      const current = typeof value === "function" ? value() : value;
      const out = [];
      for (const g of groups || []) {
        const items = (g.items || []).filter((it) => !it.hidden);
        if (!items.length) continue;
        out.push(
          h(
            "cb-sidebar-section",
            { header: g.header || undefined },
            ...items.map((it) =>
              h(
                "cb-sidebar-item",
                {
                  value: it.value,
                  active: current != null && it.value === current,
                  disabled: !!it.disabled,
                },
                h("span", {}, it.label),
                it.count != null
                  ? h("span", { class: "pcui-sidebar-count" }, String(it.count))
                  : null,
              ),
            ),
          ),
        );
      }
      return out;
    },
  );
}
