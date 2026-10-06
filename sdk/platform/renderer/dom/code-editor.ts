import { editorKey, editorPrimaryModifier } from "../editor-key.ts";
import { EditorInputPending, EditorInputQueue } from "../editor-input-queue.ts";
import { EditingNavigationCancelled } from "../editing-contract.ts";
import type { EditingPointerRun } from "../editing-contract.ts";
import { editorPointerHit } from "../editor-pointer-hit.ts";
import { editorAdjacentLine } from "../editor-adjacent-line.ts";
import { EditorViewportLines } from "../editor-viewport-lines.ts";
import { editorSelectionRects } from "../editor-selection-rects.ts";
import { EditorDragScroll } from "../editor-drag-scroll.ts";
import { CaretBlink } from "../caret-blink.ts";
import { EditorClicks } from "../editor-clicks.ts";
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
import type { EditingInput, EditingPresentation, EditingRequest } from "../editing-contract.ts";
import type { TextRangeFormat } from "../types.ts";
import { MONO_FONT_STACK } from "../../font-assets.ts";
import { cssColor } from "./css-color.ts";
import { textareaEdit } from "./textarea-edit.ts";

export interface CodeEditorCallbacks {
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

function editingDebug(phase: string, data: Record<string, unknown>): void {
  if (localStorage.getItem("yore.editor.inputDebug") === "1")
    console.debug("[editor/input]", phase, JSON.stringify(data));
}

export class CodeEditorSurface {
  #geometryRevision = 0;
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
  readonly #frame = document.createElement("div");
  readonly #linePanel = document.createElement("div");
  readonly #lineInput = document.createElement("input");
  #lineVisible = false;
  #lineRevision = 0;
  #lineComposing = false;
  #lineCommittedComposition: string | null = null;
  #lineCompositionSession: NonNullable<EditingPresentation["goToLine"]>["session"] | undefined;
  readonly #searchPanel = document.createElement("div");
  readonly #query = document.createElement("input");
  readonly #replacement = document.createElement("input");
  readonly #searchStatus = document.createElement("span");
  readonly #searchOptions = new Map<"caseSensitive" | "wholeWord" | "regexp", HTMLInputElement>();
  readonly #replaceButtons: HTMLButtonElement[] = [];
  #searchVisible = false;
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
  readonly #gutterControls = document.createElement("div");
  readonly #input = document.createElement("textarea");
  readonly #tooltip = document.createElement("div");
  readonly #dataTip = document.createElement("div");
  #hoverTimer: ReturnType<typeof setTimeout> | null = null;
  readonly #completion = document.createElement("div");
  readonly #abort = new AbortController();
  readonly #observer: ResizeObserver;
  #runs: TextRun[] = [];
  #key = "";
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
  readonly #caretMarks: HTMLElement[] = [];
  readonly #blink = new CaretBlink(() => {
    for (const caret of this.#caretMarks)
      caret.style.visibility = this.#blink.visible ? "visible" : "hidden";
  });
  #rendering = false;
  #revealCaret = false;
  #executionRevealRevision = 0;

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
      background: "var(--bg-input, var(--bg-window))",
      fontFamily: MONO_FONT_STACK,
      fontSize: "13px",
      lineHeight: "1.5",
      letterSpacing: "0",
    });
    Object.assign(this.#text.style, {
      position: "relative",
      minHeight: "100%",
      minWidth: "100%",
      boxSizing: "border-box",
      padding: "12px 14px",
      tabSize: "4",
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
    Object.assign(this.#gutterControls.style, {
      position: "absolute",
      inset: "0",
      pointerEvents: "none",
      zIndex: "1",
    });
    Object.assign(this.#input.style, {
      position: "absolute",
      width: "1px",
      height: "20px",
      padding: "0",
      border: "0",
      opacity: "0",
      resize: "none",
      overflow: "hidden",
      pointerEvents: "none",
    });
    this.#input.setAttribute("aria-label", "Text editor");
    this.#input.spellcheck = false;
    this.#input.autocomplete = "off";
    this.#input.wrap = "off";
    this.#tooltip.id = `yore-signature-${crypto.randomUUID()}`;
    this.#tooltip.setAttribute("role", "tooltip");
    Object.assign(this.#tooltip.style, {
      position: "absolute",
      background: "var(--bg-window)",
      border: "1px solid rgb(var(--c-accent))",
      padding: "6px",
      whiteSpace: "pre-wrap",
      boxSizing: "border-box",
      maxWidth: "420px",
      zIndex: "2",
      display: "none",
    });
    this.#completion.id = `yore-completions-${crypto.randomUUID()}`;
    this.#completion.setAttribute("role", "listbox");
    this.#dataTip.style.cssText = this.#tooltip.style.cssText;
    this.#dataTip.setAttribute("role", "tooltip");
    this.#dataTip.setAttribute("aria-label", "Expression information");
    this.#completion.setAttribute("aria-label", "Completions");
    Object.assign(this.#completion.style, {
      position: "absolute",
      background: "var(--bg-window)",
      border: "1px solid rgb(var(--c-accent))",
      padding: "3px",
      maxHeight: "180px",
      overflow: "auto",
      zIndex: "3",
      display: "none",
    });
    this.#completion.addEventListener(
      "pointerdown",
      (event) => {
        event.preventDefault();
        event.stopPropagation();
      },
      { signal: this.#abort.signal },
    );
    this.#viewport.append(
      this.#marks,
      this.#text,
      this.#gutterControls,
      this.#input,
      this.#tooltip,
      this.#dataTip,
      this.#completion,
      ...this.#planeProbes,
    );
    this.#frame.append(this.#viewport, this.#searchPanel, this.#linePanel);
    host.append(this.#frame);
    const options = { signal: this.#abort.signal };
    Object.assign(this.#searchPanel.style, {
      display: "none",
      flex: "none",
      padding: "6px",
      gap: "4px",
      background: "var(--bg-window)",
      borderTop: "1px solid rgb(var(--c-accent) / .3)",
    });
    Object.assign(this.#linePanel.style, {
      display: "none",
      flex: "none",
      padding: "6px",
      gap: "4px",
      alignItems: "center",
      background: "var(--bg-window)",
      borderTop: "1px solid rgb(var(--c-accent) / .3)",
    });
    this.#linePanel.setAttribute("role", "group");
    this.#linePanel.setAttribute("aria-label", "Go to line");
    const lineLabel = document.createElement("label");
    lineLabel.textContent = "Go to line ";
    this.#lineInput.type = "text";
    this.#lineInput.setAttribute("aria-label", "Go to line");
    this.#lineInput.autocomplete = "off";
    this.#lineInput.spellcheck = false;
    Object.assign(this.#lineInput.style, { width: "120px", minWidth: "40px", font: "inherit" });
    lineLabel.append(this.#lineInput);
    this.#linePanel.append(lineLabel);
    for (const [title, action] of [
      ["Go", "submit"],
      ["Close", "close"],
    ] as const) {
      const button = document.createElement("button");
      button.type = "button";
      button.textContent = title;
      button.addEventListener("click", () => this.#apply({ type: "go-to-line", action }), options);
      this.#linePanel.append(button);
    }
    const lineSelection = () => {
      if (this.#lineComposing || !this.#view?.goToLine) return;
      const start = this.#lineInput.selectionStart ?? 0,
        end = this.#lineInput.selectionEnd ?? 0;
      const backward = this.#lineInput.selectionDirection === "backward";
      const anchor = backward ? end : start,
        focus = backward ? start : end;
      const current = this.#view.goToLine.state.selection;
      if (current.anchor !== anchor || current.focus !== focus)
        this.#apply({ type: "line-field", input: { type: "select", anchor, focus } });
    };
    this.#lineInput.addEventListener("select", lineSelection, options);
    this.#lineInput.addEventListener(
      "beforeinput",
      (event) => this.#beforeinput(event, true),
      options,
    );
    this.#lineInput.addEventListener(
      "input",
      () => {
        if (this.#lineComposing || !this.#view?.goToLine) return;
        const base = this.#view.goToLine.document;
        const start = this.#lineInput.selectionStart ?? 0,
          end = this.#lineInput.selectionEnd ?? 0;
        const backward = this.#lineInput.selectionDirection === "backward";
        const change = textareaEdit(
          base,
          this.#lineInput.value,
          backward ? end : start,
          backward ? start : end,
        );
        if (change)
          this.#apply({ type: "line-field", input: { type: "reconcile", base, ...change } });
      },
      options,
    );
    this.#lineInput.addEventListener(
      "keydown",
      (event) => {
        event.stopPropagation();
        if (event.isComposing || this.#lineComposing || event.key === "Tab") return;
        lineSelection();
        const view = this.#apply({
          type: "key",
          key: event.key,
          platform: this.#keyboardPlatform,
          modifiers: {
            meta: event.metaKey,
            ctrl: event.ctrlKey,
            alt: event.altKey,
            shift: event.shiftKey,
          },
        });
        if (view.handled) event.preventDefault();
      },
      options,
    );
    this.#lineInput.addEventListener(
      "compositionstart",
      () => {
        lineSelection();
        this.#lineCompositionSession = this.#view?.goToLine?.session;
        this.#lineComposing = true;
      },
      options,
    );
    this.#lineInput.addEventListener(
      "compositionupdate",
      (event) => {
        this.#apply({
          type: "line-field",
          session: this.#lineCompositionSession,
          input: { type: "preedit", text: event.data, start: event.data.length, length: 0 },
        });
      },
      options,
    );
    this.#lineInput.addEventListener(
      "compositionend",
      (event) => {
        this.#lineComposing = false;
        this.#lineCommittedComposition = event.data;
        this.#apply({
          type: "line-field",
          session: this.#lineCompositionSession,
          input: event.data ? { type: "text", text: event.data } : { type: "cancel-composition" },
        });
        queueMicrotask(() => {
          this.#lineCommittedComposition = null;
        });
      },
      options,
    );
    this.#lineInput.addEventListener(
      "blur",
      () => {
        this.#lineComposing = false;
        if (this.#view?.goToLine)
          this.#apply({ type: "line-field", input: { type: "focus", focused: false } });
      },
      options,
    );
    this.#searchPanel.setAttribute("role", "search");
    this.#searchPanel.setAttribute("aria-label", "Find and replace");
    this.#query.type = "search";
    this.#query.setAttribute("aria-label", "Find");
    this.#replacement.type = "text";
    this.#replacement.setAttribute("aria-label", "Replace with");
    const first = document.createElement("div"),
      second = document.createElement("div"),
      third = document.createElement("div");
    for (const row of [first, second, third])
      Object.assign(row.style, {
        display: "flex",
        gap: "4px",
        alignItems: "center",
        flexWrap: "wrap",
      });
    for (const input of [this.#query, this.#replacement])
      Object.assign(input.style, {
        flex: "1",
        minWidth: "80px",
        width: "80px",
      });
    first.append(this.#query);
    second.append(this.#replacement);
    const button = (
      row: HTMLElement,
      label: string,
      action: "next" | "previous" | "replace" | "replace-all" | "close",
    ) => {
      const element = document.createElement("button");
      element.type = "button";
      element.textContent = label;
      element.addEventListener(
        "click",
        () => {
          this.#apply({ type: "search", input: { action } });
          if (action === "close") this.#input.focus({ preventScroll: true });
        },
        options,
      );
      row.append(element);
      if (action === "replace" || action === "replace-all") this.#replaceButtons.push(element);
    };
    button(first, "Previous", "previous");
    button(first, "Next", "next");
    button(first, "Close", "close");
    button(second, "Replace", "replace");
    button(second, "Replace all", "replace-all");
    for (const [name, title] of [
      ["caseSensitive", "Match case"],
      ["wholeWord", "Whole word"],
      ["regexp", "Regular expression"],
    ] as const) {
      const label = document.createElement("label"),
        checkbox = document.createElement("input");
      checkbox.type = "checkbox";
      checkbox.addEventListener(
        "change",
        () =>
          this.#apply({
            type: "search",
            input: { action: "update", query: { [name]: checkbox.checked } },
          }),
        options,
      );
      label.append(checkbox, title);
      third.append(label);
      this.#searchOptions.set(name, checkbox);
    }
    third.append(this.#searchStatus);
    this.#searchPanel.append(first, second, third);
    this.#query.addEventListener(
      "input",
      () =>
        this.#apply({
          type: "search",
          input: { action: "update", query: { text: this.#query.value } },
        }),
      options,
    );
    this.#replacement.addEventListener(
      "input",
      () =>
        this.#apply({
          type: "search",
          input: {
            action: "update",
            query: { replacement: this.#replacement.value },
          },
        }),
      options,
    );
    this.#searchPanel.addEventListener(
      "keydown",
      (event) => {
        if (event.key === "Enter") {
          event.preventDefault();
          this.#apply({
            type: "search",
            input: { action: event.shiftKey ? "previous" : "next" },
          });
        }
        if (event.key === "Escape") {
          event.preventDefault();
          this.#apply({ type: "search", input: { action: "close" } });
          this.#input.focus({ preventScroll: true });
        }
        event.stopPropagation();
      },
      options,
    );
    this.#input.addEventListener(
      "focus",
      () => {
        this.#focused = true;
        if (this.#view?.goToLine) this.#apply({ type: "go-to-line", action: "close" });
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
    this.#input.addEventListener("keydown", (event) => this.#keydown(event), options);
    this.#input.addEventListener("beforeinput", (event) => this.#beforeinput(event), options);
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
        const change = textareaEdit(
          this.#view.document,
          this.#input.value,
          backwards ? end : start,
          backwards ? start : end,
        );
        if (change)
          this.#apply({
            type: "reconcile",
            base: this.#view.document,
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
          event.clipboardData.setData("text/plain", result.value);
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
          text: event.clipboardData.getData("text/plain"),
          label: "Paste",
        });
      },
      options,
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
          if (this.#hoverTimer) clearTimeout(this.#hoverTimer);
          const diagnostic = [
            ...this.#marks.querySelectorAll<HTMLElement>("[data-editor-diagnostic]"),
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
          this.#hoverTimer = setTimeout(() => {
            this.#hoverTimer = null;
            if (!this.#disposed) this.#apply({ type: "hover", offset });
          }, 200);
          return;
        }
        this.#extendDrag(event.clientX, event.clientY);
        this.#dragScroll.update({ x: event.clientX, y: event.clientY });
      },
      options,
    );
    const leaveHover = (event: PointerEvent) => {
      const next = event.relatedTarget;
      if (next instanceof Node && (this.#dataTip.contains(next) || this.#text.contains(next)))
        return;
      if (this.#hoverTimer) clearTimeout(this.#hoverTimer);
      this.#hoverTimer = null;
      this.#apply({ type: "hover", offset: null });
    };
    this.#text.addEventListener("pointerleave", leaveHover, options);
    this.#dataTip.addEventListener("pointerleave", leaveHover, options);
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
    this.#viewport.addEventListener("scroll", () => this.#render(), options);
    document.fonts.addEventListener("loadingdone", () => this.#render(), options);
    this.#observer = new ResizeObserver(() => this.#render());
    this.#observer.observe(host);
    queueMicrotask(() => this.#render());
  }

  update(state: CodeEditorState): void {
    this.#state = state;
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
    if (!navigator.clipboard?.write || typeof ClipboardItem === "undefined")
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
      return new Blob([value], { type: "text/plain" });
    });
    // The OS write starts inside the clipboard event. Its data is read in input
    // order; observing rejection here also covers a synchronous OS API failure.
    void data.catch(() => {});
    let write: Promise<void>;
    try {
      write = navigator.clipboard.write([new ClipboardItem({ "text/plain": data })]);
    } catch (error) {
      write = Promise.reject(error);
    }
    let written = false;
    const ready = write.then(() => {
      written = true;
    });
    this.#trackInput(ready);
    this.#dispatchInput(() => {
      if (!written) throw new EditorInputPending(ready);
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
      (error) => {
        this.#inputFailures.add(error);
      },
    );
    this.#inputEffects.add(tracked);
    void tracked.then(() => this.#inputEffects.delete(tracked));
  }

  async inputSettled(): Promise<void> {
    while (this.#inputEffects.size) await Promise.all(this.#inputEffects);
    await this.#inputQueue.settled().catch((error) => {
      this.#inputFailures.add(error);
    });
    if (this.#inputFailures.size === 1) throw this.#inputFailures.values().next().value;
    if (this.#inputFailures.size)
      throw new AggregateError(this.#inputFailures, "DOM editor input failed");
  }

  #applyNow(input: EditingInput): EditingPresentation {
    if (input.type === "pointer" && input.phase === "cancel") this.#clicks.reset();
    if (input.type === "preedit") this.#stopInputDrag();
    if (!["read", "copy", "hover", "data-tip-link"].includes(input.type)) {
      if (this.#hoverTimer) clearTimeout(this.#hoverTimer);
      this.#hoverTimer = null;
      this.#blink.reset();
    }
    if (this.#disposed) throw new Error("DOM editing surface is disposed");
    if (input.type !== "read")
      editingDebug("apply", {
        input: input.type,
        length: this.#view?.document.length,
      });
    const view = this.execute({ session: this.#view?.session, input });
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
      if (this.#hoverTimer) clearTimeout(this.#hoverTimer);
      this.#hoverTimer = null;
    }
    if (input.type !== "read")
      editingDebug("applied", {
        input: input.type,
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

  #beforeinput(event: InputEvent, line = false): void {
    if (line && !this.#view?.goToLine) return;
    editingDebug("beforeinput", {
      type: event.inputType,
      data: event.data,
      trusted: event.isTrusted,
      composing: event.isComposing,
    });
    if ((line ? this.#lineComposing : this.#composing) || event.isComposing) return;
    // An uncancelable event must finish in the browser before reconciliation;
    // applying it here would also let the browser insert it a second time.
    if (!event.cancelable) return;
    let input: EditingInput | null = null;
    if (event.inputType.startsWith("insert")) {
      const committed = line ? this.#lineCommittedComposition : this.#committedComposition;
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
      this.#apply(
        line ? { type: "line-field", session: this.#view?.goToLine?.session, input } : input,
      );
    }
  }

  #keydown(event: KeyboardEvent): void {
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
    // Clipboard remains a browser event so the OS grants access to its data.
    if (
      editorPrimaryModifier(modifiers, this.#keyboardPlatform) &&
      ["c", "x", "v"].includes(event.key.toLowerCase())
    )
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
      const view = this.#view!;
      const m = shortcut.modifiers;
      if (
        this.inputServices.prepareNavigation &&
        preparedRevision !== view.state.revision &&
        !view.state.composing &&
        !view.search.field &&
        !view.goToLine &&
        ["ArrowLeft", "ArrowRight"].includes(shortcut.key) &&
        !m.meta &&
        !m.ctrl &&
        !m.alt
      ) {
        throw new EditorInputPending(
          this.inputServices
            .prepareNavigation(view.session, shortcut.key === "ArrowRight", m.shift)
            .then(
              () => {
                preparedRevision = view.state.revision;
              },
              (error) => {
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
    event: KeyboardEvent,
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
      const key = `${offset}:${association}`;
      let rect = geometry.carets.get(key);
      if (!rect) geometry.carets.set(key, (rect = this.#caret(offset, association)));
      return rect;
    };
    const hitAt = (x: number, y: number) => {
      const key = `${x}:${y}`;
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
        if (this.#runs[middle].end <= offset) low = middle + 1;
        else high = middle;
      }
      const run = this.#runs[low] ?? this.#runs.at(-1)!;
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
    // A glyph's left edge is not its leading edge in an RTL run. Ask the
    // browser for the insertion point, including combining/ligature shaping.
    const rectangles = this.#range(offset, offset).getClientRects();
    // At a bidi boundary Chromium returns the preceding and following
    // insertion points separately. Their union is not a caret rectangle.
    const rect = rectangles[association > 0 ? rectangles.length - 1 : 0];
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
    const view = this.#view!;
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
    const view = this.#view!;
    const cached = this.#pointerRuns.find(
      (entry) =>
        entry.document === view.document &&
        (entry.offset === offset ||
          entry.runs.some((run) => run.from <= offset && offset <= run.to)),
    );
    if (!cached) {
      throw new EditorInputPending(
        this.inputServices.preparePointer!(view.session, offset).then(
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
          (error) => {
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
      const segment = this.#pointerSegments!.segments.containing(at);
      return segment ? [segment.index, segment.index + segment.segment.length] : [at];
    });
  }
  #projection() {
    const planePoints = this.#planePoints.map(({ x, y }) => ({
      x: x ? Math.min(64, this.#viewport.clientWidth) : 0,
      y: y ? Math.min(64, this.#viewport.clientHeight) : 0,
    }));
    // Sample the viewport plane rather than inferring scale from its bounding
    // box: opening windows also have a perspective rotation. Keep the probes
    // in the visible scrollport so they never enlarge the document extent.
    this.#planeProbes.forEach((probe, i) => {
      probe.style.left = `${this.#viewport.scrollLeft + planePoints[i].x}px`;
      probe.style.top = `${this.#viewport.scrollTop + planePoints[i].y}px`;
    });
    const screenPoints = this.#planeProbes.map((probe) => {
      const rect = probe.getBoundingClientRect();
      return { x: rect.left, y: rect.top };
    });
    return projectiveCoordinates(screenPoints, planePoints);
  }
  #columnMeasure: CanvasRenderingContext2D | null = null;
  #extraColumns(offset: number, x: number, y: number): number {
    const value = this.#view?.state.text ?? "";
    if (offset < value.length && value[offset] !== "\r" && value[offset] !== "\n") return 0;
    const project = this.#projection();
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
    try {
      const view = this.#apply({ type: "read" });
      this.#blink.enable(
        this.#focused &&
          !view.state.composing &&
          !matchMedia("(prefers-reduced-motion: reduce)").matches,
      );
      const lineOpened = !!view.goToLine && view.goToLine.revision !== this.#lineRevision;
      const lineClosed = this.#lineVisible && !view.goToLine;
      const restoreLineFocus = lineClosed && this.#linePanel.matches(":focus-within");
      this.#lineVisible = !!view.goToLine;
      this.#linePanel.style.display = view.goToLine ? "flex" : "none";
      if (view.goToLine && !this.#lineComposing) {
        const state = view.goToLine.state;
        if (this.#lineInput.value !== state.text) this.#lineInput.value = state.text;
        const start = Math.min(state.selection.anchor, state.selection.focus),
          end = Math.max(state.selection.anchor, state.selection.focus);
        const direction = state.selection.anchor > state.selection.focus ? "backward" : "forward";
        if (
          this.#lineInput.selectionStart !== start ||
          this.#lineInput.selectionEnd !== end ||
          this.#lineInput.selectionDirection !== direction
        )
          this.#lineInput.setSelectionRange(start, end, direction);
        this.#lineRevision = view.goToLine.revision;
      }
      if (lineOpened || lineClosed)
        queueMicrotask(() => {
          if (this.#disposed) return;
          if (lineOpened && this.#lineVisible) this.#lineInput.focus();
          else if (restoreLineFocus && !this.#lineVisible)
            this.#input.focus({ preventScroll: true });
        });
      const opened = view.search.open && !this.#searchVisible;
      this.#searchVisible = view.search.open;
      this.#searchPanel.style.display = view.search.open ? "grid" : "none";
      if (this.#query.value !== view.search.query.text) this.#query.value = view.search.query.text;
      if (this.#replacement.value !== view.search.query.replacement)
        this.#replacement.value = view.search.query.replacement;
      for (const [name, checkbox] of this.#searchOptions)
        checkbox.checked = view.search.query[name];
      for (const button of this.#replaceButtons)
        button.disabled = this.#state.readOnly || !!view.search.error || view.search.pending;
      this.#searchStatus.textContent = view.search.pending
        ? "Searching…"
        : (view.search.error ?? `${view.search.matches.length} matches`);
      if (opened)
        queueMicrotask(() => {
          if (!this.#disposed && this.#searchVisible) {
            this.#query.focus();
            this.#query.select();
          }
        });
      const gutter =
        (view.diagnostics.length ? 16 : 0) +
        (this.#state.breakpoints !== null ? 16 : 0) +
        (this.#state.codeActions !== null ? 16 : 0) +
        (this.#state.foldRanges !== null ? 14 : 0) +
        (this.#state.lineNumbers ? String(view.state.text.split("\n").length).length * 8 + 18 : 0);
      this.#text.style.paddingLeft = `${14 + gutter}px`;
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
      let syntax = view.syntax;
      if (visible) {
        let low = 0,
          high = syntax.length;
        while (low < high) {
          const middle = (low + high) >>> 1;
          if (syntax[middle].end <= visible.from) low = middle + 1;
          else high = middle;
        }
        const clipped = [];
        for (let i = low; i < syntax.length && syntax[i].start < visible.to; i++)
          clipped.push({
            ...syntax[i],
            start: Math.max(visible.from, syntax[i].start),
            end: Math.min(visible.to, syntax[i].end),
          });
        syntax = clipped;
      }
      const key = JSON.stringify([
        view.state.text,
        syntax,
        visible,
        view.inlayHints,
        view.hiddenFolds,
        this.#state.wrap,
        this.#state.placeholder,
      ]);
      if (key !== this.#key) {
        this.#key = key;
        this.#runs = [];
        this.#text.replaceChildren();
        this.#text.style.whiteSpace = this.#state.wrap ? "break-spaces" : "pre";
        this.#text.style.overflowWrap = this.#state.wrap ? "anywhere" : "normal";
        this.#text.style.wordBreak = this.#state.wrap ? "break-word" : "normal";
        this.#text.style.width = this.#state.wrap ? "100%" : "max-content";
        const boundaries = new Set([0, view.state.text.length]);
        for (const range of syntax) {
          boundaries.add(range.start);
          boundaries.add(range.end);
        }
        for (const hint of view.inlayHints) boundaries.add(hint.offset);
        for (const fold of view.hiddenFolds) {
          boundaries.add(fold.from);
          boundaries.add(fold.to);
        }
        const points = [...boundaries].sort((a, b) => a - b);
        const hints = new Map<number, (typeof view.inlayHints)[number][]>();
        for (const hint of view.inlayHints) {
          const list = hints.get(hint.offset) ?? [];
          list.push(hint);
          hints.set(hint.offset, list);
        }
        let syntaxIndex = 0;
        for (let i = 0; i < points.length; i++) {
          const start = points[i],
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
              opacity: "0.6",
              background: "rgb(var(--c-accent) / .12)",
              padding: "0 3px",
            });
            this.#text.append(label);
          }
          if (end > start) {
            const span = document.createElement("span");
            // The shared session resolves overlays into ordered, disjoint
            // ranges. Advance once rather than rescanning them for each span.
            while (syntaxIndex < syntax.length && syntax[syntaxIndex].end <= start) syntaxIndex++;
            const range = syntax[syntaxIndex];
            if (range && range.start <= start && range.end >= end) this.#format(span, range.format);
            const node = document.createTextNode(view.state.text.slice(start, end));
            span.append(node);
            this.#text.append(span);
            this.#runs.push({ node, start, end });
          }
        }
        const sentinel = document.createTextNode("\u200b");
        this.#text.append(sentinel);
        this.#runs.push({
          node: sentinel,
          start: view.state.text.length,
          end: view.state.text.length,
        });
        if (!view.state.text && this.#state.placeholder) {
          const placeholder = document.createElement("span");
          placeholder.textContent = this.#state.placeholder;
          placeholder.style.opacity = "0.5";
          this.#text.append(placeholder);
        }
      }
      this.#marks.replaceChildren();
      this.#caretMarks.length = 0;
      this.#gutterControls.replaceChildren();
      // Hidden/unmounted surfaces have no presentation plane yet. ResizeObserver
      // will project their retained state when they become visible.
      if (!this.#viewport.offsetWidth || !this.#viewport.offsetHeight) return;
      const toLocal = this.#projection();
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
        const left = 8,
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
          left: `${rect.left - box.left + this.#viewport.scrollLeft}px`,
          top: `${rect.top - box.top + this.#viewport.scrollTop}px`,
          width: `${caret ? 1 : rect.width}px`,
          height: `${rect.height}px`,
          background: color,
        });
        if (blink) {
          element.style.visibility = this.#blink.visible ? "visible" : "hidden";
          this.#caretMarks.push(element);
        }
        this.#marks.append(element);
      };
      for (const line of view.activeLines) {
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
          "rgb(var(--c-accent) / .12)",
        );
      }
      if (view.search.open)
        for (const match of view.search.matches)
          for (const rect of this.#range(match.from, match.to).getClientRects())
            mark(local(rect), "rgb(var(--c-accent) / .12)");
      if (this.#state.lineNumbers) {
        let offset = visible?.from ?? 0,
          line = (visible?.first ?? 0) + 1;
        for (const text of view.state.text.slice(visible?.from ?? 0, visible?.to).split("\n")) {
          if (view.hiddenFolds.some((fold) => offset > fold.from && offset < fold.to)) {
            line++;
            offset += text.length + 1;
            continue;
          }
          const row = caretAt(offset);
          const number = document.createElement("div");
          number.textContent = String(line++);
          Object.assign(number.style, {
            position: "absolute",
            left: view.diagnostics.length ? "16px" : "0",
            width: `${gutter - (view.diagnostics.length ? 16 : 0) - (this.#state.foldRanges !== null ? 14 : 0) - (this.#state.breakpoints !== null ? 16 : 0) - (this.#state.codeActions !== null ? 16 : 0)}px`,
            textAlign: "right",
            opacity: "0.5",
            top: `${row.top - box.top + this.#viewport.scrollTop}px`,
          });
          this.#marks.append(number);
          offset += text.length + 1;
        }
      }
      let markerOffset = visible?.from ?? 0,
        markerLine = (visible?.first ?? 0) + 1;
      for (const lineText of view.state.text.slice(visible?.from ?? 0, visible?.to).split("\n")) {
        const offset = markerOffset,
          line = markerLine++;
        markerOffset += lineText.length + 1;
        if (view.hiddenFolds.some((fold) => offset > fold.from && offset < fold.to)) continue;
        const markers = view.lineMarkers.filter(
          (marker) => marker.from >= offset && marker.from < markerOffset,
        );
        const diagnostics = view.diagnostics.filter(
          (item) => item.from >= offset && item.from < markerOffset,
        );
        if (
          !markers.length &&
          !diagnostics.length &&
          this.#state.breakpoints === null &&
          this.#state.codeActions === null
        )
          continue;
        const row = caretAt(offset);
        if (diagnostics.length) {
          const severity = diagnostics.some((item) => item.severity === "error")
            ? "danger"
            : diagnostics.some((item) => item.severity === "warning")
              ? "warning"
              : "accent";
          const marker = document.createElement("span");
          marker.dataset.editorDiagnostic = String(diagnostics[0].from);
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
            top: `${row.top + this.#viewport.scrollTop}px`,
            color: `rgb(var(--c-${severity}))`,
          });
          this.#marks.append(marker);
        }
        const execution = markers.some((marker) => marker.kind === "execution");
        if (execution || markers.some((marker) => marker.kind === "separator")) {
          const last = execution ? caretAt(offset + lineText.length) : row;
          const decoration = document.createElement("div");
          Object.assign(decoration.style, {
            position: "absolute",
            left: `${gutter + 14}px`,
            right: "0",
            top: `${row.top - (execution ? (lineHeight - row.height) / 2 : 0) - box.top + this.#viewport.scrollTop}px`,
            height: execution
              ? `${last.bottom - row.top + lineHeight - (row.height + last.height) / 2}px`
              : "1px",
            background: execution ? "rgb(var(--c-accent) / .15)" : "rgb(var(--c-accent) / .4)",
          });
          this.#marks.append(decoration);
        }
        const button = (
          kind: "breakpoint" | "action",
          left: number,
          label: string,
          glyph: string,
        ) => {
          const control = document.createElement("button");
          control.type = "button";
          control.setAttribute("aria-label", `${label} on line ${line}`);
          control.textContent = glyph;
          control.disabled = view.state.composing !== null;
          Object.assign(control.style, {
            position: "absolute",
            left: `${left}px`,
            top: `${row.top - box.top + this.#viewport.scrollTop}px`,
            width: "16px",
            height: `${row.height}px`,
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
        const right = gutter - (this.#state.foldRanges !== null ? 14 : 0);
        if (this.#state.breakpoints !== null) {
          const marked = markers.some((marker) => marker.kind === "breakpoint");
          button(
            "breakpoint",
            right - (this.#state.codeActions !== null ? 16 : 0) - 16,
            marked ? "Remove breakpoint" : "Add breakpoint",
            execution ? "→" : marked ? "●" : "",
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
        button.textContent = fold.collapsed ? "›" : "⌄";
        button.disabled = view.state.composing !== null;
        button.setAttribute("aria-label", fold.collapsed ? "Expand folded text" : "Fold text");
        Object.assign(button.style, {
          position: "absolute",
          left: `${gutter - 12}px`,
          top: `${row.top - box.top + this.#viewport.scrollTop}px`,
          width: "14px",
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
          view.state.text,
          anchor,
          focus,
          Array.from(
            this.#range(Math.min(anchor, focus), Math.max(anchor, focus)).getClientRects(),
            local,
          ),
          caretAt,
          box.right,
          (at) => view.hiddenFolds.some((fold) => at > fold.from && at < fold.to),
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
          left: `${caret.left - box.left + this.#viewport.scrollLeft + 2}px`,
          top: `${Math.max(0, caret.top - box.top + this.#viewport.scrollTop - 14)}px`,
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
              "rgb(var(--c-accent) / .25)",
            );
        if (this.#focused)
          mark(
            caretAt(selection.focus, selection.bidi?.association),
            "rgb(var(--c-fg))",
            true,
            true,
          );
      }
      const caret = caretAt(view.state.selection.focus, view.state.selection.bidi?.association);
      const signature = this.#focused ? view.signatureHelp : null;
      this.#tooltip.style.display = signature ? "block" : "none";
      if (signature) this.#input.setAttribute("aria-describedby", this.#tooltip.id);
      else this.#input.removeAttribute("aria-describedby");
      if (signature) {
        this.#tooltip.replaceChildren();
        let at = 0;
        for (const range of signature.ranges) {
          this.#tooltip.append(signature.text.slice(at, range.start));
          const span = document.createElement("span");
          span.textContent = signature.text.slice(range.start, range.end);
          this.#format(span, range.format);
          this.#tooltip.append(span);
          at = range.end;
        }
        this.#tooltip.append(signature.text.slice(at));
        this.#tooltip.style.maxWidth = `${Math.max(1, Math.min(420, this.#viewport.clientWidth - 12))}px`;
        const anchor = caretAt(signature.offset);
        const tip = local(this.#tooltip.getBoundingClientRect());
        const left = Math.max(
          0,
          Math.min(this.#viewport.clientWidth - tip.width, anchor.left - box.left),
        );
        const above = anchor.top - box.top - tip.height;
        const top = Math.max(
          0,
          Math.min(
            this.#viewport.clientHeight - tip.height,
            above >= 0 ? above : anchor.bottom - box.top,
          ),
        );
        this.#tooltip.style.left = `${left + this.#viewport.scrollLeft}px`;
        this.#tooltip.style.top = `${top + this.#viewport.scrollTop}px`;
      }
      Object.assign(this.#input.style, {
        left: `${caret.left - box.left + this.#viewport.scrollLeft}px`,
        top: `${caret.top - box.top + this.#viewport.scrollTop}px`,
      });
      this.#input.readOnly = this.#state.readOnly;
      const dataTip = view.dataTip;
      this.#dataTip.style.display = dataTip ? "block" : "none";
      this.#dataTip.replaceChildren();
      if (dataTip) {
        this.#dataTip.append(document.createTextNode(dataTip.text));
        if (dataTip.detail) {
          const detail = document.createElement("div");
          detail.textContent = dataTip.detail;
          detail.style.marginTop = "6px";
          this.#dataTip.append(detail);
        }
        if (dataTip.link) {
          const link = document.createElement("button");
          link.type = "button";
          link.textContent = dataTip.link;
          link.addEventListener("pointerdown", (event) => {
            event.preventDefault();
            event.stopPropagation();
          });
          link.addEventListener("click", () => {
            this.#apply({ type: "data-tip-link" });
            this.#apply({ type: "hover", offset: null });
          });
          this.#dataTip.append(link);
        }
        const anchor = caretAt(dataTip.offset);
        this.#dataTip.style.maxWidth = `${Math.max(1, Math.min(420, this.#viewport.clientWidth - 12))}px`;
        const tip = local(this.#dataTip.getBoundingClientRect());
        const left = Math.max(
          0,
          Math.min(this.#viewport.clientWidth - tip.width, anchor.left - box.left),
        );
        const below = anchor.bottom - box.top + 2;
        const top = Math.max(
          0,
          below + tip.height <= this.#viewport.clientHeight
            ? below
            : anchor.top - box.top - tip.height,
        );
        this.#dataTip.style.left = `${left + this.#viewport.scrollLeft}px`;
        this.#dataTip.style.top = `${top + this.#viewport.scrollTop}px`;
      }
      const completion = view.completion;
      this.#completion.style.display = completion && this.#focused ? "block" : "none";
      this.#completion.replaceChildren();
      this.#input.setAttribute("aria-autocomplete", this.#state.completions ? "list" : "none");
      if (completion && this.#focused) {
        this.#input.setAttribute("aria-controls", this.#completion.id);
        this.#input.setAttribute(
          "aria-activedescendant",
          `${this.#completion.id}-${completion.selected}`,
        );
      } else {
        this.#input.removeAttribute("aria-controls");
        this.#input.removeAttribute("aria-activedescendant");
      }
      if (completion && this.#focused) {
        completion.options.forEach((option, index) => {
          const row = document.createElement("div");
          row.id = `${this.#completion.id}-${index}`;
          row.setAttribute("role", "option");
          row.setAttribute("aria-selected", String(index === completion.selected));
          row.textContent = option.name + (option.detail ? `  ${option.detail}` : "");
          Object.assign(row.style, {
            padding: "3px 6px",
            cursor: "default",
            whiteSpace: "pre",
            background:
              index === completion.selected ? "rgb(var(--c-accent) / .25)" : "transparent",
          });
          row.addEventListener("click", () =>
            this.#apply({ type: "completion", action: "accept", index }),
          );
          this.#completion.append(row);
        });
        const info = completion.options[completion.selected].info;
        if (info) {
          const documentation = document.createElement("div");
          documentation.textContent = info;
          Object.assign(documentation.style, {
            padding: "6px",
            whiteSpace: "pre-wrap",
            borderTop: "1px solid currentColor",
          });
          this.#completion.append(documentation);
        }
        this.#completion.style.maxWidth = `${Math.max(1, this.#viewport.clientWidth - 12)}px`;
        const popup = local(this.#completion.getBoundingClientRect());
        const left = Math.max(
          0,
          Math.min(this.#viewport.clientWidth - popup.width, caret.left - box.left),
        );
        const below = caret.bottom - box.top;
        const top = Math.max(
          0,
          below + popup.height <= this.#viewport.clientHeight
            ? below
            : caret.top - box.top - popup.height,
        );
        this.#completion.style.left = `${left + this.#viewport.scrollLeft}px`;
        this.#completion.style.top = `${top + this.#viewport.scrollTop}px`;
        const row = this.#completion.children[completion.selected] as HTMLElement;
        if (row.offsetTop < this.#completion.scrollTop) this.#completion.scrollTop = row.offsetTop;
        else if (
          row.offsetTop + row.offsetHeight >
          this.#completion.scrollTop + this.#completion.clientHeight
        )
          this.#completion.scrollTop =
            row.offsetTop + row.offsetHeight - this.#completion.clientHeight;
      }
      if (!this.#composing) {
        this.#input.value = view.document;
        const normalized = (offset: number) =>
          view.document.slice(0, offset).replace(/\r\n/g, "\n").length;
        const selection = view.selections[view.primarySelection];
        this.#input.setSelectionRange(
          normalized(Math.min(selection.anchor, selection.focus)),
          normalized(Math.max(selection.anchor, selection.focus)),
          selection.anchor > selection.focus ? "backward" : "forward",
        );
      }
    } finally {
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
    if (this.#hoverTimer) clearTimeout(this.#hoverTimer);
    this.#hoverTimer = null;
    this.#abort.abort();
    this.#observer.disconnect();
    this.#frame.remove();
  }
}
