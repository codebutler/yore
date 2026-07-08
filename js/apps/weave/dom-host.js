// weave/dom-host.js — DOM-side wiring for the Weave toolkit view. The view
// hands elements over as opaque hostEl handles; this module (plain .js —
// outside the no-DOM gate) owns the CodeMirror mount, the preview iframe's
// srcdoc/nav, and the New Page dialog's custom body. The pages/preview
// splitters and cb-tree's dnd/null-value bits are now the toolkit's
// SplitView + Tree widgets (see view.ts).

import { createCodeEditor } from "../../code-editor.js";
import { wireIframeNav } from "../../net-web/iframe-nav.js";
import { customDialog } from "../../dialog.js";

/** Mount CodeMirror into the editor host. @param {any} parentEl */
export function mountEditor(parentEl, onChange) {
  return createCodeEditor({
    parent: /** @type {HTMLElement} */ (parentEl),
    language: "markdown",
    onChange,
  });
}

/** Set the preview iframe's srcdoc. @param {any} frameEl */
export function setFrameContent(frameEl, html) {
  /** @type {HTMLIFrameElement} */ (frameEl).srcdoc = html;
}

/** Intercept the preview iframe's form submits (srcdoc has no real URL).
 *  @param {any} frameEl @param {Parameters<typeof wireIframeNav>[1]} handlers */
export function wireFrame(frameEl, handlers) {
  wireIframeNav(/** @type {HTMLIFrameElement} */ (frameEl), handlers);
}

/**
 * "New Page" dialog: title + format (Markdown or HTML). The format picks the
 * file extension and starter; a custom body (input + cb-select) the toolkit
 * dialogs don't model. Resolves { title, ext } or null on cancel.
 * @returns {Promise<{ title: string, ext: ".md" | ".html" } | null>}
 */
export async function promptNewPage() {
  const body = document.createElement("div");
  body.className = "cb-prompt-body";
  const label = document.createElement("div");
  label.className = "cb-prompt-label";
  label.textContent = "Page title";
  const input = document.createElement("input");
  input.type = "text";
  input.className = "cb-input-flat";
  input.style.width = "100%";
  input.style.boxSizing = "border-box";
  const fmtRow = document.createElement("label");
  fmtRow.style.cssText = "display:flex;align-items:center;gap:8px;margin-top:10px;";
  const fmtLabel = document.createElement("span");
  fmtLabel.textContent = "Format";
  const select = document.createElement("cb-select");
  for (const [value, text] of [
    ["md", "Markdown"],
    ["html", "HTML"],
  ]) {
    const opt = document.createElement("option");
    opt.value = value;
    opt.textContent = text;
    select.appendChild(opt);
  }
  fmtRow.append(fmtLabel, select);
  body.append(label, input, fmtRow);
  setTimeout(() => input.focus(), 0);

  const ok = await customDialog({ title: "New Page", body, okLabel: "Create" });
  if (!ok) return null;
  const ext = /** @type {any} */ (select).value === "html" ? ".html" : ".md";
  return { title: input.value.trim(), ext };
}
