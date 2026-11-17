/** @import {TerminalSurfaceReady} from "../../sdk/platform/renderer/terminal-surface-contract.ts" */
/** @import {openShSession as OpenShSession} from "../../sdk/lib/sh/internal/ash/sh-session.ts" */
// Run in the repository-pinned agent-browser after opening the app with
// ?user=ViuTest&saver=0&welcome=0:
// (await import('/scripts/e2e/terminal-images.js')).verifyTerminalImages()
// Real shell -> WASI worker -> shared VT worker -> DOM cell painter.
export async function verifyTerminalImages() {
  const { TerminalSurface } = await import("/sdk/platform/renderer/dom/terminal-surface.ts");
  const { openShSession } = await import("/sdk/lib/sh/internal/ash/sh-session.ts");
  const { writeBlob } = await import("/sdk/system/files.ts");
  const png = Uint8Array.from(
    atob(
      "iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAYAAABytg0kAAAAFklEQVR4nGP4z8DwHwgbGIA0EDD8BwBC1Ah5anaOXwAAAABJRU5ErkJggg==",
    ),
    (c) => c.charCodeAt(0),
  );
  const path = "/Home/Documents/viu-test.png";
  await writeBlob(path, png);
  await writeBlob(
    "/Home/Documents/viu-test.webp",
    new Uint8Array(await (await fetch("/img/comity.webp")).arrayBuffer()),
  );
  /** @type {string[]} */
  const checks = [];
  /** @param {boolean} ok @param {string} label */
  const assert = (ok, label) => {
    if (!ok) throw new Error(label);
    checks.push(label);
  };
  /** @param {number} ms */
  const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
  /** @type {[string,typeof openShSession][]} */
  const shells = [["ash", openShSession]];
  for (const [name, open] of shells) {
    const host = document.createElement("div");
    host.style.cssText = "position:fixed;left:0;top:0;width:640px;height:480px;z-index:20000";
    document.body.append(host);
    /** @type {PromiseWithResolvers<TerminalSurfaceReady>} */
    const opened = Promise.withResolvers();
    /** @type {Awaited<ReturnType<typeof OpenShSession>>|null} */
    let session = null;
    const noop = () => {};
    const term = new TerminalSurface(
      host,
      { fontSize: 16, cursorBlink: false, convertEol: true, scrollback: 2000 },
      {
        onReady: opened.resolve,
        onData: (bytes) => session?.write(bytes),
        onResize: (size) => session?.resize(size.cols, size.rows),
        onError: (message) => {
          throw Error(message);
        },
        onSearch: noop,
        onTitle: noop,
        onBell: noop,
        onCwd: noop,
        onClipboard: noop,
        onNotification: noop,
        onLink: noop,
        onMarks: noop,
        onViewport: noop,
        onKey: () => true,
      },
    );
    const size = await opened.promise;
    let output = "";
    const decoder = new TextDecoder();
    const activeSession = await open({
      winsize: { cols: size.cols, rows: size.rows },
      cwd: "/Home/Documents",
      env: { TERM: "xterm-kitty", TERM_PROGRAM: "Yore", COLORTERM: "truecolor" },
    });
    session = activeSession;
    activeSession.onData((bytes) => {
      output += decoder.decode(bytes, { stream: true });
      term.command({ type: "write", bytes });
    });
    /** @param {string} command */
    const run = async (command) => {
      output = "";
      activeSession.write(new TextEncoder().encode(command + "; printf '\\n__VIU_DONE__\\n'\r"));
      const deadline = performance.now() + 15000;
      while (!/\r?\n__VIU_DONE__\r?\n/.test(output)) {
        if (performance.now() > deadline) throw new Error(name + " timed out: " + output);
        await delay(30);
      }
      await delay(120);
      return output;
    };
    try {
      await delay(250);
      const file = await run("viu -w 12 viu-test.png");
      assert(file.includes("\x1b_Gf=32") && file.includes("m=0;"), name + " relative PNG file");
      const canvas = host.querySelector("canvas");
      if (!canvas) throw new Error("Terminal canvas is missing");
      const context = canvas.getContext("2d");
      if (!context) throw new Error("Terminal canvas context is missing");
      const pixels = context.getImageData(0, 0, canvas.width, canvas.height).data;
      let red = 0;
      for (let i = 0; i < pixels.length; i += 4)
        if (pixels[i] === 255 && pixels[i + 1] === 0 && pixels[i + 2] === 0) red++;
      assert(red > 20, name + " real canvas image pixels");
      assert(
        (await run("cat viu-test.png | viu -w 8 -")).includes("\x1b_Gf=32"),
        name + " piped PNG",
      );
      assert(
        !(await run("viu -b -w 8 viu-test.png")).includes("\x1b_G"),
        name + " explicit block output",
      );
      assert(
        (await run("viu missing.png")).includes("NotFound"),
        name + " missing file returns to prompt",
      );
      activeSession.resize(10, 24);
      assert(
        (await run("viu viu-test.webp")).includes("c=10,r=5"),
        name + " resized terminal dimensions",
      );
    } finally {
      activeSession.kill();
      term.dispose();
      host.remove();
    }
  }
  const fallback = await openShSession({ env: { TERM: "xterm-256color", TERM_PROGRAM: "Yore" } });
  let output = "";
  fallback.onData((b) => {
    output += new TextDecoder().decode(b);
  });
  try {
    await delay(250);
    fallback.write(
      new TextEncoder().encode("viu -w 8 " + path + "; printf '\\n__VIU_DONE__\\n'\r"),
    );
    const deadline = performance.now() + 15000;
    while (!/\r?\n__VIU_DONE__\r?\n/.test(output)) {
      if (performance.now() > deadline) throw new Error("fallback timed out: " + output);
      await delay(30);
    }
    assert(
      !output.includes("\x1b_G") && /[▀▄]/.test(output),
      "text-only protocol selects block output",
    );
  } finally {
    fallback.kill();
  }
  return { passed: checks.length, checks };
}
