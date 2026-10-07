import type { RichHtmlNode } from "../../../platform/renderer/rich-text-html.ts";

const integer = (value: string | undefined): number | undefined => {
  const match = value?.match(/^[\t\n\f\r ]*([+-]?\d+)/);
  if (!match) return undefined;
  const result = Number(match[1]);
  if (!Number.isSafeInteger(result))
    throw new Error("Rich list numbering exceeds supported integer precision");
  return result;
};

/** Original item ordinals for fragments that keep their numbering. */
export function richListOrdinals(list: RichHtmlNode): ReadonlyMap<number, number> {
  const ordinals = new Map<number, number>();
  if (list.tagName !== "OL") return ordinals;
  const reversed = Object.hasOwn(list.attributes, "reversed");
  let ordinal =
    integer(list.attributes.start) ??
    (reversed ? list.childNodes.filter((child) => child.tagName === "LI").length : 1);
  list.childNodes.forEach((child, i) => {
    if (child.tagName !== "LI") return;
    ordinal = integer(child.attributes.value) ?? ordinal;
    if (!Number.isSafeInteger(ordinal))
      throw new Error("Rich list numbering exceeds supported integer precision");
    ordinals.set(i, ordinal);
    ordinal += reversed ? -1 : 1;
  });
  return ordinals;
}
