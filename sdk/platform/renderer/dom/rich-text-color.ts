import { decodeRichTextColor, richTextColorAttribute } from "../rich-text-color-value.ts";
import { cssColor } from "./css-color.ts";

/** Realize a persisted semantic color without making CSS the editing owner. */
export function applyRichTextColor(element: Element): void {
  const value = element.getAttribute(richTextColorAttribute);
  if (value === null) return;
  if (!("style" in element)) throw new Error("Rich text color requires a styled element");
  (element as HTMLElement | SVGElement).style.setProperty(
    "color",
    cssColor(decodeRichTextColor(value)),
  );
}
