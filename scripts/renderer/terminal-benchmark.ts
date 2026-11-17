import type * as TerminalModule from "../../sdk/platform/renderer/dom/terminal-surface.ts";
import type { TerminalSurfaceState } from "../../sdk/platform/renderer/terminal-surface-contract.ts";
import type { TerminalSurfaceEvents } from "../../sdk/platform/terminal/events.ts";

/** Run through agent-browser in each revision. Local echo isolates input → VT
 * → canvas draw from shell/process startup. Observing fillText acknowledges the
 * actual marker draw; waiting one animation frame alone can miss worker lag. */
export async function measureTerminal() {
  const path = "/sdk/platform/renderer/dom/terminal-surface.ts";
  const { TerminalSurface } = (await import(path)) as typeof TerminalModule;
  const source = await (await fetch(path)).text();
  const options = (
    source.includes("TerminalSession") || source.includes("isInteractiveTerminal")
      ? { mode: "interactive" }
      : { renderer: "ghostty" }
  ) as TerminalSurfaceState;
  const host = document.createElement("div");
  host.style.cssText =
    "position:fixed;left:0;top:0;width:800px;height:400px;z-index:999999;background:white";
  document.body.append(host);
  const enc = new TextEncoder(),
    noop = () => {};
  let ready!: () => void;
  const started = new Promise<void>((resolve) => {
    ready = resolve;
  });
  let surface: InstanceType<typeof TerminalSurface>;
  const events: TerminalSurfaceEvents = {
    onReady: ready,
    onData: (bytes) => surface.command({ type: "write", bytes }),
    onResize: noop,
    onSearch: noop,
    onError: (message) => {
      throw Error(message);
    },
    onTitle: noop,
    onBell: noop,
    onCwd: noop,
    onClipboard: noop,
    onNotification: noop,
    onLink: noop,
    onMarks: noop,
    onViewport: noop,
    onKey: () => true,
  };
  surface = new TerminalSurface(host, options, events);
  // Preserve the receiver with original.call(this, ...), and restore in finally.
  // oxlint-disable-next-line typescript/unbound-method
  const original = CanvasRenderingContext2D.prototype.fillText;
  let targetX: number | null = null;
  let marker = "",
    painted: (() => void) | null = null;
  CanvasRenderingContext2D.prototype.fillText = function (value, x, y, maxWidth) {
    if (maxWidth === undefined) original.call(this, value, x, y);
    else original.call(this, value, x, y, maxWidth);
    if (
      host.contains(this.canvas) &&
      value.includes(marker) &&
      (targetX === null || Math.abs(x - targetX) < 0.5)
    )
      painted?.();
  };
  const waitPaint = (value: string, action: () => void) =>
    new Promise<number>((resolve, reject) => {
      marker = value;
      const start = performance.now();
      const timer = setTimeout(() => {
        painted = null;
        reject(Error("Terminal paint timeout"));
      }, 10000);
      painted = () => {
        clearTimeout(timer);
        painted = null;
        resolve(performance.now() - start);
      };
      action();
    });
  let readyTimer: ReturnType<typeof setTimeout> | undefined;
  try {
    await Promise.race([
      started,
      new Promise<never>((_, reject) => {
        readyTimer = setTimeout(() => {
          reject(Error("Terminal ready timeout"));
        }, 10000);
      }),
    ]);
    clearTimeout(readyTimer);
    surface.command({ type: "focus" });
    await new Promise((resolve) => setTimeout(resolve, 200));
    const input = host.querySelector<HTMLElement>("textarea,[contenteditable=true]");
    if (!input) throw Error("Terminal input is absent");
    const latency: number[] = [],
      throughput: number[] = [],
      blocking: number[] = [];
    const size = surface.command({ type: "fit" }) as { cols: number; rows: number };
    const measure = document.createElement("canvas").getContext("2d");
    if (!measure) throw new Error("Terminal measurement requires a 2D canvas");
    const { MONO_FONT_STACK } = await import("../../sdk/platform/font-assets.ts");
    measure.font = `14px ${MONO_FONT_STACK}`;
    const cw = Math.ceil(measure.measureText("M").width * devicePixelRatio) / devicePixelRatio;
    for (let i = 0; i < 310; i++) {
      await new Promise(requestAnimationFrame);
      targetX = (i % size.cols) * cw;
      const key = String.fromCharCode(65 + (i % 26));
      latency.push(
        await waitPaint(key, () =>
          input.dispatchEvent(
            new KeyboardEvent("keydown", {
              key,
              code: `Key${key}`,
              shiftKey: true,
              bubbles: true,
              cancelable: true,
            }),
          ),
        ),
      );
    }
    targetX = null;
    for (let i = 0; i < 7; i++) {
      const marker = "@#$%&!?".charAt(i);
      const bytes = enc.encode("0123456789 abcdefghijklmnopqrstuvwxyz\r\n".repeat(10000) + marker);
      throughput.push(
        await waitPaint(marker, () => {
          const start = performance.now();
          surface.command({ type: "write", bytes });
          blocking.push(performance.now() - start);
        }),
      );
    }
    const stats = (values: number[]) => {
      values.sort((a, b) => a - b);
      return {
        median: values[Math.floor(values.length * 0.5)],
        p95: values[Math.floor(values.length * 0.95)],
      };
    };
    return {
      size: surface.command({ type: "fit" }),
      typingSamples: 300,
      scrollLines: 10000,
      scrollSamples: 6,
      typingDrawMs: stats(latency.slice(10)),
      scrollDrawMs: stats(throughput.slice(1)),
      writeBlockingMs: stats(blocking.slice(1)),
    };
  } finally {
    clearTimeout(readyTimer);
    painted = null;
    CanvasRenderingContext2D.prototype.fillText = original;
    surface.dispose();
    host.remove();
  }
}
