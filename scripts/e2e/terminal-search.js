// Run in the initialized desktop through the repository-pinned agent-browser.
export async function verifyTerminalSearch() {
  const { createGhosttyRenderer } = await import("/sdk/platform/vendors/ghostty-terminal.ts");
  const { createXtermRenderer } = await import("/sdk/platform/vendors/xterm-terminal.ts");
  const checks = [];
  const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
  for (const [name, create] of [
    ["ghostty", createGhosttyRenderer],
    ["xterm", createXtermRenderer],
  ]) {
    const host = document.createElement("div");
    host.style.cssText =
      "position:fixed;left:0;top:0;width:420px;height:180px;z-index:20000;background:white";
    document.body.append(host);
    const terminal = await create();
    let result;
    const off = terminal.onSearchChange((next) => {
      result = next;
    });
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
    const search = async (query, direction = 0) => {
      result = undefined;
      terminal.search(query, direction);
      return settled();
    };
    const write = async (text) => {
      terminal.write(new TextEncoder().encode(text));
      await delay(40);
    };
    try {
      terminal.open(host);
      await delay(100);
      terminal.fit();
      const cols = terminal.cols();
      await write("alpha ALPHA\r\n" + "x".repeat(cols - 2) + "wrapneedle\r\n界e\u0301👩‍💻Z\r\n");
      await write(Array.from({ length: 70 }, (_, i) => `filler ${i}\r\n`).join(""));
      check((await search("alpha")).total === 2, "finds old output case-insensitively");
      check(terminal.viewport().top === 0, "reveals scrollback match");
      check((await search("alpha", -1)).current === 2, "previous wraps to last match");
      check((await search("alpha", 1)).current === 1, "next wraps to first match");
      check((await search("wrapneedle")).total === 1, "matches across a wrapped history line");
      check((await search("é👩‍💻Z")).total === 1, "finds normalized combining and joined emoji text");
      check((await search("not-present")).total === 0, "reports no matches");
      await write("erased-token\r\x1b[2Kvisible-token\r\n");
      check((await search("erased-token")).total === 0, "does not search erased output");
      check((await search("visible-token")).total === 1, "searches rendered output");
      await search("alpha");
      const top = terminal.viewport().top;
      await write("alpha\r\n");
      await settled();
      check(result.total === 3, "refreshes when output arrives");
      check(terminal.viewport().top === top, "refresh does not jump the viewport");
      host.style.width = "330px";
      terminal.fit();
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
      off();
      terminal.dispose();
      host.remove();
    }
  }
  return checks;
}
