// DOM presentation of closed rich-text profiles. Content CSS and embed
// selectors stay here; HTML import policy is shared with the rich document
// model so a host cannot independently admit different links or artwork.

import type { RichTextOpts } from "./rich-text.ts";
import type { RichTextProfile } from "../rich-text-contract.ts";
import { wordProcessorPolicy } from "../rich-text-policy.ts";
import { RICH_TEXT_PAGE_BLOCKS as B, RICH_TEXT_PROFILE_LOOKS } from "../rich-text-profiles.ts";
import { cssColor } from "./css-color.ts";

const PAGE = RICH_TEXT_PROFILE_LOOKS["word-processor"];
const BOX = RICH_TEXT_PROFILE_LOOKS["text-box"];
const PRINT = PAGE.print;
if (!PRINT) throw new Error("Word processor profile has no print typography");
const edges = (padding: typeof PAGE.padding) =>
  `${String(padding.top)}px ${String(padding.right)}px ${String(padding.bottom)}px ${String(padding.left)}px`;

// A card's text box: the UI type, its own padding, no page chrome (the
// widget paints its background).
const TEXT_BOX_CSS = `
.text-box-editor {
  flex: 1 1 auto;
  overflow: hidden;
  padding: ${edges(BOX.padding)};
  font-family: ${BOX.fontFamily};
  font-size: ${String(BOX.size)}px;
  line-height: ${String(BOX.lineHeight)};
  color: rgb(var(--c-fg));
  outline: 0;
  cursor: var(--cursor-text);
}`;

const WORD_PROCESSOR_CSS = `
.write-editor {
  position: relative;
  flex: 1 1 auto;
  overflow-y: auto;
  padding: ${edges(PAGE.padding)};
  font-family: ${PAGE.fontFamily};
  font-size: ${String(PAGE.size)}px;
  line-height: ${String(PAGE.lineHeight)};
  background: var(--bg-input);
  color: rgb(var(--c-fg));
  outline: 0;
  cursor: var(--cursor-text);
}
.write-editor[data-empty-document]::before {
  content: ${JSON.stringify(B.placeholder.text)};
  color: ${cssColor(B.placeholder.color)};
  pointer-events: none;
  position: absolute;
  top: ${String(PAGE.padding.top)}px;
  left: ${String(PAGE.padding.left)}px;
}
.write-editor[aria-readonly="true"] {
  background: linear-gradient(${cssColor(B.readOnlyWash)}, ${cssColor(B.readOnlyWash)}), var(--bg-window);
  cursor: var(--cursor-default);
}
${(["H1", "H2", "H3"] as const)
  .map(
    (tag) =>
      `.write-editor ${tag.toLowerCase()} { font-size: ${String(B.heading.sizes[tag])}em; margin: ${String(B.heading.margin.top)}em 0 ${String(B.heading.margin.bottom)}em; font-weight: ${String(B.heading.weight)}; }`,
  )
  .join("\n")}
.write-editor blockquote {
  margin: ${String(B.quote.margin.top)}em 0 ${String(B.quote.margin.bottom)}em;
  padding: ${edges(B.quote.padding)};
  border-left: ${String(B.quote.rule)}px solid ${cssColor(B.quote.ruleColor)};
  color: ${cssColor(B.quote.foreground)};
  font-style: italic;
}
.write-editor pre {
  margin: ${String(B.code.margin.top)}em 0 ${String(B.code.margin.bottom)}em;
  padding: ${edges(B.code.padding)};
  background: ${cssColor(B.code.background)};
  border: ${String(B.code.border)}px solid ${cssColor(B.code.borderColor)};
  font-family: var(--font-mono);
  letter-spacing: 0;
  font-size: ${String(B.code.size)}px;
  white-space: pre-wrap;
}
.write-editor a { color: ${cssColor(B.link)}; text-decoration: underline; cursor: var(--cursor-pointer); }
.write-editor span.yore-rt-hit { background: ${cssColor(B.findMatch)}; border-radius: 1px; }
.write-editor span.yore-rt-hit.active { background: ${cssColor(B.findActive)}; color: rgb(var(--c-fg)); }
svg.fancytext { display: inline-block; vertical-align: middle; cursor: var(--cursor-pointer); user-select: none; margin: 0 2px; max-width: 100%; }
svg.fancytext.selected { outline: ${String(B.selectedObject.width)}px dashed ${cssColor(B.selectedObject.color)}; outline-offset: ${String(B.selectedObject.offset)}px; border-radius: ${String(B.selectedObject.radius)}px; }
img.clipart { display: inline-block; vertical-align: middle; max-width: 160px; max-height: 120px; margin: 0 2px; }
img.clipart.selected { outline: ${String(B.selectedObject.width)}px dashed ${cssColor(B.selectedObject.color)}; outline-offset: ${String(B.selectedObject.offset)}px; border-radius: ${String(B.selectedObject.radius)}px; }
img.picture { display: inline-block; vertical-align: middle; max-width: 100%; margin: 0 2px; }
img.picture.selected { outline: ${String(B.selectedObject.width)}px dashed ${cssColor(B.selectedObject.color)}; outline-offset: ${String(B.selectedObject.offset)}px; border-radius: ${String(B.selectedObject.radius)}px; }
/* Page's printed typography. The rest of the masking — hiding the window
   chrome, the desktop and every sibling of the printed subtree — is the shared
   job of sdk/platform/renderer/dom/print-styles.ts, keyed on \`.yore-print-target\`; only
   the black-on-white 12pt body belongs to this profile. (CLAUDE.md's one
   sanctioned hard-coded-colour exception is a print stylesheet.) */
@media print {
  .yore-print-target [role="search"] { display: none !important; }
  .write-editor.yore-print-target,
  .yore-print-target .write-editor {
    position: static !important; width: auto !important; height: auto !important;
    max-height: none !important; overflow: visible !important; padding: 0 !important;
    background: #fff !important; color: #000 !important; font-size: ${String(PRINT.size)}px; line-height: ${String(PRINT.lineHeight)};
  }
  .write-editor.yore-print-target a,
  .yore-print-target .write-editor a { color: #000 !important; text-decoration: underline !important; }
}`;

export function richTextOptions(
  profile: RichTextProfile,
  allowCustomLink: (href: string) => boolean,
): RichTextOpts {
  switch (profile) {
    case "word-processor":
      return {
        className: "write-editor",
        contentCss: WORD_PROCESSOR_CSS,
        policy: wordProcessorPolicy(allowCustomLink),
        embeds: [
          { selector: "svg.fancytext", kind: "fancytext" },
          { selector: "img.clipart", kind: "clipart" },
          { selector: "img.picture", kind: "picture" },
        ],
        spellcheck: false,
      };
    case "text-box":
      return {
        className: "text-box-editor",
        contentCss: TEXT_BOX_CSS,
        policy: wordProcessorPolicy(allowCustomLink),
        embeds: [],
        spellcheck: false,
      };
  }
}
