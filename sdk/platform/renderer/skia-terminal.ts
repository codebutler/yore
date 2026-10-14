import { CaretBlink } from "./caret-blink.ts";
import type { SkiaApi, SkiaCanvas, SkiaImage } from "./skia-api.ts";
import type { SkiaText } from "./skia-text.ts";
import type { Rect, RgbColor, TerminalKey, TerminalSurfaceState } from "./types.ts";
import type { TerminalSurfaceEvents } from "../terminal/events.ts";
import {
  acquireTerminalSession,
  type TerminalSession,
  type TerminalSessionId,
} from "../terminal/session.ts";
import { terminalRuns, terminalCursorRun } from "../terminal/paint.ts";
import { ANSI_DARK, ANSI_LIGHT } from "../terminal/palette.ts";
import type { ThemePalette } from "../theme-palette.ts";
const packed = (c: RgbColor) => (c.rgb[0] << 16) | (c.rgb[1] << 8) | c.rgb[2];

/** Native/CanvasKit cell painter. Session policy and VT remain in the worker. */
export class SkiaTerminal {
  readonly session: TerminalSession;
  readonly #release: () => void;
  readonly #blink: CaretBlink;
  readonly #images = new Map<number, { generation: bigint; image: SkiaImage }>();
  #box: Rect = { left: 0, top: 0, right: 0, bottom: 0, width: 0, height: 0 };
  #theme = "";
  focused = false;
  #scrollDrag: number | null = null;
  #pendingKey: TerminalKey | null = null;
  preedit = "";
  get composing() {
    return this.preedit.length > 0;
  }
  constructor(
    readonly kit: SkiaApi,
    readonly text: SkiaText,
    state: TerminalSurfaceState,
    events: TerminalSurfaceEvents,
    invalidate: () => void,
    readonly palette: ThemePalette,
    readonly dark: boolean,
    identity: TerminalSessionId = Symbol(),
  ) {
    this.#blink = new CaretBlink(invalidate);
    const lease = acquireTerminalSession(
      identity,
      state,
      events,
      (grid) => {
        this.#blink.enable(this.focused && grid.cursor.blinking);
        this.#blink.reset();
        invalidate();
      },
      {
        foreground: packed(palette.foreground),
        background: packed(palette.input),
        cursor: packed(palette.accent),
        palette: Object.values(dark ? ANSI_DARK : ANSI_LIGHT).map((hex) =>
          parseInt(hex.slice(1), 16),
        ),
      },
    );
    this.session = lease.session;
    this.#release = lease.release;
  }
  theme(palette: ThemePalette, dark: boolean) {
    const foreground = packed(palette.foreground),
      background = packed(palette.input),
      cursor = packed(palette.accent);
    const key = `${foreground}:${background}:${cursor}:${dark}`;
    if (key === this.#theme) return;
    this.#theme = key;
    this.session.send({
      type: "colors",
      colors: {
        foreground,
        background,
        cursor,
        palette: Object.values(dark ? ANSI_DARK : ANSI_LIGHT).map((hex) =>
          parseInt(hex.slice(1), 16),
        ),
      },
    });
  }
  sync(box: Rect) {
    this.#box = box;
    const size = this.session.fontSize;
    const m = this.text.measure("M", { family: "mono", size, lineHeight: 1 });
    const cw = Math.ceil(m.width),
      ch = Math.ceil(m.height);
    if (box.width > 0 && box.height > 0)
      this.session.resize(
        Math.max(2, Math.floor((box.width - 12) / cw)),
        Math.max(1, Math.floor(box.height / ch)),
        cw,
        ch,
      );
  }
  focus(focused: boolean) {
    this.focused = focused;
    if (!focused) {
      this.#pendingKey = null;
      this.preedit = "";
      this.#scrollDrag = null;
    }
    this.#blink.enable(focused && (this.session.grid?.cursor.blinking ?? false));
    this.session.send({ type: "focus", focused });
  }
  key(key: TerminalKey): boolean {
    if (!this.session.events.onKey(key)) return true;
    if (key.composing || this.composing || key.key === "Dead") return false;
    if (key.kind === "down" && this.#pendingKey?.alt) {
      this.session.send({ type: "key", key: this.#pendingKey });
      this.#pendingKey = null;
    }
    if (key.kind === "down" && (!key.ctrl || key.alt) && !key.meta && [...key.key].length === 1) {
      this.#pendingKey = key;
      return false;
    }
    // Alt may be a layout modifier. If the host produced no text, retain the
    // terminal's Alt shortcut by encoding the press when that key is released.
    if (key.kind === "up" && this.#pendingKey?.code === key.code) {
      if (this.#pendingKey.alt) this.session.send({ type: "key", key: this.#pendingKey });
      this.#pendingKey = null;
    }
    if (key.kind === "down") this.#pendingKey = null;
    this.session.send({ type: "key", key });
    return true;
  }
  textInput(text: string, preedit = false, paste = false) {
    if (preedit) {
      this.preedit = text;
      this.#pendingKey = null;
      return;
    }
    const key = this.#pendingKey;
    this.#pendingKey = null;
    this.preedit = "";
    if (!paste && key && [...text].length === 1)
      this.session.send({ type: "key", key: { ...key, key: text, alt: false, ctrl: false } });
    else this.session.send({ type: "text", text, paste });
  }
  pointer(
    kind: "down" | "up" | "move" | "wheel" | "cancel",
    x: number,
    y: number,
    button: number,
    keys: { shift: boolean; alt: boolean; ctrl: boolean; meta?: boolean },
  ) {
    if (kind === "cancel") {
      this.cancelPointer();
      return;
    }
    x -= this.#box.left;
    y -= this.#box.top;
    const grid = this.session.grid;
    if (grid && grid.scrollback && kind !== "wheel") {
      const h = Math.min(
        this.#box.height,
        Math.max(8, (this.#box.height * grid.rows) / (grid.scrollback + grid.rows)),
      );
      const travel = this.#box.height - h;
      const top = (travel * grid.top) / grid.scrollback;
      if (kind === "down" && button === 0 && x >= this.#box.width - 12)
        this.#scrollDrag = y >= top && y <= top + h ? y - top : h / 2;
      if (this.#scrollDrag !== null) {
        this.session.send({
          type: "scroll",
          line: Math.round(
            (Math.max(0, Math.min(travel, y - this.#scrollDrag)) / Math.max(1, travel)) *
              grid.scrollback,
          ),
        });
        if (kind === "up" && button === 0) this.#scrollDrag = null;
        return;
      }
    }
    if (kind === "up" && (keys.meta || keys.ctrl)) {
      const cell =
        grid?.lines[Math.floor(y / this.session.cellHeight)]?.[
          Math.floor(x / this.session.cellWidth)
        ];
      if (cell?.link) this.session.events.onLink(cell.link);
    }
    this.session.send({
      type: "pointer",
      kind,
      time: performance.now(),
      column: Math.max(
        0,
        Math.min(this.session.size.cols - 1, Math.floor(x / this.session.cellWidth)),
      ),
      row: Math.floor(y / this.session.cellHeight),
      button,
      ...keys,
    });
  }
  cancelPointer() {
    this.#scrollDrag = null;
    this.session.send({
      type: "pointer",
      kind: "cancel",
      column: 0,
      row: 0,
      button: 0,
      shift: false,
      alt: false,
      ctrl: false,
    });
  }
  draw(canvas: SkiaCanvas, box: Rect) {
    this.sync(box);
    const grid = this.session.grid;
    if (!grid) return;
    const kit = this.kit,
      paint = new kit.Paint();
    paint.setAntiAlias(true);
    const color = (c: number, alpha = 1) =>
      kit.Color((c >> 16) & 255, (c >> 8) & 255, c & 255, alpha);
    const rect = (x: number, y: number, w: number, h: number) =>
      kit.XYWHRect(box.left + x, box.top + y, w, h);
    canvas.save();
    canvas.clipRect(
      kit.XYWHRect(box.left, box.top, box.width, box.height),
      kit.ClipOp.Intersect,
      false,
    );
    try {
      paint.setColor(color(grid.background));
      canvas.drawRect(rect(0, 0, box.width, box.height), paint);
      const runs = terminalRuns(grid),
        cw = grid.cellWidth,
        ch = grid.cellHeight;
      const ids = new Set(grid.images.map((i) => i.id));
      for (const [id, entry] of this.#images)
        if (!ids.has(id)) {
          entry.image.delete();
          this.#images.delete(id);
        }
      for (const i of grid.images) {
        if (this.#images.get(i.id)?.generation === i.generation) continue;
        this.#images.get(i.id)?.image.delete();
        const image = kit.MakeImage(
          {
            width: i.width,
            height: i.height,
            alphaType: kit.AlphaType.Unpremul,
            colorType: kit.ColorType.RGBA_8888,
            colorSpace: kit.ColorSpace.SRGB,
          },
          i.pixels,
          i.width * 4,
        );
        if (image) this.#images.set(i.id, { generation: i.generation, image });
      }
      const images = (layer: number) => {
        for (const p of [...grid.placements].sort((a, b) => a.z - b.z)) {
          if ((p.z < -1073741824 ? -2 : p.z < 0 ? -1 : 0) !== layer) continue;
          const image = this.#images.get(p.image)?.image;
          if (image)
            canvas.drawImageRectOptions(
              image,
              kit.XYWHRect(p.sourceX, p.sourceY, p.sourceWidth, p.sourceHeight),
              rect(p.x, p.y, p.width, p.height),
              kit.FilterMode.Linear,
              kit.MipmapMode.None,
              paint,
            );
        }
      };
      images(-2);
      for (const r of runs)
        if (r.paintBackground) {
          paint.setColor(color(r.background));
          canvas.drawRect(rect(r.column * cw, r.row * ch, r.width * cw, ch), paint);
        }
      images(-1);
      const drawRun = (r: (typeof runs)[number]) => {
        if (r.text === " " && !r.underline && !r.strike) return;
        paint.setColor(color(r.foreground, r.faint ? 0.5 : 1));
        this.text.draw(
          canvas,
          r.text,
          {
            family: "mono",
            size: this.session.fontSize,
            lineHeight: 1,
            weight: r.bold ? 700 : 400,
            italic: r.italic,
          },
          box.left + r.column * cw,
          box.top + r.row * ch,
          r.width * cw + 1,
          paint,
        );
        if (r.underline)
          canvas.drawRect(rect(r.column * cw, (r.row + 1) * ch - 2, r.width * cw, 1), paint);
        if (r.strike)
          canvas.drawRect(rect(r.column * cw, r.row * ch + ch / 2, r.width * cw, 1), paint);
      };
      for (const r of runs) drawRun(r);
      paint.setColor(color(0xffffff));
      images(0);
      const c = grid.cursor;
      if (c.visible && c.row >= 0 && c.row < grid.rows && (!c.blinking || this.#blink.visible)) {
        paint.setColor(color(grid.cursorColor));
        if (!this.focused) {
          paint.setStyle(kit.PaintStyle.Stroke);
          paint.setStrokeWidth(1);
        }
        const run = this.focused && c.style === "block" ? terminalCursorRun(grid, runs) : null;
        canvas.drawRect(
          rect(
            (run?.column ?? c.column) * cw,
            c.row * ch + (c.style === "underline" ? ch - 2 : 0),
            c.style === "bar" ? 2 : (run?.width ?? 1) * cw,
            c.style === "underline" ? 2 : ch,
          ),
          paint,
        );
        paint.setStyle(kit.PaintStyle.Fill);
        if (run) drawRun(run);
      }
      if (this.preedit) {
        const x = box.left + grid.cursor.column * cw,
          y = box.top + grid.cursor.row * ch;
        paint.setColor(color(grid.background));
        canvas.drawRect(kit.XYWHRect(x, y, this.preedit.length * cw, ch), paint);
        paint.setColor(color(grid.foreground));
        this.text.draw(
          canvas,
          this.preedit,
          { family: "mono", size: this.session.fontSize, lineHeight: 1 },
          x,
          y,
          box.right - x,
          paint,
        );
        canvas.drawRect(kit.XYWHRect(x, y + ch - 1, this.preedit.length * cw, 1), paint);
      }
      // Scrollbar geometry is just a projection of the shared history position.
      if (grid.scrollback) {
        const h = Math.min(
          box.height,
          Math.max(8, (box.height * grid.rows) / (grid.scrollback + grid.rows)),
        );
        const y = ((box.height - h) * grid.top) / grid.scrollback;
        paint.setColor(color(grid.foreground, 0.3));
        canvas.drawRect(rect(box.width - 9, y, 6, h), paint);
      }
    } finally {
      canvas.restore();
      paint.delete();
    }
  }
  get caret(): Rect {
    const g = this.session.grid,
      cw = this.session.cellWidth,
      ch = this.session.cellHeight;
    const left = this.#box.left + (g?.cursor.column ?? 0) * cw,
      top = this.#box.top + (g?.cursor.row ?? 0) * ch;
    return { left, top, width: cw, height: ch, right: left + cw, bottom: top + ch };
  }
  dispose() {
    this.cancelPointer();
    this.#blink.dispose();
    this.#release();
    for (const entry of this.#images.values()) entry.image.delete();
    this.#images.clear();
  }
}
