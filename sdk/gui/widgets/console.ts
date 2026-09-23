import type { MenuHandle } from "../menu.ts";
import type { RenderCommand } from "../../platform/renderer/types.ts";
import { signal } from "../reactive.ts";
import { Box } from "./box.ts";
import { Input } from "./input.ts";
import { Span } from "./span.ts";
import { VirtualList } from "./virtual-list.ts";
import { accentColor, foregroundColor, inputColor, warningColor } from "./widget.ts";

export type ConsoleEntryKind = "stdout" | "result" | "error" | "input" | "info";
export interface ConsoleEntry {
  readonly kind: ConsoleEntryKind;
  readonly text: string;
  /** An app-defined target (an error's source line, say). A linked entry is
   *  clickable, and `onLinkActivate` reports the entry back. */
  readonly link?: string;
}
export interface ConsoleSubmission {
  readonly line: string;
}
export interface ConsoleOptions {
  /** A read-only print sink has no prompt, history keys, or focus target. */
  readonly prompt?: false | { readonly placeholder?: string };
  /** Code uses the monospace face; transcript uses the desktop UI face. */
  readonly appearance?: "code" | "transcript";
  /** Omit to retain the whole session, as both original consumers did. */
  readonly maxScrollback?: number;
}

const BATCH_SIZE = 128;
const VIRTUAL_THRESHOLD = 256;
const ROW_ESTIMATE = 19.5;

/** An output transcript and optional command line. Evaluation, continuation
 * parsing, and persistence belong to the caller. Tab is deliberately untouched. */
export class Console extends Box {
  readonly #entries: ConsoleEntry[] = [];
  #pending: ConsoleEntry[] = [];
  #pendingIndex = 0;
  readonly #source = signal<readonly ConsoleEntry[]>([]);
  readonly #output = new Box();
  readonly #prompt: Input | null;
  readonly #promptLabel = new Span(">");
  readonly #subscribers: Array<(event: ConsoleSubmission) => void> = [];
  readonly #historySubscribers: Array<(history: readonly string[]) => void> = [];
  readonly #linkSubscribers: Array<(entry: ConsoleEntry) => void> = [];
  readonly #options: ConsoleOptions;
  #virtual: VirtualList<ConsoleEntry> | null = null;
  #history: string[] = [];
  #recordHistory = true;
  #copyMenu: MenuHandle | null = null;
  #cursor = 0;
  #draft = "";
  #stick = true;
  #scrollTop = 0;
  /** Last scroll sample's content height. Used only to map a detached reader's
   *  place onto a virtual row when the transcript crosses the threshold. */
  #scrollExtent = 0;
  /** Measured row heights aligned with `#entries`, before and after virtualization. */
  #rowHeights: number[] = [];
  readonly #padY: number;
  #timer: ReturnType<typeof setTimeout> | undefined;
  #followTimer: ReturnType<typeof setTimeout> | undefined;

  constructor(options: ConsoleOptions = {}) {
    super();
    this.#options = options;
    const transcript = options.appearance === "transcript";
    this.#padY = transcript ? 6 : 8;
    this.flexCol().grow().minH(0).clip();
    this.#output
      .grow()
      .minH(0)
      .scrollY()
      .selectable()
      .padX(transcript ? 8 : 10)
      .padY(this.#padY)
      .size(transcript ? 15 : 13)
      .lineHeight(transcript ? 1.3 : 1.5)
      .preWrap()
      .wordBreak("break-word")
      .color(foregroundColor())
      .semantics({ label: "Console output" });
    if (transcript) this.#output.bg(inputColor());
    else this.#output.codeFont();
    this.#observeScroll(this.#output);
    this.#output.onContextPress(({ clientX, clientY }) => {
      void this.#openCopyMenu(clientX, clientY);
      return { type: "consume" };
    });
    this.child(this.#output);
    this.#prompt =
      options.prompt === false
        ? null
        : new Input()
            .grow()
            .minW(0)
            .h(24)
            .padX(6)
            .padY(4)
            .color(foregroundColor(0.9))
            .size(14)
            .letterSpacing(0.03)
            .focusStyle((s) => s.outline(accentColor(0.6), 1, -1))
            .placeholder(options.prompt?.placeholder ?? "Enter a command…")
            .onEnter((line) => this.#submit(line))
            .onKey((event) => {
              if (
                event.kind !== "down" ||
                event.composing ||
                event.modifiers.shift ||
                event.modifiers.ctrl ||
                event.modifiers.meta ||
                event.modifiers.alt
              )
                return;
              if (event.key !== "ArrowUp" && event.key !== "ArrowDown") return;
              const prompt = this.#prompt!;
              const value = prompt.getValue();
              const selection = prompt.getSelection();
              if (!selection || selection.from !== selection.to) return;
              if (event.key === "ArrowUp" && value.slice(0, selection.from).includes("\n")) return;
              if (event.key === "ArrowDown" && value.slice(selection.to).includes("\n")) return;
              if (!this.#history.length) return;
              if (event.key === "ArrowUp") {
                if (this.#cursor === this.#history.length) this.#draft = value;
                this.#cursor = Math.max(0, this.#cursor - 1);
              } else {
                if (this.#cursor === this.#history.length) return;
                this.#cursor++;
              }
              const recalled = this.#history[this.#cursor] ?? this.#draft;
              prompt.value(recalled).setSelectionRange(recalled.length, recalled.length);
              return { type: "consume" };
            });
    if (this.#prompt) {
      // What is typed at a code console's prompt is code, like its output.
      if (!transcript) this.#prompt.codeFont().size(13);
      this.#promptLabel.codeFont().size(13).color(accentColor());
      this.child(
        new Box()
          .flexRow()
          .items("center")
          .gap(6)
          .padT(4)
          .padX(10)
          .padB(6)
          .borderTop(foregroundColor(0.12), 1, "dashed")
          .bg(foregroundColor(0.03))
          .children([this.#promptLabel, this.#prompt]),
      );
    }
    this.afterMount(() => this.#schedule());
    this.own(() => {
      clearTimeout(this.#timer);
      clearTimeout(this.#followTimer);
      this.#copyMenu?.close();
    });
  }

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
    const { openContextMenu } = await import("../menu.ts");
    if (this.lifecycle !== "mounted") return;
    this.#copyMenu?.close();
    this.#copyMenu = openContextMenu(
      x,
      y,
      [
        {
          label: "Copy All Output",
          action: () => {
            this.copyOutput();
          },
        },
      ],
      this.requireEnvironment(),
    );
  }

  onSubmit(handler: (event: ConsoleSubmission) => void): this {
    this.#subscribers.push(handler);
    return this;
  }

  /** A busy evaluator can still receive/echo submissions without saving them. */
  /** A linked entry (`ConsoleEntry.link`) was clicked. */
  onLinkActivate(handler: (entry: ConsoleEntry) => void): this {
    this.#linkSubscribers.push(handler);
    return this;
  }

  recordHistory(enabled: boolean): this {
    this.#recordHistory = enabled;
    return this;
  }

  getHistory(): readonly string[] {
    return Object.freeze([...this.#history]);
  }

  setHistory(history: readonly string[]): this {
    this.#history = [...history];
    this.#cursor = this.#history.length;
    this.#draft = "";
    return this;
  }

  onHistoryChange(handler: (history: readonly string[]) => void): this {
    this.#historySubscribers.push(handler);
    return this;
  }

  focusPrompt(): this {
    if (this.#prompt) this.afterMount(() => this.#prompt?.focus());
    return this;
  }

  continuation(value: boolean): this {
    this.#promptLabel.text(value ? "…" : ">").color(value ? foregroundColor(0.45) : accentColor());
    return this;
  }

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

  #submit(line: string): void {
    this.#prompt!.clear();
    if (this.#recordHistory && line.trim() && this.#history.at(-1) !== line) {
      this.#history.push(line);
      for (const handler of this.#historySubscribers) handler(this.getHistory());
    }
    // The prompt was cleared. A busy submit does not record the line, but it
    // must still leave Up/Down at the empty field or the next draft is dropped.
    this.#cursor = this.#history.length;
    this.#draft = "";
    const event = Object.freeze({ line });
    for (const handler of this.#subscribers) handler(event);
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

  #observeScroll(output: Box | VirtualList<ConsoleEntry>): void {
    // Per scroller. The padded output box must not overwrite the virtual list.
    let viewportHeight = 0;
    let contentHeight = 0;
    output.onResize(({ id, height }) => {
      if (id !== output.id) return;
      viewportHeight = height;
    });
    output.onWheelEvent((event) => {
      if (event.deltaY < 0) this.#releaseFollow();
    });
    output.onKeyEvent((event) => {
      if (event.kind === "down" && ["PageUp", "Home", "ArrowUp"].includes(event.key))
        this.#releaseFollow();
    });
    output.onScrollEvent(({ id, top, height }) => {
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
    if (entry.kind === "input") line.color(accentColor());
    else if (entry.kind === "error") line.color(transcript ? accentColor() : warningColor());
    else if (entry.kind === "info") line.color(foregroundColor(0.55)).italic();
    else line.color(foregroundColor(transcript ? 0.9 : 0.95));
    if (entry.link !== undefined) {
      line
        .cursor("pointer")
        .hover((s) => s.underline())
        .onClick(() => {
          for (const fn of this.#linkSubscribers) fn(entry);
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
        this.#virtual = new VirtualList(
          this.#source,
          { estimateSize: ROW_ESTIMATE, measureRows: true },
          (entry) => this.#line(entry.get()),
        )
          .grow()
          .minH(0)
          .selectable()
          .onContentHeightChange(() => this.#follow());
        this.#observeScroll(this.#virtual);
        this.#output.replaceChildren([this.#virtual]).flexCol().clip();
        for (const child of stale) if (child.lifecycle !== "disposed") child.dispose();
        this.#source.set([...this.#entries]);
        if (!this.#stick) {
          // The scroll sample describes the transcript before this batch. Counting
          // the new lines makes the fractional fallback jump forward.
          const laidOut = this.#entries.length - batch.length;
          this.#virtual.restoreTop(this.#visibleIndex(laidOut), this.#rowHeights);
        }
      } else if (this.#virtual) this.#source.set([...this.#entries]);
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
