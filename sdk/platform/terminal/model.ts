import { itemAt } from "../../std/array.ts";
import { terminalLinks } from "./links.ts";
import { kittyPlaceholder } from "./kitty-placeholders.ts";
import { Ghostty, trackPoint, typedTerminal, type Vt } from "../vendors/ghostty-vt.ts";
import type {
  TerminalConsoleState,
  InteractiveTerminalState,
} from "../renderer/terminal-surface-contract.ts";
import { TerminalKeyEncoder, type TerminalKeyModes } from "./key-encoder.ts";
import {
  createProtocolWriter,
  createTerminalProtocol,
  encodeMouse,
  mouseTrackingMode,
} from "./term-protocol.ts";
import { ScrollbackSearch } from "./scrollback-search.ts";
import { isInteractiveTerminal } from "./options.ts";
import type {
  TerminalCell,
  TerminalColors,
  TerminalGrid,
  TerminalInput,
  TerminalOutput,
  TerminalPoint,
  TerminalSelection,
  TerminalImage,
  TerminalImagePlacement,
} from "./grid.ts";

const enc = new TextEncoder();
const rgb = (c: { r: number | undefined; g: number | undefined; b: number | undefined }) => {
  if (c.r === undefined || c.g === undefined || c.b === undefined)
    throw new Error("Terminal color is missing an RGB channel");
  return (c.r << 16) | (c.g << 8) | c.b;
};
const compare = (a: TerminalPoint, b: TerminalPoint) => a.row - b.row || a.column - b.column;

/** One byte stream, one VT and one selection. Runs headless in a worker. */
export class TerminalModel {
  readonly vt: Vt;
  readonly #encoder: TerminalKeyEncoder;
  readonly #protocol: ReturnType<typeof createTerminalProtocol>;
  readonly #write: (bytes: Uint8Array) => void;
  readonly #search: ScrollbackSearch;
  readonly #marks = new Map<number, ReturnType<typeof trackPoint>>();
  #top: number | null = null;
  #topPin: ReturnType<typeof trackPoint> | null = null;
  #scroll(line: number | null) {
    this.#topPin?.dispose();
    this.#topPin = null;
    const history = this.vt.getScrollbackLength();
    this.#top = line === null || line >= history ? null : Math.max(0, line);
    if (this.#top !== null && !this.vt.isAlternateScreen())
      this.#topPin = trackPoint(this.vt, this.#top);
  }
  #syncTop() {
    if (this.#topPin && !this.vt.isAlternateScreen()) this.#top = this.#topPin.read()?.row ?? 0;
  }

  #selection: TerminalSelection | null = null;
  #selectionPins: {
    anchor: ReturnType<typeof trackPoint>;
    focus: ReturnType<typeof trackPoint>;
    anchorAfter: boolean;
    focusAfter: boolean;
  } | null = null;
  #clearSelection() {
    this.#selection = null;
    this.#selectionPins?.anchor.dispose();
    this.#selectionPins?.focus.dispose();
    this.#selectionPins = null;
  }
  #syncSelection() {
    const pins = this.#selectionPins;
    if (!pins) return;
    const anchor = pins.anchor.read(),
      focus = pins.focus.read();
    if (!anchor || !focus || this.vt.isAlternateScreen()) {
      this.#cancelDrag();
      this.#clearSelection();
      return;
    }
    this.#select(
      { ...anchor, column: anchor.column + (pins.anchorAfter ? 1 : 0) },
      { ...focus, column: focus.column + (pins.focusAfter ? 1 : 0) },
    );
  }

  #anchor: TerminalPoint | null = null;
  #autoScroll: ReturnType<typeof setTimeout> | undefined;
  #stopAutoScroll() {
    clearTimeout(this.#autoScroll);
    this.#autoScroll = undefined;
  }
  #cancelDrag() {
    this.#stopAutoScroll();
    this.#anchor = null;
  }
  #click: { point: TerminalPoint; time: number; count: number } | null = null;
  #prevByte = 0;
  #cellWidth: number;
  #cellHeight: number;
  #disposed = false;
  readonly #convertEol: boolean;
  readonly #blink: boolean;
  constructor(
    ghostty: InstanceType<typeof Ghostty>,
    init: Omit<Extract<TerminalInput, { type: "init" }>, "options"> & {
      readonly options: Partial<TerminalConsoleState> | InteractiveTerminalState;
    },
    readonly emit: (event: TerminalOutput) => unknown,
    readonly changed: () => void,
  ) {
    const interactive = isInteractiveTerminal(init.options);
    this.vt = typedTerminal(
      ghostty.createTerminal(init.cols, init.rows, {
        scrollbackLimit: interactive ? 2000 : (init.options.scrollback ?? 1000),
      }),
    );
    this.#encoder = new TerminalKeyEncoder(ghostty);
    this.#convertEol = interactive || (init.options.convertEol ?? false);
    this.#blink = init.options.cursorBlink ?? interactive;
    this.#cellWidth = init.cellWidth;
    this.#cellHeight = init.cellHeight;
    this.vt.setCellPixelSize(init.cellWidth, init.cellHeight);
    this.colors(init.colors);
    this.#protocol = createTerminalProtocol({
      title: (title) => {
        if (interactive) emit({ type: "title", title });
      },
      cwd: (path) => {
        if (interactive) emit({ type: "cwd", path });
      },
      clipboard: (text) => {
        if (interactive) emit({ type: "clipboard", text });
      },
      notify: (notification) => {
        if (interactive) emit({ type: "notification", notification });
      },
      bell: () => {
        if (interactive) emit({ type: "bell" });
      },
      prompt: () => {
        if (!interactive || this.vt.isAlternateScreen()) return null;
        this.#syncMarks();
        const line = this.vt.getScrollbackLength() + this.vt.getCursor().y;
        return { line, track: (id: number) => this.#marks.set(id, trackPoint(this.vt, line)) };
      },
    });
    this.#write = createProtocolWriter((bytes) => {
      this.vt.write(bytes);
    }, this.#protocol);
    this.#search = new ScrollbackSearch({
      buffer: () => ({
        length: this.vt.getScrollbackLength() + this.vt.rows,
        getLine: (row) => {
          const cells = this.#line(row);
          const history = this.vt.getScrollbackLength();
          return {
            length: cells.length,
            isWrapped:
              row > 0 &&
              (row < history
                ? this.vt.isScrollbackRowWrapped(row)
                : this.vt.isRowWrapped(row - history)),
            getCell: (column) => {
              const cell = itemAt(cells, column);
              return cell ? { getChars: () => cell.text, getWidth: () => cell.width } : undefined;
            },
          };
        },
      }),
      cols: () => this.vt.cols,
      top: () => this.top,
      select: (match) => {
        this.#select(
          { row: match.row, column: match.column },
          {
            row: match.row + Math.floor((match.column + match.length) / this.vt.cols),
            column: (match.column + match.length) % this.vt.cols,
          },
        );
      },
      clear: () => {
        this.#clearSelection();
        this.invalidate();
      },
      reveal: (row) => {
        this.#scroll(row);
        this.invalidate();
      },
      result: (result) => emit({ type: "search", result }),
    });
  }
  #syncTimer: ReturnType<typeof setTimeout> | null = null;
  #syncExpired = false;
  invalidate() {
    if (this.vt.getMode(2026)) {
      if (this.#syncExpired) this.changed();
      else if (this.#syncTimer === null)
        this.#syncTimer = setTimeout(() => {
          this.#syncTimer = null;
          this.#syncExpired = true;
          this.changed();
        }, 1000);
      return;
    }
    if (this.#syncTimer !== null) clearTimeout(this.#syncTimer);
    this.#syncTimer = null;
    this.#syncExpired = false;
    this.changed();
  }
  get top(): number {
    return this.vt.isAlternateScreen()
      ? 0
      : Math.min(this.#top ?? this.vt.getScrollbackLength(), this.vt.getScrollbackLength());
  }
  #selectionBackground = 0;
  colors(colors: TerminalColors) {
    this.#selectionBackground = [16, 8, 0].reduce(
      (result, shift) =>
        result |
        (Math.round(
          ((colors.cursor >> shift) & 255) * 0.3 + ((colors.background >> shift) & 255) * 0.7,
        ) <<
          shift),
      0,
    );
    this.vt.setColors({
      fgColor: colors.foreground,
      bgColor: colors.background,
      cursorColor: colors.cursor,
      palette: [...colors.palette],
    });
  }
  #syncMarks() {
    const ids = new Set(this.#protocol.marks.ids());
    for (const [id, ref] of this.#marks)
      if (!ids.has(id)) {
        ref.dispose();
        this.#marks.delete(id);
      }
    this.#protocol.marks.relocate(
      [...this.#marks].map(([id, ref]) => ({ id, line: ref.read()?.row ?? null })),
    );
  }
  readonly #cells = new Map<string, TerminalCell>();
  #cell(
    cell: ReturnType<Vt["getViewport"]>[number],
    row: number,
    column: number,
    history: number,
  ): TerminalCell {
    const colors = this.#colors;
    const value: TerminalCell = {
      text: cell.grapheme_len
        ? row < history
          ? this.vt.getScrollbackGraphemeString(row, column)
          : this.vt.getGraphemeString(row - history, column)
        : String.fromCodePoint(cell.codepoint || 32),
      width: cell.width,
      foreground: cell.fgIsDefault
        ? colors.foreground
        : (cell.fg_r << 16) | (cell.fg_g << 8) | cell.fg_b,
      background: cell.bgIsDefault
        ? colors.background
        : (cell.bg_r << 16) | (cell.bg_g << 8) | cell.bg_b,
      foregroundDefault: cell.fgIsDefault,
      backgroundDefault: cell.bgIsDefault,
      flags: cell.flags,
      link: cell.hyperlink_id
        ? row < history
          ? this.vt.getScrollbackHyperlinkUri(row, column)
          : this.vt.getHyperlinkUri(row - history, column)
        : null,
    };
    const key = `${value.text}:${String(value.width)}:${String(value.foreground)}:${String(value.background)}:${String(value.flags)}:${String(value.foregroundDefault)}:${String(value.backgroundDefault)}:${String(value.link)}`;
    const cached = this.#cells.get(key);
    if (cached) return cached;
    if (this.#cells.size >= 8192) this.#cells.clear();
    this.#cells.set(key, value);
    return value;
  }
  #colors = { foreground: 0xffffff, background: 0, cursor: 0xffffff };
  #line(row: number, viewport?: ReturnType<Vt["getViewport"]>): TerminalCell[] {
    const history = this.vt.getScrollbackLength();
    const cells =
      row < history
        ? this.vt.getScrollbackLine(row)
        : viewport
          ? viewport.slice((row - history) * this.vt.cols, (row - history + 1) * this.vt.cols)
          : this.vt.readGridLine(0, row - history);
    return (cells ?? []).map((cell: ReturnType<Vt["getViewport"]>[number], column: number) =>
      this.#cell(cell, row, column, history),
    );
  }
  #select(anchor: TerminalPoint, focus: TerminalPoint) {
    this.#clearSelection();
    const limit = this.vt.getScrollbackLength() + this.vt.rows - 1;
    const clamp = (p: TerminalPoint) => ({
      row: Math.max(0, Math.min(limit, p.row)),
      column: Math.max(0, Math.min(this.vt.cols, p.column)),
    });
    anchor = clamp(anchor);
    focus = clamp(focus);
    this.#selectionPins = {
      anchor: trackPoint(this.vt, anchor.row, Math.min(anchor.column, this.vt.cols - 1)),
      focus: trackPoint(this.vt, focus.row, Math.min(focus.column, this.vt.cols - 1)),
      anchorAfter: anchor.column === this.vt.cols,
      focusAfter: focus.column === this.vt.cols,
    };
    const [start, end] = compare(anchor, focus) <= 0 ? [anchor, focus] : [focus, anchor];
    let text = "";
    const history = this.vt.getScrollbackLength();
    const viewport = this.vt.getViewport();
    for (let row = start.row; row <= end.row; row++) {
      const cells = this.#line(row, viewport);
      const from = row === start.row ? start.column : 0;
      const to = row === end.row ? end.column : cells.length;
      const value = cells
        .slice(from, to)
        .filter((c) => c.width)
        .map((c) => c.text)
        .join("");
      const wrapped =
        row + 1 < history
          ? this.vt.isScrollbackRowWrapped(row + 1)
          : this.vt.isRowWrapped(row + 1 - history);
      text +=
        !wrapped && (row < end.row || to === cells.length)
          ? value.trimEnd() + (row < end.row ? "\n" : "")
          : value;
    }
    this.#selection = { anchor, focus, text };
    this.invalidate();
  }
  input(input: Exclude<TerminalInput, { type: "init" }>) {
    if (this.#disposed) return;
    switch (input.type) {
      case "write": {
        let bytes = input.bytes;
        if (this.#convertEol) {
          const out = new Uint8Array(bytes.length * 2);
          let j = 0;
          for (const b of bytes) {
            if (b === 10 && this.#prevByte !== 13) out[j++] = 13;
            out[j++] = b;
            this.#prevByte = b;
          }
          bytes = out.subarray(0, j);
        }
        this.#write(bytes);
        this.#syncTop();
        this.#syncSelection();
        this.#syncMarks();
        this.#search.invalidate();
        const response = this.vt.readResponse();
        if (response) this.emit({ type: "data", bytes: enc.encode(response) });
        break;
      }
      case "resize":
        this.#cancelDrag();
        this.vt.setCellPixelSize(input.cellWidth, input.cellHeight);
        this.vt.resize(input.cols, input.rows);
        this.#cellWidth = input.cellWidth;
        this.#cellHeight = input.cellHeight;
        this.#syncTop();
        this.#syncSelection();
        this.#syncMarks();
        this.#search.invalidate();
        break;
      case "colors":
        this.colors(input.colors);
        break;
      case "scroll":
        this.#scroll(input.line);
        break;
      case "select":
        this.#select(input.anchor, input.focus);
        break;
      case "select-unit": {
        const cells = this.#line(input.point.row);
        let start = 0,
          end = cells.length;
        if (input.unit === "word") {
          start = Math.max(0, Math.min(cells.length - 1, input.point.column));
          end = start + 1;
          const kind = (text: string) =>
            /\s/u.test(text) ? 0 : /[\p{L}\p{N}_]/u.test(text) ? 1 : 2;
          const selected = kind(cells[start]?.text ?? " ");
          while (start > 0) {
            const previous = cells[start - 1];
            if (!previous || kind(previous.text) !== selected) break;
            start--;
          }
          while (end < cells.length) {
            const next = cells[end];
            if (!next || kind(next.text) !== selected) break;
            end++;
          }
        }
        this.#select(
          { row: input.point.row, column: start },
          { row: input.point.row, column: end },
        );
        break;
      }
      case "clear-selection":
        this.#cancelDrag();
        this.#scroll(null);
        this.#clearSelection();
        break;
      case "search":
        this.#search.search(input.query, input.direction);
        return;
      case "focus":
        if (!input.focused) this.#cancelDrag();
        if (this.vt.hasFocusEvents())
          this.emit({ type: "data", bytes: enc.encode(input.focused ? "\x1b[I" : "\x1b[O") });
        return;
      case "text":
        this.#send(
          enc.encode(
            input.paste && this.vt.hasBracketedPaste()
              ? "\x1b[200~" + input.text + "\x1b[201~"
              : input.text,
          ),
        );
        break;
      case "key": {
        const bytes = this.#encoder.encode(input.key, this.keyModes());
        if (bytes.length) this.#send(bytes);
        return;
      }
      case "pointer": {
        this.#stopAutoScroll();
        if (input.kind === "cancel") {
          this.#anchor = null;
          this.#click = null;
          return;
        }
        if (input.kind === "move" && input.button !== 0) this.#anchor = null;
        const row = Math.max(0, Math.min(this.vt.rows - 1, input.row));
        const mode = mouseTrackingMode((m) => this.vt.getMode(m));
        if (mode && !input.shift) {
          this.#anchor = null;
          if (input.kind !== "move" || mode === 1003 || (mode === 1002 && input.button !== 3))
            this.emit({
              type: "data",
              bytes: encodeMouse({
                ...input,
                type: input.kind,
                col: input.column + 1,
                row: row + 1,
                sgr: this.vt.getMode(1006),
              }),
            });
          return;
        }
        if (input.kind === "wheel") {
          if (this.vt.isAlternateScreen())
            this.#send(enc.encode(input.button === 64 ? "\x1b[A" : "\x1b[B"));
          else {
            this.#scroll(this.top + (input.button === 64 ? -3 : 3));
          }
        } else if (input.kind === "down") {
          if (input.button !== 0) return;
          const point = { row: this.top + row, column: input.column };
          const time = input.time ?? performance.now();
          const previous = this.#click;
          const count =
            previous && time - previous.time < 500 && compare(previous.point, point) === 0
              ? (previous.count % 3) + 1
              : 1;
          this.#click = { point, time, count };
          this.#anchor = count === 1 ? point : null;
          if (count === 1) this.#select(point, point);
          else this.input({ type: "select-unit", point, unit: count === 2 ? "word" : "line" });
        } else if (this.#anchor && (input.kind === "move" || input.button === 0)) {
          const distance = input.row < 0 ? input.row : input.row - (this.vt.rows - 1);
          const outside = input.row !== row && !this.vt.isAlternateScreen();
          if (outside && input.kind === "move")
            this.#scroll(this.top + Math.sign(distance) * Math.min(10, Math.abs(distance)));
          this.#anchor = this.#selection?.anchor ?? this.#anchor;
          this.#select(this.#anchor, { row: this.top + row, column: input.column });
          if (input.kind === "up") this.#anchor = null;
          else if (
            outside &&
            ((distance < 0 && this.top > 0) ||
              (distance > 0 && this.top < this.vt.getScrollbackLength()))
          )
            this.#autoScroll = setTimeout(() => {
              this.input(input);
            }, 50);
        }
        break;
      }
    }
    this.invalidate();
  }
  #send(bytes: Uint8Array) {
    this.#cancelDrag();
    const changed = this.#top !== null || this.#selection !== null;
    this.#scroll(null);
    this.#clearSelection();
    if (changed) this.invalidate();
    this.emit({ type: "data", bytes });
  }
  keyModes(): TerminalKeyModes {
    return {
      applicationCursor: this.vt.getMode(1),
      applicationKeypad: this.vt.getMode(66),
      kittyFlags: this.vt.tGetU8(8),
    };
  }
  #image(graphics: number, id: number): TerminalImage | null {
    const image = this.vt.getKittyImagePixels(graphics, id);
    if (!image) return null;
    let cached = this.#images.get(id);
    if (cached?.generation !== image.generation) {
      let pixels = image.data.slice();
      const count = image.width * image.height;
      if (pixels.length !== count * 4) {
        const channels = pixels.length / count;
        if (![1, 2, 3].includes(channels)) return null;
        const rgba = new Uint8Array(count * 4);
        for (let i = 0, j = 0; i < pixels.length; i += channels, j += 4) {
          const first = pixels[i];
          if (first === undefined) return null;
          const second = pixels[i + 1];
          const third = pixels[i + 2];
          if (channels === 3) {
            if (second === undefined || third === undefined) return null;
            rgba[j] = first;
            rgba[j + 1] = second;
            rgba[j + 2] = third;
            rgba[j + 3] = 255;
          } else if (channels === 2) {
            if (second === undefined) return null;
            rgba[j] = first;
            rgba[j + 1] = first;
            rgba[j + 2] = first;
            rgba[j + 3] = second;
          } else {
            rgba[j] = first;
            rgba[j + 1] = first;
            rgba[j + 2] = first;
            rgba[j + 3] = 255;
          }
        }
        pixels = rgba;
      }
      cached = {
        id,
        generation: image.generation,
        width: image.width,
        height: image.height,
        pixels,
      };
      this.#images.set(id, cached);
    }
    return cached;
  }
  #previous: TerminalGrid | null = null;
  #hasLinks = false;
  #plainLines: (readonly TerminalCell[])[] = [];
  readonly #images = new Map<number, TerminalImage>();
  snapshot(): TerminalGrid {
    const vt = this.vt;
    const colors = vt.getColors();
    this.#colors = {
      foreground: rgb(colors.foreground),
      background: rgb(colors.background),
      cursor: rgb(colors.cursor ?? colors.foreground),
    };
    const history = vt.getScrollbackLength();
    const cursor = vt.getCursor();
    const before = this.#previous;
    const top = this.top;
    const unchanged =
      before &&
      before.cols === vt.cols &&
      before.rows === vt.rows &&
      before.top === top &&
      before.scrollback === history &&
      before.foreground === this.#colors.foreground &&
      before.background === this.#colors.background &&
      before.alternate === vt.isAlternateScreen();
    const lines = Array.from({ length: vt.rows }, (_, y) => {
      const cachedLine = this.#plainLines[y];
      return unchanged && cachedLine && top === history && !vt.isRowDirty(y)
        ? cachedLine
        : this.#line(top + y);
    });
    const linkCandidate =
      this.#hasLinks ||
      lines.some(
        (line, row) =>
          line !== this.#plainLines[row] && line.some((cell) => cell.text.includes(":")),
      );
    this.#plainLines = lines.slice();
    if (linkCandidate)
      this.#hasLinks = terminalLinks(lines, (row) =>
        top + row < history
          ? vt.isScrollbackRowWrapped(top + row)
          : vt.isRowWrapped(top + row - history),
      );
    vt.clearDirty();
    const images: TerminalImage[] = [];
    const placements: TerminalImagePlacement[] = [];
    const graphics = vt.getKittyGraphics();
    if (graphics) {
      const virtual = new Map<number, { gridCols: number; gridRows: number }>();
      const seen = new Set<number>();
      for (const p of vt.iterPlacements(graphics, false)) {
        if (p.isVirtual) {
          virtual.set(p.imageId, p);
          continue;
        }
        const y = (p.viewportRow + history - this.top) * this.#cellHeight + p.yOffset;
        if (y + p.pixelHeight < 0 || y > vt.rows * this.#cellHeight) continue;
        if (!seen.has(p.imageId)) {
          const image = this.#image(graphics, p.imageId);
          if (image) images.push(image);
          seen.add(p.imageId);
        }
        placements.push({
          image: p.imageId,
          x: p.viewportCol * this.#cellWidth + p.xOffset,
          y,
          width: p.pixelWidth,
          height: p.pixelHeight,
          sourceX: p.sourceX,
          sourceY: p.sourceY,
          sourceWidth: p.sourceWidth,
          sourceHeight: p.sourceHeight,
          z: p.z,
        });
      }
      if (virtual.size)
        for (let row = 0; row < lines.length; row++) {
          const sourceLine = lines[row];
          if (!sourceLine) continue;
          const line = [...sourceLine];
          for (let column = 0; column < line.length; column++) {
            const cell = line[column];
            if (!cell) continue;
            const part = kittyPlaceholder(cell.text, cell.foreground);
            if (!part) continue;
            const placement = virtual.get(part.image);
            if (!placement || !placement.gridCols || !placement.gridRows) continue;
            const image = this.#image(graphics, part.image);
            if (!image) continue;
            if (!seen.has(part.image)) {
              images.push(image);
              seen.add(part.image);
            }
            const width = image.width / placement.gridCols,
              height = image.height / placement.gridRows;
            placements.push({
              image: part.image,
              x: column * this.#cellWidth,
              y: row * this.#cellHeight,
              width: this.#cellWidth,
              height: this.#cellHeight,
              sourceX: part.column * width,
              sourceY: part.row * height,
              sourceWidth: width,
              sourceHeight: height,
              z: 0,
            });
            line[column] = { ...cell, image: true };
          }
          lines[row] = line;
        }
    }
    const imageIds = new Set(images.map((i) => i.id));
    for (const id of this.#images.keys()) if (!imageIds.has(id)) this.#images.delete(id);
    const grid: TerminalGrid = {
      keyModes: this.keyModes(),
      cols: vt.cols,
      rows: vt.rows,
      lines,
      top: this.top,
      scrollback: history,
      cellWidth: this.#cellWidth,
      cellHeight: this.#cellHeight,
      ...this.#colors,
      cursorColor: this.#colors.cursor,
      selectionBackground: this.#selectionBackground,
      cursor: {
        column: cursor.x,
        row: history + cursor.y - this.top,
        visible: cursor.visible && cursor.viewportY >= 0,
        blinking: this.#blink && cursor.blinking,
        style: cursor.style as "block" | "bar" | "underline",
      },
      selection: this.#selection,
      marks: this.#protocol.marks.list(),
      alternate: vt.isAlternateScreen(),
      images,
      placements,
    };
    this.#previous = grid;
    return grid;
  }
  dispose() {
    if (this.#disposed) return;
    this.#disposed = true;
    this.#cancelDrag();
    if (this.#syncTimer !== null) clearTimeout(this.#syncTimer);
    this.#syncTimer = null;
    this.#topPin?.dispose();
    this.#topPin = null;
    this.#search.dispose();
    this.#clearSelection();
    for (const ref of this.#marks.values()) ref.dispose();
    this.#marks.clear();
    this.#encoder.dispose();
    this.vt.free();
  }
}
