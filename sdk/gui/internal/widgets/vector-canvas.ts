import type { RenderResult, StyledTextState } from "../../../platform/renderer/types.ts";
import type {
  VectorCanvasAction,
  VectorCanvasBounds,
  VectorCanvasDoubleClick,
  VectorCanvasNode,
  VectorCanvasPngOptions,
  VectorCanvasPointerSample,
  VectorCanvasState,
  VectorCanvasTextEdit,
  VectorCanvasTextEditor,
} from "../../../platform/renderer/vector-canvas-contract.ts";
import {
  vectorCanvasSvg,
  vectorTextStyleIssue,
} from "../../../platform/renderer/vector-canvas-svg.ts";
import type { StyledContent } from "../../styled-text.ts";
import { lowerStyledText } from "../styled-text-state.ts";
import { resolveThemeColor } from "../../../platform/theme-palette.ts";
import { vectorViewTransform } from "../../../platform/renderer/vector-canvas-geometry.ts";
import { Color } from "../../../std/color.ts";
import { Font } from "../../../std/font.ts";
import { CORE_FONT_ASSETS } from "../../../platform/font-assets.ts";
import { vectorFontRole } from "../../../platform/renderer/vector-canvas-fonts.ts";
import { TextArea } from "./text-area.ts";
import { Widget } from "./widget.ts";
import { Listeners } from "../listeners.ts";

export type {
  VectorCanvasAction,
  VectorCanvasBounds,
  VectorCanvasEllipse,
  VectorCanvasGroup,
  VectorCanvasHandleRef,
  VectorCanvasImage,
  VectorCanvasLine,
  VectorCanvasPath,
  VectorCanvasPngOptions,
  VectorCanvasPoint,
  VectorCanvasRectangle,
  VectorCanvasShape,
  VectorCanvasText,
  VectorCanvasColorStop,
  VectorCanvasDoubleClick,
  VectorCanvasEffect,
  VectorCanvasHit,
  VectorCanvasModifiers,
  VectorCanvasNode,
  VectorCanvasPointerSample,
  VectorCanvasPaint,
  VectorCanvasPathPoint,
  VectorCanvasState,
  VectorCanvasStroke,
  VectorCanvasTextEdit,
  VectorCanvasTextEditor,
  VectorCanvasTransform,
} from "../../../platform/renderer/vector-canvas-contract.ts";

const EMPTY_STATE: VectorCanvasState = { width: 640, height: 480, content: [], overlay: [] };

/** A text shape's words and their styling, from styled runs. */
export interface VectorCanvasTextContent {
  /** The words, plain (a newline starts a line). */
  readonly value: string;
  /** Their bold, italic, underlined, struck, coloured or sized parts. */
  readonly styled?: StyledTextState;
}

/**
 * A text shape's `value` and `styled` parts from runs (sdk/gui/styled-text.ts):
 * bold, italic, underline, strike-through, colour, opacity and size. A run's
 * link, inline icon, background, font or baseline shift is refused — a
 * drawing has no place for them.
 *
 * @example
 * ```ts
 * import { run, vectorText } from "../../sdk/gui/toolkit.ts";
 * const words = vectorText(["Big ", run("news").bold().underline()]);
 * const node = { kind: "text" as const, x: 10, y: 10, fontFamily: "Georgia, serif", fontSize: 24, ...words };
 * ```
 *
 * @wren-name text
 */
export function vectorText(content: StyledContent): VectorCanvasTextContent {
  const { text, styled } = lowerStyledText(content);
  const issue = vectorTextStyleIssue(styled);
  if (issue) throw new Error(`VectorCanvas text cannot show ${issue}`);
  return styled ? { value: text, styled } : { value: text };
}

/** Refuse a text shape whose styling the scene cannot draw. */
function checkScene(state: VectorCanvasState): void {
  const visit = (nodes: readonly VectorCanvasNode[]): void => {
    for (const node of nodes) {
      if (node.kind === "group") visit(node.children);
      else if (node.kind === "text" && node.styled) {
        if (node.styled.text !== node.value)
          throw new Error("VectorCanvas text's styled parts must style its value");
        const issue = vectorTextStyleIssue(node.styled);
        if (issue) throw new Error(`VectorCanvas text cannot show ${issue}`);
      }
    }
  };
  visit(state.content);
  visit(state.overlay);
}

/**
 * A vector drawing: rectangles, ellipses, lines, paths, images and text,
 * given as a scene of values and drawn crisp at any size. An overlay of
 * outlines and handles sits above the artwork, presses report the shape or
 * handle under the pointer, and the artwork exports as SVG or PNG. Burst is
 * built on it.
 *
 * @example
 * ```wren
 * import "gui/vector" for VectorCanvas
 * import "std/color" for Color
 * var poster = VectorCanvas.new()
 * poster.scene = {
 *   "width": 200, "height": 120, "overlay": [],
 *   "content": [
 *     {"kind": "rectangle", "x": 10, "y": 10, "width": 180, "height": 100, "radius": 12,
 *      "paint": {"type": "solid", "color": Color.accent}},
 *     {"kind": "text", "x": 100, "y": 66, "value": "Hello", "fontFamily": "VT323",
 *      "fontSize": 32, "alignment": "center", "paint": {"type": "solid", "color": Color.window}}
 *   ]
 * }
 * ```
 *
 * @example
 * ```ts
 * import { Color, VectorCanvas } from "../../sdk/gui/toolkit.ts";
 * const poster = new VectorCanvas({
 *   width: 200,
 *   height: 120,
 *   overlay: [],
 *   content: [{ kind: "ellipse", cx: 100, cy: 60, radiusX: 80, radiusY: 40,
 *     paint: { type: "solid", color: Color.accent } }],
 * });
 * ```
 *
 * @wren-control icon=shapes size=320x240 min=40x30 event=VectorPointer
 * @wren-category Pictures
 */
export class VectorCanvas extends Widget {
  #state: VectorCanvasState = EMPTY_STATE;
  #editor: { readonly key: string; readonly field: TextArea; focused: boolean } | null = null;
  #editorBox: {
    readonly minHeight: number;
    readonly maxWidth: number;
    readonly lineHeight: number;
  } | null = null;
  readonly #textEditHandlers = new Listeners<(edit: VectorCanvasTextEdit) => void>();

  /** A canvas showing a scene (an empty 640×480 one if none is given). */
  constructor(state: VectorCanvasState = EMPTY_STATE) {
    super("vector-canvas");
    // A scene bigger than the box (the empty 640×480 one, in a small box)
    // is cut at the box's edge rather than drawn over its neighbours. The
    // open text field is placed against the box's top-left, where the
    // scene's origin is drawn.
    this.grow().flexCol().minW(0).minH(0).clip().relative();
    this.scene(state);
  }

  /** Shows a scene: its size, artwork, overlay, cursor and any open text field. */
  scene(state: VectorCanvasState): this {
    checkScene(state);
    this.#state = state;
    const { textEditor, ...drawing } = state;
    this.content({ vectorCanvas: drawing });
    this.cursor(state.cursor ?? "default");
    this.#syncEditor(textEditor ?? null);
    return this;
  }

  /** The scene showing. */
  getScene(): VectorCanvasState {
    return this.#state;
  }

  /** Puts the keyboard focus on the canvas (its open text field, if any). */
  override focus(): this {
    if (this.#editor) this.#editor.field.focus();
    else this.#command({ type: "focus" });
    return this;
  }

  /** Where the shape with this key is drawn, in scene units (null: no such shape, or not shown). */
  measureNode(key: string): VectorCanvasBounds | null {
    const result = this.#command({ type: "measure", key });
    return result?.type === "vector-canvas-measure" ? result.bounds : null;
  }

  /** The artwork as an SVG document (theme colours written as they paint now). */
  exportSvg(): string {
    const environment = this.lifecycle === "mounted" ? this.environment : null;
    if (!environment) throw new Error("VectorCanvas must be mounted before it can be exported");
    const { palette, colorScheme } = environment.services.preferences.read();
    const foreground = palette.foreground;
    return vectorCanvasSvg(this.#state, (color) =>
      resolveThemeColor(color, palette, foreground, colorScheme),
    );
  }

  /** The artwork as PNG bytes, at `scale` pixels per unit, optionally one region of it. */
  exportPng(options: VectorCanvasPngOptions = {}): Promise<Uint8Array> {
    const result = this.#command({
      type: "rasterize",
      scale: options.scale ?? 1,
      ...(options.region === undefined ? {} : { region: options.region }),
    });
    if (result?.type !== "vector-canvas-png") {
      return Promise.reject(new Error("VectorCanvas must be mounted before it can be exported"));
    }
    return result.bytes;
  }

  /**
   * A pointer went down, moved, came up or was lost over the scene: where,
   * which buttons and modifiers, and the overlay handle under it.
   *
   * @wren-design
   */
  onVectorPointer(handler: (sample: VectorCanvasPointerSample) => void): this {
    return this.onVectorCanvasPointerEvent((event) => {
      handler(event.sample);
    });
  }

  /** The scene was double-clicked. */
  onVectorDoubleClick(handler: (click: VectorCanvasDoubleClick) => void): this {
    return this.onVectorCanvasDoubleClickEvent((event) => {
      handler(event.click);
    });
  }

  /** The open text field closed: the shape's key, its text, and how the edit ended. */
  onTextEdit(handler: (edit: VectorCanvasTextEdit) => void): this {
    this.#textEditHandlers.add(handler);
    return this;
  }

  /**
   * The scene's text field is an ordinary TextArea placed over the shape, so
   * typing, selection, IME, clipboard and undo are the shared editing
   * session's on every renderer. Enter (unless the field is multiline) or a
   * click elsewhere commits, Escape cancels; each reports one `onTextEdit`.
   */
  #syncEditor(editor: VectorCanvasTextEditor | null): void {
    const open = this.#editor;
    if (open && (!editor || open.key !== editor.key)) this.#closeEditor(null);
    if (!editor) return;
    const scene = this.#state;
    const view = vectorViewTransform(scene);
    const left = view.dx + editor.x * view.scale;
    const top = view.dy + editor.y * view.scale;
    const fontSize = (editor.fontSize ?? 14) * view.scale;
    const lineHeight = editor.lineHeight ?? 1.3;
    let field = this.#editor?.field;
    if (!field) {
      const created = new TextArea().value(editor.value).spellcheck(false);
      const state = { key: editor.key, field: created, focused: false };
      // The field usually opens from a press on the scene (a double-click,
      // the text tool), and the press's own focus change lands after it.
      // Take the focus a frame later, as the field's first state, so that
      // change is not read as the user leaving the field.
      this.afterMount(() =>
        this.environment?.services.scheduler.frame(() => {
          if (this.#editor !== state || created.lifecycle !== "mounted") return;
          created.focus().setTextSelection({ start: 0, end: created.getValue().length });
        }),
      );
      created
        .onFocusChange((focused) => {
          if (this.#editor !== state) return;
          if (focused) state.focused = true;
          else if (state.focused) this.#closeEditor("blur");
        })
        .onKeyStroke((key) => {
          if (this.#editor !== state || key.kind !== "down" || key.composing) return;
          if (key.key === "Escape") {
            this.#closeEditor("escape");
            return { type: "consume" };
          }
          if (key.key === "Enter" && !key.shift && !editor.multiline) {
            this.#closeEditor("enter");
            return { type: "consume" };
          }
          return undefined;
        })
        .onInput(() => {
          this.#sizeEditor();
        });
      this.#editor = state;
      this.child(created);
      field = created;
    }
    // The toolkit's typography is a closed set of roles, so the field edits
    // in the bundled face the shape's CSS list names (the one a Skia host
    // draws the shape in). Only roles every host has are chosen; the DOM
    // draws the shape itself in the exact CSS family.
    const role = editor.fontFamily
      ? vectorFontRole(editor.fontFamily, (family) => Object.hasOwn(CORE_FONT_ASSETS, family))
      : "ui";
    if (role === "ui") field.uiFont();
    else if (role === "mono") field.mono();
    else field.font(new Font(role, fontSize));
    field
      .absolute()
      .z(1)
      .m(0)
      .p(0)
      .left(left)
      .top(top)
      .border(Color.accent.withOpacity(0.8), 1, "dashed")
      .background(Color.hex("#ffffff").withOpacity(0.85))
      .foreground(editor.color ?? Color.foreground)
      .size(fontSize)
      .lineHeight(lineHeight)
      .pre();
    this.#editorBox = {
      minHeight: Math.max(1, editor.height * view.scale),
      // The field may run to the scene's right edge before it wraps.
      maxWidth: Math.max(editor.width * view.scale, scene.width - left),
      lineHeight: fontSize * lineHeight,
    };
    this.#sizeEditor();
  }

  /** As tall as its lines; as wide as the shape, out to the scene's edge. */
  #sizeEditor(): void {
    const editor = this.#editor;
    const box = this.#editorBox;
    if (!editor || !box) return;
    const lines = editor.field.getValue().split("\n").length;
    editor.field
      .width(Math.max(40, box.maxWidth))
      .height(Math.ceil(Math.max(box.minHeight, lines * box.lineHeight + 2)));
  }

  #closeEditor(reason: VectorCanvasTextEdit["reason"] | null): void {
    const editor = this.#editor;
    if (!editor) return;
    this.#editor = null;
    this.#editorBox = null;
    const text = editor.field.getValue();
    editor.field.dispose();
    if (reason === null) return;
    const edit = { key: editor.key, text, reason };
    for (const handler of this.#textEditHandlers.values()) handler(edit);
  }

  #command(action: VectorCanvasAction): RenderResult | undefined {
    if (this.lifecycle !== "mounted") return;
    return this.invokeRenderer({ type: "vector-canvas", id: this.id, action });
  }
}
