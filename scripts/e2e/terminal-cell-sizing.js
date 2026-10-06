// Run in the desktop with agent-browser and --hide-scrollbars false.
export async function verifyTerminalCellSizing() {
  const { createGhosttyRenderer } = await import("/sdk/platform/vendors/ghostty-terminal.ts");
  const { scrollbarSheet } = await import("/sdk/platform/renderer/dom/base-styles.ts");
  const fixture = document.createElement("div");
  const root = fixture.attachShadow({ mode: "open" });
  root.adoptedStyleSheets = [scrollbarSheet()];
  document.body.append(fixture);
  const host = document.createElement("div");
  host.style.cssText = "position:fixed;left:20px;top:20px;width:718px;height:394px;z-index:20000";
  root.append(host);
  const terminal = await createGhosttyRenderer();
  const checks = [];
  const frame = () => new Promise(requestAnimationFrame);
  const settle = async () => {
    await frame();
    await frame();
  };
  const check = (ok, label) => {
    if (!ok) throw Error(label);
    checks.push(label);
  };
  const write = (text) => terminal.write(new TextEncoder().encode(text));
  try {
    terminal.open(host);
    write(Array.from({ length: 100 }, (_, i) => `row ${i}\r\n`).join(""));
    await settle();
    const canvas = host.querySelector("canvas");
    const scroller = host.querySelector('[aria-label="Terminal scrollback"]');
    const nativeHeight = canvas.height / devicePixelRatio / terminal.rows();
    const nativeWidth = canvas.width / devicePixelRatio / terminal.cols();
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
        Math.abs(rect.height / terminal.rows() - nativeHeight) < 0.01,
        `${label}: cell height is unchanged`,
      );
      check(
        Math.abs(rect.width / terminal.cols() - nativeWidth) < 0.01,
        `${label}: cell width is unchanged`,
      );
      check(
        scroller.clientHeight - rect.height >= 0 &&
          scroller.clientHeight - rect.height < nativeHeight,
        `${label}: remainder stays outside the grid (host=${scroller.clientHeight}, canvas=${rect.height}, cell=${nativeHeight}, rows=${terminal.rows()})`,
      );
    };
    assertGrid("closed Find");
    const rows = terminal.rows();
    host.style.height = "358px";
    terminal.fit();
    await settle();
    assertGrid("open Find");
    check(terminal.rows() < rows, "opening Find reduces rows without changing font size");
    host.style.height = "359px";
    host.style.width = "721px";
    terminal.fit();
    await settle();
    assertGrid("resize within a cell");
    terminal.scrollToAbsLine(37);
    await settle();
    check(
      Math.abs(scroller.scrollTop - 37 * nativeHeight) <= 1,
      "native thumb maps to unscaled row height",
    );
    scroller.scrollTop = 12 * nativeHeight;
    await settle();
    check(terminal.viewport().top === 12, "native scrolling resolves the exact row");
    const replies = [];
    const off = terminal.onData((bytes) => replies.push(new TextDecoder().decode(bytes)));
    write("\x1b[?1000h\x1b[?1006h");
    const rect = canvas.getBoundingClientRect();
    for (const [type, buttons] of [
      ["mousedown", 1],
      ["mouseup", 0],
    ]) {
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
    check(replies.includes("\x1b[<0;6;19M"), "mouse reporting uses native cell coordinates");
    off();
    write("\x1b[?1000l\x1b[?1006l\x1b]11;#123456\x1b\\");
    await settle();
    check(
      getComputedStyle(canvas.parentElement).backgroundColor === "rgb(18, 52, 86)",
      "remainder follows the engine's background override",
    );
    write("\x1b]111\x1b\\");
    await settle();
    check(
      getComputedStyle(canvas.parentElement).backgroundColor !== "rgb(18, 52, 86)",
      "remainder follows background reset",
    );
    host.style.height = "394px";
    host.style.width = "718px";
    terminal.fit();
    await settle();
    assertGrid("closed again");
    check(terminal.rows() === rows, "closing Find restores the original row count");
    return { checks, nativeWidth, nativeHeight };
  } finally {
    terminal.dispose();
    fixture.remove();
  }
}
