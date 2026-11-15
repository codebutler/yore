import type { WidgetId } from "../renderer/types.ts";
export type TerminalSessionId = WidgetId | symbol;
import { loadTerminalKeyEncoder, type TerminalKeyEncoder } from "./key-encoder.ts";
import { terminalWorkerService } from "./worker-service.ts";
import type { HostWorker, OwnedHostWorker } from "../host-worker.ts";
import { terminalFontSize } from "../font-assets.ts";
import { isInteractiveTerminal } from "./options.ts";
import type {
  TerminalSurfaceState,
  TerminalSurfaceAction,
  TerminalSurfaceSize,
  TerminalMark,
  TerminalViewport,
} from "../renderer/terminal-surface-contract.ts";
import type {
  TerminalColors,
  TerminalGrid,
  TerminalInput,
  TerminalOutput,
  TerminalCell,
  TerminalImage,
} from "./grid.ts";
import type { TerminalSurfaceEvents } from "./events.ts";

/** Thin async owner. Both painters see the same closed snapshots and operations. */
export class TerminalSession {
  /** A console's own size, or the system monospace face's terminal size,
   *  which follows a change of face. */
  get fontSize(): number {
    return isInteractiveTerminal(this.options) ? terminalFontSize() : this.options.fontSize;
  }
  readonly worker: HostWorker<{ serial: number; input: TerminalInput }, TerminalOutput>;
  readonly #owned: OwnedHostWorker<{ serial: number; input: TerminalInput }, TerminalOutput>;
  grid: TerminalGrid | null = null;
  size: TerminalSurfaceSize = { cols: 80, rows: 24 };
  cellWidth = 8;
  cellHeight = 16;
  #lines: (readonly TerminalCell[])[] = [];
  readonly #images = new Map<number, TerminalImage>();
  #encoder: TerminalKeyEncoder | null = null;
  #serial = 0;
  #written = 0;
  #observed = 0;
  #processed = 0;
  #ready = false;
  #disposed = false;
  #failed = false;
  constructor(
    readonly options: TerminalSurfaceState,
    public events: TerminalSurfaceEvents,
    public paint: (grid: TerminalGrid) => void,
    colors: TerminalColors,
  ) {
    this.#owned = terminalWorkerService.create();
    this.worker = this.#owned.worker;
    this.#owned.signal.addEventListener(
      "abort",
      () => {
        this.#fail("Terminal worker stopped");
      },
      {
        once: true,
      },
    );
    void loadTerminalKeyEncoder()
      .then((encoder) => {
        if (this.#disposed || this.#failed) encoder.dispose();
        else this.#encoder = encoder;
      })
      .catch(() => {});
    this.worker.onMessage((data) => {
      this.#receive(data);
    });
    this.worker.onError((error) => {
      this.#fail(error instanceof Error ? error.message : String(error));
    });
    this.send({
      type: "init",
      options,
      ...this.size,
      cellWidth: this.cellWidth,
      cellHeight: this.cellHeight,
      colors,
    });
  }
  send(input: TerminalInput) {
    if (this.#disposed || this.#failed) return;
    if (
      input.type === "key" &&
      this.#encoder &&
      this.grid &&
      this.#observed >= this.#written &&
      this.#processed >= this.#serial
    ) {
      const bytes = this.#encoder.encode(input.key, this.grid.keyModes);
      if (bytes.length) {
        if (this.grid.selection || this.grid.top !== this.grid.scrollback)
          this.worker.postMessage({ serial: ++this.#serial, input: { type: "clear-selection" } });
        this.events.onData(bytes);
      }
      return;
    }
    const serial = ++this.#serial;
    if (input.type === "write" || input.type === "resize") this.#written = serial;
    this.worker.postMessage({ serial, input });
  }
  resize(cols: number, rows: number, cellWidth: number, cellHeight: number) {
    if (
      cols === this.size.cols &&
      rows === this.size.rows &&
      cellWidth === this.cellWidth &&
      cellHeight === this.cellHeight
    )
      return;
    this.size = { cols, rows };
    this.cellWidth = cellWidth;
    this.cellHeight = cellHeight;
    this.send({ type: "resize", cols, rows, cellWidth, cellHeight });
    if (this.#ready) this.events.onResize(this.size);
  }
  #receive(event: TerminalOutput) {
    if (this.#disposed || this.#failed) return;
    const e = this.events;
    switch (event.type) {
      case "grid": {
        // Resize commands may already be queued. Do not publish geometry from an older frame.
        this.#observed = event.serial;
        this.#processed = event.serial;
        for (const line of event.lines) this.#lines[line.row] = line.cells;
        this.#lines.length = event.grid.rows;
        for (const image of event.images) this.#images.set(image.id, image);
        const ids = new Set(event.grid.imageIds);
        for (const id of this.#images.keys()) if (!ids.has(id)) this.#images.delete(id);
        const grid: TerminalGrid = {
          ...event.grid,
          images: [...this.#images.values()],
          lines: this.#lines.slice(),
        };
        if (grid.cols !== this.size.cols || grid.rows !== this.size.rows) return;
        const previous = this.grid;
        this.grid = grid;
        this.paint(grid);
        if (
          !previous ||
          previous.marks.length !== grid.marks.length ||
          grid.marks.some((mark, i) => {
            const old = previous.marks[i];
            return (
              !old ||
              old.line !== mark.line ||
              old.exit !== mark.exit ||
              old.running !== mark.running
            );
          })
        )
          e.onMarks(grid.marks);
        if (
          !previous ||
          previous.top !== grid.top ||
          previous.rows !== grid.rows ||
          previous.cellHeight !== grid.cellHeight
        )
          e.onViewport(this.viewport());
        if (!this.#ready) {
          this.#ready = true;
          e.onReady({ ...this.size, imageProtocol: "kitty" });
        }
        break;
      }
      case "processed":
        this.#processed = event.serial;
        break;
      case "data":
        e.onData(event.bytes);
        break;
      case "title":
        e.onTitle(event.title);
        break;
      case "cwd":
        e.onCwd(event.path);
        break;
      case "clipboard":
        e.onClipboard(event.text);
        break;
      case "notification":
        e.onNotification(event.notification);
        break;
      case "bell":
        e.onBell();
        break;
      case "search":
        e.onSearch(event.result);
        break;
      case "error":
        this.#fail(event.message);
        break;
    }
  }
  #fail(message: string) {
    if (this.#disposed || this.#failed) return;
    this.#failed = true;
    this.#encoder?.dispose();
    this.#encoder = null;
    void this.#owned.dispose();
    this.events.onError(message);
  }
  viewport(): TerminalViewport {
    return { top: this.grid?.top ?? 0, rows: this.size.rows, cellHeight: this.cellHeight };
  }
  command(
    action: TerminalSurfaceAction,
  ): TerminalSurfaceSize | readonly TerminalMark[] | TerminalViewport | undefined {
    if (action.type === "fit") return this.size;
    if (action.type === "read-marks") return this.grid?.marks ?? [];
    if (action.type === "read-viewport") return this.viewport();
    if (action.type === "scroll-to-line") this.send({ type: "scroll", line: action.line });
    else if (action.type === "write" || action.type === "search") this.send(action);
    return undefined;
  }
  rebind(events: TerminalSurfaceEvents, paint?: (grid: TerminalGrid) => void) {
    if (paint) {
      this.paint = paint;
      queueMicrotask(() => {
        if (!this.#disposed && this.paint === paint && this.grid) paint(this.grid);
      });
    }
    this.events = events;
    if (this.#ready)
      queueMicrotask(() => {
        if (!this.#disposed) this.events.onReady({ ...this.size, imageProtocol: "kitty" });
      });
  }
  dispose() {
    if (this.#disposed) return;
    this.#disposed = true;
    void this.#owned.dispose();
    this.#encoder?.dispose();
    this.#encoder = null;
    this.grid = null;
  }
}

// Retain the session across renderer/root adoption in the same commit. A
// painter owns a subscription, not the lifetime of the byte stream.
const sessions = new Map<TerminalSessionId, { session: TerminalSession; owner: object | null }>();
export function acquireTerminalSession(
  key: TerminalSessionId,
  options: TerminalSurfaceState,
  events: TerminalSurfaceEvents,
  paint: (grid: TerminalGrid) => void,
  colors: TerminalColors,
) {
  const owner = {};
  let entry = sessions.get(key);
  if (entry) {
    entry.owner = owner;
    entry.session.rebind(events, paint);
    entry.session.send({ type: "colors", colors });
  } else {
    entry = { session: new TerminalSession(options, events, paint, colors), owner };
    sessions.set(key, entry);
  }
  const lease = entry;
  return {
    session: lease.session,
    release() {
      if (lease.owner !== owner) return;
      lease.owner = null;
      queueMicrotask(() => {
        if (lease.owner || sessions.get(key) !== lease) return;
        sessions.delete(key);
        lease.session.dispose();
      });
    },
  };
}
