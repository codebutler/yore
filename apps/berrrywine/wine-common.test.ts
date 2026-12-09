import { describe, expect, test } from "bun:test";
import {
  CTRL_CLASS_EDIT,
  CURSOR_TOKENS,
  cursorTokenForHandle,
  decideClipboardSync,
  hoverCursorToken,
  isResizeToken,
  latin1Decode,
  latin1Encode,
  normalizeNewlines,
  resolveDllSet,
  orderDllsByDeps,
  unimplementedApiMessage,
} from "./wine-common.ts";

describe("unimplementedApiMessage", () => {
  test("names the missing API and the program", () => {
    const m = unimplementedApiMessage("httpget.exe", "inet_ntoa");
    expect(m).toContain("httpget.exe");
    expect(m).toContain("inet_ntoa");
    expect(m).toContain("issues");
  });

  test("says 'imported by ordinal' when the PE never named the import", () => {
    for (const api of ["", "(null/ordinal)", "(ordinal@0x0040184b)"]) {
      const m = unimplementedApiMessage("setup.exe", api);
      expect(m).toContain("ordinal");
      expect(m).toContain("setup.exe");
    }
  });
});

describe("cursorTokenForHandle", () => {
  test("maps stock IDC ids to Yore cursor tokens", () => {
    expect(cursorTokenForHandle(0x7f00)).toBe("default"); // IDC_ARROW
    expect(cursorTokenForHandle(0x7f01)).toBe("text"); // IDC_IBEAM
    expect(cursorTokenForHandle(0x7f84)).toBe("ew-resize"); // IDC_SIZEWE
    expect(cursorTokenForHandle(0x7f85)).toBe("ns-resize"); // IDC_SIZENS
    expect(cursorTokenForHandle(0x7f82)).toBe("nwse-resize"); // IDC_SIZENWSE
    expect(cursorTokenForHandle(0x7f83)).toBe("nesw-resize"); // IDC_SIZENESW
    expect(cursorTokenForHandle(0x7f89)).toBe("pointer"); // IDC_HAND
  });

  test("accepts full guest handles (load_cursor's 0x60000|id, WAT's 0x67F8x)", () => {
    expect(cursorTokenForHandle(0x67f84)).toBe("ew-resize");
    expect(cursorTokenForHandle(0x67f00)).toBe("default");
  });

  test("unknown / custom cursor handles fall back to the arrow", () => {
    expect(cursorTokenForHandle(0x60065)).toBe("default"); // app resource id
    expect(cursorTokenForHandle(0)).toBe("default");
  });

  test("every emitted token is in the shell's allowlist", () => {
    for (const id of [
      0x7f00, 0x7f01, 0x7f02, 0x7f03, 0x7f04, 0x7f82, 0x7f83, 0x7f84, 0x7f85, 0x7f86, 0x7f88,
      0x7f89, 0x7f8a, 0x7f8b,
    ]) {
      expect(CURSOR_TOKENS.has(cursorTokenForHandle(id))).toBe(true);
    }
  });
});

describe("hoverCursorToken", () => {
  test("resize borders map to sizing cursors (defwndproc's own table)", () => {
    expect(hoverCursorToken(10, 0)).toBe("ew-resize"); // HTLEFT
    expect(hoverCursorToken(11, 0)).toBe("ew-resize"); // HTRIGHT
    expect(hoverCursorToken(12, 0)).toBe("ns-resize"); // HTTOP
    expect(hoverCursorToken(15, 0)).toBe("ns-resize"); // HTBOTTOM
    expect(hoverCursorToken(13, 0)).toBe("nwse-resize"); // HTTOPLEFT
    expect(hoverCursorToken(17, 0)).toBe("nwse-resize"); // HTBOTTOMRIGHT
    expect(hoverCursorToken(14, 0)).toBe("nesw-resize"); // HTTOPRIGHT
    expect(hoverCursorToken(16, 0)).toBe("nesw-resize"); // HTBOTTOMLEFT
  });

  test("client area: I-beam over EDIT controls, arrow elsewhere", () => {
    expect(hoverCursorToken(1, CTRL_CLASS_EDIT)).toBe("text");
    expect(hoverCursorToken(1, 1)).toBe("default"); // Button
    expect(hoverCursorToken(1, 3)).toBe("default"); // Static
    expect(hoverCursorToken(1, 0)).toBe("default"); // no control
  });

  test("chrome hits (caption, sysbuttons, plain border) show the arrow", () => {
    for (const hit of [2, 3, 5, 8, 9, 18, 20]) {
      expect(hoverCursorToken(hit, 0)).toBe("default");
    }
  });

  test("every hover token is in the shell's allowlist", () => {
    for (const hit of [1, 2, 10, 11, 12, 13, 14, 15, 16, 17, 18]) {
      expect(CURSOR_TOKENS.has(hoverCursorToken(hit, 0))).toBe(true);
      expect(CURSOR_TOKENS.has(hoverCursorToken(hit, CTRL_CLASS_EDIT))).toBe(true);
    }
  });
});

describe("isResizeToken", () => {
  test("flags the frame-sizing family only", () => {
    for (const t of ["ew-resize", "ns-resize", "nwse-resize", "nesw-resize"]) {
      expect(isResizeToken(t)).toBe(true);
    }
    for (const t of ["default", "text", "wait", "crosshair", "move", "pointer", "help"]) {
      expect(isResizeToken(t)).toBe(false);
    }
  });
});

describe("clipboard bridge helpers", () => {
  test("normalizeNewlines collapses CRLF and lone CR to LF", () => {
    expect(normalizeNewlines("a\r\nb\rc\nd")).toBe("a\nb\nc\nd");
    expect(normalizeNewlines("no breaks")).toBe("no breaks");
  });

  test("latin1 encode/decode round-trip ASCII + high bytes", () => {
    const s = "Hello\nWörld\t123"; // ö = 0xF6, in Latin-1
    expect(latin1Decode(latin1Encode(s))).toBe(s);
    expect(Array.from(latin1Encode("AB"))).toEqual([65, 66]);
  });

  test("latin1Encode truncates non-Latin-1 codepoints to low 8 bits", () => {
    // U+2013 EN DASH (0x2013) → 0x13; matches Executor's ASCII-clean v1.
    expect(latin1Encode("–")[0]).toBe(0x13);
  });

  describe("decideClipboardSync", () => {
    test("a non-empty guest change wins → mirror to host", () => {
      expect(decideClipboardSync("copied", "", "")).toEqual({ dir: "toHost", text: "copied" });
      // guest change beats a simultaneous host change (a copy just happened in the guest)
      expect(decideClipboardSync("g", "h", "old")).toEqual({ dir: "toHost", text: "g" });
    });

    test("an empty guest never clobbers the host clipboard", () => {
      expect(decideClipboardSync("", "host-text", "host-text")).toEqual({
        dir: "none",
        text: "host-text",
      });
      // a fresh host copy still flows into an empty guest
      expect(decideClipboardSync("", "new", "old")).toEqual({ dir: "toGuest", text: "new" });
    });

    test("a host change with unchanged guest flows into the guest", () => {
      expect(decideClipboardSync("same", "fresh", "same")).toEqual({
        dir: "toGuest",
        text: "fresh",
      });
    });

    test("no-op once both sides agree (no ping-pong)", () => {
      expect(decideClipboardSync("x", "x", "x")).toEqual({ dir: "none", text: "x" });
    });
  });
});

test("DLL discovery retains empty detector results and dependency order", async () => {
  const root = new Uint8Array([1]);
  const dependency = new Uint8Array([2]);
  const source = new Map([
    ["root.dll", root],
    ["dep.dll", dependency],
  ]);
  const resolved = await resolveDllSet({
    wanted: new Set(["root.dll"]),
    byBase: source,
    runtimeDllBase: "/unused/",
    detect(bytes) {
      return bytes === root ? ["dep.dll"] : null;
    },
  });
  expect([...resolved]).toEqual([
    ["root.dll", root],
    ["dep.dll", dependency],
  ]);
  expect(orderDllsByDeps(resolved, (bytes) => (bytes === root ? ["dep.dll"] : undefined))).toEqual([
    { name: "dep.dll", bytes: dependency },
    { name: "root.dll", bytes: root },
  ]);
});

test("DLL discovery never maps a DLL the engine implements itself", async () => {
  const game = new Uint8Array([1]);
  const shippedGl = new Uint8Array([2]);
  const resolved = await resolveDllSet({
    wanted: new Set(["game.dll", "opengl32.dll"]),
    byBase: new Map([
      ["game.dll", game],
      ["opengl32.dll", shippedGl],
    ]),
    runtimeDllBase: "/unused/",
    detect: () => ["opengl32.dll"],
    builtinOnly: (name) => name === "opengl32.dll",
  });
  expect([...resolved.keys()]).toEqual(["game.dll"]);
});

test("with the engine's DLL rule, only named or loadable imports are mapped", async () => {
  const bytes = (n: number): Uint8Array => new Uint8Array([n]);
  const resolved = await resolveDllSet({
    wanted: new Set(["mfc42.dll", "thipx32.dll", "named.dll"]),
    byBase: new Map([
      ["mfc42.dll", bytes(1)],
      ["thipx32.dll", bytes(2)],
      ["named.dll", bytes(3)],
    ]),
    runtimeDllBase: "/unused/",
    detect: () => [],
    seeds: new Set(["named.dll"]),
    loadable: (name) => name === "mfc42.dll",
  });
  expect([...resolved.keys()].sort()).toEqual(["mfc42.dll", "named.dll"]);
});
