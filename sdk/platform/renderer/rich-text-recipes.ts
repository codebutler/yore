// Renderer-private realization of closed rich-text profiles. Programs select
// a semantic profile and answer custom-link policy queries; native selectors,
// CSS, sanitizer mechanics, and persisted embed recognition stop here.

import { printDocument } from "../print.ts";
import type { HtmlPolicy, RichTextOpts } from "../rich-text.ts";
import type { RichTextProfile } from "./rich-text-contract.ts";

const WORD_PROCESSOR_CSS = `
.write-editor {
  flex: 1 1 auto;
  overflow-y: auto;
  padding: 16px 20px;
  font-family: 'Times New Roman', Times, serif;
  font-size: 14px;
  line-height: 1.5;
  background: var(--bg-input);
  color: rgb(var(--c-fg));
  outline: 0;
}
.write-editor:empty::before {
  content: 'Start typing…';
  color: rgb(var(--c-fg) / 0.45);
  pointer-events: none;
}
.write-editor[contenteditable="false"] {
  background: rgb(var(--c-accent) / 0.04);
  cursor: var(--cursor-default);
}
.write-editor h1 { font-size: 1.8em; margin: 0.5em 0 0.3em; font-weight: 700; }
.write-editor h2 { font-size: 1.45em; margin: 0.5em 0 0.3em; font-weight: 700; }
.write-editor h3 { font-size: 1.2em; margin: 0.5em 0 0.3em; font-weight: 700; }
.write-editor blockquote {
  margin: 0.5em 0;
  padding: 4px 0 4px 12px;
  border-left: 3px solid rgb(var(--c-accent) / 0.4);
  color: rgb(var(--c-fg) / 0.7);
  font-style: italic;
}
.write-editor pre {
  margin: 0.5em 0;
  padding: 8px 10px;
  background: rgb(var(--c-accent) / 0.06);
  border: 1px solid rgb(var(--c-accent) / 0.3);
  font-family: 'Geist Mono', Menlo, monospace;
  font-size: 13px;
  white-space: pre-wrap;
}
.write-editor a { color: rgb(var(--c-accent)); text-decoration: underline; cursor: var(--cursor-pointer); }
.write-editor span.yore-rt-hit { background: rgb(var(--c-accent) / 0.25); border-radius: 1px; }
.write-editor span.yore-rt-hit.active { background: rgb(var(--c-accent) / 0.5); color: rgb(var(--c-fg)); }
svg.fancytext { margin: 0 2px; max-width: 100%; }
svg.fancytext.selected { outline: 2px dashed rgb(var(--c-accent)); outline-offset: 2px; border-radius: 2px; }
img.clipart { display: inline-block; vertical-align: middle; max-width: 160px; max-height: 120px; margin: 0 2px; }
img.clipart.selected { outline: 2px dashed rgb(var(--c-accent)); outline-offset: 2px; border-radius: 2px; }
@media print {
  :host(.printing) [data-yore-recipe="status-bar"],
  :host(.printing) [role="search"],
  :host(.printing) [role="status"] { display: none !important; }
  :host(.printing) .write-editor {
    position: static !important; width: auto !important; height: auto !important;
    max-height: none !important; overflow: visible !important; padding: 0 !important;
    background: #fff !important; color: #000 !important; font-size: 12pt; line-height: 1.5;
  }
  :host(.printing) .write-editor a { color: #000 !important; text-decoration: underline !important; }
}`;

const WORD_PROCESSOR_PRINT_CSS = `
@media print {
  html.write-printing, html.write-printing body { background: #fff !important; overflow: visible !important; }
  html.write-printing body > *:not(.yore-window), html.write-printing .yore-window:not(.printing) { display: none !important; }
  html.write-printing .yore-window.printing {
    position: static !important; width: auto !important; height: auto !important;
    max-width: none !important; max-height: none !important; box-shadow: none !important;
    border: none !important; background: #fff !important; overflow: visible !important; transform: none !important;
  }
  html.write-printing .yore-window.printing .yore-titlebar { display: none !important; }
  html.write-printing .yore-window.printing .yore-window-body {
    display: block !important; position: static !important; width: auto !important; height: auto !important;
    max-height: none !important; overflow: visible !important; background: #fff !important;
  }
  @page { margin: 0.75in; }
}`;

function allowedClipartSource(src: string | null): boolean {
  if (!src) return false;
  if (src.startsWith("img/clipart/") || src.startsWith("/img/clipart/")) return true;
  return /^data:image\/svg\+xml;base64,[A-Za-z0-9+/=]+$/.test(src);
}

function wordProcessorPolicy(allowCustomLink: (href: string) => boolean): HtmlPolicy {
  return {
    dropTags: ["script", "iframe", "object", "embed", "link", "meta", "style"],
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
      return tagName === "IMG" && !allowedClipartSource(attr("src"));
    },
  };
}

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
        ],
        spellcheck: false,
      };
  }
}

export function printRichText(profile: RichTextProfile, host: HTMLElement): void {
  switch (profile) {
    case "word-processor":
      printDocument({
        host,
        docCss: WORD_PROCESSOR_PRINT_CSS,
        styleId: "yore-word-processor-print-style",
        docClass: "write-printing",
        printingClass: "printing",
      });
  }
}
