/** @import {TerminalSurfaceSize} from "../../sdk/platform/renderer/terminal-surface-contract.ts" */
import { terminalEvents, terminalViewport } from "./lib/terminal-fixture.mjs";
// Run in the development app through the repository-pinned agent-browser:
// (await import('/scripts/e2e/terminal-scrollbars.js')).verifyTerminalScrollbars()
export async function verifyTerminalScrollbars() {
  const { TerminalSurface } = await import("/sdk/platform/renderer/dom/terminal-surface.ts");
  const { scrollbarSheet } = await import("/sdk/platform/renderer/dom/base-styles.ts");
  const fixture = document.createElement("div");
  const root = fixture.attachShadow({ mode: "open" });
  root.adoptedStyleSheets = [scrollbarSheet()];
  document.body.append(fixture);
  const host = document.createElement("div");
  host.style.cssText = "position:fixed;left:20px;top:20px;width:480px;height:240px;z-index:20000";
  root.append(host);
  /** @type {string[]} */
  const replies = [];
  /** @type {PromiseWithResolvers<void>} */
  const ready = Promise.withResolvers();
  /** @type {TerminalSurfaceSize} */
  let size = { cols: 0, rows: 0 };
  const events = terminalEvents({
    onData(bytes) {
      replies.push(new TextDecoder().decode(bytes));
    },
    onResize(next) {
      size = next;
    },
    onReady(next) {
      size = next;
      ready.resolve();
    },
    onError(message) {
      ready.reject(new Error(message));
      throw new Error(message);
    },
  });
  const terminal = new TerminalSurface(host, { mode: "interactive" }, events);
  const frame = () => new Promise((resolve) => requestAnimationFrame(resolve));
  const settle = async () => {
    for (let i = 0; i < 4; i++) await frame();
  };
  /** @param {boolean} ok @param {string} label */
  const check = (ok, label) => {
    if (!ok) throw new Error(label);
  };
  /** @param {string} text */
  const write = (text) =>
    terminal.command({ type: "write", bytes: new TextEncoder().encode(text) });
  let nextHost;
  try {
    await ready.promise;

    const scroller = host.querySelector('[aria-label="Terminal scrollback"]');
    if (!(scroller instanceof HTMLElement)) throw new Error("Terminal scroller is missing");
    const canvas = host.querySelector("canvas");
    if (!canvas) throw new Error("Terminal canvas is missing");
    check(scroller.offsetWidth - scroller.clientWidth === 16, "shared 16px scrollbar gutter");
    check(
      getComputedStyle(scroller, "::-webkit-scrollbar-button:vertical:end:increment")
        .backgroundImage !== "none",
      "shared scrollbar arrow skin",
    );
    check(scroller.scrollHeight === scroller.clientHeight, "empty history has no range");
    write(Array.from({ length: 180 }, (_, i) => `Line ${String(i + 1)}`).join("\n") + "\n");
    await settle();
    const bottom = terminalViewport(terminal).top;
    const topY = canvas.getBoundingClientRect().top;
    check(bottom > 100, "output creates scrollback");
    check(
      Math.abs(scroller.scrollTop - (scroller.scrollHeight - scroller.clientHeight)) <= 1,
      "output follows bottom",
    );
    scroller.scrollTop = 0;
    await settle();
    check(terminalViewport(terminal).top === 0, "native scroll reaches first line");
    check(Math.abs(canvas.getBoundingClientRect().top - topY) < 1, "canvas stays in viewport");
    terminal.command({ type: "scroll-to-line", line: 40 });
    await settle();
    check(
      Math.abs(scroller.scrollTop / terminalViewport(terminal).cellHeight - 40) <= 1,
      "programmatic navigation updates native thumb",
    );
    canvas.dispatchEvent(new WheelEvent("wheel", { deltaY: 160, bubbles: true, cancelable: true }));
    await settle();
    check(terminalViewport(terminal).top > 40, "wheel input updates history and native thumb");
    replies.length = 0;
    write("\x1b[?1000h\x1b[?1006h");
    await settle();
    scroller.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, cancelable: true }));
    check(replies.length === 0, "native scrollbar does not send terminal mouse reports");
    canvas.dispatchEvent(new WheelEvent("wheel", { deltaY: 160, bubbles: true, cancelable: true }));
    await settle();
    check(
      replies.some((reply) => reply.startsWith("\x1b[<65;")),
      "application mouse wheel reports survive",
    );
    write("\x1b[?1000l\x1b[?1006l");

    scroller.scrollTop = scroller.scrollHeight;
    await settle();
    check(terminalViewport(terminal).top === bottom, "native scroll reaches live bottom");
    write("\x1b[?1049h");
    await settle();
    check(scroller.scrollHeight === scroller.clientHeight, "alternate screen has no history range");
    write("\x1b[?1049l");
    await settle();
    check(terminalViewport(terminal).top === bottom, "primary history survives alternate screen");
    const cols = size.cols;
    host.style.width = "640px";
    terminal.command({ type: "fit" });
    await settle();
    check(size.cols > cols, "resize fits client width excluding native gutter");
    terminal.command({ type: "scroll-to-line", line: 30 });
    await settle();
    host.style.display = "none";
    terminal.command({ type: "fit" });
    host.style.display = "block";
    terminal.command({ type: "fit" });
    await settle();
    check(terminalViewport(terminal).top === 30, "hidden tab preserves viewport");
    nextHost = document.createElement("div");
    nextHost.style.cssText = host.style.cssText;
    root.append(nextHost);
    terminal.rebind(nextHost, events);
    await settle();
    check(nextHost.contains(scroller) && !host.firstChild, "rehost retains native scroller");
    scroller.scrollTop = 0;
    await settle();
    check(terminalViewport(terminal).top === 0, "scroll still works after rehost");
    write("\x1b[3J\x1b[2J\x1b[H");
    await settle();
    check(scroller.scrollHeight === scroller.clientHeight, "history erase clears native range");
    write(`\x1b_Ga=T,f=24,s=1,v=1,c=${String(size.cols)},r=${String(size.rows)},q=2;/wAA\x1b\\`);
    await settle();
    const context = canvas.getContext("2d");
    if (!context) throw new Error("Terminal canvas context is missing");
    const edge = [...context.getImageData(canvas.width - 1, 20, 1, 1).data];
    check(
      JSON.stringify(edge) === "[255,0,0,255]",
      "Kitty image reaches last column without scrollbar overpaint",
    );
    return {
      pass: true,
      checks: [
        "shared skin",
        "empty history",
        "output follow",
        "native scroll",
        "fixed canvas",
        "programmatic scroll",
        "alternate screen",
        "resize",
        "hidden tab",
        "rehost",
        "history erase",
        "wheel and mouse reporting",
        "Kitty right edge",
      ],
    };
  } finally {
    terminal.dispose();
    host.remove();
    nextHost?.remove();
    fixture.remove();
  }
}
