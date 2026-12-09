// One Slide object, composed from ordinary toolkit widgets: text is a `Text`
// of styled runs, a button a `Button`, a picture an `Image`, a shape a
// one-node `VectorCanvas`. The designer, Play, Present and print all show
// the same view, so no renderer knows what a card object is (renderer-
// boundary audit A2). A text object edits in place with a `RichTextEditor`
// while `editing` is on; the edit is reported once, when it ends.

import { Color } from "../../../std/color.ts";
import { effect, type ReadSignal } from "../../../std/signal.ts";
import { slideTextLines, slideTextRuns } from "../slide-text.ts";
import {
  htmlRichStretches,
  richStretchesHtml,
} from "../../../platform/renderer/rich-text-stretches.ts";
import type { SlideObject, SlideTextEdit, SlideTextRun } from "../slide-document.ts";
import type { VectorCanvasNode, VectorCanvasPaint } from "../../../platform/renderer/types.ts";
import { Box } from "./box.ts";
import { Button } from "./button.ts";
import { Image } from "./image.ts";
import { RichTextEditor, type RichTextContextMenuRequest } from "./rich-text-editor.ts";
import { Text } from "./text.ts";
import { VectorCanvas } from "./vector-canvas.ts";
import {
  buttonColor,
  foregroundColor,
  inputColor,
  rgbColor,
  windowColor,
  accentColor,
  Widget,
} from "./widget.ts";
import { HandlerSlot, Listeners } from "../listeners.ts";

export type { SlideTextEdit } from "../slide-document.ts";

const FONT_SIZE = 14;
/** The format bar's height plus its gap: it sits above the text, or below
 *  it when the text is too near the card's top. */
const BAR_OFFSET = 28;

function shapePaint(value: string): VectorCanvasPaint {
  const color = value === "none" ? null : Color.parse(value);
  return color ? { type: "solid", color } : { type: "none" };
}

function shapeNode(object: Extract<SlideObject, { kind: "shape" }>): VectorCanvasNode {
  const width = Math.max(1, object.width);
  const height = Math.max(1, object.height);
  const inset = object.strokeWidth / 2;
  const color = Color.parse(object.stroke);
  const stroke = color ? { color, width: object.strokeWidth, cap: "round" as const } : undefined;
  if (object.shape === "line")
    return {
      kind: "line",
      x1: inset,
      y1: inset,
      x2: width - inset,
      y2: height - inset,
      ...(stroke ? { stroke } : {}),
    };
  if (object.shape === "ellipse")
    return {
      kind: "ellipse",
      cx: width / 2,
      cy: height / 2,
      radiusX: Math.max(0, width / 2 - inset),
      radiusY: Math.max(0, height / 2 - inset),
      paint: shapePaint(object.fill),
      ...(stroke ? { stroke } : {}),
    };
  return {
    kind: "rectangle",
    x: inset,
    y: inset,
    width: Math.max(0, width - object.strokeWidth),
    height: Math.max(0, height - object.strokeWidth),
    paint: shapePaint(object.fill),
    ...(stroke ? { stroke } : {}),
  };
}

function copyObject(object: SlideObject): SlideObject {
  return object.kind === "text"
    ? { ...object, ...(object.runs ? { runs: object.runs.map((run) => ({ ...run })) } : {}) }
    : { ...object };
}

/**
 * One object of a Slide card — text, a button, a picture or a shape — sized
 * by its parent. A text object edits in place while `editing` is on (the
 * container routes input to it: DesignSurface's `interact`); leaving it
 * reports the edit through `onTextEdit`.
 *
 * @wren-after-release Slide's authoring surface (an object on a card in the designer) comes to
 * Wren after the release.
 */
export class SlideObjectView extends Widget {
  readonly #object: SlideObject;
  #runs: SlideTextRun[];
  #editor: RichTextEditor | null = null;
  #editorReady = false;
  readonly #edits = new Listeners<(edit: SlideTextEdit) => void>();
  readonly #presses = new Listeners<() => void>();
  readonly #textContextMenu = new HandlerSlot<(request: RichTextContextMenuRequest) => void>();

  constructor(object: SlideObject) {
    super("box");
    this.#object = copyObject(object);
    this.#runs =
      this.#object.kind === "text" ? slideTextRuns(this.#object.text, this.#object.runs) : [];
    this.fill().relative();
    this.#show();
  }

  /** A view that goes away mid-edit (a card switch, a remote replacement)
   *  still reports the edit: the user's typing is never dropped. */
  override dispose(): void {
    this.#commit(false);
    super.dispose();
  }

  /** The object it shows. */
  get object(): SlideObject {
    return copyObject(this.#object);
  }

  #show(): void {
    this.#swap([this.#display()]);
  }

  /** Shows `next` in place of what it showed; what leaves is disposed. */
  #swap(next: readonly Widget[]): void {
    const leaving = [...this.childNodes];
    this.replaceChildren(next);
    for (const old of leaving) if (!next.includes(old as Widget)) old.dispose();
  }

  #display(): Widget {
    const object = this.#object;
    if (object.kind === "text")
      // A paragraph per line: an empty one still takes a line's height.
      return new Box()
        .fill()
        .padX(6)
        .padY(4)
        .clip()
        .children(
          slideTextLines(this.#runs).map((line) =>
            new Text(line.text ? line : "\u00a0")
              .size(FONT_SIZE)
              .lineHeight(1.3)
              .foreground(foregroundColor()),
          ),
        );
    if (object.kind === "button")
      return new Button(object.label)
        .fill()
        .minW(0)
        .p(0)
        .size(FONT_SIZE)
        .lineHeight(1)
        .letterSpacing(0.03)
        .textAlign("center")
        .verticalAlignment("middle")
        .rounded(4)
        .background(buttonColor())
        .border(foregroundColor(0.4))
        .foreground(foregroundColor())
        .onClick(() => {
          for (const press of this.#presses.values()) press();
        });
    if (object.kind === "image") return new Image(object.src, object.alt).fit("fill").fill();
    const width = Math.max(1, object.width);
    const height = Math.max(1, object.height);
    return new VectorCanvas({
      width,
      height,
      viewBox: { x: 0, y: 0, width, height },
      content: [shapeNode(object)],
      overlay: [],
      appearance: "plain",
    }).fill();
  }

  /**
   * Enter or leave in-place text editing. Leaving commits: the edit arrives
   * through `onTextEdit` before this returns. Only a text object edits.
   */
  editing(on: boolean): this {
    if (this.#object.kind !== "text") return this;
    if (on && !this.#editor) this.#begin();
    else if (!on && this.#editor) this.#commit();
    return this;
  }

  /** Follows a signal with whether the text is being edited (see `editing`). */
  bindEditing(value: ReadSignal<boolean>): this {
    return this.own(effect(() => this.editing(value.get())));
  }

  /** A text edit ended: the object's id and its new text and stretches. */
  onTextEdit(fn: (edit: SlideTextEdit) => void): this {
    this.#edits.add(fn);
    return this;
  }

  /** A menu for the in-place rich text editor, supplied by the owning app. */
  onTextContextMenu(fn: (request: RichTextContextMenuRequest) => void): this {
    this.#textContextMenu.set(fn);
    return this;
  }

  /** A button object was pressed. */
  onPress(fn: () => void): this {
    this.#presses.add(fn);
    return this;
  }

  #begin(): void {
    const object = this.#object;
    if (object.kind !== "text") return;
    // Seed before mounting, so the editor's first presentation has its text.
    const editor = new RichTextEditor("text-box").fill().setHtml(richStretchesHtml(this.#runs));
    if (this.#textContextMenu.get())
      editor.onContextMenu((request) => {
        // The design surface may take focus on the preceding right press.
        // Return it to the text box before the shared Edit rows ask who owns
        // Cut, Copy and Paste.
        editor.focus();
        this.#textContextMenu.get()?.(request);
      });
    this.#editor = editor;
    this.#editorReady = false;
    // The format buttons leave the focus in the editor: pressing Bold must
    // not take it away, or the window's Cut and Copy (which act on the
    // focused editor) go dim until the text is clicked again.
    const formatButton = (command: "bold" | "italic" | "underline", glyph: string, label: string) =>
      new Button()
        .look("tool")
        .icon(glyph)
        .tooltip(label)
        .ariaLabel(label)
        .focusOnPress(false)
        .onClick(() => {
          if (this.#editor === editor && this.#editorReady) editor.format(command);
        });
    const bar = new Box()
      .absolute()
      .left(0)
      .top(object.y >= BAR_OFFSET ? -BAR_OFFSET : object.height + 4)
      .z(20)
      .flexRow()
      .gap(2)
      .p(2)
      .background(windowColor())
      .border(foregroundColor(0.4))
      .rounded(4)
      .shadows([
        {
          color: rgbColor(0, 0, 0, 0.25),
          offsetX: 0,
          offsetY: 2,
          blur: 6,
          spread: 0,
          inset: false,
        },
      ])
      .children([
        formatButton("bold", "bold-solid", "Bold"),
        formatButton("italic", "italics-solid", "Italic"),
        formatButton("underline", "underline-solid", "Underline"),
      ]);
    this.#swap([
      editor
        .background(inputColor())
        .shadows([
          { color: accentColor(), offsetX: 0, offsetY: 0, blur: 0, spread: 1, inset: false },
        ]),
      bar,
    ]);
    this.afterMount(() => {
      this.flush();
      if (this.#editor !== editor || editor.lifecycle !== "mounted") return;
      // The renderer opens its shared owner asynchronously. A mounted text
      // receiver can precede its first presentation, so focus and formatting
      // wait for the editor's generic presentation barrier.
      void editor.whenPresented().then(
        () => {
          if (this.#editor !== editor || editor.lifecycle !== "mounted") return;
          this.#editorReady = true;
          editor.focus();
        },
        (error: unknown) => {
          if (this.#editor === editor) console.warn("[slide] text edit could not open:", error);
        },
      );
    });
  }

  #commit(show = true): void {
    const editor = this.#editor;
    if (!editor) return;
    this.#editor = null;
    const object = this.#object;
    if (this.#editorReady && editor.lifecycle === "mounted") {
      try {
        this.#runs = htmlRichStretches(editor.getHtml());
      } catch (error) {
        // An editor that never presented its document (a renderer refused
        // it) has no edit to read: the text stays as it was, and says why.
        console.warn("[slide] the text edit could not be read; the text is unchanged:", error);
      }
    }
    this.#editorReady = false;
    if (show && this.lifecycle !== "disposed") this.#show();
    if (object.kind !== "text") return;
    const runs = this.#runs.map((run) => ({ ...run }));
    const edit: SlideTextEdit = {
      id: object.id,
      text: runs.map((run) => run.text).join(""),
      runs,
    };
    for (const report of this.#edits.values()) report(edit);
  }
}
