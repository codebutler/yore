// Tabs — pc-ui widget wrapping the OS-level <cb-tabs> + <cb-tab> custom
// elements. Apps shouldn't need to reach for the raw tag names or
// remember the IDL-vs-attribute footgun on `value=` for custom
// elements (the renderer's IDL_PROPS path used to clobber it; see the
// fix in renderer.js).
//
// Props:
//   items       — Array<{ value, label, disabled? }> OR () => array
//   value       — current tab value (string) OR () => string
//   onChange    — (value: string) => void; fires on user click
//   variant     — passthrough class on <cb-tabs> (e.g. "subtle")
//   className   — extra class names
//   ref         — (el: HTMLElement) => void; the <cb-tabs> host

import { h } from "../renderer.js";

/** @param {any} props */
export function Tabs(props) {
  const { items, value, onChange, variant, className, ariaLabel, hidden, ref } = props;
  const cls = ["cb-tabs", variant, className].filter(Boolean).join(" ");
  return h(
    "cb-tabs",
    {
      class: cls,
      "aria-label": ariaLabel,
      hidden,
      ref: (el) => {
        el.addEventListener("tab-change", (e) => {
          onChange?.(/** @type {any} */ (e).detail.value);
        });
        if (typeof ref === "function") ref(el);
      },
    },
    () => {
      const list = typeof items === "function" ? items() : items;
      const current = typeof value === "function" ? value() : value;
      return (list || []).map((it) => {
        // `label` can be a string, a single h() node, OR an array of
        // children (e.g. text + badge span). Normalize so the children
        // spread cleanly.
        const labelArgs = Array.isArray(it.label) ? it.label : [it.label];
        return h(
          "cb-tab",
          {
            value: it.value,
            active: current != null && it.value === current,
            disabled: !!it.disabled,
            title: it.title,
            "aria-label": it.ariaLabel,
          },
          ...labelArgs,
        );
      });
    },
  );
}
