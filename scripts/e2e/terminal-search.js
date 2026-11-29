/** @import {TerminalSearchResult,TerminalSurfaceSize} from "../../sdk/platform/renderer/terminal-surface-contract.ts" */
import { terminalEvents, terminalViewport } from "./lib/terminal-fixture.mjs";
// The retired xterm factory comparison is preserved in the migration receipt;
// the maintained worker/DOM surface uses Ghostty. All search oracles remain.
// Run in the initialized desktop through the repository-pinned agent-browser.
export async function verifyTerminalSearch() {
  const { TerminalSurface } = await import("/sdk/platform/renderer/dom/terminal-surface.ts");
  /** @type {string[]} */
  const checks = [];
  /** @param {number} ms */
  const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
  const name = "ghostty";
  {
    const host = document.createElement("div");
    host.style.cssText =
      "position:fixed;left:0;top:0;width:420px;height:180px;z-index:20000;background:white";
    document.body.append(host);
    /** @type {TerminalSearchResult|undefined} */
    let result;
    /** @type {TerminalSurfaceSize} */
    let size = { cols: 0, rows: 0 };
    /** @type {PromiseWithResolvers<void>} */
    const ready = Promise.withResolvers();
    const terminal = new TerminalSurface(
      host,
      { mode: "interactive" },
      terminalEvents({
        onSearch(next) {
          result = next;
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
      }),
    );
    /** @param {boolean} ok @param {string} label */
    const check = (ok, label) => {
      if (!ok) throw Error(name + ": " + label + " " + JSON.stringify(result));
      checks.push(name + ": " + label);
    };
    const settled = async () => {
      const deadline = performance.now() + 15000;
      while (!result || result.searching) {
        if (performance.now() > deadline) throw Error(name + ": search timed out");
        await delay(20);
      }
      return result;
    };
    /** @param {string} query @param {-1|0|1} [direction] */
    const search = async (query, direction = 0) => {
      result = undefined;
      terminal.command({ type: "search", query, direction });
      return settled();
    };
    /** @param {string} text */
    const write = async (text) => {
      terminal.command({ type: "write", bytes: new TextEncoder().encode(text) });
      await delay(40);
    };
    try {
      await ready.promise;
      await delay(100);
      terminal.command({ type: "fit" });
      const cols = size.cols;
      await write("alpha ALPHA\r\n" + "x".repeat(cols - 2) + "wrapneedle\r\n界e\u0301👩‍💻Z\r\n");
      await write(Array.from({ length: 70 }, (_, i) => `filler ${String(i)}\r\n`).join(""));
      check((await search("alpha")).total === 2, "finds old output case-insensitively");
      check(terminalViewport(terminal).top === 0, "reveals scrollback match");
      check((await search("alpha", -1)).current === 2, "previous wraps to last match");
      check((await search("alpha", 1)).current === 1, "next wraps to first match");
      check((await search("wrapneedle")).total === 1, "matches across a wrapped history line");
      check((await search("é👩‍💻Z")).total === 1, "finds normalized combining and joined emoji text");
      check((await search("not-present")).total === 0, "reports no matches");
      await write("erased-token\r\x1b[2Kvisible-token\r\n");
      check((await search("erased-token")).total === 0, "does not search erased output");
      check((await search("visible-token")).total === 1, "searches rendered output");
      await search("alpha");
      const top = terminalViewport(terminal).top;
      await write("alpha\r\n");
      const refreshed = await settled();
      check(refreshed.total === 3, "refreshes when output arrives");
      check(terminalViewport(terminal).top === top, "refresh does not jump the viewport");
      host.style.width = "330px";
      terminal.command({ type: "fit" });
      await delay(40);
      check((await search("wrapneedle")).total === 1, "survives resize and reflow");
      await write("\x1b[?1049hALT-only");
      check(
        (await search("alpha")).total === 0,
        "does not leak normal text into the alternate screen",
      );
      check((await search("ALT-only")).total === 1, "searches the active alternate screen");
      await write("\x1b[?1049l");
      check((await search("alpha")).total === 3, "restores normal scrollback search");
      check((await search("")).total === 0, "clears search state");
    } finally {
      terminal.dispose();
      host.remove();
    }
  }
  return checks;
}
