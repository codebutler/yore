/** @import {TerminalSurfaceSize} from "../../sdk/platform/renderer/terminal-surface-contract.ts" */
import { terminalEvents, terminalViewport } from "./lib/terminal-fixture.mjs";
// Run in the desktop with agent-browser and --hide-scrollbars false.
export async function verifyTerminalCellSizing() {
  const { TerminalSurface } = await import("/sdk/platform/renderer/dom/terminal-surface.ts");
  const { scrollbarSheet } = await import("/sdk/platform/renderer/dom/base-styles.ts");
  const fixture = document.createElement("div");
  const root = fixture.attachShadow({ mode: "open" });
  root.adoptedStyleSheets = [scrollbarSheet()];
  document.body.append(fixture);
  const host = document.createElement("div");
  host.style.cssText = "position:fixed;left:20px;top:20px;width:718px;height:394px;z-index:20000";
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
  /** @type {string[]} */
  const checks = [];
  const frame = () => new Promise(requestAnimationFrame);
  const settle = async () => {
    await frame();
    await frame();
  };
  /** @param {boolean} ok @param {string} label */
  const check = (ok, label) => {
    if (!ok) throw Error(label);
    checks.push(label);
  };
  /** @param {string} text */
  const write = (text) =>
    terminal.command({ type: "write", bytes: new TextEncoder().encode(text) });
  try {
    await ready.promise;

    write(Array.from({ length: 100 }, (_, i) => `row ${String(i)}\r\n`).join(""));
    await settle();
    const canvas = host.querySelector("canvas");
    if (!canvas) throw new Error("Terminal canvas is missing");
    const scroller = host.querySelector('[aria-label="Terminal scrollback"]');
    if (!(scroller instanceof HTMLElement)) throw new Error("Terminal scroller is missing");
    const canvasParent = canvas.parentElement;
    if (!canvasParent) throw new Error("Terminal canvas parent is missing");
    const nativeHeight = canvas.height / devicePixelRatio / size.rows;
    const nativeWidth = canvas.width / devicePixelRatio / size.cols;
    /** @param {string} label */
    const assertGrid = (label) => {
      const rect = canvas.getBoundingClientRect();
      check(
        Math.abs(rect.height * devicePixelRatio - canvas.height) < 0.1,
        `${label}: no vertical canvas scaling`,
      );
      check(
        Math.abs(rect.width * devicePixelRatio - canvas.width) < 0.1,
        `${label}: no horizontal canvas scaling`,
      );
      check(
        Math.abs(rect.height / size.rows - nativeHeight) < 0.01,
        `${label}: cell height is unchanged`,
      );
      check(
        Math.abs(rect.width / size.cols - nativeWidth) < 0.01,
        `${label}: cell width is unchanged`,
      );
      check(
        scroller.clientHeight - rect.height >= 0 &&
          scroller.clientHeight - rect.height < nativeHeight,
        `${label}: remainder stays outside the grid (host=${String(scroller.clientHeight)}, canvas=${String(rect.height)}, cell=${String(nativeHeight)}, rows=${String(size.rows)})`,
      );
    };
    assertGrid("closed Find");
    const rows = size.rows;
    host.style.height = "358px";
    terminal.command({ type: "fit" });
    await settle();
    assertGrid("open Find");
    check(size.rows < rows, "opening Find reduces rows without changing font size");
    host.style.height = "359px";
    host.style.width = "721px";
    terminal.command({ type: "fit" });
    await settle();
    assertGrid("resize within a cell");
    terminal.command({ type: "scroll-to-line", line: 37 });
    await settle();
    check(
      Math.abs(scroller.scrollTop - 37 * nativeHeight) <= 1,
      "native thumb maps to unscaled row height",
    );
    scroller.scrollTop = 12 * nativeHeight;
    await settle();
    check(terminalViewport(terminal).top === 12, "native scrolling resolves the exact row");
    replies.length = 0;
    write("\x1b[?1000h\x1b[?1006h");
    await settle();
    const rect = canvas.getBoundingClientRect();
    /** @type {[string,number][]} */
    const mouseEvents = [
      ["mousedown", 1],
      ["mouseup", 0],
    ];
    for (const [type, buttons] of mouseEvents) {
      canvas.dispatchEvent(
        new MouseEvent(type, {
          bubbles: true,
          button: 0,
          buttons,
          clientX: rect.left + 5.25 * nativeWidth,
          clientY: rect.top + 18.25 * nativeHeight,
        }),
      );
    }
    await settle();
    check(replies.includes("\x1b[<0;6;19M"), "mouse reporting uses native cell coordinates");

    write("\x1b[?1000l\x1b[?1006l\x1b]11;#123456\x1b\\");
    await settle();
    check(
      getComputedStyle(canvasParent).backgroundColor === "rgb(18, 52, 86)",
      "remainder follows the engine's background override",
    );
    write("\x1b]111\x1b\\");
    await settle();
    check(
      getComputedStyle(canvasParent).backgroundColor !== "rgb(18, 52, 86)",
      "remainder follows background reset",
    );
    host.style.height = "394px";
    host.style.width = "718px";
    terminal.command({ type: "fit" });
    await settle();
    assertGrid("closed again");
    check(size.rows === rows, "closing Find restores the original row count");
    return { checks, nativeWidth, nativeHeight };
  } finally {
    terminal.dispose();
    fixture.remove();
  }
}
