// Renderer-private Slide objects, shared by the author view, Play, Present and PDF.
import type { SlideObject, SlideLayer, SlideTextRun, SlideTextEdit } from "../slide-contract.ts";
import type { TooltipHoverObservation } from "../types.ts";
import { Color } from "../../../std/color.ts";
import { cssColor } from "./css-color.ts";
import { colorThemeValue } from "../color-value.ts";

/** Set a shape colour from its `Color` text. A theme colour or a light/dark
 *  pair goes in the style (a presentation attribute cannot hold `var()` or
 *  `light-dark()`), so it follows the accent and mode; anything else — a hex,
 *  `none` — stays the attribute it always was. */
function setShapeColor(shape: SVGElement, name: "stroke" | "fill", value: string): void {
  const color = Color.parse(value);
  if (color && (color.isTheme || color.isAdaptive))
    shape.style.setProperty(name, cssColor(colorThemeValue(color)));
  else shape.setAttribute(name, value);
}

const SVG_NS = "http://www.w3.org/2000/svg";

// Preserve the original selector specificity in the body-mounted presentation.
export function slideObjectCss(scope = ""): string {
  return `
${scope}.slide-obj { position: absolute; box-sizing: border-box; }
${scope}.slide-obj-text { padding: 4px 6px; font: 14px/1.3 'VT323', monospace; color: rgb(var(--c-fg)); overflow: hidden; }
${scope}.slide-obj-button {
  display: flex; align-items: center; justify-content: center; background: var(--bg-button);
  border: 1px solid rgb(var(--c-fg) / 0.4); border-radius: 4px; font: 14px/1 'VT323', monospace;
  color: rgb(var(--c-fg)); user-select: none;
}
${scope}.slide-obj-shape > svg { display: block; width: 100%; height: 100%; overflow: visible; }
`;
}

/** In-place text-edit chrome for `SlideObjectView` content. */
export function slideTextEditCss(): string {
  return `
.slide-text-format {
  position: absolute; display: none; z-index: 20; gap: 2px; padding: 2px;
  background: var(--bg-window); border: 1px solid rgb(var(--c-fg) / 0.4);
  border-radius: 4px; box-shadow: 0 2px 6px rgb(0 0 0 / 0.25);
}
.slide-text-format button {
  width: 26px; height: 22px; display: flex; align-items: center; justify-content: center; padding: 0;
}
.slide-obj-text[contenteditable="true"] {
  background: var(--bg-input); box-shadow: 0 0 0 1px rgb(var(--c-accent)); outline: none;
}
`;
}

export function objectElement(object: SlideObject, layer: SlideLayer): HTMLElement {
  const element = document.createElement("div");
  element.className = "slide-obj slide-obj-" + object.kind;
  element.dataset.id = object.id;
  element.dataset.layer = layer;
  element.style.left = object.x + "px";
  element.style.top = object.y + "px";
  element.style.width = object.width + "px";
  element.style.height = object.height + "px";
  if (object.kind === "text") {
    if (object.runs?.some((run) => run.bold || run.italic || run.underline))
      renderRich(element, object.runs);
    else element.textContent = object.text;
  } else if (object.kind === "button") {
    element.textContent = object.label;
  } else if (object.kind === "image") {
    const image = document.createElement("img");
    image.src = object.src;
    image.alt = object.alt;
    image.draggable = false;
    image.style.width = "100%";
    image.style.height = "100%";
    image.style.objectFit = "fill";
    element.append(image);
  } else element.append(shapeSvg(object));
  return element;
}

function shapeSvg(object: Extract<SlideObject, { kind: "shape" }>): SVGElement {
  const width = Math.max(1, object.width);
  const height = Math.max(1, object.height);
  const strokeWidth = object.strokeWidth;
  const inset = strokeWidth / 2;
  const svg = document.createElementNS(SVG_NS, "svg");
  svg.setAttribute("width", "100%");
  svg.setAttribute("height", "100%");
  svg.setAttribute("viewBox", `0 0 ${width} ${height}`);
  svg.setAttribute("preserveAspectRatio", "none");
  let shape: SVGElement;
  if (object.shape === "ellipse") {
    shape = document.createElementNS(SVG_NS, "ellipse");
    shape.setAttribute("cx", String(width / 2));
    shape.setAttribute("cy", String(height / 2));
    shape.setAttribute("rx", String(Math.max(0, width / 2 - inset)));
    shape.setAttribute("ry", String(Math.max(0, height / 2 - inset)));
  } else if (object.shape === "line") {
    shape = document.createElementNS(SVG_NS, "line");
    shape.setAttribute("x1", String(inset));
    shape.setAttribute("y1", String(inset));
    shape.setAttribute("x2", String(width - inset));
    shape.setAttribute("y2", String(height - inset));
  } else {
    shape = document.createElementNS(SVG_NS, "rect");
    shape.setAttribute("x", String(inset));
    shape.setAttribute("y", String(inset));
    shape.setAttribute("width", String(Math.max(0, width - strokeWidth)));
    shape.setAttribute("height", String(Math.max(0, height - strokeWidth)));
  }
  setShapeColor(shape, "stroke", object.stroke);
  shape.setAttribute("stroke-width", String(strokeWidth));
  setShapeColor(shape, "fill", object.shape === "line" ? "none" : object.fill);
  shape.setAttribute("stroke-linecap", "round");
  svg.append(shape);
  return svg;
}

/** Icon-only format controls name themselves for assistive tech and Yore's
 *  tooltip layer. Native `title` is omitted so the browser tooltip does not
 *  paint over the desktop. */
export function formatButtonName(label: string): { ariaLabel: string; tooltip: string } {
  return { ariaLabel: label, tooltip: label };
}

interface EditingText {
  readonly element: HTMLElement;
  readonly id: string;
  readonly layer: SlideLayer;
  readonly finish: () => void;
}

export class SlideTextEditor {
  readonly #formatBar: HTMLDivElement;
  readonly #layer: () => SlideLayer;
  readonly #onTextEdit: ((edit: SlideTextEdit) => void) | undefined;
  readonly #place: (object: Extract<SlideObject, { kind: "text" }>) => {
    left: number;
    top: number;
  };
  #editing: EditingText | null = null;
  #savedRange: Range | null = null;

  constructor(
    formatBar: HTMLDivElement,
    layer: () => SlideLayer,
    onTextEdit: ((edit: SlideTextEdit) => void) | undefined,
    // Bar position relative to the edited element's box, keeping the
    // above/below flip.
    place: (object: Extract<SlideObject, { kind: "text" }>) => { left: number; top: number },
    private readonly tooltip: (hint: TooltipHoverObservation["hint"]) => void,
  ) {
    this.#formatBar = formatBar;
    this.#layer = layer;
    this.#onTextEdit = onTextEdit;
    this.#place = place;
  }

  /** End the edit now and report it, exactly as a blur would. */
  commit(): void {
    this.#editing?.finish();
  }

  get active(): boolean {
    return this.#editing !== null;
  }

  begin(element: HTMLElement, object: Extract<SlideObject, { kind: "text" }>): void {
    this.stop();
    element.contentEditable = "true";
    element.focus();
    this.#savedRange = null;
    const finish = (): void => {
      if (this.#editing?.element !== element) return;
      const runs = serializeRich(element);
      this.stop();
      this.#onTextEdit?.({
        layer: this.#layer(),
        id: object.id,
        text: runs.map((run) => run.text).join(""),
        runs,
      });
    };
    element.addEventListener("blur", finish);
    this.#editing = { element, id: object.id, layer: this.#layer(), finish };
    this.#showFormatBar(object);
  }

  stop(): void {
    this.tooltip(null);
    const editing = this.#editing;
    if (!editing) return;
    this.#editing = null;
    editing.element.removeEventListener("blur", editing.finish);
    editing.element.contentEditable = "false";
    this.#formatBar.style.display = "none";
  }

  #showFormatBar(object: Extract<SlideObject, { kind: "text" }>): void {
    this.tooltip(null);
    this.#formatBar.replaceChildren();
    const button = (command: string, icon: string, title: string): HTMLButtonElement => {
      const result = document.createElement("button");
      result.type = "button";
      const name = formatButtonName(title);
      result.setAttribute("aria-label", name.ariaLabel);
      result.addEventListener("pointerenter", (event) => {
        const rect = result.getBoundingClientRect();
        this.tooltip({
          text: name.tooltip,
          bounds: {
            left: rect.left,
            top: rect.top,
            right: rect.right,
            bottom: rect.bottom,
            width: rect.width,
            height: rect.height,
          },
          pointerType:
            event.pointerType === "touch" ? "touch" : event.pointerType === "pen" ? "pen" : "mouse",
        });
      });
      result.addEventListener("pointerleave", () => this.tooltip(null));
      result.addEventListener("pointerdown", () => this.tooltip(null));
      const glyph = document.createElement("span");
      glyph.className = "px-icon " + icon;
      result.append(glyph);
      result.addEventListener("mousedown", (event) => {
        // preventDefault keeps focus and the selection in the text. The text
        // lives in a shadow root, where window.getSelection() is retargeted to
        // the host and collapsed: saving and restoring THAT range destroyed the
        // real selection, so the commands silently did nothing. Read the
        // shadow root's own selection, and restore only after a real focus loss.
        event.preventDefault();
        const element = this.#editing?.element;
        if (!element) return;
        const root = element.getRootNode() as
          | Document
          | (ShadowRoot & { getSelection?(): Selection | null });
        const selection = (root.getSelection ? root.getSelection() : null) ?? window.getSelection();
        if (selection?.rangeCount && element.contains(selection.anchorNode))
          this.#savedRange = selection.getRangeAt(0).cloneRange();
        if ((root as DocumentOrShadowRoot).activeElement !== element) {
          element.focus();
          if (this.#savedRange) {
            selection?.removeAllRanges();
            selection?.addRange(this.#savedRange);
          }
        }
        document.execCommand(command);
      });
      return result;
    };
    this.#formatBar.append(
      button("bold", "px-bold-solid", "Bold"),
      button("italic", "px-italics-solid", "Italic"),
      button("underline", "px-underline-solid", "Underline"),
    );
    const { left, top } = this.#place(object);
    this.#formatBar.style.left = left + "px";
    this.#formatBar.style.top = top + "px";
    this.#formatBar.style.display = "flex";
  }
}

function renderRich(element: HTMLElement, runs: readonly SlideTextRun[]): void {
  element.replaceChildren();
  for (const run of runs) {
    const pieces = run.text.split("\n");
    pieces.forEach((piece, index) => {
      if (index) element.append(document.createElement("br"));
      if (!piece) return;
      const span = document.createElement("span");
      if (run.bold) span.style.fontWeight = "bold";
      if (run.italic) span.style.fontStyle = "italic";
      if (run.underline) span.style.textDecoration = "underline";
      span.textContent = piece;
      element.append(span);
    });
  }
}

function serializeRich(element: HTMLElement): SlideTextRun[] {
  const runs: SlideTextRun[] = [];
  const walk = (
    node: Node,
    format: { bold: boolean; italic: boolean; underline: boolean },
  ): void => {
    node.childNodes.forEach((child) => {
      if (child.nodeType === Node.TEXT_NODE) {
        if (child.nodeValue) runs.push({ text: child.nodeValue, ...format });
        return;
      }
      if (child.nodeType !== Node.ELEMENT_NODE) return;
      const childElement = child as HTMLElement;
      const tag = childElement.tagName;
      if (tag === "BR") {
        runs.push({ text: "\n", ...format });
        return;
      }
      const style = childElement.style;
      const weight = style.fontWeight || "";
      const next = {
        bold:
          format.bold ||
          tag === "B" ||
          tag === "STRONG" ||
          weight === "bold" ||
          parseInt(weight, 10) >= 600,
        italic: format.italic || tag === "I" || tag === "EM" || style.fontStyle === "italic",
        underline:
          format.underline ||
          tag === "U" ||
          style.textDecoration.includes("underline") ||
          style.textDecorationLine.includes("underline"),
      };
      if ((tag === "DIV" || tag === "P") && runs.length && runs[runs.length - 1].text !== "\n")
        runs.push({ text: "\n", ...format });
      walk(childElement, next);
    });
  };
  walk(element, { bold: false, italic: false, underline: false });
  const merged: SlideTextRun[] = [];
  for (const run of runs) {
    const last = merged[merged.length - 1];
    if (
      last &&
      last.bold === run.bold &&
      last.italic === run.italic &&
      last.underline === run.underline
    )
      merged[merged.length - 1] = { ...last, text: last.text + run.text };
    else merged.push({ ...run });
  }
  if (merged.length && merged[merged.length - 1].text === "\n") merged.pop();
  return merged;
}
