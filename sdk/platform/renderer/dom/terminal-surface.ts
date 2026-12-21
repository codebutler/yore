import { itemAt } from "../../../std/array.ts";
import { prepareCopiedText, preparePastedText } from "../../clipboard.ts";
import { heldMouseButton } from "../../terminal/term-protocol.ts";
// DOM realization of the shared worker-owned VT grid. No VT parser lives here.
import {
  acquireTerminalSession,
  type TerminalSession,
  type TerminalSessionId,
} from "../../terminal/session.ts";
import { terminalHex, terminalRuns, terminalCursorRun } from "../../terminal/paint.ts";
import type { TerminalGrid, TerminalColors } from "../../terminal/grid.ts";
import type { TerminalSurfaceEvents } from "../../terminal/events.ts";
import type { TerminalSurfaceAction, TerminalSurfaceState } from "../terminal-surface-contract.ts";
import { MONO_FONT_STACK, monoFaceFauxBold, onCoreMonoFontChange } from "../../font-assets.ts";
import { currentTheme, onThemeChange } from "./terminal-theme.ts";
import { ScrollbackViewport } from "./terminal-scrollback.ts";
import { keySampleFrom } from "./dom.ts";
import type { DesktopKeySample } from "../../desktop-input-routing.ts";
export type { TerminalSurfaceEvents } from "../../terminal/events.ts";

const TOUCH_SCROLL_THRESHOLD_PX = 8;

/** Translate a browser `beforeinput` event into the terminal text or key action
 *  needed by mobile IMEs (e.g. Android Gboard Backspace and Enter). */
export function beforeInputTerminalAction(
  inputType: string,
  data: string | null,
):
  | { readonly type: "text"; readonly text: string }
  | { readonly type: "key"; readonly key: "Backspace" | "Enter"; readonly keyCode: number }
  | null {
  if (inputType === "insertText" && data) return { type: "text", text: data };
  if (inputType === "deleteContentBackward") return { type: "key", key: "Backspace", keyCode: 8 };
  if (inputType === "insertLineBreak" || inputType === "insertParagraph") {
    return { type: "key", key: "Enter", keyCode: 13 };
  }
  return null;
}

function colors(): TerminalColors {
  const theme = currentTheme();
  const color = (name: string) => {
    const value = theme[name];
    if (value === undefined) throw new Error(`Terminal theme is missing ${name}`);
    return parseInt(value.slice(1), 16);
  };
  return {
    foreground: color("foreground"),
    background: color("background"),
    cursor: color("cursor"),
    palette: [
      "black",
      "red",
      "green",
      "yellow",
      "blue",
      "magenta",
      "cyan",
      "white",
      "brightBlack",
      "brightRed",
      "brightGreen",
      "brightYellow",
      "brightBlue",
      "brightMagenta",
      "brightCyan",
      "brightWhite",
    ].map(color),
  };
}
export class TerminalSurface {
  readonly #canvas = document.createElement("canvas");
  readonly #input = document.createElement("textarea");
  readonly #ctx: CanvasRenderingContext2D;
  readonly #measure: CanvasRenderingContext2D;
  readonly #session: TerminalSession | undefined;
  get #sessionState(): TerminalSession {
    const session = this.#session;
    if (!session) throw new Error("Terminal session has not initialized");
    return session;
  }
  readonly #release: () => void;
  readonly #scroll: ScrollbackViewport;
  readonly #resize: ResizeObserver;
  readonly #offTheme: () => void;
  readonly #offMonoFont: () => void;
  readonly #listeners = new AbortController();
  readonly #images = new Map<number, { generation: bigint; canvas: HTMLCanvasElement }>();
  #host: HTMLElement;
  #previous: TerminalGrid | null = null;
  #disposed = false;
  #baseline = 12;
  #focused = false;
  #cursorOn = true;
  #blink: ReturnType<typeof setInterval> | undefined;
  #composing = false;
  #touch: {
    pointerId: number;
    startX: number;
    startY: number;
    lastY: number;
    accumY: number;
    scrolling: boolean;
    startTime: number;
    startPoint: { column: number; row: number };
    button: number;
    shift: boolean;
    alt: boolean;
    ctrl: boolean;
  } | null = null;
  constructor(
    host: HTMLElement,
    state: TerminalSurfaceState,
    events: TerminalSurfaceEvents,
    identity: TerminalSessionId = Symbol(),
  ) {
    this.#host = host;
    const output = this.#canvas.getContext("2d");
    const measure = document.createElement("canvas").getContext("2d");
    if (!output || !measure) throw new Error("Terminal requires browser 2d canvas contexts");
    this.#ctx = output;
    this.#measure = measure;
    this.#scroll = new ScrollbackViewport(
      () => ({
        top: this.#sessionState.grid?.top ?? 0,
        maxTop: this.#sessionState.grid?.scrollback ?? 0,
        cellHeight: this.#sessionState.cellHeight,
      }),
      (line) => {
        this.#sessionState.send({ type: "scroll", line });
      },
    );
    this.#canvas.style.display = "block";
    this.#canvas.style.touchAction = "none";
    this.#input.setAttribute("aria-label", "Terminal input");
    // Verbatim (text-entry.ts): an on-screen keyboard must not correct or
    // capitalize what is typed into a shell.
    this.#input.autocapitalize = "off";
    this.#input.setAttribute("autocorrect", "off");
    this.#input.spellcheck = false;
    this.#input.style.cssText =
      "position:absolute;left:0;top:0;width:1px;height:1px;opacity:0;resize:none;padding:0;border:0";
    this.#scroll.surface.append(this.#canvas, this.#input);
    host.append(this.#scroll.element);
    const lease = acquireTerminalSession(
      identity,
      state,
      events,
      (grid) => {
        this.#cursorOn = true;
        this.#paint(grid);
        if (this.#session) this.#scroll.sync();
      },
      colors(),
    );
    this.#session = lease.session;
    this.#release = lease.release.bind(lease);
    this.#offTheme = onThemeChange(() => {
      this.#sessionState.send({ type: "colors", colors: colors() });
    });
    // Cells are measured from the face, so a new face re-measures them, once
    // it has loaded (an unloaded face measures as its fallback).
    this.#offMonoFont = onCoreMonoFontChange(() => {
      void this.#loadFont().then(() => {
        if (this.#disposed) return;
        this.#previous = null;
        this.#fit();
      });
    });
    this.#resize = new ResizeObserver(() => {
      this.#fit();
    });
    const signal = this.#listeners.signal;
    this.#input.addEventListener(
      "keydown",
      (event) => {
        const key = keySampleFrom(event, "down");
        if (!this.#sessionState.events.onKey(key)) {
          event.preventDefault();
          return;
        }
        if (event.isComposing || this.#composing) return;
        // Mobile IMEs (notably Android Gboard) emit Unidentified / keyCode 229
        // on Backspace and text input; let those flow through to beforeinput.
        if (event.key === "Unidentified" || event.key === "Process" || key.keyCode === 229) return;
        if (
          (event.metaKey || (event.ctrlKey && event.shiftKey)) &&
          ["c", "v"].includes(event.key.toLowerCase())
        )
          return;
        event.preventDefault();
        this.#sessionState.send({
          type: "key",
          key: {
            kind: key.kind,
            key: key.key,
            code: key.code,
            keyCode: key.keyCode,
            location: key.location,
            repeat: key.repeat,
            shift: key.shift,
            alt: key.alt,
            ctrl: key.ctrl,
            meta: key.meta,
            inText: key.inText,
            composing: key.composing,
          },
        });
      },
      { signal },
    );
    this.#input.addEventListener(
      "keyup",
      (event) => {
        const key = keySampleFrom(event, "up");
        if (this.#sessionState.events.onKey(key))
          this.#sessionState.send({
            type: "key",
            key: {
              kind: key.kind,
              key: key.key,
              code: key.code,
              keyCode: key.keyCode,
              location: key.location,
              repeat: key.repeat,
              shift: key.shift,
              alt: key.alt,
              ctrl: key.ctrl,
              meta: key.meta,
              inText: key.inText,
              composing: key.composing,
            },
          });
      },
      { signal },
    );
    this.#input.addEventListener(
      "compositionstart",
      () => {
        this.#composing = true;
      },
      { signal },
    );
    this.#input.addEventListener(
      "compositionend",
      (event) => {
        this.#composing = false;
        this.#sessionState.send({ type: "text", text: event.data, paste: false });
        this.#input.value = "";
      },
      { signal },
    );
    this.#input.addEventListener(
      "beforeinput",
      (event) => {
        if (this.#composing || event.isComposing) return;
        const action = beforeInputTerminalAction(event.inputType, event.data);
        if (!action) return;
        event.preventDefault();
        if (action.type === "text") {
          this.#sessionState.send({ type: "text", text: action.text, paste: false });
        } else {
          this.#sessionState.send({
            type: "key",
            key: {
              kind: "down",
              key: action.key,
              code: action.key,
              keyCode: action.keyCode,
              location: 0,
              repeat: false,
              shift: false,
              alt: false,
              ctrl: false,
              meta: false,
              inText: true,
              composing: false,
            },
          });
        }
        this.#input.value = "";
      },
      { signal },
    );
    this.#input.addEventListener(
      "paste",
      (event) => {
        const raw = event.clipboardData?.getData("text/plain");
        const text = raw === undefined ? undefined : preparePastedText(raw);
        if (text !== undefined) {
          event.preventDefault();
          this.#sessionState.send({ type: "text", text, paste: true });
        }
      },
      { signal },
    );
    this.#input.addEventListener(
      "copy",
      (event) => {
        const text = this.#sessionState.grid?.selection?.text;
        if (text) {
          event.clipboardData?.setData("text/plain", prepareCopiedText(text));
          event.preventDefault();
        }
      },
      { signal },
    );
    for (const [name, focused] of [
      ["focus", true],
      ["blur", false],
    ] as const)
      this.#input.addEventListener(
        name,
        () => {
          this.#focused = focused;
          this.#cursorOn = true;
          this.#sessionState.send({ type: "focus", focused });
          clearInterval(this.#blink);
          if (focused)
            this.#blink = setInterval(() => {
              this.#cursorOn = !this.#cursorOn;
              if (this.#sessionState.grid) this.#paint(this.#sessionState.grid);
            }, 500);
          if (this.#sessionState.grid) this.#paint(this.#sessionState.grid);
        },
        { signal },
      );
    for (const [name, kind] of [
      ["pointerdown", "down"],
      ["pointermove", "move"],
      ["pointerup", "up"],
      ["pointercancel", "cancel"],
      ["lostpointercapture", "cancel"],
    ] as const)
      this.#canvas.addEventListener(
        name,
        (event) => {
          if (event.pointerType === "touch") {
            if (kind === "down") {
              // Do not call preventDefault() before focus on touch pointerdown:
              // iOS Safari suppresses virtual keyboard summons when prevented.
              this.#input.focus({ preventScroll: true });
              if (this.#touch !== null) {
                this.#touch = null;
                return;
              }
              this.#touch = {
                pointerId: event.pointerId,
                startX: event.clientX,
                startY: event.clientY,
                lastY: event.clientY,
                accumY: 0,
                scrolling: false,
                startTime: event.timeStamp,
                startPoint: this.#point(event),
                button: event.button,
                shift: event.shiftKey,
                alt: event.altKey,
                ctrl: event.ctrlKey,
              };
              return;
            }
            const gesture = this.#touch;
            if (!gesture || event.pointerId !== gesture.pointerId) return;
            if (kind === "move") {
              const totalDx = event.clientX - gesture.startX;
              const totalDy = event.clientY - gesture.startY;
              if (!gesture.scrolling) {
                if (
                  Math.abs(totalDy) >= TOUCH_SCROLL_THRESHOLD_PX &&
                  Math.abs(totalDy) >= Math.abs(totalDx)
                ) {
                  gesture.scrolling = true;
                  gesture.accumY = totalDy;
                  gesture.lastY = event.clientY;
                  try {
                    this.#canvas.setPointerCapture(event.pointerId);
                  } catch {
                    // Synthetic pointer events in tests may not have an active pointer id.
                  }
                } else {
                  return;
                }
              } else {
                gesture.accumY += event.clientY - gesture.lastY;
                gesture.lastY = event.clientY;
              }
              event.preventDefault();
              // Natural touch scroll: dragging down reveals earlier scrollback
              // (wheel up, button 64); dragging up moves toward newer output
              // (wheel down, button 65). TerminalModel scrolls scrollback when
              // mouse reporting is off and forwards mouse wheel reports when on.
              const step = Math.max(1, this.#sessionState.cellHeight * 2);
              const ticks = Math.trunc(gesture.accumY / step);
              if (ticks !== 0) {
                gesture.accumY -= ticks * step;
                const point = this.#point(event);
                const button = ticks > 0 ? 64 : 65;
                for (let i = 0; i < Math.min(Math.abs(ticks), 20); i++) {
                  this.#sessionState.send({
                    type: "pointer",
                    kind: "wheel",
                    ...point,
                    button,
                    shift: event.shiftKey,
                    alt: event.altKey,
                    ctrl: event.ctrlKey,
                  });
                }
              }
              return;
            }
            this.#touch = null;
            if (kind === "up") {
              if (gesture.scrolling) {
                event.preventDefault();
                return;
              }
              this.#input.focus({ preventScroll: true });
              const point = this.#point(event);
              this.#sessionState.send({
                type: "pointer",
                kind: "down",
                time: gesture.startTime,
                ...gesture.startPoint,
                button: gesture.button,
                shift: gesture.shift,
                alt: gesture.alt,
                ctrl: gesture.ctrl,
              });
              this.#sessionState.send({
                type: "pointer",
                kind: "up",
                time: event.timeStamp,
                ...point,
                button: event.button,
                shift: event.shiftKey,
                alt: event.altKey,
                ctrl: event.ctrlKey,
              });
            }
            return;
          }
          if (kind === "down") {
            this.#input.focus({ preventScroll: true });
            this.#canvas.setPointerCapture(event.pointerId);
          }
          const point = this.#point(event);
          if (kind === "up" && (event.metaKey || event.ctrlKey)) {
            const link = this.#sessionState.grid?.lines[point.row]?.[point.column]?.link;
            if (link) this.#sessionState.events.onLink(link);
          }
          this.#sessionState.send({
            type: "pointer",
            kind,
            time: event.timeStamp,
            ...point,
            button: kind === "move" ? heldMouseButton(event.buttons) : event.button,
            shift: event.shiftKey,
            alt: event.altKey,
            ctrl: event.ctrlKey,
          });
          event.preventDefault();
        },
        { signal },
      );
    this.#canvas.addEventListener(
      "wheel",
      (event) => {
        const ticks = Math.max(
          1,
          Math.round(
            Math.abs(event.deltaY) /
              (event.deltaMode === 0 ? this.#sessionState.cellHeight * 3 : 3),
          ),
        );
        for (let i = 0; i < Math.min(ticks, 100); i++)
          this.#sessionState.send({
            type: "pointer",
            kind: "wheel",
            ...this.#point(event),
            button: event.deltaY < 0 ? 64 : 65,
            shift: event.shiftKey,
            alt: event.altKey,
            ctrl: event.ctrlKey,
          });
        event.preventDefault();
      },
      { signal, passive: false },
    );
    void this.#loadFont().then(() => {
      if (!this.#disposed) {
        this.#fit();
        this.#resize.observe(this.#host);
      }
    });
  }
  #loadFont(): Promise<unknown> {
    return document.fonts
      .load(`${String(this.#sessionState.fontSize)}px ${MONO_FONT_STACK}`, "M")
      .catch(() => undefined);
  }
  #point(event: MouseEvent) {
    const rect = this.#canvas.getBoundingClientRect();
    return {
      column: Math.max(
        0,
        Math.min(
          this.#sessionState.size.cols - 1,
          Math.floor((event.clientX - rect.left) / this.#sessionState.cellWidth),
        ),
      ),
      row: Math.floor((event.clientY - rect.top) / this.#sessionState.cellHeight),
    };
  }
  #fit() {
    if (this.#disposed) return;
    this.#scroll.layout();
    const width = this.#scroll.surface.clientWidth,
      height = this.#scroll.surface.clientHeight;
    if (!width || !height) return;
    const dpr = devicePixelRatio || 1;
    this.#measure.font = `${String(this.#sessionState.fontSize)}px ${MONO_FONT_STACK}`;
    const m = this.#measure.measureText("M");
    const ascent =
      m.fontBoundingBoxAscent || m.actualBoundingBoxAscent || this.#sessionState.fontSize * 0.8;
    const descent =
      m.fontBoundingBoxDescent || m.actualBoundingBoxDescent || this.#sessionState.fontSize * 0.2;
    this.#baseline = Math.ceil(ascent * dpr) / dpr;
    const cw = Math.ceil(m.width * dpr) / dpr,
      ch = Math.ceil((ascent + descent) * dpr) / dpr;
    this.#canvas.style.width = `${String(width)}px`;
    this.#canvas.style.height = `${String(height)}px`;
    if (
      this.#canvas.width !== Math.round(width * dpr) ||
      this.#canvas.height !== Math.round(height * dpr)
    ) {
      this.#previous = null;
      this.#canvas.width = Math.round(width * dpr);
      this.#canvas.height = Math.round(height * dpr);
    }
    this.#sessionState.resize(
      Math.max(2, Math.floor(width / cw)),
      Math.max(1, Math.floor(height / ch)),
      cw,
      ch,
    );
    if (this.#sessionState.grid) this.#paint(this.#sessionState.grid);
  }
  #paint(grid: TerminalGrid) {
    const ctx = this.#ctx,
      dpr = devicePixelRatio || 1;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.globalAlpha = 1;
    ctx.fillStyle = terminalHex(grid.background);
    const before = this.#previous;
    const all =
      !before ||
      grid.background !== before.background ||
      grid.top !== before.top ||
      grid.cols !== before.cols ||
      grid.rows !== before.rows ||
      grid.cellWidth !== before.cellWidth ||
      grid.cellHeight !== before.cellHeight ||
      grid.selection !== before.selection ||
      grid.images.length > 0 ||
      before.images.length > 0;
    const dirty = new Set<number>();
    for (let y = 0; y < grid.rows; y++)
      if (
        all ||
        itemAt(grid.lines, y) !== itemAt(before.lines, y) ||
        y === before.cursor.row ||
        y === grid.cursor.row
      )
        dirty.add(y);
    if (all) ctx.fillRect(0, 0, this.#canvas.width / dpr, this.#canvas.height / dpr);
    else
      for (const y of dirty)
        ctx.fillRect(0, y * grid.cellHeight, this.#canvas.width / dpr, grid.cellHeight);
    this.#previous = grid;
    const cw = grid.cellWidth,
      ch = grid.cellHeight;
    const runs = terminalRuns(grid, dirty);
    const ids = new Set(grid.images.map((image) => image.id));
    for (const id of this.#images.keys()) if (!ids.has(id)) this.#images.delete(id);
    for (const image of grid.images) {
      if (this.#images.get(image.id)?.generation === image.generation) continue;
      const canvas = document.createElement("canvas");
      canvas.width = image.width;
      canvas.height = image.height;
      const context = canvas.getContext("2d");
      if (!context) throw new Error("Terminal image context is unavailable");
      context.putImageData(
        new ImageData(new Uint8ClampedArray(image.pixels), image.width, image.height),
        0,
        0,
      );
      this.#images.set(image.id, { generation: image.generation, canvas });
    }
    const paintImages = (layer: number) => {
      for (const p of [...grid.placements].sort((a, b) => a.z - b.z)) {
        if ((p.z < -1073741824 ? -2 : p.z < 0 ? -1 : 0) !== layer) continue;
        const image = this.#images.get(p.image);
        if (image)
          ctx.drawImage(
            image.canvas,
            p.sourceX,
            p.sourceY,
            p.sourceWidth,
            p.sourceHeight,
            p.x,
            p.y,
            p.width,
            p.height,
          );
      }
    };
    paintImages(-2);
    for (const run of runs)
      if (run.paintBackground) {
        ctx.fillStyle = terminalHex(run.background);
        ctx.fillRect(run.column * cw, run.row * ch, run.width * cw, ch);
      }
    paintImages(-1);
    ctx.textBaseline = "alphabetic";
    const drawRun = (run: (typeof runs)[number]) => {
      if (run.text === " " && !run.underline && !run.strike) return;
      const x = run.column * cw,
        y = run.row * ch;
      // A pixel face has no bold cut: its bold is the glyphs drawn again one
      // pixel right (faux bold), as everywhere else on the desktop.
      const faux = run.bold && monoFaceFauxBold();
      ctx.font = `${run.italic ? "italic " : ""}${run.bold && !faux ? "bold " : ""}${String(this.#sessionState.fontSize)}px ${MONO_FONT_STACK}`;
      ctx.fillStyle = terminalHex(run.foreground);
      ctx.globalAlpha = run.faint ? 0.5 : 1;
      ctx.fillText(run.text, x, y + this.#baseline);
      if (faux) ctx.fillText(run.text, x + 1, y + this.#baseline);
      if (run.underline) ctx.fillRect(x, y + this.#baseline + 2, run.width * cw, 1);
      if (run.strike) ctx.fillRect(x, y + ch / 2, run.width * cw, 1);
    };
    for (const run of runs) drawRun(run);
    ctx.globalAlpha = 1;
    paintImages(0);
    const c = grid.cursor;
    if (c.visible && c.row >= 0 && c.row < grid.rows && (!c.blinking || this.#cursorOn)) {
      ctx.fillStyle = terminalHex(grid.cursorColor);
      const x = c.column * cw,
        y = c.row * ch;
      if (!this.#focused) {
        ctx.strokeStyle = ctx.fillStyle;
        ctx.lineWidth = 1;
        ctx.strokeRect(x + 0.5, y + 0.5, cw - 1, ch - 1);
      } else if (c.style === "bar") ctx.fillRect(x, y, 2, ch);
      else if (c.style === "underline") ctx.fillRect(x, y + ch - 2, cw, 2);
      else {
        const run = terminalCursorRun(grid, runs);
        ctx.fillRect((run?.column ?? c.column) * cw, y, (run?.width ?? 1) * cw, ch);
        if (run) drawRun(run);
      }
      this.#input.style.left = `${String(x)}px`;
      this.#input.style.top = `${String(y)}px`;
    }
  }
  rebind(host: HTMLElement, events: TerminalSurfaceEvents) {
    if (this.#disposed) throw new Error("terminal surface is unavailable");
    this.#resize.unobserve(this.#host);
    this.#host = host;
    host.append(this.#scroll.element);
    this.#sessionState.rebind(events);
    this.#resize.observe(host);
    this.#fit();
  }
  command(action: TerminalSurfaceAction) {
    if (action.type === "focus") {
      this.#input.focus({ preventScroll: true });
      return;
    }
    if (action.type === "fit") this.#fit();
    return this.#sessionState.command(action);
  }
  remoteKey(sample: DesktopKeySample): boolean {
    if (this.#disposed || !this.#focused) return false;
    const key = {
      ...sample,
      ...sample.modifiers,
      inText: true,
    };
    if (this.#sessionState.events.onKey(key)) this.#sessionState.send({ type: "key", key });
    return true;
  }
  remoteText(text: string): boolean {
    if (this.#disposed || !this.#focused || !text) return false;
    this.#sessionState.send({ type: "text", text, paste: false });
    return true;
  }
  dispose() {
    if (this.#disposed) return;
    this.#disposed = true;
    this.#touch = null;
    this.#listeners.abort();
    this.#resize.disconnect();
    this.#offTheme();
    this.#offMonoFont();
    clearInterval(this.#blink);
    this.#sessionState.send({
      type: "pointer",
      kind: "cancel",
      column: 0,
      row: 0,
      button: 0,
      shift: false,
      alt: false,
      ctrl: false,
    });
    this.#release();
    this.#scroll.dispose();
    this.#images.clear();
  }
}
