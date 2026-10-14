// Shared import policy for the word-processor profile. Host realization does
// not decide which document links or artwork are admitted.
import type { RichTextHtmlPolicy } from "./rich-text-contract.ts";
import { PAGE_VOCABULARY } from "./rich-page-vocabulary.ts";
import { RICH_PICTURE_SOURCE } from "./rich-text-embeds.ts";

function allowedClipartSource(src: string | null): boolean {
  if (!src) return false;
  if (src.startsWith("img/clipart/") || src.startsWith("/img/clipart/")) return true;
  return /^data:image\/svg\+xml;base64,[A-Za-z0-9+/=]+$/.test(src);
}

export function wordProcessorPolicy(
  allowCustomLink: (href: string) => boolean,
): RichTextHtmlPolicy {
  return {
    dropTags: ["script", "iframe", "object", "embed", "link", "meta", "style"],
    vocabulary: PAGE_VOCABULARY,
    dropAttrPrefixes: ["on"],
    urlAttrs: ["href", "src"],
    allowUrl(attr, raw) {
      if (/^\s*javascript:/i.test(raw)) return false;
      if (attr !== "href") return true;
      const href = raw.trim();
      if (/^(#|\/|\.{0,2}\/)/.test(href)) return true;
      if (/^(https?|mailto|tel):/i.test(href)) return true;
      return allowCustomLink(href);
    },
    dropElement(tagName, attr) {
      if (tagName !== "IMG") return false;
      // A picture's bytes are in the document; any other image is Clipart.
      const picture = (attr("class") ?? "").split(/\s+/u).includes("picture");
      return picture
        ? !RICH_PICTURE_SOURCE.test(attr("src") ?? "")
        : !allowedClipartSource(attr("src"));
    },
  };
}
