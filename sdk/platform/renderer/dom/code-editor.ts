import { itemAt } from "../../../std/array.ts";
import { prefersReducedMotion, textCaretStyle, onTextCaretStyleChange } from "../../preferences.ts";
import { textCaretRect, textCaretCharacter } from "../text-caret.ts";
import { caretDebug } from "../caret-debug.ts";
import { prepareCopiedText, preparePastedText } from "../../clipboard.ts";
import { TAB_SIZE } from "../../../std/tabs.ts";
import type { EditorChrome } from "../editor-chrome-contract.ts";
import { editorClipboardChord, editorKey, editorTypesText } from "../editor-key.ts";
import { EditorInputPending, EditorInputQueue } from "../editor-input-queue.ts";
import { EditingNavigationCancelled } from "../editing-contract.ts";
import type { EditingPointerRun } from "../editing-contract.ts";
import { editorPointerHit } from "../editor-pointer-hit.ts";
import { editorAdjacentLine } from "../editor-adjacent-line.ts";
import { EditorViewportLines } from "../editor-viewport-lines.ts";
import { editorSelectionRects } from "../editor-selection-rects.ts";
import { EditorDragScroll } from "../editor-drag-scroll.ts";
import { CaretBlink } from "../caret-blink.ts";
import { EditorClicks } from "../click-sequence.ts";
import { projectiveCoordinates } from "./projective-coordinates.ts";
// DOM projection of the shared mounted editing session. No view-engine
// transaction store, browser undo stack, or separate collaboration binding.
import type {
  CodeEditorAction,
  CodeEditorBounds,
  CodeEditorHover,
  CodeEditorResult,
  CodeEditorSelection,
  CodeEditorState,
} from "../code-editor-contract.ts";
import { CODE_EDITOR_MARK_LOOK, CODE_EDITOR_TEST_MARK_COLORS } from "../code-editor-contract.ts";
import {
  CODE_EDITOR_PRESENTATION as EDITOR,
  codeEditorGutterWidth,
  codeEditorInsets,
  codeEditorLineNumberWidth,
  codeEditorLinePitch,
  codeEditorType,
} from "../code-editor-presentation.ts";
import { onCoreCodeFontChange } from "../../font-assets.ts";
import type { EditingInput, EditingPresentation, EditingRequest } from "../editing-contract.ts";
import type { OutlineState } from "../types.ts";
import type { TextRangeFormat } from "../types.ts";
import { domFontFamily } from "./dom-fonts.ts";
import { iconAsset } from "../icon-assets.ts";
import { cssColor } from "./css-color.ts";
import {
  textareaWindow,
  textareaWindowContainsSelection,
  textareaWindowEdit,
} from "./textarea-edit.ts";
import type { TextareaWindow } from "./textarea-edit.ts";
import { focusOnRightPress, onContextPress } from "./right-press-focus.ts";
import type { DesktopKeySample, DesktopPointerSample } from "../../desktop-input-routing.ts";

type EditorKeyObservation = Pick<
  KeyboardEvent,
  | "key"
  | "repeat"
  | "isTrusted"
  | "defaultPrevented"
  | "isComposing"
  | "shiftKey"
  | "altKey"
  | "ctrlKey"
  | "metaKey"
  | "preventDefault"
  | "stopPropagation"
>;

export interface CodeEditorCallbacks {
  readonly onHoverPosition: (offset: number | null) => void;
  readonly onChrome: (chrome: EditorChrome) => void;
  readonly onChange: (document: string, userEdit: boolean) => void;
  readonly onSelectionChange: (selection: CodeEditorSelection) => void;
  readonly onFocus: () => void;
  readonly onToggleBreakpoint: (line: number) => void;
  readonly onBreakpointsMoved: (lines: readonly number[]) => void;
  readonly onHover: (hover: CodeEditorHover | null) => void;
  readonly onDataTipLink: (line: number, col: number) => void;
  readonly onCompletionChange: (open: boolean) => void;
  readonly onCodeAction: (line: number, bounds: CodeEditorBounds) => void;
  readonly onSubmit: (document: string) => void;
  readonly onHistory: (direction: "previous" | "next") => void;
}

interface TextRun {
  node: Text;
  start: number;
  end: number;
  folded?: boolean;
}

function requiredAt<T>(values: readonly T[], index: number, label: string): T {
  const value = values[index];
  if (value === undefined) throw new RangeError(`${label} index ${String(index)} is out of range`);
  return value;
}

function editingDebug(phase: string, data: Record<string, unknown>): void {
  if (localStorage.getItem("yore.editor.inputDebug") === "1")
    console.debug("[editor/input]", phase, JSON.stringify(data));
}

export class CodeEditorSurface {
  #geometryRevision = 0;
  #projectionRetries = 0;
  readonly #inputQueue = new EditorInputQueue();
  #replayingInput = false;
  #pointerEpoch = 0;
  #replayingPointerEpoch = 0;
  #watchingInput = false;
  readonly #inputEffects = new Set<Promise<void>>();
  readonly #inputFailures = new Set<unknown>();
  #pointerRuns: { document: string; offset: number; runs: readonly EditingPointerRun[] }[] = [];
  readonly #pointerSegmenter = new Intl.Segmenter(undefined, { granularity: "grapheme" });
  #pointerSegments: { document: string; segments: Intl.Segments } | null = null;
  #atomicHit = false;
  #state: CodeEditorState;
  #view: EditingPresentation | null = null;
  #currentView(): EditingPresentation {
    const view = this.#view;
    if (!view) throw new TypeError("Code editor view is unavailable");
    return view;
  }
  readonly #frame = document.createElement("div");
  /** The focus ring, over the editor's own layers (an outline on the host
   *  would paint under them). */
  readonly #ring = document.createElement("div");
  readonly #viewport = document.createElement("div");
  readonly #text = document.createElement("div");
  readonly #planePoints = [
    { x: 0, y: 0 },
    { x: 64, y: 0 },
    { x: 0, y: 64 },
    { x: 64, y: 64 },
  ];
  readonly #planeProbes = this.#planePoints.map(() => {
    const probe = document.createElement("span");
    probe.style.cssText =
      "position:absolute;width:0;height:0;pointer-events:none;visibility:hidden";
    probe.setAttribute("aria-hidden", "true");
    return probe;
  });
  readonly #marks = document.createElement("div");
  readonly #carets = document.createElement("div");
  readonly #gutter = document.createElement("div");
  readonly #gutterMarks = document.createElement("div");
  readonly #gutterControls = document.createElement("div");
  readonly #input = document.createElement("textarea");
  readonly #abort = new AbortController();
  readonly #observer: ResizeObserver;
  #runs: TextRun[] = [];
  #key = "";
  #projectedDocument = "";
  #projected: {
    from: number;
    to: number;
    first: number;
    last: number;
    total: number;
    lineHeight: number;
    insetX: number;
    insetY: number;
  } | null = null;
  #inputDocument = "";
  #inputWindow: TextareaWindow | null = null;
  #inputSelection: { anchor: number; focus: number } | null = null;
  readonly #viewportLines = new EditorViewportLines();
  readonly #keyboardPlatform = /Mac|iPhone|iPad|iPod/.test(navigator.platform) ? "mac" : "other";
  #disposed = false;
  #composing = false;
  #committedComposition: string | null = null;
  #drag: number | null = null;
  readonly #dragScroll = new EditorDragScroll(
    () => this.#viewport.getBoundingClientRect(),
    (point, dx, dy) => {
      if (this.#drag === null || !this.#focused || this.#disposed) return false;
      const beforeX = this.#viewport.scrollLeft,
        beforeY = this.#viewport.scrollTop;
      this.#viewport.scrollLeft += dx;
      this.#viewport.scrollTop += dy;
      if (beforeX === this.#viewport.scrollLeft && beforeY === this.#viewport.scrollTop)
        return false;
      return this.#extendDrag(point.x, point.y);
    },
  );
  readonly #clicks = new EditorClicks();
  #focused = false;
  #windowActive = true;
  readonly #caretMarks: HTMLElement[] = [];
  readonly #blink = new CaretBlink(() => {
    for (const caret of this.#caretMarks)
      caret.style.visibility = this.#blink.visible ? "visible" : "hidden";
  });
  #rendering = false;
  #revealCaret = false;
  #executionRevealRevision = 0;

  /** Draw the widget's resolved outline (its focus ring) above the editor. */
  windowActive(active: boolean): void {
    if (this.#windowActive === active) return;
    this.#windowActive = active;
    this.#render();
  }

  outline(value: OutlineState | "none" | undefined): void {
    const style = this.#ring.style;
    if (!value || value === "none") {
      style.outline = "";
      style.outlineOffset = "";
      return;
    }
    style.outline = `${String(value.width)}px ${value.pattern ?? "solid"} ${cssColor(value.color)}`;
    style.outlineOffset = `${String(value.offset)}px`;
  }

  /** The private element that holds the keyboard focus for the editor:
   *  focus on it is the editor widget's own focus (its focus ring). */
  get focusPeer(): HTMLElement {
    return this.#input;
  }

  constructor(
    private readonly host: HTMLElement,
    state: CodeEditorState,
    private readonly callbacks: CodeEditorCallbacks,
    private readonly execute: (request: EditingRequest) => EditingPresentation,
    private readonly inputServices: {
      prepareNavigation?: (
        session: EditingPresentation["session"],
        right: boolean,
        extend: boolean,
      ) => Promise<void>;
      preparePointer?: (
        session: EditingPresentation["session"],
        offset: number,
      ) => Promise<readonly EditingPointerRun[]>;
      retire?: (work: Promise<void>) => void;
    } = {},
  ) {
    if ((inputServices.prepareNavigation || inputServices.preparePointer) && !inputServices.retire)
      throw new Error("DOM navigation requires an awaited editing owner");
    this.#state = state;
    Object.assign(this.#frame.style, {
      display: "flex",
      flexDirection: "column",
      position: "relative",
      height: "100%",
      minHeight: "0",
    });
    this.#viewport.className = "yore-code-editor";
    Object.assign(this.#viewport.style, {
      position: "relative",
      height: "100%",
      flex: "1",
      minHeight: "0",
      overflow: "auto",
      color: "rgb(var(--c-fg))",
      background: state.transparentBackground ? "transparent" : "var(--bg-input, var(--bg-window))",
      fontFamily: domFontFamily("code"),
      letterSpacing: "0",
    });
    Object.assign(this.#text.style, {
      position: "relative",
      minHeight: "100%",
      minWidth: "100%",
      boxSizing: "border-box",
      padding: `${String(EDITOR.contentInsetY)}px ${String(EDITOR.contentInsetX)}px`,
      tabSize: String(TAB_SIZE),
      cursor: "text",
      userSelect: "none",
    });
    this.#text.setAttribute("aria-hidden", "true");
    Object.assign(this.#marks.style, {
      position: "absolute",
      inset: "0",
      pointerEvents: "none",
    });
    this.#marks.setAttribute("aria-hidden", "true");
    this.#gutter.className = "yore-code-editor-gutter";
    Object.assign(this.#gutter.style, {
      position: "absolute",
      top: "0",
      left: "0",
      zIndex: "2",
      boxSizing: "border-box",
      overflow: "hidden",
      pointerEvents: "none",
      color: "rgb(var(--c-fg))",
      background: `color-mix(in srgb, var(--bg-input, var(--bg-window)) ${String((1 - EDITOR.gutterAccentMix) * 100)}%, rgb(var(--c-accent)))`,
      borderRight: `1px solid rgb(var(--c-fg) / ${String(EDITOR.gutterBorderOpacity)})`,
      fontFamily: domFontFamily("code"),
    });
    Object.assign(this.#gutterMarks.style, {
      position: "absolute",
      inset: "0",
      pointerEvents: "none",
    });
    this.#gutterMarks.setAttribute("aria-hidden", "true");
    Object.assign(this.#gutterControls.style, {
      position: "absolute",
      inset: "0",
      pointerEvents: "none",
      zIndex: "1",
    });
    Object.assign(this.#input.style, {
      position: "absolute",
      width: "1px",
      height: state.transparentBackground ? "16px" : "20px",
      padding: "0",
      border: "0",
      opacity: "0",
      resize: "none",
      overflow: "hidden",
      pointerEvents: "none",
    });
    this.#input.setAttribute("aria-label", "Text editor");
    // Verbatim (text-entry.ts): code and command lines arrive as typed.
    this.#input.spellcheck = false;
    this.#input.autocomplete = "off";
    this.#input.autocapitalize = "none";
    this.#input.setAttribute("autocorrect", "off");
    this.#input.wrap = "off";
    Object.assign(this.#carets.style, {
      position: "absolute",
      inset: "0",
      pointerEvents: "none",
    });
    this.#carets.setAttribute("aria-hidden", "true");
    this.#viewport.append(this.#marks, this.#text, this.#carets, this.#input, ...this.#planeProbes);
    this.#gutter.append(this.#gutterMarks, this.#gutterControls);
    Object.assign(this.#ring.style, {
      position: "absolute",
      top: "0",
      left: "0",
      pointerEvents: "none",
      zIndex: "3",
    });
    this.#ring.setAttribute("aria-hidden", "true");
    this.#frame.append(this.#viewport, this.#gutter, this.#ring);
    host.append(this.#frame);
    const options = { signal: this.#abort.signal };
    this.#input.addEventListener(
      "focus",
      () => {
        this.#focused = true;
        this.#apply({ type: "focus", focused: true });
        this.callbacks.onFocus();
      },
      options,
    );
    this.#input.addEventListener(
      "blur",
      () => {
        this.#focused = false;
        this.#stopDrag();
        this.#clicks.reset();
        this.#composing = false;
        this.#apply({ type: "focus", focused: false });
      },
      options,
    );
    this.#input.addEventListener(
      "keydown",
      (event) => {
        this.#keydown(event);
      },
      options,
    );
    this.#input.addEventListener(
      "beforeinput",
      (event) => {
        this.#beforeinput(event);
      },
      options,
    );
    this.#input.addEventListener(
      "compositionstart",
      () => {
        this.#composing = true;
      },
      options,
    );
    this.#input.addEventListener(
      "compositionupdate",
      (event) => {
        this.#apply({
          type: "preedit",
          text: event.data,
          start: event.data.length,
          length: 0,
        });
      },
      options,
    );
    this.#input.addEventListener(
      "compositionend",
      (event) => {
        this.#composing = false;
        this.#committedComposition = event.data;
        this.#apply(
          event.data ? { type: "text", text: event.data } : { type: "cancel-composition" },
        );
        queueMicrotask(() => {
          this.#committedComposition = null;
        });
      },
      options,
    );
    this.#input.addEventListener(
      "input",
      () => {
        if (this.#composing || !this.#view) return;
        const { selectionStart: start, selectionEnd: end, selectionDirection } = this.#input;
        const backwards = selectionDirection === "backward";
        if (!this.#inputWindow) return;
        if (
          this.#inputSelection &&
          !textareaWindowContainsSelection(
            this.#inputWindow,
            this.#inputSelection.anchor,
            this.#inputSelection.focus,
          )
        ) {
          this.#input.value = this.#inputWindow.text;
          this.#render();
          return;
        }
        const change = textareaWindowEdit(
          this.#inputWindow,
          this.#input.value,
          backwards ? end : start,
          backwards ? start : end,
        );
        if (change)
          this.#apply({
            type: "reconcile",
            base: this.#inputDocument,
            ...change,
          });
        else this.#render();
      },
      options,
    );
    for (const type of ["copy", "cut"] as const)
      this.#input.addEventListener(
        type,
        (event) => {
          if (this.#inputQueue.pending) {
            event.preventDefault();
            this.#deferredClipboard(type === "cut");
            return;
          }
          const result = this.#apply({ type: "copy" }).result;
          if (result?.type !== "string" || !event.clipboardData) return;
          event.clipboardData.setData("text/plain", prepareCopiedText(result.value));
          event.preventDefault();
          if (type === "cut") this.#apply({ type: "cut" });
        },
        options,
      );
    this.#input.addEventListener(
      "paste",
      (event) => {
        if (!event.clipboardData) return;
        event.preventDefault();
        this.#apply({
          type: "text",
          text: preparePastedText(event.clipboardData.getData("text/plain")),
          label: "Paste",
        });
      },
      options,
    );
    focusOnRightPress(this.#frame, this.#input, this.#abort.signal);
    onContextPress(
      this.#text,
      (x, y) => {
        // A held finger began a selection with its press: that ends here.
        if (this.#drag !== null) {
          this.#stopDrag();
          this.#apply({ type: "pointer", phase: "cancel", offset: 0, extend: false, add: false });
        }
        this.#apply({
          type: "pointer",
          phase: "context",
          offset: this.#hit(x, y),
          extend: false,
          add: false,
        });
      },
      this.#abort.signal,
    );
    this.#text.addEventListener(
      "pointerdown",
      (event) => {
        if (event.button !== 0) return;
        this.#pointerEpoch++;
        event.preventDefault();
        this.#input.focus({ preventScroll: true });
        this.#stopDrag();
        this.#drag = event.pointerId;
        this.#text.setPointerCapture(event.pointerId);
        this.#dispatchInput(() => {
          const { offset, bidi } = this.#pointerHit(event.clientX, event.clientY);
          this.#applyNow({
            type: "pointer",
            phase: "down",
            clicks:
              event.detail || this.#clicks.press(event.clientX, event.clientY, event.timeStamp),
            offset,
            bidi,
            extend: event.shiftKey,
            add: event.metaKey || event.ctrlKey,
            rectangular: event.altKey,
            extraColumns: this.#extraColumns(offset, event.clientX, event.clientY),
          });
        });
      },
      options,
    );
    this.#text.addEventListener(
      "pointermove",
      (event) => {
        if (this.#drag !== event.pointerId) {
          const diagnostic = [
            ...this.#gutterMarks.querySelectorAll<HTMLElement>("[data-editor-diagnostic]"),
          ].find((marker) => {
            const box = marker.getBoundingClientRect();
            return (
              event.clientX >= box.left &&
              event.clientX < box.right &&
              event.clientY >= box.top &&
              event.clientY < box.bottom
            );
          });
          const offset = diagnostic
            ? Number(diagnostic.dataset.editorDiagnostic)
            : this.#hit(event.clientX, event.clientY);
          this.callbacks.onHoverPosition(offset);
          return;
        }
        this.#extendDrag(event.clientX, event.clientY);
        this.#dragScroll.update({ x: event.clientX, y: event.clientY });
      },
      options,
    );
    this.#text.addEventListener(
      "pointerleave",
      () => {
        this.callbacks.onHoverPosition(null);
      },
      options,
    );
    for (const type of ["pointerup", "pointercancel"] as const)
      this.#text.addEventListener(
        type,
        (event) => {
          if (this.#drag !== event.pointerId) return;
          this.#stopDrag();
          this.#apply({
            type: "pointer",
            phase: type === "pointerup" ? "up" : "cancel",
            offset: 0,
            extend: false,
            add: false,
          });
          if (this.#text.hasPointerCapture(event.pointerId))
            this.#text.releasePointerCapture(event.pointerId);
        },
        options,
      );
    this.#text.addEventListener(
      "lostpointercapture",
      (event) => {
        if (this.#drag !== event.pointerId) return;
        this.#stopDrag();
        this.#apply({
          type: "pointer",
          phase: "cancel",
          offset: 0,
          extend: false,
          add: false,
        });
      },
      options,
    );
    this.#viewport.addEventListener(
      "scroll",
      () => {
        this.#render();
      },
      options,
    );
    document.fonts.addEventListener(
      "loadingdone",
      () => {
        this.#render();
      },
      options,
    );
    this.#applyType();
    const stopType = onCoreCodeFontChange(() => {
      this.#applyType();
      this.#render();
    });
    this.#abort.signal.addEventListener("abort", stopType, { once: true });
    const stopCaret = onTextCaretStyleChange(() => {
      this.#render();
    });
    this.#abort.signal.addEventListener("abort", stopCaret, { once: true });
    this.#observer = new ResizeObserver(() => {
      this.#render();
    });
    this.#observer.observe(host);
    this.#observer.observe(this.#viewport);
    queueMicrotask(() => {
      this.#render();
    });
  }

  /** Set the text in the selected code face's type (codeEditorType),
   *  again whenever that face changes. */
  #applyType(): void {
    const transparent = this.#state.transparentBackground;
    const { size, lineHeight } = codeEditorType(transparent);
    const leading =
      typeof lineHeight === "number" ? String(lineHeight) : `${String(lineHeight.value)}px`;
    for (const element of [this.#viewport, this.#gutter]) {
      element.style.fontSize = `${String(size)}px`;
      element.style.lineHeight = leading;
    }
    this.#input.style.height = `${String(Math.round(codeEditorLinePitch(transparent)))}px`;
  }

  update(state: CodeEditorState): void {
    this.#state = state;
    this.#applyType();
    this.#viewport.style.background = state.transparentBackground
      ? "transparent"
      : "var(--bg-input, var(--bg-window))";
    this.#render();
  }
  refresh(): void {
    this.#render();
  }

  command(action: CodeEditorAction): CodeEditorResult | null {
    if (action.type === "focus") {
      this.#input.focus({ preventScroll: true });
      return null;
    }
    if (action.type === "read-caret-bounds") {
      if (!this.#view || !this.host.isConnected) return { type: "bounds", value: null };
      const rect = this.#caret(
        this.#view.state.selection.focus,
        this.#view.state.selection.bidi?.association,
      );
      return {
        type: "bounds",
        value: {
          left: rect.left,
          top: rect.top,
          right: rect.left + 1,
          bottom: rect.bottom,
        },
      };
    }
    return this.#apply({ type: "command", action }).result;
  }

  /** Committed remote text enters the same ordered shared editing queue as local typing. */
  remoteText(text: string): boolean {
    if (this.#disposed || !this.#focused || !text) return false;
    this.#dispatchInput(() => {
      this.#apply({ type: "text", text });
    });
    return true;
  }

  remoteComposition(
    input: Extract<EditingInput, { type: "preedit" | "cancel-composition" }>,
  ): boolean {
    if (this.#disposed || (input.type === "preedit" && !this.#focused)) return false;
    this.#dispatchInput(() => {
      this.#apply(input);
    });
    return true;
  }

  /** An admitted remote key uses the editor's ordinary navigation and shortcut policy. */
  remoteKey(sample: DesktopKeySample): boolean {
    if (this.#disposed || !this.#focused || sample.kind !== "down") return false;
    const modifiers = sample.modifiers;
    // Clipboard chords require a real local browser/OS clipboard event. Remote
    // text paste is a separate, explicit operation and never reads host data.
    if (editorClipboardChord(sample.key, modifiers, this.#keyboardPlatform)) return false;
    let handled = false;
    this.#keydown({
      key: sample.key,
      repeat: sample.repeat,
      isTrusted: false,
      defaultPrevented: false,
      isComposing: sample.composing,
      shiftKey: modifiers.shift,
      altKey: modifiers.alt,
      ctrlKey: modifiers.ctrl,
      metaKey: modifiers.meta,
      preventDefault: () => {
        handled = true;
      },
      stopPropagation: () => {},
    });
    return handled;
  }

  /** Remote pointer selection enters the shared editing session directly. */
  remotePointer(sample: DesktopPointerSample): boolean {
    if (this.#disposed) return false;
    const id = sample.pointerId ?? 1;
    if (sample.type === "down") {
      if ((sample.button ?? 0) !== 0) return false;
      this.#pointerEpoch++;
      this.#input.focus({ preventScroll: true });
      this.#stopDrag();
      this.#drag = id;
      this.#dispatchInput(() => {
        const { offset, bidi } = this.#pointerHit(sample.x, sample.y);
        this.#applyNow({
          type: "pointer",
          phase: "down",
          clicks: this.#clicks.press(sample.x, sample.y, performance.now()),
          offset,
          bidi,
          extend: sample.modifiers?.shift ?? false,
          add: (sample.modifiers?.meta ?? false) || (sample.modifiers?.ctrl ?? false),
          rectangular: sample.modifiers?.alt ?? false,
          extraColumns: this.#extraColumns(offset, sample.x, sample.y),
        });
      });
      return true;
    }
    if (this.#drag !== id) return false;
    if (sample.type === "move") {
      this.#extendDrag(sample.x, sample.y);
      this.#dragScroll.update({ x: sample.x, y: sample.y });
      return true;
    }
    this.#stopDrag();
    this.#apply({
      type: "pointer",
      phase: sample.type,
      offset: 0,
      extend: false,
      add: false,
    });
    return true;
  }

  #stopDrag(): void {
    const pointer = this.#drag;
    this.#drag = null;
    this.#dragScroll.stop();
    if (pointer !== null && this.#text.hasPointerCapture(pointer))
      this.#text.releasePointerCapture(pointer);
  }
  #extendDrag(x: number, y: number): boolean {
    if (this.#drag === null) return false;
    let handled = false;
    const pending = this.#dispatchInput(() => {
      const box = this.#viewport.getBoundingClientRect();
      const hitX = Math.max(box.left + 1, Math.min(box.right - 1, x));
      const hitY = Math.max(box.top + 1, Math.min(box.bottom - 1, y));
      const { offset, bidi } = this.#pointerHit(hitX, hitY);
      handled = this.#applyNow({
        type: "pointer",
        phase: "move",
        offset,
        bidi,
        extraColumns: this.#extraColumns(offset, hitX, hitY),
        extend: false,
        add: false,
      }).handled;
    });
    return pending || handled;
  }

  #apply(input: EditingInput): EditingPresentation {
    if (
      !this.#replayingInput &&
      this.#inputQueue.pending &&
      [
        "text",
        "preedit",
        "cancel-composition",
        "reconcile",
        "key",
        "pointer",
        "focus",
        "copy",
        "cut",
        "select",
        "select-ranges",
      ].includes(input.type)
    ) {
      this.#dispatchInput(() => {
        this.#applyNow(input);
      });
      return { ...this.#applyNow({ type: "read" }), handled: true };
    }
    return this.#applyNow(input);
  }

  #deferredClipboard(cut: boolean): void {
    const browser: { readonly clipboard?: Partial<Clipboard> } = navigator;
    const clipboard = browser.clipboard;
    if (!clipboard?.write || typeof ClipboardItem === "undefined")
      throw new Error("Deferred editor clipboard writes are unavailable");
    const accepted = this.#applyNow({ type: "read" });
    let copiedAt: EditingPresentation | null = null;
    const content = this.#inputQueue.result(() => {
      const current = this.#applyNow({ type: "read" });
      if (
        current.session !== accepted.session ||
        current.replacementIdentity !== accepted.replacementIdentity
      )
        return null;
      const result = this.#applyNow({ type: "copy" }).result;
      if (result?.type !== "string") throw new Error("Editor copy did not return text");
      copiedAt = current;
      return result.value;
    });
    const data = content.then((value) => {
      // Reject the obsolete OS write without poisoning the replacement
      // document's input queue. No empty successful copy is substituted.
      if (value === null) throw new EditingNavigationCancelled("Clipboard document replaced");
      return new Blob([prepareCopiedText(value)], { type: "text/plain" });
    });
    // The OS write starts inside the clipboard event. Its data is read in input
    // order; observing rejection here also covers a synchronous OS API failure.
    void data.catch(() => {});
    let write: Promise<void>;
    try {
      write = clipboard.write([new ClipboardItem({ "text/plain": data })]);
    } catch (error) {
      // Propagate the original host/operation rejection identity, including nullable or non-Error reasons.
      // oxlint-disable-next-line typescript/prefer-promise-reject-errors
      write = Promise.reject(error);
    }
    let written = false;
    const ready = write.then(() => {
      written = true;
    });
    this.#trackInput(ready);
    this.#dispatchInput(() => {
      if (!written) {
        // The input queue catches this exact pending token to resume its operation.
        // oxlint-disable-next-line typescript/only-throw-error
        throw new EditorInputPending(ready);
      }
      if (!cut || !copiedAt) return;
      const current = this.#applyNow({ type: "read" });
      if (
        current.session === copiedAt.session &&
        current.replacementIdentity === copiedAt.replacementIdentity &&
        current.state.revision === copiedAt.state.revision
      )
        this.#applyNow({ type: "cut" });
    });
  }

  #dispatchInput(action: () => void): boolean {
    const accepted = this.#applyNow({ type: "read" });
    const pointerEpoch = this.#pointerEpoch;
    const result = this.#inputQueue.dispatch(() => {
      const current = this.#applyNow({ type: "read" });
      if (
        current.session !== accepted.session ||
        current.replacementIdentity !== accepted.replacementIdentity
      )
        return;
      this.#replayingInput = true;
      this.#replayingPointerEpoch = pointerEpoch;
      try {
        action();
      } finally {
        this.#replayingInput = false;
      }
    });
    if (result.pending && !this.#watchingInput) {
      this.#watchingInput = true;
      const work = this.#inputQueue.settled().finally(() => {
        this.#watchingInput = false;
      });
      this.#trackInput(work);
    }
    return result.pending;
  }

  #trackInput(work: Promise<void>): void {
    const tracked = work.then(
      () => {},
      (error: unknown) => {
        this.#inputFailures.add(error);
      },
    );
    this.#inputEffects.add(tracked);
    void tracked.then(() => this.#inputEffects.delete(tracked));
  }

  async inputSettled(): Promise<void> {
    while (this.#inputEffects.size) await Promise.all(this.#inputEffects);
    await this.#inputQueue.settled().catch((error: unknown) => {
      this.#inputFailures.add(error);
    });
    if (this.#inputFailures.size === 1) throw this.#inputFailures.values().next().value;
    if (this.#inputFailures.size)
      throw new AggregateError(this.#inputFailures, "DOM editor input failed");
  }

  #applyNow(input: EditingInput): EditingPresentation {
    if (input.type === "pointer" && input.phase === "cancel") this.#clicks.reset();
    if (input.type === "preedit") this.#stopInputDrag();
    if (this.#disposed) throw new Error("DOM editing surface is disposed");
    if (input.type !== "read")
      editingDebug("apply", {
        input: input.type,
        key: input.type === "key" ? input.key : undefined,
        length: this.#view?.document.length,
      });
    const view = this.execute({ session: this.#view?.session, input });
    if (
      !["read", "copy", "hover", "data-tip-link"].includes(input.type) &&
      (input.type !== "key" || view.handled)
    ) {
      this.callbacks.onHoverPosition(null);
      this.#blink.reset();
    }
    if (view.revealRevision !== this.#view?.revealRevision && view.revealRevision)
      this.#revealCaret = true;
    if (
      input.type !== "read" &&
      input.type !== "hover" &&
      !(input.type === "pointer" && input.phase === "move") &&
      (view.changed ||
        view.selectionChanged ||
        input.type === "focus" ||
        input.type === "preedit" ||
        (input.type === "pointer" && input.phase === "up"))
    )
      this.#revealCaret = true;
    if (
      (view.changed || view.selectionChanged) &&
      !["remote", "pointer", "read"].includes(input.type)
    )
      this.#stopInputDrag();
    if (this.#view && view.document !== this.#view.document) {
      this.callbacks.onHoverPosition(null);
    }
    if (input.type !== "read")
      editingDebug("applied", {
        input: input.type,
        key: input.type === "key" ? input.key : undefined,
        length: view.document.length,
        changed: view.changed,
      });
    this.#view = view;
    if (input.type !== "read") this.#render();
    return view;
  }

  #stopInputDrag(): void {
    // Earlier queued typing/navigation must not release a pointer gesture that
    // was accepted later and is still waiting for its own turn in input order.
    if (!this.#replayingInput || this.#replayingPointerEpoch === this.#pointerEpoch)
      this.#stopDrag();
  }

  #beforeinput(event: InputEvent): void {
    editingDebug("beforeinput", {
      type: event.inputType,
      data: event.data,
      trusted: event.isTrusted,
      composing: event.isComposing,
    });
    if (this.#composing || event.isComposing) return;
    // An uncancelable event must finish in the browser before reconciliation;
    // applying it here would also let the browser insert it a second time.
    if (!event.cancelable) return;
    let input: EditingInput | null = null;
    if (event.inputType.startsWith("insert")) {
      const committed = this.#committedComposition;
      if (event.data === committed && committed !== null) {
        event.preventDefault();
        return;
      }
      if (event.inputType === "insertLineBreak" || event.inputType === "insertParagraph")
        input = {
          type: "key",
          key: "Enter",
          modifiers: { shift: false, alt: false, meta: false, ctrl: false },
        };
      else if (event.data !== null) input = { type: "text", text: event.data };
    } else if (event.inputType.startsWith("delete")) {
      input = {
        type: "key",
        key: event.inputType.includes("Forward") ? "Delete" : "Backspace",
        modifiers: {
          shift: false,
          alt: event.inputType.includes("Word"),
          ctrl: false,
          meta: false,
        },
      };
    } else if (event.inputType === "historyUndo" || event.inputType === "historyRedo")
      input = {
        type: "command",
        action: { type: event.inputType === "historyUndo" ? "undo" : "redo" },
      };
    if (input) {
      event.preventDefault();
      this.#apply(input);
    }
  }

  #keydown(event: EditorKeyObservation): void {
    editingDebug("keydown", {
      key: event.key,
      repeat: event.repeat,
      trusted: event.isTrusted,
      defaultPrevented: event.defaultPrevented,
    });
    if (event.defaultPrevented || event.isComposing || this.#composing) return;
    const modifiers = {
      shift: event.shiftKey,
      ctrl: event.ctrlKey,
      meta: event.metaKey,
      alt: event.altKey,
    };
    const shortcut = editorKey(event.key, modifiers, this.#keyboardPlatform);
    // Clipboard remains a browser event so the OS grants access to its data:
    // the chord the session would recognize goes to the browser instead.
    if (editorClipboardChord(event.key, modifiers, this.#keyboardPlatform)) return;
    // A character pressed while earlier input waits (an arrow still finding
    // where the caret goes) is left to the browser, whose text input follows
    // and takes its place in the queue. Claimed here it was lost: its turn as
    // a key types nothing.
    if (this.#inputQueue.pending && editorTypesText(event.key, modifiers, this.#keyboardPlatform))
      return;
    let preparedRevision = -1;
    let cancelled = false;
    const geometry = {
      key: "",
      carets: new Map<string, DOMRect>(),
      hits: new Map<string, number>(),
    };
    const pending = this.#dispatchInput(() => {
      if (cancelled) return;
      const view = this.#currentView();
      const m = shortcut.modifiers;
      if (
        this.inputServices.prepareNavigation &&
        preparedRevision !== view.state.revision &&
        !view.state.composing &&
        ["ArrowLeft", "ArrowRight"].includes(shortcut.key) &&
        !m.meta &&
        !m.ctrl &&
        !m.alt
      ) {
        // The input queue catches this exact pending token to resume its operation.
        // oxlint-disable-next-line typescript/only-throw-error
        throw new EditorInputPending(
          this.inputServices
            .prepareNavigation(view.session, shortcut.key === "ArrowRight", m.shift)
            .then(
              () => {
                preparedRevision = view.state.revision;
              },
              (error: unknown) => {
                if (!(error instanceof EditingNavigationCancelled)) throw error;
                cancelled = true;
              },
            ),
        );
      }
      this.#keydownReady(event, geometry);
    });
    if (pending) {
      event.preventDefault();
      event.stopPropagation();
    }
  }

  #keydownReady(
    event: EditorKeyObservation,
    geometry: { key: string; carets: Map<string, DOMRect>; hits: Map<string, number> },
  ): void {
    const modifiers = {
      shift: event.shiftKey,
      ctrl: event.ctrlKey,
      meta: event.metaKey,
      alt: event.altKey,
    };
    const shortcut = editorKey(event.key, modifiers, this.#keyboardPlatform);
    const view = this.#view;
    const lineDelete =
      (event.metaKey || event.ctrlKey) && event.shiftKey && event.key.toLowerCase() === "k";
    const navigation =
      lineDelete ||
      ["Home", "End", "ArrowUp", "ArrowDown", "PageUp", "PageDown"].includes(shortcut.key) ||
      (event.metaKey && ["ArrowLeft", "ArrowRight", "Backspace", "Delete"].includes(event.key));
    if (navigation) {
      const box = this.#text.getBoundingClientRect();
      const project = this.#projection();
      if (!project) return;
      // Measurements belong to this queued key only. A render, document edit,
      // scroll, resize or change in the presentation plane invalidates them.
      const key = JSON.stringify([
        this.#geometryRevision,
        view?.state.revision,
        this.#viewport.scrollLeft,
        this.#viewport.scrollTop,
        this.#viewport.clientWidth,
        this.#viewport.clientHeight,
        box.left,
        box.top,
        box.width,
        box.height,
        ...[
          { x: 0, y: 0 },
          { x: 1, y: 0 },
          { x: 0, y: 1 },
          { x: 1, y: 1 },
        ].map(project),
      ]);
      if (key !== geometry.key) {
        geometry.key = key;
        geometry.carets.clear();
        geometry.hits.clear();
      }
    }
    const caretAt = (offset: number, association: -1 | 0 | 1 = 0) => {
      const key = `${String(offset)}:${String(association)}`;
      let rect = geometry.carets.get(key);
      if (!rect) geometry.carets.set(key, (rect = this.#caret(offset, association)));
      return rect;
    };
    const hitAt = (x: number, y: number) => {
      const key = `${String(x)}:${String(y)}`;
      let offset = geometry.hits.get(key);
      if (offset === undefined) geometry.hits.set(key, (offset = this.#hit(x, y, true, caretAt)));
      return offset;
    };
    const visual = navigation
      ? view?.selections.map((range, index) => {
          const caret = caretAt(range.focus, range.bidi?.association);
          const x = view.preferredVisualX?.[index] ?? caret.left;
          const y = caret.top + caret.height / 2;
          const box = this.#text.getBoundingClientRect();
          const viewportHeight = this.#viewport.clientHeight;
          const adjacent = (down: boolean) => {
            const line = editorAdjacentLine(view.document, range.focus, down);
            if (!line) return null;
            const row = caretAt(line.probe);
            return Math.max(line.start, Math.min(line.end, hitAt(x, row.top + row.height / 2)));
          };
          // The shared key policy reads only the geometry its command needs.
          // Offscreen hit tests can be expensive; do not compute six unrelated
          // targets for a logical-line or document-edge command.
          const hit = hitAt;
          return {
            ...(lineDelete || (event.altKey && (event.metaKey || event.ctrlKey))
              ? { cursorAbove: adjacent(false), cursorBelow: adjacent(true) }
              : {}),
            x,
            get up() {
              return hit(x, y - caret.height);
            },
            get down() {
              return hit(x, y + caret.height);
            },
            get start() {
              return hit(box.left + 14, y);
            },
            get end() {
              return hit(box.right - 14, y);
            },
            get pageUp() {
              return hit(x, y - viewportHeight);
            },
            get pageDown() {
              return hit(x, y + viewportHeight);
            },
          };
        })
      : undefined;
    const result = this.#apply({
      type: "key",
      key: event.key,
      platform: this.#keyboardPlatform,
      modifiers: {
        shift: event.shiftKey,
        ctrl: event.ctrlKey,
        meta: event.metaKey,
        alt: event.altKey,
      },
      visual,
    });
    if (result.handled) {
      event.preventDefault();
      event.stopPropagation();
    }
  }

  /** The editable peer owns authored accessibility semantics, not its wrapper. */
  get semanticsElement(): HTMLElement {
    return this.#input;
  }

  #range(start: number, end: number): Range {
    const locate = (offset: number) => {
      let low = 0,
        high = this.#runs.length;
      while (low < high) {
        const middle = (low + high) >>> 1;
        if (requiredAt(this.#runs, middle, "Editor text run").end <= offset) low = middle + 1;
        else high = middle;
      }
      const run = this.#runs[low] ?? this.#runs.at(-1);
      if (!run) throw new RangeError("Editor text has no mounted text runs");
      return {
        node: run.node,
        offset: run.folded ? 0 : Math.max(0, Math.min(run.node.length, offset - run.start)),
      };
    };
    const a = locate(start),
      b = locate(end);
    const range = document.createRange();
    range.setStart(a.node, a.offset);
    range.setEnd(b.node, b.offset);
    return range;
  }
  #caret(offset: number, association: -1 | 0 | 1 = 0): DOMRect {
    const projected = this.#projected;
    if (projected && (offset < projected.from || offset > projected.to)) {
      // The insertion point is outside the mounted rows. Geometry for reveal
      // and the hidden input can use its row without laying out the document.
      const box = this.#text.getBoundingClientRect();
      const column = this.#viewportLines.columnAt(this.#view?.state.text ?? "", offset);
      return new DOMRect(
        box.left + projected.insetX + column * this.#characterWidth(),
        box.top + projected.insetY + this.#viewportLines.lineAt(offset) * projected.lineHeight,
        1,
        projected.lineHeight,
      );
    }
    // A glyph's left edge is not its leading edge in an RTL run. Ask the
    // browser for the insertion point, including combining/ligature shaping.
    const rectangles = this.#range(offset, offset).getClientRects();
    // At a bidi boundary Chromium returns the preceding and following
    // insertion points separately. Their union is not a caret rectangle.
    const rect = rectangles.item(association > 0 ? rectangles.length - 1 : 0);
    if (rect?.height) return new DOMRect(rect.left, rect.top, 1, rect.height);
    const prior = this.#range(Math.max(0, offset - 1), offset).getBoundingClientRect();
    if (prior.height) return new DOMRect(prior.right, prior.top, 1, prior.height);
    const box = this.#text.getBoundingClientRect();
    return new DOMRect(box.left + 14, box.top + 12, 1, 19.5);
  }
  #hit(
    x: number,
    y: number,
    prepare = false,
    caret: (offset: number, association?: -1 | 0 | 1) => DOMRect = (offset, association) =>
      this.#caret(offset, association),
  ): number {
    this.#atomicHit = false;
    const projected = this.#projected;
    if (projected) {
      const box = this.#text.getBoundingClientRect();
      const line = Math.floor((y - box.top - projected.insetY) / projected.lineHeight);
      if (line < projected.first || line >= projected.last) {
        const column = (x - box.left - projected.insetX) / this.#characterWidth();
        return this.#viewportLines.offsetAtColumn(this.#view?.state.text ?? "", line, column);
      }
    }
    const root = this.#text.getRootNode();
    const position = document.caretPositionFromPoint(x, y, {
      shadowRoots: root instanceof ShadowRoot ? [root] : [],
    });
    if (position) {
      const run = this.#runs.find((run) => run.node === position.offsetNode);
      if (run) {
        this.#atomicHit = !!run.folded;
        return run.folded ? run.start : Math.min(run.end, run.start + position.offset);
      }
      const element =
        position.offsetNode instanceof Element
          ? position.offsetNode
          : position.offsetNode.parentElement;
      const hint = element?.closest<HTMLElement>("[data-editor-offset]");
      if (hint) {
        this.#atomicHit = true;
        return Number(hint.dataset.editorOffset);
      }
    }
    // Browser point hit-testing only sees the viewport. Keyboard navigation
    // also asks about offscreen rows and the ends of horizontally scrolled
    // lines, so resolve those points from the shaped DOM ranges themselves.
    const value = this.#view?.state.text ?? "";
    const lowerBound = (before: (rect: DOMRect) => boolean) => {
      let low = 0,
        high = value.length;
      while (low < high) {
        const middle = (low + high) >>> 1;
        if (before(caret(middle))) low = middle + 1;
        else high = middle;
      }
      return low;
    };
    const row = caret(lowerBound((rect) => rect.bottom < y));
    const middleY = row.top + row.height / 2;
    const start = lowerBound((rect) => rect.bottom < middleY);
    if (prepare && this.inputServices.preparePointer && !this.#view?.state.composing)
      return this.#directionalHit(start, x, middleY, caret).offset;
    const end = lowerBound((rect) => rect.top <= middleY);
    let nearest = start,
      distance = Infinity;
    const boundaries = new Intl.Segmenter(undefined, {
      granularity: "grapheme",
    }).segment(value.slice(start, end));
    for (const { index } of boundaries) {
      const offset = start + index;
      const rect = caret(offset);
      const delta = Math.abs(rect.left - x);
      if (delta < distance) {
        nearest = offset;
        distance = delta;
      }
    }
    const last = caret(end);
    if (last.top <= middleY && Math.abs(last.left - x) < distance) nearest = end;
    return nearest;
  }

  #pointerHit(x: number, y: number) {
    const offset = this.#hit(x, y, true);
    const view = this.#currentView();
    if (!this.inputServices.preparePointer || view.state.composing || this.#atomicHit)
      return { offset, bidi: undefined };
    return this.#directionalHit(offset, x, y);
  }

  #directionalHit(
    offset: number,
    x: number,
    y: number,
    caret: (offset: number, association?: -1 | 0 | 1) => DOMRect = (offset, association) =>
      this.#caret(offset, association),
  ) {
    const view = this.#currentView();
    const cached = this.#pointerRuns.find(
      (entry) =>
        entry.document === view.document &&
        (entry.offset === offset ||
          entry.runs.some((run) => run.from <= offset && offset <= run.to)),
    );
    if (!cached) {
      const preparePointer = this.inputServices.preparePointer?.bind(this.inputServices);
      if (!preparePointer) throw new TypeError("Code editor pointer preparation is unavailable");
      // The input queue catches this exact pending token to resume its operation.
      // oxlint-disable-next-line typescript/only-throw-error
      throw new EditorInputPending(
        preparePointer(view.session, offset).then(
          (runs) => {
            this.#pointerRuns = this.#pointerRuns.filter(
              (entry) => entry.document === view.document,
            );
            this.#pointerRuns.push({ document: view.document, offset, runs });
            // Retain every target of one multi-caret input across queue retries.
            const limit = Math.max(32, view.selections.length * 4);
            if (this.#pointerRuns.length > limit)
              this.#pointerRuns.splice(0, this.#pointerRuns.length - limit);
          },
          (error: unknown) => {
            if (!(error instanceof EditingNavigationCancelled)) throw error;
            this.#pointerRuns = [];
          },
        ),
      );
    }
    if (this.#pointerSegments?.document !== view.document)
      this.#pointerSegments = {
        document: view.document,
        segments: this.#pointerSegmenter.segment(view.document),
      };
    return editorPointerHit(cached.runs, x, y, caret, (at) => {
      if (at === view.document.length) return [at];
      const segments = this.#pointerSegments;
      if (!segments) throw new TypeError("Code editor pointer segments were released");
      const segment = segments.segments.containing(at);
      return segment ? [segment.index, segment.index + segment.segment.length] : [at];
    });
  }
  #projection(): ((point: { x: number; y: number }) => { x: number; y: number }) | null {
    const planePoints = this.#planePoints.map(({ x, y }) => ({
      x: x ? Math.min(64, this.#viewport.clientWidth) : 0,
      y: y ? Math.min(64, this.#viewport.clientHeight) : 0,
    }));
    // Sample the viewport plane rather than inferring scale from its bounding
    // box: opening windows also have a perspective rotation. Keep the probes
    // in the visible scrollport so they never enlarge the document extent.
    this.#planeProbes.forEach((probe, i) => {
      const point = requiredAt(planePoints, i, "Editor plane point");
      probe.style.left = `${String(this.#viewport.scrollLeft + point.x)}px`;
      probe.style.top = `${String(this.#viewport.scrollTop + point.y)}px`;
    });
    const screenPoints = this.#planeProbes.map((probe) => {
      const rect = probe.getBoundingClientRect();
      return { x: rect.left, y: rect.top };
    });
    // A window can retain layout dimensions while its presentation transform
    // briefly collapses the plane. There is no inverse until it opens further.
    try {
      const projection = projectiveCoordinates(screenPoints, planePoints);
      this.#projectionRetries = 0;
      return projection;
    } catch (error) {
      if (!(error instanceof Error) || error.message !== "Editor presentation plane is singular")
        throw error;
      if (this.#projectionRetries++ < 60)
        requestAnimationFrame(() => {
          this.#render();
        });
      return null;
    }
  }
  #columnMeasure: CanvasRenderingContext2D | null = null;
  #characterWidth(): number {
    const context = (this.#columnMeasure ??= document.createElement("canvas").getContext("2d"));
    if (!context) throw new Error("Editor column measurement requires a canvas text context");
    const style = getComputedStyle(this.#text);
    context.font = `${style.fontSize} ${style.fontFamily}`;
    return context.measureText("0").width;
  }
  #extraColumns(offset: number, x: number, y: number): number {
    const value = this.#view?.state.text ?? "";
    if (offset < value.length && value[offset] !== "\r" && value[offset] !== "\n") return 0;
    const project = this.#projection();
    if (!project) return 0;
    const caret = this.#caret(offset);
    const distance = project({ x, y }).x - project({ x: caret.left, y: caret.top }).x;
    if (distance <= 0) return 0;
    const context = (this.#columnMeasure ??= document.createElement("canvas").getContext("2d"));
    if (!context) throw new Error("Editor column measurement requires a canvas text context");
    const style = getComputedStyle(this.#text);
    context.font = `${style.fontSize} ${style.fontFamily}`;
    return Math.max(0, Math.round(distance / context.measureText("0").width));
  }
  #format(element: HTMLElement, format: TextRangeFormat): void {
    if (format.opacity !== undefined) element.style.opacity = String(format.opacity);
    if (format.foreground) element.style.color = cssColor(format.foreground);
    if (format.background) element.style.background = cssColor(format.background);
    if (format.weight) element.style.fontWeight = String(format.weight);
    if (format.fontStyle || format.italic !== undefined)
      element.style.fontStyle = format.fontStyle ?? (format.italic ? "italic" : "normal");
    if (format.underline) element.style.textDecoration = "underline";
    if (format.strike) element.style.textDecoration += " line-through";
  }

  #render(): void {
    if (this.#disposed || this.#rendering || !this.host.isConnected) return;
    this.#geometryRevision++;
    this.#rendering = true;
    const debug = localStorage.getItem("yore.editor.renderDebug") === "1";
    const started = debug ? performance.now() : 0;
    let readAt = 0,
      mountedAt = 0,
      chromeAt = 0,
      inputAt = 0;
    try {
      const view = this.#apply({ type: "read" });
      if (debug) readAt = performance.now();
      this.#blink.enable(
        this.#focused && this.#windowActive && !view.state.composing && !prefersReducedMotion(),
      );
      const lineCount = this.#viewportLines.lineCount(view.state.text);
      const gutter = codeEditorGutterWidth({
        lineCount,
        lineNumbers: this.#state.lineNumbers,
        diagnostics: view.diagnostics.length > 0,
        folding: this.#state.foldRanges !== null,
        breakpoints: this.#state.breakpoints !== null,
        testMarks: this.#state.testMarks !== null,
        codeActions: this.#state.codeActions !== null,
      });
      this.#gutter.style.display = gutter ? "block" : "none";
      this.#gutter.style.width = `${String(gutter)}px`;
      this.#gutter.style.height = `${String(this.#viewport.clientHeight)}px`;
      // Compact command lines use 2px above and below each line.
      // Keep the content padding in step or even an empty prompt scrolls.
      const inset = codeEditorInsets(this.#state.transparentBackground, this.#state.commandLine);
      this.#text.style.paddingTop = `${String(inset.y)}px`;
      this.#text.style.paddingBottom = `${String(inset.y)}px`;
      this.#text.style.paddingLeft = `${String(inset.x + gutter)}px`;
      const lineHeight = Number.parseFloat(getComputedStyle(this.#text).lineHeight);
      const visible =
        !this.#state.wrap && !view.hiddenFolds.length && !view.inlayHints.length
          ? this.#viewportLines.range(
              view.state.text,
              this.#viewport.scrollTop,
              this.#viewport.clientHeight,
              lineHeight,
            )
          : null;
      this.#projected = visible
        ? {
            ...visible,
            lineHeight,
            insetX: inset.x + gutter,
            insetY: inset.y,
          }
        : null;
      let syntax = view.syntax;
      if (visible) {
        let low = 0,
          high = syntax.length;
        while (low < high) {
          const middle = (low + high) >>> 1;
          if (requiredAt(syntax, middle, "Editor syntax range").end <= visible.from)
            low = middle + 1;
          else high = middle;
        }
        const clipped = [];
        for (let i = low; i < syntax.length; i++) {
          const range = requiredAt(syntax, i, "Editor syntax range");
          if (range.start >= visible.to) break;
          clipped.push({
            ...range,
            start: Math.max(visible.from, range.start),
            end: Math.min(visible.to, range.end),
          });
        }
        syntax = clipped;
      }
      const key = JSON.stringify([
        syntax,
        visible,
        view.inlayHints,
        view.hiddenFolds,
        this.#state.wrap,
        this.#state.placeholder,
      ]);
      if (key !== this.#key || view.state.text !== this.#projectedDocument) {
        this.#key = key;
        this.#projectedDocument = view.state.text;
        this.#runs = [];
        this.#text.replaceChildren();
        this.#text.style.whiteSpace = this.#state.wrap ? "break-spaces" : "pre";
        this.#text.style.overflowWrap = this.#state.wrap ? "anywhere" : "normal";
        this.#text.style.wordBreak = this.#state.wrap ? "break-word" : "normal";
        this.#text.style.width =
          this.#state.wrap || (this.#state.commandLine && !view.state.text)
            ? "100%"
            : "max-content";
        const from = visible?.from ?? 0;
        const to = visible?.to ?? view.state.text.length;
        if (visible && visible.first) {
          const spacer = document.createElement("div");
          spacer.style.height = `${String(visible.first * lineHeight)}px`;
          this.#text.append(spacer);
        }
        const boundaries = new Set([from, to]);
        for (const range of syntax) {
          boundaries.add(range.start);
          boundaries.add(range.end);
        }
        for (const hint of view.inlayHints)
          if (hint.offset >= from && hint.offset <= to) boundaries.add(hint.offset);
        for (const fold of view.hiddenFolds) {
          if (fold.from > from && fold.from < to) boundaries.add(fold.from);
          if (fold.to > from && fold.to < to) boundaries.add(fold.to);
        }
        const points = [...boundaries].sort((a, b) => a - b);
        const hints = new Map<number, (typeof view.inlayHints)[number][]>();
        for (const hint of view.inlayHints) {
          if (hint.offset < from || hint.offset > to) continue;
          const list = hints.get(hint.offset) ?? [];
          list.push(hint);
          hints.set(hint.offset, list);
        }
        let syntaxIndex = 0;
        for (let i = 0; i < points.length; i++) {
          const start = requiredAt(points, i, "Editor text boundary"),
            end = points[i + 1] ?? start;
          const fold = view.hiddenFolds.find((fold) => start >= fold.from && start < fold.to);
          if (fold) {
            if (start === fold.from) {
              const placeholder = document.createElement("span");
              const node = document.createTextNode("…");
              placeholder.append(node);
              placeholder.setAttribute("role", "button");
              placeholder.setAttribute("aria-label", "Expand folded text");
              placeholder.addEventListener("pointerdown", (event) => {
                event.preventDefault();
                event.stopPropagation();
                this.#apply({ type: "fold", from: fold.from });
              });
              this.#text.append(placeholder);
              this.#runs.push({
                node,
                start: fold.from,
                end: fold.to,
                folded: true,
              });
            }
            continue;
          }
          for (const hint of hints.get(start) ?? []) {
            const label = document.createElement("span");
            label.dataset.editorOffset = String(start);
            label.textContent = hint.label;
            if (hint.insert !== undefined)
              label.addEventListener("dblclick", (event) => {
                event.preventDefault();
                event.stopPropagation();
                this.#apply({ type: "accept-inlay", document: view.document, hint });
                this.#input.focus({ preventScroll: true });
              });
            Object.assign(label.style, {
              opacity: String(CODE_EDITOR_MARK_LOOK.inlayOpacity),
              background: cssColor(CODE_EDITOR_MARK_LOOK.inlayBackground),
              padding: "0 3px",
            });
            this.#text.append(label);
          }
          if (end > start) {
            // The shared session resolves overlays into ordered, disjoint
            // ranges. Advance once rather than rescanning them for each span.
            while (
              syntaxIndex < syntax.length &&
              requiredAt(syntax, syntaxIndex, "Editor syntax range").end <= start
            )
              syntaxIndex++;
            const range = itemAt(syntax, syntaxIndex);
            for (let part = start; part < end; ) {
              let next = Math.min(end, part + 4_096);
              if (next < end && /[\uDC00-\uDFFF]/.test(view.state.text.charAt(next))) next++;
              if (
                next < end &&
                view.state.text.charAt(next - 1) === "\r" &&
                view.state.text.charAt(next) === "\n"
              )
                next++;
              const span = document.createElement("span");
              if (range && range.start <= start && range.end >= end)
                this.#format(span, range.format);
              // CSS can collapse a lone CR in a Text node. Project it as one LF
              // so each indexed visual row has the same height and source offset.
              const node = document.createTextNode(
                view.state.text
                  .slice(part, next)
                  .replace(/\r/g, (_, index: number) =>
                    view.state.text.charAt(part + index + 1) === "\n" ? "\r" : "\n",
                  ),
              );
              span.append(node);
              this.#text.append(span);
              this.#runs.push({ node, start: part, end: next });
              part = next;
            }
          }
        }
        const sentinel = document.createTextNode("\u200b");
        this.#text.append(sentinel);
        this.#runs.push({
          node: sentinel,
          start: to,
          end: to,
        });
        if (visible && visible.last < visible.total) {
          const spacer = document.createElement("div");
          spacer.style.height = `${String((visible.total - visible.last) * lineHeight)}px`;
          this.#text.append(spacer);
        }
        if (!view.state.text && this.#state.placeholder) {
          const placeholder = document.createElement("span");
          placeholder.textContent = this.#state.placeholder;
          placeholder.style.opacity = "0.5";
          if (this.#state.commandLine) {
            placeholder.style.display = "inline-block";
            placeholder.style.overflow = "hidden";
            placeholder.style.textOverflow = "ellipsis";
            placeholder.style.maxWidth = "100%";
            placeholder.style.verticalAlign = "top";
          }
          this.#text.append(placeholder);
        }
      }
      if (debug) mountedAt = performance.now();
      this.#marks.replaceChildren();
      this.#carets.replaceChildren();
      this.#gutterMarks.replaceChildren();
      this.#caretMarks.length = 0;
      this.#gutterControls.replaceChildren();
      // Hidden/unmounted surfaces have no presentation plane yet. ResizeObserver
      // will project their retained state when they become visible.
      if (!this.#viewport.offsetWidth || !this.#viewport.offsetHeight) return;
      // Keep the inset outline inside the text area: the gutter's solid
      // divider and both scrollbar gutters remain outside the focus frame.
      this.#ring.style.left = `${String(this.#viewport.clientLeft + gutter)}px`;
      this.#ring.style.width = `${String(Math.max(0, this.#viewport.clientWidth - gutter))}px`;
      this.#ring.style.height = `${String(this.#viewport.clientHeight)}px`;
      const toLocal = this.#projection();
      if (!toLocal) return;
      const local = (rect: DOMRect) => {
        const corners = [
          toLocal({ x: rect.left, y: rect.top }),
          toLocal({ x: rect.right, y: rect.top }),
          toLocal({ x: rect.left, y: rect.bottom }),
          toLocal({ x: rect.right, y: rect.bottom }),
        ];
        const left = Math.min(...corners.map((p) => p.x));
        const top = Math.min(...corners.map((p) => p.y));
        return new DOMRect(
          left,
          top,
          Math.max(...corners.map((p) => p.x)) - left,
          Math.max(...corners.map((p) => p.y)) - top,
        );
      };
      const caretAt = (offset: number, association?: -1 | 0 | 1) =>
        local(this.#caret(offset, association));
      const box = new DOMRect(0, 0, this.#viewport.clientWidth, this.#viewport.clientHeight);
      const execution = view.executionReveal;
      if (execution && execution.revision !== this.#executionRevealRevision) {
        this.#executionRevealRevision = execution.revision;
        this.#revealCaret = false;
        const caret = caretAt(execution.offset);
        this.#viewport.scrollTop += caret.top + caret.height / 2 - box.height / 2;
        // Execution targets are logical line starts; include the gutter too.
        this.#viewport.scrollLeft = 0;
      } else if (this.#revealCaret) {
        this.#revealCaret = false;
        const caret = caretAt(
          view.revealOffset ?? view.state.selection.focus,
          view.revealOffset == null ? view.state.selection.bidi?.association : undefined,
        );
        const top = 8,
          bottom = this.#viewport.clientHeight - 8;
        const left = gutter + 8,
          right = this.#viewport.clientWidth - 8;
        if (caret.top < top) this.#viewport.scrollTop += caret.top - top;
        else if (caret.bottom > bottom) this.#viewport.scrollTop += caret.bottom - bottom;
        if (caret.left < left) this.#viewport.scrollLeft += caret.left - left;
        else if (caret.right > right) this.#viewport.scrollLeft += caret.right - right;
      }
      const mark = (rect: DOMRect, color: string, caret = false, blink = false) => {
        const element = document.createElement("div");
        Object.assign(element.style, {
          position: "absolute",
          left: `${String(rect.left - box.left + this.#viewport.scrollLeft)}px`,
          top: `${String(rect.top - box.top + this.#viewport.scrollTop)}px`,
          width: `${String(caret ? 1 : rect.width)}px`,
          height: `${String(rect.height)}px`,
          background: color,
        });
        if (blink) {
          element.style.visibility = this.#blink.visible ? "visible" : "hidden";
          this.#caretMarks.push(element);
        }
        (blink ? this.#carets : this.#marks).append(element);
        return element;
      };
      for (const line of this.#state.transparentBackground ? [] : view.activeLines) {
        const first = caretAt(line.from),
          last = caretAt(line.to);
        mark(
          new DOMRect(
            0,
            first.top - (lineHeight - first.height) / 2,
            this.#viewport.clientWidth,
            last.bottom - first.top + lineHeight - (first.height + last.height) / 2,
          ),
          "rgb(var(--c-accent) / .05)",
        );
      }
      if (this.#focused)
        for (const bracket of view.brackets) {
          for (const rect of this.#range(bracket.offset, bracket.offset + 1).getClientRects()) {
            const bounds = local(rect);
            mark(
              new DOMRect(bounds.left, bounds.bottom - 2, bounds.width, 2),
              bracket.matched ? "rgb(var(--c-accent))" : "rgb(var(--c-danger))",
            );
          }
        }
      for (const offset of view.bookmarks) {
        const row = caretAt(offset);
        mark(
          new DOMRect(box.left + gutter, row.top, this.#viewport.clientWidth - gutter, row.height),
          cssColor(CODE_EDITOR_MARK_LOOK.bookmark),
        );
      }
      if (view.search.open)
        for (const match of view.search.matches)
          for (const rect of this.#range(match.from, match.to).getClientRects())
            mark(local(rect), cssColor(CODE_EDITOR_MARK_LOOK.search));
      const gutterRows: { line: number; offset: number; lineText: string; row: DOMRect }[] = [];
      let lineOffset = visible?.from ?? 0,
        lineNumber = visible?.logicalFirst ?? 1,
        previousTop = -Infinity;
      for (const lineText of view.state.text.slice(visible?.from ?? 0, visible?.to).split("\n")) {
        const offset = lineOffset,
          line = lineNumber++;
        lineOffset += lineText.length + 1;
        if (
          visible &&
          offset === visible.from &&
          offset > 0 &&
          view.state.text[offset - 1] !== "\n"
        )
          continue;
        if (view.hiddenFolds.some((fold) => offset > fold.from && offset < fold.to)) continue;
        const caret = caretAt(offset);
        // A collapsed DOM range at the start of a blank line may resolve to
        // the preceding newline. Keep gutter rows on distinct visual lines.
        const top = Math.max(caret.top, previousTop + lineHeight);
        previousTop = top;
        gutterRows.push({
          line,
          offset,
          lineText,
          row: new DOMRect(caret.left, top, 1, caret.height),
        });
      }
      if (this.#state.lineNumbers) {
        for (const { line, row } of gutterRows) {
          const number = document.createElement("div");
          number.textContent = String(line);
          Object.assign(number.style, {
            position: "absolute",
            left: view.diagnostics.length ? "16px" : "0",
            width: `${String(codeEditorLineNumberWidth(lineCount))}px`,
            boxSizing: "border-box",
            paddingRight: `${String(EDITOR.lineNumberInsetRight)}px`,
            textAlign: "right",
            opacity: String(EDITOR.lineNumberOpacity),
            top: `${String(row.top - box.top)}px`,
          });
          this.#gutterMarks.append(number);
        }
      }
      for (const { line, offset, lineText, row } of gutterRows) {
        const nextOffset = offset + lineText.length + 1;
        const markers = view.lineMarkers.filter(
          (marker) => marker.from >= offset && marker.from < nextOffset,
        );
        const diagnostics = view.diagnostics.filter(
          (item) => item.from >= offset && item.from < nextOffset,
        );
        if (
          !markers.length &&
          !diagnostics.length &&
          this.#state.breakpoints === null &&
          this.#state.testMarks === null &&
          this.#state.codeActions === null
        )
          continue;
        if (diagnostics.length) {
          const severity = diagnostics.some((item) => item.severity === "error")
            ? "danger"
            : diagnostics.some((item) => item.severity === "warning")
              ? "warning"
              : "accent";
          const marker = document.createElement("span");
          marker.dataset.editorDiagnostic = String(
            requiredAt(diagnostics, 0, "Editor diagnostic").from,
          );
          marker.textContent = "●";
          marker.setAttribute(
            "aria-label",
            diagnostics.map((item) => `${item.severity}: ${item.message}`).join("\n"),
          );
          Object.assign(marker.style, {
            position: "absolute",
            left: "0",
            width: "16px",
            textAlign: "center",
            top: `${String(row.top)}px`,
            color: `rgb(var(--c-${severity}))`,
          });
          this.#gutterMarks.append(marker);
        }
        const execution = markers.some((marker) => marker.kind === "execution");
        if (execution || markers.some((marker) => marker.kind === "separator")) {
          const last = execution ? caretAt(offset + lineText.length) : row;
          const decoration = document.createElement("div");
          Object.assign(decoration.style, {
            position: "absolute",
            left: `${String(gutter + 14)}px`,
            right: "0",
            top: `${String(row.top - (execution ? (lineHeight - row.height) / 2 : 0) - box.top + this.#viewport.scrollTop)}px`,
            height: execution
              ? `${String(last.bottom - row.top + lineHeight - (row.height + last.height) / 2)}px`
              : "1px",
            background: execution ? "rgb(var(--c-accent) / .15)" : "rgb(var(--c-accent) / .4)",
          });
          this.#marks.append(decoration);
        }
        const button = (
          kind: "breakpoint" | "action" | "test",
          left: number,
          label: string,
          glyph: string | HTMLElement,
        ) => {
          const control = document.createElement("button");
          control.type = "button";
          control.setAttribute("aria-label", `${label} on line ${String(line)}`);
          if (typeof glyph === "string") control.textContent = glyph;
          else {
            control.style.display = "grid";
            control.style.placeItems = "center";
            control.append(glyph);
          }
          control.disabled = view.state.composing !== null;
          Object.assign(control.style, {
            position: "absolute",
            left: `${String(left)}px`,
            top: `${String(row.top - box.top)}px`,
            width: "16px",
            height: `${String(row.height)}px`,
            border: "0",
            padding: "0",
            background: "transparent",
            color: "inherit",
            pointerEvents: "auto",
          });
          control.addEventListener("pointerdown", (event) => {
            event.preventDefault();
            event.stopPropagation();
          });
          control.addEventListener("click", (event) => {
            event.stopPropagation();
            const { left, top, right, bottom } = control.getBoundingClientRect();
            this.#apply({
              type: "gutter",
              kind,
              offset,
              bounds: { left, top, right, bottom },
            });
          });
          this.#gutterControls.append(control);
        };
        const right = gutter - (this.#state.foldRanges !== null ? EDITOR.foldGutterWidth : 0);
        if (this.#state.breakpoints !== null) {
          const marked = markers.some((marker) => marker.kind === "breakpoint");
          button(
            "breakpoint",
            right -
              (this.#state.codeActions !== null ? 16 : 0) -
              (this.#state.testMarks !== null ? 16 : 0) -
              16,
            marked ? "Remove breakpoint" : "Add breakpoint",
            execution ? "→" : marked ? "●" : "",
          );
        }
        const testMark = this.#state.testMarks?.find((mark) => mark.line === line);
        if (testMark) {
          const icon = document.createElement("span");
          const mask = `url("${String(iconAsset("play"))}") center / contain no-repeat`;
          Object.assign(icon.style, {
            display: "block",
            width: "12px",
            height: "12px",
            backgroundColor: cssColor(CODE_EDITOR_TEST_MARK_COLORS[testMark.status]),
            mask,
            WebkitMask: mask,
          });
          button(
            "test",
            right - (this.#state.codeActions !== null ? 16 : 0) - 16,
            "Run test",
            icon,
          );
        }
        if (markers.some((marker) => marker.kind === "action"))
          button("action", right - 16, "Code actions", "✦");
      }
      for (const fold of view.folds) {
        if (view.hiddenFolds.some((outer) => fold.from > outer.from && fold.from < outer.to))
          continue;
        const row = caretAt(fold.from);
        const button = document.createElement("button");
        button.type = "button";
        const icon = document.createElement("span");
        const mask = `url("${String(iconAsset(fold.collapsed ? "chevron-right" : "chevron-down"))}") center / contain no-repeat`;
        Object.assign(icon.style, {
          display: "block",
          width: "12px",
          height: "12px",
          backgroundColor: "currentColor",
          mask,
          WebkitMask: mask,
        });
        button.append(icon);
        button.disabled = view.state.composing !== null;
        button.setAttribute("aria-label", fold.collapsed ? "Expand folded text" : "Fold text");
        Object.assign(button.style, {
          position: "absolute",
          display: "grid",
          placeItems: "center",
          left: `${String(gutter - EDITOR.foldGutterWidth)}px`,
          top: `${String(row.top - box.top)}px`,
          width: "14px",
          height: `${String(row.height)}px`,
          padding: "0",
          border: "0",
          background: "transparent",
          color: "inherit",
          pointerEvents: "auto",
        });
        button.addEventListener("pointerdown", (event) => {
          event.preventDefault();
          event.stopPropagation();
        });
        button.addEventListener("click", (event) => {
          event.stopPropagation();
          this.#apply({ type: "fold", from: fold.from });
          this.#input.focus({ preventScroll: true });
        });
        this.#gutterControls.append(button);
      }
      const selectionRects = (anchor: number, focus: number) =>
        editorSelectionRects(
          visible ? view.state.text.slice(visible.from, visible.to) : view.state.text,
          visible ? Math.max(visible.from, Math.min(visible.to, anchor)) - visible.from : anchor,
          visible ? Math.max(visible.from, Math.min(visible.to, focus)) - visible.from : focus,
          Array.from(
            this.#range(
              visible
                ? Math.max(visible.from, Math.min(visible.to, Math.min(anchor, focus)))
                : Math.min(anchor, focus),
              visible
                ? Math.max(visible.from, Math.min(visible.to, Math.max(anchor, focus)))
                : Math.max(anchor, focus),
            ).getClientRects(),
            local,
          ),
          (at) => caretAt(at + (visible?.from ?? 0)),
          box.right,
          (at) =>
            view.hiddenFolds.some(
              (fold) =>
                at + (visible?.from ?? 0) > fold.from && at + (visible?.from ?? 0) < fold.to,
            ),
          lineHeight,
        );
      for (const peer of view.remoteSelections) {
        const color = cssColor(peer.color);
        for (const rect of selectionRects(peer.anchor, peer.focus))
          mark(
            new DOMRect(rect.left, rect.top, rect.width, rect.height),
            `color-mix(in srgb, ${color} 20%, transparent)`,
          );
        const caret = caretAt(peer.focus);
        mark(caret, color, true);
        const label = document.createElement("span");
        label.textContent = peer.name;
        Object.assign(label.style, {
          position: "absolute",
          color,
          left: `${String(caret.left - box.left + this.#viewport.scrollLeft + 2)}px`,
          top: `${String(Math.max(0, caret.top - box.top + this.#viewport.scrollTop - 14))}px`,
          fontSize: "11px",
        });
        this.#marks.append(label);
      }
      if (view.state.composing)
        for (const rect of this.#range(
          view.state.composing.start,
          view.state.composing.end,
        ).getClientRects())
          mark(
            new DOMRect(local(rect).left, local(rect).bottom - 1, local(rect).width, 1),
            "rgb(var(--c-fg))",
          );
      const selections = view.state.composing ? [view.state.selection] : view.selections;
      for (const selection of selections) {
        const start = Math.min(selection.anchor, selection.focus),
          end = Math.max(selection.anchor, selection.focus);
        if (end > start)
          for (const rect of selectionRects(start, end))
            mark(
              new DOMRect(rect.left, rect.top, rect.width, rect.height),
              cssColor(CODE_EDITOR_MARK_LOOK.selection),
            );
        if (this.#focused && this.#windowActive) {
          const style = textCaretStyle();
          const context = document.createElement("canvas").getContext("2d");
          if (!context) throw new Error("Code caret measurement requires a 2D context");
          const character = textCaretCharacter(view.state.text, selection.focus);
          const range = this.#runs.length ? this.#range(selection.focus, selection.focus) : null;
          const type = getComputedStyle(range?.startContainer.parentElement ?? this.#text);
          context.font = `${type.fontStyle} ${type.fontWeight} ${type.fontSize} ${type.fontFamily}`;
          const cellWidth = context.measureText(character).width;
          const rect = textCaretRect(
            caretAt(selection.focus, selection.bidi?.association),
            style,
            cellWidth,
            parseFloat(type.fontSize),
          );
          const element = mark(
            new DOMRect(rect.left, rect.top, rect.width, rect.height),
            "rgb(var(--c-fg))",
            false,
            true,
          );
          caretDebug("dom", {
            offset: selection.focus,
            character,
            cellWidth,
            rect,
            font: context.font,
          });
          if (style === "block") {
            element.textContent = character;
            Object.assign(element.style, {
              color: this.#state.transparentBackground ? "var(--bg-window)" : "var(--bg-input)",
              fontFamily: type.fontFamily,
              fontSize: type.fontSize,
              fontStyle: type.fontStyle,
              fontWeight: type.fontWeight,
              lineHeight: `${String(rect.height)}px`,
              whiteSpace: "pre",
              overflow: "hidden",
            });
          }
        }
      }
      const caret = caretAt(view.state.selection.focus, view.state.selection.bidi?.association);
      Object.assign(this.#input.style, {
        left: `${String(caret.left - box.left + this.#viewport.scrollLeft)}px`,
        top: `${String(caret.top - box.top + this.#viewport.scrollTop)}px`,
      });
      this.#input.readOnly = this.#state.readOnly;
      const bounds = (rect: { left: number; top: number; right: number; bottom: number }) => ({
        left: rect.left,
        top: rect.top,
        right: rect.right,
        bottom: rect.bottom,
      });
      let space = this.#viewport.getBoundingClientRect();
      if (this.#state.commandLine) {
        for (let pane = this.host.parentElement; pane; pane = pane.parentElement) {
          const overflow = getComputedStyle(pane).overflowY;
          if (overflow !== "visible") {
            space = pane.getBoundingClientRect();
            break;
          }
        }
      }
      this.callbacks.onChrome({
        session: view.session,
        search: {
          open: view.search.open,
          focusRevision: view.search.focusRevision,
          query: view.search.query,
          matchCount: view.search.matches.length,
          error: view.search.error,
          pending: view.search.pending,
        },
        goToLine: view.goToLine,
        completion: view.completion,
        signatureHelp: view.signatureHelp,
        dataTip: view.dataTip,
        focused: this.#focused,
        space: bounds(space),
        caret: bounds(
          this.#caret(view.state.selection.focus, view.state.selection.bidi?.association),
        ),
        signature: view.signatureHelp ? bounds(this.#caret(view.signatureHelp.offset)) : null,
        tip: view.dataTip ? bounds(this.#caret(view.dataTip.offset)) : null,
      });
      if (debug) chromeAt = performance.now();
      if (!this.#composing) {
        const selection = requiredAt(
          view.selections,
          view.primarySelection,
          "Primary editor selection",
        );
        const inputWindow = textareaWindow(
          view.document,
          selection.focus,
          view.document === this.#inputDocument ? this.#inputWindow : null,
          selection.anchor,
        );
        const currentInputWindow = (): TextareaWindow | null => this.#inputWindow;
        const previousWindow = currentInputWindow();
        if (
          view.document !== this.#inputDocument ||
          !previousWindow ||
          inputWindow.from !== previousWindow.from ||
          inputWindow.to !== previousWindow.to
        ) {
          this.#input.value = inputWindow.text;
          this.#inputDocument = view.document;
          this.#inputWindow = inputWindow;
        }
        this.#inputSelection = { anchor: selection.anchor, focus: selection.focus };
        const normalized = (offset: number) =>
          inputWindow.text
            .slice(
              0,
              Math.max(0, Math.min(inputWindow.to - inputWindow.from, offset - inputWindow.from)),
            )
            .replace(/\r\n/g, "\n").length;
        this.#input.setSelectionRange(
          normalized(Math.min(selection.anchor, selection.focus)),
          normalized(Math.max(selection.anchor, selection.focus)),
          selection.anchor > selection.focus ? "backward" : "forward",
        );
      }
      if (debug) inputAt = performance.now();
    } finally {
      if (debug)
        console.debug(
          "[editor-render]",
          JSON.stringify({
            documentChars: this.#view?.document.length ?? 0,
            mountedChars: this.#projected
              ? this.#projected.to - this.#projected.from
              : (this.#view?.document.length ?? 0),
            runs: this.#runs.length,
            readMs: readAt ? Math.round(readAt - started) : 0,
            mountMs: mountedAt ? Math.round(mountedAt - readAt) : 0,
            geometryMs: chromeAt ? Math.round(chromeAt - mountedAt) : 0,
            inputMs: inputAt ? Math.round(inputAt - chromeAt) : 0,
            totalMs: Math.round(performance.now() - started),
          }),
        );
      this.#rendering = false;
    }
  }

  dispose(): void {
    this.#stopDrag();
    this.#dragScroll.dispose();
    this.#blink.dispose();
    if (this.#disposed) return;
    this.#disposed = true;
    this.#pointerRuns = [];
    this.#pointerSegments = null;
    this.#inputQueue.dispose();
    if (this.inputServices.retire) this.inputServices.retire(this.inputSettled());

    this.#abort.abort();
    this.#observer.disconnect();
    this.#frame.remove();
  }
}
