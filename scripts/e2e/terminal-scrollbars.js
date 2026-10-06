// Run in the development app through the repository-pinned agent-browser:
// (await import('/scripts/e2e/terminal-scrollbars.js')).verifyTerminalScrollbars()
export async function verifyTerminalScrollbars() {
  const { createGhosttyRenderer } = await import("/sdk/platform/vendors/ghostty-terminal.ts");
  const { scrollbarSheet } = await import("/sdk/platform/renderer/dom/base-styles.ts");
  const fixture = document.createElement("div");
  const root = fixture.attachShadow({ mode: "open" });
  root.adoptedStyleSheets = [scrollbarSheet()];
  document.body.append(fixture);
  const host = document.createElement("div");
  host.style.cssText = "position:fixed;left:20px;top:20px;width:480px;height:240px;z-index:20000";
  root.append(host);
  const terminal = await createGhosttyRenderer();
  const frame = () => new Promise((resolve) => requestAnimationFrame(resolve));
  const settle = async () => {
    for (let i = 0; i < 4; i++) await frame();
  };
  const check = (ok, label) => {
    if (!ok) throw new Error(label);
  };
  const write = (text) => terminal.write(new TextEncoder().encode(text));
  let nextHost;
  try {
    terminal.open(host);
    const scroller = host.querySelector('[aria-label="Terminal scrollback"]');
    const canvas = host.querySelector("canvas");
    check(scroller.offsetWidth - scroller.clientWidth === 16, "shared 16px scrollbar gutter");
    check(
      getComputedStyle(scroller, "::-webkit-scrollbar-button:vertical:end:increment")
        .backgroundImage !== "none",
      "shared scrollbar arrow skin",
    );
    check(scroller.scrollHeight === scroller.clientHeight, "empty history has no range");
    write(Array.from({ length: 180 }, (_, i) => `Line ${i + 1}`).join("\n") + "\n");
    await settle();
    const bottom = terminal.viewport().top;
    const topY = canvas.getBoundingClientRect().top;
    check(bottom > 100, "output creates scrollback");
    check(
      Math.abs(scroller.scrollTop - (scroller.scrollHeight - scroller.clientHeight)) <= 1,
      "output follows bottom",
    );
    scroller.scrollTop = 0;
    await settle();
    check(terminal.viewport().top === 0, "native scroll reaches first line");
    check(Math.abs(canvas.getBoundingClientRect().top - topY) < 1, "canvas stays in viewport");
    terminal.scrollToAbsLine(40);
    await settle();
    check(
      Math.abs(scroller.scrollTop / terminal.viewport().cellHeight - 40) <= 1,
      "programmatic navigation updates native thumb",
    );
    canvas.dispatchEvent(new WheelEvent("wheel", { deltaY: 160, bubbles: true, cancelable: true }));
    await settle();
    check(terminal.viewport().top > 40, "wheel input updates history and native thumb");
    const replies = [];
    const offData = terminal.onData((bytes) => replies.push(new TextDecoder().decode(bytes)));
    write("\x1b[?1000h\x1b[?1006h");
    scroller.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, cancelable: true }));
    check(replies.length === 0, "native scrollbar does not send terminal mouse reports");
    canvas.dispatchEvent(new WheelEvent("wheel", { deltaY: 160, bubbles: true, cancelable: true }));
    check(
      replies.some((reply) => reply.startsWith("\x1b[<65;")),
      "application mouse wheel reports survive",
    );
    write("\x1b[?1000l\x1b[?1006l");
    offData();
    scroller.scrollTop = scroller.scrollHeight;
    await settle();
    check(terminal.viewport().top === bottom, "native scroll reaches live bottom");
    write("\x1b[?1049h");
    await settle();
    check(scroller.scrollHeight === scroller.clientHeight, "alternate screen has no history range");
    write("\x1b[?1049l");
    await settle();
    check(terminal.viewport().top === bottom, "primary history survives alternate screen");
    const cols = terminal.cols();
    host.style.width = "640px";
    terminal.fit();
    await settle();
    check(terminal.cols() > cols, "resize fits client width excluding native gutter");
    terminal.scrollToAbsLine(30);
    await settle();
    host.style.display = "none";
    terminal.fit();
    host.style.display = "block";
    terminal.fit();
    await settle();
    check(terminal.viewport().top === 30, "hidden tab preserves viewport");
    nextHost = document.createElement("div");
    nextHost.style.cssText = host.style.cssText;
    root.append(nextHost);
    terminal.rehost(nextHost);
    await settle();
    check(nextHost.contains(scroller) && !host.firstChild, "rehost retains native scroller");
    scroller.scrollTop = 0;
    await settle();
    check(terminal.viewport().top === 0, "scroll still works after rehost");
    write("\x1b[3J\x1b[2J\x1b[H");
    await settle();
    check(scroller.scrollHeight === scroller.clientHeight, "history erase clears native range");
    write(`\x1b_Ga=T,f=24,s=1,v=1,c=${terminal.cols()},r=${terminal.rows()},q=2;/wAA\x1b\\`);
    await settle();
    const edge = [...canvas.getContext("2d").getImageData(canvas.width - 1, 20, 1, 1).data];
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
