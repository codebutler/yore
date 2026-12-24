import { promiseFrom } from "../../../std/promise.ts";
import { preparePastedText } from "../../clipboard.ts";
import { textCaretStyle, onTextCaretStyleChange, prefersReducedMotion } from "../../preferences.ts";
import { textCaretRect, textCaretCharacter } from "../text-caret.ts";
import { CaretBlink } from "../caret-blink.ts";
import { writeRichClipboard } from "./rich-text-clipboard.ts";
import { projectiveCoordinates } from "./projective-coordinates.ts";
import { hostsEnabled, onDesktopHostPainted } from "./compositor.ts";
import { PRINT_HIDDEN_CLASS } from "./print-styles.ts";
import { editorClipboardChord, type EditorKeyboardPlatform } from "../editor-key.ts";
import {
  richEditorKeyCommand,
  richEditorNavigation,
  type RichEditorNavigation,
} from "../rich-editor-key.ts";
import type { EventModifiers } from "../types.ts";
import { richInputSample } from "../rich-text-input-type.ts";
import { richTextActiveElement, richTextDebug } from "./rich-text-debug.ts";
import type { RichEditingHost } from "../rich-editing-host.ts";
import type { RichEditingInput } from "../rich-editing-contract.ts";
import type {
  RichTextInputSample,
  RichTextPasteSample,
  RichTextPasteVerdict,
} from "../rich-text-contract.ts";

const CLIPBOARD_SENTINEL = "\u200b";

/** Whether a keydown should arm the empty hidden textarea with a transient
 * selection so the browser dispatches a native copy/cut event to our listener. */
export function shouldArmRichClipboardReceiver(
  key: string,
  modifiers: EventModifiers,
  platform: EditorKeyboardPlatform,
  state: {
    readonly readOnly: boolean;
    readonly collapsed: boolean;
    readonly pendingInputs: number;
  },
): boolean {
  if (modifiers.shift) return false;
  const chord = editorClipboardChord(key, modifiers, platform);
  if (chord !== "copy" && !(chord === "cut" && !state.readOnly)) return false;
  return state.pendingInputs > 0 || !state.collapsed;
}

function requiredAt<T>(values: readonly T[], index: number, label: string): T {
  const value = values[index];
  if (value === undefined) throw new RangeError(`${label} index ${String(index)} is out of range`);
  return value;
}

/** Input that belongs to a composition, never a change of its own. */
const COMPOSITION_INPUT: ReadonlySet<string> = new Set([
  "insertCompositionText",
  "insertFromComposition",
  "deleteCompositionText",
]);

/** Browser text/IME transport. The textarea holds only the in-flight OS input,
 * never the rich document. Its worker owner supplies history and formatting. */
export class RichTextInputReceiver {
  readonly #input: HTMLTextAreaElement;
  readonly #layer: HTMLDivElement;
  readonly #canvasCaret: HTMLSpanElement | null;
  readonly #outsideCanvasHost: boolean;
  readonly #listeners = new AbortController();
  readonly #retired = new Error("Rich text input is retired");
  #composing = false;
  #remoteComposing = false;
  #committed: string | null = null;
  #shiftHeld = false;
  #pending: Promise<void> = Promise.resolve();
  #pendingInputs = 0;
  #inputSeq = 0;
  #lastCaret: { range: Range; collapsed: boolean } | null = null;
  /** Where the view was when the caret was last placed. */
  #placedAt: DOMRect | null = null;
  readonly #probes: HTMLElement[];
  readonly #restorePosition: () => void;
  readonly #blink = new CaretBlink(() => {
    if (this.#canvasCaret)
      this.#canvasCaret.style.visibility = this.#blink.visible ? "visible" : "hidden";
  });
  readonly #plane = [
    { x: 0, y: 0 },
    { x: 64, y: 0 },
    { x: 0, y: 64 },
    { x: 64, y: 64 },
  ];

  constructor(
    host: HTMLElement,
    private readonly viewport: HTMLElement,
    private readonly owner: RichEditingHost,
    private readonly failure: (error: unknown) => void,
    private readonly move: (
      direction: RichEditorNavigation["direction"],
      extend: boolean,
      granularity: RichEditorNavigation["granularity"],
    ) => Promise<unknown>,
    private readonly paste: (sample: RichTextPasteSample) => RichTextPasteVerdict,
    private readonly notifyInput: (sample: RichTextInputSample) => void,
  ) {
    const input = host.ownerDocument.createElement("textarea");
    this.#input = input;
    input.setAttribute("aria-label", "Rich text input");
    input.autocomplete = "off";
    input.spellcheck = false;
    // Caret/candidate geometry belongs to the view. This receiver itself must
    // never contribute a second layout or become document content.
    Object.assign(input.style, {
      position: "absolute",
      width: "1px",
      height: "1px",
      padding: "0",
      border: "0",
      outline: "none",
      opacity: "1",
      color: "transparent",
      background: "transparent",
      caretColor: "transparent",
      resize: "none",
      overflow: "hidden",
      pointerEvents: "none",
    });
    const position = host.style.position;
    const adjust = getComputedStyle(host).position === "static";
    if (adjust) host.style.position = "relative";
    this.#restorePosition = () => {
      if (adjust && host.style.position === "relative") host.style.position = position;
    };
    this.#probes = this.#plane.map((point) => {
      const probe = host.ownerDocument.createElement("span");
      probe.setAttribute("aria-hidden", "true");
      Object.assign(probe.style, {
        position: "absolute",
        left: `${String(point.x)}px`,
        top: `${String(point.y)}px`,
        width: "0",
        height: "0",
        pointerEvents: "none",
        visibility: "hidden",
      });
      host.append(probe);
      return probe;
    });
    const layer = host.ownerDocument.createElement("div");
    this.#layer = layer;
    // The layer mirrors the viewport's on-screen pixel box (`presentCaret`),
    // so a printed editor would keep its screen width and shrink the page.
    layer.classList.add(PRINT_HIDDEN_CLASS);
    // Chromium's drawElementImage host replays trusted keydown events on a
    // focused textarea inside a nested layoutsubtree canvas, without sending
    // beforeinput. Keep the OS receiver outside that canvas while the rich
    // document and its visible caret remain in the hosted window.
    this.#outsideCanvasHost = hostsEnabled();
    Object.assign(layer.style, {
      position: this.#outsideCanvasHost ? "fixed" : "absolute",
      pointerEvents: "none",
      zIndex: this.#outsideCanvasHost ? "2147483647" : "auto",
    });
    layer.append(input);
    // The view paints the chosen caret shape, including a reversed glyph for
    // a block. With hosted canvases it lives above the canvas beside the receiver.
    const canvasCaret = host.ownerDocument.createElement("span");
    this.#canvasCaret = canvasCaret;
    {
      canvasCaret.setAttribute("aria-hidden", "true");
      Object.assign(canvasCaret.style, {
        position: "absolute",
        width: "1px",
        display: "none",
        pointerEvents: "none",
      });
      layer.append(canvasCaret);
    }
    if (this.#outsideCanvasHost) host.ownerDocument.body.append(layer);
    else host.append(layer);
    const options = { signal: this.#listeners.signal };
    const stopCaret = onTextCaretStyleChange(() => {
      if (this.#lastCaret) this.presentCaret(this.#lastCaret.range, this.#lastCaret.collapsed);
    });
    this.#listeners.signal.addEventListener("abort", stopCaret, { once: true });
    if (this.#outsideCanvasHost)
      this.#listeners.signal.addEventListener(
        "abort",
        onDesktopHostPainted(() => {
          this.#followView();
        }),
        { once: true },
      );
    const platform = /Mac|iPhone|iPad|iPod/.test(navigator.platform) ? "mac" : "other";
    input.addEventListener(
      "keydown",
      (event) => {
        richTextDebug("receiver:keydown", {
          key: event.key,
          repeat: event.repeat,
          active: richTextActiveElement(host.ownerDocument),
          readOnly: input.readOnly,
        });
        this.#shiftHeld = event.shiftKey;
        if (event.defaultPrevented || this.#composing || event.isComposing) return;
        const navigation = richEditorNavigation(
          event.key,
          {
            meta: event.metaKey,
            ctrl: event.ctrlKey,
            alt: event.altKey,
            shift: event.shiftKey,
          },
          platform,
        );
        if (navigation) {
          event.preventDefault();
          this.#observe(this.move(navigation.direction, navigation.extend, navigation.granularity));
          return;
        }
        const modifiers: EventModifiers = {
          meta: event.metaKey,
          ctrl: event.ctrlKey,
          alt: event.altKey,
          shift: event.shiftKey,
        };
        const command = richEditorKeyCommand(event.key, modifiers, platform);
        if (!command) {
          if (
            shouldArmRichClipboardReceiver(event.key, modifiers, platform, {
              readOnly: input.readOnly,
              collapsed: this.#lastCaret?.collapsed ?? true,
              pendingInputs: this.#pendingInputs,
            })
          ) {
            // The browser fires copy/cut only over a non-collapsed selection;
            // arm the hidden receiver for this chord so the event reaches us.
            input.value = CLIPBOARD_SENTINEL;
            input.select();
            setTimeout(() => {
              if (!this.#composing && input.value === CLIPBOARD_SENTINEL) input.value = "";
            }, 0);
            return;
          }
          // Chromium's nested html-in-canvas host can replay a printable
          // keydown indefinitely without delivering beforeinput. Prevent its
          // native text action and use the shared owner already responsible
          // for the document. Composition still uses beforeinput below.
          if (
            this.#outsideCanvasHost &&
            !input.readOnly &&
            !event.metaKey &&
            !event.ctrlKey &&
            !event.altKey &&
            Array.from(event.key).length === 1
          ) {
            event.preventDefault();
            this.#send({ type: "insert-text", text: event.key });
          }
          return;
        }
        if (command.type === "select-all") {
          event.preventDefault();
          this.#observe(
            this.owner.selectFromHost((value) =>
              promiseFrom(() => ({
                anchor: { path: [], offset: 0 },
                focus: { path: [], offset: value.presentation.root.childNodes.length },
              })),
            ),
          );
          return;
        }
        if (input.readOnly) return;
        // An empty textarea need not emit beforeinput for deletion.
        event.preventDefault();
        this.#send(command);
      },
      options,
    );
    input.addEventListener(
      "keyup",
      (event) => {
        this.#shiftHeld = event.shiftKey;
      },
      options,
    );
    for (const type of ["copy", "cut"] as const) {
      input.addEventListener(
        type,
        (event) => {
          if (input.value === CLIPBOARD_SENTINEL) input.value = "";
          event.preventDefault();
          event.stopPropagation();
          this.copy(type === "cut");
        },
        options,
      );
    }
    input.addEventListener(
      "paste",
      (event) => {
        event.preventDefault();
        // This receiver owns the transfer. A document-level native paste handler
        // must not also mutate its transient input value or insert a second copy.
        event.stopPropagation();
        if (input.readOnly) return;
        try {
          if (!event.clipboardData) throw new Error("Rich paste has no clipboard data");
          let html = event.clipboardData.getData("text/html");
          const raw = event.clipboardData.getData("text/plain");
          const text = preparePastedText(raw);
          if (text !== raw) html = "";
          const verdict = this.paste({ text, html, shift: this.#shiftHeld });
          if (verdict === "cancel") return;
          if (verdict === "default" && !html && !text && event.clipboardData.files.length)
            throw new Error("Rich clipboard file insertion is not implemented");
          const content =
            typeof verdict === "object"
              ? "insertHtml" in verdict
                ? { type: "html" as const, html: verdict.insertHtml }
                : { type: "paste-text" as const, text: verdict.insertText }
              : html && !this.#shiftHeld
                ? { type: "html" as const, html }
                : { type: "paste-text" as const, text };
          // ClipboardEvent data expires with the event. Only the captured bytes
          // cross the asynchronous worker boundary; OS data is never reread later.
          this.#send({ type: "paste", content });
        } catch (error) {
          // Propagate the original host/operation rejection identity, including nullable or non-Error reasons.
          // oxlint-disable-next-line typescript/prefer-promise-reject-errors
          this.#observe(Promise.reject(error));
        }
      },
      options,
    );
    input.addEventListener(
      "beforeinput",
      (event) => {
        if (this.#composing || event.isComposing || !event.cancelable) return;
        event.preventDefault();
        if (
          this.#committed !== null &&
          event.data === this.#committed &&
          event.inputType.startsWith("insert")
        )
          return;
        this.#accept(event);
      },
      options,
    );
    input.addEventListener(
      "input",
      (event) => {
        if (this.#composing || event.isComposing) return;
        // Uncancelable input completes in the receiver, never in the rich view.
        // compositionend sent a composition's text; Firefox reports it once more
        // after that event, too late for #committed.
        if (
          !COMPOSITION_INPUT.has(event.inputType) &&
          !(
            this.#committed !== null &&
            event.data === this.#committed &&
            event.inputType.startsWith("insert")
          )
        )
          this.#accept(event);
        input.value = "";
      },
      options,
    );
    input.addEventListener(
      "compositionstart",
      () => {
        this.#composing = true;
        this.#committed = null;
        this.#send({ type: "preedit", text: "", start: 0, length: 0 });
      },
      options,
    );
    input.addEventListener(
      "compositionupdate",
      (event) => {
        if (!this.#composing) return;
        this.#send({ type: "preedit", text: event.data, start: event.data.length, length: 0 });
      },
      options,
    );
    input.addEventListener(
      "compositionend",
      (event) => {
        if (!this.#composing) return;
        this.#composing = false;
        this.#committed = event.data;
        this.#send(
          event.data
            ? { type: "commit-composition", text: event.data }
            : { type: "cancel-composition" },
        );
        input.value = "";
        queueMicrotask(() => {
          this.#committed = null;
        });
      },
      options,
    );
    input.addEventListener(
      "blur",
      () => {
        if (this.#canvasCaret) this.#canvasCaret.style.display = "none";
        this.#blink.enable(false);
        richTextDebug("receiver:blur", {
          active: richTextActiveElement(host.ownerDocument),
          connected: input.isConnected,
          pending: this.#pendingInputs,
        });
        this.#shiftHeld = false;
        if (!this.#composing) return;
        this.#composing = false;
        this.#send({ type: "cancel-composition" });
        input.value = "";
      },
      options,
    );
  }

  #accept(event: InputEvent): void {
    const type = event.inputType;
    richTextDebug("receiver:accept", {
      inputType: type,
      dataLength: event.data?.length,
      composing: this.#composing,
      pending: this.#pendingInputs,
    });
    if (type === "insertText" && event.data !== null)
      this.#send({ type: "insert-text", text: event.data });
    else if (type === "insertParagraph" || type === "insertLineBreak")
      this.#send({ type: "break", kind: type === "insertParagraph" ? "paragraph" : "line" });
    else if (type === "deleteContentBackward" || type === "deleteContentForward")
      this.#send({ type: "delete", direction: type === "deleteContentBackward" ? -1 : 1 });
    else if (type === "historyUndo" || type === "historyRedo")
      this.#send({ type: type === "historyUndo" ? "undo" : "redo" });
    else this.#observe(Promise.reject(new Error(`Unsupported rich text browser input: ${type}`)));
  }

  copy(cut: boolean): void {
    if (cut && this.#input.readOnly) return;
    if (this.#pendingInputs === 0 && this.#lastCaret?.collapsed) return;
    this.#observe(
      writeRichClipboard(this.owner, this.viewport, cut).then(() => {
        if (cut && !this.#listeners.signal.aborted)
          this.notifyInput({ inputType: "deleteByCut", data: null, composing: false });
      }),
    );
  }

  #send(command: RichEditingInput): void {
    const seq = ++this.#inputSeq;
    richTextDebug("receiver:send", {
      seq,
      command: command.type,
      pending: this.#pendingInputs,
      active: richTextActiveElement(this.#input.ownerDocument),
    });
    const sample = richInputSample(command);
    this.#observe(
      this.owner.input(command).then(() => {
        richTextDebug("receiver:accepted", {
          seq,
          command: command.type,
          active: richTextActiveElement(this.#input.ownerDocument),
        });
        // Only acknowledged, presented input reaches application dirty/save hooks.
        // Provisional composition is not a persistence event.
        if (sample && !this.#listeners.signal.aborted) this.notifyInput(sample);
      }),
    );
  }

  remoteInput(
    input:
      | { readonly type: "text"; readonly text: string }
      | {
          readonly type: "preedit";
          readonly text: string;
          readonly start: number;
          readonly length: number;
        }
      | { readonly type: "cancel-composition" },
  ): boolean {
    if (this.#listeners.signal.aborted || this.#input.readOnly) return false;
    if (input.type === "preedit") {
      this.#remoteComposing = true;
      this.#send(input);
    } else if (input.type === "cancel-composition") {
      if (this.#remoteComposing) this.#send(input);
      this.#remoteComposing = false;
    } else {
      this.#send(
        this.#remoteComposing
          ? { type: "commit-composition", text: input.text }
          : { type: "insert-text", text: input.text },
      );
      this.#remoteComposing = false;
    }
    return true;
  }

  #observe(work: Promise<unknown>): void {
    this.#pendingInputs++;
    const presented = work.then(() => {
      // A boundary/no-op input may not rebuild the projection, but still needs
      // to reveal the caret after the user has manually scrolled away from it.
      if (!this.#listeners.signal.aborted && this.#lastCaret)
        this.presentCaret(this.#lastCaret.range, this.#lastCaret.collapsed, true);
    });
    void presented.then(
      () => {
        this.#pendingInputs--;
        richTextDebug("receiver:settled", { pending: this.#pendingInputs, ok: true });
      },
      (error: unknown) => {
        this.#pendingInputs--;
        richTextDebug("receiver:settled", {
          pending: this.#pendingInputs,
          ok: false,
          error: String(error),
        });
      },
    );
    this.#pending = Promise.all([this.#pending, presented]).then(() => {});
    void this.#pending.catch(() => {});
    void presented.catch(this.failure);
  }

  get revealPending(): boolean {
    return this.#pendingInputs > 0;
  }

  /** Anchor the invisible OS receiver and paint the admitted view's caret.
   * Candidate text remains in the shared projection. */
  presentCaret(range: Range, collapsed: boolean, reveal = false): void {
    if (this.#listeners.signal.aborted) throw this.#retired;
    this.#lastCaret = { range, collapsed };
    if (this.#outsideCanvasHost) this.#placedAt = this.viewport.getBoundingClientRect();
    const bounds = this.#caretBounds(range);
    if (!bounds.height) {
      this.#input.style.caretColor = "transparent";
      if (this.#canvasCaret) this.#canvasCaret.style.display = "none";
      return;
    }
    const toLocal = projectiveCoordinates(
      this.#probes.map((probe) => {
        const rect = probe.getBoundingClientRect();
        return { x: rect.left, y: rect.top };
      }),
      this.#plane,
    );
    // A transformed zero-width caret spans one of the screen rectangle's
    // diagonals. Choose the diagonal vertical in the receiver's local plane.
    const diagonals: [{ x: number; y: number }, { x: number; y: number }][] = [
      [toLocal({ x: bounds.left, y: bounds.top }), toLocal({ x: bounds.right, y: bounds.bottom })],
      [toLocal({ x: bounds.right, y: bounds.top }), toLocal({ x: bounds.left, y: bounds.bottom })],
    ];
    diagonals.sort((a, b) => Math.abs(a[0].x - a[1].x) - Math.abs(b[0].x - b[1].x));
    const [top, bottom] = requiredAt(diagonals, 0, "Rich caret diagonal").sort((a, b) => a.y - b.y);
    const viewportStyle = getComputedStyle(this.viewport);
    const clipX = viewportStyle.overflowX !== "visible";
    const clipY = viewportStyle.overflowY !== "visible";
    // The viewport and receiver are siblings in the positioned host, so these
    // coordinates share the measured host plane even under window transforms.
    const left = this.viewport.offsetLeft + this.viewport.clientLeft;
    const upper = this.viewport.offsetTop + this.viewport.clientTop;
    const right = left + this.viewport.clientWidth;
    const lower = upper + this.viewport.clientHeight;
    Object.assign(this.#layer.style, {
      left: this.#outsideCanvasHost ? "0px" : `${String(left)}px`,
      top: this.#outsideCanvasHost ? "0px" : `${String(upper)}px`,
      width: this.#outsideCanvasHost ? "0px" : `${String(this.viewport.clientWidth)}px`,
      height: this.#outsideCanvasHost ? "0px" : `${String(this.viewport.clientHeight)}px`,
      overflowX: this.#outsideCanvasHost ? "visible" : clipX ? "clip" : "visible",
      overflowY: this.#outsideCanvasHost ? "visible" : clipY ? "clip" : "visible",
    });
    if (reveal && this.#input.matches(":focus")) {
      const x = this.viewport.scrollLeft,
        y = this.viewport.scrollTop;
      if (clipX && viewportStyle.overflowX !== "clip")
        this.viewport.scrollLeft += top.x < left ? top.x - left : Math.max(0, top.x + 1 - right);
      if (clipY && viewportStyle.overflowY !== "clip")
        this.viewport.scrollTop +=
          top.y < upper || bottom.y - top.y > this.viewport.clientHeight
            ? top.y - upper
            : Math.max(0, bottom.y - lower);
      if (x !== this.viewport.scrollLeft || y !== this.viewport.scrollTop) {
        this.presentCaret(range, collapsed);
        return;
      }
    }
    const outside =
      (clipX && (top.x < left || top.x >= right)) ||
      (clipY && (bottom.y <= upper || top.y >= lower));
    const height = bottom.y - top.y;
    // Keep an invisible receiver within the viewport: an offscreen absolute
    // element must not enlarge the window's own scrollable overflow area.
    const x = outside && clipX ? Math.max(left, Math.min(top.x, right - 1)) : top.x;
    const y = outside && clipY ? Math.max(upper, Math.min(top.y, lower - height)) : top.y;
    const clipTop = clipY ? Math.max(0, upper - y) : 0;
    const clipBottom = clipY ? Math.max(0, y + height - lower) : 0;
    const clipRight = clipX ? Math.max(0, x + 1 - right) : 0;
    const clipLeft = clipX ? Math.max(0, left - x) : 0;
    const element =
      range.startContainer.nodeType === 1
        ? (range.startContainer as Element)
        : range.startContainer.parentElement;
    if (!element) throw new Error("Rich caret has no style context");
    const style = getComputedStyle(element);
    const context = this.#input.ownerDocument.createElement("canvas").getContext("2d");
    if (!context) throw new Error("Rich caret measurement requires a 2D context");
    context.font = `${style.fontStyle} ${style.fontWeight} ${style.fontSize} ${style.fontFamily}`;
    const cellWidth = context.measureText(
      range.startContainer.nodeType === 3
        ? textCaretCharacter(range.startContainer.textContent ?? "", range.startOffset)
        : " ",
    ).width;
    const viewportBounds = this.#outsideCanvasHost ? this.viewport.getBoundingClientRect() : null;
    const screenX = viewportBounds
      ? Math.max(viewportBounds.left, Math.min(bounds.left, viewportBounds.right - 1))
      : 0;
    const screenY = viewportBounds
      ? Math.max(viewportBounds.top, Math.min(bounds.top, viewportBounds.bottom - 1))
      : 0;
    Object.assign(this.#input.style, {
      left: this.#outsideCanvasHost ? `${String(screenX)}px` : `${String(x - left)}px`,
      top: this.#outsideCanvasHost ? `${String(screenY)}px` : `${String(y - upper)}px`,
      clipPath: `inset(${String(clipTop)}px ${String(clipRight)}px ${String(clipBottom)}px ${String(clipLeft)}px)`,
      height: `${String(bottom.y - top.y)}px`,
      fontFamily: style.fontFamily,
      width: `${String(Math.max(1, cellWidth) + 1)}px`,
      fontSize: style.fontSize,
      fontWeight: style.fontWeight,
      fontStyle: style.fontStyle,
      lineHeight: `${String(bottom.y - top.y)}px`,
      caretColor: "transparent",
    });
    if (this.#canvasCaret) {
      const visibleTop = viewportBounds ? Math.max(bounds.top, viewportBounds.top) : y - upper;
      const visibleBottom = viewportBounds
        ? Math.min(bounds.bottom, viewportBounds.bottom)
        : visibleTop + height;
      const caretStyle = textCaretStyle();
      const shape = textCaretRect(
        {
          left: viewportBounds ? screenX : x - left,
          top: visibleTop,
          height: Math.max(0, visibleBottom - visibleTop),
        },
        caretStyle,
        cellWidth,
      );
      const character =
        range.startContainer.nodeType === 3
          ? textCaretCharacter(range.startContainer.textContent ?? "", range.startOffset)
          : " ";
      const background = viewportStyle.backgroundColor;
      this.#canvasCaret.textContent = caretStyle === "block" ? character : "";
      this.#blink.enable(collapsed && this.#input.matches(":focus") && !prefersReducedMotion());
      if (reveal) this.#blink.reset();
      Object.assign(this.#canvasCaret.style, {
        left: `${String(shape.left)}px`,
        top: `${String(shape.top)}px`,
        width: `${String(shape.width)}px`,
        height: `${String(shape.height)}px`,
        backgroundColor: style.color,
        color:
          background === "rgba(0, 0, 0, 0)" || background === "transparent"
            ? "var(--bg-input)"
            : background,
        fontFamily: style.fontFamily,
        fontSize: style.fontSize,
        fontWeight: style.fontWeight,
        fontStyle: style.fontStyle,
        lineHeight: `${String(shape.height)}px`,
        whiteSpace: "pre",
        overflow: "hidden",
        visibility: this.#blink.visible ? "visible" : "hidden",
        display:
          collapsed && !outside && visibleBottom > visibleTop && this.#input.matches(":focus")
            ? "block"
            : "none",
      });
    }
  }

  /** A layer outside the window does not go with it: while a window opens, is
   * moved or resized, the caret is placed again wherever the view now is. */
  #followView(): void {
    if (!this.#lastCaret || !this.#input.matches(":focus")) return;
    const now = this.viewport.getBoundingClientRect();
    const then = this.#placedAt;
    if (
      then?.x === now.x &&
      then.y === now.y &&
      then.width === now.width &&
      then.height === now.height
    )
      return;
    this.presentCaret(this.#lastCaret.range, this.#lastCaret.collapsed);
  }

  #caretBounds(range: Range): DOMRect {
    const bounds = range.getBoundingClientRect();
    if (bounds.height || !range.collapsed) return bounds;
    // Empty elements/text have no glyph box. Measure a zero-width glyph in the
    // actual formatting context, synchronously, then restore the exact DOM.
    // This is a layout probe, never an editing transaction or persisted byte.
    const node = range.startContainer;
    let parent: Node;
    let before: ChildNode | null;
    if (node.nodeType === 1) {
      parent = node;
      before = node.childNodes[range.startOffset] ?? null;
    } else if (node.nodeType === 3 && !(node as Text).length && node.parentNode) {
      parent = node.parentNode;
      before = node as Text;
    } else return bounds;
    const probe = this.#input.ownerDocument.createTextNode("\u200b");
    try {
      parent.insertBefore(probe, before);
      const measured = this.#input.ownerDocument.createRange();
      measured.setStart(probe, 0);
      measured.collapse(true);
      return measured.getBoundingClientRect();
    } finally {
      probe.remove();
    }
  }

  observeCommand(work: Promise<unknown>): void {
    this.#observe(work);
  }

  get composing(): boolean {
    return this.#composing;
  }

  focus(reveal = true): void {
    if (this.#listeners.signal.aborted) throw this.#retired;
    this.#input.focus({ preventScroll: true });
    // WebKit shares one Selection across the DOM and form controls, so focus()
    // alone does not reclaim a prior DOM selection into the hidden textarea.
    if (!this.#composing && this.#input.matches(":focus")) {
      const end = this.#input.value.length;
      this.#input.setSelectionRange(end, end);
    }
    richTextDebug("receiver:focus", {
      active: richTextActiveElement(this.#input.ownerDocument),
      connected: this.#input.isConnected,
      readOnly: this.#input.readOnly,
    });
    if (reveal && this.#lastCaret)
      this.presentCaret(this.#lastCaret.range, this.#lastCaret.collapsed, true);
  }

  setEditable(editable: boolean): void {
    if (this.#listeners.signal.aborted) throw this.#retired;
    this.#input.readOnly = !editable;
  }

  flush(): Promise<void> {
    return this.#pending;
  }

  dispose(): void {
    this.#blink.dispose();
    this.#listeners.abort(this.#retired);
    this.#lastCaret = null;
    this.#layer.remove();
    for (const probe of this.#probes) probe.remove();
    this.#restorePosition();
  }
}
