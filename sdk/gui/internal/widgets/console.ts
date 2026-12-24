import { mountedEnvironmentOf } from "../../environment.ts";
import { observeActionFailure } from "../action-completion.ts";
import { requiredValue } from "../invariant.ts";
import { Style } from "../style.ts";
import type { MenuHandle } from "../menu-engine.ts";
import type { RenderCommand } from "../../../platform/renderer/types.ts";
import { computed, signal } from "../../../std/signal.ts";
import type { CodeEditorLanguage } from "../../../platform/renderer/types.ts";
import { Box } from "./box.ts";
import { CodeEditor } from "./code-editor.ts";
import { ListView } from "./list-view.ts";
import {
  Widget,
  accentColor,
  foregroundColor,
  inputColor,
  px,
  transparentColor,
  warningColor,
} from "./widget.ts";
import { widgetKernel } from "../widget-kernel-access.ts";
import { Icon } from "./icon.ts";
import { onCoreCodeFontChange } from "../../../platform/font-assets.ts";
import { codeEditorType } from "../../../platform/renderer/code-editor-presentation.ts";
import { Listeners } from "../listeners.ts";

/** What a transcript line is: printed output, a result, an error, the echoed input, or a note. */
export type ConsoleEntryKind = "stdout" | "result" | "error" | "input" | "info";
/** One line of a console's transcript. */
export interface ConsoleEntry {
  /** What the line is: `stdout`, `result`, `error`, `input` or `info`. */
  readonly kind: ConsoleEntryKind;
  /** The line's text. */
  readonly text: string;
  /** An app-defined target (an error's source line, say). A linked entry is
   *  clickable, and `onLinkActivate` reports the entry back. */
  readonly link?: string;
}
/** A line the user entered at the prompt. */
export interface ConsoleSubmission {
  /** The text entered. */
  readonly line: string;
}
/** A console's prompt: its placeholder and the language it edits. */
export interface ConsolePrompt {
  /** Shown while the prompt is empty. */
  readonly placeholder?: string;
  /** The prompt editor's language (its highlighting and completion). */
  readonly language?: CodeEditorLanguage;
}

export interface ConsoleOptions {
  /** null: a read-only print sink, with no prompt, history keys or focus target.
   *  The prompt is a one-line `CodeEditor` command line in `language`:
   *  Enter submits, Shift+Enter breaks the line, Up/Down on the first/last
   *  line walk the history. It never wraps and grows to six lines. */
  readonly prompt?: ConsolePrompt | null;
  /** Code uses the monospace face; transcript uses the desktop UI face. */
  readonly appearance?: "code" | "transcript";
  /** Omit to retain the whole session, as both original consumers did. */
  readonly maxScrollback?: number;
}

const BATCH_SIZE = 128;
const VIRTUAL_THRESHOLD = 256;
const ROW_ESTIMATE = 19.5;

/**
 * An output transcript and an optional command line. Evaluation, continuation
 * parsing, and persistence belong to the caller. The command line is a code
 * editor, so Tab indents (and accepts an open completion), as in any.
 *
 * @example
 * ```wren
 * import "gui/content" for Console
 * var out = Console.new({"prompt": null})
 * out.appendEntries({"kind": "stdout", "text": "Hello"})
 * ```
 *
 * @wren-control icon=terminal size=320x120 min=80x40 event=Submit
 * @wren-category Content
 */
export class Console extends Widget {
  readonly #entries: ConsoleEntry[] = [];
  #pending: ConsoleEntry[] = [];
  #pendingIndex = 0;
  /** The transcript's row keys, in order (a virtual list's keys). */
  readonly #source = signal<readonly string[]>([]);
  readonly #ids = new WeakMap<ConsoleEntry, string>();
  #byId = new Map<string, ConsoleEntry>();
  #nextId = 0;
  readonly #output = new Box();
  readonly #prompt: CodeEditor | null;
  readonly #promptIcon = new Icon("chevron-right").w(14).h(14);
  readonly #subscribers = new Listeners<(event: ConsoleSubmission) => unknown>();
  readonly #historySubscribers = new Listeners<(history: readonly string[]) => void>();
  readonly #linkSubscribers = new Listeners<(entry: ConsoleEntry) => void>();
  readonly #promptSubscribers = new Listeners<(text: string, replaced: boolean) => void>();
  readonly #options: ConsoleOptions;
  #virtual: ListView<string> | null = null;
  #history: string[] = [];
  #recordHistory = true;
  #continuation = false;
  #copyMenu: MenuHandle | null = null;
  #cursor = 0;
  #draft = "";
  /** What the prompt holds (its edits and our own replacements). */
  #promptText = "";
  #stick = true;
  #scrollTop = 0;
  /** Last scroll sample's content height. Used only to map a detached reader's
   *  place onto a virtual row when the transcript crosses the threshold. */
  #scrollExtent = 0;
  /** Measured row heights aligned with `#entries`, before and after virtualization. */
  #rowHeights: number[] = [];
  readonly #padY: number;
  #stopCodeType: (() => void) | null = null;
  #timer: ReturnType<typeof setTimeout> | undefined;
  #followTimer: ReturnType<typeof setTimeout> | undefined;

  /** A transcript with a prompt, unless `prompt` is null (a print sink). */
  constructor(options: ConsoleOptions = {}) {
    super("box");
    this.#options = options;
    const transcript = options.appearance === "transcript";
    this.#padY = transcript ? 6 : 8;
    this.flexCol().grow().minH(0).clip();
    widgetKernel(
      this.#output
        .grow()
        .minH(0)
        .scrollY()
        .selectable()
        .padX(transcript ? 8 : 10)
        .padY(this.#padY)
        .preWrap()
        .wordBreak("break-word")
        .foreground(foregroundColor()),
    ).semantics({ label: "Console output" });
    if (transcript) this.#output.background(inputColor()).size(15).lineHeight(1.3);
    else {
      // A code console uses the editor's code face and follows its changes.
      this.#output.codeFont();
      this.#applyCodeType();
      this.#stopCodeType = onCoreCodeFontChange(() => {
        this.#applyCodeType();
      });
    }
    this.#observeScroll(this.#output);
    widgetKernel(this.#output).onContextPressEvent(({ clientX, clientY }) => {
      void this.#openCopyMenu(clientX, clientY);
      return { type: "consume" };
    });
    this.child(this.#output);
    const promptOptions = options.prompt === null ? null : (options.prompt ?? {});
    const prompt = promptOptions ? new CodeEditor() : null;
    this.#prompt = prompt;
    if (prompt && promptOptions) {
      prompt
        .language(promptOptions.language ?? null)
        // Use command-line editing and let the Console row supply its face.
        .commandLine()
        .transparentBackground()
        .thinScrollbarScope()
        .placeholder(promptOptions.placeholder ?? "Enter a command…")
        .grow()
        .minW(0)
        .onSubmit((line) => {
          this.#submit(line);
        })
        .onHistoryStep((direction) => {
          this.#recall(direction);
        })
        .onChange((text) => {
          this.#setPromptText(text, false);
        })
        .noBorder()
        .focusStyle(new Style().focusRing("none"));
    }
    if (this.#prompt) {
      this.#promptIcon.foreground(accentColor()).mT(4);
      this.child(
        new Box()
          .flexRow()
          .items("start")
          .gap(3)
          .padT(2)
          .padL(6)
          .padR(0)
          .padB(3)
          .borderTop(foregroundColor(0.18), 1)
          .background(transparentColor())
          .focusWithin(new Style().focusRing())
          .children([this.#promptIcon, this.#prompt]),
      );
    }
    this.afterMount(() => {
      this.#schedule();
    });
    this.own(() => {
      clearTimeout(this.#timer);
      clearTimeout(this.#followTimer);
      this.#copyMenu?.close();
    });
  }

  /** Adds a line, or several, to the transcript (shown in batches, so a flood of output does not stall the desktop). */
  appendEntries(entry: ConsoleEntry | readonly ConsoleEntry[]): this {
    for (const item of "kind" in entry ? [entry] : entry) {
      this.#pending.push(
        Object.freeze(
          item.link === undefined
            ? { kind: item.kind, text: item.text }
            : { kind: item.kind, text: item.text, link: item.link },
        ),
      );
    }
    this.#schedule();
    return this;
  }

  /** Copy the entire transcript, including queued and offscreen entries. */
  copyOutput(): this {
    return this.writeClipboard(
      [...this.#entries, ...this.#pending.slice(this.#pendingIndex)]
        .map((entry) => entry.text)
        .join("\n"),
    );
  }

  async #openCopyMenu(x: number, y: number): Promise<void> {
    const { openContextMenu } = await import("../../menu.ts");
    const { Menu } = await import("../menu-tree.ts");
    if (this.lifecycle !== "mounted") return;
    this.#copyMenu?.close();
    this.#copyMenu = openContextMenu(
      x,
      y,
      new Menu().add(new Menu("Copy All Output").onClick(() => void this.copyOutput())),
      this.requireEnvironment(),
      this,
    );
  }

  /**
   * The user entered a line at the prompt.
   *
   * @wren-design
   */
  onSubmit(handler: (event: ConsoleSubmission) => unknown): this {
    this.#subscribers.add(handler);
    return this;
  }

  /** A linked entry (`ConsoleEntry.link`) was clicked. */
  onLinkActivate(handler: (entry: ConsoleEntry) => void): this {
    this.#linkSubscribers.add(handler);
    return this;
  }

  /** Whether entered lines join the history (a busy evaluator can still receive and echo submissions without saving them). */
  recordHistory(enabled: boolean): this {
    this.#recordHistory = enabled;
    return this;
  }

  /** Whether entered lines join the history. */
  isRecordHistory(): boolean {
    return this.#recordHistory;
  }

  /** The lines entered so far, oldest first (what Up recalls). */
  getHistory(): readonly string[] {
    return Object.freeze([...this.#history]);
  }

  /** Replaces the history (a saved session's, say). */
  setHistory(history: readonly string[]): this {
    this.#history = [...history];
    this.#cursor = this.#history.length;
    this.#draft = "";
    return this;
  }

  /** The history changed: a line was entered, or it was replaced. */
  onHistoryChange(handler: (history: readonly string[]) => void): this {
    this.#historySubscribers.add(handler);
    return this;
  }

  /** The prompt's text changed: typed (`replaced` false), or put there by
   *  the Console — a submit's clear, a history recall — which the editor
   *  reports as no edit of its own. */
  onPromptChange(handler: (text: string, replaced: boolean) => void): this {
    this.#promptSubscribers.add(handler);
    return this;
  }

  /** The prompt's editor, for a language service to wire (completion,
   *  hover, signature help); null for a print sink. */
  promptEditor(): CodeEditor | null {
    return this.#prompt;
  }

  /** Puts the keyboard in the prompt. */
  focusPrompt(): this {
    if (this.#prompt) this.afterMount(() => this.#prompt?.focus());
    return this;
  }

  /** Marks the prompt as continuing an unfinished entry. */
  continuation(value: boolean): this {
    this.#continuation = value;
    this.#promptIcon
      .name(value ? "more-horizontal" : "chevron-right")
      .foreground(value ? foregroundColor(0.45) : accentColor());
    return this;
  }

  /** Whether the prompt is marked as continuing an unfinished entry. */
  isContinuation(): boolean {
    return this.#continuation;
  }

  /** Empties the transcript. */
  clear(): this {
    clearTimeout(this.#timer);
    clearTimeout(this.#followTimer);
    this.#timer = undefined;
    this.#followTimer = undefined;
    this.#pending = [];
    this.#pendingIndex = 0;
    this.#entries.length = 0;
    this.#disposeOutput();
    this.#source.set([]);
    this.#output.block().scrollY();
    this.#stick = true;
    this.#stickEpoch = 0;
    this.#pendingFollowEpoch = null;
    this.#scrollTop = 0;
    this.#scrollExtent = 0;
    this.#rowHeights = [];
    if (this.lifecycle === "mounted") this.#output.scrollTo(0, 0);
    return this;
  }

  #applyCodeType(): void {
    const { size, lineHeight } = codeEditorType(false);
    this.#output
      .size(size)
      .lineHeight(typeof lineHeight === "number" ? lineHeight : px(lineHeight.value));
  }

  override dispose(): void {
    this.#stopCodeType?.();
    this.#stopCodeType = null;
    super.dispose();
  }

  /** Drop the current transcript widgets. `replaceChildren` only detaches
   *  them; a virtual list left alive stays subscribed to `#source`. */
  #disposeOutput(): void {
    const virtual = this.#virtual;
    this.#virtual = null;
    if (virtual && virtual.lifecycle !== "disposed") virtual.dispose();
    for (const child of this.#output.childNodes.slice()) {
      if (child.lifecycle !== "disposed") child.dispose();
    }
  }

  /** Record the prompt's text; `replace` also puts the text in the editor
   *  (a recall, a submit's clear). The editor sizes itself to its lines. */
  #setPromptText(text: string, replace: boolean): void {
    const prompt = requiredValue(this.#prompt, "console.ts: expected this.#prompt");
    this.#promptText = text;
    if (replace) prompt.setValue(text);
    for (const handler of this.#promptSubscribers.values()) handler(text, replace);
  }

  /** Up on the prompt's first line / Down on its last: the history entry
   *  before or after, keeping what was being typed as the last stop. */
  #recall(direction: "previous" | "next"): void {
    const prompt = this.#prompt;
    if (!prompt || !this.#history.length) return;
    if (direction === "previous") {
      if (this.#cursor === this.#history.length) this.#draft = this.#promptText;
      this.#cursor = Math.max(0, this.#cursor - 1);
    } else {
      if (this.#cursor === this.#history.length) return;
      this.#cursor++;
    }
    const recalled = this.#history[this.#cursor] ?? this.#draft;
    const lines = recalled.split("\n");
    this.#setPromptText(recalled, true);
    prompt.setSelection({
      line: lines.length,
      col: requiredValue(lines.at(-1), "console.ts: expected lines.at(-1)").length + 1,
    });
  }

  #submit(line: string): void {
    // Prompt/history notifications and submit handlers may dispose or remount us.
    const environment = mountedEnvironmentOf(this);
    this.#setPromptText("", true);
    if (this.#recordHistory && line.trim() && this.#history.at(-1) !== line) {
      this.#history.push(line);
      for (const handler of this.#historySubscribers.values()) handler(this.getHistory());
    }
    // The prompt was cleared. A busy submit does not record the line, but it
    // must still leave Up/Down at the empty field or the next draft is dropped.
    this.#cursor = this.#history.length;
    this.#draft = "";
    const event = Object.freeze({ line });
    for (const handler of this.#subscribers.values()) {
      const completion = handler(event);
      if (completion instanceof Promise) {
        const pending: Promise<unknown> = completion;
        if (environment) environment.retirement.own(pending);
        else observeActionFailure(pending, "[console] submit rejected:");
      }
    }
  }

  /** Epoch of the last time the reader left the bottom. A follow issued
   *  before that must not snap them back when its scroll event arrives. */
  #stickEpoch = 0;
  #pendingFollowEpoch: number | null = null;

  #releaseFollow(): void {
    if (this.#stick) this.#stickEpoch++;
    this.#stick = false;
  }

  /** True when this scroll command changed an offset. A no-op must not arm a
   *  follow epoch. An in-flight move keeps its epoch until that echo arrives. */
  #scrollMoved(command: RenderCommand): boolean {
    const result = this.invokeRenderer(command);
    return result.type === "scrolled" && result.moved;
  }

  /** Hand the virtual list the transcript's keys. */
  #publish(): void {
    const byId = new Map<string, ConsoleEntry>();
    const keys = this.#entries.map((entry) => {
      let id = this.#ids.get(entry);
      if (id === undefined) {
        id = String(this.#nextId++);
        this.#ids.set(entry, id);
      }
      byId.set(id, entry);
      return id;
    });
    this.#byId = byId;
    this.#source.set(keys);
  }

  #observeScroll(output: Box | ListView<string>): void {
    // Per scroller. The padded output box must not overwrite the virtual list.
    let viewportHeight = 0;
    let contentHeight = 0;
    output.onResize(({ id, height }) => {
      if (id !== output.id) return;
      viewportHeight = height;
    });
    widgetKernel(output).onWheelEvent((event) => {
      if (event.deltaY < 0) this.#releaseFollow();
    });
    widgetKernel(output).onKeyEvent((event) => {
      if (event.kind === "down" && ["PageUp", "Home", "ArrowUp"].includes(event.key))
        this.#releaseFollow();
    });
    widgetKernel(output).onScrollEvent(({ id, top, height }) => {
      if (id !== output.id || (this.#virtual && output === this.#output)) return;
      // Only a near-bottom sample can be the follow echo. PageUp's own
      // movement arrives first; clearing the echo there makes the later
      // scroll-to-end look like the reader returned to the bottom.
      const nearBottom = height - top - viewportHeight <= 2;
      const issued = this.#pendingFollowEpoch;
      if (nearBottom) {
        this.#pendingFollowEpoch = null;
        if (issued === null || issued === this.#stickEpoch) this.#stick = true;
      } else if (height === contentHeight && top < this.#scrollTop) this.#releaseFollow();
      contentHeight = height;
      this.#scrollExtent = height;
      this.#scrollTop = top;
    });
  }

  #line(entry: ConsoleEntry): Box {
    const line = new Box().text(entry.text).selectable().flexNone();
    const transcript = this.#options.appearance === "transcript";
    if (entry.kind === "input") line.foreground(accentColor());
    else if (entry.kind === "error") line.foreground(transcript ? accentColor() : warningColor());
    else if (entry.kind === "info") line.foreground(foregroundColor(0.55)).italic();
    else line.foreground(foregroundColor(transcript ? 0.9 : 0.95));
    if (entry.link !== undefined) {
      line
        .cursor("pointer")
        .hover(new Style().underline())
        .onClick(() => {
          for (const fn of this.#linkSubscribers.values()) fn(entry);
        });
    }
    let measured = 0;
    line.onResize(({ id, height }) => {
      if (id !== line.id || height <= 0 || height === measured) return;
      measured = height;
      const index = this.#entries.indexOf(entry);
      if (index >= 0) this.#rowHeights[index] = height;
      this.#follow();
    });
    return line;
  }

  #schedule(): void {
    if (this.lifecycle !== "mounted" || this.#timer !== undefined || !this.#pending.length) return;
    this.#timer = setTimeout(() => {
      this.#timer = undefined;
      const batch = this.#pending.slice(this.#pendingIndex, this.#pendingIndex + BATCH_SIZE);
      this.#pendingIndex += batch.length;
      this.#entries.push(...batch);
      const limit = this.#options.maxScrollback;
      const dropped =
        limit === undefined
          ? 0
          : Math.max(0, this.#entries.length - Math.max(1, Math.floor(limit)));
      if (dropped) {
        this.#entries.splice(0, dropped);
        this.#rowHeights.splice(0, dropped);
      }
      if (!this.#virtual && this.#entries.length > VIRTUAL_THRESHOLD) {
        const stale = this.#output.childNodes.slice();
        const virtual = new ListView<string>()
          .noBorder()
          .virtual({ estimateSize: ROW_ESTIMATE, measureRows: true })
          .onRowNeeded(({ key, row }) => {
            if (typeof key !== "string") return;
            // A transcript line is the row: no row padding, wash or pointer.
            row.plain().items("stretch");
            const entry = this.#byId.get(key);
            if (entry) row.child(this.#line(entry).grow().minW(0));
          })
          .bindRows(computed(() => this.#source.get().map((id) => ({ id, label: "" }))));
        this.#virtual = virtual
          .grow()
          .minH(0)
          .selectable()
          .onContentHeightChange(() => {
            this.#follow();
          });
        this.#observeScroll(this.#virtual);
        this.#output.replaceChildren([this.#virtual]).flexCol().clip();
        for (const child of stale) if (child.lifecycle !== "disposed") child.dispose();
        this.#publish();
        if (!this.#stick) {
          // The scroll sample describes the transcript before this batch. Counting
          // the new lines makes the fractional fallback jump forward.
          const laidOut = this.#entries.length - batch.length;
          this.#virtual.restoreTop(this.#visibleIndex(laidOut), this.#rowHeights);
        }
      } else if (this.#virtual) this.#publish();
      else if (dropped) {
        const stale = this.#output.childNodes.slice();
        this.#output.replaceChildren(this.#entries.map((entry) => this.#line(entry)));
        for (const child of stale) if (child.lifecycle !== "disposed") child.dispose();
      } else for (const entry of batch) this.#output.child(this.#line(entry));
      if (this.#stick && this.#virtual) this.#virtual.scrollToIndex(this.#entries.length - 1);
      this.#follow();
      if (this.#pendingIndex === this.#pending.length) {
        this.#pending = [];
        this.#pendingIndex = 0;
      } else this.#schedule();
    }, 0);
  }

  /** Entry under the top of the output viewport. `laidOut` is how many of
   *  `#entries` were in the transcript the scroll sample measured. Measured
   *  rows are exact; the unmeasured remainder uses its share of that extent. */
  #visibleIndex(laidOut: number): number {
    const count = Math.max(0, Math.min(this.#entries.length, laidOut));
    if (count <= 0) return 0;
    const last = count - 1;
    let y = this.#padY;
    let index = 0;
    while (index < last) {
      const height = this.#rowHeights[index] ?? 0;
      if (height <= 0) break;
      if (y + height > this.#scrollTop) return index;
      y += height;
      index++;
    }
    const remaining = count - index;
    const span = this.#scrollExtent - y;
    if (remaining <= 0 || span <= 0) return Math.min(last, index);
    const into = Math.max(0, this.#scrollTop - y);
    return Math.min(last, index + Math.floor((into / span) * remaining));
  }

  #follow(): void {
    if (!this.#stick || this.lifecycle !== "mounted" || this.#followTimer !== undefined) return;
    this.#followTimer = setTimeout(() => {
      this.#followTimer = undefined;
      if (!this.#stick) return;
      // Arm before the command. The renderer says whether an echo is coming;
      // cached content height cannot, because it updates only on scroll events.
      this.#pendingFollowEpoch = this.#stickEpoch;
      let moved = false;
      if (this.#virtual) {
        moved = this.#virtual.scrollToIndex(this.#entries.length - 1);
        if (this.#scrollMoved({ type: "scroll-to-end", id: this.#virtual.id })) moved = true;
      } else if (this.#options.appearance === "transcript")
        moved = this.#scrollMoved({ type: "scroll-to-end", id: this.#output.id });
      else {
        const line = this.#output.childNodes.at(-1);
        if (line)
          moved = this.#scrollMoved({ type: "scroll-into-view", id: line.id, block: "nearest" });
      }
      // A synchronous echo may already have consumed the epoch.
      if (!moved) this.#pendingFollowEpoch = null;
    }, 0);
  }
}
