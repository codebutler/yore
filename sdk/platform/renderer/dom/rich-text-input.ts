import { writeRichClipboard } from "./rich-text-clipboard.ts";
import { projectiveCoordinates } from "./projective-coordinates.ts";
import { editorKey, editorPrimaryModifier } from "../editor-key.ts";
import type { RichEditingHost } from "../rich-editing-host.ts";
import type { RichEditingInput } from "../rich-editing-contract.ts";
import type {
  RichTextInputSample,
  RichTextPasteSample,
  RichTextPasteVerdict,
} from "../rich-text-contract.ts";

/** Browser text/IME transport. The textarea holds only the in-flight OS input,
 * never the rich document. Its worker owner supplies history and formatting. */
export class RichTextInputReceiver {
  readonly #input: HTMLTextAreaElement;
  readonly #layer: HTMLDivElement;
  readonly #listeners = new AbortController();
  readonly #retired = new Error("Rich text input is retired");
  #composing = false;
  #committed: string | null = null;
  #shiftHeld = false;
  #pending: Promise<void> = Promise.resolve();
  #pendingInputs = 0;
  #lastCaret: { range: Range; collapsed: boolean } | null = null;
  readonly #probes: HTMLElement[];
  readonly #restorePosition: () => void;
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
      direction: "left" | "right" | "backward" | "forward",
      extend: boolean,
      granularity: "character" | "word" | "lineboundary" | "documentboundary",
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
        left: `${point.x}px`,
        top: `${point.y}px`,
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
    Object.assign(layer.style, { position: "absolute", pointerEvents: "none" });
    layer.append(input);
    host.append(layer);
    const options = { signal: this.#listeners.signal };
    const platform = /Mac|iPhone|iPad|iPod/.test(navigator.platform) ? "mac" : "other";
    input.addEventListener(
      "keydown",
      (event) => {
        this.#shiftHeld = event.shiftKey;
        if (event.defaultPrevented || this.#composing || event.isComposing) return;
        const navigation = editorKey(
          event.key,
          {
            meta: event.metaKey,
            ctrl: event.ctrlKey,
            alt: event.altKey,
            shift: event.shiftKey,
          },
          platform,
        );
        const { key, modifiers } = navigation;
        if (
          (key === "ArrowLeft" || key === "ArrowRight") &&
          !(modifiers.ctrl && platform === "mac") &&
          !(modifiers.meta && platform === "other") &&
          !(modifiers.alt && platform === "other") &&
          !(modifiers.meta && modifiers.alt)
        ) {
          event.preventDefault();
          const granularity = modifiers.meta
            ? "lineboundary"
            : modifiers.alt || modifiers.ctrl
              ? "word"
              : "character";
          this.#observe(
            this.move(key === "ArrowRight" ? "right" : "left", event.shiftKey, granularity),
          );
          return;
        }
        if ((key === "Home" || key === "End") && !modifiers.alt && !modifiers.meta) {
          event.preventDefault();
          const granularity =
            !navigation.logicalLine && (platform === "mac" || modifiers.ctrl)
              ? "documentboundary"
              : "lineboundary";
          this.#observe(
            this.move(key === "End" ? "forward" : "backward", event.shiftKey, granularity),
          );
          return;
        }
        if (
          editorPrimaryModifier(
            { meta: event.metaKey, ctrl: event.ctrlKey, alt: event.altKey, shift: event.shiftKey },
            platform,
          ) &&
          !event.altKey &&
          event.key.toLowerCase() === "a"
        ) {
          event.preventDefault();
          this.#observe(
            this.owner.selectFromHost(async (value) => ({
              anchor: { path: [], offset: 0 },
              focus: { path: [], offset: value.presentation.root.childNodes.length },
            })),
          );
          return;
        }
        if (input.readOnly) return;
        if (
          editorPrimaryModifier(
            { meta: event.metaKey, ctrl: event.ctrlKey, alt: event.altKey, shift: event.shiftKey },
            platform,
          ) &&
          !event.altKey &&
          event.key.toLowerCase() === "z"
        ) {
          event.preventDefault();
          this.#send({ type: event.shiftKey ? "redo" : "undo" });
        } else if (
          (event.key === "Backspace" || event.key === "Delete") &&
          !event.ctrlKey &&
          !event.metaKey &&
          !event.altKey
        ) {
          // An empty textarea need not emit beforeinput for deletion.
          event.preventDefault();
          this.#send({ type: "delete", direction: event.key === "Backspace" ? -1 : 1 });
        } else if (event.key === "Enter" && !event.ctrlKey && !event.metaKey && !event.altKey) {
          event.preventDefault();
          this.#send({ type: "break", kind: event.shiftKey ? "line" : "paragraph" });
        }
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
          const html = event.clipboardData.getData("text/html");
          const text = event.clipboardData.getData("text/plain");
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
        if (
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
    this.#observe(
      writeRichClipboard(this.owner, this.viewport, cut).then(() => {
        if (cut && !this.#listeners.signal.aborted)
          this.notifyInput({ inputType: "deleteByCut", data: null, composing: false });
      }),
    );
  }

  #send(command: RichEditingInput): void {
    const sample = this.#inputSample(command);
    this.#observe(
      this.owner.input(command).then(() => {
        // Only acknowledged, presented input reaches application dirty/save hooks.
        // Provisional composition is not a persistence event.
        if (sample && !this.#listeners.signal.aborted) this.notifyInput(sample);
      }),
    );
  }

  #inputSample(command: RichEditingInput): RichTextInputSample | null {
    let inputType: string;
    let data: string | null = null;
    switch (command.type) {
      case "insert-text":
        inputType = "insertText";
        data = command.text;
        break;
      case "commit-composition":
        inputType = "insertFromComposition";
        data = command.text ?? null;
        break;
      case "paste":
        inputType = "insertFromPaste";
        break;
      case "break":
        inputType = command.kind === "paragraph" ? "insertParagraph" : "insertLineBreak";
        break;
      case "delete":
        inputType = command.direction < 0 ? "deleteContentBackward" : "deleteContentForward";
        break;
      case "undo":
        inputType = "historyUndo";
        break;
      case "redo":
        inputType = "historyRedo";
        break;
      default:
        return null;
    }
    return { inputType, data, composing: false };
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
      },
      () => {
        this.#pendingInputs--;
      },
    );
    this.#pending = Promise.all([this.#pending, presented]).then(() => {});
    void this.#pending.catch(() => {});
    void presented.catch(this.failure);
  }

  get revealPending(): boolean {
    return this.#pendingInputs > 0;
  }

  /** Anchor the OS receiver to the admitted view's caret. The browser paints
   * its own blinking caret; candidate text remains in the shared projection. */
  presentCaret(range: Range, collapsed: boolean, reveal = false): void {
    if (this.#listeners.signal.aborted) throw this.#retired;
    this.#lastCaret = { range, collapsed };
    const bounds = this.#caretBounds(range);
    if (!bounds.height) {
      this.#input.style.caretColor = "transparent";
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
    const diagonals = [
      [toLocal({ x: bounds.left, y: bounds.top }), toLocal({ x: bounds.right, y: bounds.bottom })],
      [toLocal({ x: bounds.right, y: bounds.top }), toLocal({ x: bounds.left, y: bounds.bottom })],
    ];
    diagonals.sort((a, b) => Math.abs(a[0].x - a[1].x) - Math.abs(b[0].x - b[1].x));
    const [top, bottom] = diagonals[0].sort((a, b) => a.y - b.y);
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
      left: `${left}px`,
      top: `${upper}px`,
      width: `${this.viewport.clientWidth}px`,
      height: `${this.viewport.clientHeight}px`,
      overflowX: clipX ? "clip" : "visible",
      overflowY: clipY ? "clip" : "visible",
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
    Object.assign(this.#input.style, {
      left: `${x - left}px`,
      top: `${y - upper}px`,
      clipPath: `inset(${clipTop}px ${clipRight}px ${clipBottom}px ${clipLeft}px)`,
      height: `${bottom.y - top.y}px`,
      fontFamily: style.fontFamily,
      fontSize: style.fontSize,
      fontWeight: style.fontWeight,
      fontStyle: style.fontStyle,
      lineHeight: `${bottom.y - top.y}px`,
      caretColor: collapsed && !outside ? style.color : "transparent",
    });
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
    this.#listeners.abort(this.#retired);
    this.#lastCaret = null;
    this.#layer.remove();
    for (const probe of this.#probes) probe.remove();
    this.#restorePosition();
  }
}
